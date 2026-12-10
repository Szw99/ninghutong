import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const filename = '../miniapp/pages/manage/index.js';

async function managePage(t, { windowWidth = 390, statusBarHeight = 44, capsule = {}, loggedIn = true,
  localLoginAvailable = false, platform = 'devtools' } = {}) {
  const requests = [];
  const changes = [];
  const calls = [];
  const toasts = [];
  const navigations = [];
  let definition;
  let navigation;
  let foreground;
  let page;
  let saved = loggedIn ? { token: 'manager-token', role: 'manager' } : null;
  globalThis.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getDeviceInfo: () => ({ platform }),
    getWindowInfo: () => ({ windowWidth, statusBarHeight }),
    getMenuButtonBoundingClientRect: () => capsule,
    getStorageSync: () => saved,
    setStorageSync(key, value) { saved = value; },
    removeStorageSync() { saved = null; },
    pageScrollTo() {},
    stopPullDownRefresh() {},
    onAppShow(callback) { foreground = callback; },
    offAppShow(callback) { if (foreground === callback) foreground = undefined; },
    navigateTo(options) { navigation = options.url; navigations.push(options); },
    makePhoneCall(options) { calls.push(options); },
    showToast(options) { toasts.push(options.title); },
    request(options) { requests.push(options); }
  };
  globalThis.getCurrentPages = () => [page];
  globalThis.Page = input => { definition = input; };
  delete require.cache[require.resolve(filename)];
  require(filename);
  page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(update, done) {
      changes.push(update);
      for (const [key, value] of Object.entries(update)) {
        const index = /^orders\[(\d+)\]$/.exec(key);
        if (index) this.data.orders[Number(index[1])] = value;
        else this.data[key] = value;
      }
      done?.();
    }
  };
  t.after(() => {
    page.onUnload();
    delete globalThis.wx;
    delete globalThis.getCurrentPages;
    delete globalThis.Page;
  });
  page.onLoad();
  const initial = page.onShow();
  await setImmediate();
  let initialLogin;
  if (!loggedIn && platform === 'devtools') {
    initialLogin = requests.shift();
    assert.match(initialLogin?.url || '', /\/auth\/local$/);
    if (localLoginAvailable) initialLogin.success({ statusCode: 200, data: { token: 'manager-token', role: 'manager' } });
    else initialLogin.fail({ errMsg: 'connection failed' });
    await setImmediate();
  }
  if (loggedIn || localLoginAvailable) reply(requests.shift(), ['H-1'], { hasMore: true, nextCursor: 'older' });
  await initial;
  return { page, requests, changes, calls, toasts, navigations, initialLogin, foreground: () => foreground?.(), navigation: () => navigation };
}

function reply(request, ids, fields = {}) {
  request.success({ statusCode: 200, data: {
    orders: ids.map(id => ({ id, type: 'hospital', status: 'paid', dialPhone: '137-0000-0000', createdAt: '2026-12-05T08:00:00Z' })),
    page: 1, total: ids.length, hasMore: false, ...fields
  } });
}

const orderIds = page => page.data.orders.map(order => order.id);
const search = (page, value) => page.onSearch({ detail: { value } });
const params = request => new URL(request.url).searchParams;
const tap = dataset => ({ currentTarget: { dataset } });

test('本机管理端首次进入自动登录并加载订单', async t => {
  const { page, initialLogin, navigations, requests } = await managePage(t, { loggedIn: false, localLoginAvailable: true });
  assert.deepEqual(initialLogin.data, { identity: 'manager' });
  assert.equal(page.data.accessBlocked, false);
  assert.equal(page.data.loginBusy, false);
  assert.deepEqual(orderIds(page), ['H-1']);
  await page.onShow();
  assert.equal(requests.length, 0);
  assert.deepEqual(navigations, []);
});

