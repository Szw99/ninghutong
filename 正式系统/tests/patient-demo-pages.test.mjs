import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { agreement, quote, respondHospitalPricing, signHospitalAgreement, tier } from './hospital-signature-fixture.mjs';

const require = createRequire(import.meta.url);

function usePage(path, wx) {
  globalThis.wx = wx;
  let page;
  globalThis.Page = input => { page = input; };
  const filename = '../miniapp/pages/' + path + '/index.js';
  delete require.cache[require.resolve(filename)];
  require(filename);
  return {
    ...page,
    data: structuredClone(page.data),
    setData(update, callback) {
      Object.assign(this.data, update);
      callback?.();
    }
  };
}

function simulatedWx({ enabled = true, platform = 'devtools', request }) {
  return {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getDeviceInfo: () => ({ platform }),
    getWindowInfo: () => ({ statusBarHeight: 20 }),
    getStorageSync: () => ({ token: 'patient-token', role: 'patient', identity: 'patient' }),
    pageScrollTo() {},
    showToast() {},
    request(options) {
      if (options.url.endsWith('/api/config')) {
        options.success({ statusCode: 200, data: { features: { demoTransactions: enabled } } });
      } else if (!respondHospitalPricing(options, enabled)) request(options);
    }
  };
}

const hospitalValues = {
  department: '骨科病区', bed: '012', noBed: false, patient: '测试被照护人',
  selfCare: '半自理', contact: '测试联系人', phone: '13800138000', gender: '女护工', note: '陪护备注'
};

test('医院长标题为微信胶囊留白，付款正文保留独立滚动，付款状态提示匹配实际能力', async t => {
  const { clearDraft } = require('../miniapp/common/patient-state.js');
  t.after(() => clearDraft('hospital'));
  const wx = simulatedWx({ request: () => assert.fail('布局初始化仅需价目') });
  wx.getWindowInfo = () => ({ windowWidth: 320, windowHeight: 568, statusBarHeight: 20 });
  wx.getMenuButtonBoundingClientRect = () => ({ left: 226, top: 24, bottom: 56 });
  const page = usePage('hospital', wx);
  await page.onLoad({ fresh: '1' });
  assert.equal(page.data.headerTitleShift, -6);
  assert.equal(page.data.dialogTop, 70);
  assert.equal(page.data.viewportHeight, '504px');
  wx.getWindowInfo = () => ({ windowWidth: 390, windowHeight: 844, statusBarHeight: 47 });
  wx.getMenuButtonBoundingClientRect = () => ({ left: 296, top: 51, bottom: 83 });
  page.onResize();
  assert.equal(page.data.headerTitleShift, 0);
  assert.equal(page.data.dialogTop, 97);
  assert.equal(page.data.viewportHeight, '753px');

  const markup = readFileSync(new URL('../miniapp/pages/hospital/index.wxml', import.meta.url), 'utf8');
  assert.match(markup, /tier-preview-note" wx:if="[^{]*\{\{!demoTransactions && !onlineOrdering && tiers.length\}\}"/);
  assert.match(markup, /agreement-preview-note"[^>]*>\{\{onlinePending \?/);
  assert.match(markup, /<scroll-view class="hospital-payment-scroll"[^>]*bounces="\{\{false\}\}"/);
  assert.match(markup, /\{\{demoText.date\(startDate\)\}\}/);
  assert.equal([...markup.matchAll(/\{\{demoText.date\(quote.startDate\)\}\}/g)].length, 3);
});

test('首页长按在电脑和手机开发预览打开同一菜单，手机不进入本机账号页', () => {
  const markup = readFileSync(new URL('../miniapp/pages/home/index.wxml', import.meta.url), 'utf8');
  const handler = markup.match(/class="care-introduction-copy" bindlongpress="(\w+)"/)?.[1];
  assert.ok(handler);
  assert.match(markup, /wx:if="{{development && developmentMenuOpen}}"/);
  assert.match(markup, /bindtap="chooseDevelopmentManagement">进入管理端/);
  assert.match(markup, /bindtap="chooseDevelopmentPatient">患者端登录/);
  assert.match(markup, /bindtap="closeDevelopmentMenu">取消/);
  for (const [platform, version, patientPage] of [
    ['devtools', 'develop', '/pages/identity/index?role=patient'],
    ['ios', 'develop', '/pages/orders/index'],
    ['android', 'develop', '/pages/orders/index'],
    ['devtools', 'trial', null],
    ['ios', 'trial', null],
    ['android', 'release', null]
  ]) {
    const navigations = [];
    const wx = simulatedWx({ platform, request: () => assert.fail('首页菜单不应请求订单') });
    wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: version } });
    wx.showActionSheet = () => assert.fail('开发菜单应使用页面自身的弹层');
    wx.navigateTo = ({ url, complete }) => {
      navigations.push(url);
      complete?.();
    };
    const home = usePage('home', wx);
    home.onLoad();
    home[handler]();
    assert.equal(home.data.local, platform === 'devtools' && version === 'develop');
    if (patientPage) {
      assert.equal(home.data.developmentMenuOpen, true);
      home.closeDevelopmentMenu();
      assert.equal(home.data.developmentMenuOpen, false);
      assert.deepEqual(navigations, []);
      home[handler]();
      home.chooseDevelopmentManagement();
      assert.equal(home.data.developmentMenuOpen, false);
      home[handler]();
      home.chooseDevelopmentPatient();
      assert.equal(home.data.developmentMenuOpen, false);
      assert.deepEqual(navigations, ['/pages/manage/index', patientPage]);
    } else {
      home.openManagement();
      home.openIdentity();
      assert.equal(home.data.developmentMenuOpen, false);
      home.chooseDevelopmentManagement();
      home.chooseDevelopmentPatient();
      assert.deepEqual(navigations, []);
    }
  }
});

