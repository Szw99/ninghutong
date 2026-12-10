import assert from 'node:assert/strict';
import { createCipheriv, createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCareServer } from './index.mjs';
import { hospitalDate } from './hospital-checkout.mjs';
import { openStore } from './store.mjs';
import { createWechatPay } from './wechat-pay.mjs';
import { RequestError } from './validation.mjs';

const appId = 'wx0123456789abcdef';
const agreement = {
  version: 'hospital-formal-v1', title: '正式陪护协议', partyA: '甲方', partyB: '乙方', company: '护理公司',
  notice: '正式协议', sections: [{ title: '一、服务', content: '24 小时生活照护。' }],
};

async function createProductionRefundApp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ninghutong-refund-test-'));
  const dbPath = join(dir, 'refund.sqlite');
  const seed = openStore(dbPath, 'production');
  const managerKey = 'wechat:' + createHash('sha256').update(appId + ':staff-one').digest('hex');
  seed.grantManagerAccess(managerKey);
  seed.close();

  const remotePayments = new Map();
  const remoteRefunds = new Map();
  const refundAttempts = [];
  let nextRefundOutcome = 'PROCESSING';
  let failNextRefund = false;

  const gateway = {
    queryPayment: async id => remotePayments.get(id) || null,
    async createPayment(attempt) {
      remotePayments.set(attempt.orderId, { ...attempt, paid: false, tradeState: 'NOTPAY' });
      return { package: 'prepay_id=wx-' + attempt.orderId };
    },
    readNotification: raw => JSON.parse(raw),
    async createRefund(req) {
      refundAttempts.push(req);
      if (failNextRefund) {
        failNextRefund = false;
        throw new RequestError(503, 'WECHAT_PAY_UNAVAILABLE', '微信退款服务暂时不可用');
      }
      const record = {
        orderId: req.orderId,
        refundId: req.refundId,
        wechatRefundId: '50300000' + refundAttempts.length,
        status: nextRefundOutcome,
        refundCents: req.refundCents,
      };
      remoteRefunds.set(req.refundId, record);
      return record;
    },
    queryRefund: async refundId => remoteRefunds.get(refundId) || null,
    readRefundNotification: raw => JSON.parse(raw),
  };

  const service = createCareServer({
    dbPath,
    mode: 'production',
    adminUsername: 'test-admin',
    adminPassword: 'fixture-password',
    wechat: {
      appId,
      appSecret: 'fixture-secret',
      fetch: async url => Response.json({ openid: new URL(url).searchParams.get('js_code') }),
    },
    payment: { appId, agreement, gateway },
  });
  t.after(async () => {
    service.server.closeAllConnections?.();
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const origin = 'http://127.0.0.1:' + service.server.address().port;

  async function call(path, { token, cookie, body, key } = {}) {
    const response = await fetch(origin + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Connection: 'close',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, data: response.status === 204 ? undefined : await response.json() };
  }

  async function createPaidOrder(patientToken, key) {
    const pay = await call('/patient/hospital-payments', {
      token: patientToken,
      key,
      body: {
        department: '骨科病区', bed: '012', noBed: false,
        patient: '李大爷', selfCare: '半自理', contact: '李女士', phone: '13800138000',
        gender: '女护工', note: '', consent: true,
        tierId: 'standard-day', priceRevision: 1, agreementVersion: agreement.version,
        startDate: hospitalDate.format(new Date()), prepaidDays: 2,
        signature: { strokes: [[[10, 10], [80, 60], [140, 90]]] },
      },
    });
    assert.equal(pay.status, 200);
    const orderId = pay.data.orderId;
    const proof = {
      orderId, openid: 'patient-one', totalCents: 52000,
      transactionId: '420000000000000' + key, paid: true, tradeState: 'SUCCESS',
    };
    remotePayments.set(orderId, proof);
    const settled = await call('/patient/hospital-payments/query', { token: patientToken, body: { id: orderId } });
    assert.equal(settled.status, 200);
    return settled.data.order;
  }

  return {
    call,
    createPaidOrder,
    remoteRefunds,
    refundAttempts,
    setNextRefundOutcome(v) { nextRefundOutcome = v; },
    failNext() { failNextRefund = true; },
  };
}

test('正式退款全链路：申请、驳回必填原因与重提、失败重试、处理中防重与回调完成', async t => {
  const { call, createPaidOrder, remoteRefunds, refundAttempts, setNextRefundOutcome, failNext } = await createProductionRefundApp(t);
  const patient = (await call('/auth/wechat', { body: { code: 'patient-one', entry: 'patient' } })).data.token;
  const manager = (await call('/auth/wechat', { body: { code: 'staff-one', entry: 'manager' } })).data.token;
  const adminLogin = await call('/auth/admin', { body: { username: 'test-admin', password: 'fixture-password' } });
  const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

  const order = await createPaidOrder(patient, 'refund-1');

  // 1) 患者申请退款，不能越权自审
  const applied = await call(`/patient/orders/${order.id}/refund`, { token: patient, body: { reason: '提前出院' } });
  assert.equal(applied.status, 200);
  assert.equal(applied.data.order.status, 'refundRequested');
  assert.equal(applied.data.order.refund.status, 'pending');
  assert.equal((await call(`/manage/orders/${order.id}/refund/approve`, { token: patient, body: {} })).status, 403);

  // 2) 电脑后台驳回：未填原因拦截；填原因后回到 paid，患者可见驳回原因并可重新申请
  const badReject = await call(`/manage/orders/${order.id}/refund/reject`, { cookie: adminCookie, body: { rejectReason: '   ' } });
  assert.equal(badReject.status, 422);
  assert.ok(badReject.data.error.fields.rejectReason);

  const rejected = await call(`/manage/orders/${order.id}/refund/reject`, { cookie: adminCookie, body: { rejectReason: '护工已上岗，请先核实' } });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.order.status, 'paid');
  assert.equal(rejected.data.order.refund.status, 'rejected');
  assert.equal(rejected.data.order.refund.rejectReason, '护工已上岗，请先核实');

  const patientView = await call(`/patient/orders/${order.id}`, { token: patient });
  assert.equal(patientView.data.order.status, 'paid');
  assert.equal(patientView.data.order.refund.rejectReason, '护工已上岗，请先核实');

  const reapplied = await call(`/patient/orders/${order.id}/refund`, { token: patient, body: { reason: '已沟通确认全额退' } });
  assert.equal(reapplied.status, 200);
  assert.equal(reapplied.data.order.status, 'refundRequested');
  assert.equal(reapplied.data.order.refund.status, 'pending');

  // 3) 手机管理端同意退款，模拟微信首次失败 -> 停留在 failed 状态
  failNext();
  const failedAttempt = await call(`/manage/orders/${order.id}/refund/approve`, { token: manager, body: {} });
  assert.equal(failedAttempt.status, 200);
  assert.equal(failedAttempt.data.order.status, 'refundRequested');
  assert.equal(failedAttempt.data.order.refund.status, 'failed');
  assert.match(failedAttempt.data.order.refund.failureMessage, /不可用/);
  const firstRefundId = failedAttempt.data.order.refund.id;

  // 4) 电脑后台重试退款 -> 使用全新 refundId，返回 PROCESSING，重复审批拦截 409
  setNextRefundOutcome('PROCESSING');
  const retried = await call(`/manage/orders/${order.id}/refund/approve`, { cookie: adminCookie, body: {} });
  assert.equal(retried.status, 200);
  assert.equal(retried.data.order.refund.status, 'processing');
  const secondRefundId = retried.data.order.refund.id;
  assert.notEqual(secondRefundId, firstRefundId);
  assert.equal(refundAttempts.length, 2);

  const duplicateApprove = await call(`/manage/orders/${order.id}/refund/approve`, { token: manager, body: {} });
  assert.equal(duplicateApprove.status, 409);

  // 5) 金额不匹配的退款回调拦截 409，合法退款回调完成到账更新三端为已退款
  const badNotice = await call('/wechat/refund/notify', {
    body: { orderId: order.id, refundId: secondRefundId, wechatRefundId: '503000002', status: 'SUCCESS', refundCents: 100 },
  });
  assert.equal(badNotice.status, 409);

  const okNotice = await call('/wechat/refund/notify', {
    body: { orderId: order.id, refundId: secondRefundId, wechatRefundId: '503000002', status: 'SUCCESS', refundCents: 52000 },
  });
  assert.equal(okNotice.status, 204);

  const finalPatient = await call(`/patient/orders/${order.id}`, { token: patient });
  const finalManager = await call(`/manage/orders/${order.id}`, { token: manager });
  assert.equal(finalPatient.data.order.status, 'refunded');
  assert.equal(finalPatient.data.order.payment, 'refunded');
  assert.equal(finalManager.data.order.status, 'refunded');
  assert.equal(finalManager.data.order.refund.status, 'succeeded');

  // 6) 主动查单 sync 同步处理中退款至成功
  const order2 = await createPaidOrder(patient, 'refund-2');
  await call(`/patient/orders/${order2.id}/refund`, { token: patient, body: { reason: '计划变动' } });
  setNextRefundOutcome('PROCESSING');
  const proc = await call(`/manage/orders/${order2.id}/refund/approve`, { cookie: adminCookie, body: {} });
  assert.equal(proc.data.order.refund.status, 'processing');
  remoteRefunds.set(proc.data.order.refund.id, {
    ...remoteRefunds.get(proc.data.order.refund.id), status: 'SUCCESS',
  });
  const synced = await call(`/manage/orders/${order2.id}/refund/sync`, { token: manager, body: {} });
  assert.equal(synced.status, 200);
  assert.equal(synced.data.order.status, 'refunded');
  assert.equal(synced.data.order.refund.status, 'succeeded');
});

