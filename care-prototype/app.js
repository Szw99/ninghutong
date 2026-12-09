'use strict';

const $ = (selector, scope = document) => scope.querySelector(selector);
const all = (selector, scope = document) => [...scope.querySelectorAll(selector)];
const home = $('[data-home-screen]');
const mount = $('[data-screen]');
const userNav = $('[data-user-nav]');
const hospitalName = '平煤集团总医院';

const services = { hospital: '医院陪护', 'home-care': '居家陪护' };
const departmentOptions = ['内科病区（示例）', '外科病区（示例）', '康复病区（示例）'];
const careOptions = ['能自理', '部分自理', '需要全程协助'];
const sexOptions = ['不限', '男护工', '女护工'];
const drafts = { hospital: {}, 'home-care': {} };
const bookingSteps = { hospital: 1, 'home-care': 1 };
const orders = [];
const formatTime = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Shanghai'
});
let current = 'home';
let mode = 'user';
let paymentDraft = null;
let selectedOrder = null;
let popupInvoker = null;

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const safe = value => String(value ?? '').replace(/[&<>"']/g, char => escapes[char]);

function title(heading, description = '', back = 'home', backLabel = '返回') {
  const nav = back ? '<button class="text-button screen-back" type="button" data-go="' + back +
    '" aria-label="' + safe(backLabel) + '"><span aria-hidden="true">‹</span> ' + safe(backLabel) + '</button>' : '';
  return '<header class="screen-head">' + nav + '<h1 tabindex="-1" data-screen-title>' + safe(heading) +
    '</h1>' + (description ? '<p>' + safe(description) + '</p>' : '') + '</header>';
}

function button(label, route, kind = 'secondary') {
  return '<button class="' + kind + '" type="button" data-go="' + route + '">' + safe(label) + '</button>';
}

function errorFor(name) {
  return '<p class="field-error" id="error-' + name + '" data-field-error="' + name + '" hidden></p>';
}

function textField(draft, name, label, options = {}) {
  const { placeholder = '', optional = false, type = 'text', maxlength = 40, multiline = false } = options;
  const id = 'field-' + name;
  const value = safe(draft[name]);
  const labelMarkup = '<label for="' + id + '" class="field-label">' + safe(label) +
    (optional ? ' <span class="field-hint">选填</span>' : '') + '</label>';
  const shared = ' id="' + id + '" name="' + name + '" aria-describedby="error-' + name +
    '" placeholder="' + safe(placeholder) + '" maxlength="' + maxlength + '"' + (optional ? '' : ' required');
  const input = multiline
    ? '<textarea' + shared + ' rows="3">' + value + '</textarea>'
    : '<input type="' + type + '"' + shared + ' value="' + value + '"' +
      (type === 'tel' ? ' inputmode="tel" autocomplete="tel"' : '') + '>';
  return '<div class="form-field">' + labelMarkup + input + errorFor(name) + '</div>';
}

function choices(draft, name, label, options) {
  const value = draft[name] || '';
  const buttons = options.map(option => '<button type="button" data-choice-value="' + safe(option) +
    '" aria-pressed="' + (option === value) + '">' + safe(option) + '</button>').join('');
  return '<div class="form-field"><span class="field-label" id="label-' + name + '">' + safe(label) +
    '</span><details class="form-select" data-choice="' + name + '"><summary aria-labelledby="label-' + name +
    ' value-' + name + '" aria-describedby="error-' + name + '"><span id="value-' + name +
    '" data-choice-label>' + safe(value || '请选择') + '</span><span class="form-chevron" aria-hidden="true">⌄</span></summary>' +
    '<div class="form-options">' + buttons + '</div></details><input name="' + name +
    '" type="hidden" value="' + safe(value) + '">' + errorFor(name) + '</div>';
}

function bedField(draft) {
  const checked = Boolean(draft.noBed);
  return '<div class="form-field"><label for="field-bed" class="field-label">床位号</label>' +
    '<input id="field-bed" name="bed" value="' + safe(draft.bed) + '" placeholder="如 12 床" maxlength="24"' +
    ' aria-describedby="error-bed"' + (checked ? ' disabled' : ' required') + '>' + errorFor('bed') +
    '<label class="form-check"><input type="checkbox" name="noBed"' + (checked ? ' checked' : '') +
    '><span>暂未分配床位</span></label></div>';
}

function sexField(draft) {
  return '<fieldset class="form-field"><legend class="field-label">希望安排的护工性别</legend><div class="segment">' +
    sexOptions.map(option => '<label><input type="radio" name="sex" aria-describedby="error-sex" value="' +
      safe(option) + '"' + (option === draft.sex ? ' checked' : '') +
      ' required><span>' + safe(option) + '</span></label>').join('') + '</div>' + errorFor('sex') + '</fieldset>';
}

function consentField(draft) {
  return '<div class="form-panel agreement-panel"><label class="form-check"><input type="checkbox" name="consent"' +
    ' aria-describedby="error-consent" required' + (draft.consent ? ' checked' : '') +
    '><span>我已阅读并同意服务知情同意书</span></label>' +
    '<button type="button" class="text-button" data-go="agreement">查看服务知情同意书</button>' +
    errorFor('consent') + '</div>';
}

function formScreen(kind) {
  const draft = drafts[kind];
  const inpatient = kind === 'hospital';
  const step = bookingSteps[kind];
  const first = step === 1;
  const sectionName = first ? (inpatient ? '住院位置' : '上门地址') : '照护与联系信息';
  const place = inpatient
    ? choices(draft, 'department', '病区／科室', departmentOptions) + bedField(draft)
    : textField(draft, 'address', '服务地址', { placeholder: '小区、楼栋和门牌号', maxlength: 160 }) +
      textField(draft, 'floor', '详细楼层', { placeholder: '如 5 层', optional: true, maxlength: 24 });
  const recipient = textField(draft, 'recipient', '被照护人', { placeholder: '填写姓名或称呼' });
  const careFields = inpatient
    ? '<div class="flow-pair">' + recipient + choices(draft, 'ability', '自理程度', careOptions) + '</div>' + sexField(draft)
    : recipient;
  const note = '<details class="optional-field"' + (draft.note ? ' open' : '') +
    '><summary>添加备注<span>选填</span></summary>' +
    textField(draft, 'note', '陪护备注', { placeholder: '填写需要特别说明的事项', optional: true, multiline: true, maxlength: 240 }) +
    '</details>';
  const care = '<section class="form-panel form-group"><h2>照护信息</h2>' + careFields + note +
    '</section><section class="form-panel form-group"><h2>联系方式</h2><div class="flow-pair">' +
    textField(draft, 'contact', '联系人', { placeholder: '填写联系人姓名' }) +
    textField(draft, 'phone', '联系电话', { placeholder: '填写 11 位手机号', type: 'tel', maxlength: 11 }) +
    '</div></section>' + (inpatient ? consentField(draft) : '');
  const content = first ? '<section class="form-panel form-group"><h2>' + sectionName + '</h2>' + place + '</section>' : care;
  const description = inpatient ? '陪护人员将到患者所在病区提供服务。' : '提交后，护理公司会电话确认上门安排。';
  const action = first ? '填写照护与联系信息' : (inpatient ? '核对订单' : '提交上门预约');
  return title(services[kind], description, first ? 'home' : 'booking-back', first ? '返回首页' : '返回上一步') +
    '<form class="care-form" data-care-form="' + kind + '" data-step="' + step + '" novalidate>' +
    '<div class="booking-steps" data-step="' + step + '" aria-label="填写步骤"><span>第 ' + step +
    ' 步，共 2 步</span><strong>' + sectionName + '</strong></div>' +
    '<div class="screen-actions form-tools"><button type="button" class="secondary" data-fill-sample>填入示例</button></div>' +
    content + '<p class="form-message" role="status" data-form-message></p><div class="screen-actions booking-actions">' +
    '<button class="primary" type="submit">' + action + '</button></div></form>';
}

function fieldsFor(order, { includeRecord = false, contactFirst = false } = {}) {
  const { kind, values } = order;
  const rows = [];
  const contactRows = [['联系人', values.contact], ['联系电话', values.phone]];
  if (includeRecord) {
    rows.push(['订单编号', order.id], ['下单时间', formatTime.format(order.createdAt)]);
  }
  if (contactFirst) rows.push(...contactRows);
  rows.push(['服务类型', services[kind]], ['被照护人', values.recipient]);
  if (kind === 'hospital') {
    rows.push(['医院', hospitalName], ['病区／科室', values.department],
      ['床位号', values.noBed ? '暂未分配' : values.bed], ['自理程度', values.ability], ['护工性别偏好', values.sex]);
  } else {
    rows.push(['服务地址', values.address]);
    if (values.floor) rows.push(['详细楼层', values.floor]);
  }
  if (!contactFirst) rows.push(...contactRows);
  if (values.note) rows.push(['备注', values.note]);
  return rows;
}

function details(rows) {
  return '<dl class="details-list">' + rows.map(([key, value]) => '<div><dt>' + safe(key) +
    '</dt><dd>' + safe(value) + '</dd></div>').join('') + '</dl>';
}

function confirmation() {
  return title('核对医院陪护订单', '请核对陪护地点、被照护人和联系方式。', 'hospital', '返回修改') +
    '<section class="form-panel record-summary">' + details(fieldsFor({ kind: 'hospital', values: paymentDraft })) +
    '</section><p class="form-message">此处为模拟支付。正式金额及收费方式待确认。</p><div class="screen-actions">' +
    '<button class="primary" type="button" data-simulate-pay>模拟支付并下单</button></div>';
}

function successScreen(order) {
  const inpatient = order.kind === 'hospital';
  return title(inpatient ? '下单演示完成' : '预约已提交', '', 'home', '返回首页') +
    '<section class="feedback-panel"><h2>' + (inpatient ? '已完成模拟支付' : '等待护理公司电话联系') +
    '</h2><p>护理公司会电话联系，在线下确认并安排陪护。</p></section>' +
    '<section class="form-panel record-summary">' + details([
      ['订单编号', order.id], ['服务类型', services[order.kind]], ['下单时间', formatTime.format(order.createdAt)]
    ]) + '</section><div class="screen-actions">' + button('查看我的订单', 'orders', 'primary') + '</div>';
}

function orderList(admin) {
  const heading = admin
    ? title('管理端订单', '护理公司收到订单后，通过联系电话联系用户，并在线下安排服务。', '')
    : title('我的订单', '查看本次演示中提交的陪护订单。', 'home', '返回首页');
  if (!orders.length) {
    const action = admin ? '' : button('返回首页选择陪护', 'home', 'primary');
    return heading + '<section class="empty-state form-panel"><h2>还没有订单</h2>' +
      '<p>提交一笔演示预约后，订单记录会显示在这里。</p>' + action + '</section>';
  }
  return heading + '<div class="order-list">' + [...orders].reverse().map(order => {
    const contact = admin ? '<span>' + safe(order.values.contact) + ' · ' + safe(order.values.phone) + '</span>' : '';
    return '<button type="button" class="order-item" data-open-order="' + order.id + '">' +
      '<span><strong>' + services[order.kind] + '</strong><small>' + order.id + ' · ' +
      safe(formatTime.format(order.createdAt)) + '</small>' + contact + '</span><span aria-hidden="true">›</span></button>';
  }).join('') + '</div>';
}

function refundBlock(order, admin) {
  if (order.refund) {
    return '<section class="feedback-panel"><h2>' + (admin ? '退款申请' : '已提交退款申请') + '</h2>' +
      details([['退款原因', order.refund]]) + '</section>';
  }
  if (admin || order.kind !== 'hospital') return '';
  return '<div class="screen-actions"><button class="secondary" type="button" data-show-refund>申请退款</button></div>';
}

function detailScreen(order, admin) {
  return title(services[order.kind] + '订单详情', '', admin ? 'admin' : 'orders', admin ? '返回管理端订单' : '返回我的订单') +
    '<section class="form-panel record-summary">' + details(fieldsFor(order, { includeRecord: true, contactFirst: admin })) + '</section>' +
    (admin ? '<p class="form-message">请按订单中的联系电话联系用户，在小程序外安排服务。</p>' : '') +
    refundBlock(order, admin);
}

function storeDraft() {
  const form = $('[data-care-form]', mount);
  if (!form || form.dataset.careForm !== current) return;
  const values = Object.fromEntries(new FormData(form));
  const bed = $('input[name="bed"]', form);
  if (bed) {
    values.bed = bed.value;
    values.noBed = form.elements.namedItem('noBed').checked;
  }
  const consent = form.elements.namedItem('consent');
  if (consent) values.consent = consent.checked;
  drafts[current] = { ...drafts[current], ...values };
}

function render(next, { initial = false } = {}) {
  storeDraft();
  if (next === 'admin' || next === 'admin-detail') mode = 'admin';
  else mode = 'user';
  current = next;
  document.body.dataset.mode = mode;
  document.body.dataset.currentScreen = current;
  home.hidden = current !== 'home';
  mount.hidden = current === 'home';
  if (userNav) userNav.hidden = mode === 'admin' || !['home', 'orders'].includes(current);
  all('[data-preview-mode]').forEach(control => {
    control.setAttribute('aria-pressed', String(control.dataset.previewMode === mode));
  });
  if (userNav) {
    const tab = ['orders', 'order-detail', 'success'].includes(current) ? 'orders' : 'home';
    all('[data-go]', userNav).forEach(control => {
      if (control.dataset.go === tab) control.setAttribute('aria-current', 'page');
      else control.removeAttribute('aria-current');
    });
  }

  switch (current) {
    case 'hospital':
    case 'home-care':
      mount.innerHTML = formScreen(current);
      break;
    case 'confirm':
      mount.innerHTML = confirmation();
      break;
    case 'success':
      mount.innerHTML = successScreen(selectedOrder);
      break;
    case 'orders':
    case 'admin':
      mount.innerHTML = orderList(current === 'admin');
      break;
    case 'order-detail':
    case 'admin-detail':
      mount.innerHTML = detailScreen(selectedOrder, current === 'admin-detail');
      break;
    default:
      mount.replaceChildren();
  }

  if (!initial) {
    window.scrollTo(0, 0);
    const heading = current === 'home' ? $('h1', home) : $('[data-screen-title]', mount);
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }
}

function issueFor(name, form) {
  const control = form.elements.namedItem(name);
  if (!control) return '';
  const value = control.value.trim();
  const required = {
    department: '请选择病区或科室。',
    bed: '请填写床位号，或勾选暂未分配床位。',
    recipient: '请填写被照护人姓名或称呼。',
    ability: '请选择自理程度。',
    sex: '请选择护工性别偏好。',
    contact: '请填写联系人姓名。',
    address: '请填写上门服务地址。',
    refundReason: '请填写退款原因。'
  };
  if (name === 'consent') return control.checked ? '' : '请阅读并勾选服务知情同意书。';
  if (name === 'bed' && form.elements.namedItem('noBed').checked) return '';
  if (name === 'phone') return /^1\d{10}$/.test(value) ? '' : '请填写有效的 11 位手机号。';
  return value ? '' : required[name] || '';
}

function controlFor(name, form) {
  return $('details[data-choice="' + name + '"] summary', form) ||
    $('[name="' + name + '"]:not([type="hidden"])', form);
}

function showFieldIssue(name, form) {
  const message = issueFor(name, form);
  const output = $('[data-field-error="' + name + '"]', form);
  if (output) {
    output.hidden = !message;
    output.textContent = message;
  }
  controlFor(name, form)?.setAttribute('aria-invalid', String(Boolean(message)));
  return message;
}

function canSubmit(form, names) {
  const invalid = names.filter(name => showFieldIssue(name, form));
  const message = $('[data-form-message]', form);
  if (message) message.textContent = invalid.length ? '请检查并补充标出的信息。' : '';
  if (invalid.length) controlFor(invalid[0], form)?.focus();
  return !invalid.length;
}

function syncBed(form, absent) {
  const field = form.elements.namedItem('bed');
  field.disabled = absent;
  field.required = !absent;
  if (absent) showFieldIssue('bed', form);
}

function pickValue(control) {
  const list = control.closest('[data-choice]');
  const field = $('[name="' + list.dataset.choice + '"]', list.closest('form'));
  field.value = control.dataset.choiceValue;
  $('[data-choice-label]', list).textContent = field.value;
  all('[data-choice-value]', list).forEach(option => {
    option.setAttribute('aria-pressed', String(option === control));
  });
  list.open = false;
  $('summary', list).focus({ preventScroll: true });
  showFieldIssue(list.dataset.choice, list.closest('form'));
}

function fillSample() {
  const inpatient = current === 'hospital';
  const old = drafts[current];
  let sample;
  if (bookingSteps[current] === 1) {
    sample = inpatient
      ? { department: departmentOptions[0], bed: old.noBed ? '' : '12' }
      : { address: '示例小区 2 栋 501 室', floor: '5 层' };
  } else {
    sample = { recipient: '王阿姨（示例）', contact: '陈女士（示例）', phone: '13800000000' };
    if (inpatient) Object.assign(sample, { ability: careOptions[1], sex: sexOptions[0] });
  }
  drafts[current] = { ...old };
  for (const [key, value] of Object.entries(sample)) {
    if (!old[key]) drafts[current][key] = value;
  }
  mount.innerHTML = formScreen(current);
  $('[data-fill-sample]', mount).focus({ preventScroll: true });
  $('[data-form-message]', mount).textContent = '已填写示例资料，可继续修改。';
}

function commitOrder(kind, values) {
  selectedOrder = {
    id: 'CP-' + String(orders.length + 1).padStart(4, '0'),
    kind,
    values,
    createdAt: new Date(),
    refund: ''
  };
  orders.push(selectedOrder);
  paymentDraft = null;
  render('success');
  drafts[kind] = {};
  bookingSteps[kind] = 1;
}

function prefillHospitalLocation(trigger) {
  if (!home.contains(trigger)) return;
  const department = $('[data-quick-ward]', home)?.value.trim();
  const bed = $('[data-quick-bed]', home)?.value.trim();
  if (departmentOptions.includes(department)) drafts.hospital.department = department;
  if (bed) {
    drafts.hospital.bed = bed.slice(0, 24);
    drafts.hospital.noBed = false;
  }
  if (department || bed) bookingSteps.hospital = departmentOptions.includes(department) && bed ? 2 : 1;
}

const popupContent = {
  contact: ['联系护理公司', '公司电话号码待确认。正式使用时可通过此入口一键拨打。'],
  agreement: ['服务知情同意书', '这里展示阅读并确认同意书的操作。正式服务内容、收费和退款约定，由护理公司确认后提供。']
};

let popup = $('#info-dialog');
if (!popup) {
  popup = document.createElement('dialog');
  popup.id = 'info-dialog';
  popup.className = 'info-dialog';
  popup.setAttribute('aria-labelledby', 'prototype-info-title');
  popup.innerHTML = '<div class="info-dialog-body"><h2 id="prototype-info-title" data-info-title></h2>' +
    '<p data-info-body></p><button class="primary" type="button" data-dialog-close>知道了</button></div>';
  document.body.append(popup);
}

function showInfo(name, trigger) {
  const [heading, description] = popupContent[name];
  const headingElement = $('[data-info-title], h2', popup);
  const bodyElement = $('[data-info-body], p', popup);
  if (headingElement) headingElement.textContent = heading;
  if (bodyElement) bodyElement.textContent = description;
  popupInvoker = trigger;
  if (!popup.open) popup.showModal();
}

popup.addEventListener('close', () => popupInvoker?.focus({ preventScroll: true }));

const refundDialog = document.createElement('dialog');
refundDialog.id = 'refund-dialog';
refundDialog.className = 'dialog refund-dialog';
refundDialog.setAttribute('aria-labelledby', 'refund-dialog-title');
refundDialog.setAttribute('aria-describedby', 'refund-dialog-context');
refundDialog.innerHTML = '<div class="dialog-inner"><header class="dialog-head">' +
  '<h2 id="refund-dialog-title" tabindex="-1">申请退款</h2>' +
  '<button type="button" class="icon-button" data-dialog-close aria-label="关闭退款申请">×</button></header>' +
  '<p class="refund-context" id="refund-dialog-context"></p>' +
  '<form class="dialog-body form-group" data-refund-form novalidate>' +
  textField({}, 'refundReason', '退款原因', { placeholder: '例如需要调整陪护安排', multiline: true, maxlength: 240 }) +
  '<div class="screen-actions"><button class="secondary" type="button" data-dialog-close>取消</button>' +
  '<button class="primary" type="submit">提交退款申请</button></div></form></div>';
document.body.append(refundDialog);
const refundForm = $('[data-refund-form]', refundDialog);
let refundTarget = null;
let refundInvoker = null;

function showRefund(trigger) {
  if (mode !== 'user' || selectedOrder?.kind !== 'hospital' || selectedOrder.refund) return;
  if (refundTarget !== selectedOrder) refundForm.reset();
  refundTarget = selectedOrder;
  refundInvoker = trigger;
  $('#refund-dialog-context', refundDialog).textContent = '医院陪护 · ' + refundTarget.id;
  $('[data-field-error="refundReason"]', refundForm).hidden = true;
  controlFor('refundReason', refundForm).removeAttribute('aria-invalid');
  refundDialog.showModal();
  $('#refund-dialog-title', refundDialog).focus({ preventScroll: true });
}

refundDialog.addEventListener('close', () => {
  if (refundInvoker?.isConnected) refundInvoker.focus({ preventScroll: true });
});
refundForm.addEventListener('input', event => {
  if (event.target.getAttribute('aria-invalid') === 'true') showFieldIssue('refundReason', refundForm);
});
refundForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!refundTarget || refundTarget.refund || !canSubmit(refundForm, ['refundReason'])) return;
  refundTarget.refund = refundForm.elements.namedItem('refundReason').value.trim();
  refundTarget = null;
  refundDialog.close();
  render('order-detail');
});