test('患者首页和居家预约结果不展示热线号码，接口未提供号码时也能拨号', async () => {
  const calls = [];
  const wx = simulatedWx({
    request(options) {
      assert.ok(options.url.endsWith('/api/patient/orders/J-001'));
      options.success({ statusCode: 200, data: { order: { id: 'J-001', type: 'home' } } });
    }
  });
  wx.makePhoneCall = ({ phoneNumber }) => calls.push(phoneNumber);
  const home = usePage('home', wx);
  home.onLoad();
  await home.onShow();
  const result = usePage('result', wx);
  result.onLoad({ id: 'J-001' });
  await result.onShow();
  assert.equal(home.data.companyPhone, '13694770135');
  assert.equal(result.data.companyPhone, home.data.companyPhone);
  assert.equal(result.data.successTitle, '预约成功');
  assert.equal(result.data.successDescription, '护理公司将来电确认。');
  home.callService();
  result.callService();
  assert.deepEqual(calls, ['13694770135', '13694770135']);

  wx.request = ({ fail }) => fail();
  const offlineHome = usePage('home', wx);
  offlineHome.onLoad();
  await offlineHome.onShow();
  offlineHome.callService();
  assert.equal(calls.at(-1), '13694770135');
  assert.equal(calls.length, 3);

  const homeMarkup = readFileSync(new URL('../miniapp/pages/home/index.wxml', import.meta.url), 'utf8');
  const resultMarkup = readFileSync(new URL('../miniapp/pages/result/index.wxml', import.meta.url), 'utf8');
  assert.match(homeMarkup, /护理咨询热线/);
  assert.match(homeMarkup, /一键拨打/);
  assert.match(resultMarkup, /护理服务咨询/);
  assert.match(resultMarkup, /class="success-icon"><image src="\/assets\/patient\/check\.svg"/);
  assert.match(resultMarkup, /class="result-help-action">一键拨打<\/text>/);
  for (const markup of [homeMarkup, resultMarkup]) {
    assert.match(markup, /bindtap="callService"/);
    assert.doesNotMatch(markup, /companyPhone|13694770135/);
  }
});

test('医院下单结果简短说明联系安排，联调付款注明未扣款', async () => {
  for (const [demo, description] of [
    [false, '护理公司将来电安排护工。'],
    [true, '订单已确认，本次未扣款。']
  ]) {
    const result = usePage('result', simulatedWx({
      request: options => options.success({
        statusCode: 200,
        data: { order: { id: 'H-RESULT', type: 'hospital', status: 'paid', payment: 'paid', demo } }
      })
    }));
    result.onLoad({ id: 'H-RESULT' });
    await result.onShow();
    assert.equal(result.data.successDescription, description);
  }
});

