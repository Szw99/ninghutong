import assert from 'node:assert/strict';
import { createCipheriv, generateKeyPairSync, sign, verify } from 'node:crypto';
import test from 'node:test';
import { createWechatPay } from './wechat-pay.mjs';

const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
const now = () => 1_800_000_000_000;
const timestamp = String(now() / 1000);
const serial = 'PUB_KEY_ID_001';
const config = {
  appId: 'wx1234567890abcdef',
  merchantId: '1234567890',
  merchantSerial: '0123456789ABCDEF',
  merchantPrivateKey: merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  platformPublicKey: platform.publicKey.export({ type: 'spki', format: 'pem' }),
  platformPublicKeyId: serial,
  apiV3Key: '12345678901234567890123456789012',
  notifyUrl: 'https://trial.example.com/api/wechat-pay/notify'
};
const orderId = 'PH202612090123456789ABCDEF';
const successfulTrade = {
  appid: config.appId, mchid: config.merchantId, out_trade_no: orderId, trade_type: 'JSAPI',
  transaction_id: '2026120900010123456789', trade_state: 'SUCCESS', payer: { openid: 'openid-123' },
  amount: { total: 78000, payer_total: 77000, currency: 'CNY', payer_currency: 'CNY' }
};
const normalized = {
  orderId, transactionId: successfulTrade.transaction_id, openid: 'openid-123', totalCents: 78000,
  appid: config.appId, mchid: config.merchantId, paid: true
};

function signedHeaders(body, time = timestamp) {
  const nonce = 'the-platform-nonce';
  return {
    'Wechatpay-Timestamp': time,
    'Wechatpay-Nonce': nonce,
    'Wechatpay-Serial': serial,
    'Wechatpay-Signature': sign('RSA-SHA256', Buffer.from(time + '\n' + nonce + '\n' + body + '\n'), platform.privateKey).toString('base64')
  };
}

function response(data, status = 200) {
  const body = JSON.stringify(data);
  return new Response(body, { status, headers: signedHeaders(body) });
}

