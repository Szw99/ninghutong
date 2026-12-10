import { createDecipheriv, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { RequestError } from './validation.mjs';

const apiOrigin = 'https://api.mch.weixin.qq.com';
const paymentPath = '/v3/pay/transactions';
const refundPath = '/v3/refund/domestic/refunds';
const signatureType = 'WECHATPAY2-SHA256-RSA2048';
const maxSignatureAge = 300;
const orderPattern = /^[A-Za-z0-9_|*-]{6,32}$/;
const refundIdPattern = /^[A-Za-z0-9_|*-]{6,64}$/;
const openidPattern = /^[A-Za-z0-9_-]{1,128}$/;
const notPaidStates = new Set(['REFUND', 'NOTPAY', 'CLOSED', 'REVOKED', 'USERPAYING', 'PAYERROR']);
const refundStates = new Set(['SUCCESS', 'PROCESSING', 'CLOSED', 'ABNORMAL']);
const refundNoticeEvents = new Set(['REFUND.SUCCESS', 'REFUND.ABNORMAL', 'REFUND.CLOSED']);
const closeableErrorCodes = new Set(['ORDER_NOT_EXIST', 'ORDER_CLOSED']);

function formatChinaRfc3339(timestampMs) {
  const shifted = new Date(timestampMs + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 19) + '+08:00';
}

function invalidResponse() {
  return new RequestError(502, 'WECHAT_PAY_INVALID_RESPONSE', '微信支付返回的信息未通过核验，请稍后查询。');
}

function unavailable() {
  return new RequestError(503, 'WECHAT_PAY_UNAVAILABLE', '微信支付暂时不可用，请稍后重试。');
}

function invalidNotification() {
  return new RequestError(400, 'WECHAT_PAY_INVALID_NOTIFICATION', '微信支付通知校验未通过。');
}

function header(headers, name) {
  if (typeof headers?.get === 'function') return headers.get(name);
  return Object.entries(headers || {}).find(([key]) => key.toLowerCase() === name)?.[1];
}

function signatureMessage(parts) {
  return Buffer.from([...parts, ''].join('\n'));
}

function normalizeTrade(data, { appId, merchantId }, error, orderId) {
  if (data?.appid !== appId || data.mchid !== merchantId
      || typeof data.out_trade_no !== 'string' || !orderPattern.test(data.out_trade_no)
      || (orderId && data.out_trade_no !== orderId)) throw error();
  const paid = data.trade_state === 'SUCCESS';
  if (!paid && !notPaidStates.has(data.trade_state)) throw error();
  if (paid && (data.trade_type !== 'JSAPI'
      || typeof data.transaction_id !== 'string' || !/^\d{1,32}$/.test(data.transaction_id)
      || typeof data.payer?.openid !== 'string' || !openidPattern.test(data.payer.openid)
      || !Number.isSafeInteger(data.amount?.total) || data.amount.total <= 0
      || data.amount.currency !== 'CNY' || (data.amount.payer_currency && data.amount.payer_currency !== 'CNY'))) throw error();
  return {
    orderId: data.out_trade_no, transactionId: data.transaction_id ?? null,
    openid: data.payer?.openid ?? null, totalCents: data.amount?.total ?? null,
    appid: data.appid, mchid: data.mchid, paid
  };
}

function parseJson(bytes, error) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw error();
  }
}

function normalizeRefund(data, { merchantId }, error, { refundId, orderId } = {}) {
  const status = data?.status || data?.refund_status;
  if (typeof data?.out_refund_no !== 'string' || !refundIdPattern.test(data.out_refund_no)
      || (refundId && data.out_refund_no !== refundId)
      || typeof data?.out_trade_no !== 'string' || !orderPattern.test(data.out_trade_no)
      || (orderId && data.out_trade_no !== orderId)
      || (data.mchid && data.mchid !== merchantId)
      || typeof data?.refund_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.refund_id)
      || !refundStates.has(status)
      || !Number.isSafeInteger(data?.amount?.refund) || data.amount.refund <= 0
      || (data.amount.currency && data.amount.currency !== 'CNY')) {
    throw error();
  }
  return {
    orderId: data.out_trade_no,
    refundId: data.out_refund_no,
    wechatRefundId: data.refund_id,
    status,
    refundCents: data.amount.refund,
  };
}

function decodeResource(notification, key, { events, originalType }) {
  const { resource } = notification || {};
  if (!events.has(notification?.event_type) || notification.resource_type !== 'encrypt-resource'
      || resource?.original_type !== originalType || resource.algorithm !== 'AEAD_AES_256_GCM'
      || typeof resource.nonce !== 'string' || Buffer.byteLength(resource.nonce) !== 12
      || (resource.associated_data !== undefined && typeof resource.associated_data !== 'string')
      || typeof resource.ciphertext !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(resource.ciphertext)) throw invalidNotification();
  const bytes = Buffer.from(resource.ciphertext, 'base64');
  if (bytes.length <= 16) throw invalidNotification();
  let plaintext;
  try {
    const decrypt = createDecipheriv('aes-256-gcm', key, resource.nonce);
    decrypt.setAAD(Buffer.from(resource.associated_data || ''));
    decrypt.setAuthTag(bytes.subarray(-16));
    plaintext = Buffer.concat([decrypt.update(bytes.subarray(0, -16)), decrypt.final()]);
  } catch {
    throw invalidNotification();
  }
  return parseJson(plaintext, invalidNotification);
}