test('本机管理端自动登录失败时保留重试，连续点击不会重复登录', async t => {
  const { page, requests, navigations } = await managePage(t, { loggedIn: false });
  const markup = readFileSync(new URL('../miniapp/pages/manage/index.wxml', import.meta.url), 'utf8');
  const login = markup.match(/<button[^>]*class="[^"]*manage-login-button[^"]*"[^>]*>/);
  assert.ok(login && login.index < markup.indexOf('<scroll-view'), '登录按钮在订单滚动视图外');
  const handler = /bindtap="([^"]+)"/.exec(login[0])?.[1];
  assert.equal(handler, 'loginManager');
  assert.equal(page.data.accessBlocked, true);
  assert.match(page.data.accessMessage, /网络连接失败/);
  await page.openFilter();
  await page.openNotice();
  assert.equal(page.data.filterOpen, false);
  assert.equal(page.data.noticeOpen, false);
  const signingIn = page[handler]();
  await page[handler]();
  assert.equal(page.data.loginBusy, true);
  assert.equal(requests.length, 1);
  const loginRequest = requests.shift();
  assert.match(loginRequest.url, /\/auth\/local$/);
  loginRequest.success({ statusCode: 200, data: { token: 'manager-token', role: 'manager' } });
  await setImmediate();
  reply(requests.shift(), ['H-1']);
  await signingIn;
  assert.equal(page.data.loginBusy, false);
  assert.equal(page.data.accessBlocked, false);
  assert.deepEqual(orderIds(page), ['H-1']);
  assert.deepEqual(navigations, []);
});

test('真机调试包没有配置服务地址时，显示具体原因和空订单，隐藏不可用操作', async t => {
  const { page, requests } = await managePage(t, { loggedIn: false, platform: 'ios' });
  assert.equal(page.data.accessBlocked, true);
  assert.match(page.data.accessMessage, /暂时无法连接订单服务/);
  assert.equal(page.data.accessAction, '');
  assert.deepEqual(orderIds(page), []);
  await page.loginManager();
  assert.equal(requests.length, 0);
});

test('值守人员在提醒弹层取得模板后，由点击触发微信订阅确认', async t => {
  const { page, requests } = await managePage(t);
  const prompts = [];
  wx.requestSubscribeMessage = options => prompts.push(options);
  const opening = page.openNotice();
  await setImmediate();
  const recent = requests.find(item => new URL(item.url).pathname === '/api/manage/recent');
  const subscriptions = requests.find(item => new URL(item.url).pathname === '/api/manage/notice-subscriptions');
  assert.ok(subscriptions);
  assert.equal(subscriptions.header.Authorization, 'Bearer manager-token');
  assert.deepEqual(prompts, []);
  reply(recent, []);
  subscriptions.success({ statusCode: 200, data: { templateIds: ['home-template', 'hospital-template'] } });
  await opening;
  await setImmediate();
  assert.deepEqual(page.data.noticeTemplateIds, ['home-template', 'hospital-template']);
  page.subscribeToNotice();
  page.subscribeToNotice();
  assert.equal(prompts.length, 1);
  assert.deepEqual(prompts[0].tmplIds, ['home-template', 'hospital-template']);
  prompts[0].success({ 'home-template': 'accept', 'hospital-template': 'reject' });
  prompts[0].complete();
  assert.match(page.data.noticeSubscribeMessage, /部分/);
  page.closeNotice();
  page.subscribeToNotice();
  assert.equal(prompts.length, 1);
});

test('管理端关闭整页回弹，主列表和弹层在各自区域内滚动', () => {
  const pageConfig = JSON.parse(readFileSync(new URL('../miniapp/pages/manage/index.json', import.meta.url), 'utf8'));
  const markup = readFileSync(new URL('../miniapp/pages/manage/index.wxml', import.meta.url), 'utf8');
  assert.equal(pageConfig.disableScroll, true);
  const viewport = markup.match(/<scroll-view class="page-viewport"[^>]*>/)?.[0] || '';
  assert.match(viewport, /enhanced="\{\{true\}\}"/);
  assert.match(viewport, /bounces="\{\{false\}\}"/);
  assert.match(viewport, /bindscrolltolower="onReachBottom"/);
  assert.match(viewport, /bindrefresherrefresh="onPullDownRefresh"/);
  assert.ok(markup.indexOf('class="manage-chrome"') < markup.indexOf(viewport));
  for (const sheet of markup.matchAll(/<scroll-view class="management-sheet-body"[^>]*>/g)) {
    assert.match(sheet[0], /bounces="\{\{false\}\}"/);
  }
});

