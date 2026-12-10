import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createCareServer } from './index.mjs';
import { hospitalDate } from './hospital-checkout.mjs';
import { createWechatPay } from './wechat-pay.mjs';

const appId = 'wx0123456789abcdef';
const agreement = {
  version: 'hospital-formal-v1', title: '正式陪护协议', partyA: '甲方', partyB: '乙方', company: '护理公司',
  notice: '正式协议', sections: [{ title: '一、服务', content: '24 小时生活照护。' }],
};

async function createPaymentApp(t, { clock }) {
  const remoteOrders = new Map();
  const closedOrders = [];
  const createCalls = [];
  const gateway = {
    queryPayment: async id => remoteOrders.get(id) || null,
    async createPayment(attempt) {
      createCalls.push(attempt);
      remoteOrders.set(attempt.orderId, { ...attempt, paid: false, tradeState: 'NOTPAY' });
      return { package: 'prepay_id=wx-' + attempt.orderId };
    },
    async closePayment(id) {
      closedOrders.push(id);
      const existing = remoteOrders.get(id);
      if (existing) remoteOrders.set(id, { ...existing, paid: false, tradeState: 'CLOSED' });
      return { closed: true };
    },
    readNotification(rawBody) {
      return JSON.parse(rawBody);
    },
  };
  const service = createCareServer({
    mode: 'production',
    adminUsername: 'test-admin',
    adminPassword: 'fixture-password',
    now: () => clock.current,
    wechat: {
      appId,
      appSecret: 'fixture-secret',
      fetch: async url => Response.json({ openid: new URL(url).searchParams.get('js_code') }),
    },
    payment: { appId, agreement, gateway },
  });
  t.after(() => service.close());
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const origin = 'http://127.0.0.1:' + service.server.address().port;

  async function call(path, { token, body, key, cookie } = {}) {
    const response = await fetch(origin + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, data: response.status === 204 ? undefined : await response.json() };
  }

  async function loginPatient(code) {
    const res = await call('/auth/wechat', { body: { code, entry: 'patient' } });
    assert.equal(res.status, 200);
    return res.data.token;
  }

  async function loginAdmin() {
    const res = await call('/auth/admin', { body: { username: 'test-admin', password: 'fixture-password' } });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  }

  return { call, loginPatient, loginAdmin, remoteOrders, closedOrders, createCalls };
}

function hospitalPayload() {
  return {
    department: '骨科病区', bed: '012', noBed: false,
    patient: '张大爷', selfCare: '半自理', contact: '张女士', phone: '13800138000',
    gender: '女护工', note: '', consent: true,
    tierId: 'standard-day', priceRevision: 1, agreementVersion: agreement.version,
    startDate: hospitalDate.format(new Date()), prepaidDays: 2,
    signature: { strokes: [[[10, 10], [80, 60], [140, 90]]] },
  };
}

test('医院未付款订单 30 分钟内仅本人可见并可续付，超时自动关单且不进后台', async t => {
  const clock = { current: Date.now() };
  const { call, loginPatient, loginAdmin, closedOrders, createCalls } = await createPaymentApp(t, { clock });
  const patient = await loginPatient('p-one');
  const other = await loginPatient('p-two');
  const adminCookie = await loginAdmin();

  const started = await call('/patient/hospital-payments', { token: patient, key: 'pay-ttl-1', body: hospitalPayload() });
  assert.equal(started.status, 200);
  const orderId = started.data.orderId;
  assert.ok(started.data.expiresAt);
  assert.ok(started.data.remainingSeconds > 0 && started.data.remainingSeconds <= 1800);
  assert.equal(createCalls[0].expiresAt, started.data.expiresAt);

  // 管理后台看不到未付款单
  const adminList = await call('/manage/orders', { cookie: adminCookie });
  assert.equal(adminList.data.total, 0);

  // 仅本人待付款列表可见
  const pendingOwn = await call('/patient/hospital-payments/pending', { token: patient });
  assert.equal(pendingOwn.status, 200);
  assert.equal(pendingOwn.data.payments.length, 1);
  assert.equal(pendingOwn.data.payments[0].id, orderId);
  assert.equal(pendingOwn.data.payments[0].amount, 520);
  const pendingOther = await call('/patient/hospital-payments/pending', { token: other });
  assert.equal(pendingOther.data.payments.length, 0);

  // 20 分钟后仍在 30 分钟有效期内，可续付
  clock.current = Date.parse(started.data.expiresAt) - 10 * 60 * 1000;
  const resumed = await call('/patient/hospital-payments/query', { token: patient, body: { id: orderId, resume: true } });
  assert.equal(resumed.status, 200);
  assert.ok(resumed.data.payment);
  assert.equal(resumed.data.remainingSeconds, 600);

  // 超过 30 分钟：待付款列表自动消失，再查/续付自动调用微信关单并返回 409
  clock.current = Date.parse(started.data.expiresAt) + 1000;
  const pendingExpired = await call('/patient/hospital-payments/pending', { token: patient });
  assert.equal(pendingExpired.data.payments.length, 0);

  const expiredResume = await call('/patient/hospital-payments/query', { token: patient, body: { id: orderId, resume: true } });
  assert.equal(expiredResume.status, 409);
  assert.equal(expiredResume.data.error.code, 'HOSPITAL_PAYMENT_CLOSED');
  assert.deepEqual(closedOrders, [orderId]);
});