document.addEventListener('click', event => {
  const control = event.target.closest('button, a, summary');
  all('details[data-choice][open]', mount).forEach(item => {
    if (!item.contains(event.target)) item.open = false;
  });
  if (!control) return;

  if (control.hasAttribute('data-dialog-close')) {
    control.closest('dialog')?.close();
  } else if (control.dataset.previewMode) {
    render(control.dataset.previewMode === 'admin' ? 'admin' : 'home');
  } else if (control.dataset.go) {
    event.preventDefault();
    const next = control.dataset.go;
    if (Object.hasOwn(popupContent, next)) showInfo(next, control);
    else if (next === 'booking-back') {
      bookingSteps[current] = 1;
      render(current);
    } else {
      if (next === 'hospital') prefillHospitalLocation(control);
      render(next);
    }
  } else if (control.hasAttribute('data-fill-sample')) {
    storeDraft();
    fillSample();
  } else if (control.dataset.choiceValue) {
    pickValue(control);
  } else if (control.hasAttribute('data-simulate-pay') && paymentDraft) {
    commitOrder('hospital', paymentDraft);
  } else if (control.dataset.openOrder) {
    selectedOrder = orders.find(order => order.id === control.dataset.openOrder);
    if (selectedOrder) render(mode === 'admin' ? 'admin-detail' : 'order-detail');
  } else if (control.hasAttribute('data-show-refund')) {
    showRefund(control);
  }
});

