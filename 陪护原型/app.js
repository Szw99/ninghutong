'use strict';

const paths = {
  handheart: '<path d="M19.5 12.3 22 9.8a3.4 3.4 0 0 0-4.8-4.8l-.7.7-.7-.7a3.4 3.4 0 0 0-4.8 0"/><path d="m2 14 3-3h3l3 2h3a2 2 0 0 1 0 4h-4m-8-3 4 6h8l7-6a1.8 1.8 0 0 0-2.4-2.6l-2.7 2.2"/>',
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 21v-6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v6"/>',
  hospital: '<path d="M3 21h18M5 21V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v14M10 21v-5h4v5M9 10h6m-3-3v6"/>',
  bed: '<path d="M3 6v13m18 0V12a2 2 0 0 0-2-2h-7v6M3 16h18"/><circle cx="7.5" cy="11.5" r="1.8"/>',
  building: '<path d="M3 21h18M6 21V3h12v18M10 7h.01M14 7h.01M10 11h.01M14 11h.01M10 15h.01M14 15h.01"/>',
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 18 18 0 0 1-7.9-2.8 18 18 0 0 1-5.5-5.5 18 18 0 0 1-2.8-8A2 2 0 0 1 5.6 3h3a2 2 0 0 1 2 1.7l.5 2.8a2 2 0 0 1-.6 2.1l-1.3 1.3a14 14 0 0 0 5.5 5.5l1.3-1.3a2 2 0 0 1 2.1-.6l2.8.5a2 2 0 0 1 1.1 1.9z" transform="translate(-1 -1)"/>',
  clipboard: '<rect x="5" y="5" width="14" height="16" rx="2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6m-6 4h6"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  shield: '<path d="M12 22s7-3 7-9V5l-7-3-7 3v8c0 6 7 9 7 9z"/><path d="m9 12 2 2 4-4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  user: '<circle cx="12" cy="8" r="3"/><path d="M5 21v-2a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v2"/>',
  calendar: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M8 3v4m8-4v4"/>',
  pin: '<path d="M20 10c0 5-8 11-8 11s-8-6-8-11a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  filter: '<path d="M4 7h16M7 12h10m-7 5h4"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  layout: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  mobile: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 17h2"/>',
  inbox: '<path d="m4 5-2 9v5h20v-5l-2-9zM2 14h6l2 3h4l2-3h6"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
  card: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18m-14 5h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>'
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? ''}</svg>`;
}

const workspace = document.querySelector('#workspace');
const demoLayout = document.querySelector('#demo-layout');
const miniHeader = document.querySelector('#mini-header');
const content = document.querySelector('#mini-content');
const bookingDock = document.querySelector('#booking-dock');
const miniNav = document.querySelector('#mini-nav');
const desktopAdmin = document.querySelector('#desktop-admin');
const dialog = document.querySelector('#dialog');
const live = document.querySelector('#live');
const typeLabels = { hospital: '医院陪护', home: '居家陪护' };
const statusLabels = { paid: '已付款', reserved: '预约已提交', refundRequested: '退款申请中', refunded: '已退款', submitted: '订单已提交' };
const amount = 200;
const companyPhone = '';
const storeKey = 'pingmei-care-prototype-v1';
const desktopSessionKey = 'pingmei-admin-demo-session';
const demoAdmin = { username: 'admin', password: 'demo1234' };
const hospitalOptions = ['内科病区', '外科病区', '骨科病区', '神经内科病区'];
const bedNumberPattern = /^[0-9]+$/;
const abilities = ['生活可自理', '部分需要协助', '大部分需要协助'];
const state = { mode: 'patient', route: 'start', orderId: '', orderFilter: 'all', drafts: {}, steps: {}, busy: false };
let desktopSignedIn = false;
try {
  desktopSignedIn = sessionStorage.getItem(desktopSessionKey) === demoAdmin.username;
} catch {
  // File previews with storage disabled still support login until the page reloads.
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function sampleOrder(index, type, patient, contact, status, location, createdAt) {
  return {
    id: `PH20261203${String(index).padStart(3, '0')}`, type, patient, contact, createdAt,
    phone: '00000000000', payment: type === 'home' ? 'offline' : status === 'refunded' ? 'refunded' : 'paid',
    amount: type === 'hospital' ? amount : 0, selfCare: type === 'hospital' ? abilities[1] : '', gender: type === 'hospital' ? '女护工' : '',
    floor: '', note: '', owned: index >= 7 || status === 'refunded',
    ...(type === 'hospital' ? { department: location, bed: '12' } : { address: location }),
    ...(status ? { status } : {})
  };
}

const samples = [
  sampleOrder(8, 'hospital', '李阿姨', '小李', '', '骨科病区', '2026-12-03T14:26:00+08:00'),
  sampleOrder(7, 'home', '陈先生', '小陈', '', '示例路 12 号 2 单元', '2026-12-03T13:10:00+08:00'),
  sampleOrder(6, 'hospital', '张先生', '小张', '', '内科病区', '2026-12-03T12:48:00+08:00'),
  sampleOrder(5, 'home', '王阿姨', '小王', '', '示例路 35 号 1 单元', '2026-12-03T11:32:00+08:00'),
  sampleOrder(4, 'hospital', '赵先生', '小赵', 'refundRequested', '外科病区', '2026-12-03T10:25:00+08:00'),
  sampleOrder(3, 'home', '周阿姨', '小周', '', '示例街 6 号 2 单元', '2026-12-03T09:41:00+08:00'),
  sampleOrder(2, 'hospital', '徐先生', '小徐', 'refunded', '骨科病区', '2026-12-03T09:15:00+08:00'),
  sampleOrder(1, 'home', '孙阿姨', '小孙', '', '示例街 19 号 3 单元', '2026-12-03T08:50:00+08:00')
];
samples[4].refundReason = '误下单，演示退款申请。';

function loadOrders() {
  try {
    const stored = JSON.parse(localStorage.getItem(storeKey));
    if (Array.isArray(stored)) return stored.map(({ contacted, ...order }) => {
      if (order.status === 'waiting' || order.status === 'contacted') delete order.status;
      return order;
    });
  } catch {
    // Local storage may be unavailable when the prototype is opened as a file.
  }
  return samples;
}

let orders = loadOrders();

function persist() {
  try {
    localStorage.setItem(storeKey, JSON.stringify(orders));
  } catch {
    // All three views still share the same in-memory data.
  }
}

function updateOrder(id, patch) {
  orders = orders.map(order => order.id === id ? { ...order, ...patch } : order);
  persist();
}

function formatDate(date) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone: 'Asia/Shanghai', hourCycle: 'h23'
  }).format(new Date(date)).replaceAll('/', '-');
}

function orderLocation(order) {
  if (order.type === 'hospital') {
    const bed = order.noBed ? '暂未分配（演示规则，待确认）' : `${order.bed} 床`;
    return `${order.department} · ${bed}`;
  }
  return [order.address, order.floor].filter(Boolean).join(' ');
}

function orderStatus(order) {
  if (order.status === 'refunded' || order.payment === 'refunded') return 'refunded';
  if (order.status === 'refundRequested') return 'refundRequested';
  if (order.type === 'home') return 'reserved';
  return order.payment === 'paid' ? 'paid' : 'submitted';
}

function orderBadge(order) {
  const status = orderStatus(order);
  return `<span class="order-badge ${status}">${statusLabels[status]}</span>`;
}

function announce(message) {
  live.textContent = message;
}

function makeAction(go, label, className = 'button button-main') {
  return `<button class="${className}" type="button" data-go="${go}">${label}</button>`;
}

function homeMarkup() {
  const homeIcon = (name) => ({
    bed: '<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true"><path d="M7 9a3 3 0 0 0-3 3v25a3 3 0 0 0 6 0v-4h29v4a3 3 0 0 0 6 0V24a6 6 0 0 0-6-6H24v10H10V12a3 3 0 0 0-3-3Zm9 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z"/></svg>',
    house: '<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true"><path d="M3.8 22.3 22 6.4a3 3 0 0 1 4 0l18.2 15.9a2.8 2.8 0 1 1-3.7 4.2L39 25.2V39a3 3 0 0 1-3 3H28V31h-8v11h-8a3 3 0 0 1-3-3V25.2l-1.5 1.3a2.8 2.8 0 0 1-3.7-4.2Z"/></svg>',
    list: '<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true"><path d="M31 7h6a4 4 0 0 1 4 4v30a4 4 0 0 1-4 4H11a4 4 0 0 1-4-4V11a4 4 0 0 1 4-4h6a7 7 0 0 1 14 0Zm-7-1a3 3 0 0 0-3 3v1h6V9a3 3 0 0 0-3-3ZM15 19v3h18v-3H15Zm0 7v3h18v-3H15Zm0 7v3h14v-3H15Z"/></svg>',
    people: `<svg viewBox="3 2 42 44" aria-hidden="true">
      <path d="M24 3c5.9 3.7 12.7 5.7 19 6.5V23c0 10.5-7 18-19 22C12 41 5 33.5 5 23V9.5C11.3 8.7 18.1 6.7 24 3Z" fill="#4e9255"/>
      <path d="M24 3v42C12 41 5 33.5 5 23V9.5C11.3 8.7 18.1 6.7 24 3Z" fill="#63a469"/>
      <g fill="#fff">
        <circle cx="24" cy="17" r="4.3"/><circle cx="14.2" cy="21" r="3.1"/><circle cx="33.8" cy="21" r="3.1"/>
        <path d="M15.7 32v-2.1a8.3 8.3 0 0 1 16.6 0V32ZM8.9 30.4A5.4 5.4 0 0 1 16.6 25a10.3 10.3 0 0 0-2.4 5.4Zm30.2 0h-5.3a10.3 10.3 0 0 0-2.4-5.4 5.4 5.4 0 0 1 7.7 5.4Z"/>
      </g>
    </svg>`,
    award: `<svg viewBox="3 2 42 44" aria-hidden="true">
      <path d="m12 27-7 15 8.5-2.7 5.1 5.2 5-11Zm24 0 7 15-8.5-2.7-5.1 5.2-5-11Z" fill="#3e9655"/>
      <path d="M24 3c2.1 0 3.1 2 5.1 2.6 2 .7 4.1-.3 5.9 1 1.7 1.3 1.5 3.6 2.7 5.2 1.2 1.7 3.5 2.2 4.1 4.2s-1 3.7-1 5.8c0 2.2 1.7 3.8 1 5.8s-2.9 2.5-4.1 4.2c-1.2 1.6-1 3.9-2.7 5.2-1.8 1.2-3.9.3-5.9 1-2 .6-3 2.6-5.1 2.6s-3.1-2-5.1-2.6c-2-.7-4.1.2-5.9-1-1.7-1.3-1.5-3.6-2.7-5.2-1.2-1.7-3.5-2.2-4.1-4.2s1-3.6 1-5.8c0-2.1-1.6-3.8-1-5.8s2.9-2.5 4.1-4.2c1.2-1.6 1-3.9 2.7-5.2 1.8-1.3 3.9-.3 5.9-1C20.9 5 21.9 3 24 3Z" fill="#74b278" transform="translate(2.4 .7) scale(.9)"/>
      <circle cx="24" cy="20.3" r="11.7" fill="#378a4d" stroke="#d0efce" stroke-width="1.8"/>
      <path d="m24 13.4 2.1 4.4 4.9.7-3.5 3.4.8 4.9-4.3-2.3-4.3 2.3.8-4.9-3.5-3.4 4.9-.7Z" fill="#fff"/>
    </svg>`
  })[name];
  return `<div class="mini-pad home-screen">
    <section class="care-introduction hospital-cover" aria-labelledby="care-home-title">
      <div class="care-introduction-copy">
        <h1 id="care-home-title">陪护服务</h1>
        <span>专业陪护 · 贴心照护 · 安心放心</span>
      </div>
      <img src="hospital-real.png" alt="平庄矿区总医院实景照片" width="2048" height="1152" fetchpriority="high">
      <svg class="home-waves" viewBox="0 0 400 56" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="hero-wave-back" gradientUnits="userSpaceOnUse" x1="0" y1="32" x2="400" y2="8">
            <stop stop-color="#5aa66a"/><stop offset=".52" stop-color="#82bf73"/><stop offset="1" stop-color="#b3d888"/>
          </linearGradient>
          <linearGradient id="hero-wave-front" gradientUnits="userSpaceOnUse" x1="0" y1="15" x2="0" y2="52">
            <stop stop-color="#61ad72"/><stop offset=".67" stop-color="#c2e6b4"/><stop offset="1" stop-color="#f7fbf7"/>
          </linearGradient>
          <linearGradient id="hero-wave-glow" gradientUnits="userSpaceOnUse" x1="238" y1="46" x2="391" y2="12">
            <stop stop-color="#f7fbf7" stop-opacity="0"/><stop offset="1" stop-color="#def2bb" stop-opacity=".85"/>
          </linearGradient>
          <linearGradient id="hero-wave-soft-edge" gradientUnits="userSpaceOnUse" x1="0" y1="38" x2="0" y2="56">
            <stop stop-color="#f7fbf7" stop-opacity="0"/><stop offset="1" stop-color="#f7fbf7"/>
          </linearGradient>
        </defs>
        <path d="M0 27C46 7 91 4 138 15S230 39 282 33C334 27 371 13 400 0V56H0Z" fill="url(#hero-wave-back)"/>
        <path d="M0 36C51 14 96 12 146 22S238 46 289 41C336 37 373 23 400 11V56H0Z" fill="url(#hero-wave-front)"/>
        <path d="M0 36C51 14 96 12 146 22S238 46 289 41C336 37 373 23 400 11V56H0Z" fill="url(#hero-wave-glow)"/>
        <path d="M0 38H400V56H0Z" fill="url(#hero-wave-soft-edge)"/>
      </svg>
    </section>
    <ul class="home-care-team" aria-label="陪护安排">
      <li>${homeIcon('people')}<span><strong>本地专业陪护团队</strong><small>熟悉医院流程<br>服务更贴心</small></span></li>
      <li>${homeIcon('award')}<span><strong>公司统一安排护工</strong><small>资质齐全<br>服务更规范</small></span></li>
    </ul>
    <section class="service-choices" aria-label="服务办理">
      <button class="service-tile service-hospital" type="button" data-go="hospital">
        <span class="service-content">
          <span class="service-icon">${homeIcon('bed')}</span>
          <strong>医院陪护</strong>
          <span class="service-description">住院期间的专业陪护服务</span>
        </span>
        <span class="service-action"><span>去下单</span>${icon('chevron')}</span>
      </button>
      <button class="service-tile service-home" type="button" data-go="home">
        <span class="service-content">
          <span class="service-icon">${homeIcon('house')}</span>
          <strong>居家陪护</strong>
          <span class="service-description">护理员上门陪护服务</span>
        </span>
        <span class="service-action"><span>去预约</span>${icon('chevron')}</span>
      </button>
      <button class="service-tile service-orders" type="button" data-go="orders">
        <span class="service-content">
          <span class="service-icon">${homeIcon('list')}</span>
          <strong>我的订单</strong>
          <span class="service-description">查看订单、退款及服务记录</span>
        </span>
        <span class="service-action"><span>去查看</span>${icon('chevron')}</span>
      </button>
    </section>
    <div class="support-list">
      <button class="support-card hotline-card" type="button" data-go="call">
        <span class="support-symbol">${icon('phone')}</span>
        <span class="support-copy"><b>护理咨询热线</b></span>
        <span class="hotline-label">一键拨打</span>
      </button>
    </div>
    <svg class="home-footer-waves" viewBox="0 0 400 36" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="home-footer-left" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#b6ddb9"/><stop offset="1" stop-color="#e8f4df"/>
        </linearGradient>
        <linearGradient id="home-footer-right" x1="0" y1="0" x2=".95" y2="1">
          <stop stop-color="#e2f1d6"/><stop offset=".56" stop-color="#c0e3b3"/><stop offset="1" stop-color="#8ec686"/>
        </linearGradient>
      </defs>
      <path d="M0 19C72 0 124 7 183 21S269 28 322 18S376 12 400 15V36H0Z" fill="url(#home-footer-left)"/>
      <path d="M128 36C177 27 232 13 280 12S356 19 400 9V36Z" fill="#dcefd9" opacity=".82"/>
      <path d="M176 36C210 32 246 34 284 24S354 0 400 2V36Z" fill="url(#home-footer-right)"/>
    </svg>
  </div>`;
}

function inlineError(name) {
  return `<span class="field-error" id="error-${name}" hidden></span>`;
}

const requiredMark = '<span class="required-mark" aria-hidden="true">*</span>';

function textField(name, title, value, { type = 'text', hint = '', optional = false, area = false, inputMode, pattern } = {}) {
  const properties = `id="field-${name}" name="${name}" aria-describedby="error-${name}" ${optional ? '' : 'required'} placeholder="${hint}"`;
  const inputFormat = `${inputMode ? ` inputmode="${inputMode}"` : ''}${pattern ? ` pattern="${escapeText(pattern.source)}"` : ''}`;
  const input = area
    ? `<textarea ${properties} rows="3" maxlength="200">${escapeText(value)}</textarea>`
    : `<input ${properties} type="${type}"${inputFormat} maxlength="${type === 'tel' ? 25 : 100}" value="${escapeText(value)}" autocomplete="off">`;
  return `<div class="form-field" data-field="${name}">
    <label for="field-${name}">${title} ${optional ? '<span class="optional">选填</span>' : requiredMark}</label>
    ${input}${inlineError(name)}
  </div>`;
}

function departmentField(value = '') {
  return `<div class="form-field" data-field="department">
    <span id="label-department" class="field-label">病区 / 科室 ${requiredMark}</span>
    <button type="button" class="department-trigger" data-department-picker aria-haspopup="dialog" aria-controls="dialog"
      aria-expanded="false" aria-labelledby="label-department value-department" aria-describedby="error-department">
      <span id="value-department" ${value ? '' : 'class="placeholder"'}>${escapeText(value || '请选择科室')}</span>${icon('chevron')}
    </button>
    <input type="hidden" name="department" value="${escapeText(value)}">${inlineError('department')}
  </div>`;
}

function genderPicker(value) {
  return `<fieldset class="form-field gender" data-field="gender">
    <legend>希望安排的护工性别 ${requiredMark}</legend>
    <div class="choice-row">${['男护工', '女护工'].map(option =>
      `<label><input type="radio" name="gender" value="${option}" ${value === option ? 'checked' : ''} aria-describedby="error-gender"><span>${option}</span></label>`
    ).join('')}</div>${inlineError('gender')}
  </fieldset>`;
}

const bookingPlan = {
  hospital: [
    { title: '填写信息', description: '填写患者的住院位置、照护需求和联系方式。', fields: ['department', 'bed', 'patient', 'selfCare', 'gender', 'contact', 'phone'] },
    { title: '确认订单', description: '核对服务资料，阅读并同意知情同意书示例。', fields: ['consent'] }
  ],
  home: [
    { title: '居家陪护', description: '填写上门地址与联系方式，等待护理公司回电。', fields: ['patient', 'selfCare', 'address', 'contact', 'phone'] }
  ]
};

function formSectionHeading(id, title, symbol) {
  return `<h2 class="form-section-heading" id="${id}"><span class="form-section-icon">${icon(symbol)}</span>${title}</h2>`;
}

function referenceCareAbility(value) {
  return `<div class="form-field reference-ability" data-field="selfCare" role="group" aria-labelledby="reference-ability-label">
    <span class="field-label" id="reference-ability-label">自理程度 ${requiredMark}</span>
    <div class="choice-row">${['自理', '半自理', '不能自理'].map((label, index) => `
      <label><input type="radio" name="selfCare" value="${label}" ${value === label || value === abilities[index] ? 'checked' : ''} aria-describedby="error-selfCare"><span>${label}</span></label>`).join('')}
    </div>${inlineError('selfCare')}
  </div>`;
}

function referenceFormSection(id, title, symbol, fields, extra = '') {
  return `<section class="form-card reference-form-card" aria-labelledby="${id}">
    ${formSectionHeading(id, title, symbol)}
    <div class="reference-form-fields">${fields}</div>${extra}
  </section>`;
}

function reviewBooking(values) {
  return `<section class="form-card review-card reference-review-card" aria-labelledby="review-title">
    ${formSectionHeading('review-title', '服务信息', 'hospital')}
    <dl class="detail-rows reference-review-rows">
      ${detailRow('服务类型', '医院陪护')}
      ${detailRow('所在科室', values.department)}
      ${values.noBed
        ? '<div><dt>床位号</dt><dd>暂未分配<small class="reference-review-note">演示规则，待确认</small></dd></div>'
        : detailRow('床位号', values.bed)}
      ${detailRow('希望的护工性别', values.gender)}
      ${detailRow('服务天数', '待确认')}
      ${detailRow('计费标准', '待确认')}
    </dl>
    <div class="form-price reference-price"><div><b>演示支付金额</b><small>正式收费待确认</small></div><strong>¥${amount.toFixed(2)}</strong></div>
    <details class="reference-additional-review"><summary>核对被照护人与联系人 ${icon('chevron')}</summary>
      <dl class="detail-rows reference-review-rows">
        ${detailRow('被照护人', values.patient)}${detailRow('自理程度', values.selfCare)}
        ${detailRow('联系人', values.contact)}${detailRow('联系电话', values.phone)}
        ${values.note ? detailRow('补充备注', values.note) : ''}
      </dl>
    </details>
  </section>`;
}

function bookingMarkup(type) {
  const hospital = type === 'hospital';
  const values = state.drafts[type] ?? {};
  const plan = bookingPlan[type];
  const names = textField('patient', '姓名或称呼', values.patient, { hint: '请输入姓名或称呼' });
  const care = referenceCareAbility(values.selfCare);
  const contacts = `${textField('contact', '联系人', values.contact, { hint: '请输入联系人姓名' })}
    ${textField('phone', '联系电话', values.phone, { type: 'tel', hint: '请输入联系电话' })}`;
  const note = `<div class="reference-note">${textField('note', '补充备注', values.note, { area: true, optional: true, hint: '如有特殊需求，请填写' })}
    <span class="reference-note-count" data-note-count>${(values.note ?? '').length} / 200</span></div>`;
  return `<div class="mini-pad flow-screen booking-screen reference-booking ${hospital ? 'reference-hospital' : 'reference-home'}">
    <form id="care-booking" data-booking="${type}" data-step="1" novalidate>
      ${hospital ? `<ol class="booking-steps reference-steps" aria-label="办理进度">${plan.map(({ title }, index) =>
        `<li data-step-marker="${index + 1}"><span>${index + 1}</span><b>${title}</b></li>`).join('')}</ol>` : ''}
      <div class="sr-only"><h1 id="step-heading" tabindex="-1">${plan[0].title}</h1><p data-step-description>${plan[0].description}</p></div>
      <div class="error-summary" tabindex="-1" role="alert" hidden></div>
      <div data-booking-step="1">
        ${hospital ? `
          ${referenceFormSection('ward-title', '服务地点', 'hospital', `
            ${departmentField(values.department)}
            ${textField('bed', '床位号', values.bed, { hint: '请输入数字床位号', inputMode: 'numeric', pattern: bedNumberPattern })}`, `
            <label class="reference-no-bed"><input type="checkbox" name="noBed" ${values.noBed ? 'checked' : ''}><span>暂未分配床位</span><small>演示规则，待确认</small></label>`)}
          ${referenceFormSection('care-info', '被照护人信息', 'user', `${names}${care}${contacts}`)}
          ${referenceFormSection('care-needs-title', '照护需求', 'handheart', `${genderPicker(values.gender)}${note}`)}
        ` : `
        <figure class="booking-context-photo reference-home-hero">
          <img src="home-service.webp" alt="" width="1448" height="1086">
          <div><strong>护理员上门服务</strong></div>
          <figcaption>场景示意</figcaption>
        </figure>
        ${referenceFormSection('care-info', '被照护人信息', 'user', `${names}${care}`)}
        ${referenceFormSection('service-address-title', '服务地址', 'pin', `${textField('address', '详细地址', values.address, { hint: '请输入服务地址' })}
          ${textField('floor', '楼层 / 房号', values.floor, { hint: '例如 3 号楼 2 单元', optional: true })}`)}
        ${referenceFormSection('callback-contact-title', '联系方式', 'phone', contacts)}
        ${referenceFormSection('home-note-title', '备注说明', 'clipboard', note)}
        <p class="subtle-note reference-home-payment">${icon('info')} 护理公司将回电确认上门时间、服务内容及费用，费用线下办理。</p>`}
      </div>
      ${hospital ? `<div data-booking-step="2" hidden>
        <div data-booking-review></div>
        <section class="reference-consent consent-card" data-field="consent" aria-label="服务知情同意书">
          <button type="button" class="consent-document reference-consent-link" data-go="consent" aria-label="查看服务知情同意书示例">
            <span class="form-section-icon">${icon('clipboard')}</span><strong>服务知情同意书</strong><span>查看示例 ${icon('chevron')}</span>
          </button>
          <label class="consent-label"><input type="checkbox" name="consent" ${values.consent ? 'checked' : ''} aria-describedby="error-consent">
            <span>我已阅读并同意服务知情同意书示例</span></label>
          ${inlineError('consent')}
        </section>
      </div>` : ''}
    </form>
  </div>`;
}

function bookingActions(type) {
  return `<div class="flow-actions reference-flow-actions">
    <button type="button" form="care-booking" class="button button-secondary" data-prev-step hidden>上一步</button>
    <button type="button" form="care-booking" class="button button-main" data-next-step>下一步</button>
    <button class="button button-main submit-button" type="submit" form="care-booking" hidden>${type === 'hospital' ? `${icon('card')}模拟付款` : '提交预约'}</button>
  </div>`;
}

function syncReferenceBed(form) {
  const noBed = form.querySelector('[name="noBed"]');
  if (!noBed) return;
  form.querySelector('[name="bed"]').disabled = noBed.checked;
}

function showBookingStep(form, step, focus = true) {
  const type = form.dataset.booking;
  const plan = bookingPlan[type];
  state.steps[type] = step;
  form.dataset.step = step;
  syncReferenceBed(form);
  for (const panel of form.querySelectorAll('[data-booking-step]')) panel.hidden = Number(panel.dataset.bookingStep) !== step;
  for (const marker of form.querySelectorAll('[data-step-marker]')) {
    const index = Number(marker.dataset.stepMarker);
    marker.classList.toggle('step-completed', index < step);
    if (index === step) marker.setAttribute('aria-current', 'step');
    else marker.removeAttribute('aria-current');
  }
  const { title, description } = plan[step - 1];
  const heading = form.querySelector('#step-heading');
  heading.textContent = title;
  form.querySelector('[data-step-description]').textContent = description;
  bookingDock.querySelector('[data-prev-step]').hidden = step === 1;
  bookingDock.querySelector('[data-next-step]').hidden = step === plan.length;
  bookingDock.querySelector('[type="submit"]').hidden = step !== plan.length;
  miniHeader.querySelector('[data-booking-back]')?.setAttribute('aria-label', step === 1 ? '返回首页' : '上一步');
  miniHeader.querySelector('#mini-title').textContent = type === 'home' ? '居家陪护' : step === 1 ? '医院陪护信息填写' : '确认订单';
  const review = form.querySelector('[data-booking-review]');
  if (review && step === plan.length) review.innerHTML = reviewBooking(readForm(form));
  paintBookingErrors(form, {});
  delete form.dataset.validated;
  content.scrollTop = 0;
  if (focus) heading.focus();
}

function dateLine(order) {
  return `<span class="order-date">${icon('calendar')}<span>${order.type === 'hospital' ? '下单时间' : '提交时间'}</span><time datetime="${escapeText(order.createdAt)}">${formatDate(order.createdAt)}</time></span>`;
}

function orderPayment(order) {
  if (order.payment === 'paid') return `已付款 · ¥${order.amount.toFixed(2)}（演示）`;
  if (order.payment === 'refunded') return '已退款（演示）';
  return '回电确认，线下收费';
}

function canApplyForRefund(order) {
  return order.type === 'hospital' && orderStatus(order) === 'paid' && !order.refundReason;
}

function ordersMarkup() {
  const myOrders = orders.filter(order => order.owned && (state.orderFilter === 'all' || state.orderFilter === order.type));
  const bedSymbol = '<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true"><path d="M7 9a3 3 0 0 0-3 3v25a3 3 0 0 0 6 0v-4h29v4a3 3 0 0 0 6 0V24a6 6 0 0 0-6-6H24v10H10V12a3 3 0 0 0-3-3Zm9 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z"/></svg>';
  return `<section class="mini-pad flow-screen orders-screen orders-reference-screen" aria-labelledby="mini-title">
    <div class="tabs" aria-label="筛选订单">${[['all', '全部'], ...Object.entries(typeLabels)].map(([key, label]) =>
      `<button type="button" data-order-filter="${key}" aria-pressed="${state.orderFilter === key}">${label}</button>`
    ).join('')}</div>
    <div class="user-orders">${myOrders.length ? myOrders.map(order =>
      `<article class="order-tile" data-order="${escapeText(order.id)}">
        <span class="order-tile-top">
          <span class="order-name"><span class="orders-reference-symbol${order.type === 'home' ? ' is-home' : ''}">${order.type === 'hospital' ? bedSymbol : icon('home')}</span><strong>${typeLabels[order.type]}</strong></span>
          ${orderBadge(order)}
        </span>
        <span class="order-card-details">
          ${dateLine(order)}
          <span class="orders-reference-row"><span>${order.type === 'hospital' ? '服务地点' : '服务地址'}</span><strong>${escapeText(orderLocation(order))}</strong></span>
          <span class="orders-reference-row"><span>被照护人</span><strong>${escapeText(order.patient)}</strong></span>
          ${order.payment === 'paid' && typeof order.amount === 'number' ? `<span class="orders-reference-row"><span>实付金额</span><strong>¥${order.amount.toFixed(2)}（演示）</strong></span>` : ''}
        </span>
        <div class="order-tile-bottom">
          <button type="button" class="order-details-action">订单详情</button>
          ${canApplyForRefund(order) ? '<button type="button" class="orders-reference-refund" data-order-refund>申请退款</button>' : ''}
        </div>
      </article>`
    ).join('') : `<div class="empty">${icon('clipboard')}<p>暂无相关订单</p>${makeAction('start', '返回首页', 'button button-secondary')}</div>`}</div>
  </section>`;
}

function detailRow(title, value) {
  return `<div><dt>${title}</dt><dd>${escapeText(value || '—')}</dd></div>`;
}

function detailMarkup(order) {
  const isHospital = order.type === 'hospital';
  const status = orderStatus(order);
  const statusCopy = {
    paid: '订单已提交，护理公司会按您填写的电话联系您安排护工。',
    reserved: '护理公司会电话联系您，确认服务内容、时间和费用。',
    submitted: '可在下方查看您的服务和订单资料。',
    refundRequested: '退款原因已记录，后续处理进度可在这里查询。',
    refunded: '这笔医院陪护订单已退款，如需陪护可重新下单。'
  };
  return `<div class="mini-pad flow-screen detail-screen">
    <section class="detail-heading detail-heading--${status}">
      <span class="flow-icon">${icon(status === 'refundRequested' ? 'clipboard' : status === 'reserved' ? 'calendar' : 'check')}</span>
      <div><small>${typeLabels[order.type]}</small><h1>${statusLabels[status]}</h1><p>${statusCopy[status]}</p></div>
    </section>
    <section class="form-card" aria-labelledby="order-service-title">
      ${formSectionHeading('order-service-title', '服务信息', isHospital ? 'hospital' : 'home')}
      <dl class="detail-rows">
      ${detailRow('被照护人', order.patient)}${detailRow(isHospital ? '住院信息' : '服务地址', orderLocation(order))}
      ${order.selfCare ? detailRow('自理程度', order.selfCare) : ''}${isHospital ? detailRow('希望的护工性别', order.gender) : ''}
      ${detailRow('联系人', order.contact)}${detailRow('联系电话', order.phone)}${order.note ? detailRow('备注', order.note) : ''}</dl>
    </section>
    <section class="form-card" aria-labelledby="order-record-title">
      ${formSectionHeading('order-record-title', '订单记录', 'clipboard')}
      <dl class="detail-rows">
      ${detailRow('订单编号', order.id)}${detailRow('提交时间', formatDate(order.createdAt))}
      ${detailRow(isHospital ? '付款情况' : '收费方式', orderPayment(order))}
      ${order.refundReason ? detailRow('退款原因', order.refundReason) : ''}
      </dl>
    </section>
    ${canApplyForRefund(order)
      ? makeAction('refund', '申请退款', 'button button-secondary full') : ''}
    ${status === 'refunded' && isHospital
      ? '<button class="button button-main" type="button" data-go="hospital" data-new-booking>重新下单</button>' : ''}
  </div>`;
}

function successMarkup(order) {
  const hospital = order.type === 'hospital';
  return `<div class="mini-pad flow-screen success-screen result-reference-screen ${hospital ? 'result-hospital' : 'result-home'}">
    <section class="success-card" aria-labelledby="success-title">
      <span class="success-icon" aria-hidden="true">${icon(hospital ? 'check' : 'calendar')}</span>
      <h1 id="success-title">${hospital ? '模拟付款成功' : '预约已提交'}</h1>
      <p>${hospital ? '医院陪护订单已提交，护理公司会电话联系您安排护工。' : '护理公司会电话联系您，确认服务内容、时间和费用。'}</p>
      <span class="receipt result-reference-number">订单号 <small>${escapeText(order.id)}</small></span>
      <div class="success-actions">
        ${makeAction('detail', '查看订单')}${makeAction('start', '返回首页', 'button button-secondary')}
      </div>
      ${hospital ? '' : `<button type="button" class="result-reference-help" data-go="call"><span>${icon('phone')}</span><span><b>护理服务咨询</b><small>${companyPhone ? escapeText(companyPhone) : '护理公司电话待确认'}</small></span>${icon('chevron')}</button>`}
    </section>
  </div>`;
}

const titles = { start: '陪护服务', hospital: '医院陪护', home: '居家陪护', orders: '我的订单', detail: '订单详情', success: '提交结果' };

function renderPatient(focusHeading = false) {
  if (state.mode !== 'patient') return;
  workspace.dataset.route = state.route;
  const isLanding = state.route === 'start';
  const isList = state.route === 'orders';
  const isBooking = state.route === 'hospital' || state.route === 'home';
  const backToOrders = state.route === 'detail' || state.route === 'success';
  const order = orders.find(item => item.id === state.orderId);
  const view = {
    start: homeMarkup, hospital: () => bookingMarkup('hospital'), home: () => bookingMarkup('home'),
    orders: ordersMarkup, detail: () => detailMarkup(order), success: () => successMarkup(order)
  };
  miniHeader.innerHTML = `<div class="mini-header-leading">
    ${isLanding
      ? `<span class="mini-brand">${icon('handheart')}</span>`
      : `<button class="back-button" type="button" aria-label="${backToOrders ? '返回订单' : '返回首页'}" data-go="${backToOrders ? 'orders' : 'start'}"${isBooking ? ' data-booking-back' : ''}>${icon('left')}</button>`}
    <p id="mini-title" tabindex="-1">${isLanding ? '平煤集团总医院' : titles[state.route]}</p>
  </div>`;
  content.innerHTML = view[state.route]();
  content.scrollTop = 0;
  const form = content.querySelector('[data-booking]');
  bookingDock.hidden = !form;
  bookingDock.innerHTML = form ? bookingActions(state.route) : '';
  if (form) showBookingStep(form, state.steps[state.route] ?? 1, false);
  miniNav.hidden = !(isLanding || isList);
  miniNav.innerHTML = `<button type="button" data-go="start" ${isLanding ? 'aria-current="page"' : ''}>${icon('home')}<span>首页</span></button>
    <button type="button" data-go="orders" ${isList ? 'aria-current="page"' : ''}>${icon('clipboard')}<span>我的订单</span></button>`;
  if (focusHeading) {
    const heading = content.querySelector('h1') ?? miniHeader.querySelector('#mini-title');
    heading.tabIndex = -1;
    heading.focus();
  }
}

function setDesktopSession(active) {
  desktopSignedIn = active;
  try {
    if (active) sessionStorage.setItem(desktopSessionKey, demoAdmin.username);
    else sessionStorage.removeItem(desktopSessionKey);
  } catch {
    // Keep the session in memory when the preview cannot use sessionStorage.
  }
}

function renderDesktop() {
  if (desktopSignedIn) {
    window.CareAdmin.render(desktopAdmin, { mobile: false, orders, icon, orderStatus, statusLabels, onSignOut: () => {
      setDesktopSession(false);
      renderDesktop();
      desktopAdmin.querySelector('[name="username"]').focus();
    } });
    return;
  }
  window.CareAdmin.unmount(desktopAdmin);
  desktopAdmin.innerHTML = `<section class="admin-login" aria-labelledby="admin-login-heading">
    <div class="admin-login-header">
      <span class="admin-identity-mark">${icon('building')}</span>
      <div><h1 id="admin-login-heading">建宁陪护后台管理系统</h1><p>管理员登录</p></div>
    </div>
    <form data-admin-login>
      <label>账号<input name="username" autocomplete="username" required placeholder="请输入管理员账号"></label>
      <label>密码<input name="password" type="password" autocomplete="current-password" required placeholder="请输入密码"></label>
      <p class="admin-login-error" role="alert" hidden></p>
      <button type="submit" class="admin-primary-button">登录</button>
      <p class="admin-login-demo">演示账号 ${demoAdmin.username} · 密码 ${demoAdmin.password}</p>
    </form>
  </section>`;
}

desktopAdmin.addEventListener('submit', event => {
  const form = event.target;
  if (!form.matches('[data-admin-login]')) return;
  event.preventDefault();
  const values = new FormData(form);
  if (values.get('username').trim() !== demoAdmin.username || values.get('password') !== demoAdmin.password) {
    const message = form.querySelector('.admin-login-error');
    message.hidden = false;
    message.textContent = '账号或密码不正确，请重新输入。';
    form.elements.password.focus();
    return;
  }
  setDesktopSession(true);
  renderDesktop();
  desktopAdmin.querySelector('[data-admin-search]').focus({ preventScroll: true });
});

function setMode(mode) {
  if (state.mode === 'mobile') window.CareAdmin.unmount(content.firstElementChild);
  state.mode = mode;
  workspace.dataset.mode = mode;
  for (const tab of document.querySelectorAll('[data-view]')) {
    if (tab.dataset.view === mode) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  demoLayout.hidden = mode === 'desktop';
  desktopAdmin.hidden = mode !== 'desktop';
  if (mode === 'desktop') {
    renderDesktop();
    return;
  }
  if (mode === 'mobile') {
    miniHeader.innerHTML = '';
    bookingDock.hidden = true;
    miniNav.hidden = true;
    content.innerHTML = '<div class="admin-root"></div>';
    content.scrollTop = 0;
    window.CareAdmin.render(content.firstElementChild, { mobile: true, orders, icon, showFrameDialog, orderStatus, statusLabels });
    return;
  }
  renderPatient();
}

function navigate(route) {
  if (state.busy && dialog.open) return;
  const form = content.querySelector('[data-booking]');
  if (form) state.drafts[form.dataset.booking] = readForm(form);
  state.route = route;
  renderPatient(true);
}

function showDialog(title, body) {
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${title}</h2><button type="button" class="back-button" aria-label="关闭" data-dialog-close>${icon('close')}</button></div>${body}`;
  dialog.showModal();
}

