import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createCareServer } from './index.mjs';
import { hospitalDate } from './hospital-checkout.mjs';
import { openStore } from './store.mjs';
import { RequestError } from './validation.mjs';

test('居家预约提交和住院付款确认各给授权值守人员发送一条提醒', async t => {
  const appId = 'wx0123456789abcdef';
  const agreement = {
    version: 'hospital-fixture-approved', title: '测试协议', partyA: '甲方', partyB: '乙方', company: '测试护理公司',
    notice: '仅供自动测试', sections: [{ title: '一、服务', content: '自动测试用协议。' }]
  };
  const directory = await mkdtemp(join(tmpdir(), 'ninghutong-wechat-integration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'isolated.sqlite');
  const db = openStore(dbPath, 'production');
  const staffKey = 'wechat:' + createHash('sha256').update(appId + ':staff-one').digest('hex');
  db.grantManagerAccess(staffKey);
  db.close();
  const delivered = [];
  const remoteOrders = new Map();
  const gateway = {
    queryPayment: async id => remoteOrders.get(id) || null,
    async createPayment(attempt) {
      remoteOrders.set(attempt.orderId, { ...attempt, paid: false });
      return { package: 'prepay_id=fixture' };
    },
    readNotification(rawBody, headers) {
      if (headers['x-fixture-notification'] !== 'verified') throw new RequestError(400, 'INVALID', '测试回调验证失败');
      return JSON.parse(rawBody);
    },
  };
  const service = createCareServer({
    dbPath, mode: 'production', adminUsername: 'test-admin', adminPassword: 'fixture-password',
    wechat: { appId, appSecret: 'fixture-secret', fetch: async url =>
      Response.json({ openid: new URL(url).searchParams.get('js_code') }) },
    payment: { appId, agreement, gateway },
    orderNotices: {
      recipientOpenids: ['staff-one', 'staff-unapproved'],
      templates: {
        home: { id: 'home-template', fields: { summary: 'thing1' } },
        hospital: { id: 'hospital-template', fields: { summary: 'thing1' } }
      },
      fetch: async (url, options) => {
        if (url.pathname.endsWith('stable_token')) return Response.json({ access_token: 'fixture-token', expires_in: 7200 });
        assert.equal(url.pathname, '/cgi-bin/message/subscribe/send');
        delivered.push(JSON.parse(options.body));
        return Response.json({ errcode: 0 });
      },
    },
  });
  // Close the running service before the temporary directory is removed.
  t.after(async () => service.close());
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const origin = 'http://127.0.0.1:' + service.server.address().port;
  async function call(path, { token, content, key, verified } = {}) {
    const response = await fetch(origin + '/api' + path, {
      method: content === undefined ? 'GET' : 'POST',
      headers: {
        ...token && { Authorization: 'Bearer ' + token },
        ...key && { 'Idempotency-Key': key },
        ...verified && { 'x-fixture-notification': 'verified' },
      },
      body: content === undefined ? undefined : JSON.stringify(content)
    });
    return { status: response.status, data: response.status === 204 ? undefined : await response.json() };
  }
  async function login(code, entry) {
    const { status, data } = await call('/auth/wechat', { content: { code, entry } });
    assert.equal(status, 200);
    assert.equal(data.openid, undefined);
    return data.token;
  }
  async function expectDeliveries(count) {
    for (let i = 0; i < 60 && delivered.length < count; i++) await delay(10);
    assert.equal(delivered.length, count);
  }
  const patient = await login('patient-one', 'patient');
  const other = await login('patient-two', 'patient');
  const manager = await login('staff-one', 'manager');
  assert.deepEqual((await call('/manage/notice-subscriptions', { token: manager })).data.templateIds, ['home-template', 'hospital-template']);
  assert.equal((await call('/manage/notice-subscriptions', { token: patient })).status, 403);
  const details = { patient: '患者样例', selfCare: '自理', contact: '联系人样例', phone: '13800138000' };
  const reservation = { token: patient, key: 'fixture-home', content: { ...details, address: '样例地址' } };
  assert.equal((await call('/patient/orders', reservation)).status, 201);
  assert.equal((await call('/patient/orders', reservation)).status, 200);
  await expectDeliveries(1);
  assert.equal(delivered[0].template_id, 'home-template');
  const checkout = {
    token: patient, key: 'fixture-pay',
    content: { ...details, department: '骨科病区', bed: '012', gender: '女护工', consent: true,
      tierId: 'standard-day', priceRevision: 1, agreementVersion: agreement.version,
      startDate: hospitalDate.format(new Date()), prepaidDays: 3, amount: 1,
      signature: { strokes: [[[110, 160], [280, 560], [620, 345]]] } }
  };
  const endpoint = '/patient/hospital-payments';
  const started = await call(endpoint, checkout);
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const id = started.data.orderId;
  assert.equal(started.data.order, undefined);
  assert.equal(remoteOrders.get(id).totalCents, 78000);
  assert.equal((await call(endpoint, checkout)).data.orderId, id);
  assert.equal((await call('/manage/orders/' + id, { token: manager })).status, 404);
  assert.equal((await call(endpoint + '/query', { token: other, content: { id } })).status, 404);
  assert.equal((await call(endpoint + '/query', { token: patient, content: { requestKey: 'fixture-pay' } })).data.paid, false);
  const proof = { ...remoteOrders.get(id), transactionId: '420000000000000000001', paid: true };
  assert.equal((await call('/wechat/pay/notify', { content: proof })).status, 400);
  assert.equal((await call('/wechat/pay/notify', { content: { ...proof, totalCents: 1 }, verified: true })).status, 409);
  await expectDeliveries(1);
  remoteOrders.set(id, proof);
  const [queried, notified] = await Promise.all([
    call(endpoint + '/query', { token: patient, content: { id } }),
    call('/wechat/pay/notify', { content: proof, verified: true })
  ]);
  assert.equal(queried.data.order.id, id);
  assert.equal(notified.status, 204);
  assert.equal((await call('/wechat/pay/notify', { content: proof, verified: true })).status, 204);
  assert.equal((await call(endpoint, checkout)).data.order.id, id);
  await expectDeliveries(2);
  assert.deepEqual(delivered.map(message => message.touser), ['staff-one', 'staff-one']);
  assert.equal(delivered[1].template_id, 'hospital-template');
  assert.ok(delivered[1].page.endsWith(id));
  assert.doesNotMatch(JSON.stringify(delivered), /样例|13800138000/);
  const detailsResult = await call('/manage/orders/' + id, { token: manager });
  assert.equal(detailsResult.data.order.amount, 780);
  assert.equal(detailsResult.data.order.hospitalQuote.prepaidDays, 3);
  await service.close();
});
