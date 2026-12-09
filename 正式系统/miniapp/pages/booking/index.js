const { authorizePatientForSubmission, get, patientIdentity } = require('../../common/session');
const { environment } = require('../../common/config');
const {
  groups, fieldNames, careLevels, inputValue, normalize, validate, fieldsFromError,
  focusFormField, pendingMessage, pendingSubmission, submitAppointment, openOrderResult
} = require('../../common/appointment');
const { patientLayout, backToHome } = require('../../common/patient-chrome');
const { readDraft, updateDraft, clearDraft, selectOrderService } = require('../../common/patient-state');
const { scrollPage } = require('../../common/page-scroll');

const emptyValues = { patient: '', selfCare: '', address: '', floor: '', contact: '', phone: '', note: '' };

Page({
  data: {
    groups,
    values: emptyValues,
    errors: {},
    statusInset: 0,
    noteCount: 0,
    focusName: '',
    activeName: '',
    busy: false,
    submitStage: '',
    submissionPending: false,
    failed: '',
    local: false
  },

  onLoad() {
    const { local } = environment();
    this.formVisible = true;
    this.draftIdentity = local ? get('patient')?.identity : patientIdentity();
    const submissionPending = pendingSubmission('home', this.draftIdentity);
    const values = { ...this.data.values, ...readDraft('home').values };
    this.setData({
      local, ...patientLayout(), values, noteCount: Array.from(values.note).length,
      submissionPending, failed: submissionPending ? pendingMessage : ''
    });
  },

  backToHome,

  onResize() { this.setData(patientLayout()); },

  onShow() {
    this.formVisible = true;
    if (this.data.local) {
      const saved = get('patient');
      if (saved) this.draftIdentity = saved.identity;
    } else {
      const identity = patientIdentity();
      if (this.draftIdentity && identity && this.draftIdentity !== identity) this.resetForAccount(identity);
      else if (!this.draftIdentity) this.draftIdentity = identity;
    }
    if (!this.data.busy && pendingSubmission('home', this.draftIdentity)) {
      this.setData({ submissionPending: true, failed: pendingMessage });
    }
  },

  onHide() { this.formVisible = false; },
  onUnload() { this.formVisible = false; this.formDestroyed = true; },

  resetForAccount(identity) {
    this.draftIdentity = identity;
    this.setData({
      values: { ...emptyValues }, errors: {}, focusName: '', activeName: '', noteCount: 0,
      submissionPending: false, failed: '微信账号已切换，请重新填写预约资料。'
    });
  },

  onInput(event) {
    const name = event.currentTarget.dataset.field;
    if (!fieldNames.includes(name)) return;
    return this.updateField(name, event.detail.value);
  },

  chooseOption(event) {
    const { field, value } = event.currentTarget.dataset;
    if (field === 'selfCare' && careLevels.includes(value)) this.updateField(field, value);
  },

  updateField(name, rawValue) {
    if (this.data.busy || this.data.submissionPending) return this.data.values[name];
    const value = inputValue(name, rawValue);
    const values = { ...this.data.values, [name]: value };
    const current = validate(normalize(values));
    const errors = { ...this.data.errors };
    if (errors[name]) {
      if (current[name]) errors[name] = current[name];
      else delete errors[name];
    }
    updateDraft('home', { values });
    this.setData({ values, errors, failed: '',
      noteCount: name === 'note' ? Array.from(value).length : this.data.noteCount });
    return value;
  },

  onFocus(event) {
    this.setData({ activeName: event.currentTarget.dataset.field });
  },

  onBlur(event) {
    const name = event.currentTarget.dataset.field;
    const patch = {};
    if (this.data.activeName === name) patch.activeName = '';
    if (this.data.focusName === name) patch.focusName = '';
    if (name !== 'phone' && typeof this.data.values[name] === 'string' && this.data.values[name]) {
      const errors = { ...this.data.errors };
      const error = validate(normalize(this.data.values))[name];
      if (error) errors[name] = error;
      else delete errors[name];
      patch.errors = errors;
    }
    this.setData(patch);
  },

  focusError() {
    const first = fieldNames.find(name => this.data.errors[name]);
    focusFormField(this, first, first !== 'selfCare');
  },

  async submit() {
    if (this.data.busy) return;
    const values = normalize(this.data.values);
    const errors = validate(values);
    if (Object.keys(errors).length) {
      this.setData({ errors, failed: '' }, () => this.focusError());
      return;
    }
    const submitStage = !this.data.local && !get('patient') ? 'authorizing' : 'submitting';
    this.setData({ errors, failed: '', busy: true, submitStage });
    try {
      const saved = await authorizePatientForSubmission(this.draftIdentity);
      if (!this.formVisible) return;
      if (!this.data.local && this.draftIdentity && saved.identity !== this.draftIdentity) {
        this.resetForAccount(saved.identity);
        return;
      }
      this.draftIdentity = saved.identity;
      const receipt = await submitAppointment({
        type: 'home', path: '/patient/orders', identity: saved.identity, values,
        onStage: submitStage => { if (this.formVisible) this.setData({ submitStage }); }
      });
      if (!this.formVisible) return;
      clearDraft('home');
      selectOrderService('all');
      openOrderResult(receipt, saved);
    } catch (error) {
      if (!this.formVisible) return;
      if (error.code === 'ACCOUNT_CHANGED') {
        this.resetForAccount(patientIdentity());
        return;
      }
      const fields = fieldsFromError(error.fields || {});
      const count = Object.keys(fields).length;
      const submissionPending = pendingSubmission('home', this.draftIdentity);
      const expired = error.code === 'SESSION_EXPIRED' || error.code === 'LOCAL_LOGIN_REQUIRED';
      const message = expired ? '登录已失效，请重新提交预约。' : error.message;
      this.setData({
        errors: fields,
        busy: false,
        submitStage: '',
        submissionPending,
        failed: count ? '' : (message || '提交失败，已保留填写的内容。')
      }, () => {
        if (count) this.focusError();
        else scrollPage(this, { selector: '#booking-submit-feedback', offsetTop: -16, duration: 0 });
      });
    } finally {
      if (!this.formDestroyed) this.setData({ busy: false, submitStage: '' });
    }
  }
});
