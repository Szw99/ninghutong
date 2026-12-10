const { get, authorizePatientForSubmission } = require('./session');
const { signaturePoint, signatureLength, signatureCanvas, paintSignature } = require('./hospital-agreement');
const { updateDraft } = require('./patient-state');
const { pendingHospitalPayment } = require('./hospital-payment');

const signatureCanvasId = 'hospital-signature';

const hospitalSignatureMethods = {
  signingIdentity() {
    return get('patient')?.identity || this.paymentIdentity || 'patient';
  },
  checkSignatureIdentity() {
    if (!this.data.agreementSignature || this.data.signatureIdentity === this.signingIdentity()) return true;
    if (this.data.submissionPending) {
      this.setData({ quoteCurrent: false, paymentOpen: false, pricingError: '请切回提交时使用的患者身份查看结果。' });
      return false;
    }
    this.clearSignature();
    this.setData({ paymentOpen: false, errors: { consent: '登录身份已变更，请重新签名。' } });
    return false;
  },
  clearSignature() {
    const reset = { agreementSignature: null, signatureIdentity: '' };
    updateDraft('hospital', reset);
    this.setData(reset);
  },

  openSignature() {
    if (!this.data.consentOpen || (!this.data.demoTransactions && !this.data.onlineOrdering) || this.data.submissionPending) return;
    if (this.data.onlineOrdering && !get('patient')) return this.loginForSignature();
    this.prepareSignature();
  },
  async loginForSignature() {
    if (this.data.paymentBusy) return;
    this.setData({ paymentBusy: true, paymentStage: 'authorizing' });
    try {
      const saved = await authorizePatientForSubmission();
      if (!this.formVisible || !this.data.consentOpen) return;
      if (pendingHospitalPayment(saved.identity)) {
        this.setData({ onlinePending: true, consentOpen: false });
        return;
      }
      this.prepareSignature();
    } catch (error) {
      if (this.formVisible) wx.showToast({ title: error.message || '微信登录失败，请重试。', icon: 'none' });
    } finally {
      if (!this.formDestroyed) this.setData({ paymentBusy: false, paymentStage: '' });
    }
  },
  prepareSignature() {
    const previous = this.data.agreementSignature;
    this.signatureStrokes = previous ? previous.strokes.map(stroke => [...stroke]) : [];
    this.strokePoints = this.signatureStrokes.reduce((sum, stroke) => sum + stroke.length, 0);
    this.activeStroke = null;
    this.signatureBounds = null;
    this.setData({
      signatureOpen: true, signatureError: '', hasSignatureDrawing: signatureLength(this.signatureStrokes) >= 24
    }, () => this.measureSignature());
  },
  measureSignature() {
    signatureCanvas('#hospital-signature', bounds => {
      if (!this.data.signatureOpen || !bounds) return;
      this.signatureBounds = bounds;
      paintSignature(this, signatureCanvasId, bounds, this.signatureStrokes);
    });
  },
  closeSignature() {
    this.activeStroke = null;
    this.setData({ signatureOpen: false });
  },
  resetSignature() {
    this.signatureStrokes = [];
    this.strokePoints = 0;
    this.activeStroke = null;
    paintSignature(this, signatureCanvasId, this.signatureBounds, []);
    this.setData({ signatureError: '', hasSignatureDrawing: false });
  },
  startStroke(event) {
    const point = signaturePoint(event.touches?.[0], this.signatureBounds);
    if (!this.data.signatureOpen || !point || event.touches.length !== 1) return;
    this.endStroke();
    if (this.signatureStrokes.length >= 64 || this.strokePoints >= 2400) {
      this.setData({ signatureError: '笔迹已达上限，可清空后重签。' });
      return;
    }
    if (this.data.signatureError) this.setData({ signatureError: '' });
    this.activeStroke = [point];
    this.strokePoints += 1;
  },
  moveStroke(event) {
    this.addStrokePoint(event.touches?.[0]);
  },
  addStrokePoint(touch) {
    const stroke = this.activeStroke;
    const point = signaturePoint(touch, this.signatureBounds);
    if (!stroke || !point || this.strokePoints >= 2400) return;
    const previous = stroke[stroke.length - 1];
    if (point[0] === previous[0] && point[1] === previous[1]) return;
    stroke.push(point);
    this.strokePoints += 1;
    paintSignature(this, signatureCanvasId, this.signatureBounds, [[previous, point]], { retain: true });
    if (!this.data.hasSignatureDrawing && signatureLength([...this.signatureStrokes, stroke]) >= 24) {
      this.setData({ hasSignatureDrawing: true });
    }
  },
  endStroke(event) {
    const stroke = this.activeStroke;
    if (!stroke) return;
    this.addStrokePoint(event?.changedTouches?.[0]);
    if (stroke.length > 1) this.signatureStrokes.push(stroke);
    else this.strokePoints -= 1;
    this.activeStroke = null;
  },
  confirmSignature() {
    if (!this.data.signatureOpen || (!this.data.demoTransactions && !this.data.onlineOrdering) || this.data.submissionPending) return;
    this.endStroke();
    if (!this.data.hasSignatureDrawing) {
      this.setData({ signatureError: '请在画板内手写签名。' });
      return;
    }
    const result = { agreementSignature: { strokes: this.signatureStrokes }, signatureIdentity: this.signingIdentity() };
    updateDraft('hospital', result);
    this.setData({ ...result, errors: {}, consentOpen: false, signatureOpen: false });
  },
};

module.exports = { hospitalSignatureMethods };
