'use strict';

const root = document.documentElement;
const select = (selector, scope = document) => scope.querySelector(selector);
const selectAll = (selector, scope = document) => [...scope.querySelectorAll(selector)];
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
const storagePrefix = 'care-showcase.';

function readPreference(key) {
  try {
    return localStorage.getItem(storagePrefix + key);
  } catch {
    return null;
  }
}

function savePreference(key, value) {
  try {
    localStorage.setItem(storagePrefix + key, value);
  } catch {
    // The current session still works if persistent storage is unavailable.
  }
}

function setText(selector, text) {
  selectAll(selector).forEach(element => { element.textContent = text; });
}

function setPressed(selector, property, value) {
  selectAll(selector).forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset[property] === value));
  });
}

function refreshSwatches() {
  const properties = getComputedStyle(root);
  selectAll('[data-swatch]').forEach(swatch => {
    const value = select('[data-swatch-value]', swatch);
    const token = properties.getPropertyValue(swatch.dataset.swatch).trim();
    if (value && token) value.textContent = token.startsWith('#') ? token.toUpperCase() : token;
  });
}

function updateScroll() {
  root.toggleAttribute('data-scrolled', window.scrollY > 8);
}

window.addEventListener('scroll', updateScroll, { passive: true });

const themes = ['system', 'light', 'dark'];
let theme = 'system';

function setTheme(value) {
  theme = themes.includes(value) ? value : 'system';
  root.dataset.theme = theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : theme;
  root.dataset.themePreference = theme;
  setPressed('[data-set-theme]', 'setTheme', theme);
  setText('[data-theme-status]', { light: '浅色模式', dark: '深色模式', system: '跟随系统' }[theme]);
  savePreference('theme', theme);
  refreshSwatches();
}

systemTheme.addEventListener('change', () => {
  if (theme === 'system') setTheme('system');
});

function setDesign(value) {
  const design = value === 'before' ? 'before' : 'after';
  root.dataset.design = design;
  setPressed('[data-set-design]', 'setDesign', design);
  const label = design === 'before' ? '优化前的基础样式' : '优化后的样式';
  setText('[data-design-status]', '正在查看' + label + '。切换时保留组件状态。');
  savePreference('design', design);
  refreshSwatches();
}

const services = {
  hospital: {
    title: '医院陪护',
    description: '住院期间按需安排本地护工，在线填写陪护需求。',
    location: '平煤集团总医院',
    next: '填写医院陪护预约'
  },
  home: {
    title: '居家陪护',
    description: '提交上门陪护需求，由护理团队电话确认服务安排。',
    location: '上门服务',
    next: '填写居家陪护预约'
  }
};
let activeService = 'hospital';

function setService(value) {
  if (!Object.hasOwn(services, value)) return;
  activeService = value;
  root.dataset.service = value;
  setPressed('[data-service]', 'service', value);
  const detail = services[value];
  setText('[data-service-title]', detail.title);
  setText('[data-service-description]', detail.description);
  setText('[data-service-location]', detail.location);
  setText('[data-service-next]', detail.next);
  selectAll('[data-service-panel]').forEach(panel => {
    panel.toggleAttribute('hidden', panel.dataset.servicePanel !== value);
  });
}

let toastTimer;

function showToast(text) {
  const toast = select('[data-toast]');
  if (!toast) return;
  const message = select('[data-toast-message]', toast) || toast;
  window.clearTimeout(toastTimer);
  toast.hidden = false;
  toast.dataset.visible = 'true';
  message.textContent = text;
  toastTimer = window.setTimeout(() => { toast.dataset.visible = 'false'; }, 3200);
}

function setSwitch(value, enabled) {
  selectAll('[data-switch]').filter(button => button.dataset.switch === value).forEach(button => {
    button.setAttribute('aria-checked', String(enabled));
  });
  if (value === 'motion') root.dataset.motion = enabled ? 'reduced' : 'system';
  if (value === 'notifications') setText('[data-notification-status]', enabled ? '预约提醒已开启' : '预约提醒已关闭');
  savePreference(value, String(enabled));
}

