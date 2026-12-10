import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const filename = '../miniapp/pages/orders/index.js';

test('我的订单在开启在线收款时显示 30 分钟内待付款医院订单，支持续付和取消', async t => {
  const storage = new Map();
  let navigated = '';
  let definition;
  let pendingResponse = [{
    id: 'PH-PENDING-1', requestKey: 'req-p1', remainingSeconds: 1450,
    amount: 520, location: '骨科病区 · 012 床', patient: '张大爷', startDate: '2026-12-10', prepaidDays: 2,
  }];
  let resumeCalls = 0;
  let closeCalls = 0;

  globalThis.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
    getDeviceInfo: () => ({ platform: 'ios' }),
    getWindowInfo: () => ({ statusBarHeight: 20 }),
    getStorageSync: key => {
      if (key.includes('.session.')) return { token: 'patient-tok', role: 'patient', identity: 'a'.repeat(64) };
      return storage.get(key) ?? '';
    },
    setStorageSync: (key, val) => storage.set(key, val),
    removeStorageSync: key => storage.delete(key),
    navigateTo: ({ url }) => { navigated = url; },
    stopPullDownRefresh() {},
    requestPayment: ({ success }) => success(),
    request(options) {
      const { pathname } = new URL(options.url);
      if (pathname === '/api/config') {
        options.success({ statusCode: 200, data: { features: { hospitalBooking: true } } });
      } else if (pathname === '/api/patient/orders') {
        options.success({ statusCode: 200, data: { orders: [], total: 0, page: 1, pageSize: 6, hasMore: false } });
      } else if (pathname === '/api/patient/hospital-payments/pending') {
        options.success({ statusCode: 200, data: { payments: pendingResponse } });
      } else if (pathname === '/api/patient/hospital-payments/query') {
        resumeCalls += 1;
        if (options.data.resume) {
          options.success({ statusCode: 200, data: { orderId: 'PH-PENDING-1', payment: { package: 'prepay_id=ok' } } });
        } else {
          options.success({ statusCode: 200, data: { order: { id: 'PH-PENDING-1', type: 'hospital', status: 'paid', payment: 'paid' } } });
        }
      } else if (pathname === '/api/patient/hospital-payments/close') {
        closeCalls += 1;
        pendingResponse = [];
        options.success({ statusCode: 200, data: { closed: true, orderId: options.data.id } });
      }
    },
  };
  globalThis.Page = input => { definition = input; };

  const configPath = require.resolve('../miniapp/common/config.js');
  const originalConfig = require(configPath);
  const { selectOrderService } = require('../miniapp/common/patient-state.js');
  selectOrderService('all');

  // Override environment() so trial mode has a test origin.
  require.cache[configPath].exports = {
    ...originalConfig,
    environment: () => ({ development: false, local: false, preview: null, origin: 'https://trial.example.com' }),
  };
  delete require.cache[require.resolve('../miniapp/common/api.js')];
  delete require.cache[require.resolve('../miniapp/common/session.js')];
  delete require.cache[require.resolve('../miniapp/common/hospital-payment.js')];
  delete require.cache[require.resolve('../miniapp/common/order-list.js')];
  delete require.cache[require.resolve(filename)];
  require(filename);

  const page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch, done) { Object.assign(this.data, patch); done?.(); },
  };
  t.after(() => {
    page.onUnload?.();
    require.cache[configPath].exports = originalConfig;
    delete globalThis.wx;
    delete globalThis.Page;
  });

  await page.onLoad();
  await page.onShow();
  await setImmediate();
  assert.equal(page.data.pendingPayments.length, 1);
  assert.equal(page.data.pendingPayments[0].remainingText, '剩 25 分钟');

  // 续付成功跳转到结果页
  await page.resumePendingPayment({ currentTarget: { dataset: { id: 'PH-PENDING-1' } } });
  assert.equal(resumeCalls, 2);
  assert.equal(page.data.pendingPayments.length, 0);
  assert.match(navigated, /\/pages\/result\/index\?id=PH-PENDING-1/);

  // 测试取消未付款订单
  page.setData({ pendingPayments: [{ id: 'PH-PENDING-2', requestKey: 'req-p2', remainingText: '剩 10 分钟' }] });
  await page.cancelPendingPayment({ currentTarget: { dataset: { id: 'PH-PENDING-2' } } });
  assert.equal(closeCalls, 1);
  assert.equal(page.data.pendingPayments.length, 0);
});
