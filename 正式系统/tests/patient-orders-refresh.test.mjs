import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const filename = '../miniapp/pages/orders/index.js';

async function patientPage(t) {
  const requests = [];
  const scrolls = [];
  let scrollTop = 0;
  let token = 'patient-a';
  let navigation;
  let definition;
  let page;
  globalThis.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getDeviceInfo: () => ({ platform: 'devtools' }),
    getWindowInfo: () => ({ statusBarHeight: 20 }),
    getStorageSync: () => ({ token, role: 'patient', identity: token }),
    request(options) {
      if (options.url.endsWith('/api/config')) options.success({ statusCode: 200, data: { features: {} } });
      else requests.push(options);
    },
    navigateTo: ({ url }) => { navigation = url; },
    stopPullDownRefresh() {},
    pageScrollTo(options) { scrolls.push(options); scrollTop = options.scrollTop; },
    createSelectorQuery() {
      return {
        selectAll: () => ({ boundingClientRect() {} }),
        selectViewport: () => ({ scrollOffset() {} }),
        exec(callback) {
          const tiles = page.data.orders.map(({ id }, index) => {
            const top = index * 100 - scrollTop;
            return { dataset: { id }, top, bottom: top + 100 };
          });
          callback([tiles, { scrollTop }]);
        }
      };
    }
  };
  globalThis.Page = input => { definition = input; };
  const { selectOrderService } = require('../miniapp/common/patient-state.js');
  selectOrderService('hospital');
  delete require.cache[require.resolve(filename)];
  require(filename);
  page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch, done) {
      Object.assign(this.data, patch);
      done?.();
    }
  };
  t.after(() => {
    page.onUnload();
    selectOrderService('all');
    delete globalThis.wx;
    delete globalThis.Page;
  });
  await page.onLoad();
  const initial = page.onShow();
  await setImmediate();
  reply(requests.shift(), ['H-4', 'H-3'], { hasMore: true, total: 5 });
  await initial;
  return {
    page, requests, scrolls, navigation: () => navigation,
    scrollTo(value) { scrollTop = value; },
    switchAccount(value) { token = value; }
  };
}

function reply(request, ids, { page = 1, hasMore = false, total = ids.length } = {}) {
  assert.ok(request, '应有待响应的订单列表请求');
  request.success({ statusCode: 200, data: {
    orders: ids.map(id => ({ id, type: 'hospital', status: 'paid', createdAt: '2026-12-05T08:00:00Z' })),
    page, hasMore, total
  } });
}

const ids = page => page.data.orders.map(order => order.id);
const params = request => new URL(request.url).searchParams;

test('我的订单关闭整页回弹，仍可在内容区触底加载', () => {
  const pageConfig = JSON.parse(readFileSync(new URL('../miniapp/pages/orders/index.json', import.meta.url), 'utf8'));
  const markup = readFileSync(new URL('../miniapp/pages/orders/index.wxml', import.meta.url), 'utf8');
  assert.equal(pageConfig.disableScroll, true);
  const viewport = markup.match(/<scroll-view class="page-viewport"[^>]*>/)?.[0] || '';
  assert.match(viewport, /enhanced="\{\{true\}\}"/);
  assert.match(viewport, /bounces="\{\{false\}\}"/);
  assert.match(viewport, /bindscrolltolower="onReachBottom"/);
  assert.doesNotMatch(viewport, /refresher-enabled=/);
});

async function openSecondPage(fixture) {
  const next = fixture.page.onReachBottom();
  await setImmediate();
  const request = fixture.requests.shift();
  assert.equal(params(request).get('page'), '2');
  assert.equal(params(request).has('cursor'), false);
  reply(request, ['H-2', 'H-1'], { page: 2, hasMore: true, total: 5 });
  await next;
}

test('患者从详情返回刷新当前过滤窗口，新增订单后仍停留在原卡片', async t => {
  const fixture = await patientPage(t);
  const { page, requests, scrolls } = fixture;
  await openSecondPage(fixture);
  fixture.scrollTo(305);
  page.openDetail('H-1');
  assert.equal(fixture.navigation(), '/pages/detail/index?role=patient&id=H-1');
  page.onHide?.();

  const returned = page.onShow();
  const duplicate = page.onShow();
  await setImmediate();
  assert.equal(requests.length, 1);
  assert.deepEqual(ids(page), ['H-4', 'H-3', 'H-2', 'H-1']);
  const first = requests.shift();
  assert.equal(params(first).get('service'), 'hospital');
  assert.equal(params(first).get('page'), '1');
  reply(first, ['H-new', 'H-4'], { hasMore: true, total: 6 });
  await setImmediate();
  const second = requests.shift();
  assert.equal(params(second).get('page'), '2');
  assert.equal(params(second).has('cursor'), false);
  reply(second, ['H-3', 'H-2'], { page: 2, hasMore: true, total: 6 });
  await setImmediate();
  const third = requests.shift();
  assert.equal(params(third).get('page'), '3');
  reply(third, ['H-1', 'H-0'], { page: 3, total: 6 });
  await Promise.all([returned, duplicate]);
  assert.deepEqual(ids(page), ['H-new', 'H-4', 'H-3', 'H-2', 'H-1', 'H-0']);
  assert.equal(page.data.page, 3);
  assert.equal(page.data.service, 'hospital');
  assert.deepEqual(scrolls, [{ scrollTop: 405, duration: 0 }]);
});

