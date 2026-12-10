const { authenticated, get, openIdentity } = require('../../common/session');
const { getConfig } = require('../../common/api');
const { withDisplay } = require('../../common/order');
const { callManagerContact } = require('../../common/manage-contact');
const { managerNavigationLayout, goBack } = require('../../common/demo-navigation');
const { patientLayout, openPatientPage } = require('../../common/patient-chrome');
const { enabled, canRequestRefund, displayPatientOrder } = require('../../common/patient-demo-orders');
const { environment } = require('../../common/config');
const { displayQuote, signatureCanvas, paintSignature } = require('../../common/hospital-agreement');

Page({
  data: {
    busy: true, failed: '', refreshing: false, blockingRefresh: false, refreshFailed: '', order: null, managed: false, needsIdentity: false, headerInset: 0,
    viewportHeight: '', windowHeight: '100vh', headerTitleShift: 0, dialogTop: 0,
    canApplyRefund: false, canReorder: false, refundOpen: false, refundReason: '', refundError: '', refundBusy: false, refundFocus: false, refundActive: false,
    refundNeedsIdentity: false,
    manageRefundEnabled: false, manageRefundStatusText: '', canReviewRefund: false, canSyncRefund: false,
    reviewBusy: false, reviewError: '', rejectOpen: false, rejectReason: '', rejectError: '', rejectFocus: false,
    agreementOpen: false, agreementBusy: false, agreementError: '', agreementEvidence: null
  },

  onLoad(options) {
    this.id = options.id || '';
    this.role = options.role === 'manager' ? 'manager' : 'patient';
    this.returnToOrders = this.role === 'patient' && options.from === 'result';
    this.openRefundOnLoad = this.role === 'patient' && options.refund === '1';
    this.setData({ managed: this.role === 'manager' });
    this.onResize();
    this.refreshFeatures();
  },

  refreshFeatures() {
    if (this.featuresPromise) return this.featuresPromise;
    this.featuresPromise = getConfig().then(config => {
      if (this.unloaded || !config?.features) return;
      this.serviceFeatures = config.features;
      if (this.rawOrder) this.showOrder(this.rawOrder);
    }).catch(() => {});
    return this.featuresPromise;
  },

  onResize() {
    const layout = patientLayout('订单详情'.length);
    const managerLayout = this.role === 'manager' ? managerNavigationLayout() : null;
    this.setData({
      headerInset: managerLayout?.navigationTop ?? layout.statusInset,
      viewportHeight: managerLayout?.viewportHeight || layout.viewportHeight,
      windowHeight: layout.windowHeight,
      headerTitleShift: layout.headerTitleShift,
      dialogTop: layout.dialogTop
    });
    if (this.data.agreementEvidence) this.drawAgreementEvidence();
  },

  onShow() {
    const saved = get(this.role);
    if (this.data.agreementOpen && saved?.identity !== this.agreementIdentity) this.closeAgreementEvidence();
    if (!this.data.order || !saved || saved.token !== this.loadedIdentity) return this.load();
    if (this.data.refundNeedsIdentity) this.setData({ refundNeedsIdentity: false, refundError: '' });
    return this.load(true);
  },

  onUnload() { this.unloaded = true; },

  async load(preserve = false, blockingRefresh = false) {
    if (!this.id) {
      this.setData({ busy: false, failed: '订单不存在或不可读取。' });
      return;
    }
    if (this.loading || this.unloaded) return;
    this.loading = true;
    if (preserve === true) this.setData({ refreshing: true, blockingRefresh, refreshFailed: '' });
    else this.setData({ busy: true, failed: '', refreshFailed: '', needsIdentity: false, order: null });
    const route = this.data.managed ? '/manage/orders/' : '/patient/orders/';
    const previous = get(this.role);
    try {
      const [{ order }, demoTransactions] = await Promise.all([
        authenticated(this.role, route + encodeURIComponent(this.id), { expectedIdentity: previous?.identity }),
        this.role === 'patient' ? (this.demoTransactions ?? enabled()) : false
      ]);
      if (this.unloaded) return;
      const saved = get(this.role);
      if (previous && previous.identity !== saved?.identity) {
        throw { status: 401, message: '登录已变化，请重新加载。' };
      }
      this.demoTransactions = demoTransactions;
      this.loadedIdentity = saved ? saved.token : null;
      this.rawOrder = order;
      this.showOrder(order);
      if (this.openRefundOnLoad) this.openRefund();
      this.openRefundOnLoad = false;
      return order;
    } catch (error) {
      if (this.unloaded) return;
      const unavailable = [401, 403, 404].includes(error.status) || error.code === 'LOCAL_LOGIN_REQUIRED';
      const message = error.message || '读取订单失败，请重试。';
      if (preserve === true && !unavailable) {
        this.setData({ refreshFailed: message });
        return;
      }
      this.setData({
        failed: message, needsIdentity: error.code === 'LOCAL_LOGIN_REQUIRED',
        order: null, refundOpen: false, refundReason: '', canApplyRefund: false, canReorder: false
      });
    } finally {
      this.loading = false;
      if (!this.unloaded) this.setData({ busy: false, refreshing: false, blockingRefresh: false });
    }
  },

  showOrder(order) {
    const features = this.serviceFeatures || {};
    const formalRefund = Boolean(features.refundEnabled || features.hospitalBooking);
    const refundAvailable = !!this.demoTransactions || formalRefund;
    const canApplyRefund = !this.data.managed && refundAvailable && canRequestRefund(order);
    const refundStatus = order.refund?.status || (order.status === 'refunded' ? 'succeeded' : order.status === 'refundRequested' ? 'pending' : '');
    const refundStatusNames = {
      pending: '待审核',
      processing: '原路退回中',
      failed: '退款失败',
      succeeded: '已退款',
      rejected: '已驳回'
    };
    const manageRefundEnabled = this.data.managed && refundAvailable;
    const canReviewRefund = manageRefundEnabled && order.type === 'hospital' && order.status === 'refundRequested'
      && (refundStatus === 'pending' || refundStatus === 'failed');
    const canSyncRefund = manageRefundEnabled && order.type === 'hospital' && order.status === 'refundRequested'
      && refundStatus === 'processing';
    this.setData({
      order: {
        ...(this.data.managed ? withDisplay(order) : displayPatientOrder(order)),
        quoteDisplay: displayQuote(order.hospitalQuote)
      },
      canApplyRefund,
      canReorder: !this.data.managed && refundAvailable && order.type === 'hospital' && order.status === 'refunded',
      refundOpen: canApplyRefund && this.data.refundOpen,
      manageRefundEnabled,
      manageRefundStatusText: refundStatusNames[refundStatus] || '',
      canReviewRefund,
      canSyncRefund,
      rejectOpen: canReviewRefund && this.data.rejectOpen,
      failed: '', refreshFailed: ''
    });
  },

  backToHome() {
    if (this.data.refundBusy || this.data.reviewBusy) return;
    if (this.data.agreementOpen) this.closeAgreementEvidence();
    else if (this.data.rejectOpen) this.closeReject();
    else if (this.data.refundOpen) this.closeRefund();
    else if (this.returnToOrders) wx.reLaunch({ url: '/pages/orders/index' });
    else goBack();
  },
  selectIdentity() { openIdentity(this.role); },
  retryDetails() { return this.load(!!this.data.order, true); },
  callContact() { if (this.data.managed && this.data.order) callManagerContact(this, this.data.order.dialPhone); },

  async openAgreementEvidence() {
    if (this.role !== 'patient' || !this.data.order?.agreementSigned || this.data.agreementBusy) return;
    const identity = get('patient')?.identity;
    this.agreementIdentity = identity;
    const sequence = (this.agreementSequence || 0) + 1;
    this.agreementSequence = sequence;
    this.setData({ agreementOpen: true, agreementBusy: true, agreementError: '', agreementEvidence: null });
    try {
      const { evidence } = await authenticated('patient', '/patient/orders/' + encodeURIComponent(this.id) + '/agreement', {
        expectedIdentity: identity
      });
      if (this.unloaded || this.agreementSequence !== sequence) return;
      const current = get('patient')?.identity;
      if (identity && current !== identity) {
        this.closeAgreementEvidence();
        return;
      }
      if (evidence?.orderId !== this.id || !evidence.agreement || !evidence.signature?.strokes?.length) {
        throw new Error('暂时无法读取已签协议。');
      }
      this.agreementIdentity = current;
      this.setData({
        agreementBusy: false, agreementEvidence: {
          ...evidence,
          quoteDisplay: displayQuote(evidence.quote), timeText: withDisplay({ createdAt: evidence.signedAt }).timeText
        }
      }, () => this.drawAgreementEvidence());
    } catch (error) {
      if (this.unloaded || this.agreementSequence !== sequence) return;
      this.setData({ agreementBusy: false, agreementError: error.message || '读取协议失败，请重试。' });
    }
  },
  drawAgreementEvidence() {
    signatureCanvas('#order-signature', bounds => {
      const evidence = this.data.agreementEvidence;
      if (evidence && bounds) {
        paintSignature(this, 'order-signature', bounds, evidence.signature.strokes, {
          mode: evidence.signature.name ? 'legacy' : 'preview'
        });
      }
    });
  },
  closeAgreementEvidence() {
    this.agreementSequence = (this.agreementSequence || 0) + 1;
    this.setData({ agreementOpen: false, agreementBusy: false, agreementEvidence: null, agreementError: '' });
  },

  openRefund() {
    if (!this.data.canApplyRefund || this.data.refundBusy) return;
    this.setData({
      refundOpen: true, refundReason: '', refundError: '', refundFocus: false, refundActive: false, refundNeedsIdentity: false
    });
  },

  closeRefund() {
    if (!this.data.refundBusy) this.setData({ refundOpen: false, refundFocus: false });
  },

  onRefundInput(event) {
    this.setData({ refundReason: Array.from(event.detail.value).slice(0, 200).join(''), refundError: '' });
  },

  onRefundFocus() { this.setData({ refundActive: true }); },
  onRefundBlur() { this.setData({ refundActive: false, refundFocus: false }); },

  async submitRefund() {
    const localDemo = environment().local && !!this.demoTransactions;
    const formalRefund = Boolean(this.serviceFeatures?.refundEnabled || this.serviceFeatures?.hospitalBooking);
    if ((!localDemo && !formalRefund) || !this.data.canApplyRefund || !this.data.refundOpen || this.data.refundBusy) return;
    const reason = this.data.refundReason.trim();
    if (!reason) {
      this.setData({ refundError: '请填写退款原因', refundFocus: true });
      return;
    }
    if (Array.from(reason).length > 200) {
      this.setData({ refundError: '请控制在 200 个字符以内。', refundFocus: true });
      return;
    }
    this.setData({ refundBusy: true, refundError: '', refundNeedsIdentity: false, refundFocus: false });
    const endpoint = localDemo
      ? '/demo/patient/orders/' + encodeURIComponent(this.id) + '/refund'
      : '/patient/orders/' + encodeURIComponent(this.id) + '/refund';
    try {
      const { order } = await authenticated('patient', endpoint, {
        method: 'POST', data: { reason }
      });
      this.finishRefund(order);
    } catch (error) {
      const uncertain = ['NETWORK', 'TIMEOUT', 'RESPONSE'].includes(error.code) || error.status >= 500;
      if (uncertain || error.status === 409) {
        this.setData({ checkingRefund: true });
        const updated = await this.load(true);
        if (updated?.status === 'refundRequested' && updated.refundReason === reason) {
          this.finishRefund(updated);
          return;
        }
        if (updated && !this.data.canApplyRefund) {
          this.notifyOrderChange(updated);
          wx.showToast({ title: '订单状态已更新', icon: 'none' });
          return;
        }
      }
      const fields = error.fields || {};
      this.setData({
        refundError: uncertain ? '暂时无法确认提交结果，可重试或到订单详情查看。'
          : fields.reason || fields.refundReason || error.message || '退款申请提交失败，请重试。',
        refundNeedsIdentity: error.code === 'LOCAL_LOGIN_REQUIRED'
      });
    } finally {
      this.setData({ refundBusy: false, checkingRefund: false });
    }
  },

  finishRefund(order) {
    this.showOrder(order);
    this.setData({ refundOpen: false, refundReason: '' });
    this.notifyOrderChange(order);
    wx.showToast({ title: '退款申请已提交', icon: 'none' });
  },

  notifyOrderChange(order) {
    const channel = typeof this.getOpenerEventChannel === 'function' && this.getOpenerEventChannel();
    if (channel && typeof channel.emit === 'function') channel.emit('patientOrderChanged', order);
  },

  reorder() {
    if (this.data.canReorder) openPatientPage(this, { url: '/pages/hospital/index?fresh=1' });
  },

  openReject() {
    if (!this.data.canReviewRefund || this.data.reviewBusy) return;
    this.setData({ rejectOpen: true, rejectReason: '', rejectError: '', rejectFocus: true });
  },

  closeReject() {
    if (!this.data.reviewBusy) this.setData({ rejectOpen: false, rejectFocus: false });
  },

  onRejectInput(event) {
    this.setData({ rejectReason: Array.from(event.detail.value).slice(0, 200).join(''), rejectError: '' });
  },

  async approveRefund() {
    if (!this.data.canReviewRefund || this.data.reviewBusy) return;
    this.setData({ reviewBusy: true, reviewError: '' });
    try {
      const { order } = await authenticated('manager', '/manage/orders/' + encodeURIComponent(this.id) + '/refund/approve', {
        method: 'POST', data: {}
      });
      this.rawOrder = order;
      this.showOrder(order);
      wx.showToast({
        title: order.status === 'refunded' ? '已退款' : order.refund?.status === 'failed' ? '退款失败，可重试' : '退款处理中',
        icon: 'none'
      });
    } catch (error) {
      this.setData({ reviewError: error.message || '退款审批失败，请重试。' });
    } finally {
      this.setData({ reviewBusy: false });
    }
  },

  async syncRefund() {
    if (!this.data.canSyncRefund || this.data.reviewBusy) return;
    this.setData({ reviewBusy: true, reviewError: '' });
    try {
      const { order } = await authenticated('manager', '/manage/orders/' + encodeURIComponent(this.id) + '/refund/sync', {
        method: 'POST', data: {}
      });
      this.rawOrder = order;
      this.showOrder(order);
    } catch (error) {
      this.setData({ reviewError: error.message || '刷新退款进度失败，请重试。' });
    } finally {
      this.setData({ reviewBusy: false });
    }
  },

  async submitReject() {
    if (!this.data.canReviewRefund || !this.data.rejectOpen || this.data.reviewBusy) return;
    const rejectReason = this.data.rejectReason.trim();
    if (!rejectReason) {
      this.setData({ rejectError: '请填写驳回原因', rejectFocus: true });
      return;
    }
    this.setData({ reviewBusy: true, rejectError: '', reviewError: '', rejectFocus: false });
    try {
      const { order } = await authenticated('manager', '/manage/orders/' + encodeURIComponent(this.id) + '/refund/reject', {
        method: 'POST', data: { rejectReason }
      });
      this.rawOrder = order;
      this.showOrder(order);
      this.setData({ rejectOpen: false, rejectReason: '' });
      wx.showToast({ title: '已驳回退款申请', icon: 'none' });
    } catch (error) {
      this.setData({ rejectError: error.fields?.rejectReason || error.message || '驳回失败，请重试。' });
    } finally {
      this.setData({ reviewBusy: false });
    }
  }
});
