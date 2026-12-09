import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { respondHospitalPricing, signHospitalAgreement, tier } from './hospital-signature-fixture.mjs';

const require = createRequire(import.meta.url);
const paths = [
  '../miniapp/common/api.js', '../miniapp/common/session.js', '../miniapp/common/patient-state.js',
  '../miniapp/common/appointment.js', '../miniapp/pages/booking/index.js', '../miniapp/pages/hospital/index.js',
  '../miniapp/pages/result/index.js'
];
const validHome = {
  patient: '测试·被照护人', selfCare: '半自理', address: '测试地址 8 号', floor: 'A-302',
  contact: '联调联系人', phone: '18923736442', note: '模拟填写，测试粘贴'
};
const validHospital = {
  ...validHome, department: '内科病区', bed: '012', noBed: false, gender: '女护工'
};

function fixture(t, handle, { local = true, stored = local, holdLogin = false } = {}) {
  const config = require('../miniapp/common/config.js');
  const resetModules = () => paths.forEach(path => delete require.cache[require.resolve(path)]);
  const environment = config.environment;
  config.environment = () => ({ local, origin: 'https://care.example.test' });
  resetModules();
  const calls = [];
  const logins = [];
  const localLogins = [];
  const scrolls = [];
  const redirects = [];
  const storage = new Map();
  let definition;
  const identity = local ? 'patient' : 'a'.repeat(64);
  if (stored) storage.set('care.session.' + (local ? 'local.' : 'wechat.') + 'patient',
    { role: 'patient', token: 'test-token', identity });
  globalThis.Page = page => { definition = page; };
  globalThis.wx = {
    login(options) {
      logins.push(options);
      if (!holdLogin) options.success({ code: 'test-login' });
    },
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getWindowInfo: () => ({ statusBarHeight: 20 }),
    pageScrollTo: options => scrolls.push(options),
    redirectTo: ({ url }) => redirects.push(url),
    request(options) {
      if (options.url.endsWith('/api/config')) return respond(options, 200, { features: { demoTransactions: true } });
      if (respondHospitalPricing(options)) return;
      if (options.url.endsWith('/api/auth/wechat')) return respond(options, 200, { role: 'patient', token: 'test-token', accountId: identity });
      if (options.url.endsWith('/api/auth/local')) {
        localLogins.push(options.data.identity);
        return respond(options, 200, { role: 'patient', token: 'test-token' });
      }
      calls.push(options);
      handle(options, calls.length);
    }
  };
  t.after(() => {
    config.environment = environment;
    resetModules();
    delete globalThis.wx;
    delete globalThis.Page;
  });
  return { calls, logins, localLogins, scrolls, redirects, async mount(path, options) {
    delete require.cache[require.resolve(path)];
    require(path);
    const instance = { ...definition, data: structuredClone(definition.data), setData(patch, done) {
      Object.assign(this.data, patch);
      done?.();
    } };
    await instance.onLoad(options);
    await instance.onShow?.();
    return instance;
  } };
}

function respond(options, statusCode, data) {
  options.success({ statusCode, data });
}

function fill(page, values) {
  for (const [name, value] of Object.entries(values)) page.updateField(name, value);
}

function paste(page, field, value) {
  page.onInput({ currentTarget: { dataset: { field } }, detail: { value } });
}

const bookingPath = '../miniapp/pages/booking/index.js';
const hospitalPath = '../miniapp/pages/hospital/index.js';
const resultPath = '../miniapp/pages/result/index.js';

test('预约提交后的结果页直接显示服务器回执，再打开时重新查单', async t => {
  const order = { id: 'HOME-FAST', type: 'home', status: 'reserved', payment: 'offline' };
  const { mount, calls } = fixture(t, options => respond(options, 200, { order }));
  const booking = await mount(bookingPath);
  fill(booking, validHome);
  await booking.submit();
  const result = await mount(resultPath, { id: order.id });
  assert.equal(result.data.successTitle, '预约成功');
  assert.deepEqual(calls.map(call => call.method), ['POST']);
  const reopened = await mount(resultPath, { id: order.id });
  assert.equal(reopened.data.successTitle, '预约成功');
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET']);
});

test('更换本机患者身份后，结果页须用当前会话重新查单', async t => {
  const order = { id: 'HOME-OWNED', type: 'home', status: 'reserved', payment: 'offline' };
  const { mount, calls } = fixture(t, options => {
    if (options.method === 'POST') return respond(options, 201, { order });
    assert.equal(options.header.Authorization, 'Bearer another-token');
    respond(options, 404, { error: { message: '找不到该订单' } });
  });
  const booking = await mount(bookingPath);
  fill(booking, validHome);
  await booking.submit();
  wx.setStorageSync('care.session.local.patient', { role: 'patient', identity: 'patient-other', token: 'another-token' });
  const result = await mount(resultPath, { id: order.id });
  assert.equal(result.data.order, null);
  assert.equal(result.data.error, '找不到该订单');
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET']);
});

