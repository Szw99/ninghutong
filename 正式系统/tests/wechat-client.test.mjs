import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { agreement, quote, respondHospitalPricing, signHospitalAgreement, tier } from './hospital-signature-fixture.mjs';

const require = createRequire(import.meta.url);
const configPath = '../miniapp/common/config.js';
const sessionPath = '../miniapp/common/session.js';
const statePath = '../miniapp/common/patient-state.js';
const bookingPath = '../miniapp/pages/booking/index.js';
const hospitalPath = '../miniapp/pages/hospital/index.js';
const homePath = '../miniapp/pages/home/index.js';
const accountA = 'a'.repeat(64);
const accountB = 'b'.repeat(64);

function setup(t, handleOrder, handleConfig) {
  const config = require(configPath);
  const originalEnvironment = config.environment;
  config.environment = () => ({ local: false, origin: 'https://care.example.test' });

  const storage = new Map();
  const loginRequests = [];
  const orderRequests = [];
  const navigations = [];
  const modals = [];
  let accountId = accountA;
  let loginFailed = false;
  let managerAllowed = true;
  let wxLogins = 0;
  let page;
  globalThis.wx = {
    login({ success, fail }) {
      wxLogins++;
      if (loginFailed) fail();
      else success({ code: `code-${wxLogins}` });
    },
    request(options) {
      if (respondHospitalPricing(options, false)) return;
      if (options.url.endsWith('/api/auth/wechat')) {
        loginRequests.push(options);
        const role = options.data.entry;
        if (role === 'manager' && !managerAllowed) {
          respond(options, 403, { error: { code: 'WECHAT_MANAGER_NOT_AUTHORIZED', message: '当前微信账号未获得管理端授权。' } });
        } else respond(options, 200, { token: `${accountId}-${wxLogins}`, role, accountId });
      } else if (options.url.endsWith('/api/config') && handleConfig) {
        handleConfig(options);
      } else {
        orderRequests.push(options);
        handleOrder(options, orderRequests.length);
      }
    },
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getWindowInfo: () => ({ statusBarHeight: 20 }),
    pageScrollTo() {},
    redirectTo() {},
    navigateTo({ url, complete }) {
      navigations.push(url);
      complete?.();
    },
    showModal: options => modals.push(options)
  };
  globalThis.Page = definition => { page = definition; };

  const modulePaths = ['../miniapp/common/api.js', '../miniapp/common/appointment.js', '../miniapp/common/hospital-payment.js',
    sessionPath, statePath, bookingPath, hospitalPath, homePath];
  for (const path of modulePaths) delete require.cache[require.resolve(path)];
  const session = require(sessionPath);
  t.after(() => {
    config.environment = originalEnvironment;
    for (const path of modulePaths) delete require.cache[require.resolve(path)];
    delete globalThis.wx;
    delete globalThis.Page;
  });
  function loadPage(path) {
    require(path);
    const instance = { ...page, data: structuredClone(page.data), setData(update, done) {
      Object.assign(this.data, update);
      done?.();
    } };
    instance.onLoad();
    return instance;
  }
  return {
    session, loginRequests, orderRequests, navigations, modals, loginCount: () => wxLogins,
    switchAccount(id) { accountId = id; },
    failLogin() { loginFailed = true; },
    recoverLogin() { loginFailed = false; },
    revokeManager() { managerAllowed = false; },
    booking: () => loadPage(bookingPath),
    hospital: () => loadPage(hospitalPath),
    home: () => loadPage(homePath)
  };
}

function respond(request, statusCode, data) {
  request.success({ statusCode, data });
}

function expired(request) {
  respond(request, 401, { error: { code: 'UNAUTHENTICATED', message: '请先登录。' } });
}

function fillBooking(page) {
  for (const [key, value] of Object.entries({
    patient: '测试被照护人', selfCare: '半自理', address: '测试地址', contact: '测试联系人', phone: '13800138000'
  })) page.updateField(key, value);
}

