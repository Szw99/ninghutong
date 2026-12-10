import { icon } from './demo-icons.js';
import { agreementSignatureDetails, createHospitalPriceEditor, signaturePathMarkup } from './hospital-admin.js';
import { createSystemSettingsEditor } from './system-settings.js';

const types = { hospital: '医院陪护', home: '居家陪护' };
const statuses = {
  paid: '支付成功',
  reserved: '预约成功',
  refundRequested: '退款申请中',
  refunded: '已退款',
  submitted: '订单提交成功',
};
const testStatuses = {
  paid: '测试支付成功',
  refundRequested: '测试退款申请',
  refunded: '测试已退款',
};
const filterOptions = {
  type: [['', '全部服务'], ...Object.entries(types)],
  status: [['', '全部状态'], ...Object.entries(statuses)],
};
const overviewCards = [
  ['clipboard', '全部订单', 'all', ''],
  ['card', '退款申请', 'refundRequested', 'refundRequested'],
  ['hospital', '医院陪护', 'hospital', 'hospital'],
  ['home', '居家预约', 'home', 'home'],
];
const dateOptions = {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  hourCycle: 'h23', timeZone: 'Asia/Shanghai',
};
const shortDate = new Intl.DateTimeFormat('zh-CN', dateOptions);
const fullDate = new Intl.DateTimeFormat('zh-CN', { ...dateOptions, year: 'numeric' });
const amountFormat = new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency: 'CNY', minimumFractionDigits: 2,
});
const root = document.querySelector('#desktop-admin');
const live = document.querySelector('#live');

const requests = new Map();
let view;
let testTransactions = false;
let refundEnabled = false;

function escape(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (character) => entities[character]);
}

function date(value, formatter = shortDate) {
  const createdAt = new Date(value);
  return !value || Number.isNaN(createdAt.getTime()) ? '—' : formatter.format(createdAt);
}

function orderStatus(order) {
  return Object.hasOwn(statuses, order.status) ? order.status : 'submitted';
}

function serviceName(order) {
  return Object.hasOwn(types, order.type) ? types[order.type] : '—';
}

async function api(path, { method = 'GET', data, signal } = {}) {
  const headers = { Accept: 'application/json' };
  if (data) headers['Content-Type'] = 'application/json';
  const timeout = AbortSignal.timeout(12_000);
  const response = await fetch(path, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: data ? JSON.stringify(data) : undefined,
  });
  if (response.ok) return response.json();
  const body = await response.json().catch(() => ({}));
  const error = new Error(body.error?.message || '服务暂不可用，请稍后重试。');
  error.status = response.status;
  error.code = body.error?.code;
  error.fields = body.error?.fields;
  throw error;
}

function cancelRequest(name) {
  requests.get(name)?.abort();
  requests.delete(name);
}

function newRequest(name) {
  cancelRequest(name);
  const request = new AbortController();
  requests.set(name, request);
  return request;
}

function completeRequest(name, request) {
  if (requests.get(name) !== request) return false;
  requests.delete(name);
  return true;
}

function handleSessionError(error) {
  if (error.status !== 401 && error.status !== 403) return false;
  renderLogin('登录已失效，请重新登录。');
  return true;
}

function renderLogin(message = '', { focus = true, success = false } = {}) {
  if (view) clearTimeout(view.searchTimer);
  for (const name of requests.keys()) cancelRequest(name);
  view?.priceEditor.close();
  view?.settingsEditor.close();
  view?.dialog.close();
  view?.agreementDialog.close();
  view = null;
  root.classList.remove('admin-has-panel', 'admin-show-prices', 'admin-show-subpage');
  root.removeAttribute('aria-busy');
  root.innerHTML = `<section class="admin-login" aria-labelledby="admin-login-heading">
    <div class="admin-login-header">
      <h1 id="admin-login-heading">宁护通后台管理系统</h1>
    </div>
    <form id="login-form" method="post" data-admin-login>
      <label>账号<input id="username" name="username" autocomplete="username" required placeholder="请输入管理员账号"></label>
      <label>密码<input id="password" name="password" type="password" autocomplete="current-password" required placeholder="请输入密码"></label>
      <p class="admin-login-error" role="alert"${message && !success ? '' : ' hidden'}>${success ? '' : escape(message)}</p>
      ${success ? `<p class="admin-area-feedback" role="status">${escape(message)}</p>` : ''}
      <button type="submit" class="admin-primary-button">登录</button>
    </form>
  </section>`;
  if (focus) root.querySelector('#username').focus({ preventScroll: true });
}

function filterMenu(key) {
  return `<details class="admin-dropdown" data-admin-menu="${key}">
    <summary><span data-admin-filter-label>${filterOptions[key][0][1]}</span>${icon('chevron')}</summary>
    <div class="admin-filter-options">${filterOptions[key].map(([value, label]) =>
      `<button type="button" data-admin-filter="${key}" data-admin-value="${value}" aria-pressed="${value === ''}">${label}</button>`
    ).join('')}</div>
  </details>`;
}

