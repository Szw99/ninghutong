import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { finished, pipeline } from 'node:stream/promises';

const environments = new Set(['local', 'demo', 'production']);
const resetOnRestore = new Set(['sessions', 'manager_access']);
const dumpOptions = [
  '--single-transaction', '--quick', '--no-tablespaces', '--set-gtid-purged=OFF',
  '--skip-add-drop-table', '--skip-add-locks', '--skip-lock-tables', '--skip-disable-keys',
  '--skip-column-statistics', '--skip-triggers', '--skip-events', '--skip-routines', '--no-create-db',
  '--skip-comments',
];

function validName(name) {
  return typeof name === 'string' && name.length > 0 && [...name].length <= 64
    && name === name.trim() && !/[\x00-\x1f\x7f]/.test(name);
}

function validSettings({ environment, schemaVersion }) {
  return environments.has(environment) && typeof schemaVersion === 'string' && /^[1-9]\d*$/.test(schemaVersion);
}

async function runClient(program, optionFile, args, { input, output } = {}) {
  const child = spawn(program, [`--defaults-file=${optionFile}`, '--default-character-set=utf8mb4', ...args], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let sqlError;
  child.stderr.on('data', chunk => {
    sqlError ??= /\b(?:ERROR\s+|Got error:\s*)(\d+)/i.exec(chunk.toString())?.[1];
  });
  const exit = new Promise((done, fail) => {
    child.once('error', error => fail(new Error(`${program} 无法运行（${error.code ?? error.name}）`)));
    child.once('close', code => code === 0 ? done() : fail(new Error(`${program} 执行失败（${sqlError ? `MySQL 错误 ${sqlError}` : `退出码 ${code}`}）`)));
  });
  const reading = output ? pipeline(child.stdout, output) : collect(child.stdout);
  const writing = input ? pipeline(input, child.stdin) : finished(child.stdin);
  if (!input) child.stdin.end();
  try {
    const [text] = await Promise.all([reading, writing, exit]);
    return text;
  } catch (error) {
    child.kill();
    await Promise.allSettled([reading, writing, exit]);
    throw error;
  }
}

async function collect(stream) {
  stream.setEncoding('utf8');
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

async function fileHash(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

function mysqlArgs(database) {
  return ['--batch', '--raw', '--skip-column-names', '--local-infile=0', `--database=${database}`];
}

async function query(optionFile, database, sql) {
  return runClient('mysql', optionFile, [...mysqlArgs(database), `--execute=${sql}`]);
}

async function inspect(optionFile, database) {
  const definition = await query(optionFile, database, `
    SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME
  `);
  const tables = definition.trim().split(/\r?\n/).filter(Boolean).map(line => line.split('\t'));
  const names = tables.map(([name]) => name);
  if (!['settings', 'orders', 'sessions'].every(name => names.includes(name))
      || tables.some(([name, engine]) => !validName(name) || engine !== 'InnoDB')) {
    throw new Error('数据库缺少宁护通业务表，或者包含无法保证一致性备份的对象。');
  }
  const markers = await query(optionFile, database,
    "SELECT name, value FROM settings WHERE name IN ('environment', 'schema_version')");
  const values = new Map(markers.trim().split(/\r?\n/).map(line => line.split('\t')));
  const settings = { environment: values.get('environment'), schemaVersion: values.get('schema_version'), tables: names };
  if (!validSettings(settings)) throw new Error('数据库缺少可识别的宁护通环境或版本记录。');
  return settings;
}

async function backup(optionFile, baseDir, database) {
  const settings = await inspect(optionFile, database);
  const createdAt = new Date().toISOString();
  await mkdir(baseDir, { recursive: true, mode: 0o700 });
  const archive = await mkdtemp(join(baseDir, `ninghutong-${createdAt.slice(0, 10)}-`));
  const sqlPath = join(archive, 'database.sql');
  const manifestPath = join(archive, 'backup.json');
  try {
    const dataTables = settings.tables.filter(name => !resetOnRestore.has(name));
    const structureOnly = settings.tables.filter(name => resetOnRestore.has(name));
    await runClient('mysqldump', optionFile, [...dumpOptions, '--', database, ...dataTables], {
      output: createWriteStream(sqlPath, { mode: 0o600, flags: 'wx' }),
    });
    await runClient('mysqldump', optionFile, [...dumpOptions, '--no-data', '--', database, ...structureOnly], {
      output: createWriteStream(sqlPath, { flags: 'a' }),
    });
    if (JSON.stringify(await inspect(optionFile, database)) !== JSON.stringify(settings)) {
      throw new Error('备份期间数据库结构发生变化，请在升级结束后重新备份。');
    }
    await writeFile(manifestPath, JSON.stringify({
      version: 1, createdAt, sourceDatabase: database, ...settings, sha256: await fileHash(sqlPath),
    }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    await Promise.allSettled([unlink(sqlPath), unlink(manifestPath)]);
    await rmdir(archive).catch(() => {});
    throw error;
  }
  console.log('备份完成', archive);
}

async function restore(optionFile, archive, database) {
  const manifest = JSON.parse(await readFile(join(archive, 'backup.json'), 'utf8'));
  const sqlPath = join(archive, 'database.sql');
  if (manifest?.version !== 1 || !validSettings(manifest) || !Array.isArray(manifest.tables)
      || !manifest.tables.every(validName) || !/^[a-f0-9]{64}$/.test(manifest.sha256)) {
    throw new Error('备份清单格式无效。');
  }
  if (await fileHash(sqlPath) !== manifest.sha256) throw new Error('备份文件校验失败，请使用完整的备份。');
  const targetQuery = `
    SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE())
      OR EXISTS (SELECT 1 FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE())
      OR EXISTS (SELECT 1 FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE())
      THEN 'occupied' ELSE 'empty' END
  `;
  let targetState = (await query(optionFile, database, targetQuery)).trim();
  if (targetState !== 'empty' && targetState !== 'occupied') {
    targetState = (await query(optionFile, database, targetQuery)).trim();
  }
  if (targetState === 'occupied') throw new Error('恢复目标必须是预先创建的独立空库。');
  if (targetState !== 'empty') throw new Error('未能核实恢复目标是否为空，请检查数据库连接。');
  try {
    await runClient('mysql', optionFile, [...mysqlArgs(database), '--binary-mode', '--skip-force'], {
      input: createReadStream(sqlPath),
    });
    const verified = await inspect(optionFile, database);
    if (verified.environment !== manifest.environment || verified.schemaVersion !== manifest.schemaVersion
        || JSON.stringify(verified.tables) !== JSON.stringify(manifest.tables)) {
      throw new Error('恢复后的环境、版本或数据表与备份清单不一致。');
    }
    const sessions = await query(optionFile, database, 'SELECT COUNT(*) FROM sessions');
    if (sessions.trim() !== '0') throw new Error('恢复结果包含旧登录会话。');
    if (verified.tables.includes('manager_access')) {
      const grants = await query(optionFile, database, 'SELECT COUNT(*) FROM manager_access');
      if (grants.trim() !== '0') throw new Error('恢复结果包含旧管理授权，请使用不含授权记录的备份。');
    }
    const orders = await query(optionFile, database, 'SELECT COUNT(*) FROM orders');
    console.log(`恢复完成 ${database}，订单 ${orders.trim()} 笔，用户需重新登录，管理端需重新授权。`);
  } catch (error) {
    throw new Error(`${error.message} 目标库可能已部分写入，请使用新的独立空库重试。`);
  }
}

async function main() {
  const [operation, directory, target, ...extra] = process.argv.slice(2);
  const database = operation === 'backup' ? process.env.CARE_MYSQL_DATABASE : target;
  if (!directory || extra.length || (operation === 'backup' && target !== undefined)
      || !['backup', 'restore'].includes(operation) || !validName(database)) {
    throw new Error('用法：设置 CARE_MYSQL_DATABASE 后执行 backup <输出目录>，或执行 restore <备份目录> <独立空库名称>。');
  }
  if (!process.env.CARE_MYSQL_OPTION_FILE) throw new Error('请通过 CARE_MYSQL_OPTION_FILE 指定受保护的 MySQL 客户端配置文件。');
  const optionFile = resolve(process.env.CARE_MYSQL_OPTION_FILE);
  const info = await stat(optionFile);
  if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077))) {
    throw new Error('MySQL 客户端配置必须是仅持有人可访问的普通文件。');
  }
  if (operation === 'backup') await backup(optionFile, resolve(directory), database);
  else await restore(optionFile, resolve(directory), database);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