test('患者端并发查单共用微信登录，保存服务端返回的稳定账号', async t => {
  const fixture = setup(t, options => respond(options, 200, { orders: [] }));
  const { session, loginRequests, orderRequests } = fixture;
  await Promise.all([session.authenticated('patient', '/patient/orders'), session.authenticated('patient', '/patient/orders/1')]);
  assert.equal(fixture.loginCount(), 1);
  assert.deepEqual(loginRequests.map(request => request.data), [{ code: 'code-1', entry: 'patient' }]);
  assert.equal(session.get('patient').identity, accountA);
  assert.deepEqual(orderRequests.map(request => request.header.Authorization), Array(2).fill(`Bearer ${accountA}-1`));
});

test('管理端微信会话与患者端分开，撤权后清理旧令牌且无法重新登录', async t => {
  const fixture = setup(t, (options, number) => number === 2 ? expired(options) : respond(options, 200, { orders: [] }));
  const { session, orderRequests } = fixture;
  const patient = await session.authorize('patient');
  await session.authenticated('manager', '/manage/orders');
  assert.equal(session.get('manager').identity, accountA);
  assert.notEqual(orderRequests[0].header.Authorization, `Bearer ${patient.token}`);
  fixture.revokeManager();
  await assert.rejects(session.authenticated('manager', '/manage/orders'), { code: 'SESSION_EXPIRED' });
  assert.equal(session.get('manager'), null);
  await assert.rejects(session.authenticated('manager', '/manage/orders'), { code: 'WECHAT_MANAGER_NOT_AUTHORIZED' });
  assert.equal(orderRequests.length, 2);
  assert.equal(session.get('patient').token, patient.token);
});

test('查单会话过期时仅为同一个微信账号自动重试一次', async t => {
  const { session, orderRequests } = setup(t, (options, number) => {
    if (number === 2) expired(options);
    else respond(options, 200, { orders: [] });
  });
  await session.authenticated('patient', '/patient/orders');
  await session.authenticated('patient', '/patient/orders');
  assert.deepEqual(orderRequests.map(request => request.header.Authorization), [
    `Bearer ${accountA}-1`, `Bearer ${accountA}-1`, `Bearer ${accountA}-2`
  ]);
});

test('查单期间更换微信账号时不把原账号请求重放到新账号', async t => {
  let fixture;
  fixture = setup(t, (options, number) => {
    if (number === 2) {
      fixture.switchAccount(accountB);
      expired(options);
    } else respond(options, 200, { orders: [] });
  });
  await fixture.session.authenticated('patient', '/patient/orders');
  await assert.rejects(fixture.session.authenticated('patient', '/patient/orders/old-order'), { code: 'ACCOUNT_CHANGED' });
  assert.equal(fixture.orderRequests.length, 2);
  assert.equal(fixture.session.get('patient').identity, accountB);
});

test('查单会话过期且微信重新登录失败时明确失去当前账号授权', async t => {
  let fixture;
  fixture = setup(t, (options, number) => {
    if (number === 2) {
      fixture.failLogin();
      expired(options);
    } else respond(options, 200, { orders: [] });
  });
  await fixture.session.authenticated('patient', '/patient/orders');
  await assert.rejects(fixture.session.authenticated('patient', '/patient/orders/old-order'), { status: 401, code: 'WECHAT_LOGIN' });
  assert.equal(fixture.orderRequests.length, 2);
  assert.equal(fixture.session.get('patient'), null);
});

test('首次登录预约提交遇网络失败时，用同一个账号和请求号重试', async t => {
  const { booking, orderRequests } = setup(t, (options, number) => {
    if (number === 1) options.fail();
    else if (options.method === 'GET') respond(options, 404, { error: { code: 'NOT_FOUND' } });
    else respond(options, 201, { order: { id: 'R-001' } });
  });
  const page = booking();
  fillBooking(page);
  await page.submit();
  assert.match(page.data.failed, /结果待确认/);
  await page.submit();
  assert.deepEqual(orderRequests.map(request => request.method), ['POST', 'GET', 'GET', 'POST']);
  assert.ok(orderRequests[0].header['Idempotency-Key']);
  assert.equal(orderRequests[0].header['Idempotency-Key'], orderRequests[3].header['Idempotency-Key']);
  assert.equal(orderRequests[0].header.Authorization, `Bearer ${accountA}-1`);
});

