import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCareServer } from './index.mjs';

const appId = 'wx1234567890abcdef';
const appSecret = 'local-wechat-login-test-secret';
const production = { mode: 'production', adminUsername: 'isolated-admin', adminPassword: 'isolated-admin-test-password' };
const reservation = {
  patient: '微信登录测试', selfCare: '自理', address: '测试地址 1 号', contact: '测试联系人', phone: '03755550196',
};

async function serve(options) {
  const app = createCareServer({ ...production, ...options });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  return {
    close: app.close,
    async request(path, { body, token, key } = {}) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = 'Bearer ' + token;
      if (key) headers['Idempotency-Key'] = key;
      const response = await fetch(origin + path, {
        method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
  };
}

function fakeWechat(codes) {
  const requests = [];
  return {
    requests,
    options: { appId, appSecret, async fetch(url, options) {
      const target = new URL(url);
      assert.equal(target.origin + target.pathname, 'https://api.weixin.qq.com/sns/jscode2session');
      assert.equal(target.searchParams.get('appid'), appId);
      assert.equal(target.searchParams.get('secret'), appSecret);
      assert.equal(target.searchParams.get('grant_type'), 'authorization_code');
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal instanceof AbortSignal);
      const code = target.searchParams.get('js_code');
      requests.push(code);
      const result = codes.get(code);
      codes.delete(code);
      if (result instanceof Error) throw result;
      return Response.json(result ?? { errcode: 40029, errmsg: 'invalid code' });
    } },
  };
}

test('微信首登注册，同一微信跨服务重启仍能查到旧订单，另一账号无权查看', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ninghutong-wechat-login-'));
  let first;
  let restarted;
  t.after(async () => {
    await first?.close();
    await restarted?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const dbPath = join(dir, 'wechat.sqlite');
  const fake = fakeWechat(new Map([
    ['first-code', { openid: 'openid-alpha', session_key: 'wechat-secret-session-a' }],
    ['same-user-code', { openid: 'openid-alpha', session_key: 'wechat-secret-session-b' }],
    ['other-code', { openid: 'openid-beta', session_key: 'wechat-secret-session-c' }],
  ]));
  const options = { dbPath, wechat: fake.options };
  first = await serve(options);
  assert.equal((await first.request('/api/config')).body.features.homeBooking, true);
  const login = await first.request('/api/auth/wechat', { body: { code: 'first-code', entry: 'patient' } });
  assert.equal(login.status, 200);
  assert.deepEqual(Object.keys(login.body).sort(), ['accountId', 'role', 'token']);
  assert.equal(login.body.role, 'patient');
  assert.match(login.body.accountId, /^[a-f0-9]{64}$/);
  const order = await first.request('/api/patient/orders', { body: reservation, token: login.body.token, key: 'wechat-order' });
  assert.equal(order.status, 201);
  const id = order.body.order.id;
  await first.close();

  restarted = await serve(options);
  const again = await restarted.request('/api/auth/wechat', { body: { code: 'same-user-code', entry: 'patient' } });
  assert.equal(again.status, 200);
  assert.equal(again.body.accountId, login.body.accountId);
  assert.notEqual(again.body.token, login.body.token);
  assert.equal((await restarted.request('/api/patient/orders/' + id, { token: again.body.token })).body.order.id, id);
  const another = await restarted.request('/api/auth/wechat', { body: { code: 'other-code', entry: 'patient' } });
  assert.equal(another.status, 200);
  assert.notEqual(another.body.accountId, login.body.accountId);
  assert.equal((await restarted.request('/api/patient/orders/' + id, { token: another.body.token })).status, 404);
  assert.equal((await restarted.request('/api/patient/orders', { token: another.body.token })).body.total, 0);
  assert.equal((await restarted.request('/api/manage/orders', { token: another.body.token })).status, 403);
  const saved = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const accounts = saved.prepare('SELECT owner_key, created_at FROM wechat_patients').all();
    assert.equal(accounts.length, 2);
    assert.ok(accounts.every(account => /^wechat:[a-f0-9]{64}$/.test(account.owner_key) && !Number.isNaN(Date.parse(account.created_at))));
  } finally {
    saved.close();
  }
});

test('登录校验有效范围，微信失败只返回可重试提示，管理端入口无法自行授权', async (t) => {
  assert.throws(() => createCareServer({ ...production, wechat: { appId } }), /CARE_WECHAT_APPID.*CARE_WECHAT_APPSECRET/);
  const fake = fakeWechat(new Map([
    ['manager-code', { openid: 'openid-without-manager-access' }],
    ['invalid-code', { errcode: 40029, errmsg: 'internal provider error' }],
    ['slow-code', { errcode: 45011, errmsg: 'internal rate limit' }],
    ['offline-code', new Error('private provider diagnostics')],
    ['bad-response', { openid: 'broken value' }],
  ]));
  const app = await serve({ wechat: fake.options });
  t.after(app.close);
  async function login(body) { return app.request('/api/auth/wechat', { body }); }
  assert.equal((await login({ code: 'manager-code', entry: 'manager' })).status, 403);
  assert.equal((await login({ code: 'normal-code', entry: 'admin' })).status, 400);
  assert.equal((await login({ code: 'too long '.repeat(50), entry: 'patient' })).status, 400);
  assert.deepEqual(fake.requests, ['manager-code']);
  for (const [code, status] of [['invalid-code', 401], ['slow-code', 429], ['offline-code', 503], ['bad-response', 503]]) {
    const response = await login({ code, entry: 'patient' });
    assert.equal(response.status, status);
    assert.deepEqual(Object.keys(response.body), ['error']);
    assert.doesNotMatch(JSON.stringify(response.body), /provider|openid|session_key|test-secret/);
  }
});
