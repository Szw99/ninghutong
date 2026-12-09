const { orderList } = require('../../common/order-list');
const { authenticated, authorize, get, localLogin, openIdentity } = require('../../common/session');
const { orderStatusLabel, withDisplay } = require('../../common/order');
const { callManagerContact } = require('../../common/manage-contact');
const { managerNavigationLayout, goBack } = require('../../common/demo-navigation');
const { scrollPage, selectPageViewport } = require('../../common/page-scroll');

const statuses = [
  { value: 'all', label: '全部状态' },
  ...['paid', 'reserved', 'refundRequested', 'refunded', 'submitted'].map(value => ({ value, label: orderStatusLabel(value) }))
];
const list = orderList('manager');

function visibleOrderLayout(page) {
  if (page._manageHidden || !wx.createSelectorQuery) return Promise.resolve(null);
  return new Promise(resolve => {
    const query = wx.createSelectorQuery();
    query.selectAll('.admin-order-card').boundingClientRect();
    selectPageViewport(query).scrollOffset();
    query.exec(([cards, viewport] = []) => resolve(cards && viewport ? { cards, scrollTop: viewport.scrollTop } : null));
  });
}

Page({
  ...list,

  data: {
    ...list.data,
    statuses,
    filterServices: list.data.serviceTabs.map(item => item.value === 'all' ? { ...item, label: '全部服务' } : item),
    filterOpen: false,
    draftStatus: 'all',
    draftService: 'all',
    searchFocused: false,
    searchActive: false,
    navigationTop: 20,
    systemHeight: 64,
    titleCenter: 0,
    noticeRight: 98,
    canGoBack: false,
    accessBlocked: true,
    accessMessage: '',
    accessAction: '',
    loginBusy: false,
    refreshFailed: '',
    openingOrder: false,
    noticeOpen: false,
    noticeBusy: false,
    noticeFailed: '',
    noticeNeedsIdentity: false,
    noticeTemplateIds: [],
    noticeSubscribeBusy: false,
    noticeSubscribeMessage: '',
    recent: []
  },

  onLoad() {
    list.onLoad.call(this);
    this._noticeRequest = 0;
    this._noticeSubscriptionRequest = 0;
    this.setData({ ...managerNavigationLayout(), canGoBack: getCurrentPages().length > 1 });
    this._foreground = () => {
      const pages = getCurrentPages();
      if (pages[pages.length - 1] !== this) return;
      if (!this.data.accessBlocked && !this.data.loading && !this.data.loadingMore) void this.load(true, { preserve: true });
      if (this.data.noticeOpen) void this.loadNotice();
    };
    if (wx.onAppShow) wx.onAppShow(this._foreground);
  },

  onShow() {
    this._manageHidden = false;
    if (this.data.openingOrder) this.setData({ openingOrder: false });
    if (this.data.loginBusy) return;
    if (this.data.local && !this._localLoginAttempted && !get('manager')) {
      this._localLoginAttempted = true;
      return this.loginManager();
    }
    return list.onShow.call(this);
  },

  onHide() { this._manageHidden = true; },

  onResize() { this.setData(managerNavigationLayout()); },

  onReachBottom() {
    if (!this.data.moreFailed) return list.onReachBottom.call(this);
  },

  onUnload() {
    this._manageHidden = true;
    this._manageDestroyed = true;
    this._noticeRequest++;
    this._noticeSubscriptionRequest++;
    if (wx.offAppShow) wx.offAppShow(this._foreground);
    list.onUnload.call(this);
  },

  back() { goBack(); },
  focusSearch() { this.setData({ searchFocused: true }); },
  blurSearch() { this.setData({ searchFocused: false }); },

  async captureOrderPosition() {
    const layout = await visibleOrderLayout(this);
    if (!layout?.scrollTop) return null;
    const card = layout.cards.find(item => item?.dataset?.id && item.bottom > this.data.systemHeight);
    return card ? { id: card.dataset.id, top: card.top } : null;
  },

  async restoreOrderPosition(position, sequence) {
    if (sequence !== this._listRequest) return;
    const layout = await visibleOrderLayout(this);
    if (sequence !== this._listRequest || !layout || this._manageHidden) return;
    const card = layout.cards.find(item => item?.dataset?.id === position.id);
    if (!card || Math.abs(card.top - position.top) < 1) return;
    scrollPage(this, { scrollTop: Math.max(0, layout.scrollTop + card.top - position.top), duration: 0 });
  },

  reloadFromTop(blocking = true) {
    clearTimeout(this._searchTimer);
    this._searchTimer = null;
    this.setData({ filterPending: true });
    scrollPage(this, { scrollTop: 0, duration: 0 });
    return this.load(true, { blocking });
  },

  retryRefresh() { return this.load(true, { preserve: true, blocking: true }); },

  managerAccessFailure(error) {
    const unavailable = error.code === 'NO_API' || error.code === 'WECHAT_NOT_CONFIGURED';
    const denied = error.status === 403;
    const signInRequired = error.status === 401 || error.code === 'LOCAL_LOGIN_REQUIRED' || !get('manager');
    if (!unavailable && !denied && !signInRequired) return null;
    const loginHint = this.data.local ? '' : '请使用已获授权的微信账号登录。';
    return {
      accessBlocked: true, filterOpen: false, noticeOpen: false,
      accessMessage: unavailable
        ? (error.code === 'NO_API' ? '当前调试包没有配置服务地址，请使用管理端联调包。' : error.message)
        : error.code === 'LOCAL_LOGIN_REQUIRED' ? loginHint : error.message || loginHint,
      accessAction: unavailable ? '' : this.data.local ? '登录管理端' : (denied ? '重新验证授权' : '微信登录')
    };
  },

  async loginManager() {
    if (this.data.loginBusy || !this.data.accessBlocked || (!this.data.local && !this.data.accessAction)) return;
    this.setData({ loginBusy: true });
    try {
      if (this.data.local) await localLogin('manager');
      else await authorize('manager');
      if (!this._manageDestroyed) await this.load(true);
    } catch (error) {
      if (!this._manageDestroyed) this.setData(this.managerAccessFailure(error) || { accessMessage: error.message });
    } finally {
      if (!this._manageDestroyed) this.setData({ loginBusy: false });
    }
  },

  changeService(event) {
    if (this.data.accessBlocked) return;
    const service = event.currentTarget.dataset.service;
    if (service === this.data.service || !this.data.serviceTabs.some(item => item.value === service)) return;
    this.setData({ service });
    return this.reloadFromTop();
  },

  onSearch(event) {
    if (this.data.accessBlocked) return;
    const q = event.detail.value;
    if (q === this.data.q) return;
    clearTimeout(this._searchTimer);
    this._listRequest++;
    this.setData({
      q, searchActive: Boolean(q.trim()), filterPending: true, loading: true, blockingLoad: false, loadingMore: false, failed: '', moreFailed: '', refreshFailed: ''
    });
    this._searchTimer = setTimeout(() => this.reloadFromTop(false), 230);
  },

  submitSearch() {
    if (this._searchTimer || this.data.failed) return this.reloadFromTop();
  },

  clearFilters() {
    this.setData({ q: '', searchActive: false, status: 'all', service: 'all' });
    return this.reloadFromTop();
  },

  openFilter() {
    if (this.data.accessBlocked || this.data.filterOpen || this.data.noticeOpen) return;
    this.setData({ filterOpen: true, draftStatus: this.data.status, draftService: this.data.service });
  },
  cancelFilter() { this.setData({ filterOpen: false }); },

  chooseFilter(event) {
    const value = event.currentTarget.dataset.status;
    if (statuses.some(item => item.value === value)) this.setData({ draftStatus: value });
  },

  chooseFilterService(event) {
    const value = event.currentTarget.dataset.service;
    if (this.data.filterServices.some(item => item.value === value)) this.setData({ draftService: value });
  },

  applyFilter() {
    if (!this.data.filterOpen) return;
    const { draftService: service, draftStatus: status } = this.data;
    const changed = service !== this.data.service || status !== this.data.status;
    this.setData({ filterOpen: false, service, status });
    if (changed) return this.reloadFromTop();
  },

  openNotice() {
    if (this.data.accessBlocked || this.data.noticeOpen || this.data.filterOpen || this.data.needsIdentity) return;
    this.setData({ noticeOpen: true, recent: [], noticeTemplateIds: [], noticeSubscribeMessage: '', noticeSubscribeBusy: false });
    void this.loadNoticeSubscriptions();
    return this.loadNotice();
  },

  async loadNoticeSubscriptions() {
    const token = get('manager')?.token;
    if (!token || typeof wx.requestSubscribeMessage !== 'function') return;
    const sequence = ++this._noticeSubscriptionRequest;
    try {
      const result = await authenticated('manager', '/manage/notice-subscriptions');
      if (!this.data.noticeOpen || sequence !== this._noticeSubscriptionRequest || get('manager')?.token !== token) return;
      if (!Array.isArray(result.templateIds)) return;
      const noticeTemplateIds = [...new Set(result.templateIds.filter(id => typeof id === 'string'
        && /^[A-Za-z0-9_-]{1,128}$/.test(id)))].slice(0, 2);
      this._noticeSubscriptionToken = token;
      this.setData({ noticeTemplateIds });
    } catch {
      // The list of recent orders remains available even if subscription settings cannot be read.
    }
  },

  subscribeToNotice() {
    const { noticeOpen, noticeTemplateIds, noticeSubscribeBusy } = this.data;
    const token = get('manager')?.token;
    if (!noticeOpen || noticeSubscribeBusy || !noticeTemplateIds.length
        || !token || token !== this._noticeSubscriptionToken) return;
    const sequence = this._noticeSubscriptionRequest;
    const update = patch => {
      if (this.data.noticeOpen && sequence === this._noticeSubscriptionRequest && get('manager')?.token === token) {
        this.setData(patch);
      }
    };
    this.setData({ noticeSubscribeBusy: true, noticeSubscribeMessage: '' });
    const failed = () => update({ noticeSubscribeMessage: '未能打开微信订阅，请稍后重试。' });
    try {
      wx.requestSubscribeMessage({
        tmplIds: noticeTemplateIds,
        success: result => {
          const accepted = noticeTemplateIds.filter(id => result[id] === 'accept').length;
          const noticeSubscribeMessage = accepted === noticeTemplateIds.length
            ? '已同意本次订阅。' : accepted ? '已同意部分提醒的本次订阅。' : '本次未同意订阅。';
          update({ noticeSubscribeMessage });
        },
        fail: failed,
        complete: () => update({ noticeSubscribeBusy: false })
      });
    } catch {
      failed();
      update({ noticeSubscribeBusy: false });
    }
  },

  retryNotice() { return this.loadNotice(); },

  async loadNotice() {
    if (!this.data.noticeOpen || this.data.noticeBusy) return;
    const sequence = ++this._noticeRequest;
    const token = get('manager')?.token;
    this.setData({ noticeBusy: true, noticeFailed: '', noticeNeedsIdentity: false });
    try {
      const result = await authenticated('manager', '/manage/recent');
      if (sequence !== this._noticeRequest) return;
      if (token && get('manager')?.token !== token) throw { status: 401, message: '登录已变化，请重试。' };
      this.setData({ recent: result.orders.map(withDisplay) });
    } catch (error) {
      if (sequence !== this._noticeRequest) return;
      const noticeNeedsIdentity = error.code === 'LOCAL_LOGIN_REQUIRED';
      const patch = { noticeNeedsIdentity, noticeFailed: noticeNeedsIdentity ? '登录后查看新单。' : error.message || '提醒暂时无法加载。' };
      if ([401, 403].includes(error.status) || noticeNeedsIdentity) patch.recent = [];
      this.setData(patch);
    } finally {
      if (sequence === this._noticeRequest) this.setData({ noticeBusy: false });
    }
  },

  closeNotice() {
    this._noticeRequest++;
    this._noticeSubscriptionRequest++;
    this.setData({ noticeOpen: false, noticeBusy: false, noticeFailed: '', noticeNeedsIdentity: false, recent: [] });
  },

  showAll() {
    if (!this.data.noticeOpen) return;
    this.closeNotice();
    return this.clearFilters();
  },

  openRecent(event) {
    const { id } = event.currentTarget.dataset;
    if (!this.data.noticeOpen || this.data.noticeBusy || !this.data.recent.some(item => item.id === id)) return;
    this.closeNotice();
    this.openManagerDetail(id);
  },

  tryIdentity() {
    if (!this.data.local) return;
    this.closeNotice();
    openIdentity('manager');
  },

  currentOrder(id) {
    if (this.data.accessBlocked || this.data.filterPending || this.data.failed || this.data.needsIdentity || this.data.openingOrder) return;
    if (id) return this.data.orders.find(order => order.id === id);
  },

  openOrder(event) {
    const order = this.currentOrder(event.currentTarget.dataset.id);
    if (order) this.openManagerDetail(order.id);
  },

  openManagerDetail(id) {
    if (!id || this.data.openingOrder) return;
    this.setData({ openingOrder: true });
    wx.navigateTo({
      url: '/pages/detail/index?role=manager&id=' + encodeURIComponent(id),
      fail: () => {
        this.setData({ openingOrder: false });
        wx.showToast({ title: '暂时无法打开订单详情，请重试', icon: 'none' });
      }
    });
  },

  callContact(event) {
    const order = this.currentOrder(event.currentTarget.dataset.id);
    if (order?.dialPhone) callManagerContact(this, order.dialPhone);
  },
  keepSheet() {}
});