const typeScale = select('[data-type-scale]');

function updateTypeScale() {
  if (!typeScale) return;
  const rawValue = Number(typeScale.value);
  const factor = rawValue > 3 ? rawValue / 100 : rawValue;
  if (!Number.isFinite(factor) || factor <= 0) return;
  root.style.setProperty('--specimen-scale', String(factor));
  setText('[data-scale-output]', Math.round(factor * 100) + '%');
}

typeScale?.addEventListener('input', updateTypeScale);

const dialogTrigger = new WeakMap();
const dialogs = selectAll('dialog');
const ordersDialog = document.getElementById('orders-dialog');
const adminOrdersDialog = document.getElementById('admin-orders-dialog');
const orderList = ordersDialog && select('[data-order-list]', ordersDialog);
const orderDetail = ordersDialog && select('[data-order-detail]', ordersDialog);
const refundForm = orderDetail && select('[data-order-refund]', orderDetail);
const refundInput = refundForm && select('#refund-reason', refundForm);
const refundError = refundForm && select('[data-refund-error]', refundForm);
const refundSummary = orderDetail && select('[data-refund-summary]', orderDetail);
const orders = [];
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Shanghai'
});
let selectedOrder = null;

function orderFields(order) {
  const fields = [
    ['订单编号', order.id],
    ['陪护类型', services[order.service].title],
    ['下单时间', dateTime.format(order.createdAt)],
    ['联系人', order.name],
    ['联系电话', order.phone]
  ];
  if (order.note) fields.push(['陪护备注', order.note]);
  return fields;
}

function renderOrderFields(container, fields) {
  if (!container) return;
  const list = document.createElement('dl');
  const children = fields.flatMap(([label, value]) => {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    return [term, description];
  });
  list.append(...children);
  container.replaceChildren(list);
}

function clearRefundError() {
  refundInput?.setAttribute('aria-invalid', 'false');
  if (refundError) {
    refundError.hidden = true;
    refundError.textContent = '';
  }
}

function renderOrderDetail(order) {
  if (!orderDetail || !orderList) return;
  selectedOrder = order;
  orderDetail.hidden = false;
  orderList.hidden = true;
  const heading = select('[data-order-title]', orderDetail);
  if (heading) heading.textContent = services[order.service].title;
  renderOrderFields(select('[data-order-body]', orderDetail), orderFields(order));
  if (refundForm) refundForm.hidden = order.service !== 'hospital' || Boolean(order.refundReason);
  if (refundInput) refundInput.value = '';
  clearRefundError();
  if (refundSummary) {
    refundSummary.hidden = !order.refundReason;
    refundSummary.textContent = order.refundReason
      ? '已提交退款申请。退款原因：' + order.refundReason
      : '';
  }
  select('[data-order-back]', orderDetail)?.focus({ preventScroll: true });
}

function renderOrderList(restoreId = '') {
  if (!orderList || !orderDetail) return;
  selectedOrder = null;
  orderDetail.hidden = true;
  orderList.hidden = orders.length === 0;
  const empty = select('[data-order-empty]', ordersDialog);
  if (empty) empty.hidden = orders.length > 0;
  orderList.replaceChildren(...[...orders].reverse().map(order => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.openOrder = order.id;
    const title = document.createElement('strong');
    title.textContent = services[order.service].title;
    const caption = document.createElement('small');
    const time = document.createElement('time');
    time.dateTime = order.createdAt.toISOString();
    time.textContent = dateTime.format(order.createdAt);
    caption.append(order.id + ' · ', time);
    button.append(title, caption);
    button.addEventListener('click', () => renderOrderDetail(order));
    return button;
  }));
  if (restoreId) select('[data-open-order="' + restoreId + '"]', orderList)?.focus();
}

