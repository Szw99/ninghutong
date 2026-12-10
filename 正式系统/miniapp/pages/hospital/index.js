const {
  groups, careLevels, inputValue, normalize, validate, focusFormField, pendingMessage, pendingSubmission, submitAppointment, openOrderResult
} = require('../../common/appointment');
const { patientLayout, backToHome } = require('../../common/patient-chrome');
const { environment } = require('../../common/config');
const { get, authorizePatientForSubmission } = require('../../common/session');
const { request } = require('../../common/api');
const { priceText, displayQuote, signaturePoint, signatureLength, signatureCanvas, paintSignature } = require('../../common/hospital-agreement');
const { readDraft, updateDraft, clearDraft, selectOrderService } = require('../../common/patient-state');
const { scrollPage } = require('../../common/page-scroll');
const { pendingHospitalPayment, clearHospitalPayment, payHospital } = require('../../common/hospital-payment');

const defaultDepartments = ['内科病区', '外科病区', '骨科病区', '神经内科病区'];
const bedField = { name: 'bed', label: '床位号', placeholder: '请输入数字床位号', type: 'number', required: true };
const genderField = { name: 'gender', label: '希望安排的护工性别', type: 'choice', options: ['男护工', '女护工'], required: true };
const contactFields = groups[2].fields;
const noteField = groups[3].fields[0];
const patientFields = groups[0].fields.concat(contactFields);
const displayOrder = ['department', 'bed', 'patient', 'selfCare', 'contact', 'phone', 'gender', 'tierId', 'startDate', 'prepaidDays', 'note'];
const inputs = ['bed', 'patient', 'contact', 'phone', 'note'];
const signatureCanvasId = 'hospital-signature';
const maxPrepaidDays = 365;
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const formTitle = '医院陪护信息填写';

function todayInChina() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function calendarMonth(month, startDate) {
  const today = todayInChina();
  const [year, monthNumber] = month.split('-').map(Number);
  const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1));
  const blanks = (firstDay.getUTCDay() + 6) % 7;
  const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const calendarDays = Array.from({ length: blanks + dayCount }, (_, index) => {
    const number = index - blanks + 1;
    const date = number > 0 ? month + '-' + String(number).padStart(2, '0') : '';
    return { key: index, number, date, disabled: date < today, selected: date === startDate };
  });
  return { calendarMonth: month, calendarTitle: year + '年' + monthNumber + '月', calendarDays, canGoBackMonth: month > today.slice(0, 7) };
}

function prepaidTotal(tier, days) {
  if (!tier) return '';
  const unitsPerDay = tier.unit === '12小时' ? 2 : 1;
  return priceText(tier.priceCents * unitsPerDay * days);
}

function scheduleErrors({ startDate, prepaidDays, submissionPending }) {
  if (submissionPending) return {};
  const errors = {};
  if (!startDate || startDate < todayInChina()) errors.startDate = '请选择今天或之后的开始日期';
  if (!Number.isInteger(prepaidDays) || prepaidDays < 1 || prepaidDays > maxPrepaidDays) {
    errors.prepaidDays = '请输入 1 至 ' + maxPrepaidDays + ' 的整数天数';
  }
  return errors;
}

function infoErrors(values, allowedDepartments = defaultDepartments) {
  const errors = validate(normalize(values));
  delete errors.address;
  if (!values.department) errors.department = '请选择病区或科室';
  else if (!allowedDepartments.includes(values.department)) errors.department = '原病区或科室已停用，请重新选择';
  if (!values.noBed && !/^[0-9]+$/.test(values.bed)) {
    errors.bed = values.bed ? '床位号只能填写数字' : '请填写床位号';
  }
  if (!values.noBed && values.bed.length > 100) errors.bed = '请控制在 100 个字符以内。';
  if (!genderField.options.includes(values.gender)) errors.gender = '请选择希望安排的护工性别';
  return errors;
}