function decodeNotice(notification, key) {
  return decodeResource(notification, key, { events: new Set(['TRANSACTION.SUCCESS']), originalType: 'transaction' });
}

function decodeRefundNotice(notification, key) {
  return decodeResource(notification, key, { events: refundNoticeEvents, originalType: 'refund' });
}

function paymentKeys(config) {
  const notifyUrl = typeof config.notifyUrl === 'string' && URL.parse(config.notifyUrl);
  if (typeof config.appId !== 'string' || !/^wx[0-9a-f]{16}$/.test(config.appId)
      || typeof config.merchantId !== 'string' || !/^\d{1,32}$/.test(config.merchantId)
      || typeof config.merchantSerial !== 'string' || !/^[0-9A-Fa-f]{1,64}$/.test(config.merchantSerial)
      || typeof config.platformPublicKeyId !== 'string' || !/^(?:PUB_KEY_ID_[A-Za-z0-9]+|[0-9A-Fa-f]{1,64})$/.test(config.platformPublicKeyId)
      || typeof config.apiV3Key !== 'string' || Buffer.byteLength(config.apiV3Key) !== 32
      || !notifyUrl || notifyUrl.protocol !== 'https:' || notifyUrl.username || notifyUrl.password
      || notifyUrl.search || notifyUrl.hash || notifyUrl.port || notifyUrl.href.length > 255) {
    throw new Error('微信支付配置不完整，请核对商户号、证书序列号、支付公钥、APIv3 密钥和 HTTPS 回调地址。');
  }
  try {
    const privateKey = createPrivateKey(config.merchantPrivateKey);
    const publicKey = createPublicKey(config.platformPublicKey);
    if ([privateKey, publicKey].some(key => key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 2048)) {
      throw new Error('not RSA-2048');
    }
    const refundNotifyUrl = config.refundNotifyUrl
      ? URL.parse(config.refundNotifyUrl)
      : new URL('/api/wechat/refund/notify', notifyUrl.origin);
    if (!refundNotifyUrl || refundNotifyUrl.protocol !== 'https:' || refundNotifyUrl.username || refundNotifyUrl.password
        || refundNotifyUrl.search || refundNotifyUrl.hash || refundNotifyUrl.port || refundNotifyUrl.href.length > 255) {
      throw new Error('微信退款回调地址无效');
    }
    return { privateKey, publicKey, apiV3Key: Buffer.from(config.apiV3Key), notifyUrl: notifyUrl.href, refundNotifyUrl: refundNotifyUrl.href };
  } catch {
    throw new Error('微信支付 RSA 密钥无法读取，请核对商户私钥和微信支付公钥。');
  }
}