function renderAdminOrders() {
  if (!adminOrdersDialog) return;
  const list = select('[data-admin-order-list]', adminOrdersDialog);
  const empty = select('[data-admin-order-empty]', adminOrdersDialog);
  if (empty) empty.hidden = orders.length > 0;
  if (!list) return;
  list.hidden = orders.length === 0;
  list.replaceChildren(...[...orders].reverse().map(order => {
    const card = document.createElement('article');
    const heading = document.createElement('h3');
    heading.textContent = services[order.service].title;
    const metadata = document.createElement('div');
    metadata.className = 'order-fields';
    const fields = orderFields(order);
    if (order.refundReason) fields.push(['退款申请原因', order.refundReason]);
    renderOrderFields(metadata, fields);
    card.append(heading, metadata);
    return card;
  }));
}

select('[data-order-back]', orderDetail || document)?.addEventListener('click', () => {
  renderOrderList(selectedOrder?.id);
});
refundInput?.addEventListener('input', () => {
  if (refundInput.value.trim()) clearRefundError();
});
if (refundForm) refundForm.noValidate = true;
refundForm?.addEventListener('submit', event => {
  event.preventDefault();
  if (!selectedOrder || selectedOrder.service !== 'hospital' || selectedOrder.refundReason) return;
  const reason = refundInput?.value.trim();
  if (!reason) {
    if (refundError) {
      refundError.hidden = false;
      refundError.textContent = '请填写退款原因。';
      refundInput?.setAttribute('aria-errormessage', refundError.id || (refundError.id = 'refund-reason-error'));
    }
    refundInput?.setAttribute('aria-invalid', 'true');
    refundInput?.focus();
    return;
  }
  selectedOrder.refundReason = reason;
  renderOrderDetail(selectedOrder);
});

function openDialog(id, trigger) {
  const dialog = document.getElementById(id);
  if (!(dialog instanceof HTMLDialogElement) || dialog.open) return;
  const previousDialog = trigger?.closest('dialog[open]');
  const returnFocus = previousDialog ? dialogTrigger.get(previousDialog) || trigger : trigger;
  dialogs.filter(item => item.open).forEach(item => item.close());
  if (dialog === ordersDialog) renderOrderList();
  if (dialog === adminOrdersDialog) renderAdminOrders();
  dialogTrigger.set(dialog, returnFocus);
  dialog.showModal();
  const initialFocus = select('[data-autofocus]', dialog);
  initialFocus?.focus({ preventScroll: true });
}

dialogs.forEach(dialog => {
  dialog.addEventListener('close', () => {
    const trigger = dialogTrigger.get(dialog);
    dialogTrigger.delete(dialog);
    if (trigger?.isConnected && !dialogs.some(item => item.open)) trigger.focus({ preventScroll: true });
  });

  let startedOnBackdrop = false;
  const onBackdrop = event => {
    if (event.target !== dialog) return false;
    const size = dialog.getBoundingClientRect();
    return event.clientX < size.left || event.clientX > size.right ||
      event.clientY < size.top || event.clientY > size.bottom;
  };
  dialog.addEventListener('pointerdown', event => { startedOnBackdrop = onBackdrop(event); });
  dialog.addEventListener('click', event => {
    if (startedOnBackdrop && onBackdrop(event)) dialog.close();
    startedOnBackdrop = false;
  });
});

const bookingForm = select('#booking-form');