Page({
  data: {
    formTitle, statusInset: 0, local: false, step: 1, departmentOpen: false, consentOpen: false, paymentOpen: false,
    demoTransactions: false, onlineOrdering: false, onlinePending: false, paymentBusy: false, paymentError: '', paymentLocation: '',
    paymentStage: '', submissionPending: false,
    patientFields, bedField, genderField, noteField, departments: defaultDepartments,
    tierOpen: false, tiers: [], tierId: '', tierText: '', tierAmountText: '', tierUnit: '',
    startDate: '', prepaidDays: 1, previewTotal: '', weekdays,
    startDateOpen: false, calendarMonth: '', calendarTitle: '', calendarDays: [], canGoBackMonth: false,
    prepaidDaysOpen: false, prepaidDaysDraft: '', prepaidDaysError: '',
    catalogBusy: false, pricingError: '',
    quote: null, agreement: null, quoteBusy: false, quoteCurrent: false, agreementSignature: null, signatureIdentity: '',
    signatureOpen: false, signatureError: '', hasSignatureDrawing: false,
    values: { department: '', bed: '', noBed: false, patient: '', selfCare: '', contact: '', phone: '', gender: '', note: '' },
    focusName: '', activeName: '', noteCount: 0, errors: {},
    additionalOpen: false,
  },

  async onLoad(options = {}) {
    this.formVisible = true;
    const { local } = environment();
    let draft = readDraft('hospital');
    const identity = local ? get('patient')?.identity : null;
    const submissionPending = pendingSubmission('hospital', draft.signatureIdentity || identity);
    if (options.fresh === '1' && !submissionPending) {
      clearDraft('hospital');
      draft = {};
    }
    this.paymentIdentity = identity || draft.signatureIdentity;
    const values = { ...this.data.values, ...draft.values };
    this.setData({
      local, ...draft, ...patientLayout(formTitle.length), values,
      startDate: draft.startDate || todayInChina(),
      submissionPending, quoteCurrent: submissionPending && !!draft.quote, demoTransactions: local && submissionPending,
      noteCount: Array.from(values.note).length, bedField: { ...bedField, disabled: values.noBed }
    });
    this.checkSignatureIdentity();
    const catalog = await this.loadPrices();
    if (!this.formDestroyed && this.data.step === 2 && !submissionPending && catalog) await this.loadQuote();
  },

  onShow() {
    this.formVisible = true;
    if (!this.data.paymentBusy && this.data.local) this.syncPendingSubmission();
  },

  syncPendingSubmission() {
    const submissionPending = pendingSubmission('hospital', this.data.signatureIdentity || this.signingIdentity());
    this.setData({ submissionPending });
    if (!this.checkSignatureIdentity()) return false;
    if (submissionPending && this.data.paymentOpen) this.setData({ paymentError: pendingMessage });
    if (submissionPending && this.data.quote) this.setData({ quoteCurrent: true, pricingError: '' });
    return true;
  },

  onHide() { this.formVisible = false; },
  onUnload() { this.formVisible = false; this.formDestroyed = true; },
  onResize() {
    this.setData(patientLayout(formTitle.length), () => {
      if (this.data.signatureOpen) this.measureSignature();
    });
  },

  backToHome() {
    if (this.data.paymentBusy) return;
    if (this.data.step === 2) {
      updateDraft('hospital', { step: 1 });
      this.setData({ step: 1, errors: {}, focusName: '', activeName: '' },
        () => scrollPage(this, { scrollTop: 0, duration: 0 }));
      return;
    }
    backToHome();
  },

  openDepartment() {
    if (this.data.paymentBusy || this.data.submissionPending) return;
    this.setData({ departmentOpen: true });
    if (!this.catalog) return this.loadPrices();
  },
  closeDepartment() { this.setData({ departmentOpen: false }); },
  keepOverlay() {},
  selectDepartment(event) {
    const value = event.currentTarget.dataset.value;
    if (this.data.departments.includes(value)) this.updateField('department', value);
    this.closeDepartment();
  },

  loadPrices() {
    if (this.catalogRequest) return this.catalogRequest;
    this.setData({ catalogBusy: true, pricingError: '' });
    this.catalogRequest = request('/hospital/prices?scheduled=1').then(catalog => {
      if (!Array.isArray(catalog.items) || !catalog.agreement?.version) throw new Error('读取陪护价格失败，请重试。');
      this.catalog = catalog;
      if (!this.formDestroyed) {
        const tiers = catalog.items.map(item => ({ ...item, amountText: priceText(item.priceCents) }));
        const selected = tiers.find(item => item.id === this.data.tierId);
        const departments = Array.isArray(catalog.departments) && catalog.departments.length
          ? catalog.departments
          : this.data.departments;
        this.setData({
          departments, tiers, tierText: selected?.name || this.data.tierText,
          tierAmountText: selected?.amountText || '', tierUnit: selected?.unit || '',
          previewTotal: prepaidTotal(selected, this.data.prepaidDays),
          demoTransactions: this.data.local && (catalog.trialOrdering === true || this.data.submissionPending),
          onlineOrdering: !this.data.local && catalog.onlineOrdering === true,
          onlinePending: !this.data.local && catalog.onlineOrdering === true && !!pendingHospitalPayment(get('patient')?.identity)
        });
      }
      return catalog;
    }).catch(error => {
      if (!this.formDestroyed) this.setData({ pricingError: error.message || '读取陪护价格失败，请重试。' });
      return null;
    }).finally(() => {
      this.catalogRequest = null;
      if (!this.formDestroyed) this.setData({ catalogBusy: false });
    });
    return this.catalogRequest;
  },

  openTier() {
    if (this.data.paymentBusy || this.data.submissionPending) return;
    this.setData({ tierOpen: true });
    return this.loadPrices();
  },
  closeTier() { this.setData({ tierOpen: false }); },
  selectTier(event) {
    if (this.scheduleLocked()) return;
    const tier = this.data.tiers.find(item => item.id === event.currentTarget.dataset.id);
    if (!tier) return;
    if (tier.id !== this.data.tierId) {
      const change = { tierId: tier.id, tierText: tier.name, quote: null, agreement: null };
      this.clearSignature();
      updateDraft('hospital', change);
      this.setData({
        ...change, tierAmountText: tier.amountText, tierUnit: tier.unit,
        previewTotal: prepaidTotal(tier, this.data.prepaidDays),
        quoteCurrent: false, pricingError: '', errors: { ...this.data.errors, tierId: '' }
      });
    }
    this.closeTier();
  },

  scheduleLocked() { return this.data.quoteBusy || this.data.paymentBusy || this.data.submissionPending; },

  openStartDate() {
    if (this.scheduleLocked()) return;
    const today = todayInChina();
    const date = this.data.startDate >= today ? this.data.startDate : today;
    this.setData({ startDateOpen: true, ...calendarMonth(date.slice(0, 7), this.data.startDate) });
  },
  closeStartDate() { this.setData({ startDateOpen: false }); },
  moveCalendar(event) {
    const delta = Number(event.currentTarget.dataset.delta);
    const [year, month] = this.data.calendarMonth.split('-').map(Number);
    if (delta === -1 && !this.data.canGoBackMonth) return;
    const next = new Date(Date.UTC(year, month - 1 + delta, 1));
    const nextMonth = next.toISOString().slice(0, 7);
    this.setData(calendarMonth(nextMonth, this.data.startDate));
  },
  selectStartDate(event) {
    const date = event.currentTarget.dataset.date;
    if (this.scheduleLocked() || !date || date < todayInChina()
        || !this.data.calendarDays.some(day => day.date === date && !day.disabled)) return;
    this.changeSchedule('startDate', date);
    this.closeStartDate();
  },

  openPrepaidDays() {
    if (this.scheduleLocked()) return;
    this.setData({ prepaidDaysOpen: true, prepaidDaysDraft: String(this.data.prepaidDays), prepaidDaysError: '' });
  },
  closePrepaidDays() { this.setData({ prepaidDaysOpen: false }); },
  onPrepaidDaysInput(event) {
    this.setData({ prepaidDaysDraft: event.detail.value, prepaidDaysError: '' });
  },
  adjustPrepaidDays(event) {
    const current = /^[0-9]+$/.test(this.data.prepaidDaysDraft) ? Number(this.data.prepaidDaysDraft) : this.data.prepaidDays;
    const days = current + Number(event.currentTarget.dataset.delta);
    this.setData({ prepaidDaysDraft: String(Math.min(maxPrepaidDays, Math.max(1, days))), prepaidDaysError: '' });
  },
  confirmPrepaidDays() {
    if (this.scheduleLocked()) return;
    const draft = this.data.prepaidDaysDraft;
    const days = Number(draft);
    if (!/^[0-9]+$/.test(draft) || days < 1 || days > maxPrepaidDays) {
      this.setData({ prepaidDaysError: '请输入 1 至 ' + maxPrepaidDays + ' 的整数天数' });
      return;
    }
    this.changeSchedule('prepaidDays', days);
    this.closePrepaidDays();
  },
  changeSchedule(field, value) {
    const errors = { ...this.data.errors };
    delete errors[field];
    if (value === this.data[field]) {
      this.setData({ errors });
      return;
    }
    this.clearSignature();
    const change = { [field]: value, quote: null, agreement: null };
    const selected = this.data.tiers.find(item => item.id === this.data.tierId);
    updateDraft('hospital', change);
    this.setData({
      ...change, errors, quoteCurrent: false, pricingError: '',
      previewTotal: prepaidTotal(selected, field === 'prepaidDays' ? value : this.data.prepaidDays)
    });
  },

  async loadQuote(refresh = false) {
    if (this.data.quoteBusy) return false;
    if (this.data.submissionPending) return !!(this.data.quote && this.data.agreementSignature);
    if (!this.data.tierId) return false;
    const errors = scheduleErrors(this.data);
    if (Object.keys(errors).length) {
      this.showInfoErrors(errors);
      return false;
    }
    this.setData({ quoteBusy: true, quoteCurrent: false, pricingError: '' });
    try {
      let catalog = refresh || !this.catalog ? await this.loadPrices() : this.catalog;
      if (!catalog) return false;
      const { tierId, startDate, prepaidDays } = this.data;
      if (!catalog.items.some(item => item.id === tierId)) {
        this.showInfoErrors({ tierId: '原陪护项目已调整，请重新选择。' });
        return false;
      }
      const result = await request('/hospital/quote?tierId=' + encodeURIComponent(tierId)
        + '&startDate=' + encodeURIComponent(startDate) + '&prepaidDays=' + prepaidDays);
      if (result.quote?.tierId === tierId && result.quote.startDate === undefined
          && result.quote.prepaidDays === undefined) {
        throw new Error(this.data.local
          ? '暂时无法核算费用，请稍后重试。'
          : '当前暂时无法获取预付报价，请稍后重试。');
      }
      if (result.quote?.revision !== catalog.revision || result.agreementVersion !== catalog.agreement.version) {
        catalog = await this.loadPrices();
        if (!catalog) return false;
      }
      if (this.formDestroyed) return false;
      if (result.quote?.tierId !== tierId || result.quote.startDate !== startDate || result.quote.prepaidDays !== prepaidDays) {
        throw new Error('预付报价与所选日期或天数不一致，请再点一次下一步。');
      }
      if (result.quote.revision !== catalog.revision
          || !result.agreementVersion || result.agreementVersion !== catalog.agreement.version) {
        throw new Error('价格或协议刚刚更新，请重新获取。');
      }
      const quote = displayQuote(result.quote);
      const agreement = catalog.agreement;
      const previous = this.data.quote;
      const changed = previous && (previous.revision !== quote.revision || previous.totalCents !== quote.totalCents
        || previous.startDate !== quote.startDate || previous.prepaidDays !== quote.prepaidDays
        || this.data.agreement?.version !== agreement.version);
      if (changed) this.clearSignature();
      updateDraft('hospital', { quote, agreement });
      this.setData({ quote, agreement, quoteCurrent: true, pricingError: changed ? '价格或协议已更新，请重新核对和签名。' : '' });
      return true;
    } catch (error) {
      if (!this.formDestroyed) {
        if (error.code === 'HOSPITAL_SCHEDULE_INVALID' && error.fields) this.showInfoErrors(error.fields);
        else this.setData({ pricingError: error.message || '获取价格失败，请重试。' });
      }
      return false;
    } finally {
      if (!this.formDestroyed) this.setData({ quoteBusy: false });
    }
  },

  retryQuote() { return this.loadQuote(true); },

  toggleNoBed() {
    if (this.data.paymentBusy || this.data.submissionPending) return;
    const noBed = !this.data.values.noBed;
    this.updateField('noBed', noBed);
    this.setData({ bedField: { ...bedField, disabled: noBed } });
  },

  onInput(event) {
    const name = event.currentTarget.dataset.field;
    if (inputs.includes(name)) return this.updateField(name, event.detail.value);
  },

  chooseOption(event) {
    const { field, value } = event.currentTarget.dataset;
    if (field === 'gender' && genderField.options.includes(value)
      || field === 'selfCare' && careLevels.includes(value)) this.updateField(field, value);
  },

  updateField(name, rawValue) {
    if (this.data.paymentBusy || this.data.submissionPending || (name === 'bed' && this.data.values.noBed)) {
      return this.data.values[name];
    }
    const value = inputValue(name, rawValue);
    if (this.data.agreementSignature && value !== this.data.values[name]) this.clearSignature();
    const values = { ...this.data.values, [name]: value };
    const errors = { ...this.data.errors };
    if (name === 'noBed' && value) delete errors.bed;
    if (errors[name]) {
      const error = infoErrors(values, this.data.departments)[name];
      if (error) errors[name] = error;
      else delete errors[name];
    }
    updateDraft('hospital', { values });
    this.setData({ values, errors,
      noteCount: name === 'note' ? Array.from(value).length : this.data.noteCount });
    return value;
  },

  onFocus(event) { this.setData({ activeName: event.currentTarget.dataset.field }); },
  onBlur(event) {
    const name = event.currentTarget.dataset.field;
    const update = {};
    if (this.data.activeName === name) update.activeName = '';
    if (this.data.focusName === name) update.focusName = '';
    if (name !== 'phone' && typeof this.data.values[name] === 'string' && this.data.values[name]) {
      const errors = { ...this.data.errors };
      const error = infoErrors(this.data.values, this.data.departments)[name];
      if (error) errors[name] = error;
      else delete errors[name];
      update.errors = errors;
    }
    this.setData(update);
  },

  focusError() {
    const fields = this.data.step === 1 ? displayOrder : ['consent'];
    const name = fields.find(field => this.data.errors[field]);
    focusFormField(this, name, inputs.includes(name));
  },

  showInfoErrors(errors) {
    updateDraft('hospital', { step: 1 });
    this.setData({
      step: 1, paymentOpen: false, paymentBusy: false, paymentStage: '', errors
    }, () => this.focusError());
  },

  async next() {
    if (this.data.quoteBusy) return;
    const errors = { ...infoErrors(this.data.values, this.data.departments), ...scheduleErrors(this.data) };
    if (!this.data.tierId) errors.tierId = '请选择陪护项目';
    if (Object.keys(errors).length) {
      this.showInfoErrors(errors);
      return;
    }
    if (!await this.loadQuote()) return;
    updateDraft('hospital', { step: 2 });
    this.setData({ step: 2, errors: {}, focusName: '', activeName: '' },
      () => scrollPage(this, { scrollTop: 0, duration: 0 }));
  },

  toggleReview() {
    const additionalOpen = !this.data.additionalOpen;
    updateDraft('hospital', { additionalOpen });
    this.setData({ additionalOpen });
  },
  openConsent() {
    if (this.data.agreement && this.data.quoteCurrent && !this.data.quoteBusy) this.setData({ consentOpen: true });
  },
  closeConsent() { this.setData({ consentOpen: false }); },
  rejectConsent() {
    if (!this.data.submissionPending) this.clearSignature();
    this.closeConsent();
  },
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
  async pay() {
    if (this.data.paymentBusy || this.data.quoteBusy || !this.data.quoteCurrent || !this.data.quote) return;
    const errors = infoErrors(this.data.values, this.data.departments);
    if (Object.keys(errors).length) {
      this.showInfoErrors(errors);
      return;
    }
    if (!this.checkSignatureIdentity()) return;
    if ((this.data.demoTransactions || this.data.onlineOrdering) && !this.data.agreementSignature) {
      this.setData({ errors: { consent: '请阅读服务知情同意书并签名' } }, () => this.focusError());
      return;
    }
    const { department, noBed, bed } = this.data.values;
    const payment = {
      paymentOpen: true, paymentError: this.data.submissionPending ? pendingMessage : '',
      paymentLocation: department + ' · ' + (noBed ? '暂未分配床位' : bed + ' 床')
    };
    this.setData(payment);
  },
  closePayment() {
    if (!this.data.paymentBusy) this.setData({ paymentOpen: false });
  },

  async submitOnlinePayment() {
    if (!this.data.onlineOrdering || this.data.paymentBusy) return;
    if (!this.data.onlinePending && (!this.data.paymentOpen || !this.data.quoteCurrent
        || !this.data.agreementSignature || !this.checkSignatureIdentity())) return;
    const errors = { ...infoErrors(this.data.values, this.data.departments), ...scheduleErrors(this.data) };
    if (!this.data.onlinePending && Object.keys(errors).length) {
      this.showInfoErrors(errors);
      return;
    }
    const { department, bed, noBed, gender } = this.data.values;
    const { patient, selfCare, contact, phone, note } = normalize(this.data.values);
    const { quote, agreement, agreementSignature: signature } = this.data;
    const values = this.data.onlinePending ? undefined : {
      department, bed: noBed ? '' : bed, noBed, patient, selfCare, contact, phone, gender, note,
      consent: true, tierId: quote.tierId, priceRevision: quote.revision, agreementVersion: agreement.version,
      startDate: quote.startDate, prepaidDays: quote.prepaidDays, signature
    };
    this.setData({ paymentBusy: true, paymentError: '', paymentStage: 'authorizing' });
    let identity;
    try {
      const saved = await authorizePatientForSubmission();
      if (!this.formVisible) return;
      identity = saved.identity;
      if (values && identity !== this.data.signatureIdentity && !this.checkSignatureIdentity()) return;
      this.setData({ paymentStage: 'submitting' });
      const order = await payHospital({
        identity, values,
        onStage: paymentStage => { if (!this.formDestroyed) this.setData({ paymentStage }); }
      });
      if (!this.formVisible || get('patient')?.identity !== identity) return;
      clearHospitalPayment(identity);
      clearDraft('hospital');
      selectOrderService('all');
      this.setData({ paymentOpen: false, onlinePending: false });
      openOrderResult({ order, receivedAt: Date.now() }, saved);
    } catch (error) {
      if (!this.formVisible) return;
      if (error.status === 409 && ['HOSPITAL_PRICE_CHANGED', 'HOSPITAL_AGREEMENT_CHANGED'].includes(error.code)) {
        clearHospitalPayment(identity);
        this.clearSignature();
        this.setData({ paymentOpen: false, onlinePending: false, quoteCurrent: false });
        await this.loadQuote(true);
      }
      this.setData({
        onlinePending: !!pendingHospitalPayment(identity || get('patient')?.identity),
        paymentError: error.message || '微信付款暂时无法完成，请重试。'
      });
    } finally {
      if (!this.formDestroyed) this.setData({ paymentBusy: false, paymentStage: '' });
    }
  },

  async submitDemoPayment() {
    if (!this.data.demoTransactions || !environment().local || !this.data.paymentOpen || this.data.paymentBusy
        || !this.data.quoteCurrent || !this.data.quote || !this.data.agreement || !this.data.agreementSignature) return;
    if (!this.syncPendingSubmission()) return;
    const errors = { ...infoErrors(this.data.values, this.data.departments), ...scheduleErrors(this.data) };
    if (Object.keys(errors).length) {
      this.showInfoErrors(errors);
      return;
    }
    const current = get('patient');
    const identity = current?.identity || this.paymentIdentity;
    const { department, bed, noBed, gender } = this.data.values;
    const { patient, selfCare, contact, phone, note } = normalize(this.data.values);
    const { quote, agreement, agreementSignature: signature } = this.data;
    const values = {
      department, bed: noBed ? '' : bed, noBed, patient, selfCare, gender, contact, phone, note,
      consent: true, tierId: quote.tierId, priceRevision: quote.revision, agreementVersion: agreement.version, signature,
      ...(quote.startDate ? { startDate: quote.startDate, prepaidDays: quote.prepaidDays } : {})
    };
    this.setData({ paymentBusy: true, paymentStage: current ? 'submitting' : 'authorizing', paymentError: '' });
    try {
      const saved = await authorizePatientForSubmission(identity);
      if (!this.formVisible) return;
      if (saved.identity !== this.data.signatureIdentity) {
        this.syncPendingSubmission();
        return;
      }
      this.paymentIdentity = saved.identity;
      const receipt = await submitAppointment({
        type: 'hospital', path: '/demo/patient/hospital-orders', identity: saved.identity, values,
        onStage: paymentStage => { if (this.formVisible) this.setData({ paymentStage }); }
      });
      if (!this.formVisible) return;
      if (get('patient')?.identity !== saved.identity) {
        this.syncPendingSubmission();
        return;
      }
      clearDraft('hospital');
      selectOrderService('all');
      this.setData({ paymentOpen: false });
      openOrderResult(receipt, saved);
    } catch (error) {
      if (!this.formVisible) return;
      if (error.status === 409 && ['HOSPITAL_PRICE_CHANGED', 'HOSPITAL_AGREEMENT_CHANGED'].includes(error.code)) {
        this.clearSignature();
        const reset = { quote: null, agreement: null };
        updateDraft('hospital', reset);
        this.setData({ ...reset, quoteCurrent: false, paymentOpen: false, submissionPending: false, paymentBusy: false });
        const refreshed = await this.loadQuote(true);
        if (refreshed && !this.formDestroyed) {
          this.setData({ pricingError: '价格或协议已更新，请重新核对和签名。' });
        }
        return;
      }
      if (error.status === 422 && error.code === 'HOSPITAL_SIGNATURE_REQUIRED') {
        this.clearSignature();
        this.setData({ paymentOpen: false, errors: { consent: error.message || '请重新手写签名。' } }, () => this.focusError());
        return;
      }
      const fields = error.fields || {};
      const infoFields = Object.fromEntries(displayOrder.filter(name => fields[name]).map(name => [name, fields[name]]));
      if (Object.keys(infoFields).length) {
        this.showInfoErrors(infoFields);
        return;
      }
      this.setData({
        submissionPending: pendingSubmission('hospital', this.paymentIdentity || identity),
        paymentError: error.message || '订单确认失败，请重试。'
      });
    } finally {
      if (!this.formDestroyed) this.setData({ paymentBusy: false, paymentStage: '' });
    }
  },
});
