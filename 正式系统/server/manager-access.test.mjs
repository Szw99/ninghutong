import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCareServer } from './index.mjs';

const script = fileURLToPath(new URL('../scripts/manager-access.mjs', import.meta.url));

function accessCommand(args, database) {
  const result = spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, CARE_MODE: 'production', CARE_DB_DRIVER: 'sqlite', CARE_DB: database },
    encoding: 'utf8', timeout: 5000,
  });
  if (result.error) throw result.error;
  return result;
}

test('微信管理端需单独授权，撤权清除该账号管理会话并保留本人订单', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ninghutong-manager-access-'));
  const database = join(dir, 'permissions.sqlite');
  let service;
  t.after(async () => {
    await service?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const servedOptions = {
    mode: 'production', dbPath: database, adminUsername: 'manager-test-admin', adminPassword: 'manager-test-password',
    wechat: {
      appId: 'wx1234567890abcdef', appSecret: 'fake-app-secret', async fetch(target) {
        const code = new URL(target).searchParams.get('js_code');
        return Response.json({ openid: code.startsWith('a-') ? 'staff-fixture-a' : 'staff-fixture-b' });
      },
    },
  };
  const start = async () => {
    service = createCareServer(servedOptions);
    service.server.listen(0, '127.0.0.1');
    await once(service.server, 'listening');
    return 'http://127.0.0.1:' + service.server.address().port;
  };
  let origin = await start();
  async function call(path, { body, token, key } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    if (key) headers['Idempotency-Key'] = key;
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  const login = (code, entry) => call('/api/auth/wechat', { body: { code, entry } });
  const setAccess = (action, accountId) => {
    const result = accessCommand(accountId ? [action, accountId] : [action], database);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };

  const patientA = await login('a-patient', 'patient');
  const patientB = await login('b-patient', 'patient');
  assert.equal(patientA.status, 200);
  assert.equal(patientB.status, 200);
  const order = await call('/api/patient/orders', {
    token: patientA.body.token, key: 'manager-access-booking',
    body: { patient: '临时患者', selfCare: '自理', address: '测试地址', contact: '测试联系人', phone: '03755550186' },
  });
  assert.equal(order.status, 201);
  const path = '/api/manage/orders/' + order.body.order.id;
  const denied = await login('a-no-grant', 'manager');
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'WECHAT_MANAGER_NOT_AUTHORIZED');
  assert.equal(denied.body.accountId, undefined);
  assert.equal((await call(path, { token: patientA.body.token })).status, 403);
  assert.deepEqual(setAccess('list'), []);

  const grant = setAccess('grant', patientA.body.accountId);
  assert.equal(grant.accountId, patientA.body.accountId);
  assert.equal(grant.active, true);
  assert.deepEqual(setAccess('grant', patientA.body.accountId), grant);
  const aOne = await login('a-manager-first', 'manager');
  const aTwo = await login('a-manager-second', 'manager');
  for (const result of [aOne, aTwo]) {
    assert.equal(result.status, 200);
    assert.equal(result.body.role, 'manager');
    assert.equal((await call(path, { token: result.body.token })).body.order.id, order.body.order.id);
    assert.equal((await call('/api/patient/orders', { token: result.body.token })).status, 403);
  }
  assert.notEqual(aOne.body.token, aTwo.body.token);
  assert.equal((await login('b-still-denied', 'manager')).status, 403);
  assert.equal(setAccess('grant', patientB.body.accountId).active, true);
  const b = await login('b-manager', 'manager');
  assert.equal(b.status, 200);

  const revoke = setAccess('revoke', patientA.body.accountId);
  assert.equal(revoke.active, false);
  assert.ok(revoke.revokedAt);
  assert.deepEqual(setAccess('revoke', patientA.body.accountId), revoke);
  for (const result of [aOne, aTwo]) assert.equal((await call(path, { token: result.body.token })).status, 401);
  assert.equal((await login('a-after-revoke', 'manager')).status, 403);
  assert.equal((await call(path, { token: b.body.token })).status, 200);
  assert.equal((await call('/api/patient/orders', { token: patientA.body.token })).body.orders[0].id, order.body.order.id);
  assert.equal(setAccess('list').filter(record => record.active).length, 1);

  await service.close();
  origin = await start();
  assert.equal((await login('a-after-restart', 'manager')).status, 403);
  setAccess('grant', patientA.body.accountId);
  assert.equal((await call(path, { token: aOne.body.token })).status, 401);
  assert.equal((await login('a-after-grant-again', 'manager')).status, 200);
});

test('管理授权工具拒绝隐式数据库目标和无效账号', () => {
  const missing = accessCommand(['list'], '');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /CARE_DB/);
  const invalid = accessCommand(['grant', 'not-an-account'], ':memory:');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /账号标识/);
});
