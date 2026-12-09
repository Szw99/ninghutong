const { orderList } = require('../../common/order-list');
const { get } = require('../../common/session');
const { patientLayout, backToHome, openPatientPage } = require('../../common/patient-chrome');
const { enabled, displayPatientOrder, canRequestRefund } = require('../../common/patient-demo-orders');
const { selectedOrderService, selectOrderService } = require('../../common/patient-state');
const { scrollPage, selectPageViewport } = require('../../common/page-scroll');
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
  data: { ...list.data, statusInset: 0, demoTransactions: false },
  async onLoad() {
    list.onLoad.call(this);
    this.setData({ ...patientLayout(), service: selectedOrderService() });
    this.setData({ demoTransactions: await enabled() });
  },

  onShow() {
    this.ordersHidden = false;
    const token = get('patient')?.token || null;
    const loadingCurrent = this._activeRequestToken === token || (this._notLoaded && !this._activeRequestToken);
    if ((this.data.loading || this.data.loadingMore) && loadingCurrent) return;
    if (this._notLoaded || this._loadedIdentity !== token) return list.onShow.call(this);
    return this.load(true, { preserve: true });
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
    if (this.data.demoTransactions && order && canRequestRefund(order)) this.openDetail(id, true);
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