test('管理端顶栏与微信胶囊同排，窄屏标题和铃铛不互相遮挡', async t => {
  const { page } = await managePage(t, { capsule: { left: 296, top: 51, height: 32 } });
  assert.equal(page.data.titleCenter, 195);
  assert.equal(page.data.noticeRight, 98);
  assert.ok(Math.abs(page.data.navigationTop + 22 - 67) <= 2);
  assert.equal(page.data.systemHeight, page.data.navigationTop + 44);

  wx.getWindowInfo = () => ({ windowWidth: 320, statusBarHeight: 20 });
  wx.getMenuButtonBoundingClientRect = () => ({ left: 226, top: 24, height: 32 });
  page.onResize();
  assert.equal(page.data.noticeRight, 98);
  assert.ok(page.data.titleCenter >= 152 && page.data.titleCenter <= 160);
  assert.ok(page.data.titleCenter + 36 < 320 - page.data.noticeRight - 4 - 21);
  assert.ok(page.data.navigationTop >= 20);
  assert.equal(page.data.systemHeight, page.data.navigationTop + 44);
});

test('防抖及搜索请求期间保留订单，触底后仍提交最新搜索，过期响应不覆盖结果', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { page, requests } = await managePage(t);
  search(page, '甲');
  assert.deepEqual(orderIds(page), ['H-1']);
  await page.onReachBottom();
  await page.onPullDownRefresh();
  assert.equal(requests.length, 0);
  t.mock.timers.tick(230);
  await setImmediate();
  const earlier = requests.shift();
  assert.equal(params(earlier).get('q'), '甲');
  assert.equal(params(earlier).get('page'), '1');

  search(page, '乙');
  t.mock.timers.tick(230);
  await setImmediate();
  const latest = requests.shift();
  assert.equal(params(latest).get('q'), '乙');
  assert.deepEqual(orderIds(page), ['H-1']);
  reply(latest, ['H-2']);
  await setImmediate();
  reply(earlier, ['H-stale']);
  await setImmediate();
  assert.deepEqual(orderIds(page), ['H-2']);
  assert.equal(page.data.loading, false);
});

test('分类和组合筛选期间显示旧卡片，清除筛选接管待提交搜索', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { page, requests } = await managePage(t);
  const category = page.changeService({ currentTarget: { dataset: { service: 'home' } } });
  await setImmediate();
  assert.deepEqual(orderIds(page), ['H-1']);
  const categoryRequest = requests.shift();
  assert.equal(params(categoryRequest).get('service'), 'home');
  page.openFilter();
  page.chooseFilter({ currentTarget: { dataset: { status: 'reserved' } } });
  const filter = page.applyFilter();
  await setImmediate();
  const filteredRequest = requests.shift();
  assert.equal(params(filteredRequest).get('service'), 'home');
  assert.equal(params(filteredRequest).get('status'), 'reserved');
  assert.deepEqual(orderIds(page), ['H-1']);

  search(page, '甲');
  const clear = page.clearFilters();
  t.mock.timers.tick(230);
  await setImmediate();
  assert.equal(requests.length, 1);
  const clearedRequest = requests.shift();
  assert.equal(params(clearedRequest).get('q'), '');
  assert.equal(params(clearedRequest).get('service'), 'all');
  assert.equal(params(clearedRequest).get('status'), 'all');
  reply(clearedRequest, []);
  await clear;
  reply(categoryRequest, ['H-stale-category']);
  reply(filteredRequest, ['H-stale-filter']);
  await Promise.all([category, filter]);
  assert.deepEqual(orderIds(page), []);
  assert.equal(page.data.loading, false);
});

test('触底增量追加订单，打开详情再显示列表保持原分页', async t => {
  const { page, requests, changes, navigation } = await managePage(t);
  const append = page.onReachBottom();
  await setImmediate();
  const more = requests.shift();
  assert.equal(params(more).get('cursor'), 'older');
  const appendUpdates = changes.length;
  reply(more, ['H-1', 'H-2'], { page: 2, total: 2 });
  await append;
  assert.deepEqual(orderIds(page), ['H-1', 'H-2']);
  assert.equal(changes.slice(appendUpdates).some(update => Object.hasOwn(update, 'orders')), false);
  page.openOrder({ currentTarget: { dataset: { id: 'H-2' } } });
  assert.equal(navigation(), '/pages/detail/index?role=manager&id=H-2');
  await page.onShow();
  assert.equal(requests.length, 0);
  assert.equal(page.data.page, 2);
});

test('查询失败后重试当前条件，触底不使用旧游标', async t => {
  const { page, requests } = await managePage(t);
  const category = page.changeService({ currentTarget: { dataset: { service: 'home' } } });
  await setImmediate();
  requests.shift().fail();
  await category;
  assert.match(page.data.failed, /网络/);
  await page.onReachBottom();
  assert.equal(requests.length, 0);

  const retry = page.retryList();
  await setImmediate();
  const request = requests.shift();
  assert.equal(params(request).get('service'), 'home');
  assert.equal(params(request).get('page'), '1');
  assert.equal(params(request).has('cursor'), false);
  reply(request, ['H-2']);
  await retry;
  assert.deepEqual(orderIds(page), ['H-2']);
  assert.equal(page.data.failed, '');
});