test('微信支付 V3 原路退款签名、查单与回调 AES-GCM 解密验签', async () => {
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const now = () => 1_800_000_000_000;
  const ts = String(now() / 1000);
  const serial = 'PUB_KEY_ID_001';
  const apiV3Key = '12345678901234567890123456789012';
  const orderId = 'PH20261210112233445566';
  const refundId = 'RF20261210112233445566';

  function signResponse(data) {
    const body = JSON.stringify(data);
    const nonce = 'platform-nonce';
    const sig = sign('RSA-SHA256', Buffer.from(`${ts}\n${nonce}\n${body}\n`), platform.privateKey).toString('base64');
    return new Response(body, {
      status: 200,
      headers: {
        'Wechatpay-Timestamp': ts, 'Wechatpay-Nonce': nonce,
        'Wechatpay-Serial': serial, 'Wechatpay-Signature': sig,
      },
    });
  }

  const provider = createWechatPay({
    appId, merchantId: '1234567890', merchantSerial: '0123456789ABCDEF',
    merchantPrivateKey: merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    platformPublicKey: platform.publicKey.export({ type: 'spki', format: 'pem' }),
    platformPublicKeyId: serial, apiV3Key,
    notifyUrl: 'https://trial.example.com/api/wechat/pay/notify',
  }, {
    now,
    fetchImpl: async (url, req) => {
      const auth = req.headers.Authorization;
      const fields = Object.fromEntries([...auth.matchAll(/(\w+)="([^"]+)"/g)].map(m => m.slice(1)));
      const msg = [req.method, url.pathname + url.search, fields.timestamp, fields.nonce_str, req.body ?? '', ''].join('\n');
      assert.ok(verify('RSA-SHA256', Buffer.from(msg), merchant.publicKey, Buffer.from(fields.signature, 'base64')));
      if (req.method === 'POST') {
        const body = JSON.parse(req.body);
        assert.equal(body.notify_url, 'https://trial.example.com/api/wechat/refund/notify');
        return signResponse({
          refund_id: '503001001', out_refund_no: refundId, out_trade_no: orderId,
          status: 'PROCESSING', amount: { refund: 52000, total: 52000, currency: 'CNY' },
        });
      }
      return signResponse({
        refund_id: '503001001', out_refund_no: refundId, out_trade_no: orderId,
        status: 'SUCCESS', amount: { refund: 52000, total: 52000, currency: 'CNY' },
      });
    },
  });

  const created = await provider.createRefund({ orderId, refundId, totalCents: 52000, refundCents: 52000, reason: '提前出院' });
  assert.equal(created.status, 'PROCESSING');
  assert.equal(created.wechatRefundId, '503001001');

  const queried = await provider.queryRefund(refundId);
  assert.equal(queried.status, 'SUCCESS');

  const nonce = '123456789012';
  const aad = 'refund';
  const cipher = createCipheriv('aes-256-gcm', apiV3Key, nonce);
  cipher.setAAD(Buffer.from(aad));
  const payload = {
    mchid: '1234567890', out_trade_no: orderId, out_refund_no: refundId,
    refund_id: '503001001', refund_status: 'SUCCESS', amount: { refund: 52000, total: 52000 },
  };
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag()]).toString('base64');
  const raw = JSON.stringify({
    event_type: 'REFUND.SUCCESS', resource_type: 'encrypt-resource',
    resource: { original_type: 'refund', algorithm: 'AEAD_AES_256_GCM', nonce, associated_data: aad, ciphertext },
  });
  const sig = sign('RSA-SHA256', Buffer.from(`${ts}\np-nonce\n${raw}\n`), platform.privateKey).toString('base64');
  const parsed = provider.readRefundNotification(raw, {
    'wechatpay-timestamp': ts, 'wechatpay-nonce': 'p-nonce',
    'wechatpay-serial': serial, 'wechatpay-signature': sig,
  });
  assert.equal(parsed.status, 'SUCCESS');
  assert.equal(parsed.refundCents, 52000);
});