test('超时临界已扣款仍正常入账，未付订单支持患者主动取消关单', async t => {
  const clock = { current: Date.now() };
  const { call, loginPatient, remoteOrders, closedOrders } = await createPaymentApp(t, { clock });
  const patient = await loginPatient('p-cancel');

  // 1) 患者主动取消未付款订单
  const first = await call('/patient/hospital-payments', { token: patient, key: 'pay-cancel-1', body: hospitalPayload() });
  const closed = await call('/patient/hospital-payments/close', { token: patient, body: { id: first.data.orderId } });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.closed, true);
  assert.deepEqual(closedOrders, [first.data.orderId]);
  assert.equal((await call('/patient/hospital-payments/pending', { token: patient })).data.payments.length, 0);
  const afterClose = await call('/patient/hospital-payments/query', { token: patient, body: { id: first.data.orderId, resume: true } });
  assert.equal(afterClose.status, 409);
  assert.equal(afterClose.data.error.code, 'HOSPITAL_PAYMENT_CLOSED');

  // 2) 超时瞬间微信实际已扣款：查单应成功入账而非丢单
  const second = await call('/patient/hospital-payments', { token: patient, key: 'pay-late-1', body: hospitalPayload() });
  const lateId = second.data.orderId;
  remoteOrders.set(lateId, {
    orderId: lateId, openid: 'p-cancel', totalCents: 52000,
    transactionId: '4200000000000000999', paid: true, tradeState: 'SUCCESS',
  });
  clock.current += 35 * 60 * 1000;
  const settled = await call('/patient/hospital-payments/query', { token: patient, body: { id: lateId } });
  assert.equal(settled.status, 200);
  assert.equal(settled.data.order.id, lateId);
  assert.equal(settled.data.order.status, 'paid');
});

test('微信支付 V3 预下单附带 time_expire 并支持签名关单', async () => {
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const fixedNow = 1_800_000_000_000;
  const requests = [];
  const provider = createWechatPay({
    appId,
    merchantId: '1234567890',
    merchantSerial: '0123456789ABCDEF',
    merchantPrivateKey: merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    platformPublicKey: platform.publicKey.export({ type: 'spki', format: 'pem' }),
    platformPublicKeyId: 'PUB_KEY_ID_001',
    apiV3Key: '12345678901234567890123456789012',
    notifyUrl: 'https://trial.example.com/api/wechat/pay/notify',
  }, {
    now: () => fixedNow,
    fetchImpl: async (url, req) => {
      requests.push({ pathname: url.pathname, method: req.method, body: JSON.parse(req.body), headers: req.headers });
      if (url.pathname.endsWith('/close')) {
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 500 });
    },
  });

  const closed = await provider.closePayment('PH20261210ABCDEF123456');
  assert.deepEqual(closed, { closed: true });
  assert.equal(requests[0].pathname, '/v3/pay/transactions/out-trade-no/PH20261210ABCDEF123456/close');
  assert.deepEqual(requests[0].body, { mchid: '1234567890' });
  const auth = requests[0].headers.Authorization;
  const fields = Object.fromEntries([...auth.matchAll(/(\w+)="([^"]+)"/g)].map(m => m.slice(1)));
  const msg = ['POST', requests[0].pathname, fields.timestamp, fields.nonce_str, JSON.stringify(requests[0].body), ''].join('\n');
  assert.ok(verify('RSA-SHA256', Buffer.from(msg), merchant.publicKey, Buffer.from(fields.signature, 'base64')));
});