export function createWechatPay(config, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  if (config == null) return null;
  const { appId, merchantId, merchantSerial, platformPublicKeyId } = config;
  const { privateKey, publicKey, apiV3Key, notifyUrl, refundNotifyUrl } = paymentKeys(config);
  const timestamp = () => Math.floor(now() / 1000).toString();
  const nonce = () => randomBytes(16).toString('hex');
  const signed = parts => sign('RSA-SHA256', signatureMessage(parts), privateKey).toString('base64');

  function verifyMessage(bytes, headers, error) {
    const requestTime = header(headers, 'wechatpay-timestamp');
    const requestNonce = header(headers, 'wechatpay-nonce');
    const signature = header(headers, 'wechatpay-signature');
    const serial = header(headers, 'wechatpay-serial');
    const type = header(headers, 'wechatpay-signature-type');
    if (serial !== platformPublicKeyId || (type && type !== signatureType)
        || typeof requestTime !== 'string' || !/^\d{1,12}$/.test(requestTime)
        || Math.abs(Number(timestamp()) - Number(requestTime)) > maxSignatureAge
        || typeof requestNonce !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(requestNonce)
        || typeof signature !== 'string' || !/^[A-Za-z0-9+/]{342}==$/.test(signature)) throw error();
    const message = Buffer.concat([signatureMessage([requestTime, requestNonce]), bytes, Buffer.from('\n')]);
    if (!verify('RSA-SHA256', message, publicKey, Buffer.from(signature, 'base64'))) throw error();
  }

  async function request(method, path, payload) {
    const url = new URL(path, apiOrigin);
    const time = timestamp();
    const salt = nonce();
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const signature = signed([method, url.pathname + url.search, time, salt, body]);
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'Ninghutong/1.0',
      'Wechatpay-Serial': platformPublicKeyId,
      Authorization: signatureType + ' mchid="' + merchantId + '",nonce_str="' + salt + '",timestamp="' + time
        + '",serial_no="' + merchantSerial + '",signature="' + signature + '"'
    };
    let response;
    let bytes;
    try {
      response = await fetchImpl(url, { method, headers, body: body || undefined, signal: AbortSignal.timeout(5000), redirect: 'error' });
      bytes = Buffer.from(await response.arrayBuffer());
    } catch {
      throw unavailable();
    }
    if (!response.ok) {
      // WeChat may return unsigned errors. A precise absent-order response permits
      // creating the same merchant order number, but cannot approve any payment.
      if (method === 'GET' && response.status === 404
          && parseJson(bytes, invalidResponse)?.code === 'ORDER_NOT_EXIST') return null;
      if (method === 'POST' && path.endsWith('/close')) {
        const code = bytes.length ? parseJson(bytes, unavailable)?.code : '';
        if (closeableErrorCodes.has(code)) return null;
      }
      throw unavailable();
    }
    if (response.status === 204 || !bytes.length) return null;
    verifyMessage(bytes, response.headers, invalidResponse);
    const result = parseJson(bytes, invalidResponse);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw invalidResponse();
    return result;
  }

  function validateOrderId(orderId) {
    if (typeof orderId !== 'string' || !orderPattern.test(orderId)) {
      throw new RequestError(422, 'WECHAT_PAY_INVALID_ORDER', '支付订单号无效。');
    }
  }

  return {
    async createPayment({ orderId, openid, totalCents, expiresAt }) {
      validateOrderId(orderId);
      if (typeof openid !== 'string' || !openidPattern.test(openid)
          || !Number.isSafeInteger(totalCents) || totalCents <= 0 || totalCents > 2_147_483_647) {
        throw new RequestError(422, 'WECHAT_PAY_INVALID_ORDER', '支付身份或应付金额无效。');
      }
      const payload = {
        appid: appId, mchid: merchantId, description: '医院陪护预付',
        out_trade_no: orderId, notify_url: notifyUrl,
        amount: { total: totalCents, currency: 'CNY' }, payer: { openid },
      };
      if (expiresAt) {
        const expireMs = typeof expiresAt === 'number' ? expiresAt : Date.parse(expiresAt);
        if (Number.isFinite(expireMs)) payload.time_expire = formatChinaRfc3339(expireMs);
      }
      const result = await request('POST', paymentPath + '/jsapi', payload);
      if (typeof result?.prepay_id !== 'string' || !/^[A-Za-z0-9_-]{1,118}$/.test(result.prepay_id)) throw invalidResponse();
      const timeStamp = timestamp();
      const nonceStr = nonce();
      const paymentPackage = 'prepay_id=' + result.prepay_id;
      return { timeStamp, nonceStr, package: paymentPackage, signType: 'RSA', paySign: signed([appId, timeStamp, nonceStr, paymentPackage]) };
    },

    async closePayment(orderId) {
      validateOrderId(orderId);
      await request('POST', paymentPath + '/out-trade-no/' + encodeURIComponent(orderId) + '/close', { mchid: merchantId });
      return { closed: true };
    },

    async queryPayment(orderId) {
      validateOrderId(orderId);
      const data = await request('GET', paymentPath + '/out-trade-no/' + encodeURIComponent(orderId) + '?mchid=' + merchantId);
      return data === null ? null : {
        ...normalizeTrade(data, config, invalidResponse, orderId), tradeState: data.trade_state
      };
    },

    async createRefund({ orderId, refundId, totalCents, refundCents, reason = '医院陪护退款' }) {
      validateOrderId(orderId);
      if (typeof refundId !== 'string' || !refundIdPattern.test(refundId)
          || !Number.isSafeInteger(totalCents) || totalCents <= 0
          || !Number.isSafeInteger(refundCents) || refundCents <= 0 || refundCents > totalCents) {
        throw new RequestError(422, 'WECHAT_REFUND_INVALID', '退款单号或金额无效。');
      }
      const data = await request('POST', refundPath, {
        out_trade_no: orderId,
        out_refund_no: refundId,
        reason: String(reason).slice(0, 80),
        notify_url: refundNotifyUrl,
        amount: { refund: refundCents, total: totalCents, currency: 'CNY' },
      });
      return normalizeRefund(data, config, invalidResponse, { refundId, orderId });
    },

    async queryRefund(refundId) {
      if (typeof refundId !== 'string' || !refundIdPattern.test(refundId)) {
        throw new RequestError(422, 'WECHAT_REFUND_INVALID', '退款单号无效。');
      }
      const data = await request('GET', refundPath + '/' + encodeURIComponent(refundId));
      return data === null ? null : normalizeRefund(data, config, invalidResponse, { refundId });
    },

    readNotification(rawBody, headers) {
      if (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') throw invalidNotification();
      const bytes = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
      verifyMessage(bytes, headers, invalidNotification);
      const data = decodeNotice(parseJson(bytes, invalidNotification), apiV3Key);
      const trade = normalizeTrade(data, config, invalidNotification);
      if (!trade.paid) throw invalidNotification();
      return trade;
    },

    readRefundNotification(rawBody, headers) {
      if (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') throw invalidNotification();
      const bytes = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
      verifyMessage(bytes, headers, invalidNotification);
      const data = decodeRefundNotice(parseJson(bytes, invalidNotification), apiV3Key);
      return normalizeRefund(data, config, invalidNotification);
    }
  };
}
