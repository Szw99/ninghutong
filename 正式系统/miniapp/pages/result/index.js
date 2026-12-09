const { authenticated, get, openIdentity } = require('../../common/session');
const { getConfig } = require('../../common/api');
const { defaultCompanyPhone } = require('../../common/config');
const { consultation, openPatientPage } = require('../../common/patient-chrome');
const { orderStatusLabel, orderFollowUp } = require('../../common/order');
const { takeOrderResult } = require('../../common/patient-state');

Page({
  ...consultation,
  data: { busy: true, error: '', localIdentity: false, order: null, hospital: false, companyPhone: defaultCompanyPhone, consultationOpen: false },

  onLoad(options) {
    this.id = options.id || '';
    const order = takeOrderResult(this.id, get('patient'));
    if (order) this.showResult(order);
  },

  onShow() {
    if (!this.data.order) return this.load();
  },

  async load() {
    if (this.loading) return;
    if (!this.id) {
      this.setData({ busy: false, error: '未找到预约编号。' });
      return;
    }
    this.loading = true;
    this.setData({ busy: true, error: '', localIdentity: false });
    try {
      const { order } = await authenticated('patient', '/patient/orders/' + encodeURIComponent(this.id));
      if (order.type === 'hospital' && (order.status !== 'paid' || order.payment !== 'paid')) {
        this.setData({ error: '请前往我的订单查看医院陪护订单。' });
        return;
      }
      this.showResult(order);
    } catch (error) {
      this.setData({ error: error.message || '查询订单失败，请重试。', localIdentity: error.code === 'LOCAL_LOGIN_REQUIRED' });
    } finally {
      this.loading = false;
      this.setData({ busy: false });
    }
  },

  showResult(order) {
    const hospital = order.type === 'hospital';
    const status = hospital ? 'paid' : 'reserved';
    this.setData({
      busy: false, order, hospital,
      successTitle: orderStatusLabel(status, order.demo),
      successDescription: hospital && order.demo ? orderFollowUp.testPaid : orderFollowUp[status]
    });
    if (!hospital) {
      getConfig().then(({ companyPhone }) => {
        this.setData({ companyPhone: companyPhone || defaultCompanyPhone });
      }).catch(() => {});
    }
  },

  selectIdentity() { openIdentity('patient'); },
  viewOrder() {
    if (this.data.order) {
      openPatientPage(this, { url: '/pages/detail/index?role=patient&from=result&id=' + encodeURIComponent(this.data.order.id) });
    }
  },
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); }
});
