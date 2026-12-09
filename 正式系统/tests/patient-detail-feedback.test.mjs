import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const filename = '../miniapp/pages/detail/index.js';
const order = { id: 'H-001', type: 'hospital', status: 'paid', payment: 'paid', demo: true, amount: 200 };

function fixture(t) {
  let definition;
  let timeoutRefund = false;
  let failRead = false;
  const calls = [];
  const notices = [];
  globalThis.Page = input => { definition = input; };
  globalThis.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getDeviceInfo: () => ({ platform: 'devtools' }),
    getWindowInfo: () => ({}),
    getStorageSync: () => ({ token: 'patient-token', role: 'patient', identity: 'patient' }),
    showToast: ({ title }) => notices.push(title),
    request(options) {
      calls.push(options);
      if (options.url.endsWith('/config')) {
        return options.success({ statusCode: 200, data: { features: { demoTransactions: true } } });
      }
      if (options.method === 'POST') return options.fail({ errMsg: 'request:fail timeout' });
      if (failRead) return options.fail({ errMsg: 'request:fail network' });
      const current = timeoutRefund ? { ...order, status: 'refundRequested', refundReason: '已另行安排' } : order;
      options.success({ statusCode: 200, data: { order: current } });
    }
  };
  delete require.cache[require.resolve(filename)];
  require(filename);
  const page = { ...definition, data: structuredClone(definition.data), setData(patch) { Object.assign(this.data, patch); } };
  page.onLoad({ id: order.id });
  t.after(() => { delete globalThis.Page; delete globalThis.wx; });
  return { page, calls, notices, recordRefund: () => { timeoutRefund = true; }, readOffline: () => { failRead = true; } };
}

test('a local refund that timed out is reported as successful once the same reason is found', async t => {
  const { page, calls, notices, recordRefund } = fixture(t);
  await page.onShow();
  page.openRefund();
  page.onRefundInput({ detail: { value: '已另行安排' } });
  recordRefund();
  await page.submitRefund();
  assert.equal(calls.filter(options => options.method === 'POST').length, 1);
  assert.equal(page.data.order.status, 'refundRequested');
  assert.equal(page.data.refundOpen, false);
  assert.equal(page.data.refundBusy, false);
  assert.deepEqual(notices, ['测试退款申请提交成功']);
});

test('a failed detail refresh preserves the visible order and provides a retry', async t => {
  const { page, readOffline } = fixture(t);
  await page.onShow();
  readOffline();
  await page.onShow();
  assert.equal(page.data.order.id, order.id);
  assert.match(page.data.refreshFailed, /网络/);
  assert.equal(page.data.refreshing, false);
});

test('医院下单回执首次打开和重新查单都能显示已保存的预付信息', async t => {
  const state = require('../miniapp/common/patient-state.js');
  const session = { token: 'patient-token', role: 'patient', identity: 'patient' };
  const submitted = {
    ...order,
    amount: 600,
    hospitalQuote: { startDate: '2026-12-07', prepaidDays: 2, totalCents: 60000 }
  };
  let calls = 0;
  globalThis.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getDeviceInfo: () => ({ platform: 'devtools' }),
    getStorageSync: () => session,
    request(options) {
      calls++;
      options.success({ statusCode: 200, data: { order: submitted } });
    }
  };
  let definition;
  globalThis.Page = input => { definition = input; };
  const resultPath = '../miniapp/pages/result/index.js';
  delete require.cache[require.resolve(resultPath)];
  require(resultPath);
  t.after(() => {
    state.resetPatientState();
    delete globalThis.Page;
    delete globalThis.wx;
  });

  state.saveOrderResult({ order: submitted, receivedAt: Date.now() }, session);
  for (const expectedCalls of [0, 1]) {
    const page = { ...definition, data: structuredClone(definition.data), setData(patch) { Object.assign(this.data, patch); } };
    page.onLoad({ id: submitted.id });
    await page.onShow();
    assert.equal(calls, expectedCalls);
    assert.equal(page.data.order.hospitalQuote?.startDate, '2026-12-07');
    assert.equal(page.data.order.hospitalQuote?.prepaidDays, 2);
    assert.equal(page.data.order.amount, 600);
  }
});

test('detail, result and identity pages scroll inside a non-bouncing viewport', async () => {
  for (const name of ['detail', 'result', 'identity']) {
    const directory = new URL(`../miniapp/pages/${name}/`, import.meta.url);
    const [configText, markup] = await Promise.all([
      readFile(new URL('index.json', directory), 'utf8'),
      readFile(new URL('index.wxml', directory), 'utf8'),
    ]);
    const config = JSON.parse(configText);
    assert.equal(config.disableScroll, true, name);
    const viewport = markup.match(/<scroll-view class="page-viewport"[^>]*>/)?.[0] || '';
    assert.match(viewport, /scroll-y="\{\{true\}\}"/);
    assert.match(viewport, /enhanced="\{\{true\}\}"/);
    assert.match(viewport, /bounces="\{\{false\}\}"/);
    if (name === 'detail') {
      assert.ok(markup.indexOf('is="patientHeader"') >= 0 && markup.indexOf('is="patientHeader"') < markup.indexOf('class="page-viewport"'));
      assert.match(viewport, /viewportHeight/);
      assert.match(markup, /<\/scroll-view>\s*<view class="detail-feedback/);
      assert.match(markup, /<scroll-view class="refund-dialog-scroll"[^>]+bounces="\{\{false\}\}"/);
    }
    if (name === 'result') {
      assert.match(markup, /<\/scroll-view>\s*<template is="consultationDialog"/);
    }
  }
});

test('订单详情按窗口和胶囊位置计算滚动区及退款弹窗安全位置', t => {
  const { page } = fixture(t);
  wx.getWindowInfo = () => ({ windowHeight: 568, windowWidth: 320, statusBarHeight: 20 });
  wx.getMenuButtonBoundingClientRect = () => ({ left: 228, top: 24, bottom: 56, height: 32 });
  page.onResize();
  assert.equal(page.data.viewportHeight, '504px');
  assert.ok(page.data.dialogTop >= 64);
  page.role = 'manager';
  page.onResize();
  assert.equal(page.data.headerInset, 20);
  assert.equal(page.data.viewportHeight, '504px');
});