function renderDashboard({ focus = false } = {}) {
  view = {
    query: '', type: '', status: '', page: 1, totalPages: 1,
    listSnapshot: '', listQuery: '', detailId: null, detailSnapshot: '', noticeSnapshot: '',
    workspace: 'orders', workspaceScroll: { orders: 0, prices: 0, settings: 0 },
  };
  root.removeAttribute('aria-busy');
  root.innerHTML = `
    <div class="admin-shell">
      <aside class="admin-sidebar" aria-label="后台导航">
        <div class="admin-identity"><strong>后台管理系统</strong><small>管理员</small></div>
        <nav class="admin-sidebar-nav">
          <button type="button" class="admin-nav-item is-active" data-admin-action="show-orders-workspace" data-admin-workspace-target="orders" aria-current="page">${icon('clipboard')}<span>订单管理</span></button>
          <button type="button" class="admin-nav-item" data-admin-action="show-prices" data-admin-workspace-target="prices">${icon('card')}<span>医院陪护价格设置</span></button>
          <button type="button" class="admin-nav-item" data-admin-action="show-settings" data-admin-workspace-target="settings">${icon('settings')}<span>系统设置</span></button>
          <button type="button" class="admin-nav-item" data-admin-action="notice">${icon('inbox')}<span>新单提醒</span></button>
        </nav>
        <div class="admin-sidebar-foot"><button type="button" class="admin-signout" data-admin-action="sign-out">${icon('user')}<span>退出登录</span></button></div>
      </aside>
      <div class="admin-main">
        <p class="admin-login-error admin-workspace-error" data-admin-error role="alert" hidden></p>
        <header class="admin-header">
          <button type="button" class="admin-signout" data-admin-action="sign-out"><span>退出登录</span></button>
          <h1>后台管理系统</h1>
          <button type="button" class="admin-notice-button" data-admin-action="notice" aria-label="新单提醒" aria-haspopup="dialog">${icon('bell')}<span>新单提醒</span></button>
        </header>
        <nav class="admin-compact-nav" aria-label="后台导航">
          <button class="admin-text-button is-active" type="button" data-admin-action="show-orders-workspace" data-admin-workspace-target="orders" aria-current="page">订单管理</button>
          <button class="admin-text-button" type="button" data-admin-action="show-prices" data-admin-workspace-target="prices">医院陪护价格设置</button>
          <button class="admin-text-button" type="button" data-admin-action="show-settings" data-admin-workspace-target="settings">系统设置</button>
        </nav>
        <div class="admin-workspace" data-admin-orders-workspace>
          <div class="admin-content">
            <div class="admin-workbar">
              <div class="admin-overview" aria-label="订单概况" data-admin-overview>${overviewCards.map(([name, label, key, target]) => `
                <button type="button" class="admin-stat" data-admin-action="stat" data-admin-target="${target}">
                  <span class="admin-stat-top"><span class="admin-stat-icon">${icon(name)}</span><span>${label}</span></span>
                  <strong class="admin-stat-total" data-admin-count="${key}">—</strong>
                </button>`).join('')}</div>
            </div>
            <div class="admin-area-feedback admin-workspace-error" data-admin-overview-feedback hidden>
              <span role="status">暂时无法加载订单概况。</span><button type="button" class="admin-text-button" data-admin-action="retry-overview">重试</button>
            </div>
            <section class="admin-order-section" aria-labelledby="care-admin-list">
              <h2 class="admin-sr-only" id="care-admin-list">订单列表</h2>
              <div class="admin-filters" aria-label="订单筛选">
                <label class="admin-search">${icon('search')}<input type="search" data-admin-search placeholder="搜索订单号、姓名或电话" aria-label="搜索订单号、姓名或电话" autocomplete="off"></label>
                ${filterMenu('type') + filterMenu('status')}
              </div>
              <div class="admin-table-tools">
                <div class="admin-area-feedback"><span data-admin-result role="status" aria-live="polite"></span><button type="button" class="admin-text-button" data-admin-action="retry-list" hidden>重试</button></div>
                <button type="button" class="admin-text-button" data-admin-action="all">清除筛选</button>
              </div>
              <div data-admin-list></div>
            </section>
          </div>
          <section class="admin-desktop-detail" id="order-detail" data-admin-detail-panel aria-labelledby="care-admin-detail" hidden></section>
        </div>
        <section class="admin-price-page" data-admin-prices aria-labelledby="care-admin-prices" hidden>
          <h1 id="care-admin-prices" class="admin-sr-only">医院陪护价格设置</h1>
          <div class="admin-price-feedback">
            <p role="status" data-price-message></p>
            <button type="button" class="admin-text-button" data-price-retry hidden>重新加载</button>
          </div>
          <div data-price-body></div>
        </section>
        <section class="admin-settings-page" data-admin-settings aria-labelledby="care-admin-settings" hidden>
          <h1 id="care-admin-settings" class="admin-sr-only">系统设置</h1>
          <div class="admin-price-feedback">
            <p role="status" data-settings-message></p>
            <button type="button" class="admin-text-button" data-settings-retry hidden>重新加载</button>
          </div>
          <div data-settings-body></div>
        </section>
      </div>
    </div>
    <dialog class="admin-dialog" id="notice-dialog" aria-labelledby="care-admin-notice"></dialog>
    <dialog class="admin-dialog admin-agreement-dialog" id="agreement-dialog" aria-labelledby="care-admin-agreement"></dialog>`;

  view.search = root.querySelector('[data-admin-search]');
  view.list = root.querySelector('[data-admin-list]');
  view.result = root.querySelector('[data-admin-result]');
  view.summary = root.querySelector('[data-admin-overview]');
  view.overviewFeedback = root.querySelector('[data-admin-overview-feedback]');
  view.listRetry = root.querySelector('.admin-table-tools [data-admin-action="retry-list"]');
  view.feedback = root.querySelector('[data-admin-error]');
  view.clearFilters = root.querySelector('.admin-table-tools [data-admin-action="all"]');
  view.panel = root.querySelector('[data-admin-detail-panel]');
  view.dialog = root.querySelector('#notice-dialog');
  view.agreementDialog = root.querySelector('#agreement-dialog');
  view.ordersWorkspace = root.querySelector('[data-admin-orders-workspace]');
  view.prices = root.querySelector('[data-admin-prices]');
  view.priceEditor = createHospitalPriceEditor(view.prices, { api, handleSessionError, escape, formatDate: (value) => date(value, fullDate) });
  view.settings = root.querySelector('[data-admin-settings]');
  view.settingsEditor = createSystemSettingsEditor(view.settings, { api, handleSessionError, escape, formatDate: (value) => date(value, fullDate) });
  view.search.addEventListener('input', (event) => {
    if (!event.isComposing) scheduleSearch();
  });
  view.search.addEventListener('compositionend', scheduleSearch);
  view.dialog.addEventListener('close', closeNotice);
  view.agreementDialog.addEventListener('close', closeAgreement);
  syncFilters();
  refreshDashboard();
  if (focus) view.search.focus({ preventScroll: true });
}

