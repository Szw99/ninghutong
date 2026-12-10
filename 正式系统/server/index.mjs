import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { realpath, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { databaseOptions } from './database-config.mjs';
import {
  hospitalAgreement, hospitalCheckoutFrom, hospitalPriceUpdateFrom, hospitalQuoteFor, hospitalScheduleFrom,
  scheduledHospitalAgreement,
} from './hospital-checkout.mjs';
import { openStore, sessionSeconds } from './store.mjs';
import { wechatLoginService } from './wechat-login.mjs';
import { createWechatPay } from './wechat-pay.mjs';
import { createWechatOrderNotices } from './wechat-order-notices.mjs';
import { createOrderNoticeWorker } from './order-notice-worker.mjs';
import {
  demoHospitalFieldsFrom, demoRefundReasonFrom, homeFieldsFrom, listFiltersFrom, RequestError, requestKeyFrom,
} from './validation.mjs';
import { systemSettingsUpdateFrom } from './system-settings.mjs';
import { paymentExpiryMs as defaultPaymentExpiryMs } from './wechat-payment-storage.mjs';
import { refundReasonFrom, rejectReasonFrom } from './order-refunds.mjs';

const sessionCookie = 'care_session';
const hashPassword = promisify(scrypt);
const defaultAdmin = { username: 'dev-admin', password: 'dev-care-2026' };
const localIdentities = new Map([
  ['patient', { key: 'local-patient', role: 'patient' }],
  ['patient-other', { key: 'local-patient-other', role: 'patient' }],
  ['manager', { key: 'local-manager', role: 'manager' }],
]);
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const types = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.webp', 'image/webp'], ['.jpg', 'image/jpeg'],
  ['.ico', 'image/x-icon'], ['.woff2', 'font/woff2'],
]);

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function notFound() {
  return new RequestError(404, 'NOT_FOUND', '未找到对应内容');
}

async function rawBodyFrom(request, maxBytes) {
  if (Number(request.headers['content-length']) > maxBytes) {
    throw new RequestError(413, 'BODY_TOO_LARGE', '提交内容过长');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new RequestError(413, 'BODY_TOO_LARGE', '提交内容过长');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function bodyFrom(request, maxBytes = 16 * 1024) {
  const raw = await rawBodyFrom(request, maxBytes);
  try {
    const body = JSON.parse(raw.toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // The API accepts a JSON object with named form fields.
  }
  throw new RequestError(400, 'INVALID_JSON', '请求格式无效');
}

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function localRequest(request) {
  return isLoopback(request.socket.remoteAddress)
    && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i.test(request.headers.host ?? '');
}

function adminLoginAddress(request, trustLocalProxy) {
  const address = request.socket.remoteAddress;
  const forwarded = request.headers['x-forwarded-for'];
  return trustLocalProxy && isLoopback(address) && typeof forwarded === 'string' && isIP(forwarded)
    ? forwarded : address;
}

function verifyOrigin(request) {
  if (!request.headers.origin) return;
  try {
    const origin = new URL(request.headers.origin);
    if ((origin.protocol === 'http:' || origin.protocol === 'https:')
      && origin.host.toLowerCase() === request.headers.host?.toLowerCase()) return;
  } catch {
    // Reject opaque and malformed origins for browser writes.
  }
  throw new RequestError(403, 'ORIGIN_NOT_ALLOWED', '当前页面不能执行该操作');
}

function tokenFrom(request) {
  if (request.headers.authorization) {
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization)?.[1];
    return token && tokenPattern.test(token) ? token : '';
  }
  for (const item of (request.headers.cookie ?? '').split(';')) {
    const cookie = item.trim();
    if (cookie.startsWith(sessionCookie + '=')) {
      const token = cookie.slice(sessionCookie.length + 1);
      return tokenPattern.test(token) ? token : '';
    }
  }
  return '';
}

function makeCookie(token, maxAge, mode) {
  return sessionCookie + '=' + token + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + maxAge
    + (mode === 'production' ? '; Secure' : '');
}

async function mustAuthenticate(store, request, allowed) {
  const session = await store.session(tokenFrom(request));
  if (!session) throw new RequestError(401, 'UNAUTHENTICATED', '请先登录');
  if (allowed && !allowed.includes(session.role)) {
    throw new RequestError(403, 'FORBIDDEN', '当前账号没有操作权限');
  }
  return session;
}

function checkAdminFactory(username, password) {
  const limit = 8;
  const windowMs = 15 * 60 * 1000;
  const buckets = new Map();
  const pending = new Map();
  const salt = randomBytes(16);
  const secret = scryptSync(password, salt, 32);
  const usernameHash = createHash('sha256').update(username).digest();
  async function checkCredentials(address, input) {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.until <= now) buckets.delete(key);
    }
    const current = buckets.get(address);
    if (current?.failures >= limit) {
      throw new RequestError(429, 'TOO_MANY_ATTEMPTS', '登录尝试过多，请稍后重试');
    }
    const enteredName = typeof input.username === 'string' ? input.username.trim() : '';
    const enteredPassword = typeof input.password === 'string' ? input.password : '';
    const matchName = timingSafeEqual(usernameHash, createHash('sha256').update(enteredName).digest());
    const matchPassword = timingSafeEqual(secret, await hashPassword(enteredPassword.slice(0, 1024), salt, 32));
    if (!matchName || !matchPassword || enteredPassword.length > 1024) {
      buckets.set(address, { failures: (current?.failures ?? 0) + 1, until: current?.until ?? now + windowMs });
      throw new RequestError(401, 'INVALID_CREDENTIALS', '账号或密码不正确，请重新输入');
    }
    buckets.delete(address);
  }
  return async (address, input) => {
    // Keep the order of checks for each address so concurrent requests count toward the same failure limit.
    const previous = pending.get(address);
    const check = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() => checkCredentials(address, input));
    pending.set(address, check);
    try {
      await check;
    } finally {
      if (pending.get(address) === check) pending.delete(address);
    }
  };
}