test('陪护项目点选即回填项目、单价和单位，重开表单后以最新价目为准', async t => {
  const { clearDraft } = require('../miniapp/common/patient-state.js');
  t.after(() => clearDraft('hospital'));
  const hourly = { id: 'hourly', name: '一对一普通患者', unit: '12小时', priceCents: 16050 };
  let catalog = [tier, hourly];
  const wx = simulatedWx({ request() { assert.fail('选择项目不应发起订单请求'); } });
  wx.request = ({ success }) => success({
    statusCode: 200, data: { items: catalog, agreement, trialOrdering: true }
  });
  const page = usePage('hospital', wx);
  await page.onLoad({ fresh: '1' });
  page.updateField('patient', hospitalValues.patient);
  assert.equal(page.data.tierAmountText, '');
  assert.equal(page.data.tiers[1].amountText, '¥160.50');

  await page.openTier();
  page.selectTier({ currentTarget: { dataset: { id: hourly.id } } });
  assert.equal(page.data.tierOpen, false);
  assert.equal(page.data.tierText, hourly.name);
  assert.equal(page.data.tierAmountText, '¥160.50');
  assert.equal(page.data.tierUnit, '12小时');
  const additional = { id: 'additional', name: '新加陪护项目', unit: '24小时', priceCents: 23456 };
  catalog = [...catalog, additional];
  await page.openTier();
  assert.equal(page.data.tiers.at(-1).name, additional.name);
  page.closeTier();
  assert.equal(page.data.tierId, hourly.id);
  assert.equal(page.data.values.patient, hospitalValues.patient);

  catalog = [tier, { ...hourly, priceCents: 17235 }];
  const reopened = usePage('hospital', wx);
  await reopened.onLoad();
  assert.equal(reopened.data.tierText, hourly.name);
  assert.equal(reopened.data.tierAmountText, '¥172.35');
  assert.equal(reopened.data.tierUnit, '12小时');
  await reopened.openTier();
  reopened.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  assert.equal(reopened.data.tierAmountText, '¥128.00');
  assert.equal(reopened.data.tierUnit, '天');
});

test('医院陪护连接旧的联调服务时明确提示版本问题并保留填写内容', async t => {
  const { clearDraft } = require('../miniapp/common/patient-state.js');
  t.after(() => clearDraft('hospital'));
  const page = usePage('hospital', simulatedWx({ request() { assert.fail('报价失败时不得提交'); } }));
  const respond = wx.request;
  const oldAgreement = { ...agreement, version: 'old-agreement' };
  wx.request = options => {
    const { pathname } = new URL(options.url);
    if (pathname === '/api/hospital/prices') {
      options.success({ statusCode: 200, data: {
        revision: quote.revision, items: [tier], agreement: oldAgreement, trialOrdering: true
      } });
    } else if (pathname === '/api/hospital/quote') {
      options.success({ statusCode: 200, data: { quote, agreementVersion: oldAgreement.version } });
    } else respond(options);
  };
  await page.onLoad({ fresh: '1' });
  for (const [name, value] of Object.entries(hospitalValues)) page.updateField(name, value);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  page.openPrepaidDays();
  page.onPrepaidDaysInput({ detail: { value: '3' } });
  page.confirmPrepaidDays();
  await page.next();
  assert.equal(page.data.step, 1);
  assert.equal(page.data.prepaidDays, 3);
  assert.equal(page.data.values.patient, hospitalValues.patient);
  assert.match(page.data.pricingError, /暂时无法核算费用/);
  wx.request = respond;
  await page.next();
  assert.equal(page.data.step, 2);
  assert.equal(page.data.quote.totalCents, 38400);
  assert.equal(page.data.agreement.version, agreement.version);
});

