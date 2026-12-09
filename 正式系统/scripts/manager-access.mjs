import { stat } from 'node:fs/promises';
import { databaseOptions } from '../server/database-config.mjs';
import { openStore } from '../server/store.mjs';

function display(record) {
  if (!record) return null;
  const { ownerKey, ...status } = record;
  return { accountId: ownerKey.slice('wechat:'.length), ...status };
}

async function main() {
  const [action, accountId, ...extra] = process.argv.slice(2);
  if (extra.length || !['list', 'grant', 'revoke'].includes(action) || (action === 'list' && accountId !== undefined)) {
    throw new Error('用法：manager-access.mjs list，或 manager-access.mjs grant|revoke <账号标识>。');
  }
  if (action !== 'list' && !/^[a-f0-9]{64}$/.test(accountId ?? '')) {
    throw new Error('请输入已核对的 64 位微信账号标识。');
  }
  const { CARE_MODE: mode, CARE_DB_DRIVER: driver, CARE_DB: sqlite } = process.env;
  if (!['local', 'demo', 'production'].includes(mode) || !['sqlite', 'mysql'].includes(driver)) {
    throw new Error('请显式配置目标 CARE_MODE 和 CARE_DB_DRIVER。');
  }
  if (driver === 'sqlite' && (!sqlite || sqlite === ':memory:' || !(await stat(sqlite, { throwIfNoEntry: false }))?.isFile())) {
    throw new Error('CARE_DB 必须指向已存在的 SQLite 数据库。');
  }
  const options = await databaseOptions(mode);
  const store = driver === 'mysql'
    ? await (await import('../server/mysql-store.mjs')).openMysqlStore(options.mysql, mode)
    : openStore(options.dbPath, mode);
  try {
    const ownerKey = `wechat:${accountId}`;
    let result;
    if (action === 'list') result = (await store.listManagerAccess()).map(display);
    if (action === 'grant') result = display(await store.grantManagerAccess(ownerKey));
    if (action === 'revoke') result = display(await store.revokeManagerAccess(ownerKey));
    console.log(JSON.stringify(result));
  } finally {
    await store.close();
  }
}

main().catch(error => {
  console.error(error.code ?? error.message);
  process.exitCode = 1;
});
