import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createMysqlCareServer } from './index.mjs';
import { trialHospitalCheckout, trialHospitalPrice } from './fixtures/hospital.mjs';

const urlValue = process.env.CARE_TEST_MYSQL_URL;
const optionFile = process.env.CARE_TEST_MYSQL_OPTION_FILE;
const optIn = {
  skip: (!urlValue || !optionFile) && '设置 CARE_TEST_MYSQL_URL 和 CARE_TEST_MYSQL_OPTION_FILE 后运行备份回归',
};
const script = fileURLToPath(new URL('../scripts/mysql-backup.mjs', import.meta.url));

const wechat = {
  appId: 'wx1234567890abcdef',
  appSecret: 'test-secret',
  async fetch() { return Response.json({ openid: 'fake-backup-patient', session_key: 'test-session-key' }); },
};
const hospital = {
  patient: '备份测试🍀', selfCare: '半自理', contact: '测试联系人', phone: '(0375) 1234567',
  note: '演练记录', department: '内科病区', bed: '012', noBed: false, gender: '女护工', consent: true,
  ...trialHospitalCheckout,
};

function cli(args, database) {
  const result = spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, CARE_MYSQL_OPTION_FILE: optionFile, CARE_MYSQL_DATABASE: database },
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  assert.ok(result.status !== null, '备份工具意外中止');
  return result;
}