test('预约写入遇会话过期时不自动提交，切换账号后清空旧预约草稿', async t => {
  let fixture;
  fixture = setup(t, options => {
    fixture.switchAccount(accountB);
    expired(options);
  });
  const page = fixture.booking();
  fillBooking(page);
  await page.submit();
  assert.equal(fixture.orderRequests.length, 1);
  assert.match(page.data.failed, /登录已失效/);
  assert.equal(page.data.values.patient, '测试被照护人');
  await page.submit();
  assert.equal(fixture.orderRequests.length, 1);
  assert.match(page.data.failed, /微信账号已切换/);
  assert.equal(page.data.values.patient, '');
  assert.equal(fixture.booking().data.values.patient, '');
});

test('医院正式环境可看多天预付报价和协议，未开放收款时不登录或建单', async t => {
  const fixture = setup(t, () => assert.fail('正式支付未开放时不应发出医院下单请求'));
  const page = fixture.hospital();
  await page.pay();
  assert.equal(fixture.loginCount(), 0);
  for (const [key, value] of Object.entries({
    department: '骨科病区', bed: '012', patient: '测试被照护人', selfCare: '半自理',
    contact: '测试联系人', phone: '13800138000', gender: '女护工'
  })) page.updateField(key, value);
  await page.loadPrices();
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  page.openPrepaidDays();
  page.onPrepaidDaysInput({ detail: { value: '3' } });
  page.confirmPrepaidDays();
  await page.next();
  assert.equal(page.data.step, 2);
  assert.equal(page.data.quote.totalCents, 3 * tier.priceCents);
  assert.equal(page.data.values.bed, '012');
  page.openConsent();
  assert.equal(page.data.consentOpen, true);
  page.openSignature();
  assert.equal(page.data.signatureOpen, false);
  page.closeConsent();
  await page.pay();
  assert.equal(page.data.paymentOpen, true);
  await page.submitDemoPayment();
  assert.equal(page.data.demoTransactions, false);
  assert.equal(page.data.paymentBusy, false);
  assert.equal(fixture.loginCount(), 0);
  assert.deepEqual(fixture.orderRequests, []);
  assert.deepEqual(fixture.navigations, []);
});

test('微信收银台取消不会显示成功，继续时沿用请求号并以服务端支付查询为准', async t => {
  let paid = false;
  let key;
  let cashier = 0;
  let redirect;
  const fixture = setup(t, options => {
    if (options.url.endsWith('/hospital-payments')) {
      key = options.header['Idempotency-Key'];
      assert.ok(key);
      assert.equal(options.data.prepaidDays, 1);
      respond(options, 200, { orderId: 'PH-ONLINE', payment: { package: 'prepay_id=fixture' } });
      return;
    }
    assert.ok(options.url.endsWith('/hospital-payments/query'));
    assert.equal(options.header['Idempotency-Key'], key);
    if (!paid) {
      assert.deepEqual(options.data, { id: 'PH-ONLINE' });
      respond(options, 200, { orderId: 'PH-ONLINE', paid: false });
    } else {
      assert.deepEqual(options.data, { requestKey: key, resume: true });
      respond(options, 200, { order: { id: 'PH-ONLINE', type: 'hospital', status: 'paid', payment: 'paid' } });
    }
  });
  const request = wx.request;
  wx.request = options => {
    if (new URL(options.url).pathname === '/api/hospital/prices') {
      respond(options, 200, { revision: quote.revision, agreement, items: [tier], onlineOrdering: true });
    } else request(options);
  };
  wx.requestPayment = ({ package: payPackage, fail }) => {
    assert.equal(payPackage, 'prepay_id=fixture');
    cashier++;
    fail({ errMsg: 'requestPayment:fail cancel' });
  };
  wx.redirectTo = ({ url }) => { redirect = url; };
  await fixture.session.authorize('patient');
  const page = fixture.hospital();
  await page.loadPrices();
  for (const [name, value] of Object.entries({
    department: '骨科病区', bed: '012', patient: '测试被照护人', selfCare: '半自理',
    contact: '测试联系人', phone: '13800138000', gender: '女护工'
  })) page.updateField(name, value);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await page.next();
  signHospitalAgreement(page);
  await page.pay();
  assert.equal(page.data.onlineOrdering, true);
  await page.submitOnlinePayment();
  assert.equal(redirect, undefined);
  assert.equal(page.data.onlinePending, true);
  assert.match(page.data.paymentError, /取消付款/);
  paid = true;
  await page.submitOnlinePayment();
  assert.equal(cashier, 1);
  assert.equal(redirect, '/pages/result/index?id=PH-ONLINE');
  assert.equal(page.data.onlinePending, false);
});