function showFrameDialog(element, frame) {
  const positionSheet = () => {
    const bounds = frame.getBoundingClientRect();
    const top = Math.max(0, bounds.top);
    const bottom = Math.min(window.innerHeight, bounds.bottom);
    element.style.setProperty('--sheet-left', `${bounds.left}px`);
    element.style.setProperty('--sheet-top', `${top}px`);
    element.style.setProperty('--sheet-width', `${bounds.width}px`);
    element.style.setProperty('--sheet-height', `${Math.max(0, bottom - top)}px`);
  };
  element.classList.add('frame-dialog');
  positionSheet();
  element.showModal();
  window.addEventListener('resize', positionSheet);
  element.addEventListener('close', () => {
    window.removeEventListener('resize', positionSheet);
    element.classList.remove('frame-dialog');
  }, { once: true });
}

function displayDepartmentPicker(trigger) {
  const form = trigger.closest('form');
  const field = trigger.closest('[data-field]');
  const department = form.elements.namedItem('department');
  dialog.innerHTML = `<section class="department-sheet">
    <header class="department-sheet-header">
      <h2 id="dialog-title">选择病区 / 科室</h2>
      <button type="button" class="department-sheet-close" aria-label="关闭" data-dialog-close>${icon('close')}</button>
    </header>
    <div class="department-options">
      ${hospitalOptions.map(option => `<button type="button" data-department-option="${escapeText(option)}"
        aria-pressed="${option === department.value}"><span>${escapeText(option)}</span>${option === department.value ? icon('check') : ''}</button>`).join('')}
    </div>
  </section>`;
  trigger.setAttribute('aria-expanded', 'true');
  showFrameDialog(dialog, trigger.closest('.device-screen'));

  const sheetEvents = new AbortController();
  const { signal } = sheetEvents;
  dialog.addEventListener('click', event => {
    const option = event.target.closest('[data-department-option]');
    if (option) {
      department.value = option.dataset.departmentOption;
      const label = trigger.querySelector('#value-department');
      label.textContent = department.value;
      label.classList.remove('placeholder');
      if (form.dataset.validated) {
        paintBookingErrors(form, bookingErrors(form.dataset.booking, readForm(form), Number(form.dataset.step)));
      } else {
        paintError(field, '');
      }
      dialog.close();
    } else if (event.target === dialog) {
      dialog.close();
    }
  }, { signal });
  dialog.addEventListener('close', () => {
    sheetEvents.abort();
    trigger.setAttribute('aria-expanded', 'false');
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  }, { once: true });
}