test('管理身份切换时清除上一会话的订单', async t => {
  const { page, requests } = await managePage(t);
  wx.getStorageSync = () => ({ token: 'new-manager-token', role: 'manager' });
  const refresh = page.onShow();
  await setImmediate();
  assert.deepEqual(orderIds(page), []);
  const request = requests.shift();
  request.success({ statusCode: 403, data: { error: { message: '无查看权限' } } });
  await refresh;
  assert.deepEqual(orderIds(page), []);
  assert.equal(page.data.failed, '无查看权限');
});

test('刷新失败保留旧卡片和筛选，重试重新取回原分页并恢复看到的订单位置', async t => {
  const { page, requests } = await managePage(t);
  const filter = page.changeService(tap({ service: 'hospital' }));
  await setImmediate();
  reply(requests.shift(), ['H-1'], { hasMore: true, nextCursor: 'older' });
  await filter;
  const append = page.onReachBottom();
  await setImmediate();
  reply(requests.shift(), ['H-2'], { page: 2, total: 2 });
  await append;

  const refresh = page.onPullDownRefresh();
  assert.equal(page.data.loading, true);
  assert.equal(page.data.listRefreshing, true);
  assert.deepEqual(orderIds(page), ['H-1', 'H-2']);
  await setImmediate();
  requests.shift().fail();
  await refresh;
  assert.equal(page.data.listRefreshing, false);
  assert.match(page.data.refreshFailed, /网络/);
  assert.equal(page.data.failed, '');
  assert.equal(page.data.page, 2);
  assert.deepEqual(orderIds(page), ['H-1', 'H-2']);

  const scrolls = [];
  const layouts = [
    [[{ dataset: { id: 'H-1' }, bottom: 60 }, { dataset: { id: 'H-2' }, top: 77, bottom: 150 }], { scrollTop: 210 }],
    [[{ dataset: { id: 'H-2' }, top: 169, bottom: 242 }], { scrollTop: 210 }]
  ];
  wx.createSelectorQuery = () => ({
    selectAll: () => ({ boundingClientRect() {} }),
    selectViewport: () => ({ scrollOffset() {} }),
    exec: callback => callback(layouts.shift())
  });
  wx.pageScrollTo = options => scrolls.push(options);
  const retry = page.retryRefresh();
  await setImmediate();
  const first = requests.shift();
  assert.equal(params(first).get('service'), 'hospital');
  reply(first, ['H-new'], { total: 3, hasMore: true, nextCursor: 'next' });
  await setImmediate();
  const second = requests.shift();
  assert.equal(params(second).get('cursor'), 'next');
  reply(second, ['H-1', 'H-2'], { page: 2, total: 3 });
  await retry;
  await setImmediate();
  assert.equal(page.data.refreshFailed, '');
  assert.deepEqual(orderIds(page), ['H-new', 'H-1', 'H-2']);
  assert.deepEqual(scrolls, [{ scrollTop: 302, duration: 0 }]);
});

test('管理端回到前台刷新失败时保留当前列表并给出重试', async t => {
  const { page, requests, foreground } = await managePage(t);
  foreground();
  assert.equal(page.data.loading, true);
  await setImmediate();
  requests.shift().fail();
  await setImmediate();
  assert.deepEqual(orderIds(page), ['H-1']);
  assert.equal(page.data.failed, '');
  assert.match(page.data.refreshFailed, /网络/);
  assert.equal(page.data.loading, false);
});