test('MySQL 命令行备份恢复订单和账号，清空会话并拦截不安全的恢复', optIn, async (t) => {
  const { createConnection } = await import('mysql2/promise');
  let url;
  try {
    url = new URL(urlValue);
  } catch {
    throw new Error('CARE_TEST_MYSQL_URL 格式无效');
  }
  assert.equal(url.protocol, 'mysql:');
  assert.ok(url.pathname === '' || url.pathname === '/', '测试连接不要指定数据库');
  const credentials = {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
  if (process.env.CARE_TEST_MYSQL_CA) {
    credentials.ssl = { ca: await readFile(process.env.CARE_TEST_MYSQL_CA) };
  }
  const connection = await createConnection(credentials);
  const databases = new Set();
  const apps = new Set();
  let baseDirectory;
  t.after(async () => {
    try {
      await Promise.all([...apps].map((app) => app.close()));
    } finally {
      try {
        for (const database of databases) await connection.query('DROP DATABASE ??', [database]);
      } finally {
        await connection.end();
        if (baseDirectory) await rm(baseDirectory, { recursive: true, force: true });
      }
    }
  });

  const suffix = randomBytes(6).toString('hex');
  const [source, target, occupied] = ['source', 'target', 'occupied']
    .map((name) => 'ninghutong_integration_backup_' + name + '_' + suffix);
  for (const database of [source, target, occupied]) {
    await connection.query('CREATE DATABASE ??', [database]);
    databases.add(database);
  }
  async function rows(statement, params = []) {
    const [result] = await connection.query(statement, params);
    return result;
  }
  async function tableNames(database) {
    return (await rows('SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', [database]))
      .map(({ name }) => name);
  }
  async function start(database) {
    const app = await createMysqlCareServer({ mysql: { ...credentials, database }, mode: 'demo', wechat });
    apps.add(app);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const base = 'http://127.0.0.1:' + app.server.address().port;
    return async (path, { body, token, key } = {}) => {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = 'Bearer ' + token;
      if (key) headers['Idempotency-Key'] = key;
      const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
      });
      return { status: response.status, body: await response.json() };
    };
  }

  const before = await start(source);
  const signedIn = await before('/api/auth/wechat', { body: { code: 'before-code', entry: 'patient' } });
  assert.equal(signedIn.status, 200);
  const { token, accountId } = signedIn.body;
  await connection.query('INSERT INTO ??.manager_access (owner_key, granted_at) VALUES (?, ?)',
    [source, 'wechat:' + accountId, '2026-12-05T12:00:00.000Z']);
  const placed = await before('/api/demo/patient/hospital-orders', { body: hospital, token, key: 'backup-order' });
  assert.equal(placed.status, 201);
  const { id } = placed.body.order;
  const evidencePath = '/api/patient/orders/' + id + '/agreement';
  const sourceEvidence = await before(evidencePath, { token });
  assert.equal(sourceEvidence.status, 200);
  const refund = await before('/api/demo/patient/orders/' + id + '/refund', { body: { reason: '演练退款申请' }, token });
  assert.equal(refund.status, 200);
  const originalOrders = await rows('SELECT * FROM ??.orders', [source]);
  const originalPatients = await rows('SELECT * FROM ??.wechat_patients', [source]);
  const originalSessions = await rows('SELECT token_hash FROM ??.sessions', [source]);
  const originalGrants = await rows('SELECT * FROM ??.manager_access', [source]);
  assert.equal(originalOrders.length, 1);
  assert.equal(originalPatients.length, 1);
  assert.equal(originalSessions.length, 1);
  assert.equal(originalGrants.length, 1);

  baseDirectory = await mkdtemp(join(tmpdir(), 'ninghutong-backup-test-'));
  const backedUp = cli(['backup', baseDirectory], source);
  assert.equal(backedUp.status, 0, backedUp.stderr);
  const archives = await readdir(baseDirectory, { withFileTypes: true });
  assert.equal(archives.length, 1);
  assert.ok(archives[0].isDirectory());
  const archive = join(baseDirectory, archives[0].name);
  const sql = await readFile(join(archive, 'database.sql'));
  assert.match(sql.toString('utf8'), /CREATE TABLE/);
  assert.ok(!sql.includes(originalSessions[0].token_hash), '备份泄漏了原会话');
  const manifest = JSON.parse(await readFile(join(archive, 'backup.json'), 'utf8'));
  assert.equal(manifest.environment, 'demo');
  assert.equal(manifest.sha256, createHash('sha256').update(sql).digest('hex'));

  const blockedPath = join(baseDirectory, 'existing-file.txt');
  await writeFile(blockedPath, '保留原文件');
  const beforeFailedBackup = await readdir(baseDirectory);
  assert.notEqual(cli(['backup', blockedPath], source).status, 0);
  assert.deepEqual(await readdir(baseDirectory), beforeFailedBackup);
  assert.equal(await readFile(blockedPath, 'utf8'), '保留原文件');

  await connection.query('CREATE TABLE ??.sentinel (id INT PRIMARY KEY)', [occupied]);
  await connection.query('INSERT INTO ??.sentinel (id) VALUES (42)', [occupied]);
  const blockedRestore = cli(['restore', archive, occupied], source);
  assert.notEqual(blockedRestore.status, 0);
  assert.match(blockedRestore.stderr, /独立空库/);
  assert.deepEqual(await tableNames(occupied), ['sentinel']);
  assert.deepEqual(await rows('SELECT id FROM ??.sentinel', [occupied]), [{ id: 42 }]);

  const tampered = join(baseDirectory, 'tampered');
  await cp(archive, tampered, { recursive: true });
  await appendFile(join(tampered, 'database.sql'), '\n-- SQL 修改校验\n');
  const rejected = cli(['restore', tampered, target], source);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /备份文件校验失败/);
  assert.deepEqual(await tableNames(target), []);

  const restored = cli(['restore', archive, target], source);
  assert.equal(restored.status, 0, restored.stderr);
  assert.deepEqual(await rows('SELECT * FROM ??.sessions', [target]), []);
  assert.deepEqual(await rows('SELECT * FROM ??.manager_access', [target]), []);
  assert.deepEqual(await rows('SELECT * FROM ??.orders', [target]), originalOrders);
  assert.deepEqual(await rows('SELECT * FROM ??.wechat_patients', [target]), originalPatients);
  const after = await start(target);
  const orderPath = '/api/patient/orders/' + id;
  assert.equal((await after(orderPath, { token })).status, 401);
  assert.equal((await after('/api/auth/wechat', { body: { code: 'restored-manager-code', entry: 'manager' } })).status, 403);
  const login = await after('/api/auth/wechat', { body: { code: 'after-code', entry: 'patient' } });
  assert.equal(login.status, 200);
  assert.equal(login.body.accountId, accountId);
  const order = await after(orderPath, { token: login.body.token });
  assert.equal(order.status, 200);
  assert.deepEqual(order.body.order, refund.body.order);
  assert.equal(order.body.order.amount, trialHospitalPrice);
  assert.deepEqual((await after(evidencePath, { token: login.body.token })).body, sourceEvidence.body);
  assert.equal(order.body.order.status, 'refundRequested');
  assert.equal(order.body.order.bed, '012');
  assert.deepEqual(await rows('SELECT * FROM ??.orders', [source]), originalOrders);
  assert.deepEqual(await rows('SELECT * FROM ??.wechat_patients', [source]), originalPatients);
  assert.deepEqual(await rows('SELECT token_hash FROM ??.sessions', [source]), originalSessions);
  assert.deepEqual(await rows('SELECT * FROM ??.manager_access', [source]), originalGrants);
});