function displayConsent() {
  const clauses = [
    ['阅读与确认', '请患者或代办家属先阅读服务范围、费用和办理流程。有疑问可先向护理公司咨询。不同意时，可以返回确认订单。'],
    ['服务安排', '提交医院陪护订单后，护理公司会电话联系订单联系人，核对病区、床位和照护需求，由护理公司统一安排护工。'],
    ['陪护范围', '住院陪护主要协助日常生活，例如进食、洗漱、如厕和翻身。具体能提供的项目，应由护理公司与患者或家属确认。'],
    ['医疗事项', '陪护人员提供生活协助。用药、伤口处理、管路及设备等诊疗事项，请联系病区医护人员。'],
    ['照护信息与安全', '请如实说明患者的自理程度和需要协助的事项。病区、床位或照护需求变化时，请及时告知。发现身体不适或突发情况，请及时联系病区医护人员。'],
    ['私人物品', '请患者及家属妥善保管证件、手机、现金等个人物品。如发生遗失，请及时告知病区工作人员。'],
    ['服务时间', '开始时间、服务时段及夜间照护需求，由患者或家属与护理公司沟通确认。'],
    ['费用与付款', '医院陪护在下单时按确认后的规则付款。此处付款仅用于演示。正式计费、付款时间及收款主体待确认。'],
    ['退款方式', '误下单时，可在订单详情填写原因并提交退款申请。提交申请后可查看进度。退款条件、审核及退款方式待确认。'],
    ['咨询与反馈', '对服务内容或护工安排有疑问，可通过首页的护理服务咨询入口反馈。正式咨询电话待确认。']
  ];
  showDialog('服务知情同意书', `<div class="dialog-body reference-agreement" tabindex="0" aria-label="知情同意书正文">
    <article class="reference-agreement-paper" aria-labelledby="agreement-paper-title">
      <h3 id="agreement-paper-title">住院陪护服务知情同意书</h3>
      <p class="reference-agreement-notice">演示示例。正式条款由院方及护理公司确认后提供。</p>
      <ol class="reference-agreement-clauses">
        ${clauses.map(([title, body]) => `<li><strong>${title}。</strong>${body}</li>`).join('')}
      </ol>
    </article>
  </div>
  <div class="reference-agreement-footer">
    <label class="reference-agreement-choice"><input type="checkbox" data-agreement-check><span>我已阅读并同意服务知情同意书示例</span></label>
    <div class="reference-agreement-actions">
      <button type="button" class="button button-secondary" data-agreement-decline>不同意</button>
      <button type="button" class="button button-main reference-agreement-apply" data-agreement-apply disabled>同意并继续</button>
    </div>
  </div>`);
  const back = dialog.querySelector('.dialog-head [data-dialog-close]');
  back.innerHTML = icon('left');
  back.setAttribute('aria-label', '返回确认订单');
  const check = dialog.querySelector('[data-agreement-check]');
  const apply = dialog.querySelector('[data-agreement-apply]');
  check.addEventListener('change', () => { apply.disabled = !check.checked; });
  const choose = agreed => {
    const consent = content.querySelector('[name="consent"]');
    if (consent) {
      consent.checked = agreed;
      consent.dispatchEvent(new Event('input', { bubbles: true }));
    }
    dialog.close();
  };
  dialog.querySelector('[data-agreement-decline]').addEventListener('click', () => choose(false));
  apply.addEventListener('click', () => {
    if (check.checked) choose(true);
  });
}

