const { queryString } = require('./api');
const { authenticated, get, openIdentity } = require('./session');
const { environment } = require('./config');
const { mergeOrders, openDetail } = require('./order');

const serviceTabs = [
  { value: 'all', label: '全部' },
  { value: 'hospital', label: '医院陪护' },
  { value: 'home', label: '居家陪护' }
];

async function appendWindowPage(fetchPage, result, orders, managed) {
  const next = await fetchPage(result.page + 1, managed ? result.nextCursor : '');
  const merged = mergeOrders(orders, next.orders);
  if (!managed && (next.total !== result.total || merged.length !== orders.length + next.orders.length)) {
    return null;
  }
  return { result: next, orders: merged };
}

function orderList(role) {
  const managed = role === 'manager';
  const orderPath = managed ? '/manage/orders' : '/patient/orders';
  return {
    data: {
      serviceTabs, service: 'all', status: 'all', q: '',
      orders: [], page: 0, total: 0, hasMore: false, nextCursor: '',
      loading: false, blockingLoad: false, loadingMore: false, listRefreshing: false, failed: '', moreFailed: '',
      local: false, needsIdentity: false, filterPending: false
    },

    onLoad() {
      this._listRequest = 0;
      this._notLoaded = true;
      this._loadedIdentity = null;
      this.setData({ local: environment().local });
    },

    onShow() {
      const session = get(role);
      const token = session ? session.token : null;
      if (this._notLoaded || this._loadedIdentity !== token) return this.load(true);
    },

    onUnload() {
      this._listRequest++;
      clearTimeout(this._searchTimer);
    },

    onReachBottom() { return this.load(false); },
    async onPullDownRefresh() {
      if (this.data.listRefreshing) return;
      this.setData({ listRefreshing: true });
      try {
        await this.load(true, { preserve: true });
      } finally {
        this.setData({ listRefreshing: false });
      }
    },

    changeService(event) {
      const service = event.currentTarget.dataset.service;
      if (service === this.data.service || !serviceTabs.some(tab => tab.value === service)) return;
      this.setData({ service });
      return this.load(true);
    },

    async load(reset = true, { preserve = false, blocking = reset && !preserve } = {}) {
      if (managed && preserve && this.data.loading) return;
      if (reset) clearTimeout(this._searchTimer);
      const current = get(role);
      const currentToken = current?.token || null;
      if (!managed && preserve && this.data.loading && this._activeRequestToken === currentToken) return;
      if (this.data.local && !current) {
        this._listRequest++;
        this._loadedIdentity = null;
        this._notLoaded = false;
        this.setData({ loading: false, blockingLoad: false, loadingMore: false, orders: [], page: 0, total: 0, hasMore: false, nextCursor: '', needsIdentity: true, failed: '', moreFailed: '', filterPending: false });
        if (managed) this.setData({ refreshFailed: '', ...this.managerAccessFailure?.({ code: 'LOCAL_LOGIN_REQUIRED' }) });
        return;
      }
      if (!reset && (this.data.loading || this.data.loadingMore || !this.data.hasMore || (managed && this.data.failed))) return;
      if (!managed && !reset && this.data.filterPending) return;
      if (!managed && !reset && this._loadedIdentity && this._loadedIdentity !== current?.token) return this.load(true);
      const sequence = ++this._listRequest;
      if (!managed) this._activeRequestToken = currentToken;
      const oldPage = this.data.page;
      const page = reset ? 1 : oldPage + 1;
      const sameIdentity = current && this._loadedIdentity === current.token;
      const keepOrders = managed ? sameIdentity && !this.data.failed : sameIdentity && this.data.orders.length > 0;
      const sameService = this._loadedService === this.data.service;
      const keepPatientWindow = !managed && preserve && keepOrders && sameService;
      const windowSize = reset && preserve && (managed ? keepOrders : keepPatientWindow) ? Math.max(oldPage, 1) : 1;
      const filters = managed ? { service: this.data.service, status: this.data.status, q: this.data.q } : { service: this.data.service };
      if (!reset && this.data.nextCursor) filters.cursor = this.data.nextCursor;
      if (reset) {
        const patch = { loading: true, blockingLoad: blocking, loadingMore: false, failed: '', moreFailed: '', needsIdentity: false };
        if (managed) patch.refreshFailed = '';
        else patch.filterPending = !!keepOrders && !sameService;
        if (!keepOrders) Object.assign(patch, { orders: [], total: 0, page: 0, hasMore: false, nextCursor: '' });
        this.setData(patch);
      } else this.setData({ loadingMore: true, blockingLoad: blocking, moreFailed: '' });
      try {
        let expectedIdentity = managed ? undefined : current?.identity;
        const fetchPage = (number, cursor) => authenticated(role, orderPath + '?' + queryString({
          ...filters, page: number, ...(cursor ? { cursor } : {})
        }), { expectedIdentity });
        const readWindow = async () => {
          let result = await fetchPage(page);
          if (sequence !== this._listRequest) return;
          if (!managed && !expectedIdentity) expectedIdentity = get(role)?.identity;
          let orders = mergeOrders(reset ? [] : this.data.orders, result.orders);
          while (result.page < windowSize && result.hasMore && (!managed || result.nextCursor)) {
            const next = await appendWindowPage(fetchPage, result, orders, managed);
            if (sequence !== this._listRequest) return;
            if (!next) return { changed: true };
            ({ result, orders } = next);
          }
          const keepPosition = managed ? preserve && keepOrders : keepPatientWindow;
          const position = reset && keepPosition ? await this.captureOrderPosition?.() : null;
          if (sequence !== this._listRequest) return;
          if (position && result.hasMore && (!managed || result.nextCursor) && !orders.some(order => order.id === position.id)) {
            const next = await appendWindowPage(fetchPage, result, orders, managed);
            if (sequence !== this._listRequest) return;
            if (!next) return { changed: true };
            ({ result, orders } = next);
          }
          return { result, orders, position };
        };
        let window = await readWindow();
        // 患者端页码会随新单移动，先丢弃这轮数据，再从第一页取一次。
        if (window?.changed && sequence === this._listRequest) window = await readWindow();
        if (!window || sequence !== this._listRequest) return;
        if (window.changed) throw { message: '订单列表有更新，请重新加载。' };
        const { result, orders, position } = window;
        const saved = get(role);
        if (managed && current && saved?.token !== current.token) {
          throw { status: 401, message: '登录已变化，请重试。' };
        }
        if (!managed && expectedIdentity && saved?.identity !== expectedIdentity) {
          throw { status: 401, message: '登录已变化，请重试。' };
        }
        this._loadedIdentity = saved ? saved.token : null;
        if (!managed) this._loadedService = this.data.service;
        this._notLoaded = false;
        const patch = {
          total: result.total,
          page: result.page,
          hasMore: result.hasMore,
          nextCursor: result.nextCursor || ''
        };
        if (!managed) patch.filterPending = false;
        else Object.assign(patch, { accessBlocked: false, accessMessage: '', accessAction: '' });
        if (managed && !reset) {
          // Only new rows need to travel from the logic layer to the view.
          for (let index = this.data.orders.length; index < orders.length; index++) {
            patch[`orders[${index}]`] = orders[index];
          }
        } else patch.orders = orders;
        if (position) {
          this.setData(patch, () => { void this.restoreOrderPosition(position, sequence); });
        } else this.setData(patch);
      } catch (error) {
        if (sequence !== this._listRequest) return;
        this._notLoaded = false;
        const identityFailure = error.status === 401 || error.status === 403 || error.code === 'LOCAL_LOGIN_REQUIRED';
        if (identityFailure) {
          this.setData({ orders: [], page: 0, total: 0, hasMore: false, nextCursor: '', filterPending: false });
        }
        if (managed && preserve && keepOrders && this.data.orders.length && !identityFailure) {
          this.setData({ refreshFailed: error.message || '刷新失败，请重试。' });
          return;
        }
        this.setData({
          [reset ? 'failed' : 'moreFailed']: error.message || '读取订单失败，请重试。',
          needsIdentity: error.code === 'LOCAL_LOGIN_REQUIRED',
          ...(managed ? this.managerAccessFailure?.(error) || { accessBlocked: false } : {})
        });
      } finally {
        if (sequence === this._listRequest) {
          const patch = { loading: false, blockingLoad: false, loadingMore: false };
          if (managed) patch.filterPending = false;
          this.setData(patch);
        }
      }
    },

    retryList() { return this.load(true, { preserve: !managed, blocking: true }); },
    retryMore() { return this.load(false, { blocking: true }); },
    selectIdentity() { if (this.data.local) openIdentity(role); },

    openOrder(event) {
      const id = event.currentTarget.dataset.id;
      if (id) openDetail(role, id);
    }
  };
}

module.exports = { orderList };