test('医院模拟支付需要本机功能开关，失败重试沿用请求号，成功后清除草稿', async () => {
  const requests = [];
  let redirect;
  const wx = simulatedWx({
    request(options) {
      requests.push(options);
      if (requests.length === 1) options.fail();
      else if (options.method === 'GET') options.success({ statusCode: 404, data: { error: { code: 'NOT_FOUND' } } });
      else options.success({ statusCode: 201, data: { order: { id: 'H-001' } } });
    }
  });
  wx.redirectTo = details => { redirect = details.url; };
  const page = usePage('hospital', wx);
  await page.onLoad();
  for (const [name, value] of Object.entries(hospitalValues)) page.updateField(name, value);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  page.openStartDate();
  const future = page.data.calendarDays.filter(day => day.date && !day.disabled)[1]?.date;
  if (!future) page.moveCalendar({ currentTarget: { dataset: { delta: 1 } } });
  const startDate = future || page.data.calendarDays.find(day => day.date && !day.disabled).date;
  page.selectStartDate({ currentTarget: { dataset: { date: startDate } } });
  page.openPrepaidDays();
  page.onPrepaidDaysInput({ detail: { value: '1.5' } });
  page.confirmPrepaidDays();
  assert.equal(page.data.prepaidDays, 1);
  assert.match(page.data.prepaidDaysError, /整数/);
  page.onPrepaidDaysInput({ detail: { value: '2' } });
  page.confirmPrepaidDays();
  assert.equal(page.data.previewTotal, '¥256.00');
  await page.next();
  assert.equal(page.data.quote.startDate, startDate);
  assert.equal(page.data.quote.prepaidDays, 2);
  assert.equal(page.data.quote.totalText, '¥256.00');
  page.pay();
  assert.equal(page.data.paymentOpen, false);
  signHospitalAgreement(page);
  page.pay();
  assert.equal(page.data.demoTransactions, true);
  assert.equal(page.data.paymentOpen, true);
  await page.submitDemoPayment();
  assert.match(page.data.paymentError, /结果待确认/);
  await page.submitDemoPayment();
  assert.deepEqual(requests.map(request => request.method), ['POST', 'GET', 'GET', 'POST']);
  assert.equal(requests[0].url.endsWith('/api/demo/patient/hospital-orders'), true);
  assert.equal(requests[0].header.Authorization, 'Bearer patient-token');
  assert.deepEqual(requests[0].data, {
    ...hospitalValues, consent: true, tierId: tier.id, priceRevision: quote.revision, agreementVersion: agreement.version,
    startDate, prepaidDays: 2,
    signature: { strokes: [[[80,340],[240,440],[260,436]]] }
  });
  assert.equal(requests[0].header['Idempotency-Key'], requests[3].header['Idempotency-Key']);
  assert.ok(requests[0].header['Idempotency-Key']);
  assert.equal(redirect, '/pages/result/index?id=H-001');
  const reset = usePage('hospital', wx);
  await reset.onLoad();
  assert.equal(reset.data.values.patient, '');
  assert.equal(reset.data.step, 1);
  const gateClosed = usePage('hospital', simulatedWx({ enabled: false, request() { assert.fail(); } }));
  await gateClosed.onLoad();
  await gateClosed.submitDemoPayment();
  assert.equal(gateClosed.data.demoTransactions, false);
  const device = usePage('hospital', simulatedWx({ platform: 'ios', request() { assert.fail(); } }));
  await device.onLoad();
  assert.equal(device.data.demoTransactions, false);
});

test('确认模拟付款时自动取得本机患者会话并以同一次操作提交', async () => {
  const storage = new Map();
  const requests = [];
  const wx = simulatedWx({
    request(options) {
      requests.push(options);
      if (options.url.endsWith('/api/auth/local')) {
        options.success({ statusCode: 200, data: { role: 'patient', token: 'local-patient-token' } });
      } else if (options.url.endsWith('/api/demo/patient/hospital-orders')) {
        options.success({ statusCode: 201, data: { order: { id: 'H-LOCAL' } } });
      } else assert.fail(options.url);
    }
  });
  wx.getStorageSync = key => storage.get(key);
  wx.setStorageSync = (key, value) => storage.set(key, value);
  wx.navigateTo = () => assert.fail('不应跳去单独登录页');
  let redirect;
  wx.redirectTo = ({ url }) => { redirect = url; };
  const page = usePage('hospital', wx);
  await page.onLoad({ fresh: '1' });
  for (const [name, value] of Object.entries(hospitalValues)) page.updateField(name, value);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await page.next();
  signHospitalAgreement(page);
  await page.pay();
  assert.equal(page.data.paymentOpen, true);
  assert.equal(requests.length, 0);

  const payment = page.submitDemoPayment();
  const duplicate = page.submitDemoPayment();
  await Promise.all([payment, duplicate]);
  assert.deepEqual(requests.map(request => new URL(request.url).pathname), [
    '/api/auth/local', '/api/demo/patient/hospital-orders'
  ]);
  assert.deepEqual(requests[0].data, { identity: 'patient' });
  assert.equal(requests[1].header.Authorization, 'Bearer local-patient-token');
  assert.equal(redirect, '/pages/result/index?id=H-LOCAL');
  const markup = readFileSync(new URL('../miniapp/pages/hospital/index.wxml', import.meta.url), 'utf8');
  assert.doesNotMatch(markup, />登录<|bindtap="selectIdentity"/);
});