async function staticView(request, response, pathname, prefix, root) {
  if (request.method !== 'GET' && request.method !== 'HEAD') throw notFound();
  if (pathname === '/' || pathname === prefix) {
    response.writeHead(302, { Location: prefix + '/' });
    response.end();
    return;
  }
  if (!pathname.startsWith(prefix + '/')) throw notFound();
  let asset;
  try {
    asset = decodeURIComponent(pathname.slice(prefix.length + 1)) || 'index.html';
  } catch {
    throw notFound();
  }
  if (asset.includes('\\') || asset.includes(':') || asset === 'package.json'
      || asset.split('/').some((part) => part.startsWith('.'))) {
    throw notFound();
  }
  const contentType = types.get(extname(asset));
  if (!contentType) throw notFound();

  let content;
  try {
    const directory = await realpath(root);
    const path = await realpath(resolve(directory, asset));
    const rel = relative(directory, path);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw notFound();
    content = await readFile(path);
  } catch (error) {
    if (error instanceof RequestError || ['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) throw notFound();
    throw error;
  }

  response.writeHead(200, {
    'Cache-Control': 'no-cache',
    'Content-Length': content.length,
    'Content-Type': contentType,
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  response.end(request.method === 'HEAD' ? undefined : content);
}

function careSettings({
  mode = 'local',
  adminUsername = mode === 'production' ? '' : defaultAdmin.username,
  adminPassword = mode === 'production' ? '' : defaultAdmin.password,
  companyPhone = '',
  wechat,
  payment,
  orderNotices,
  trustLocalProxy = false,
  releaseId = '',
  now = Date.now,
  paymentExpiryMs = defaultPaymentExpiryMs,
  webRoot = fileURLToPath(new URL('../web-admin/', import.meta.url)),
} = {}) {
  if (!['local', 'demo', 'production'].includes(mode)) throw new Error('CARE_MODE 必须为 local、demo 或 production');
  if (!adminUsername.trim() || !adminPassword || adminPassword.length > 1024
    || (mode === 'production' && adminPassword === defaultAdmin.password)) {
    throw new Error('请配置当前环境的有效管理员账号和密码');
  }
  if (typeof releaseId !== 'string' || (releaseId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(releaseId))) {
    throw new Error('当前服务的版本号无效');
  }

  const wechatLogin = wechatLoginService(wechat);
  if ((payment || orderNotices) && (mode !== 'production' || !wechatLogin)) {
    throw new Error('微信支付和外部提醒需要独立的微信联调或运营环境');
  }
  if (payment) {
    const agreement = payment.agreement;
    if (!payment.gateway || payment.appId !== wechat.appId || !/^[a-z0-9-]{1,50}$/.test(agreement?.version || '')
        || agreement.version.startsWith('hospital-preview-')
        || !['title', 'partyA', 'partyB', 'company', 'notice'].every(key => typeof agreement[key] === 'string')
        || !agreement.title.trim() || !agreement.company.trim()
        || !Array.isArray(agreement.sections) || !agreement.sections.length
        || !agreement.sections.every(section => typeof section?.title === 'string' && typeof section?.content === 'string' && section.content.trim())) {
      throw new Error('请配置与小程序相符的微信支付和已确认的住院陪护同意书');
    }
  }
  return {
    mode, adminUsername: adminUsername.trim(), checkAdmin: checkAdminFactory(adminUsername.trim(), adminPassword),
    companyPhone, webRoot, trustLocalProxy, releaseId, now, paymentExpiryMs,
    wechatLogin, wechat, payment, orderNotices,
  };
}

export function createCareServer({ dbPath = ':memory:', ...options } = {}) {
  const settings = careSettings(options);
  return serveCare(settings, openStore(dbPath, settings.mode));
}

export async function createMysqlCareServer({ mysql, ...options } = {}) {
  const settings = careSettings(options);
  const { openMysqlStore } = await import('./mysql-store.mjs');
  return serveCare(settings, await openMysqlStore(mysql, settings.mode));
}

function serveCare({ mode, adminUsername, checkAdmin, companyPhone, webRoot, wechatLogin, wechat, payment, orderNotices, trustLocalProxy, releaseId, now, paymentExpiryMs }, store) {
  const demoRoot = fileURLToPath(new URL('../../陪护原型/', import.meta.url));
  const development = mode !== 'production';
  const homeBooking = development || Boolean(wechatLogin);
  const sender = orderNotices && createWechatOrderNotices({
    ...orderNotices, appId: wechat.appId, appSecret: wechat.appSecret,
    managerAccess: key => store.managerAccess(key),
  });
  const worker = createOrderNoticeWorker(store, sender);
  const noticeOptions = { noticeRecipients: sender?.recipientKeys || [] };
  const scheduledAgreement = payment?.agreement || scheduledHospitalAgreement;
  const settingsOptions = { envCompanyPhone: companyPhone, fallbackAgreement: scheduledAgreement };
  const readSettings = () => store.systemSettings(settingsOptions);

  function mapWechatRefundStatus(status) {
    if (status === 'SUCCESS') return 'succeeded';
    if (status === 'PROCESSING') return 'processing';
    return 'failed';
  }

  async function applyWechatRefundResult(refundRecord, remote) {
    if (remote.orderId !== refundRecord.orderId || remote.refundCents !== refundRecord.amountCents) {
      throw new RequestError(409, 'REFUND_PROOF_MISMATCH', '退款结果与该笔订单金额不匹配');
    }
    const status = mapWechatRefundStatus(remote.status);
    return store.finishRefundExecution(refundRecord.id, {
      status,
      wechatRefundId: remote.wechatRefundId,
      failureMessage: status === 'failed' ? '微信退款异常（' + remote.status + '），请核实后重试。' : '',
    });
  }

  async function verifyHospitalPayment(trade) {
    if (!trade?.paid) return null;
    const result = await store.settleHospitalPayment(trade, noticeOptions);
    if (!result) throw notFound();
    if (result.created) worker?.kick();
    return result.order;
  }

  const paymentWindow = () => ({ now: now(), expiryMs: paymentExpiryMs });

  function closedPaymentError(reason) {
    return new RequestError(409, 'HOSPITAL_PAYMENT_CLOSED',
      reason === 'cancelled' ? '这笔付款已取消，请重新核对订单后付款' : '这笔付款已超时关闭，请重新核对订单后付款');
  }

  async function closeUnpaidAttempt(attempt, reason) {
    if (!attempt.closedAt && typeof payment?.gateway?.closePayment === 'function') {
      try {
        await payment.gateway.closePayment(attempt.id);
      } catch {
        // Best effort remote close; local closure still prevents re-issuing cashier params.
      }
    }
    await store.closeHospitalPayment(attempt.id, reason);
  }

  async function queryHospitalPayment(attempt) {
    if (attempt.transactionId) return store.getOrder(attempt.id, null, 'patient');
    const trade = await payment.gateway.queryPayment(attempt.id);
    if (trade?.orderId && trade.orderId !== attempt.id) throw new RequestError(502, 'PAYMENT_ORDER_MISMATCH', '支付查单返回的订单不匹配');
    if (['CLOSED', 'REVOKED'].includes(trade?.tradeState)) {
      await store.closeHospitalPayment(attempt.id, 'remote_closed');
      throw closedPaymentError('remote_closed');
    }
    return verifyHospitalPayment(trade);
  }

  async function pricesWithHistory(catalog) {
    const history = await store.hospitalPriceHistory();
    return { ...catalog, history: history.filter(entry => entry.revision <= catalog.revision) };
  }

  async function respond(request, response, url) {
    const { pathname, searchParams } = url;
    const method = request.method;
    const loopback = localRequest(request);
    const demoComparison = development && loopback;
    const demoTransactions = mode === 'demo' && loopback;
    if (mode === 'demo') {
      if (!loopback) throw notFound();
      verifyOrigin(request);
    }
    if (pathname === '/demo' || pathname.startsWith('/demo/')) {
      if (!demoComparison) throw notFound();
      return staticView(request, response, pathname, '/demo', demoRoot);
    }
    if (!pathname.startsWith('/api/')) {
      return staticView(request, response, pathname, '/admin', webRoot);
    }
    if (method === 'POST' && mode !== 'demo') verifyOrigin(request);

    switch (method + ' ' + pathname) {
      case 'GET /api/health':
        return json(response, 200, { ok: true, ...(releaseId ? { releaseId } : {}) });
      case 'GET /api/config': {
        const settings = await readSettings();
        return json(response, 200, {
          hospitalName: '平煤集团总医院', companyPhone: settings.companyPhone,
          departments: settings.activeDepartments,
          features: {
            homeBooking, hospitalBooking: Boolean(payment),
            refundEnabled: Boolean(payment) || demoTransactions,
            demoComparison, demoTransactions,
          },
        });
      }
      case 'GET /api/hospital/prices': {
        const scheduled = searchParams.get('scheduled') === '1';
        const [catalog, settings] = await Promise.all([store.hospitalPrices(), readSettings()]);
        const agreement = settings.agreementCustomized
          ? settings.agreement
          : (scheduled ? scheduledAgreement : hospitalAgreement);
        return json(response, 200, {
          ...catalog, departments: settings.activeDepartments, agreement, trialOrdering: demoTransactions,
          ...(scheduled && payment ? { onlineOrdering: true } : {}),
        });
      }
      case 'GET /api/hospital/quote': {
        const days = searchParams.get('prepaidDays');
        const schedule = hospitalScheduleFrom({
          startDate: searchParams.get('startDate') ?? undefined,
          prepaidDays: days === null ? undefined : String(Number(days)) === days ? Number(days) : NaN,
        });
        const [catalog, settings] = await Promise.all([store.hospitalPrices(), readSettings()]);
        const quote = hospitalQuoteFor(catalog, searchParams.get('tierId'), schedule);
        const agreement = settings.agreementCustomized
          ? settings.agreement
          : (schedule ? scheduledAgreement : hospitalAgreement);
        return json(response, 200, { quote, agreementVersion: agreement.version });
      }
      case 'GET /api/admin/hospital-prices':
        await mustAuthenticate(store, request, ['admin']);
        return json(response, 200, await pricesWithHistory(await store.hospitalPrices()));
      case 'POST /api/admin/hospital-prices': {
        await mustAuthenticate(store, request, ['admin']);
        const update = hospitalPriceUpdateFrom(await bodyFrom(request));
        const catalog = await store.updateHospitalPrices(update, adminUsername);
        return json(response, 200, await pricesWithHistory(catalog));
      }
      case 'GET /api/admin/settings':
        await mustAuthenticate(store, request, ['admin']);
        return json(response, 200, await readSettings());
      case 'POST /api/admin/settings': {
        await mustAuthenticate(store, request, ['admin']);
        const update = systemSettingsUpdateFrom(await bodyFrom(request, 64 * 1024));
        return json(response, 200, await store.updateSystemSettings(update, adminUsername, settingsOptions));
      }
      case 'POST /api/auth/local': {
        if (!development || !loopback) throw notFound();
        const { identity } = await bodyFrom(request);
        const local = localIdentities.get(identity);
        if (!local) throw new RequestError(400, 'INVALID_TEST_IDENTITY', '请选择有效的联调身份');
        return json(response, 200, { token: await store.newSession(local.role, local.key), role: local.role });
      }
      case 'POST /api/auth/wechat': {
        if (!wechatLogin) throw new RequestError(503, 'WECHAT_NOT_CONFIGURED', '微信登录尚未配置，请联系服务管理员');
        const body = await bodyFrom(request);
        const { accountId, openid } = await wechatLogin(body);
        const ownerKey = 'wechat:' + accountId;
        if (body.entry === 'manager') {
          const token = await store.newManagerSession(ownerKey);
          if (!token) throw new RequestError(403, 'WECHAT_MANAGER_NOT_AUTHORIZED', '当前微信账号未获得管理端授权。');
          return json(response, 200, { token, role: 'manager', accountId });
        }
        await store.registerWechatPatient(ownerKey);
        if (payment) await store.rememberWechatOpenId(ownerKey, openid);
        const token = await store.newSession('patient', ownerKey);
        return json(response, 200, { token, role: 'patient', accountId });
      }
      case 'POST /api/auth/admin': {
        if (development && !loopback) throw notFound();
        await checkAdmin(adminLoginAddress(request, trustLocalProxy), await bodyFrom(request));
        const currentToken = tokenFrom(request);
        if ((await store.session(currentToken))?.role === 'admin') await store.revoke(currentToken);
        const token = await store.newSession('admin', 'single-admin');
        response.setHeader('Set-Cookie', makeCookie(token, sessionSeconds, mode));
        return json(response, 200, { role: 'admin' });
      }
      case 'GET /api/auth/session': {
        const { role } = await mustAuthenticate(store, request);
        return json(response, 200, { role });
      }
      case 'POST /api/auth/logout':
        await store.revoke(tokenFrom(request));
        response.setHeader('Set-Cookie', makeCookie('', 0, mode));
        return json(response, 200, { ok: true });
      case 'POST /api/patient/orders': {
        const patient = await mustAuthenticate(store, request, ['patient']);
        if (!homeBooking) throw new RequestError(503, 'HOME_BOOKING_UNAVAILABLE', '居家陪护暂未开放在线预约。');
        const key = requestKeyFrom(request.headers['idempotency-key']);
        const body = await bodyFrom(request);
        if (body.type !== undefined && body.type !== 'home') {
          throw new RequestError(422, 'UNSUPPORTED_SERVICE', '当前仅支持居家陪护预约');
        }
        const result = await store.placeOrder(patient.owner_key, key, homeFieldsFrom(body), noticeOptions);
        if (!result) throw new RequestError(409, 'IDEMPOTENCY_CONFLICT', '此次提交内容已变化，请重新提交');
        if (result.created) worker?.kick();
        return json(response, result.created ? 201 : 200, { order: result.order });
      }
      case 'POST /api/patient/hospital-payments': {
        if (!payment) throw notFound();
        const patient = await mustAuthenticate(store, request, ['patient']);
        const openid = await store.wechatOpenId(patient.owner_key);
        if (!openid) throw new RequestError(401, 'WECHAT_PAYMENT_LOGIN_REQUIRED', '请重新登录微信后再支付');
        const key = requestKeyFrom(request.headers['idempotency-key']);
        const body = await bodyFrom(request, 32 * 1024);
        const settings = await readSettings();
        const fields = demoHospitalFieldsFrom(body, settings.activeDepartments);
        const checkout = hospitalCheckoutFrom(body, scheduledAgreement, {
          customAgreement: settings.agreementCustomized ? settings.agreement : null,
        });
        const attempt = await store.prepareHospitalPayment(patient.owner_key, key, fields, checkout, openid);
        if (!attempt) throw new RequestError(409, 'IDEMPOTENCY_CONFLICT', '此次提交内容已变化，请重新提交');
        const state = await store.getHospitalPaymentState(attempt.id, patient.owner_key, paymentWindow());
        const order = await queryHospitalPayment(state);
        if (order) return json(response, 200, { order });
        if (state.closed) {
          await closeUnpaidAttempt(state, state.closeReason || 'expired');
          throw closedPaymentError(state.closeReason);
        }
        const paymentParams = await payment.gateway.createPayment({
          orderId: state.id, openid, totalCents: state.totalCents, expiresAt: state.expiresAt,
        });
        return json(response, 200, {
          orderId: state.id, expiresAt: state.expiresAt, remainingSeconds: state.remainingSeconds, payment: paymentParams,
        });
      }
      case 'POST /api/patient/hospital-payments/query': {
        if (!payment) throw notFound();
        const patient = await mustAuthenticate(store, request, ['patient']);
        const { id, requestKey, resume } = await bodyFrom(request);
        if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,32}$/.test(id))) throw notFound();
        const state = id
          ? await store.getHospitalPaymentState(id, patient.owner_key, paymentWindow())
          : await store.getHospitalPaymentStateByRequest(patient.owner_key, requestKeyFrom(requestKey), paymentWindow());
        if (!state) throw notFound();
        const order = await queryHospitalPayment(state);
        if (order) return json(response, 200, { order });
        if (state.closed) {
          await closeUnpaidAttempt(state, state.closeReason || 'expired');
          throw closedPaymentError(state.closeReason);
        }
        if (resume === true) {
          const paymentParams = await payment.gateway.createPayment({
            orderId: state.id, openid: state.openid, totalCents: state.totalCents, expiresAt: state.expiresAt,
          });
          return json(response, 200, {
            orderId: state.id, expiresAt: state.expiresAt, remainingSeconds: state.remainingSeconds, payment: paymentParams,
          });
        }
        return json(response, 200, {
          orderId: state.id, paid: false, expiresAt: state.expiresAt, remainingSeconds: state.remainingSeconds,
        });
      }
      case 'GET /api/patient/hospital-payments/pending': {
        const patient = await mustAuthenticate(store, request, ['patient']);
        if (!payment) return json(response, 200, { payments: [] });
        const payments = await store.listPendingHospitalPayments(patient.owner_key, paymentWindow());
        return json(response, 200, { payments });
      }
      case 'POST /api/patient/hospital-payments/close': {
        if (!payment) throw notFound();
        const patient = await mustAuthenticate(store, request, ['patient']);
        const { id } = await bodyFrom(request);
        if (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,32}$/.test(id)) throw notFound();
        const state = await store.getHospitalPaymentState(id, patient.owner_key, paymentWindow());
        if (!state) throw notFound();
        const order = await queryHospitalPayment(state);
        if (order) return json(response, 200, { order });
        await closeUnpaidAttempt(state, state.expired ? 'expired' : 'cancelled');
        return json(response, 200, { closed: true, orderId: state.id });
      }
      case 'POST /api/wechat/pay/notify': {
        if (!payment) throw notFound();
        const raw = await rawBodyFrom(request, 32 * 1024);
        const trade = await payment.gateway.readNotification(raw, request.headers);
        await verifyHospitalPayment(trade);
        response.writeHead(204);
        return response.end();
      }
      case 'POST /api/wechat/refund/notify': {
        if (!payment || typeof payment.gateway.readRefundNotification !== 'function') throw notFound();
        const raw = await rawBodyFrom(request, 32 * 1024);
        const remote = await payment.gateway.readRefundNotification(raw, request.headers);
        const existing = await store.getRefundById(remote.refundId);
        if (!existing) throw notFound();
        await applyWechatRefundResult(existing, remote);
        response.writeHead(204);
        return response.end();
      }
      case 'POST /api/demo/patient/hospital-orders': {
        if (!demoTransactions) throw notFound();
        const patient = await mustAuthenticate(store, request, ['patient']);
        const key = requestKeyFrom(request.headers['idempotency-key']);
        const body = await bodyFrom(request, 32 * 1024);
        const settings = await readSettings();
        const fields = demoHospitalFieldsFrom(body, settings.activeDepartments);
        const checkout = hospitalCheckoutFrom(body, undefined, {
          customAgreement: settings.agreementCustomized ? settings.agreement : null,
        });
        const result = await store.placeDemoHospitalOrder(patient.owner_key, key, fields, checkout);
        if (!result) throw new RequestError(409, 'IDEMPOTENCY_CONFLICT', '此次提交内容已变化，请重新提交');
        return json(response, result.created ? 201 : 200, { order: result.order });
      }
      case 'GET /api/patient/orders': {
        const { owner_key: ownerKey, role } = await mustAuthenticate(store, request, ['patient']);
        return json(response, 200, await store.searchOrders({ ...listFiltersFrom(searchParams, false), ownerKey, role }));
      }
      case 'GET /api/patient/orders/by-request': {
        const { owner_key: ownerKey } = await mustAuthenticate(store, request, ['patient']);
        const key = requestKeyFrom(searchParams.get('requestKey'));
        const order = await store.getOrderByRequest(ownerKey, key);
        if (!order) throw notFound();
        return json(response, 200, { order });
      }
      case 'GET /api/manage/orders': {
        const { role } = await mustAuthenticate(store, request, ['manager', 'admin']);
        return json(response, 200, await store.searchOrders({ ...listFiltersFrom(searchParams, true), role }));
      }
      case 'GET /api/manage/overview':
        await mustAuthenticate(store, request, ['manager', 'admin']);
        return json(response, 200, await store.overview());
      case 'GET /api/manage/recent': {
        const { role } = await mustAuthenticate(store, request, ['manager', 'admin']);
        return json(response, 200, { orders: await store.recent(role) });
      }
      case 'GET /api/manage/notice-subscriptions': {
        const session = await mustAuthenticate(store, request, ['manager']);
        const templateIds = sender && sender.recipientKeys.includes(session.owner_key) ? sender.templateIds : [];
        return json(response, 200, { templateIds });
      }
      default: {
        const agreement = /^\/api\/(patient|admin)\/orders\/([A-Za-z0-9-]{1,80})\/agreement$/.exec(pathname);
        if (method === 'GET' && agreement) {
          const role = agreement[1];
          const session = await mustAuthenticate(store, request, [role]);
          const evidence = await store.hospitalOrderEvidence(agreement[2], role === 'patient' ? session.owner_key : null);
          if (!evidence) throw notFound();
          return json(response, 200, { evidence });
        }
        if (demoTransactions && method === 'POST') {
          const refund = /^\/api\/demo\/patient\/orders\/([A-Za-z0-9-]{1,80})\/refund$/.exec(pathname);
          if (refund) {
            const patient = await mustAuthenticate(store, request, ['patient']);
            const reason = demoRefundReasonFrom(await bodyFrom(request));
            const order = await store.applyForDemoRefund(refund[1], patient.owner_key, reason);
            if (!order) throw notFound();
            return json(response, 200, { order });
          }
        }
        const patientRefund = /^\/api\/patient\/orders\/([A-Za-z0-9-]{1,80})\/refund$/.exec(pathname);
        if (method === 'POST' && patientRefund) {
          if (!payment && !demoTransactions) throw notFound();
          const patient = await mustAuthenticate(store, request, ['patient']);
          const reason = refundReasonFrom(await bodyFrom(request));
          const order = await store.applyForRefund(patientRefund[1], patient.owner_key, reason);
          if (!order) throw notFound();
          return json(response, 200, { order });
        }
        const manageRefund = /^\/api\/manage\/orders\/([A-Za-z0-9-]{1,80})\/refund\/(approve|reject|sync)$/.exec(pathname);
        if (method === 'POST' && manageRefund) {
          if (!payment && !demoTransactions) throw notFound();
          const session = await mustAuthenticate(store, request, ['manager', 'admin']);
          const orderId = manageRefund[1];
          const action = manageRefund[2];
          const reviewer = session.role === 'admin' ? adminUsername : session.owner_key;
          if (action === 'reject') {
            const rejectReason = rejectReasonFrom(await bodyFrom(request));
            const order = await store.rejectRefund(orderId, rejectReason, reviewer);
            if (!order) throw notFound();
            return json(response, 200, { order });
          }
          if (action === 'sync') {
            if (!payment || typeof payment.gateway.queryRefund !== 'function') throw notFound();
            const existing = await store.getOrderRefund(orderId);
            if (!existing) throw notFound();
            if (existing.status !== 'processing') {
              const order = await store.getOrder(orderId, null, session.role);
              return json(response, 200, { order });
            }
            const remote = await payment.gateway.queryRefund(existing.id);
            const order = remote
              ? await applyWechatRefundResult(existing, remote)
              : await store.getOrder(orderId, null, session.role);
            return json(response, 200, { order });
          }
          const execution = await store.beginRefundExecution(orderId, reviewer);
          if (!execution) throw notFound();
          if (!payment) {
            const order = await store.finishRefundExecution(execution.refund.id, { status: 'succeeded' });
            return json(response, 200, { order });
          }
          try {
            const remote = await payment.gateway.createRefund({
              orderId: execution.orderId,
              refundId: execution.refund.id,
              totalCents: execution.totalCents,
              refundCents: execution.refundCents,
              reason: execution.reason,
            });
            const order = await applyWechatRefundResult(execution.refund, remote);
            return json(response, 200, { order });
          } catch (error) {
            const order = await store.finishRefundExecution(execution.refund.id, {
              status: 'failed',
              failureMessage: error instanceof RequestError ? error.message : '微信退款请求失败，请稍后重试。',
            });
            return json(response, 200, { order });
          }
        }
        const detail = /^\/api\/(patient|manage)\/orders\/([A-Za-z0-9-]{1,80})$/.exec(pathname);
        if (method !== 'GET' || !detail) throw notFound();
        const own = detail[1] === 'patient';
        const session = await mustAuthenticate(store, request, own ? ['patient'] : ['manager', 'admin']);
        const order = await store.getOrder(detail[2], own ? session.owner_key : null, session.role);
        if (!order) throw notFound();
        return json(response, 200, { order });
      }
    }
  }

  const server = createServer(async (request, response) => {
    const requestId = randomUUID();
    response.setHeader('X-Request-ID', requestId);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    try {
      const url = new URL(request.url, 'http://care.local');
      await respond(request, response, url);
    } catch (error) {
      if (error instanceof RequestError) {
        const { status, code, message, fields } = error;
        json(response, status, { error: { code, message, ...(fields ? { fields } : {}) } });
        return;
      }
      console.error('服务异常', requestId, error.code ?? error.name);
      if (!response.headersSent) json(response, 500, { error: { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' } });
      else response.destroy();
    }
  });

  let closing;
  function close() {
    if (closing) return closing;
    closing = (async () => {
      try {
        if (server.listening) {
          await new Promise((done, fail) => server.close(error => error ? fail(error) : done()));
        }
      } finally {
        await worker?.close();
        await store.close();
      }
    })();
    return closing;
  }
  return { server, close };
}

async function run() {
  const mode = process.argv.includes('--demo') ? 'demo' : process.env.CARE_MODE || 'local';
  const host = process.env.APP_HOST || '127.0.0.1';
  const port = Number(process.env.APP_PORT || '17862');
  if (mode === 'demo' && !['127.0.0.1', 'localhost', '::1'].includes(host.toLowerCase())) {
    throw new Error('演示模式只能监听回环地址');
  }
  const { driver, dbPath, mysql } = await databaseOptions(mode);
  const wechat = { appId: process.env.CARE_WECHAT_APPID, appSecret: process.env.CARE_WECHAT_APPSECRET };
  const payment = process.env.CARE_WECHAT_PAY_ENABLED === '1' ? {
    appId: wechat.appId,
    agreement: JSON.parse(await readFile(process.env.CARE_HOSPITAL_AGREEMENT_FILE, 'utf8')),
    gateway: createWechatPay({
      appId: wechat.appId, merchantId: process.env.CARE_WECHAT_PAY_MCH_ID,
      merchantSerial: process.env.CARE_WECHAT_PAY_MERCHANT_SERIAL,
      merchantPrivateKey: await readFile(process.env.CARE_WECHAT_PAY_PRIVATE_KEY_FILE, 'utf8'),
      apiV3Key: process.env.CARE_WECHAT_PAY_API_V3_KEY,
      platformPublicKeyId: process.env.CARE_WECHAT_PAY_PLATFORM_PUBLIC_KEY_ID,
      platformPublicKey: await readFile(process.env.CARE_WECHAT_PAY_PLATFORM_PUBLIC_KEY_FILE, 'utf8'),
      notifyUrl: process.env.CARE_WECHAT_PAY_NOTIFY_URL,
    }),
  } : undefined;
  const orderNotices = process.env.CARE_WECHAT_NOTICE_FILE
    ? JSON.parse(await readFile(process.env.CARE_WECHAT_NOTICE_FILE, 'utf8')) : undefined;
  const options = {
    mode,
    adminUsername: process.env.CARE_ADMIN_USERNAME,
    adminPassword: process.env.CARE_ADMIN_PASSWORD,
    companyPhone: process.env.CARE_COMPANY_PHONE,
    wechat, payment, orderNotices,
    trustLocalProxy: process.env.CARE_TRUST_LOCAL_PROXY === '1',
    releaseId: process.env.CARE_RELEASE_ID,
  };
  const app = driver === 'mysql' ? await createMysqlCareServer({ ...options, mysql }) : createCareServer({ ...options, dbPath });
  try {
    await new Promise((ready, failed) => {
      app.server.once('error', failed);
      app.server.listen(port, host, ready);
    });
  } catch (error) {
    await app.close();
    throw error;
  }
  const displayHost = host.includes(':') ? '[' + host + ']' : host;
  console.log('医护小程序服务 ' + mode + ' http://' + displayHost + ':' + app.server.address().port);
  process.once('SIGINT', () => { app.close().catch(reportStartupFailure); });
  process.once('SIGTERM', () => { app.close().catch(reportStartupFailure); });
}

function reportStartupFailure(error) {
  console.error('服务启动失败', error.code ?? error.message);
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(reportStartupFailure);
}
