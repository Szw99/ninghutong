const { authenticated } = require('./session');
const { readSubmission, saveSubmission, saveOrderResult, takeOrderResult } = require('./patient-state');
const { scrollPage } = require('./page-scroll');

const careLevels = ['自理', '半自理', '不能自理'];

const groups = [
  { title: '被照护人信息', icon: 'user', fields: [
    { name: 'patient', label: '姓名或称呼', placeholder: '请输入姓名或称呼', required: true },
    { name: 'selfCare', label: '自理程度', type: 'choice', options: careLevels, required: true }
  ] },
  { title: '服务地址', icon: 'pin', fields: [
    { name: 'address', label: '详细地址', placeholder: '请输入服务地址', required: true },
    { name: 'floor', label: '楼层 / 房号', placeholder: '例如 3 号楼 2 单元' }
  ] },
  { title: '联系方式', icon: 'phone', fields: [
    { name: 'contact', label: '联系人', placeholder: '请输入联系人姓名', required: true },
    { name: 'phone', label: '联系电话', placeholder: '请输入11位手机号', type: 'tel', required: true }
  ] },
  { title: '备注说明', icon: 'clipboard', fields: [
    { name: 'note', label: '补充备注', placeholder: '如有特殊需求，请填写', type: 'textarea' }
  ] }
];

const fieldNames = groups.flatMap(group => group.fields.map(field => field.name));
const limits = { patient: 100, selfCare: 100, address: 100, floor: 100, contact: 100, phone: 11, bed: 100, note: 200 };
const requiredMessages = {
  patient: '请填写被照护人姓名或称呼。',
  selfCare: '请选择自理程度。',
  address: '请填写详细服务地址。',
  contact: '请填写联系人姓名。',
  phone: '请填写联系电话。'
};

function normalize(form) {
  return Object.fromEntries(fieldNames.map(name => [name, (form[name] || '').trim()]));
}

function inputValue(name, value) {
  if (typeof value !== 'string' || !Object.hasOwn(limits, name)) return value;
  if (name === 'phone' || name === 'bed') {
    return value.replace(/[０-９]/g, digit => String.fromCharCode(digit.charCodeAt(0) - 65248))
      .replace(/[^0-9]/g, '').slice(0, limits[name]);
  }
  return Array.from(value).slice(0, limits[name]).join('');
}

function validate(values) {
  const errors = {};
  for (const name of fieldNames) {
    const value = values[name];
    if (!value && requiredMessages[name]) errors[name] = requiredMessages[name];
    else if (Array.from(value).length > limits[name]) errors[name] = '请控制在 ' + limits[name] + ' 个字符以内。';
  }
  if (values.selfCare && !careLevels.includes(values.selfCare)) errors.selfCare = '请选择正确的自理程度。';
  const phone = values.phone;
  if (phone && !/^[0-9]{11}$/.test(phone)) {
    errors.phone = '请填写11位手机号。';
  }
  return errors;
}

function fieldsFromError(fields) {
  const result = {};
  for (const name of fieldNames) {
    if (typeof fields[name] === 'string' && fields[name]) result[name] = fields[name];
  }
  return result;
}

function requestKey() {
  return 'home-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

function focusFormField(page, name, opensKeyboard) {
  if (!name || page.formVisible === false) return;
  const request = {};
  page.errorFocus = request;
  page.setData({ focusName: '' }, () => {
    const scroll = () => {
      if (page.formVisible === false || page.errorFocus !== request) return;
      scrollPage(page, {
        selector: '#field-' + name,
        offsetTop: -12,
        duration: 0,
        complete() {
          if (opensKeyboard && page.formVisible !== false && page.errorFocus === request && page.data.errors[name]) {
            page.setData({ focusName: name });
          }
        }
      });
    };
    if (page.data.activeName && wx.hideKeyboard) wx.hideKeyboard({ complete: scroll });
    else scroll();
  });
}

const pendingMessage = '提交结果待确认，资料已保留。重试时会先查询本次结果。';

function pendingSubmission(type, identity) {
  const intent = readSubmission(type, identity);
  return Boolean(intent?.unconfirmed || intent?.receipt || intent?.promise);
}

function resultPending() {
  return { code: 'ORDER_RESULT_PENDING', message: pendingMessage };
}

function confirmedOrder(response) {
  const order = response?.order;
  return typeof order?.id === 'string' && order.id ? order : null;
}

function uncertainResponse(error) {
  return ['NETWORK', 'TIMEOUT', 'RESPONSE'].includes(error.code) || error.status === 408 || error.status >= 500;
}

function submitAppointment({ type, identity, path, values, onStage }) {
  const fingerprint = JSON.stringify(values);
  let intent = readSubmission(type, identity);
  if (intent?.receipt) return Promise.resolve(intent.receipt);
  if (intent?.promise) return intent.promise;
  if (!intent || (!intent.unconfirmed && intent.fingerprint !== fingerprint)) {
    intent = { fingerprint, key: requestKey() };
    saveSubmission(type, identity, intent);
  }

  async function lookup() {
    onStage('checking');
    try {
      const response = await authenticated('patient', '/patient/orders/by-request?requestKey=' + encodeURIComponent(intent.key), {
        expectedIdentity: identity
      });
      const order = confirmedOrder(response);
      if (!order) throw resultPending();
      return order;
    } catch (error) {
      if (error.status === 404) return null;
      if (error.code === 'ACCOUNT_CHANGED') throw error;
      throw resultPending();
    }
  }

  async function submit() {
    if (intent.unconfirmed) {
      const existing = await lookup();
      if (existing) return existing;
      if (intent.fingerprint !== fingerprint) throw resultPending();
    }
    onStage('submitting');
    try {
      const response = await authenticated('patient', path, {
        method: 'POST', data: values, key: intent.key, expectedIdentity: identity
      });
      const order = confirmedOrder(response);
      if (!order) throw { code: 'RESPONSE' };
      return order;
    } catch (error) {
      if (!uncertainResponse(error)) {
        if (type === 'hospital' && error.status === 409
            && ['HOSPITAL_PRICE_CHANGED', 'HOSPITAL_AGREEMENT_CHANGED'].includes(error.code)) {
          // 已查不到本次提交，重试也被明确拒绝。重新确认后才能使用新请求号。
          intent.unconfirmed = false;
        }
        throw error;
      }
      intent.unconfirmed = true;
      const existing = await lookup();
      if (existing) return existing;
      throw resultPending();
    }
  }

  intent.promise = submit().then(order => {
    const receipt = { order, receivedAt: Date.now() };
    intent.receipt = receipt;
    intent.unconfirmed = false;
    return receipt;
  }).finally(() => { intent.promise = null; });
  return intent.promise;
}

function openOrderResult(receipt, session) {
  saveOrderResult(receipt, session);
  const { id } = receipt.order;
  wx.redirectTo({
    url: '/pages/result/index?id=' + encodeURIComponent(id),
    fail: () => {
      takeOrderResult(id, session);
      wx.reLaunch({ url: '/pages/orders/index' });
    }
  });
}

module.exports = {
  groups, fieldNames, careLevels, limits, inputValue, normalize, validate, fieldsFromError,
  focusFormField, pendingMessage, pendingSubmission, submitAppointment, openOrderResult, requestKey
};