test('医院模拟付款会话失效后，重试续用原本机患者身份', async () => {
  const key = 'care.session.local.patient';
  const storage = new Map([[key, { token: 'expired-token', role: 'patient', identity: 'patient-other' }]]);
  const identities = [];
  const submissions = [];
  const wx = simulatedWx({
    request(options) {
      if (options.url.endsWith('/api/auth/local')) {
        identities.push(options.data.identity);
        options.success({ statusCode: 200, data: { role: 'patient', token: 'renewed-token' } });
      } else if (options.url.endsWith('/api/demo/patient/hospital-orders')) {
        submissions.push(options);
        if (submissions.length === 1) options.success({ statusCode: 401, data: { error: { code: 'UNAUTHENTICATED' } } });
        else options.success({ statusCode: 201, data: { order: { id: 'H-RENEWED' } } });
      } else assert.fail(options.url);
    }
  });
  wx.getStorageSync = name => storage.get(name);
  wx.setStorageSync = (name, value) => storage.set(name, value);
  wx.removeStorageSync = name => storage.delete(name);
  wx.redirectTo = () => {};
  const page = usePage('hospital', wx);
  await page.onLoad({ fresh: '1' });
  for (const [name, value] of Object.entries(hospitalValues)) page.updateField(name, value);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await page.next();
  signHospitalAgreement(page);
  await page.pay();
  await page.submitDemoPayment();
  assert.match(page.data.paymentError, /登录已失效/);
  assert.equal(page.data.paymentOpen, true);
  assert.equal(storage.has(key), false);

  await page.submitDemoPayment();
  assert.deepEqual(identities, ['patient-other']);
  assert.deepEqual(submissions.map(request => request.header.Authorization), ['Bearer expired-token', 'Bearer renewed-token']);
  assert.equal(submissions[0].header['Idempotency-Key'], submissions[1].header['Idempotency-Key']);
  assert.equal(page.data.paymentOpen, false);
});

test('报价变更后保留医院资料，旧签名作废且新提交使用新版本和请求号', async () => {
  const submissions = [];
  let changed = false;
  const wx = simulatedWx({ request(options) {
    submissions.push(options);
    if (submissions.length === 1) {
      changed = true;
      options.success({ statusCode: 409, data: { error: { code: 'HOSPITAL_PRICE_CHANGED' } } });
    } else {
      options.success({ statusCode: 201, data: { order: { id: 'H-REVISED' } } });
    }
  } });
  wx.redirectTo = () => {};
  const request = wx.request;
  wx.request = options => {
    const { pathname, searchParams } = new URL(options.url);
    if (changed && pathname === '/api/hospital/prices') {
      options.success({ statusCode: 200, data: {
        revision: 'price-updated', items: [{ ...tier, priceCents: 18000 }], agreement, trialOrdering: true
      } });
    } else if (changed && pathname === '/api/hospital/quote') {
      options.success({ statusCode: 200, data: {
        quote: {
          ...quote, revision: 'price-updated', unitPriceCents: 18000, totalCents: 18000,
          startDate: searchParams.get('startDate'), prepaidDays: Number(searchParams.get('prepaidDays'))
        },
        agreementVersion: agreement.version
      } });
    } else request(options);
  };
  const page = usePage('hospital', wx);
  await page.onLoad({ fresh: '1' });
  for (const [name, value] of Object.entries(hospitalValues)) page.updateField(name, value);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await page.next();
  signHospitalAgreement(page);
  await page.pay();
  await page.submitDemoPayment();
  assert.equal(page.data.values.patient, hospitalValues.patient);
  assert.equal(page.data.paymentOpen, false);
  assert.equal(page.data.agreementSignature, null);
  assert.equal(page.data.quote.totalCents, 18000);
  assert.match(page.data.pricingError, /重新核对和签名/);
  await page.pay();
  assert.equal(page.data.paymentOpen, false);
  signHospitalAgreement(page);
  await page.pay();
  await page.submitDemoPayment();
  assert.equal(submissions[1].data.priceRevision, 'price-updated');
  assert.notEqual(submissions[0].header['Idempotency-Key'], submissions[1].header['Idempotency-Key']);
});