if (bookingForm) {
  const nameInput = select('#booking-name', bookingForm);
  const phoneInput = select('#booking-phone', bookingForm);
  const summary = select('[data-booking-summary]', bookingForm) ||
    select('[data-booking-summary]', bookingForm.closest('dialog') || document);
  const validators = new Map([
    [nameInput, field => field.value.trim() ? '' : '请填写联系人姓名。'],
    [phoneInput, field => /^1\d{10}$/.test(field.value.trim()) ? '' : '请输入 11 位手机号。']
  ].filter(([field]) => field));
  const visited = new WeakSet();

  function validate(input) {
    const message = validators.get(input)(input);
    const error = select('[data-error-for="' + input.id + '"]', bookingForm);
    input.setAttribute('aria-invalid', String(Boolean(message)));
    if (error) {
      input.setAttribute('aria-errormessage', error.id || (error.id = input.id + '-error'));
      error.hidden = !message;
      error.textContent = message;
    }
    return !message;
  }

  validators.forEach((_, input) => {
    input.addEventListener('blur', () => {
      visited.add(input);
      validate(input);
    });
    input.addEventListener('input', () => {
      if (visited.has(input)) validate(input);
    });
  });

  bookingForm.addEventListener('submit', event => {
    event.preventDefault();
    const invalid = [];
    validators.forEach((_, input) => {
      visited.add(input);
      if (!validate(input)) invalid.push(input);
    });
    if (invalid.length) {
      invalid[0].focus();
      return;
    }
    const order = {
      id: 'DEMO-' + String(orders.length + 1).padStart(4, '0'),
      service: activeService,
      createdAt: new Date(),
      name: nameInput.value.trim(),
      phone: phoneInput.value.trim(),
      note: select('#booking-note', bookingForm)?.value.trim() || '',
      refundReason: ''
    };
    orders.push(order);
    if (summary) {
      summary.hidden = false;
      summary.textContent = '已保存到我的订单。演示数据仅在本页保留。';
    }
    selectAll('[data-booking-orders]').forEach(element => { element.hidden = false; });
    showToast(services[order.service].title + '订单已保存');
  });
}

const iconSearch = select('[data-search]');
if (iconSearch) {
  const items = selectAll('[data-icon-item]');
  const empty = select('[data-icon-empty]');
  iconSearch.addEventListener('input', () => {
    const query = iconSearch.value.trim().toLocaleLowerCase();
    let matches = 0;
    items.forEach(item => {
      const searchable = [item.dataset.iconItem, item.getAttribute('aria-label'), item.textContent].join(' ').toLocaleLowerCase();
      item.hidden = !searchable.includes(query);
      if (!item.hidden) matches += 1;
    });
    if (empty) empty.hidden = matches > 0;
  });
}

async function copyValue(value) {
  const text = value.startsWith('--') ? getComputedStyle(root).getPropertyValue(value).trim() : value;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制 ' + text);
  } catch {
    showToast('浏览器未允许复制，可手动复制 ' + text);
  }
}

const menus = selectAll('[data-popover-trigger]').flatMap(trigger => {
  const menu = document.getElementById(trigger.dataset.popoverTrigger);
  if (!menu) return [];
  return [{ trigger, menu, native: menu.hasAttribute('popover') && typeof menu.showPopover === 'function' }];
});

function menuIsOpen(entry) {
  return entry.native ? entry.menu.matches(':popover-open') : !entry.menu.hidden;
}

function reflectMenu(entry) {
  entry.trigger.setAttribute('aria-expanded', String(menuIsOpen(entry)));
}

function positionMenu({ menu, trigger }) {
  const anchor = trigger.getBoundingClientRect();
  const viewport = window.visualViewport;
  const edge = 12;
  const gap = 8;
  const leftEdge = (viewport?.offsetLeft || 0) + edge;
  const topEdge = (viewport?.offsetTop || 0) + edge;
  const rightEdge = leftEdge + (viewport?.width || root.clientWidth) - edge * 2;
  const bottomEdge = topEdge + (viewport?.height || root.clientHeight) - edge * 2;
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const below = bottomEdge - anchor.bottom - gap;
  const above = anchor.top - topEdge - gap;
  const preferBelow = height <= below || below >= above;
  const desiredTop = preferBelow ? anchor.bottom + gap : anchor.top - gap - height;
  const left = Math.max(leftEdge, Math.min(anchor.right - width, rightEdge - width));
  const top = Math.max(topEdge, Math.min(desiredTop, bottomEdge - height));
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
}

let repositionFrame = 0;

function scheduleMenuPlacement() {
  if (repositionFrame || !menus.some(menuIsOpen)) return;
  repositionFrame = window.requestAnimationFrame(() => {
    repositionFrame = 0;
    menus.filter(menuIsOpen).forEach(positionMenu);
  });
}

document.addEventListener('scroll', scheduleMenuPlacement, { capture: true, passive: true });
window.addEventListener('resize', scheduleMenuPlacement);
window.visualViewport?.addEventListener('resize', scheduleMenuPlacement);
window.visualViewport?.addEventListener('scroll', scheduleMenuPlacement);