function assertOutgoingSignature(url, request) {
  const fields = Object.fromEntries([...request.headers.Authorization.matchAll(/(\w+)="([^"]+)"/g)].map(match => match.slice(1)));
  assert.equal(fields.mchid, config.merchantId);
  assert.equal(fields.serial_no, config.merchantSerial);
  assert.equal(fields.timestamp, timestamp);
  assert.equal(url.origin, 'https://api.mch.weixin.qq.com');
  const message = [request.method, url.pathname + url.search, fields.timestamp, fields.nonce_str, request.body ?? '', ''].join('\n');
  assert.ok(verify('RSA-SHA256', Buffer.from(message), merchant.publicKey, Buffer.from(fields.signature, 'base64')));
  assert.equal(request.redirect, 'error');
}

test('小程序预付经微信签名下单，客户端调起支付参数使用商户私钥独立签名', async () => {
  const provider = createWechatPay(config, { now, fetchImpl: async (url, request) => {
    assertOutgoingSignature(url, request);
    assert.equal(url.pathname, '/v3/pay/transactions/jsapi');
    const body = JSON.parse(request.body);
    assert.deepEqual(body.amount, { total: 78000, currency: 'CNY' });
    assert.deepEqual(body.payer, { openid: 'openid-123' });
    assert.equal(body.appid, config.appId);
    assert.equal(body.mchid, config.merchantId);
    assert.equal(body.out_trade_no, orderId);
    assert.equal(body.notify_url, config.notifyUrl);
    return response({ prepay_id: 'wx-fixture-prepay' });
  } });
  const result = await provider.createPayment({ orderId, openid: 'openid-123', totalCents: 78000 });
  assert.equal(result.package, 'prepay_id=wx-fixture-prepay');
  assert.equal(result.signType, 'RSA');
  const message = [config.appId, result.timeStamp, result.nonceStr, result.package, ''].join('\n');
  assert.ok(verify('RSA-SHA256', Buffer.from(message), merchant.publicKey, Buffer.from(result.paySign, 'base64')));
});

test('查单只接受微信签名响应以及对应 AppID、商户和订单号，未支付只返回未确认', async () => {
  let data = successfulTrade;
  const provider = createWechatPay(config, { now, fetchImpl: async (url, request) => {
    assertOutgoingSignature(url, request);
    assert.equal(url.pathname, '/v3/pay/transactions/out-trade-no/' + orderId);
    assert.equal(url.searchParams.get('mchid'), config.merchantId);
    return response(data);
  } });
  assert.deepEqual(await provider.queryPayment(orderId), { ...normalized, tradeState: 'SUCCESS' });
  data = { ...successfulTrade, trade_state: 'NOTPAY', transaction_id: undefined, payer: undefined, amount: undefined };
  const unpaid = await provider.queryPayment(orderId);
  assert.equal(unpaid.paid, false);
  assert.equal(unpaid.tradeState, 'NOTPAY');
  data = { ...successfulTrade, mchid: '9999999999' };
  await assert.rejects(provider.queryPayment(orderId), { code: 'WECHAT_PAY_INVALID_RESPONSE' });
  data = { ...successfulTrade, out_trade_no: 'OTHER2010' };
  await assert.rejects(provider.queryPayment(orderId), { code: 'WECHAT_PAY_INVALID_RESPONSE' });
  const untrusted = createWechatPay(config, { now, fetchImpl: async () => Response.json(successfulTrade) });
  await assert.rejects(untrusted.queryPayment(orderId), { code: 'WECHAT_PAY_INVALID_RESPONSE' });
  const missing = createWechatPay(config, { now, fetchImpl: async () => response({ code: 'ORDER_NOT_EXIST' }, 404) });
  assert.equal(await missing.queryPayment(orderId), null);
  const unsignedMissing = createWechatPay(config, { now, fetchImpl: async () => Response.json({ code: 'ORDER_NOT_EXIST' }, { status: 404 }) });
  assert.equal(await unsignedMissing.queryPayment(orderId), null);
  const falseMissing = createWechatPay(config, { now, fetchImpl: async () => Response.json({ code: 'NO_AUTH' }, { status: 404 }) });
  await assert.rejects(falseMissing.queryPayment(orderId), { code: 'WECHAT_PAY_UNAVAILABLE' });
  const malformed = createWechatPay(config, { now, fetchImpl: async () => response(null) });
  await assert.rejects(malformed.queryPayment(orderId), { code: 'WECHAT_PAY_INVALID_RESPONSE' });
});

function encryptedNotice(transaction) {
  const nonce = '123456789012';
  const associatedData = 'transaction';
  const cipher = createCipheriv('aes-256-gcm', config.apiV3Key, nonce);
  cipher.setAAD(Buffer.from(associatedData));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(transaction)), cipher.final(), cipher.getAuthTag()]).toString('base64');
  return JSON.stringify({
    resource_type: 'encrypt-resource', event_type: 'TRANSACTION.SUCCESS',
    resource: { original_type: 'transaction', algorithm: 'AEAD_AES_256_GCM', nonce, associated_data: associatedData, ciphertext }
  });
}

test('支付成功回调使用原文验签、AES-GCM 解密并拒绝过期、篡改和不同付款信息', () => {
  const provider = createWechatPay(config, { now, fetchImpl: () => assert.fail('回调验签不能访问外部网络') });
  const body = encryptedNotice(successfulTrade);
  const headers = signedHeaders(body);
  assert.deepEqual(provider.readNotification(Buffer.from(body), headers), normalized);
  assert.throws(() => provider.readNotification(body + ' ', headers), { code: 'WECHAT_PAY_INVALID_NOTIFICATION' });
  assert.throws(() => provider.readNotification(body, signedHeaders(body, String(Number(timestamp) - 301))),
    { code: 'WECHAT_PAY_INVALID_NOTIFICATION' });
  const changed = encryptedNotice({ ...successfulTrade, amount: { total: 78000, currency: 'USD' } });
  assert.throws(() => provider.readNotification(changed, signedHeaders(changed)), { code: 'WECHAT_PAY_INVALID_NOTIFICATION' });
  const wrongKey = createWechatPay({ ...config, apiV3Key: '00000000000000000000000000000000' }, { now });
  assert.throws(() => wrongKey.readNotification(body, headers), { code: 'WECHAT_PAY_INVALID_NOTIFICATION' });
});

test('未提供支付配置时关闭，凭据或通知地址无效时禁止初始化', () => {
  assert.equal(createWechatPay(), null);
  assert.throws(() => createWechatPay({ ...config, merchantSerial: 'invalid"serial' }));
  assert.throws(() => createWechatPay({ ...config, notifyUrl: 'http://trial.example.com/api/notify' }));
  assert.throws(() => createWechatPay({ ...config, notifyUrl: 'https://trial.example.com/api/notify?key=1' }));
});