test('签名只收集有效笔迹，空白和单点不能确认，清空后可重签', async () => {
  const page = usePage('hospital', simulatedWx({ request() { assert.fail('签字阶段不得提交订单'); } }));
  await page.onLoad({ fresh: '1' });
  for (const [name, value] of Object.entries(hospitalValues)) page.updateField(name, value);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await page.next();
  page.openConsent();
  page.openSignature();
  const draw = (release = true) => {
    page.startStroke({ touches: [{ x: 20, y: 20 }] });
    page.moveStroke({ touches: [{ x: 100, y: 55 }] });
    if (release) page.endStroke({ changedTouches: [{ x: 130, y: 65 }] });
  };
  page.signatureBounds = { width: 250, height: 140, left: 0, top: 0 };
  page.confirmSignature();
  assert.match(page.data.signatureError, /手写签名/);
  page.startStroke({ touches: [{ x: 20, y: 20 }] });
  page.endStroke({ changedTouches: [{ x: 20, y: 20 }] });
  assert.equal(page.data.hasSignatureDrawing, false);
  page.startStroke({ touches: [{ x: 20, y: 0 }] });
  page.moveStroke({ touches: [{ x: 20, y: -100 }] });
  page.endStroke();
  assert.equal(page.data.hasSignatureDrawing, false);
  draw();
  assert.equal(page.data.hasSignatureDrawing, true);
  page.resetSignature();
  page.confirmSignature();
  assert.match(page.data.signatureError, /手写签名/);
  assert.equal(page.data.agreementSignature, null);
  draw(false);
  page.confirmSignature();
  assert.deepEqual(page.data.agreementSignature, { strokes: [[[80,300],[400,440]]] });
  const markup = readFileSync(new URL('../miniapp/pages/hospital/index.wxml', import.meta.url), 'utf8');
  assert.match(markup, /清空画板/);
  assert.doesNotMatch(markup, /签名人姓名|签名身份|与患者关系|家属代签/);
});

test('医院签字提交期间切换患者身份，保留原记录并仅由原身份查看成功结果', async () => {
  let identity = 'patient-other';
  let redirect;
  let started;
  const sent = new Promise(resolve => { started = resolve; });
  const calls = [];
  const wx = simulatedWx({ request(options) { calls.push(options); started(options); } });
  wx.getStorageSync = () => ({ token: identity + '-token', role: 'patient', identity });
  wx.redirectTo = ({ url }) => { redirect = url; };
  const page = usePage('hospital', wx);
  await page.onLoad({ fresh: '1' });
  for (const [name, value] of Object.entries(hospitalValues)) page.updateField(name, value);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await page.next();
  signHospitalAgreement(page);
  await page.pay();
  const submit = page.submitDemoPayment();
  const request = await sent;
  identity = 'patient';
  request.success({ statusCode: 201, data: { order: { id: 'H-ACCOUNT-CHANGE' } } });
  await submit;
  assert.equal(redirect, undefined);
  assert.equal(page.data.submissionPending, true);
  assert.equal(page.data.quoteCurrent, false);
  assert.match(page.data.pricingError, /切回/);
  page.onUnload();
  const reopened = usePage('hospital', wx);
  await reopened.onLoad();
  assert.ok(reopened.data.agreementSignature);
  assert.equal(reopened.data.quoteCurrent, false);
  await reopened.pay();
  assert.equal(reopened.data.paymentOpen, false);
  identity = 'patient-other';
  reopened.onShow();
  await reopened.pay();
  await reopened.submitDemoPayment();
  assert.equal(calls.length, 1);
  assert.equal(redirect, '/pages/result/index?id=H-ACCOUNT-CHANGE');
});