function setMenuOpen(entry, open, restoreFocus = false) {
  const { menu, trigger } = entry;
  if (entry.native && menuIsOpen(entry) !== open) {
    if (open) menu.showPopover({ source: trigger });
    else menu.hidePopover();
  }
  if (!entry.native) menu.hidden = !open;
  if (open) positionMenu(entry);
  reflectMenu(entry);
  if (restoreFocus) trigger.focus({ preventScroll: true });
}

function menuCommands(menu) {
  return selectAll('[role="menuitem"], [data-menu-action]', menu).filter(button => !button.disabled && !button.hidden);
}

menus.forEach(entry => {
  if (!entry.native) entry.menu.hidden = true;
  reflectMenu(entry);
  if (entry.native) entry.menu.addEventListener('toggle', () => reflectMenu(entry));

  entry.trigger.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    setMenuOpen(entry, true);
    const commands = menuCommands(entry.menu);
    commands.at(event.key === 'ArrowUp' ? -1 : 0)?.focus();
  });

  entry.menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setMenuOpen(entry, false, true);
      return;
    }
    const commands = menuCommands(entry.menu);
    const index = commands.indexOf(document.activeElement);
    const target = {
      Home: 0,
      End: commands.length - 1,
      ArrowDown: (index + 1) % commands.length,
      ArrowUp: (index <= 0 ? commands.length : index) - 1
    }[event.key];
    if (target === undefined || !commands.length) return;
    event.preventDefault();
    commands[target]?.focus();
  });
});

function runMenuAction(action, item) {
  if (themes.includes(action)) setTheme(action);
  else if (['before', 'after'].includes(action)) setDesign(action);
  else if (action === 'reset') {
    setTheme('system');
    setDesign('after');
    setSwitch('motion', false);
    setSwitch('notifications', true);
    if (typeScale) {
      typeScale.value = typeScale.defaultValue;
      updateTypeScale();
    }
    showToast('已恢复默认显示设置');
  } else if (action === 'info') {
    const target = select('[data-info-dialog]') || document.getElementById('info-dialog');
    if (target?.id) openDialog(target.id, item);
    else showToast('当前页面为陪护服务交互演示');
  } else if (action) {
    showToast(action);
  }
}

document.addEventListener('click', event => {
  const control = event.target.closest('button, [data-copy], [data-menu-action]');
  menus.filter(entry => !entry.native && menuIsOpen(entry)).forEach(entry => {
    if (!entry.menu.contains(event.target) && !entry.trigger.contains(event.target)) setMenuOpen(entry, false);
  });
  if (!control) return;
  const options = control.dataset;
  const entry = menus.find(menu => menu.trigger === control);
  if (entry) {
    event.preventDefault();
    const open = !menuIsOpen(entry);
    menus.filter(other => other !== entry && menuIsOpen(other)).forEach(other => setMenuOpen(other, false));
    setMenuOpen(entry, open);
    if (open && event.detail === 0) menuCommands(entry.menu)[0]?.focus();
    return;
  }
  if (options.menuAction) {
    const current = menus.find(menu => menu.menu.contains(control));
    if (current) setMenuOpen(current, false, true);
    runMenuAction(options.menuAction, current?.trigger || control);
  }
  if (options.setTheme) setTheme(options.setTheme);
  if (options.setDesign) setDesign(options.setDesign);
  if (options.service) setService(options.service);
  if (options.dialogOpen) openDialog(options.dialogOpen, control);
  if (Object.hasOwn(options, 'dialogClose')) control.closest('dialog')?.close();
  if (options.copy) void copyValue(options.copy);
  if (options.switch) setSwitch(options.switch, control.getAttribute('aria-checked') !== 'true');
  if (options.feedback) showToast(options.feedback);
});

setTheme(readPreference('theme'));
setDesign(readPreference('design'));
setService('hospital');
setSwitch('motion', readPreference('motion') === 'true');
setSwitch('notifications', readPreference('notifications') !== 'false');
updateTypeScale();
updateScroll();

