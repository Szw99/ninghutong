import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { databaseOptions } from './database-config.mjs';
import {
  hospitalAgreement, hospitalCheckoutFrom, hospitalPriceUpdateFrom, hospitalQuoteFor, hospitalScheduleFrom,
  scheduledHospitalAgreement,
} from './hospital-checkout.mjs';
import {
  adminLoginAddress, bodyFrom, checkAdminFactory, defaultAdmin, json, localIdentities, localRequest,
  makeCookie, mustAuthenticate, notFound, staticView, tokenFrom, verifyOrigin,
} from './http-helpers.mjs';
import { createOrderHandlers } from './order-routes.mjs';
import { openStore, sessionSeconds } from './store.mjs';
import { wechatLoginService } from './wechat-login.mjs';
import { createWechatPay } from './wechat-pay.mjs';
import { createWechatOrderNotices } from './wechat-order-notices.mjs';
import { createOrderNoticeWorker } from './order-notice-worker.mjs';
import {
  demoHospitalFieldsFrom, homeFieldsFrom, listFiltersFrom, RequestError, requestKeyFrom,
} from './validation.mjs';
import { systemSettingsUpdateFrom } from './system-settings.mjs';
import { paymentExpiryMs as defaultPaymentExpiryMs } from './wechat-payment-storage.mjs';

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
  const { handlePaymentRoute, handleOrderParamRoute } = createOrderHandlers({
    store, payment, adminUsername, scheduledAgreement, readSettings, noticeOptions, worker, now, paymentExpiryMs,
  });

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

    const routeKey = method + ' ' + pathname;
    if ((await handlePaymentRoute(request, response, routeKey)) !== false) return;

    switch (routeKey) {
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
      default:
        return handleOrderParamRoute(request, response, method, pathname, { demoTransactions });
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