test('首页用小程序窗口实际高度铺满屏幕，尺寸变化时重新计算', t => {
  const fixture = setup(t, () => assert.fail('不应请求订单接口'));
  wx.getWindowInfo = () => ({ screenHeight: 874, windowHeight: 862, statusBarHeight: 62 });
  const page = fixture.home();
  assert.equal(page.data.viewportHeight, '862px');
  assert.equal(page.data.statusInset, 62);
  wx.getWindowInfo = () => ({ screenHeight: 568, windowHeight: 568, statusBarHeight: 20 });
  page.onResize();
  assert.equal(page.data.viewportHeight, '568px');
  assert.equal(page.data.statusInset, 20);
  wx.getWindowInfo = () => ({});
  page.onResize();
  assert.equal(page.data.viewportHeight, '100vh');
});

test('首页首次配置加载期间点居家陪护，共用配置请求并仅打开一次预约页', async t => {
  const configs = [];
  const fixture = setup(t, () => assert.fail('不应请求订单接口'), options => configs.push(options));
  const page = fixture.home();
  const load = page.onShow();
  const first = page.openBooking();
  const second = page.openBooking();
  page.openOrders();
  assert.equal(page.data.checkingBooking, true);
  assert.equal(configs.length, 1);
  assert.deepEqual(fixture.modals, []);
  assert.deepEqual(fixture.navigations, []);
  respond(configs[0], 200, { features: { homeBooking: true } });
  await Promise.all([load, first, second]);
  assert.equal(page.data.checkingBooking, false);
  assert.equal(page.data.openingPage, false);
  assert.deepEqual(fixture.navigations, ['/pages/booking/index']);
  assert.equal(fixture.loginCount(), 0);
});

test('首页预约配置读取失败时提示重试，再点击可进入已开放预约', async t => {
  const configs = [];
  const fixture = setup(t, () => assert.fail('不应请求订单接口'), options => configs.push(options));
  const page = fixture.home();
  const load = page.onShow();
  const first = page.openBooking();
  configs[0].fail();
  await Promise.all([load, first]);
  assert.equal(page.data.checkingBooking, false);
  assert.equal(page.data.openingPage, false);
  assert.equal(fixture.modals.length, 1);
  assert.equal(fixture.modals[0].content, '暂时无法获取预约状态，请稍后重试。');
  assert.deepEqual(fixture.navigations, []);
  const retry = page.openBooking();
  assert.equal(configs.length, 2);
  respond(configs[1], 200, { features: { homeBooking: true } });
  await retry;
  assert.deepEqual(fixture.navigations, ['/pages/booking/index']);
});

test('首页预约配置确认未开放时仍显示原有提示', async t => {
  const fixture = setup(t, () => assert.fail('不应请求订单接口'), options => {
    respond(options, 200, { features: { homeBooking: false } });
  });
  const page = fixture.home();
  await page.openBooking();
  assert.equal(fixture.modals[0].content, '居家陪护暂未开放在线预约。');
  assert.deepEqual(fixture.navigations, []);
});

test('首页打开页面时进入等待状态，失败后清除状态并可重试', t => {
  const { home } = setup(t, () => assert.fail('不应请求订单接口'));
  let pending;
  let toast;
  let navigations = 0;
  wx.navigateTo = options => { pending = options; navigations++; };
  wx.showToast = options => { toast = options; };
  const page = home();
  page.openOrders();
  page.openHospital();
  assert.equal(navigations, 1);
  assert.equal(page.data.openingPage, true);
  assert.equal(pending.url, '/pages/orders/index');
  pending.fail();
  pending.complete();
  assert.match(toast.title, /请重试/);
  assert.equal(page.data.openingPage, false);
  page.openHospital();
  assert.equal(navigations, 2);
  assert.equal(page.data.openingPage, true);
  assert.equal(pending.url, '/pages/hospital/index');
  pending.complete();
  assert.equal(page.data.openingPage, false);
});