test('两类陪护在字段旁校验，医院保留确认流程和小屏滚动', async t => {
  const { mount, scrolls, calls } = fixture(t, () => assert.fail('无效资料禁止提交订单'));
  const hospital = await mount(hospitalPath);
  hospital.next();
  assert.ok(hospital.data.errors.department);
  assert.ok(hospital.data.errors.selfCare);
  assert.equal(scrolls.at(-1).selector, '#field-department');
  const booking = await mount(bookingPath);
  await booking.submit();
  assert.ok(booking.data.errors.patient);
  assert.ok(booking.data.errors.selfCare);
  assert.equal(scrolls.at(-1).selector, '#field-patient');
  assert.equal(calls.length, 0);

  for (const page of ['booking', 'hospital']) {
    const markup = readFileSync(new URL('../miniapp/pages/' + page + '/index.wxml', import.meta.url), 'utf8');
    const settings = JSON.parse(readFileSync(new URL('../miniapp/pages/' + page + '/index.json', import.meta.url), 'utf8'));
    assert.doesNotMatch(markup, /patientFormErrors/);
    assert.match(markup, /class="page-viewport"[^>]*bounces="{{false}}"/);
    assert.ok(markup.indexOf('is="patientHeader"') < markup.indexOf('class="page-viewport"'));
    assert.equal(settings.disableScroll, true);
    if (page === 'hospital') {
      assert.doesNotMatch(markup, /hospital-steps|>填写信息</);
      assert.match(markup, /核对被照护人与联系人/);
      assert.match(markup, /服务知情同意书/);
    }
  }
});

test('居家预约只有提交入口，开发工具首次点击自动建立联调会话并提交', async t => {
  const { mount, calls, logins, localLogins, redirects } = fixture(t, options => {
    respond(options, 201, { order: { id: 'HOME-FIRST' } });
  }, { stored: false });
  const page = await mount(bookingPath);
  await page.submit();
  assert.equal(localLogins.length, 0);
  assert.equal(calls.length, 0);
  fill(page, validHome);
  await page.submit();
  assert.deepEqual(localLogins, ['patient']);
  assert.equal(logins.length, 0);
  assert.deepEqual(calls.map(call => call.method), ['POST']);
  assert.deepEqual(redirects, ['/pages/result/index?id=HOME-FIRST']);
  const template = readFileSync(new URL('../miniapp/pages/booking/index.wxml', import.meta.url), 'utf8');
  assert.doesNotMatch(template, /bindtap="selectIdentity"/);
});

test('微信登录失败保留已填资料，重按提交预约即可登录并提交', async t => {
  const { mount, calls, logins, redirects } = fixture(t, options => {
    respond(options, 201, { order: { id: 'HOME-RETRY' } });
  }, { local: false, holdLogin: true });
  const page = await mount(bookingPath);
  fill(page, validHome);
  const first = page.submit();
  logins[0].fail();
  await first;
  assert.deepEqual(page.data.values, validHome);
  assert.match(page.data.failed, /微信登录未完成/);
  assert.equal(page.data.busy, false);
  assert.equal(calls.length, 0);
  const retry = page.submit();
  logins[1].success({ code: 'new-login' });
  await retry;
  assert.deepEqual(calls.map(call => call.method), ['POST']);
  assert.deepEqual(redirects, ['/pages/result/index?id=HOME-RETRY']);
});

test('居家手机号输入只保留11位数字，不足11位提交时定位并聚焦', async t => {
  const { mount, scrolls, calls } = fixture(t, options => respond(options, 201, { order: { id: 'HOME-1' } }));
  const page = await mount(bookingPath);
  fill(page, validHome);
  paste(page, 'phone', '189坏号码');
  assert.equal(page.data.values.phone, '189');
  assert.equal(page.data.errors.phone, undefined);
  await page.submit();
  assert.equal(scrolls[0].selector, '#field-phone');
  assert.equal(scrolls[0].offsetTop, -12);
  assert.equal(page.data.focusName, '');
  scrolls[0].complete();
  assert.equal(page.data.focusName, 'phone');
  assert.equal(page.data.values.phone, '189');
  assert.ok(page.data.errors.phone);
  assert.equal(calls.length, 0);
  paste(page, 'phone', '１８９23736442的99');
  assert.equal(page.data.values.phone, validHome.phone);
  assert.equal(page.data.errors.phone, undefined);
  await page.submit();
  assert.equal(calls[0].data.phone, validHome.phone);
  assert.equal(calls[0].data.patient, validHome.patient);
});

test('医院床位先定位输入后聚焦，未分配规则保留前导零并可定位到知情同意', async t => {
  const { mount, scrolls } = fixture(t, () => assert.fail('不应请求订单'));
  const page = await mount(hospitalPath);
  fill(page, validHospital);
  paste(page, 'bed', '０１２床');
  assert.equal(page.data.values.bed, '012');
  paste(page, 'bed', '床');
  page.next();
  assert.equal(scrolls[0].selector, '#field-bed');
  assert.equal(page.data.focusName, '');
  scrolls[0].complete();
  assert.equal(page.data.focusName, 'bed');
  assert.equal(page.data.errors.bed, '请填写床位号');
  assert.equal(page.data.values.bed, '');
  page.toggleNoBed();
  assert.equal(page.data.errors.bed, undefined);
  assert.equal(page.data.bedField.disabled, true);
  page.toggleNoBed();
  paste(page, 'bed', '012');
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await page.next();
  assert.equal(page.data.step, 2);
  assert.equal(page.data.values.bed, '012');
  await page.pay();
  assert.equal(scrolls.at(-1).selector, '#field-consent');
  scrolls.at(-1).complete();
  assert.equal(page.data.focusName, '');
  assert.equal(page.data.paymentOpen, false);
});