function displayCall() {
  const phone = companyPhone.replace(/[^\d+]/g, '');
  if (phone) {
    window.location.href = `tel:${phone}`;
    return;
  }
  showDialog('护理服务咨询', `<div class="dialog-body"><p>护理公司电话待确认。</p><button type="button" class="button button-main full" data-dialog-close>知道了</button></div>`);
}

function displayRefund() {
  showDialog('申请退款', `<form class="dialog-body" id="refund-form" novalidate>
    <p>提交后可在订单详情查看申请状态。</p>
    ${textField('refundReason', '退款原因', '', { area: true, hint: '请填写退款原因' })}
    <button class="button button-main full" type="submit">提交退款申请</button>
  </form>`);
}

function readForm(form) {
  return Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, name === 'bed' ? value : value.trim()]));
}

function bookingErrors(type, values, step) {
  const requirements = type === 'hospital'
    ? { department: '请选择病区或科室', bed: '请填写床位号', patient: '请填写被照护人', selfCare: '请选择自理程度', gender: '请选择希望的护工性别' }
    : { patient: '请填写被照护人', selfCare: '请选择自理程度', address: '请填写服务地址' };
  if (type === 'hospital' && values.noBed) delete requirements.bed;
  Object.assign(requirements, { contact: '请填写联系人', phone: '请填写联系电话' });
  if (type === 'hospital') requirements.consent = '请阅读并勾选服务知情同意书';
  const errors = Object.fromEntries(Object.entries(requirements).filter(([field]) => !values[field]));
  if (type === 'hospital' && !values.noBed && values.bed && !bedNumberPattern.test(values.bed)) {
    errors.bed = '床位号只能填写数字';
  }
  if (values.phone && (!/^\+?[\d ()-]+$/.test(values.phone) || !/^\d{7,15}$/.test(values.phone.replace(/\D/g, '')))) {
    errors.phone = '请检查电话号码';
  }
  return step ? Object.fromEntries(Object.entries(errors).filter(([field]) => bookingPlan[type][step - 1].fields.includes(field))) : errors;
}

