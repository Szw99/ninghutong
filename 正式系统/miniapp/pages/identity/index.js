const { environment } = require('../../common/config');
const session = require('../../common/session');

Page({
  data: { choices: [], local: false, busy: false, failed: '', active: '' },

  onLoad(options) {
    const role = options.role === 'manager' ? 'manager' : 'patient';
    const local = environment().local;
    const saved = local && session.get(role);
    const choices = role === 'manager'
      ? [{ id: 'manager', title: '管理端账号' }]
      : [{ id: 'patient', title: '患者端账号 A' }, { id: 'patient-other', title: '患者端账号 B' }];
    this.role = role;
    this.setData({ local, choices, active: saved ? saved.identity : '' });
  },

  async selectIdentity(event) {
    if (this.data.busy || !this.data.local) return;
    const identity = event.currentTarget.dataset.identity;
    if (!this.data.choices.some(choice => choice.id === identity)) return;
    this.setData({ busy: true, failed: '' });
    try {
      await session.localLogin(identity);
      wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) });
    } catch (error) {
      this.setData({ failed: error.message || '登录失败，请重试。' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async signOut() {
    if (this.data.busy || !this.data.local) return;
    this.setData({ busy: true, failed: '' });
    try {
      await session.logout(this.role);
      this.setData({ active: '' });
    } catch (error) {
      this.setData({ failed: error.message });
    } finally {
      this.setData({ busy: false });
    }
  }
});