test('预约提交超时先查询已创建订单，屏蔽连点且不重复提交', async t => {
  let post;
  const { mount, calls, redirects } = fixture(t, options => {
    if (options.method === 'POST') post = options;
    else respond(options, 200, { order: { id: 'FOUND' } });
  }, { local: false });
  const page = await mount(bookingPath);
  fill(page, validHome);
  const running = page.submit();
  assert.equal(page.data.busy, true);
  await page.submit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  const key = post.header['Idempotency-Key'];
  post.fail({ errMsg: 'request:fail timeout' });
  await running;
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET']);
  assert.equal(new URL(calls[1].url).searchParams.get('requestKey'), key);
  assert.deepEqual(redirects, ['/pages/result/index?id=FOUND']);
});

test('等待微信登录立即显示办理中，防连点且服务端字段报错回到首处', async t => {
  const { mount, calls, logins, scrolls } = fixture(t, options => respond(options, 422, {
    error: { code: 'VALIDATION', fields: { address: '请核对服务地址。', phone: '请核对联系人电话。' } }
  }), { local: false, stored: false, holdLogin: true });
  const page = await mount(bookingPath);
  fill(page, validHome);
  const running = page.submit();
  await page.submit();
  assert.equal(page.data.busy, true);
  assert.equal(page.data.submitStage, 'authorizing');
  assert.equal(logins.length, 1);
  assert.equal(calls.length, 0);
  logins[0].success({ code: 'test-login' });
  await running;
  assert.equal(calls.length, 1);
  assert.deepEqual(page.data.values, validHome);
  assert.equal(page.data.busy, false);
  assert.equal(scrolls.at(-1).selector, '#field-address');
  scrolls.at(-1).complete();
  assert.equal(page.data.focusName, 'address');
});

test('未确认预约离开后保留资料，用户再次提交先查同一请求再沿用原键发送', async t => {
  const { mount, calls, redirects } = fixture(t, (options, number) => {
    if (number === 1) options.fail({ errMsg: 'request:fail timeout' });
    else if (options.method === 'GET') respond(options, 404, { error: { code: 'NOT_FOUND' } });
    else respond(options, 201, { order: { id: 'AFTER-RETRY' } });
  });
  const page = await mount(bookingPath);
  fill(page, validHome);
  await page.submit();
  assert.match(page.data.failed, /结果待确认/);
  assert.equal(page.data.values.address, validHome.address);
  page.onUnload();
  const reopened = await mount(bookingPath);
  assert.match(reopened.data.failed, /结果待确认/);
  assert.deepEqual(reopened.data.values, validHome);
  paste(reopened, 'address', '另一地址');
  assert.equal(reopened.data.values.address, validHome.address);
  await reopened.submit();
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET', 'GET', 'POST']);
  const key = calls[0].header['Idempotency-Key'];
  assert.equal(new URL(calls[2].url).searchParams.get('requestKey'), key);
  assert.equal(calls[3].header['Idempotency-Key'], key);
  assert.deepEqual(redirects, ['/pages/result/index?id=AFTER-RETRY']);
});

test('离开页面后收到订单结果时不跳转，再打开表单能进入已有订单', async t => {
  let write;
  const { mount, calls, redirects } = fixture(t, options => { write = options; });
  const page = await mount(bookingPath);
  fill(page, validHome);
  const running = page.submit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  page.onUnload();
  respond(write, 201, { order: { id: 'RESUME-RESULT' } });
  await running;
  assert.deepEqual(redirects, []);
  const resumed = await mount(bookingPath);
  assert.equal(resumed.data.submissionPending, true);
  assert.deepEqual(resumed.data.values, validHome);
  await resumed.submit();
  assert.equal(calls.length, 1);
  assert.deepEqual(redirects, ['/pages/result/index?id=RESUME-RESULT']);
});

test('医院模拟付款响应不确定，确认结果时先查订单且不重复写入', async t => {
  const { mount, calls, redirects } = fixture(t, options => {
    if (options.method === 'POST') respond(options, 503, { error: { message: '接口暂时不可用' } });
    else respond(options, 200, { order: { id: 'HOSPITAL-FOUND' } });
  });
  const page = await mount(hospitalPath);
  fill(page, validHospital);
  page.selectTier({ currentTarget: { dataset: { id: tier.id } } });
  await page.next();
  signHospitalAgreement(page);
  await page.pay();
  await page.submitDemoPayment();
  assert.equal(calls[0].data.bed, '012');
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET']);
  assert.deepEqual(redirects, ['/pages/result/index?id=HOSPITAL-FOUND']);
});