function fieldFocus(field) {
  return field.querySelector('[data-department-picker], input:not([type="hidden"]), textarea');
}

function paintError(field, message) {
  const indicator = field?.querySelector('.field-error');
  if (!indicator) return;
  indicator.textContent = message || '';
  indicator.hidden = !message;
  for (const input of field.querySelectorAll('[data-department-picker], input:not([type="hidden"]), textarea')) {
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

function paintBookingErrors(form, errors, focus) {
  const fields = [...form.querySelectorAll('[data-field]')];
  for (const field of fields) paintError(field, errors[field.dataset.field]);
  const summary = form.querySelector('.error-summary');
  const invalid = fields.filter(field => errors[field.dataset.field]);
  summary.hidden = !invalid.length;
  summary.innerHTML = invalid.length ? `<strong>请检查 ${invalid.length} 项资料</strong>
    <button type="button" data-field-link="${invalid[0].dataset.field}">查看第一项 ${icon('chevron')}</button>` : '';
  if (focus && invalid.length) summary.focus();
}

function orderNumber() {
  const instant = Date.now();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(instant).replace(/\D/g, '');
  const suffix = globalThis.crypto?.randomUUID?.().slice(0, 6).toUpperCase() ?? instant.toString(36).slice(-6).toUpperCase();
  return `PH${day}${suffix}`;
}

async function commitBooking(type, values, button) {
  const originalLabel = button.textContent;
  state.busy = true;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = type === 'hospital' ? '模拟付款中…' : '提交中…';
  await new Promise(resolve => setTimeout(resolve, 500));
  const order = {
    ...values, id: orderNumber(), type, createdAt: new Date().toISOString(), owned: true,
    payment: type === 'hospital' ? 'paid' : 'offline', amount: type === 'hospital' ? amount : 0
  };
  orders = [order, ...orders];
  persist();
  state.busy = false;
  button.disabled = false;
  button.removeAttribute('aria-busy');
  button.textContent = originalLabel;
  delete state.drafts[type];
  delete state.steps[type];
  if (dialog.open) dialog.close();
  state.orderId = order.id;
  state.orderFilter = 'all';
  state.route = 'success';
  renderPatient(true);
  if (state.mode !== 'patient') setMode(state.mode);
  announce(type === 'hospital' ? '模拟付款成功' : '预约已提交');
}

function displayPayment(values) {
  showDialog('确认模拟付款', `<div class="dialog-body">
    <div class="payment-figure"><span>医院陪护 · 演示金额</span><strong>¥${amount.toFixed(2)}</strong></div>
    <dl class="detail-rows">${detailRow('被照护人', values.patient)}${detailRow('住院信息', orderLocation({ ...values, type: 'hospital' }))}</dl>
    <p class="subtle-note">${icon('info')} 本步骤仅记录示例付款状态。</p>
    <button type="button" class="button button-main full" id="confirm-payment">确认模拟付款</button>
  </div>`);
  dialog.querySelector('#confirm-payment').addEventListener('click', event => {
    if (!state.busy) commitBooking('hospital', values, event.currentTarget);
  });
}

document.addEventListener('click', event => {
  const action = event.target.closest('[data-go]');
  if (!action || state.mode !== 'patient') return;
  const go = action.dataset.go;
  if (action.hasAttribute('data-booking-back')) {
    const previous = bookingDock.querySelector('[data-prev-step]:not([hidden])');
    if (previous) {
      previous.click();
      return;
    }
  }
  if (action.hasAttribute('data-new-booking')) {
    delete state.drafts.hospital;
    delete state.steps.hospital;
  }
  if (go === 'call') displayCall();
  else if (go === 'consent') displayConsent();
  else if (go === 'refund') displayRefund();
  else navigate(go);
});

bookingDock.addEventListener('click', event => {
  const stepButton = event.target.closest('[data-prev-step], [data-next-step]');
  if (!stepButton || !stepButton.form) return;
  const form = stepButton.form;
  const step = Number(form.dataset.step);
  if (stepButton.hasAttribute('data-prev-step')) {
    showBookingStep(form, step - 1);
    return;
  }
  const errors = bookingErrors(form.dataset.booking, readForm(form), step);
  if (Object.keys(errors).length) {
    form.dataset.validated = 'true';
    paintBookingErrors(form, errors, true);
  } else showBookingStep(form, step + 1);
});

content.addEventListener('click', event => {
  if (state.mode !== 'patient') return;
  const filter = event.target.closest('[data-order-filter]');
  if (filter) {
    state.orderFilter = filter.dataset.orderFilter;
    renderPatient();
    content.querySelector(`[data-order-filter="${state.orderFilter}"]`)?.focus();
  }
  const orderTarget = event.target.closest('[data-order]');
  if (orderTarget) {
    const order = orders.find(item => item.id === orderTarget.dataset.order && item.owned);
    if (!order) return;
    const requestRefund = event.target.closest('[data-order-refund]') && canApplyForRefund(order);
    state.orderId = order.id;
    navigate('detail');
    if (requestRefund) displayRefund();
    return;
  }
  const departmentPicker = event.target.closest('[data-department-picker]');
  if (departmentPicker) {
    displayDepartmentPicker(departmentPicker);
    return;
  }
  const fieldLink = event.target.closest('[data-field-link]');
  if (fieldLink) fieldFocus(content.querySelector(`[data-field="${fieldLink.dataset.fieldLink}"]`))?.focus();
});

content.addEventListener('input', event => {
  const input = event.target;
  const form = input.closest('[data-booking]');
  if (!form) return;
  if (input.name === 'noBed') syncReferenceBed(form);
  if (input.name === 'note') form.querySelector('[data-note-count]').textContent = `${input.value.length} / 200`;
  if (event.isComposing) return;
  if (form.dataset.validated) {
    paintBookingErrors(form, bookingErrors(form.dataset.booking, readForm(form), Number(form.dataset.step)));
  } else if (input.name === 'bed' || input.name === 'noBed') {
    const values = readForm(form);
    const error = values.bed ? bookingErrors(form.dataset.booking, values, 1).bed : '';
    paintError(form.querySelector('[data-field="bed"]'), error);
  }
});

content.addEventListener('focusout', event => {
  const form = event.target.closest('[data-booking]');
  const field = event.target.closest('[data-field]');
  if (!form || !field || !event.target.matches('input:not([type="radio"]):not([type="checkbox"]), textarea') || !event.target.value) return;
  paintError(field, bookingErrors(form.dataset.booking, readForm(form))[field.dataset.field]);
});

content.addEventListener('submit', event => {
  const form = event.target.closest('[data-booking]');
  if (!form) return;
  event.preventDefault();
  if (state.busy) return;
  const type = form.dataset.booking;
  const step = Number(form.dataset.step);
  const plan = bookingPlan[type];
  if (step < plan.length) {
    bookingDock.querySelector('[data-next-step]').click();
    return;
  }
  const values = readForm(form);
  const errors = bookingErrors(type, values);
  if (Object.keys(errors).length) {
    const invalidStep = plan.findIndex(({ fields }) => fields.some(field => errors[field])) + 1;
    if (invalidStep !== step) showBookingStep(form, invalidStep);
    form.dataset.validated = 'true';
    paintBookingErrors(form, bookingErrors(type, values, invalidStep), true);
    return;
  }
  if (type === 'hospital') displayPayment(values);
  else commitBooking(type, values, bookingDock.querySelector('[type="submit"]'));
});

dialog.addEventListener('click', event => {
  if (event.target.closest('[data-dialog-close]') && !state.busy) dialog.close();
});

dialog.addEventListener('cancel', event => {
  if (state.busy) event.preventDefault();
});

dialog.addEventListener('submit', event => {
  const form = event.target.closest('#refund-form');
  if (!form) return;
  event.preventDefault();
  const { refundReason } = readForm(form);
  const field = form.querySelector('[data-field="refundReason"]');
  paintError(field, refundReason ? '' : '请填写退款原因');
  if (!refundReason) {
    fieldFocus(field).focus();
    return;
  }
  const order = orders.find(item => item.id === state.orderId);
  if (!order || !order.owned || !canApplyForRefund(order)) return;
  updateOrder(order.id, { status: 'refundRequested', refundReason });
  dialog.close();
  renderPatient(true);
  announce('退款申请已提交');
});

function modeFromUrl() {
  return ['mobile', 'desktop'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'patient';
}

for (const element of document.querySelectorAll('[data-icon]')) element.innerHTML = icon(element.dataset.icon);
document.querySelector('.brand').addEventListener('click', () => {
  const form = content.querySelector('[data-booking]');
  if (form) state.drafts[form.dataset.booking] = readForm(form);
  state.route = 'start';
  if (state.mode === 'patient') renderPatient(true);
});
window.addEventListener('hashchange', () => {
  const form = content.querySelector('[data-booking]');
  if (form) state.drafts[form.dataset.booking] = readForm(form);
  setMode(modeFromUrl());
});
window.addEventListener('storage', event => {
  if (event.key !== storeKey) return;
  orders = loadOrders();
  if (state.mode === 'desktop' && !desktopSignedIn) return;
  if (state.mode === 'desktop' || state.mode === 'mobile') {
    const root = state.mode === 'desktop' ? desktopAdmin : content.firstElementChild;
    if (!window.CareAdmin.update(root, orders)) setMode(state.mode);
  } else if (['orders', 'detail', 'success'].includes(state.route)) {
    setMode(state.mode);
  }
});
setMode(modeFromUrl());
