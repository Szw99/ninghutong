import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createWechatOrderNotices } from './wechat-order-notices.mjs';

const appId = 'wx0123456789abcdef';
const ownerKey = openid => 'wechat:' + createHash('sha256').update(appId + ':' + openid).digest('hex');
const active = ownerKey('staff-active');
const revoked = ownerKey('staff-revoked');
const event = {
  orderId: 'PH20261209ABCDEF0123456789',
  type: 'home',
  occurredAt: '2026-12-09T15:07:00Z',
  patient: '不发送姓名',
  phone: '不发送电话',
  address: '不发送地址',
};
const templates = {
  home: { id: 'home-template', fields: { serviceType: 'thing1', occurredAt: 'time2', orderReference: 'character_string3' } },
  hospital: { id: 'hospital-template', fields: { summary: 'thing4' } },
};
const options = {
  appId, appSecret: 'mock-app-secret', templates,
  recipientOpenids: ['staff-active', 'staff-revoked', 'staff-active'],
  managerAccess: key => key === active,
};

function fakeProvider(...responses) {
  const requests = [];
  return {
    requests,
    fetch: async (url, request) => {
      const body = JSON.parse(request.body);
      requests.push({ url, body, request });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      assert.ok(next, 'unexpected provider request');
      return typeof next === 'number'
        ? new Response('{}', { status: next })
        : Response.json(next);
    },
  };
}

test('微信订阅消息只发给仍有管理权限的已配置值守账号，模板只带业务元数据', async () => {
  const provider = fakeProvider({ access_token: 'token-1', expires_in: 7200 }, { errcode: 0 }, { errcode: 0 });
  const notices = createWechatOrderNotices({ ...options, fetch: provider.fetch });
  assert.deepEqual(notices.templateIds, ['home-template', 'hospital-template']);
  assert.deepEqual(await notices.recipients(), [active]);
  assert.equal((await notices.send(revoked, event)).status, 'skipped');
  assert.equal((await notices.send(ownerKey('unlisted'), event)).status, 'skipped');
  assert.equal(provider.requests.length, 0);
  assert.equal((await notices.send(active, event)).status, 'sent');
  assert.equal((await notices.send(active, { ...event, type: 'hospital' })).status, 'sent');
  assert.equal(provider.requests.length, 3);
  assert.equal(provider.requests[0].url.pathname, '/cgi-bin/stable_token');
  assert.equal(provider.requests[0].body.force_refresh, false);
  assert.equal(provider.requests[1].url.pathname, '/cgi-bin/message/subscribe/send');
  assert.equal(provider.requests[1].url.searchParams.get('access_token'), 'token-1');
  assert.equal(provider.requests[1].request.redirect, 'error');
  assert.deepEqual(provider.requests[1].body, {
    touser: 'staff-active', template_id: 'home-template',
    page: 'pages/detail/index?role=manager&id=' + event.orderId,
    data: {
      thing1: { value: '居家陪护' },
      time2: { value: '2026-12-09 23:07' },
      character_string3: { value: event.orderId },
    },
    miniprogram_state: 'trial', lang: 'zh_CN',
  });
  assert.deepEqual(provider.requests[2].body.data, { thing4: { value: '住院陪护付款成功' } });
});

test('明确拒绝或临时失败返回可处理结果，传输结果不明时不把同一消息自动重发', async () => {
  const provider = fakeProvider(
    new Error('token secret must not be logged'),
    { access_token: 'token-1', expires_in: 7200 },
    { errcode: 40001 }, { access_token: 'token-2', expires_in: 7200 }, { errcode: 0 },
    { errcode: 43101 }, { errcode: 47003 }, { errcode: -1 },
    new Error('socket closed after send'), 502,
  );
  const notices = createWechatOrderNotices({ ...options, fetch: provider.fetch });
  assert.deepEqual(await notices.send(active, event), { status: 'retry', code: 'token_unavailable' });
  assert.equal((await notices.send(active, event)).status, 'sent');
  assert.equal(provider.requests[3].body.force_refresh, true);
  assert.equal(provider.requests[4].url.searchParams.get('access_token'), 'token-2');
  assert.equal((await notices.send(active, event)).status, 'skipped');
  assert.equal((await notices.send(active, event)).status, 'failed');
  assert.equal((await notices.send(active, event)).status, 'retry');
  assert.equal((await notices.send(active, event)).status, 'uncertain');
  assert.equal((await notices.send(active, event)).status, 'uncertain');
  assert.equal(provider.requests.length, 10);
});

test('发出前重新核对值守授权，非法事件和配置被拦截', async () => {
  const provider = fakeProvider();
  let authorized = true;
  const notices = createWechatOrderNotices({ ...options, fetch: provider.fetch, managerAccess: async () => authorized });
  assert.equal(createWechatOrderNotices({ appId, appSecret: 'configured-for-login-only' }), null);
  assert.throws(() => createWechatOrderNotices({ ...options, recipientOpenids: [] }), /值守账号/);
  assert.throws(() => createWechatOrderNotices({ ...options, templates: { home: templates.home } }), /医院陪护模板/);
  assert.throws(() => createWechatOrderNotices({ ...options, templates: {
    ...templates, home: { ...templates.home, fields: { patient: 'name1' } },
  } }), /模板字段/);
  assert.equal((await notices.send(active, { ...event, orderId: 'bad&id=' })).status, 'failed');
  assert.deepEqual(await notices.recipients(), [active, revoked]);
  authorized = false;
  assert.deepEqual(await notices.send(active, event), { status: 'skipped', code: 'manager_not_authorized' });
  assert.equal(provider.requests.length, 0);
});

test('并发通知共用一份微信凭据，等待凭据期间撤权的账号不会收到消息', async () => {
  const requests = [];
  let releaseToken;
  let startedToken;
  const tokenStarted = new Promise(resolve => { startedToken = resolve; });
  const tokenReady = new Promise(resolve => { releaseToken = resolve; });
  let allowed = true;
  const notices = createWechatOrderNotices({
    ...options,
    managerAccess: key => key === active || allowed,
    async fetch(url, request) {
      requests.push({ path: url.pathname, body: JSON.parse(request.body) });
      if (url.pathname.endsWith('/stable_token')) {
        startedToken();
        await tokenReady;
        return Response.json({ access_token: 'shared-token', expires_in: 7200 });
      }
      return Response.json({ errcode: 0 });
    },
  });
  const first = notices.send(revoked, event);
  await tokenStarted;
  const second = notices.send(active, event);
  allowed = false;
  releaseToken();
  const [skipped, sent] = await Promise.all([first, second]);
  assert.equal(skipped.status, 'skipped');
  assert.equal(sent.status, 'sent');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.touser, 'staff-active');
});
