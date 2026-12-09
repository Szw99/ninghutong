import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createMysqlCareServer } from './index.mjs';

const mysqlUrl = process.env.CARE_TEST_MYSQL_URL;
const cliPath = fileURLToPath(new URL('../scripts/manager-access.mjs', import.meta.url));
const wechat = {
  appId: 'wx1234567890abcdef',
  appSecret: 'test-secret',
  async fetch(input) {
    const code = new URL(input).searchParams.get('js_code');
    return Response.json({ openid: code.startsWith('first-') ? 'fake-wechat-first' : 'fake-wechat-other' });
  },
};
const orderData = {
  patient: '授权联调测试', selfCare: '半自理', address: '联调路 8 号', floor: 'A-302',
  contact: '联调联系人', phone: '(0375) 1234567', note: '经理权限验证',
};

test('真实 MySQL 升级后可授权管理端，撤销立即跨实例失效且不影响患者', {
  skip: !mysqlUrl && '设置 CARE_TEST_MYSQL_URL 后运行 MySQL 管理端授权联调',
}, async (t) => {
  const { createConnection } = await import('mysql2/promise');
  let url;
  try {
    url = new URL(mysqlUrl);
  } catch {
    throw new Error('CARE_TEST_MYSQL_URL 格式无效');
  }
  assert.equal(url.protocol, 'mysql:');
  assert.ok(url.pathname === '' || url.pathname === '/', '测试连接不要指定数据库');
  const database = 'ninghutong_integration_manager_' + randomBytes(8).toString('hex');
  const caPath = process.env.CARE_TEST_MYSQL_CA;
  const credentials = {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: caPath ? { ca: await readFile(caPath), verifyIdentity: true } : undefined,
  };
  const connection = await createConnection(credentials);
  const active = new Set();
  let created = false;
  t.after(async () => {
    try {
      await Promise.all([...active].map((app) => app.close()));
    } finally {
      try {
        if (created) await connection.query('DROP DATABASE ??', [database]);
      } finally {
        await connection.end();
      }
    }
  });
  await connection.query('CREATE DATABASE ??', [database]);
  created = true;
  await connection.query('USE ??', [database]);

  async function start() {
    const app = await createMysqlCareServer({
      mysql: { ...credentials, database },
      mode: 'production',
      adminUsername: 'manager-mysql-test-admin',
      adminPassword: 'manager-mysql-test-admin-password',
      wechat,
    });
    active.add(app);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const base = 'http://127.0.0.1:' + app.server.address().port;
    async function call(path, { token, body, key } = {}) {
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
    }
    return {
      call,
      login(code, entry) { return call('/api/auth/wechat', { body: { code, entry } }); },
      async close() { await app.close(); active.delete(app); },
    };
  }

  function manageAccess(action, accountId) {
    const result = spawnSync(process.execPath, [cliPath, action, accountId], {
      env: {
        ...process.env,
        CARE_MODE: 'production',
        CARE_DB_DRIVER: 'mysql',
        CARE_MYSQL_HOST: credentials.host,
        CARE_MYSQL_PORT: String(credentials.port),
        CARE_MYSQL_SOCKET: '',
        CARE_MYSQL_CA_FILE: caPath ?? '',
        CARE_MYSQL_USER: credentials.user,
        CARE_MYSQL_PASSWORD: credentials.password,
        CARE_MYSQL_DATABASE: database,
      },
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
  }

  const legacy = await start();
  const firstPatient = await legacy.login('first-patient', 'patient');
  assert.equal(firstPatient.status, 200);
  const { token: patientToken, accountId } = firstPatient.body;
  const placed = await legacy.call('/api/patient/orders', { token: patientToken, body: orderData, key: 'before-manager-v3' });
  assert.equal(placed.status, 201);
  const { id } = placed.body.order;
  const orderPath = '/api/patient/orders/' + id;
  await legacy.close();
  await connection.query('DROP TABLE IF EXISTS manager_access');
  await connection.query("UPDATE settings SET value = '2' WHERE name = 'schema_version'");

  const [primary, parallel] = await Promise.all([start(), start()]);
  const [settings] = await connection.query("SELECT value FROM settings WHERE name = 'schema_version'");
  const stillOwn = await parallel.call(orderPath, { token: patientToken });
  assert.equal(stillOwn.status, 200);
  assert.deepEqual(stillOwn.body.order, placed.body.order);
  assert.equal((await parallel.login('first-ungranted-manager', 'manager')).status, 403);

  const otherPatient = await parallel.login('other-patient', 'patient');
  assert.equal(otherPatient.status, 200);
  manageAccess('grant', accountId);
  manageAccess('grant', otherPatient.body.accountId);
  assert.deepEqual(settings, [{ value: '3' }]);
  const [granted] = await connection.query('SELECT COUNT(*) AS total FROM manager_access WHERE revoked_at IS NULL');
  assert.equal(granted[0].total, 2);

  const mainManager = await parallel.login('first-granted-manager', 'manager');
  const otherManager = await primary.login('other-granted-manager', 'manager');
  assert.equal(mainManager.status, 200);
  assert.equal(otherManager.status, 200);
  assert.equal(mainManager.body.role, 'manager');
  assert.equal(otherManager.body.role, 'manager');
  const mainManagerToken = mainManager.body.token;
  const listPath = '/api/manage/orders';
  const managed = await primary.call(listPath, { token: mainManagerToken });
  assert.equal(managed.status, 200);
  assert.equal(managed.body.orders[0].id, id);
  assert.equal((await primary.call(listPath, { token: patientToken })).status, 403);
  assert.equal((await primary.call(orderPath, { token: mainManagerToken })).status, 403);
  assert.equal((await parallel.call(orderPath, { token: otherPatient.body.token })).status, 404);

  manageAccess('revoke', accountId);
  assert.equal((await primary.call(listPath, { token: mainManagerToken })).status, 401);
  assert.equal((await parallel.call('/api/auth/session', { token: mainManagerToken })).status, 401);
  assert.equal((await primary.login('first-revoked-manager', 'manager')).status, 403);
  assert.equal((await parallel.call(listPath, { token: otherManager.body.token })).status, 200);
  assert.equal((await parallel.call(orderPath, { token: patientToken })).status, 200);

  manageAccess('grant', accountId);
  assert.equal((await primary.call(listPath, { token: mainManagerToken })).status, 401);
  const returned = await parallel.login('first-granted-again', 'manager');
  assert.equal(returned.status, 200);
  assert.equal((await primary.call(listPath, { token: returned.body.token })).status, 200);
});