mount.addEventListener('change', event => {
  const field = event.target;
  const form = field.form;
  if (!form || !field.name) return;
  if (field.name === 'noBed') syncBed(form, field.checked);
  else if (controlFor(field.name, form)?.getAttribute('aria-invalid') === 'true') {
    showFieldIssue(field.name, form);
  }
});

mount.addEventListener('input', event => {
  const field = event.target;
  if (field.form && field.getAttribute('aria-invalid') === 'true') showFieldIssue(field.name, field.form);
});

mount.addEventListener('keydown', event => {
  const list = event.target.closest('details[data-choice]');
  if (!list) return;
  const summary = $('summary', list);
  if (event.key === 'Escape' && list.open) {
    event.preventDefault();
    list.open = false;
    summary.focus({ preventScroll: true });
    return;
  }
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
  event.preventDefault();
  const options = all('[data-choice-value]', list);
  const movement = event.key === 'ArrowUp' ? -1 : 1;
  const currentOption = options.indexOf(document.activeElement);
  const index = currentOption < 0 ? (movement < 0 ? options.length - 1 : 0)
    : (currentOption + movement + options.length) % options.length;
  list.open = true;
  options[index]?.focus();
});

mount.addEventListener('submit', event => {
  const form = event.target;
  event.preventDefault();
  const kind = form.dataset.careForm;
  const first = bookingSteps[kind] === 1;
  const required = {
    hospital: [['department', 'bed'], ['recipient', 'ability', 'sex', 'contact', 'phone', 'consent']],
    'home-care': [['address'], ['recipient', 'contact', 'phone']]
  };
  const names = required[kind][first ? 0 : 1];
  if (!canSubmit(form, names)) return;
  if (first) {
    bookingSteps[kind] = 2;
    render(kind);
    return;
  }
  storeDraft();
  const values = { ...drafts[kind] };
  for (const key of Object.keys(values)) {
    if (typeof values[key] === 'string') values[key] = values[key].trim();
  }
  if (kind === 'hospital') {
    paymentDraft = values;
    render('confirm');
  } else {
    commitOrder(kind, values);
  }
});

render('home', { initial: true });

