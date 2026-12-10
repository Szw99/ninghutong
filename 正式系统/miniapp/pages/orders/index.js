const { orderList } = require('../../common/order-list');
const { getConfig } = require('../../common/api');
const { get } = require('../../common/session');
const { patientLayout, backToHome, openPatientPage } = require('../../common/patient-chrome');
const { enabled, displayPatientOrder, canRequestRefund } = require('../../common/patient-demo-orders');
const { selectedOrderService, selectOrderService, saveOrderResult } = require('../../common/patient-state');
const { scrollPage, selectPageViewport } = require('../../common/page-scroll');
const { listPendingHospitalPayments, closeHospitalPayment, payHospital } = require('../../common/hospital-payment');
const list = orderList('patient');

function orderLayout(page) {
  if (page.ordersHidden || !wx.createSelectorQuery) return Promise.resolve(null);
  return new Promise(resolve => {
    const query = wx.createSelectorQuery();
    query.selectAll('.patient-order-tile').boundingClientRect();
    selectPageViewport(query).scrollOffset();
    query.exec(([tiles, viewport] = []) => resolve(tiles && viewport ? { tiles, scrollTop: viewport.scrollTop } : null));
  });
}

Page({
  ...list,
  data: {
    ...list.data, statusInset: 0, demoTransactions: false, hospitalBooking: false,
    pendingPayments: [], pendingBusyId: '', pendingMessage: ''
  },
  async onLoad() {
    list.onLoad.call(this);
    this.setData({ ...patientLayout(), service: selectedOrderService() });
    const [demoTransactions, config] = await Promise.all([
      enabled(),
      getConfig().catch(() => null)
    ]);
    const hospitalBooking = Boolean(config?.features?.hospitalBooking);
    this.setData({ demoTransactions, hospitalBooking });
    if (hospitalBooking && get('patient')) void this.loadPendingPayments();
  },

  onShow() {
    this.ordersHidden = false;
    const token = get('patient')?.token || null;
    const loadingCurrent = this._activeRequestToken === token || (this._notLoaded && !this._activeRequestToken);
    if ((this.data.loading || this.data.loadingMore) && loadingCurrent) return;
    const result = (this._notLoaded || this._loadedIdentity !== token)
      ? list.onShow.call(this)
      : this.load(true, { preserve: true });
    if (this.data.hospitalBooking) void this.loadPendingPayments();
    return result;
  },

  async loadPendingPayments() {
    if (!this.data.hospitalBooking || this.ordersHidden) return;
    const session = get('patient');
    if (!session) {
      if (this.data.pendingPayments.length) this.setData({ pendingPayments: [] });
      return;
    }
    const sequence = (this._pendingRequest || 0) + 1;
    this._pendingRequest = sequence;
    try {
      const payments = await listPendingHospitalPayments(session.identity);
      if (sequence !== this._pendingRequest || this.ordersHidden) return;
      this.setData({ pendingPayments: payments });
    } catch {
      if (sequence === this._pendingRequest && !this.ordersHidden && !get('patient')) {
        this.setData({ pendingPayments: [] });
      }
    }
  },

  async resumePendingPayment(event) {
    const id = event.currentTarget.dataset.id;
    const item = this.data.pendingPayments.find(entry => entry.id === id);
    const session = get('patient');
    if (!item || !session || this.data.pendingBusyId) return;
    this.setData({ pendingBusyId: id, pendingMessage: '' });
    try {
      const order = await payHospital({
        identity: session.identity,
        orderId: item.id,
        requestKey: item.requestKey
      });
      saveOrderResult({ order, receivedAt: Date.now() }, session);
      this.setData({
        pendingPayments: this.data.pendingPayments.filter(entry => entry.id !== id),
        pendingBusyId: '',
        pendingMessage: ''
      });
      openPatientPage(this, { url: '/pages/result/index?id=' + encodeURIComponent(order.id) });
    } catch (error) {
      const closed = error.code === 'HOSPITAL_PAYMENT_CLOSED' || error.status === 404;
      this.setData({
        pendingBusyId: '',
        pendingMessage: error.message || '付款未完成，请稍后重试。',
        ...(closed ? { pendingPayments: this.data.pendingPayments.filter(entry => entry.id !== id) } : {})
      });
      if (!closed) void this.loadPendingPayments();
    }
  },

  async cancelPendingPayment(event) {
    const id = event.currentTarget.dataset.id;
    const item = this.data.pendingPayments.find(entry => entry.id === id);
    const session = get('patient');
    if (!item || !session || this.data.pendingBusyId) return;
    this.setData({ pendingBusyId: id, pendingMessage: '' });
    try {
      const result = await closeHospitalPayment(item.id, session.identity, item.requestKey);
      this.setData({
        pendingPayments: this.data.pendingPayments.filter(entry => entry.id !== id),
        pendingBusyId: '',
        pendingMessage: result.order ? '该笔订单已完成付款。' : ''
      });
      if (result.order) void this.load(true, { preserve: true });
    } catch (error) {
      this.setData({ pendingBusyId: '', pendingMessage: error.message || '取消失败，请重试。' });
      void this.loadPendingPayments();
    }
  },

  onHide() { this.ordersHidden = true; },

  onResize() { this.setData(patientLayout()); },

  async captureOrderPosition() {
    const layout = await orderLayout(this);
    if (!layout?.scrollTop) return null;
    const tile = layout.tiles.find(item => item?.dataset?.id && item.bottom > this.data.statusInset + 44);
    return tile ? { id: tile.dataset.id, top: tile.top } : null;
  },

  async restoreOrderPosition(position, sequence) {
    if (sequence !== this._listRequest) return;
    const layout = await orderLayout(this);
    if (sequence !== this._listRequest || !layout || this.ordersHidden) return;
    const tile = layout.tiles.find(item => item?.dataset?.id === position.id);
    if (!tile || Math.abs(tile.top - position.top) < 1) return;
    scrollPage(this, { scrollTop: Math.max(0, layout.scrollTop + tile.top - position.top), duration: 0 });
  },

  backToHome,

  changeService(event) {
    const request = list.changeService.call(this, event);
    selectOrderService(this.data.service);
    return request;
  },

  openOrder(event) {
    this.openDetail(event.currentTarget.dataset.id);
  },

  openRefund(event) {
    const id = event.currentTarget.dataset.id;
    const order = this.data.orders.find(item => item.id === id);
    if ((this.data.demoTransactions || this.data.hospitalBooking) && order && canRequestRefund(order)) {
      this.openDetail(id, true);
    }
  },

  openDetail(id, refund = false) {
    if (!id || this.data.filterPending) return;
    openPatientPage(this, {
      url: '/pages/detail/index?role=patient&id=' + encodeURIComponent(id) + (refund ? '&refund=1' : ''),
      events: {
        patientOrderChanged: order => {
          const orders = this.data.orders.map(item => item.id === order.id
            ? displayPatientOrder({ ...item, ...order }) : item);
          this.setData({ orders });
        }
      }
    });
  }
});