test('卡片进入同一订单的退款弹层，拒绝空白原因并向订单列表回传申请状态', async () => {
  const order = { id: 'H-002', type: 'hospital', status: 'paid', payment: 'paid', amount: 200 };
  const requests = [];
  const page = usePage('detail', simulatedWx({
    request(options) {
      requests.push(options);
      const refund = options.method === 'POST';
      options.success({ statusCode: 200, data: {
        order: refund ? { ...order, status: 'refundRequested', refundReason: options.data.reason } : order
      } });
    }
  }));
  const events = [];
  page.getOpenerEventChannel = () => ({ emit: (...args) => events.push(args) });
  page.onLoad({ id: order.id, role: 'patient', refund: '1' });
  await page.onShow();
  assert.equal(page.data.refundOpen, true);
  page.onRefundInput({ detail: { value: '  ' } });
  await page.submitRefund();
  assert.equal(page.data.refundError, '请填写退款原因');
  assert.equal(requests.length, 1);
  page.onRefundInput({ detail: { value: '  已自行安排护工  ' } });
  await page.submitRefund();
  assert.equal(requests[1].url.endsWith('/api/demo/patient/orders/H-002/refund'), true);
  assert.deepEqual(requests[1].data, { reason: '已自行安排护工' });
  assert.equal(page.data.order.status, 'refundRequested');
  assert.equal(page.data.refundOpen, false);
  assert.equal(page.data.canApplyRefund, false);
  assert.equal(events[0][0], 'patientOrderChanged');
  assert.equal(events[0][1].id, 'H-002');
});

test('医院和居家未提交草稿在同会话保留，重新下单清空医院确认步骤', async () => {
  const wx = simulatedWx({ request() { assert.fail(); } });
  const hospital = usePage('hospital', wx);
  await hospital.onLoad();
  for (const [name, value] of Object.entries(hospitalValues)) hospital.updateField(name, value);
  hospital.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await hospital.next();
  signHospitalAgreement(hospital);
  const booking = usePage('booking', wx);
  booking.onLoad();
  booking.updateField('address', '测试居家地址');
  const again = usePage('hospital', wx);
  await again.onLoad();
  assert.equal(again.data.values.bed, '012');
  assert.equal(again.data.step, 2);
  assert.ok(again.data.agreementSignature.strokes[0].length > 1);
  const againBooking = usePage('booking', wx);
  againBooking.onLoad();
  assert.equal(againBooking.data.values.address, '测试居家地址');
  const fresh = usePage('hospital', wx);
  await fresh.onLoad({ fresh: '1' });
  assert.equal(fresh.data.values.patient, '');
  assert.equal(fresh.data.step, 1);
  assert.equal(fresh.data.agreementSignature, null);
});

test('从列表申请退款后保留当前类别和列表窗口，重新进入我的订单回显类别', async () => {
  const paid = { id: 'H-011', type: 'hospital', status: 'paid', payment: 'paid', amount: 200 };
  const older = { id: 'H-001', type: 'hospital', status: 'paid', payment: 'paid', amount: 200 };
  let navigation;
  const wx = simulatedWx({
    request(options) {
      assert.match(options.url, /service=hospital/);
      options.success({ statusCode: 200, data: { orders: [paid, older], total: 3, page: 1, hasMore: true } });
    }
  });
  wx.navigateTo = details => { navigation = details; };
  const page = usePage('orders', wx);
  await page.onLoad();
  await page.changeService({ currentTarget: { dataset: { service: 'hospital' } } });
  page.openRefund({ currentTarget: { dataset: { id: 'H-011' } } });
  assert.equal(navigation.url, '/pages/detail/index?role=patient&id=H-011&refund=1');
  navigation.events.patientOrderChanged({ ...paid, status: 'refundRequested', refundReason: '测试说明' });
  assert.equal(page.data.service, 'hospital');
  assert.equal(page.data.hasMore, true);
  assert.deepEqual(page.data.orders.map(order => [order.id, order.statusText]), [
    ['H-011', '退款申请中'],
    ['H-001', '支付成功']
  ]);
  const reopened = usePage('orders', wx);
  await reopened.onLoad();
  assert.equal(reopened.data.service, 'hospital');
});