test('筛选期间旧卡片不可操作，详情打开和拨号防重，失败可再次操作', async t => {
  const { page, requests, calls, toasts, navigations } = await managePage(t);
  const change = page.changeService(tap({ service: 'home' }));
  page.openOrder(tap({ id: 'H-1' }));
  page.callContact(tap({ id: 'H-1' }));
  assert.equal(navigations.length, 0);
  assert.equal(calls.length, 0);
  await setImmediate();
  reply(requests.shift(), ['H-2']);
  await change;
  page.openOrder(tap({ id: 'H-1' }));
  page.callContact(tap({ id: 'H-1' }));
  assert.equal(navigations.length, 0);
  assert.equal(calls.length, 0);
  page.openOrder(tap({ id: 'H-2' }));
  page.openOrder(tap({ id: 'H-2' }));
  assert.equal(navigations.length, 1);
  navigations[0].fail();
  assert.equal(toasts.pop(), '暂时无法打开订单详情，请重试');
  page.openOrder(tap({ id: 'H-2' }));
  assert.equal(navigations.length, 2);
  await page.onShow();
  page.callContact(tap({ id: 'H-2' }));
  page.callContact(tap({ id: 'H-2' }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].phoneNumber, '13700000000');
  calls[0].fail({ errMsg: 'makePhoneCall:fail cancel' });
  calls[0].complete();
  assert.equal(toasts.length, 0);
  page.callContact(tap({ id: 'H-2' }));
  calls[1].fail({ errMsg: 'makePhoneCall:fail service unavailable' });
  calls[1].complete();
  assert.equal(toasts.pop(), '暂时无法拨打，请重试');
});

test('每批六条，触底请求去重，续页失败后显式重试原游标', async t => {
  const { page, requests } = await managePage(t);
  const first = page.changeService(tap({ service: 'hospital' }));
  await setImmediate();
  const ids = Array.from({ length: 12 }, (_, i) => `H-${i + 1}`);
  reply(requests.shift(), ids.slice(0, 6), { total: 12, hasMore: true, nextCursor: 'page-2' });
  await first;
  assert.deepEqual(orderIds(page), ids.slice(0, 6));
  const more = page.onReachBottom();
  assert.equal(page.data.loadingMore, true);
  await page.onReachBottom();
  await setImmediate();
  assert.equal(requests.length, 1);
  requests.shift().fail();
  await more;
  assert.match(page.data.moreFailed, /网络/);
  assert.deepEqual(orderIds(page), ids.slice(0, 6));
  const extraBottom = page.onReachBottom();
  await setImmediate();
  assert.equal(requests.length, 0);
  await extraBottom;
  const retry = page.retryMore();
  await setImmediate();
  const request = requests.shift();
  assert.equal(params(request).get('cursor'), 'page-2');
  assert.equal(params(request).get('service'), 'hospital');
  reply(request, ids.slice(6), { page: 2, total: 12 });
  await retry;
  assert.deepEqual(orderIds(page), ids);
  assert.equal(page.data.moreFailed, '');
});

test('铃铛仅打开才请求，关闭再打开忽略旧结果，失败和无订单可区分', async t => {
  const { page, requests, navigations } = await managePage(t);
  assert.equal(requests.length, 0);
  const first = page.openNotice();
  assert.equal(page.data.noticeBusy, true);
  page.openNotice();
  await setImmediate();
  assert.equal(requests.length, 1);
  const older = requests.shift();
  assert.match(older.url, /\/manage\/recent$/);
  page.closeNotice();
  const latest = page.openNotice();
  await setImmediate();
  const current = requests.shift();
  reply(older, ['H-stale']);
  await first;
  assert.deepEqual(page.data.recent, []);
  assert.equal(page.data.noticeBusy, true);
  current.fail();
  await latest;
  assert.match(page.data.noticeFailed, /网络/);
  assert.equal(page.data.noticeBusy, false);
  const empty = page.retryNotice();
  assert.equal(page.data.noticeBusy, true);
  await setImmediate();
  reply(requests.shift(), []);
  await empty;
  assert.equal(page.data.noticeFailed, '');
  assert.equal(page.data.noticeBusy, false);
  page.closeNotice();
  const recent = page.openNotice();
  await setImmediate();
  reply(requests.shift(), ['H-recent']);
  await recent;
  page.openRecent(tap({ id: 'H-recent' }));
  page.openRecent(tap({ id: 'H-recent' }));
  assert.equal(navigations.length, 1);
  assert.equal(navigations[0].url, '/pages/detail/index?role=manager&id=H-recent');
});

test('管理铃铛登录过期时引导重新登录并清空提醒', async t => {
  const { page, requests, navigations } = await managePage(t);
  const opening = page.openNotice();
  await setImmediate();
  requests.shift().success({ statusCode: 401, data: { error: { message: '登录已过期' } } });
  await opening;
  assert.deepEqual(page.data.recent, []);
  assert.equal(page.data.noticeNeedsIdentity, true);
  assert.equal(page.data.noticeFailed, '登录后查看新单。');
  page.tryIdentity();
  assert.equal(page.data.noticeOpen, false);
  assert.equal(navigations[0].url, '/pages/identity/index?role=manager');
});