test('患者回前台刷新后续页失败时保留已浏览的窗口和位置，且可重试', async t => {
  const fixture = await patientPage(t);
  const { page, requests, scrolls } = fixture;
  await openSecondPage(fixture);
  fixture.scrollTo(220);
  const refresh = page.onShow();
  await setImmediate();
  assert.equal(requests.length, 1);
  reply(requests.shift(), ['H-new', 'H-4'], { hasMore: true, total: 6 });
  await setImmediate();
  assert.equal(params(requests[0]).get('page'), '2');
  requests.shift().fail();
  await refresh;
  assert.match(page.data.failed, /网络/);
  assert.equal(page.data.page, 2);
  assert.equal(page.data.loading, false);
  assert.deepEqual(ids(page), ['H-4', 'H-3', 'H-2', 'H-1']);
  assert.deepEqual(scrolls, []);
  const retry = page.retryList();
  await setImmediate();
  reply(requests.shift(), ['H-4', 'H-3'], { hasMore: true, total: 5 });
  await setImmediate();
  reply(requests.shift(), ['H-2', 'H-1'], { page: 2, hasMore: true, total: 5 });
  await retry;
  assert.equal(page.data.failed, '');
  assert.equal(page.data.page, 2);
});

test('患者按页刷新遇新单移动分页时从第一页重取完整窗口', async t => {
  const fixture = await patientPage(t);
  const { page, requests } = fixture;
  await openSecondPage(fixture);
  const refresh = page.onShow();
  await setImmediate();
  reply(requests.shift(), ['H-4', 'H-3'], { hasMore: true, total: 5 });
  await setImmediate();
  reply(requests.shift(), ['H-3', 'H-2'], { page: 2, hasMore: true, total: 6 });
  await setImmediate();
  assert.deepEqual(ids(page), ['H-4', 'H-3', 'H-2', 'H-1']);
  const restart = requests.shift();
  assert.ok(restart, '分页发生移动后应重新请求第一页');
  assert.equal(params(restart).get('page'), '1');
  reply(restart, ['H-new', 'H-4'], { hasMore: true, total: 6 });
  await setImmediate();
  const second = requests.shift();
  assert.equal(params(second).get('page'), '2');
  reply(second, ['H-3', 'H-2'], { page: 2, hasMore: true, total: 6 });
  await refresh;
  assert.deepEqual(ids(page), ['H-new', 'H-4', 'H-3', 'H-2']);
  assert.equal(page.data.page, 2);
  assert.equal(page.data.total, 6);
});

test('患者切换服务筛选后忽略迟到的前台刷新结果', async t => {
  const { page, requests, navigation } = await patientPage(t);
  const foreground = page.onShow();
  await setImmediate();
  const older = requests.shift();
  assert.ok(older);
  assert.equal(page.data.blockingLoad, false);
  const filter = page.changeService({ currentTarget: { dataset: { service: 'home' } } });
  await setImmediate();
  assert.equal(page.data.filterPending, true);
  assert.equal(page.data.blockingLoad, true);
  assert.deepEqual(ids(page), ['H-4', 'H-3']);
  page.openDetail('H-4');
  assert.equal(navigation(), undefined);
  assert.equal(params(requests[0]).get('service'), 'home');
  reply(requests.shift(), ['J-1']);
  await filter;
  reply(older, ['H-stale']);
  await foreground;
  assert.equal(page.data.service, 'home');
  assert.equal(page.data.filterPending, false);
  assert.equal(page.data.blockingLoad, false);
  assert.deepEqual(ids(page), ['J-1']);
});

test('患者切换账号后清空旧卡片，且旧账号的刷新响应不能覆盖当前列表', async t => {
  const fixture = await patientPage(t);
  const { page, requests } = fixture;
  const oldRefresh = page.onShow();
  await setImmediate();
  const oldRequest = requests.shift();
  assert.equal(oldRequest.header.Authorization, 'Bearer patient-a');
  fixture.switchAccount('patient-b');
  const newRefresh = page.onShow();
  await setImmediate();
  assert.deepEqual(ids(page), []);
  const newRequest = requests.shift();
  assert.equal(newRequest.header.Authorization, 'Bearer patient-b');
  reply(newRequest, ['H-B']);
  await newRefresh;
  reply(oldRequest, ['H-A']);
  await oldRefresh;
  assert.deepEqual(ids(page), ['H-B']);
});
