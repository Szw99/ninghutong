const { getConfig } = require('../../common/api');
const { environment, hospitalName, defaultCompanyPhone } = require('../../common/config');
const session = require('../../common/session');
const { consultation, openPatientPage } = require('../../common/patient-chrome');

Page({
  ...consultation,
  data: { hospitalName, companyPhone: defaultCompanyPhone, development: false, developmentMenuOpen: false, local: false, homeBooking: false, statusInset: 0, viewportHeight: '100vh', consultationOpen: false, checkingBooking: false, openingPage: false },

  onLoad() {
    const { development, local } = environment();
    this.setData({ development, local, homeBooking: local });
    this.onResize();
  },

  onResize() {
    const { statusBarHeight, windowHeight } = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({
      statusInset: statusBarHeight || 0,
      viewportHeight: windowHeight > 0 ? windowHeight + 'px' : '100vh'
    });
  },

  onShow() {
    this.homeHidden = false;
    return this.refreshConfig();
  },

  onHide() {
    this.homeHidden = true;
    if (this.data.developmentMenuOpen) this.setData({ developmentMenuOpen: false });
  },

  refreshConfig() {
    if (this.configRequest) return this.configRequest;
    this.configRequest = getConfig().then(result => {
      this.setData({
        hospitalName: result.hospitalName || hospitalName,
        companyPhone: result.companyPhone || defaultCompanyPhone,
        homeBooking: !!(result.features && result.features.homeBooking)
      });
      return true;
    }).catch(() => false).finally(() => { this.configRequest = null; });
    return this.configRequest;
  },

  openHospital() {
    if (!this.openingBooking) openPatientPage(this, { url: '/pages/hospital/index' });
  },

  async openBooking() {
    if (this.openingBooking || this.patientNavigating) return;
    this.openingBooking = true;
    try {
      const refresh = !this.data.local && !this.data.homeBooking;
      if (refresh) this.setData({ checkingBooking: true });
      const known = refresh ? await this.refreshConfig() : true;
      if (this.homeHidden) return;
      if (!known || !this.data.homeBooking) {
        const content = known ? '居家陪护暂未开放在线预约。' : '暂时无法获取预约状态，请稍后重试。';
        wx.showModal({ title: '居家陪护', content, showCancel: false });
        return;
      }
      openPatientPage(this, { url: '/pages/booking/index' });
    } finally {
      this.openingBooking = false;
      if (this.data.checkingBooking) this.setData({ checkingBooking: false });
    }
  },

  openOrders() {
    if (!this.openingBooking) openPatientPage(this, { url: '/pages/orders/index' });
  },

  openManagement() {
    if (!this.data.development) return;
    wx.navigateTo({ url: '/pages/manage/index' });
  },

  openIdentity() {
    if (!this.data.development) return;
    if (this.data.local) session.openIdentity('patient');
    else this.openOrders();
  },

  openDevelopmentMenu() {
    if (!this.data.development) return;
    this.setData({ developmentMenuOpen: true });
  },

  closeDevelopmentMenu() { this.setData({ developmentMenuOpen: false }); },
  keepDevelopmentMenu() {},

  chooseDevelopmentPatient() {
    if (!this.data.development || !this.data.developmentMenuOpen) return;
    this.setData({ developmentMenuOpen: false }, () => this.openIdentity());
  },

  chooseDevelopmentManagement() {
    if (!this.data.development || !this.data.developmentMenuOpen) return;
    this.setData({ developmentMenuOpen: false }, () => this.openManagement());
  }
});