function switchWorkspace(workspace) {
  if (view.workspace === workspace) return;
  view.workspaceScroll[view.workspace] = window.scrollY;
  view.workspace = workspace;
  const prices = workspace === 'prices';
  const settings = workspace === 'settings';
  const subpage = prices || settings;
  view.ordersWorkspace.hidden = subpage;
  view.prices.hidden = !prices;
  view.settings.hidden = !settings;
  root.classList.toggle('admin-show-prices', prices);
  root.classList.toggle('admin-show-subpage', subpage);
  for (const button of root.querySelectorAll('[data-admin-workspace-target]')) {
    const selected = button.dataset.adminWorkspaceTarget === workspace;
    button.classList.toggle('is-active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  window.scrollTo(0, view.workspaceScroll[workspace]);
  if (prices) view.priceEditor.open();
  if (settings) view.settingsEditor.open();
}

function syncFilters() {
  const active = view.query || (view.type && view.status) ? null : (view.type || view.status);
  for (const menu of root.querySelectorAll('[data-admin-menu]')) {
    const key = menu.dataset.adminMenu;
    menu.querySelector('[data-admin-filter-label]').textContent =
      filterOptions[key].find(([value]) => value === view[key])[1];
    for (const option of menu.querySelectorAll('[data-admin-filter]')) {
      option.setAttribute('aria-pressed', String(option.dataset.adminValue === view[key]));
    }
  }
  for (const button of view.summary.querySelectorAll('[data-admin-target]')) {
    button.setAttribute('aria-pressed', String(button.dataset.adminTarget === active));
  }
  view.clearFilters.disabled = !(view.query || view.type || view.status);
}

function changeFilters(filters) {
  clearTimeout(view.searchTimer);
  view.searchTimer = null;
  Object.assign(view, filters, { page: 1 });
  view.search.value = view.query;
  syncFilters();
  void loadOrders();
}

function scheduleSearch() {
  clearTimeout(view.searchTimer);
  cancelRequest('orders');
  view.query = view.search.value.trim();
  view.page = 1;
  syncFilters();
  showListLoading();
  view.searchTimer = setTimeout(() => {
    view.searchTimer = null;
    void loadOrders();
  }, 200);
}

function isTestOrder(order) {
  return order.demo === true || (testTransactions && order.type === 'hospital');
}

function statusBadge(order) {
  const status = orderStatus(order);
  const label = isTestOrder(order) ? testStatuses[status] || statuses[status] : statuses[status];
  return `<span class="admin-status admin-status--${status}">${label}</span>`;
}

function row(order) {
  const id = escape(order.id);
  const kind = order.type === 'home' ? 'home' : 'hospital';
  const quote = order.hospitalQuote;
  const prepaid = kind === 'hospital' && quote?.prepaidDays;
  return `<tr role="row"${order.id === view.detailId ? ' class="admin-row-selected"' : ''}${prepaid ? ' data-prepaid' : ''}>
    <td class="admin-column-reference" role="cell"><span class="admin-card-field-label">订单号</span><strong class="admin-cell-text admin-order-id">${id}</strong></td>
    <td class="admin-column-kind" role="cell"><span class="admin-service admin-service--${kind}"><span class="admin-table-service-icon">${icon(kind)}</span>${serviceName(order)}</span></td>
    <td class="admin-column-contact" role="cell"><span class="admin-cell-text"><span class="admin-card-field-label">联系人</span><strong>${escape(order.contact || '—')}</strong></span></td>
    <td class="admin-column-patient" role="cell"><span class="admin-cell-text"><span class="admin-card-field-label">被照护人</span>${escape(order.patient || '—')}</span></td>
    <td class="admin-column-place" role="cell"><span class="admin-cell-text">${escape(order.location || '—')}</span></td>
    <td class="admin-column-start-date" role="cell"><span class="admin-card-field-label">开始日期</span>${prepaid ? escape(quote.startDate) : '—'}</td>
    <td class="admin-column-prepaid-days" role="cell"><span class="admin-card-field-label">预付天数</span>${prepaid ? escape(quote.prepaidDays) + ' 天' : '—'}</td>
    <td class="admin-column-prepaid-amount" role="cell"><span class="admin-card-field-label">${isTestOrder(order) ? '测试预付' : '预付金额'}</span><span class="admin-prepaid-value">${prepaid ? amountFormat.format(order.amount) : '—'}</span></td>
    <td class="admin-column-status" role="cell">${statusBadge(order)}</td>
    <td class="admin-column-time" role="cell"><time datetime="${escape(order.createdAt)}">${date(order.createdAt)}</time></td>
    <td class="admin-column-action" role="cell"><button type="button" class="admin-row-link" data-admin-action="detail" data-admin-id="${id}">查看详情${icon('chevron')}<span class="admin-sr-only"> ${id}</span></button></td>
  </tr>`;
}

function listMessage(title, copy, retry = false) {
  return `<div class="admin-empty">${icon('inbox')}<strong>${title}</strong><span>${copy}</span>
    ${retry ? '<button type="button" class="admin-text-button" data-admin-action="retry-list">重新加载</button>' : ''}</div>`;
}

function showListLoading() {
  view.listRetry.hidden = true;
  view.list.setAttribute('aria-busy', 'true');
  if (view.listSnapshot) {
    view.result.textContent = '正在更新订单…';
    setPaginationPending(true);
  } else {
    view.result.textContent = '正在加载订单…';
    view.list.innerHTML = listMessage('正在加载订单…', '');
  }
}

function setPaginationPending(disabled) {
  for (const button of view.list.querySelectorAll('.admin-page-button:not(:disabled)')) {
    if (disabled) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }
}

function orderQuery(page = view.page) {
  return new URLSearchParams({
    service: view.type || 'all', status: view.status || 'all',
    q: view.query, page,
  }).toString();
}

function renderOrders(orders, page) {
  if (!orders.length) {
    const filtered = view.query || view.type || view.status;
    view.list.innerHTML = filtered
      ? listMessage('暂无符合条件的订单', '可以修改搜索词或清除筛选。')
      : listMessage('暂无订单', '');
    return;
  }
  view.list.innerHTML = `<div class="admin-table-frame" tabindex="0" role="region" aria-label="订单表格">
    <table class="admin-table" role="table">
      <thead role="rowgroup">
        <tr role="row">
          <th scope="col" role="columnheader" class="admin-column-reference">订单号</th>
          <th scope="col" role="columnheader" class="admin-column-kind">服务类型</th>
          <th scope="col" role="columnheader" class="admin-column-contact">联系人</th>
          <th scope="col" role="columnheader" class="admin-column-patient">被照护人</th>
          <th scope="col" role="columnheader" class="admin-column-place">服务地点</th>
          <th scope="col" role="columnheader" class="admin-column-start-date">开始日期</th>
          <th scope="col" role="columnheader" class="admin-column-prepaid-days">预付天数</th>
          <th scope="col" role="columnheader" class="admin-column-prepaid-amount">${testTransactions ? '测试预付' : '预付金额'}</th>
          <th scope="col" role="columnheader" class="admin-column-status">订单状态</th>
          <th scope="col" role="columnheader" class="admin-column-time" aria-sort="descending">提交时间 <span aria-hidden="true">↓</span></th>
          <th scope="col" role="columnheader" class="admin-column-action">操作</th>
        </tr>
      </thead>
      <tbody role="rowgroup">${orders.map(row).join('')}</tbody>
    </table>
  </div>
  <div class="admin-pagination" aria-label="订单分页">
    <button type="button" class="admin-page-button" data-admin-action="page" data-admin-step="-1" ${page <= 1 ? 'disabled' : ''} aria-label="上一页">${icon('left')}</button>
    <span>第 ${page} / ${view.totalPages} 页</span>
    <button type="button" class="admin-page-button" data-admin-action="page" data-admin-step="1" ${page >= view.totalPages ? 'disabled' : ''} aria-label="下一页">${icon('chevron')}</button>
  </div>`;
}

async function loadOrders({ quiet = false, step = 0 } = {}) {
  if (quiet && (requests.has('orders') || view.searchTimer)) return;
  const request = newRequest('orders');
  const parameters = orderQuery();
  const activeRetry = document.activeElement?.dataset.adminAction === 'retry-list';
  if (!quiet || !view.listSnapshot) showListLoading();
  else view.list.setAttribute('aria-busy', 'true');
  try {
    const { orders, total, page, pageSize } = await api('/api/manage/orders?' + parameters, { signal: request.signal });
    if (request.signal.aborted) return;
    view.totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (page > view.totalPages && total > 0) {
      view.page = view.totalPages;
      completeRequest('orders', request);
      return loadOrders({ quiet: false, step });
    }
    view.page = total > 0 ? page : 1;
    const snapshot = JSON.stringify([orders, view.totalPages, view.page]);
    const query = orderQuery();
    const changed = snapshot !== view.listSnapshot || query !== view.listQuery;
    view.listSnapshot = snapshot;
    view.listQuery = query;
    view.result.textContent = `共 ${total} 笔订单`;
    view.listRetry.hidden = true;
    if (!changed) {
      setPaginationPending(false);
      if (activeRetry && document.activeElement === document.body) view.search.focus({ preventScroll: true });
      return;
    }
    const active = document.activeElement;
    const listHadFocus = view.list.contains(active);
    const table = view.list.querySelector('.admin-table-frame');
    const scrollLeft = table?.scrollLeft || 0;
    renderOrders(orders, view.page);
    const currentTable = view.list.querySelector('.admin-table-frame');
    if (currentTable) currentTable.scrollLeft = scrollLeft;
    if (listHadFocus || activeRetry && active === document.body) {
      const pageStep = step || active.dataset.adminStep;
      const target = pageStep
        ? view.list.querySelector(`[data-admin-step="${pageStep}"]:not(:disabled)`)
          || view.list.querySelector('.admin-page-button:not(:disabled)')
        : active.dataset.adminId ? detailButtonFor(active.dataset.adminId) : currentTable;
      (target || view.search).focus({ preventScroll: true });
    }
  } catch (error) {
    if (request.signal.aborted || handleSessionError(error)) return;
    if (view.listSnapshot) {
      view.result.textContent = '暂时无法更新订单，仍显示上次结果。';
      view.listRetry.hidden = false;
      setPaginationPending(view.listQuery !== parameters);
      return;
    }
    view.result.textContent = '';
    view.list.innerHTML = listMessage('暂时无法加载订单', '请检查网络后重试。', true);
  } finally {
    if (completeRequest('orders', request)) view.list.removeAttribute('aria-busy');
  }
}

async function loadOverview() {
  if (requests.has('overview')) return;
  const request = newRequest('overview');
  const retry = view.overviewFeedback.querySelector('button');
  const restoreFocus = document.activeElement === retry;
  retry.disabled = true;
  view.summary.setAttribute('aria-busy', 'true');
  try {
    const totals = await api('/api/manage/overview', { signal: request.signal });
    if (request.signal.aborted) return;
    for (const count of view.summary.querySelectorAll('[data-admin-count]')) {
      count.textContent = totals[count.dataset.adminCount] ?? '—';
    }
    view.overviewFeedback.hidden = true;
    if (restoreFocus && document.activeElement === document.body) view.summary.querySelector('button').focus({ preventScroll: true });
  } catch (error) {
    if (request.signal.aborted || handleSessionError(error)) return;
    view.overviewFeedback.hidden = false;
  } finally {
    if (completeRequest('overview', request)) {
      retry.disabled = false;
      view.summary.removeAttribute('aria-busy');
    }
  }
}

function panelHeader(title, subtitle, id, feedback = '') {
  return `<div class="admin-panel-header"><div><h2 id="${id}">${title}</h2>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}${feedback}</div><button type="button" class="admin-icon-button" data-admin-action="close" aria-label="关闭">${icon('close')}</button></div>`;
}

function field(label, value, wide = false) {
  return `<div${wide ? ' class="admin-detail-wide"' : ''}><dt>${label}</dt><dd>${escape(value || '—')}</dd></div>`;
}

function detailGroup(label, fields, name) {
  return `<section class="admin-detail-group"><h3><span class="admin-detail-section-icon">${icon(name)}</span>${label}</h3><dl class="admin-detail-grid">${fields}</dl></section>`;
}

function prepaidAmountField(quote, testOrder) {
  return field(testOrder ? '测试预付金额' : '预付金额', amountFormat.format(quote.totalCents / 100));
}

function quoteFields(quote) {
  return field('陪护档位', quote.name) + field('计费单位', quote.unit)
    + field('单价', amountFormat.format(quote.unitPriceCents / 100))
    + (quote.prepaidDays ? field('计费数量', quote.quantity)
      : field('数量', quote.quantity) + field('合计', amountFormat.format(quote.totalCents / 100)));
}

function scheduleFields(quote) {
  return quote?.prepaidDays ? field('护理开始日期', quote.startDate) + field('预付天数', quote.prepaidDays + ' 天') : '';
}

function detailPageBar(order, feedback = '') {
  const signed = order?.type === 'hospital' && order.agreementSigned === true;
  return `<div class="admin-detail-page-bar">
    <div class="admin-detail-page-left">
      <button type="button" class="admin-outline-button admin-detail-back" data-admin-action="close">${icon('left')}<span>返回订单列表</span></button>
      <div class="admin-detail-page-heading">
        <h2 id="care-admin-detail">订单详情</h2>
        ${order?.id ? `<span class="admin-detail-id-chip">${escape(order.id)}</span>` : ''}
      </div>
    </div>
    ${signed ? `<button type="button" class="admin-outline-button" data-admin-action="agreement" aria-haspopup="dialog">${icon('clipboard')}<span>查看签署记录</span></button>` : ''}
  </div>${feedback}`;
}

function refundSectionMarkup(order) {
  if (order.type !== 'hospital') return '';
  const refund = order.refund || null;
  if (order.status !== 'refundRequested' && !refund) return '';
  const status = refund?.status || (order.status === 'refunded' ? 'succeeded' : 'pending');
  const statusNames = {
    pending: '待审核',
    processing: '退款处理中',
    failed: '退款失败',
    succeeded: '已退款',
    rejected: '已驳回',
  };
  const reviewState = view?.refundReview?.orderId === order.id ? view.refundReview : null;
  const busy = Boolean(reviewState?.busy);
  const rejectOpen = Boolean(reviewState?.rejectOpen);
  const rejectReason = reviewState?.rejectReason || '';
  const errorText = reviewState?.error || '';
  const fields = field('退款状态', statusNames[status] || status)
    + (refund?.amount ? field('退款金额', amountFormat.format(refund.amount)) : '')
    + (refund?.reviewedAt ? field('审核时间', date(refund.reviewedAt, fullDate)) : '')
    + (refund?.id ? `<div class="admin-detail-reference"><dt>退款单号</dt><dd>${escape(refund.id)}</dd></div>` : '')
    + (refund?.reason || order.refundReason ? field('申请原因', refund?.reason || order.refundReason, true) : '')
    + (refund?.rejectReason ? field('驳回原因', refund.rejectReason, true) : '')
    + (refund?.failureMessage ? field('失败原因', refund.failureMessage, true) : '');

  let actions = '';
  if (refundEnabled && order.status === 'refundRequested' && (status === 'pending' || status === 'failed')) {
    actions = `<div class="admin-refund-actions">
      <button type="button" class="admin-primary-button" data-admin-action="refund-approve" ${busy ? 'disabled' : ''}>
        ${busy && reviewState.action === 'approve' ? '处理中…' : (status === 'failed' ? '重试退款' : '同意退款')}
      </button>
      <button type="button" class="admin-outline-button admin-refund-reject-btn" data-admin-action="refund-reject-open" ${busy ? 'disabled' : ''}>驳回</button>
    </div>`;
  } else if (refundEnabled && order.status === 'refundRequested' && status === 'processing') {
    actions = `<div class="admin-refund-actions">
      <button type="button" class="admin-outline-button" data-admin-action="refund-sync" ${busy ? 'disabled' : ''}>
        ${busy && reviewState.action === 'sync' ? '查询中…' : '刷新退款进度'}
      </button>
    </div>`;
  }

  const rejectForm = rejectOpen ? `<form class="admin-refund-reject-form" data-admin-refund-reject-form novalidate>
    <textarea name="rejectReason" rows="2" maxlength="200" placeholder="填写驳回原因（必填）" ${busy ? 'disabled' : ''}>${escape(rejectReason)}</textarea>
    <div class="admin-refund-reject-bar">
      <button type="button" class="admin-text-button" data-admin-action="refund-reject-cancel" ${busy ? 'disabled' : ''}>取消</button>
      <button type="submit" class="admin-primary-button admin-refund-danger-btn" ${busy ? 'disabled' : ''}>
        ${busy && reviewState.action === 'reject' ? '提交中…' : '确认驳回'}
      </button>
    </div>
  </form>` : '';

  return `<section class="admin-detail-card admin-refund-section">
    <div class="admin-detail-card-head">
      <h3><span class="admin-detail-section-icon">${icon('card')}</span>退款处理</h3>
      ${actions}
    </div>
    <dl class="admin-detail-card-grid admin-refund-grid">${fields}</dl>
    ${errorText ? `<p class="admin-price-error" role="alert">${escape(errorText)}</p>` : ''}
    ${rejectForm}
  </section>`;
}

function detailCard(label, fields, name) {
  return `<section class="admin-detail-card">
    <div class="admin-detail-card-head">
      <h3><span class="admin-detail-section-icon">${icon(name)}</span>${label}</h3>
    </div>
    <dl class="admin-detail-card-grid">${fields}</dl>
  </section>`;
}

function detailMarkup(order) {
  const hospital = order.type === 'hospital';
  const testOrder = isTestOrder(order);
  const quote = order.hospitalQuote;
  const serviceFields = field('服务类型', serviceName(order))
    + field('被照护人', order.patient)
    + (hospital
      ? field('住院信息', order.location)
        + field('自理程度', order.selfCare)
        + field('期望护工性别', order.gender)
        + scheduleFields(quote)
      : field('服务地址', order.address, true)
        + (order.floor ? field('楼层 / 门牌', order.floor) : '')
        + (order.selfCare ? field('自理程度', order.selfCare) : ''))
    + (order.note ? field('下单备注', order.note, true) : '');

  const paymentLabels = testOrder ? testStatuses : statuses;
  const payment = hospital ? (paymentLabels[order.payment] || '—') : '线下确认';
  const billingFields = field('联系人', order.contact)
    + field('联系电话', order.phone)
    + field('提交时间', date(order.createdAt, fullDate))
    + field('付款情况', payment)
    + (hospital && quote
      ? field('陪护档位', `${quote.name}（${amountFormat.format(quote.unitPriceCents / 100)} / ${quote.unit}）`)
        + field('计费数量', String(quote.quantity))
        + prepaidAmountField(quote, testOrder)
      : (hospital && typeof order.amount === 'number' && order.amount > 0
        ? field(testOrder ? '测试金额' : '订单金额', amountFormat.format(order.amount)) : ''));

  const feedback = `<div class="admin-area-feedback admin-detail-page-feedback" data-admin-detail-feedback hidden>
    <span role="status"></span><button type="button" class="admin-text-button" data-admin-action="retry-detail">重试</button>
  </div>`;
  return `${detailPageBar(order, feedback)}
    <div class="admin-panel-body admin-detail-cards">
      ${refundSectionMarkup(order)}
      ${detailCard('服务与照护信息', serviceFields, hospital ? 'bed' : 'home')}
      ${detailCard('联系人与订单计费', billingFields, 'clipboard')}
    </div>`;
}

function detailButtonFor(id) {
  return [...view.list.querySelectorAll('[data-admin-id]')]
    .find((button) => button.dataset.adminId === id);
}

async function showDetail(id, { focus = true, quiet = false } = {}) {
  if (view.detailId === id && requests.has('detail')) return;
  const request = newRequest('detail');
  const existing = view.detailId === id && view.detailSnapshot;
  const retryFocused = document.activeElement?.dataset.adminAction === 'retry-detail' && view.panel.contains(document.activeElement);
  if (view.panel.hidden) view.detailScroll = window.scrollY;
  const previousBody = view.panel.querySelector('.admin-panel-body');
  const previousScroll = view.detailId === id ? (previousBody?.scrollTop ?? 0) : 0;
  view.detailId = id;
  view.list.querySelector('.admin-row-selected')?.classList.remove('admin-row-selected');
  detailButtonFor(id)?.closest('tr')?.classList.add('admin-row-selected');
  view.panel.hidden = false;
  root.classList.add('admin-has-panel');
  view.panel.setAttribute('aria-busy', 'true');
  if (existing) {
    const feedback = view.panel.querySelector('[data-admin-detail-feedback]');
    feedback.querySelector('button').disabled = true;
    if (!quiet) feedback.querySelector('[role="status"]').textContent = '正在更新详情…';
  } else {
    view.detailSnapshot = '';
    view.panel.innerHTML = detailPageBar({ id })
      + '<div class="admin-panel-body"><p class="admin-note" role="status">正在加载订单详情…</p></div>';
  }
  function focusClose() {
    if (focus) view.panel.querySelector('[data-admin-action="close"]').focus({ preventScroll: true });
  }
  if (!existing) {
    focusClose();
    if (focus && getComputedStyle(root.querySelector('.admin-content')).display === 'none') window.scrollTo(0, 0);
  }
  try {
    const { order } = await api('/api/manage/orders/' + encodeURIComponent(id), { signal: request.signal });
    if (request.signal.aborted) return;
    const active = document.activeElement;
    const previouslyFocused = view.panel.contains(active);
    const focusedAction = active?.dataset.adminAction;
    const moveFromRetry = retryFocused && (focusedAction === 'retry-detail' || active === document.body);
    const snapshot = JSON.stringify(order);
    if (snapshot === view.detailSnapshot) {
      if (moveFromRetry) focusClose();
      view.panel.querySelector('[data-admin-detail-feedback]').hidden = true;
      return;
    }
    view.detailSnapshot = snapshot;
    view.detailOrder = order;
    if (view.refundReview?.orderId !== order.id) view.refundReview = null;
    const scrollTop = view.panel.querySelector('.admin-panel-body')?.scrollTop ?? previousScroll;
    view.panel.innerHTML = detailMarkup(order);
    view.panel.querySelector('.admin-panel-body').scrollTop = scrollTop;
    if (previouslyFocused || moveFromRetry) {
      const restore = view.panel.querySelector(`[data-admin-action="${focusedAction || 'close'}"]`);
      (restore && !restore.closest('[hidden]') ? restore : view.panel.querySelector('[data-admin-action="close"]')).focus({ preventScroll: true });
    }
  } catch (error) {
    if (request.signal.aborted || handleSessionError(error)) return;
    if (existing && error.status !== 404) {
      const feedback = view.panel.querySelector('[data-admin-detail-feedback]');
      feedback.querySelector('[role="status"]').textContent = '暂时无法更新详情，仍显示上次结果。';
      feedback.hidden = false;
      return;
    }
    const focusInPanel = view.panel.contains(document.activeElement) || (retryFocused && document.activeElement === document.body);
    view.detailSnapshot = '';
    const message = error.status === 404 ? '这笔订单已不可查看。' : '暂时无法加载订单详情，请重试。';
    view.panel.innerHTML = detailPageBar({ id })
      + `<div class="admin-panel-body"><p class="admin-note" role="status">${message}</p>
        <button type="button" class="admin-text-button" data-admin-action="retry-detail">重新加载</button></div>`;
    if (focusInPanel) focusClose();
  } finally {
    if (completeRequest('detail', request)) {
      view.panel.removeAttribute('aria-busy');
      const retry = view.panel.querySelector('[data-admin-action="retry-detail"]');
      if (retry) {
        retry.disabled = false;
        if (retryFocused && !retry.closest('[hidden]') && document.activeElement === document.body) retry.focus({ preventScroll: true });
      }
    }
  }
}

function closeDetail({ focus = true } = {}) {
  if (view.panel.hidden) return;
  const id = view.detailId;
  cancelRequest('detail');
  view.detailId = null;
  view.detailSnapshot = '';
  view.panel.hidden = true;
  view.panel.removeAttribute('aria-busy');
  view.panel.replaceChildren();
  root.classList.remove('admin-has-panel');
  view.list.querySelector('.admin-row-selected')?.classList.remove('admin-row-selected');
  if (focus) {
    window.scrollTo(0, view.detailScroll);
    (detailButtonFor(id) || view.search).focus({ preventScroll: true });
  }
}

function agreementClauseTitle(title) {
  const text = String(title || '').trim();
  if (!text) return '';
  return text.endsWith('。') ? text : `${text}。`;
}

function agreementMarkup(evidence) {
  const { signedAt, signature, agreement, quote } = evidence;
  const paths = signaturePathMarkup(signature.strokes);
  const { fields, aspect } = agreementSignatureDetails(signature);
  const parties = [
    ['丙方', agreement.company],
    ['甲方', agreement.partyA],
    ['乙方', agreement.partyB],
  ].filter(([, value]) => value);
  const recordRows = [
    ...fields.map(([label, value]) => [label === '签署人' ? '签名人' : label, value]),
    ['签字时间', date(signedAt, fullDate)],
    ...(quote ? [
      ['下单计费标准', `${amountFormat.format(quote.unitPriceCents / 100)} / ${quote.unit}`],
      ...(quote.prepaidDays ? [
        ['护理开始日期', quote.startDate],
        ['预付天数', `${quote.prepaidDays} 天`],
        ['预付金额', amountFormat.format(quote.totalCents / 100)],
      ] : []),
    ] : []),
  ];

  return `<header class="admin-panel-header admin-agreement-header">
      <div><h2 id="care-admin-agreement">服务知情同意书</h2></div>
      <button type="button" class="admin-icon-button" data-admin-action="close" aria-label="关闭">${icon('close')}</button>
    </header>
    <div class="admin-panel-body admin-agreement-body">
      <article class="admin-agreement-paper">
        <h3 class="admin-agreement-paper-title">${escape(agreement.title)}</h3>
        ${parties.map(([k, v]) => `<div class="admin-agreement-clause"><strong>${k}：</strong>${escape(v)}</div>`).join('')}
        ${agreement.notice ? `<p class="admin-agreement-paper-note">${escape(agreement.notice)}</p>` : ''}
        ${agreement.sections.map(({ title, content }) => `<div class="admin-agreement-clause"><strong>${escape(agreementClauseTitle(title))}</strong>${escape(content)}</div>`).join('')}
      </article>
      <section class="admin-agreement-paper admin-agreement-sign-paper" aria-label="签字记录">
        <h3 class="admin-agreement-paper-title">签字记录</h3>
        <dl class="admin-agreement-records">
          ${recordRows.map(([label, value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}
        </dl>
        <div class="admin-agreement-signature-pad">
          ${paths ? `<svg class="admin-signature" viewBox="0 0 1000 1000" preserveAspectRatio="${aspect}" role="img" aria-label="已保存的手写签名"
            fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`
            : '<span class="admin-agreement-sign-empty">笔迹无法显示</span>'}
        </div>
      </section>
    </div>`;
}

async function loadAgreement() {
  if (requests.has('agreement')) return;
  const { agreementDialog: dialog, agreementOrderId: id } = view;
  const request = newRequest('agreement');
  const header = `<header class="admin-panel-header admin-agreement-header">
      <div><h2 id="care-admin-agreement">服务知情同意书</h2></div>
      <button type="button" class="admin-icon-button" data-admin-action="close" aria-label="关闭">${icon('close')}</button>
    </header>`;
  dialog.setAttribute('aria-busy', 'true');
  dialog.innerHTML = header + '<div class="admin-panel-body admin-agreement-body"><p role="status">正在加载签署记录…</p></div>';
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('[data-admin-action="close"]').focus({ preventScroll: true });
  try {
    const { evidence } = await api('/api/admin/orders/' + encodeURIComponent(id) + '/agreement', { signal: request.signal });
    if (request.signal.aborted) return;
    dialog.innerHTML = agreementMarkup(evidence);
    dialog.querySelector('[data-admin-action="close"]').focus({ preventScroll: true });
  } catch (error) {
    if (request.signal.aborted || handleSessionError(error)) return;
    const message = error.status === 404 ? '这笔订单没有可查看的签署记录。' : '暂时无法加载签署记录，请重试。';
    dialog.innerHTML = header + `<div class="admin-panel-body"><p class="admin-note" role="status">${message}</p>
      ${error.status === 404 ? '' : '<button type="button" class="admin-text-button" data-admin-action="retry-agreement">重试</button>'}</div>`;
    (dialog.querySelector('[data-admin-action="retry-agreement"]') ?? dialog.querySelector('[data-admin-action="close"]')).focus({ preventScroll: true });
  } finally {
    if (completeRequest('agreement', request)) dialog.removeAttribute('aria-busy');
  }
}

function closeAgreement(event) {
  if (event.currentTarget !== view?.agreementDialog || view.agreementDialog.open) return;
  cancelRequest('agreement');
  view.agreementDialog.removeAttribute('aria-busy');
  view.agreementDialog.replaceChildren();
  view.agreementOrderId = null;
  view.panel.querySelector('[data-admin-action="agreement"]')?.focus({ preventScroll: true });
}

async function loadNotice() {
  if (requests.has('notice')) return;
  const request = newRequest('notice');
  const recent = view.dialog.querySelector('[data-admin-recent]');
  const feedback = view.dialog.querySelector('[data-admin-notice-feedback]');
  const retry = feedback.querySelector('button');
  const retryFocused = document.activeElement === retry;
  retry.disabled = true;
  recent.setAttribute('aria-busy', 'true');
  if (!view.noticeSnapshot) {
    recent.innerHTML = '<p class="admin-notice-empty" role="status">正在加载近期订单…</p>';
    feedback.hidden = true;
  } else if (!feedback.hidden) {
    feedback.querySelector('[role="status"]').textContent = '正在更新近期订单…';
  }
  try {
    const { orders } = await api('/api/manage/recent', { signal: request.signal });
    if (request.signal.aborted) return;
    const snapshot = JSON.stringify(orders);
    if (snapshot !== view.noticeSnapshot) {
      view.noticeSnapshot = snapshot;
      recent.innerHTML = orders.length ? `<ul class="admin-recent-orders">${orders.map((order) => `<li>
        <span><strong>${serviceName(order)}</strong><small>${escape(order.id)}</small></span>
        <time datetime="${escape(order.createdAt)}">${date(order.createdAt)}</time>
      </li>`).join('')}</ul>` : '<p class="admin-notice-empty" role="status">暂无订单</p>';
    }
    feedback.hidden = true;
    if (retryFocused && [retry, document.body, view.dialog].includes(document.activeElement)) {
      view.dialog.querySelector('[data-admin-action="close"]').focus({ preventScroll: true });
    }
  } catch (error) {
    if (request.signal.aborted || handleSessionError(error)) return;
    if (!view.noticeSnapshot) recent.replaceChildren();
    feedback.querySelector('[role="status"]').textContent = view.noticeSnapshot
      ? '暂时无法更新近期订单，仍显示上次结果。' : '暂时无法加载近期订单。';
    feedback.hidden = false;
  } finally {
    if (completeRequest('notice', request)) {
      retry.disabled = false;
      recent.removeAttribute('aria-busy');
      if (retryFocused && !feedback.hidden && [document.body, view.dialog].includes(document.activeElement)) {
        retry.focus({ preventScroll: true });
      }
    }
  }
}

function openNotice(trigger) {
  if (view.dialog.open) return;
  cancelRequest('notice');
  view.noticeTrigger = trigger;
  view.noticeSnapshot = '';
  view.dialog.innerHTML = `${panelHeader('新单提醒', '最近提交的订单', 'care-admin-notice')}
    <div class="admin-panel-body">
      <div data-admin-recent></div>
      <div class="admin-area-feedback" data-admin-notice-feedback hidden>
        <span role="status"></span><button type="button" class="admin-text-button" data-admin-action="retry-notice">重试</button>
      </div>
    </div>
    <div class="admin-panel-actions"><button type="button" class="admin-primary-button" data-admin-action="show-orders">查看全部订单</button></div>`;
  view.dialog.showModal();
  void loadNotice();
}

function closeNotice(event) {
  if (event.currentTarget !== view?.dialog || view.dialog.open) return;
  cancelRequest('notice');
  view.noticeTrigger?.focus({ preventScroll: true });
}

function refreshDashboard() {
  void loadOrders({ quiet: true });
  void loadOverview();
  if (view.dialog.open) void loadNotice();
  if (view.detailId) void showDetail(view.detailId, { focus: false, quiet: true });
}

async function signOut() {
  const buttons = [...root.querySelectorAll('[data-admin-action="sign-out"]')];
  if (requests.has('logout')) return;
  const request = newRequest('logout');
  for (const button of buttons) {
    button.disabled = true;
    button.querySelector('span').textContent = '退出中…';
  }
  view.feedback.hidden = true;
  try {
    await api('/api/auth/logout', { method: 'POST', data: {}, signal: request.signal });
    if (!request.signal.aborted) renderLogin('已退出登录。', { success: true });
  } catch (error) {
    if (request.signal.aborted || handleSessionError(error)) return;
    view.feedback.textContent = '暂时无法退出登录，请重试。';
    view.feedback.hidden = false;
    for (const button of buttons) {
      button.disabled = false;
      button.querySelector('span').textContent = '退出登录';
    }
  } finally {
    completeRequest('logout', request);
  }
}

function rerenderDetailPanel() {
  if (!view?.detailOrder) return;
  const scrollTop = view.panel.querySelector('.admin-panel-body')?.scrollTop ?? 0;
  view.panel.innerHTML = detailMarkup(view.detailOrder);
  view.panel.querySelector('.admin-panel-body').scrollTop = scrollTop;
}

async function runRefundAction(action, payload) {
  const order = view?.detailOrder;
  if (!order || view.refundReview?.busy) return;
  const orderId = order.id;
  view.refundReview = {
    orderId,
    busy: true,
    action,
    rejectOpen: action === 'reject',
    rejectReason: payload?.rejectReason ?? view.refundReview?.rejectReason ?? '',
    error: '',
  };
  rerenderDetailPanel();
  try {
    const endpoint = `/api/manage/orders/${encodeURIComponent(orderId)}/refund/${action}`;
    const result = await api(endpoint, { method: 'POST', data: payload ?? {} });
    if (view?.detailId !== orderId) return;
    view.refundReview = null;
    view.detailOrder = result.order;
    view.detailSnapshot = JSON.stringify(result.order);
    rerenderDetailPanel();
    void loadOrders();
    void loadOverview();
  } catch (error) {
    if (handleSessionError(error)) return;
    if (view?.detailId !== orderId) return;
    view.refundReview = {
      ...(view.refundReview || { orderId }),
      busy: false,
      error: error.fields?.rejectReason || error.message || '操作失败，请重试。',
    };
    rerenderDetailPanel();
  }
}

root.addEventListener('submit', async (event) => {
  if (event.target.matches('[data-admin-refund-reject-form]')) {
    event.preventDefault();
    const textarea = event.target.elements.rejectReason;
    const rejectReason = (textarea?.value || '').trim();
    if (!rejectReason) {
      view.refundReview = { orderId: view.detailId, busy: false, rejectOpen: true, rejectReason: '', error: '请填写驳回原因' };
      rerenderDetailPanel();
      view.panel.querySelector('[data-admin-refund-reject-form] textarea')?.focus();
      return;
    }
    void runRefundAction('reject', { rejectReason });
    return;
  }
  const form = event.target.closest('[data-admin-login]');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const values = new FormData(form);
  const username = String(values.get('username') || '').trim();
  const password = String(values.get('password') || '');
  const message = form.querySelector('.admin-login-error');
  if (!username || !password) {
    message.textContent = !username ? '请输入管理员账号。' : '请输入密码。';
    message.hidden = false;
    form.elements[!username ? 'username' : 'password'].focus();
    return;
  }
  button.disabled = true;
  button.textContent = '登录中…';
  message.hidden = true;
  try {
    const { role } = await api('/api/auth/admin', { method: 'POST', data: { username, password } });
    if (role === 'admin') {
      live.textContent = '登录成功。';
      renderDashboard({ focus: true });
    }
    else throw new Error('当前账号无后台管理权限。');
  } catch (error) {
    message.textContent = error.status === 401 ? '账号或密码不正确，请重新输入。'
      : error.status === 429 ? '登录尝试过于频繁，请稍后重试。' : '暂时无法登录，请重试。';
    message.hidden = false;
    if (error.status === 401) form.elements.password.focus();
  } finally {
    button.disabled = false;
    button.textContent = '登录';
  }
});

document.addEventListener('visibilitychange', () => {
  if (!view || document.visibilityState !== 'visible') return;
  if (view.workspace === 'prices') view.priceEditor.open();
  else if (view.workspace === 'settings') view.settingsEditor.open();
  else refreshDashboard();
});

window.addEventListener('focus', () => {
  if (document.visibilityState !== 'visible') return;
  if (view?.workspace === 'prices') view.priceEditor.open();
  else if (view?.workspace === 'settings') view.settingsEditor.open();
});

root.addEventListener('keydown', (event) => {
  if (view?.workspace !== 'orders' || event.key !== 'Escape' || view.dialog.open || view.agreementDialog.open) return;
  const open = root.querySelector('[data-admin-menu][open]');
  if (!open) closeDetail();
  else {
    open.open = false;
    open.querySelector('summary').focus();
  }
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!view) {
    if (button?.dataset.adminAction === 'retry-session' && root.contains(button)) void checkSession();
    return;
  }
  for (const menu of root.querySelectorAll('[data-admin-menu][open]')) {
    if (!menu.contains(event.target)) menu.open = false;
  }
  if (!button || !root.contains(button) || button.disabled) return;
  const { adminAction, adminFilter, adminValue, adminTarget, adminId, adminStep } = button.dataset;
  if (adminFilter) {
    const menu = button.closest('details');
    menu.open = false;
    changeFilters({ [adminFilter]: adminValue });
    menu.querySelector('summary').focus();
    return;
  }
  switch (adminAction) {
    case 'show-orders-workspace':
      if (view.workspace === 'orders' && view.detailId) closeDetail({ focus: false });
      switchWorkspace('orders');
      break;
    case 'show-prices': switchWorkspace('prices'); break;
    case 'show-settings': switchWorkspace('settings'); break;
    case 'all':
      if (button.matches('.admin-nav-item')) closeDetail({ focus: false });
      changeFilters({ query: '', type: '', status: '' });
      if (button === view.clearFilters) view.search.focus({ preventScroll: true });
      else void loadOverview();
      break;
    case 'stat': {
      const selected = button.getAttribute('aria-pressed') === 'true';
      changeFilters({
        query: '', type: !selected && Object.hasOwn(types, adminTarget) ? adminTarget : '',
        status: !selected && Object.hasOwn(statuses, adminTarget) ? adminTarget : '',
      });
      break;
    }
    case 'page': {
      if (requests.has('orders') || view.listQuery !== orderQuery() || button.getAttribute('aria-disabled') === 'true') break;
      const step = Number(adminStep);
      const page = view.page + step;
      if (page < 1 || page > view.totalPages) break;
      view.page = page;
      void loadOrders({ step });
      break;
    }
    case 'detail':
      if (view.detailId !== adminId) void showDetail(adminId);
      break;
    case 'retry-detail': void showDetail(view.detailId); break;
    case 'retry-list':
      if (!requests.has('orders')) void loadOrders();
      break;
    case 'retry-overview': void loadOverview(); break;
    case 'notice': openNotice(button); break;
    case 'retry-notice': void loadNotice(); break;
    case 'agreement':
      view.agreementOrderId = view.detailId;
      void loadAgreement();
      break;
    case 'retry-agreement': void loadAgreement(); break;
    case 'refund-approve': void runRefundAction('approve'); break;
    case 'refund-sync': void runRefundAction('sync'); break;
    case 'refund-reject-open':
      view.refundReview = { orderId: view.detailId, busy: false, rejectOpen: true, rejectReason: '', error: '' };
      rerenderDetailPanel();
      view.panel.querySelector('[data-admin-refund-reject-form] textarea')?.focus();
      break;
    case 'refund-reject-cancel':
      view.refundReview = null;
      rerenderDetailPanel();
      break;
    case 'close':
      if (view.agreementDialog.open) view.agreementDialog.close();
      else if (view.dialog.open) view.dialog.close();
      else closeDetail();
      break;
    case 'show-orders':
      view.dialog.close();
      switchWorkspace('orders');
      closeDetail({ focus: false });
      changeFilters({ query: '', type: '', status: '' });
      break;
    case 'sign-out': void signOut(); break;
    default: break;
  }
});

async function checkSession() {
  if (requests.has('session')) return;
  const request = newRequest('session');
  const focus = document.activeElement?.dataset.adminAction === 'retry-session';
  root.setAttribute('aria-busy', 'true');
  root.innerHTML = '<p class="admin-session-status" role="status">正在检查登录状态…</p>';
  try {
    const { role } = await api('/api/auth/session', { signal: request.signal });
    if (request.signal.aborted) return;
    if (role === 'admin') renderDashboard({ focus });
    else renderLogin('', { focus });
  } catch (error) {
    if (request.signal.aborted) return;
    if (error.status === 401 || error.status === 403) renderLogin('', { focus });
    else {
      root.innerHTML = `<div class="admin-session-status">
        <p role="alert">暂时无法检查登录状态。</p><button type="button" class="admin-text-button" data-admin-action="retry-session">重试</button>
      </div>`;
      if (focus) root.querySelector('button').focus({ preventScroll: true });
    }
  } finally {
    if (completeRequest('session', request)) root.removeAttribute('aria-busy');
  }
}

void api('/api/config').then(({ features }) => {
  testTransactions = features?.demoTransactions === true;
  refundEnabled = features?.refundEnabled === true || testTransactions || features?.hospitalBooking === true;
}).catch(() => {});
void checkSession();

