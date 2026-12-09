(() => {
  const typeLabels = { hospital: '医院陪护', home: '居家陪护' };
  const dateOptions = {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', timeZone: 'Asia/Shanghai',
  };
  const dateFormatter = new Intl.DateTimeFormat('zh-CN', dateOptions);
  const detailDateFormatter = new Intl.DateTimeFormat('zh-CN', { ...dateOptions, year: 'numeric' });
  const amountFormatter = new Intl.NumberFormat('zh-CN', {
    style: 'currency', currency: 'CNY', minimumFractionDigits: 2,
  });
  const renderedRoots = new WeakMap();
  let renderId = 0;

  function escape(value) {
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);
  }

  function date(value, formatter = dateFormatter) {
    const createdAt = new Date(value);
    return Number.isNaN(createdAt.getTime()) ? '—' : formatter.format(createdAt);
  }

  function bedLocation(order) {
    return order.noBed === 'on' ? '暂未分配床位（演示）' : order.bed && `${order.bed} 床`;
  }

  function place(order) {
    if (order.type === 'home') return [order.address, order.floor].filter(Boolean).join(' · ') || '—';
    return [order.department, bedLocation(order)].filter(Boolean).join(' · ') || '—';
  }

  function payment(order) {
    if (order.type === 'home') return '线下确认';
    if (order.payment === 'refunded') return '已退款';
    if (order.payment === 'paid') return '已付款';
    return '—';
  }

  function hospitalAmount(order) {
    return order.type === 'hospital' && typeof order.amount === 'number' && order.amount > 0
      ? amountFormatter.format(order.amount) : '';
  }

  function dialableNumber(phone) {
    const value = String(phone ?? '').trim();
    const number = value.replace(/[ ()-]/g, '');
    return /^\+?\d{7,15}$/.test(number) ? number : '';
  }

  function sortedOrders(orders) {
    return [...orders].sort((first, second) => new Date(second.createdAt) - new Date(first.createdAt));
  }

  function update(root, orders) {
    const mounted = renderedRoots.get(root);
    if (!mounted || !Array.isArray(orders)) return false;
    mounted.refreshOrders(orders);
    return true;
  }

  function unmount(root) {
    renderedRoots.get(root)?.listeners.abort();
    renderedRoots.delete(root);
  }

  function render(root, { mobile, orders, icon, showFrameDialog, orderStatus, statusLabels, onSignOut }) {
    unmount(root);
    const listeners = new AbortController();
    const eventOptions = { signal: listeners.signal };
    let items = sortedOrders(orders);
    const filters = { query: '', type: '', status: '', page: 1 };
    const filterOptions = {
      type: [['', '全部服务'], ...Object.entries(typeLabels)],
      status: [['', '全部状态'], ...Object.entries(statusLabels)],
    };
    const perPage = 6;
    renderId += 1;
    const headingId = `care-admin-detail-${renderId}`;
    const noticeHeadingId = `care-admin-notice-${renderId}`;
    const dialogId = `care-admin-dialog-${renderId}`;
    let detailId = null;
    let detailTrigger = null;
    let dialogTrigger = null;
    let mobileListScroll = 0;
    let mobileOrders = [];
    const dashboardHeader = mobile ? `<header class="admin-header">
      <h1 id="care-admin-list-${renderId}">订单列表</h1>
      <button type="button" class="admin-notice-button" data-admin-action="notice"
        aria-label="新单提醒" aria-haspopup="dialog" aria-controls="${dialogId}">${icon('bell')}</button>
    </header>` : `<header class="admin-header">
      <button type="button" class="admin-signout" data-admin-action="sign-out">退出登录</button>
      <h1>订单管理</h1>
      <button type="button" class="admin-notice-button" data-admin-action="notice" aria-label="新单提醒" aria-haspopup="dialog">${icon('bell')}<span>新单提醒</span></button>
    </header>`;
    const overviewMarkup = `<div class="${mobile ? 'admin-order-tabs' : 'admin-overview'}" aria-label="${mobile ? '订单分类' : '订单概况'}" data-admin-overview></div>`;

    root.classList.toggle('admin-root--mobile', mobile);
    root.innerHTML = `
      <div class="admin-shell">
        ${mobile ? '' : `
          <aside class="admin-sidebar" aria-label="后台导航">
            <div class="admin-identity"><strong>后台管理系统</strong><small>管理员</small></div>
            <nav class="admin-sidebar-nav">
              <button type="button" class="admin-nav-item is-active" data-admin-action="all" aria-current="page">${icon('clipboard')}<span>订单管理</span></button>
              <button type="button" class="admin-nav-item" data-admin-action="notice">${icon('inbox')}<span>新单提醒</span></button>
            </nav>
            <div class="admin-sidebar-foot"><button type="button" class="admin-signout" data-admin-action="sign-out">${icon('user')}退出登录</button></div>
          </aside>`}
        <div class="admin-main">
          ${mobile ? dashboardHeader + overviewMarkup : ''}
          <div class="admin-workspace">
          <div class="admin-content">
            ${mobile ? '' : `<div class="admin-workbar">${dashboardHeader}${overviewMarkup}</div>`}
            <section class="admin-order-section" aria-labelledby="care-admin-list-${renderId}">
              ${mobile ? '' : `<h2 class="admin-sr-only" id="care-admin-list-${renderId}">订单列表</h2>`}
              <div class="admin-filters" aria-label="订单筛选">
                <label class="admin-search">${icon('search')}<input type="search" data-admin-search placeholder="搜索订单号、姓名或电话" aria-label="搜索订单号、姓名或电话" autocomplete="off"></label>
                ${mobile ? `<button type="button" class="admin-filter-trigger" aria-haspopup="dialog" aria-controls="${dialogId}" aria-expanded="false">${icon('filter')}<span>筛选</span></button>`
                  : filterMenu('type') + filterMenu('status')}
              </div>
              <div class="admin-table-tools">
                <span data-admin-result role="status" aria-live="polite"></span><button type="button" class="admin-text-button" data-admin-action="all">清除筛选</button>
              </div>
              <div data-admin-list></div>
              ${mobile ? '<div class="admin-list-end" aria-hidden="true" hidden></div>' : ''}
            </section>
          </div>
          <section class="${mobile ? 'admin-mobile-panel' : 'admin-desktop-detail'}" data-admin-detail-panel aria-labelledby="${headingId}" hidden></section>
          </div>
        </div>
      </div>
      <dialog class="admin-dialog" id="${dialogId}" aria-labelledby="${noticeHeadingId}"></dialog>
    `;

    const filtersElement = root.querySelector('.admin-filters');
    const searchInput = root.querySelector('[data-admin-search]');
    const mobileFilter = root.querySelector('.admin-filter-trigger');
    const listElement = root.querySelector('[data-admin-list]');
    const resultElement = root.querySelector('[data-admin-result]');
    const clearFilters = root.querySelector('.admin-table-tools [data-admin-action="all"]');
    const overview = root.querySelector('[data-admin-overview]');
    const dialog = root.querySelector('.admin-dialog');
    const mobileScrollArea = mobile ? root.closest('.mini-content') : null;
    const panel = root.querySelector('[data-admin-detail-panel]');
    const listEnd = root.querySelector('.admin-list-end');
    if (listEnd) {
      const observer = new IntersectionObserver(entries => {
        if (listEnd.hidden || !panel.hidden || !entries.some(entry => entry.isIntersecting)) return;
        if (listEnd.getBoundingClientRect().top > mobileScrollArea.getBoundingClientRect().bottom) return;
        const start = filters.page * perPage;
        if (start >= mobileOrders.length) return;
        filters.page += 1;
        const end = filters.page * perPage;
        listElement.querySelector('.admin-card-list').insertAdjacentHTML('beforeend', mobileOrders.slice(start, end).map(orderCard).join(''));
        listEnd.hidden = end >= mobileOrders.length;
        if (!listEnd.hidden) {
          observer.unobserve(listEnd);
          observer.observe(listEnd);
        }
      }, { root: mobileScrollArea });
      observer.observe(listEnd);
      listeners.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    }

    function filterMenu(key) {
      const label = filterOptions[key][0][1];
      const content = `<span data-admin-filter-label>${label}</span>${icon('chevron')}`;
      return `<details class="admin-dropdown" data-admin-menu="${key}">
        <summary>${content}</summary>
        <div class="admin-filter-options">${filterOptions[key].map(([value, option]) =>
          `<button type="button" data-admin-filter="${key}" data-admin-value="${value}" aria-pressed="${value === ''}">${option}</button>`
        ).join('')}</div>
      </details>`;
    }

    function renderOverview() {
      const refundCount = items.filter(order => orderStatus(order) === 'refundRequested').length;
      const homeCount = items.filter((order) => order.type === 'home').length;
      const stats = [
        ['clipboard', '全部订单', items.length, ''],
        ['card', '退款申请', refundCount, 'refundRequested'],
        ['hospital', '医院陪护', items.length - homeCount, 'hospital'],
        ['home', '居家预约', homeCount, 'home'],
      ];
      overview.innerHTML = mobile ? [['', '全部'], ...Object.entries(typeLabels)].map(([target, label]) => `
        <button type="button" class="admin-order-tab" data-admin-action="service-tab" data-admin-target="${target}">${label}</button>
      `).join('') : stats.map(([name, label, count, target]) => `
        <button type="button" class="admin-stat" data-admin-action="stat" data-admin-target="${target}">
          <span class="admin-stat-top"><span class="admin-stat-icon">${icon(name)}</span><span>${label}</span></span>
          <strong class="admin-stat-total">${count}</strong>
        </button>`).join('');
      const recent = dialog.querySelector('[data-admin-recent]');
      if (recent) recent.innerHTML = recentOrders();
    }

    function statusBadge(order) {
      const status = orderStatus(order);
      return `<span class="admin-status admin-status--${status}">${statusLabels[status]}</span>`;
    }

    function syncFilters() {
      if (mobileFilter) {
        const active = Boolean(filters.type || filters.status);
        mobileFilter.classList.toggle('is-filtered', active);
        mobileFilter.setAttribute('aria-label', active ? '筛选，已有选中条件' : '筛选订单');
      }
      filtersElement.querySelectorAll('[data-admin-menu]').forEach((menu) => {
        const key = menu.dataset.adminMenu;
        const selected = filters[key];
        menu.querySelector('[data-admin-filter-label]').textContent = filterOptions[key].find(([value]) => value === selected)[1];
        menu.querySelectorAll('[data-admin-filter]').forEach((option) => {
          option.setAttribute('aria-pressed', String(option.dataset.adminValue === selected));
        });
      });
      syncStats();
    }

    function syncStats() {
      let active = filters.type || filters.status;
      if (mobile) active = filters.type;
      else if (filters.query.trim() || (filters.type && filters.status)) active = null;
      overview.querySelectorAll('[data-admin-target]').forEach((stat) => {
        stat.setAttribute('aria-pressed', String(stat.dataset.adminTarget === active));
      });
    }

    function row(order) {
      const id = escape(order.id);
      const kind = order.type === 'home' ? 'home' : 'hospital';
      return `<tr role="row"${order.id === detailId ? ' class="admin-row-selected"' : ''}>
        <td class="admin-column-reference" role="cell"><strong class="admin-cell-text admin-order-id">${id}</strong></td>
        <td class="admin-column-kind" role="cell"><span class="admin-service admin-service--${kind}"><span class="admin-table-service-icon">${icon(kind)}</span>${typeLabels[order.type]}</span></td>
        <td class="admin-column-contact" role="cell"><span class="admin-cell-text"><span class="admin-card-field-label">联系人</span><strong>${escape(order.contact || '—')}</strong></span></td>
        <td class="admin-column-patient" role="cell"><span class="admin-cell-text"><span class="admin-card-field-label">被照护人</span>${escape(order.patient || '—')}</span></td>
        <td class="admin-column-place" role="cell"><span class="admin-cell-text">${escape(place(order))}</span></td>
        <td class="admin-column-status" role="cell">${statusBadge(order)}</td>
        <td class="admin-column-action" role="cell"><button type="button" class="admin-row-link" data-admin-action="detail" data-admin-id="${id}">查看详情${icon('chevron')}<span class="admin-sr-only"> ${id}</span></button></td>
        <td class="admin-column-time" role="cell"><time datetime="${escape(order.createdAt)}">${date(order.createdAt)}</time></td>
      </tr>`;
    }

    function orderCard(order) {
      const id = escape(order.id);
      const phone = dialableNumber(order.phone);
      const isHome = order.type === 'home';
      const amount = hospitalAmount(order);
      return `<article class="admin-order-card">
        <header class="admin-card-top">
          <h3 class="admin-card-type"><span class="admin-card-icon admin-card-icon--${order.type}">${icon(isHome ? 'home' : 'bed')}</span>${typeLabels[order.type]}</h3>
          ${statusBadge(order)}
        </header>
        <ul class="admin-card-details">
          <li>${icon(isHome ? 'pin' : 'hospital')}<strong class="admin-card-place">${escape(place(order))}</strong></li>
          <li>${icon('calendar')}<time class="admin-card-time" datetime="${escape(order.createdAt)}">${date(order.createdAt, detailDateFormatter)}</time></li>
          <li>${icon('user')}<span class="admin-card-person"><span>被照护人 <strong>${escape(order.patient || '—')}</strong></span><span>联系人 <strong>${escape(order.contact || '—')}</strong></span></span></li>
          ${amount ? `<li class="admin-card-amount">${icon('card')}<span><strong>${amount}</strong> <small>演示金额</small></span></li>` : ''}
        </ul>
        <footer class="admin-card-actions">
          <button type="button" class="admin-card-button" data-admin-action="detail" data-admin-id="${id}">订单详情<span class="admin-sr-only"> ${id}</span></button>
          ${phone ? `<a class="admin-card-call" href="tel:${escape(phone)}" aria-label="拨打联系人${escape(order.contact || '')}的电话">${icon('phone')}<span>联系</span></a>` : ''}
        </footer>
      </article>`;
    }

    function renderList({ fromTop = false } = {}) {
      if (mobile && fromTop) mobileScrollArea.scrollTop = 0;
      const needle = filters.query.trim().toLocaleLowerCase();
      clearFilters.disabled = !(needle || filters.type || filters.status);
      const filtered = items.filter((order) => (
        (!filters.type || order.type === filters.type)
        && (!filters.status || orderStatus(order) === filters.status)
        && (!needle || [order.id, order.contact, order.patient, order.phone].some((value) => String(value ?? '').toLocaleLowerCase().includes(needle)))
      ));
      const total = Math.max(1, Math.ceil(filtered.length / perPage));
      filters.page = Math.min(filters.page, total);
      resultElement.textContent = `共 ${filtered.length} 笔订单`;
      if (mobile) {
        mobileOrders = filtered;
        listEnd.hidden = filters.page * perPage >= mobileOrders.length;
      }
      if (!filtered.length) {
        listElement.innerHTML = `<div class="admin-empty">${icon('inbox')}<strong>暂无符合条件的订单</strong><span>可以修改搜索词或清除筛选。</span></div>`;
        return;
      }
      if (mobile) {
        listElement.innerHTML = `<div class="admin-card-list">${mobileOrders.slice(0, filters.page * perPage).map(orderCard).join('')}</div>`;
        return;
      }
      const current = filtered.slice((filters.page - 1) * perPage, filters.page * perPage);
      const pagination = `<div class="admin-pagination" aria-label="订单分页">
        <button type="button" class="admin-page-button" data-admin-action="page" data-admin-step="-1" ${filters.page === 1 ? 'disabled' : ''} aria-label="上一页">${icon('left')}</button>
        <span>第 ${filters.page} / ${total} 页</span>
        <button type="button" class="admin-page-button" data-admin-action="page" data-admin-step="1" ${filters.page === total ? 'disabled' : ''} aria-label="下一页">${icon('chevron')}</button>
      </div>`;
      listElement.innerHTML = `<div class="admin-table-frame" tabindex="0" role="region" aria-label="订单表格">
        <table class="admin-table" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader" class="admin-column-reference">订单号</th>
              <th scope="col" role="columnheader" class="admin-column-kind">服务类型</th>
              <th scope="col" role="columnheader" class="admin-column-contact">联系人</th>
              <th scope="col" role="columnheader" class="admin-column-patient">被照护人</th>
              <th scope="col" role="columnheader" class="admin-column-place">服务地点</th>
              <th scope="col" role="columnheader" class="admin-column-status">订单状态</th>
              <th scope="col" role="columnheader" class="admin-column-action">操作</th>
              <th scope="col" role="columnheader" class="admin-column-time" aria-sort="descending">提交时间 <span aria-hidden="true">↓</span></th>
            </tr>
          </thead>
          <tbody role="rowgroup">${current.map(row).join('')}</tbody>
        </table>
      </div>${pagination}`;
    }

    function resetFilters(type = '', status = '') {
      Object.assign(filters, { query: '', type, status, page: 1 });
      searchInput.value = '';
      syncFilters();
      renderList({ fromTop: true });
    }

    function openPanel(content, trigger) {
      detailTrigger = trigger;
      if (mobile && panel.hidden) mobileListScroll = mobileScrollArea.scrollTop;
      panel.innerHTML = content;
      root.classList.add('admin-has-panel');
      panel.hidden = false;
      if (mobile) mobileScrollArea.scrollTop = 0;
      panel.querySelector('[data-admin-action="close"]').focus({ preventScroll: mobile });
    }

    function closeDetail() {
      if (panel.hidden) return;
      panel.hidden = true;
      root.classList.remove('admin-has-panel');
      listElement.querySelector('.admin-row-selected')?.classList.remove('admin-row-selected');
      detailId = null;
      if (mobile) mobileScrollArea.scrollTop = mobileListScroll;
      const focusTarget = detailTrigger?.isConnected ? detailTrigger : searchInput;
      focusTarget.focus({ preventScroll: mobile });
    }

    function panelHeader(title, subtitle, id = headingId) {
      return `<div class="admin-panel-header"><div><h2 id="${id}">${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div><button type="button" class="admin-icon-button" data-admin-action="close" aria-label="关闭">${icon('close')}</button></div>`;
    }

    function field(label, value, wide = false) {
      return `<div${wide ? ' class="admin-detail-wide"' : ''}><dt>${label}</dt><dd>${escape(value || '—')}</dd></div>`;
    }

    function detailGroup(label, fields, iconName) {
      const mark = iconName ? `<span class="admin-detail-section-icon">${icon(iconName)}</span>` : '';
      return `<section class="admin-detail-group"><h3>${mark}${label}</h3><dl class="admin-detail-grid">${fields}</dl></section>`;
    }

    function detailMarkup(order) {
      const phoneValue = dialableNumber(order.phone);
      const kind = order.type === 'home' ? 'home' : 'hospital';
      const status = orderStatus(order);
      const amount = hospitalAmount(order);
      const details = order.type === 'hospital'
        ? field('住院信息', place(order)) + field('自理程度', order.selfCare) + field('期望护工性别', order.gender)
        : `${field('服务地址', order.address, true)}${order.floor ? field('楼层或门牌补充', order.floor) : ''}${order.selfCare ? field('自理程度', order.selfCare) : ''}`;
      const heading = mobile ? `<header class="admin-panel-header admin-detail-header admin-mobile-detail-header">
        <button type="button" class="admin-icon-button" data-admin-action="close" aria-label="返回订单列表">${icon('left')}</button>
        <h2 id="${headingId}">订单详情</h2>
      </header>` : panelHeader('订单详情', escape(order.id));
      const contact = field('联系人', order.contact) + field('联系电话', order.phone);
      const service = field('被照护人', order.patient) + details + (order.note ? field('下单备注', order.note, true) : '');
      const record = field('订单编号', order.id) + field('提交时间', date(order.createdAt, detailDateFormatter)) + field('付款情况', payment(order)) + (amount ? field('演示金额', amount) : '')
        + (order.refundReason ? field('退款原因', order.refundReason, true) : '');
      const actions = `<div class="admin-panel-actions">
          ${phoneValue ? `<a class="admin-primary-button" data-admin-call href="tel:${escape(phoneValue)}">${icon('phone')}拨打电话</a>` : ''}
          ${!phoneValue ? '<button type="button" class="admin-outline-button" data-admin-action="close">返回列表</button>' : ''}
        </div>`;
      const refundNote = status === 'refundRequested' ? '<p class="admin-note">退款申请已收到。退款条件和审核权限待确认。</p>' : '';
      const summary = mobile ? `<div class="admin-order-summary admin-order-summary--${status}">
          <span class="admin-order-summary-icon">${icon(status === 'refundRequested' ? 'clock' : 'check')}</span>
          <strong>${statusLabels[status]}</strong>${refundNote}
        </div>` : `<div class="admin-desktop-status"><span>订单状态</span>${statusBadge(order)}</div>${refundNote}`;
      return `${heading}
        <div class="admin-panel-body">
          ${summary}
          ${detailGroup('服务信息', field('服务类型', typeLabels[order.type]) + service, kind === 'hospital' ? 'bed' : 'home')}
          ${detailGroup('联系人信息', contact, 'user')}
          ${detailGroup('订单信息', record, 'clipboard')}
        </div>
        ${actions}`;
    }

    function detail(order, trigger = detailTrigger) {
      listElement.querySelector('.admin-row-selected')?.classList.remove('admin-row-selected');
      trigger?.closest('tr')?.classList.add('admin-row-selected');
      detailId = order.id;
      openPanel(detailMarkup(order), trigger);
    }

    function findDetailsButton(id) {
      return [...listElement.querySelectorAll('[data-admin-id]')].find((element) => element.dataset.adminId === id);
    }

    function refreshOrders(orders) {
      items = sortedOrders(orders);
      renderOverview();
      syncStats();
      renderList();

      if (!detailId || panel.hidden) return;
      detailTrigger = findDetailsButton(detailId) || searchInput;
      const order = items.find((item) => item.id === detailId);
      if (!order) {
        closeDetail();
        return;
      }

      const active = root.ownerDocument.activeElement;
      const hadPanelFocus = panel.contains(active);
      const action = active?.dataset.adminAction;
      const wasCall = active?.hasAttribute('data-admin-call');
      const scrollTop = panel.querySelector('.admin-panel-body').scrollTop;
      panel.innerHTML = detailMarkup(order);
      if (hadPanelFocus) {
        const control = wasCall ? panel.querySelector('[data-admin-call]') :
          [...panel.querySelectorAll('[data-admin-action]')].find((button) => button.dataset.adminAction === action);
        (control || panel.querySelector('[data-admin-action="close"]'))?.focus({ preventScroll: true });
      }
      panel.querySelector('.admin-panel-body').scrollTop = scrollTop;
    }

    function recentOrders() {
      if (!items.length) return '<p class="admin-notice-empty">暂无订单</p>';
      return `<ul class="admin-recent-orders">${items.slice(0, 3).map(order => {
        const summary = `<span><strong>${mobile ? escape(place(order)) : typeLabels[order.type]}</strong>
          <small>${mobile ? `${typeLabels[order.type]} · ${escape(order.contact || '联系人未填')}` : escape(order.id)}</small></span>
          <time datetime="${escape(order.createdAt)}">${date(order.createdAt)}</time>`;
        return `<li>${mobile ? `<button type="button" class="admin-recent-order-button" data-admin-action="recent-detail" data-recent-id="${escape(order.id)}">${summary}${icon('chevron')}</button>` : summary}</li>`;
      }).join('')}</ul>`;
    }

    function openNotice(trigger) {
      dialogTrigger = trigger;
      const notice = `${panelHeader('新单提醒', '最近提交的订单', noticeHeadingId)}
        <div class="admin-panel-body">
          <div data-admin-recent>${recentOrders()}</div>
          <p class="admin-note">正式提醒渠道及接收账号待确认。</p>
        </div>
        <div class="admin-panel-actions"><button type="button" class="admin-primary-button" data-admin-action="show-orders">查看全部订单</button></div>`;
      if (mobile) {
        dialog.innerHTML = `<section class="admin-notice-sheet">${notice}</section>`;
        showFrameDialog(dialog, root.closest('.device-screen'));
      } else {
        dialog.innerHTML = notice;
        dialog.showModal();
      }
    }

    function openMobileFilter(trigger) {
      dialogTrigger = trigger;
      trigger.setAttribute('aria-expanded', 'true');
      const fieldset = (key, title) => `<fieldset class="admin-sheet-group">
        <legend>${title}</legend>
        <div>${filterOptions[key].map(([value, label]) => `<label>
          <input class="admin-sr-only" type="radio" name="${key}" value="${value}"${value === filters[key] ? ' checked' : ''}>
          <span>${label}</span>
        </label>`).join('')}</div>
      </fieldset>`;
      dialog.innerHTML = `<section class="admin-notice-sheet">
        ${panelHeader('筛选订单', '', noticeHeadingId)}
        <form data-admin-filter-form>
          <div class="admin-sheet-options">
            ${fieldset('type', '服务类型')}
            ${fieldset('status', '订单状态')}
          </div>
          <div class="admin-panel-actions"><button type="submit" class="admin-primary-button">查看结果</button></div>
        </form>
      </section>`;
      showFrameDialog(dialog, root.closest('.device-screen'));
    }

    dialog.addEventListener('submit', (event) => {
      if (!event.target.matches('[data-admin-filter-form]')) return;
      event.preventDefault();
      const selection = new FormData(event.target);
      Object.assign(filters, { type: selection.get('type'), status: selection.get('status'), page: 1 });
      syncFilters();
      renderList({ fromTop: true });
      dialog.close();
    }, eventOptions);

    searchInput.addEventListener('input', () => {
      filters.query = searchInput.value;
      filters.page = 1;
      syncStats();
      renderList({ fromTop: true });
    }, eventOptions);
    dialog?.addEventListener('close', () => {
      if (dialogTrigger?.matches('.admin-filter-trigger')) dialogTrigger.setAttribute('aria-expanded', 'false');
      dialogTrigger?.focus({ preventScroll: true });
    }, eventOptions);
    dialog.addEventListener('click', event => {
      if (mobile && event.target === dialog) dialog.close();
    }, eventOptions);
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!dialog.open) closeDetail();
      filtersElement.querySelectorAll('[data-admin-menu][open]').forEach((menu) => {
        menu.open = false;
        menu.querySelector('summary').focus();
      });
    }, eventOptions);
    root.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      filtersElement.querySelectorAll('[data-admin-menu][open]').forEach((menu) => {
        if (!menu.contains(event.target)) menu.open = false;
      });
      if (!button) return;

      if (button.matches('.admin-filter-trigger')) {
        openMobileFilter(button);
        return;
      }

      if (button.dataset.adminFilter) {
        filters[button.dataset.adminFilter] = button.dataset.adminValue;
        filters.page = 1;
        const menu = button.closest('details');
        menu.open = false;
        menu.querySelector('summary').focus();
        syncFilters();
        renderList();
        return;
      }

      switch (button.dataset.adminAction) {
        case 'sign-out':
          onSignOut?.();
          break;
        case 'all':
          if (button.matches('.admin-nav-item')) closeDetail();
          resetFilters();
          if (button === clearFilters) searchInput.focus({ preventScroll: true });
          break;
        case 'service-tab':
          filters.type = button.dataset.adminTarget;
          filters.page = 1;
          syncFilters();
          renderList({ fromTop: true });
          break;
        case 'stat': {
          const target = button.dataset.adminTarget;
          if (!mobile && button.getAttribute('aria-pressed') === 'true') resetFilters();
          else resetFilters(typeLabels[target] ? target : '', statusLabels[target] ? target : '');
          break;
        }
        case 'page': {
          const step = Number(button.dataset.adminStep);
          filters.page += step;
          renderList();
          const selector = `[data-admin-step="${step}"]:not(:disabled)`;
          (listElement.querySelector(selector) || listElement.querySelector('.admin-page-button:not(:disabled)'))?.focus();
          break;
        }
        case 'detail': {
          const order = items.find((item) => item.id === button.dataset.adminId);
          if (order) detail(order, button);
          break;
        }
        case 'recent-detail': {
          const order = items.find(item => item.id === button.dataset.recentId);
          if (!order) break;
          const noticeTrigger = dialogTrigger;
          dialog.addEventListener('close', () => detail(order, noticeTrigger), { ...eventOptions, once: true });
          dialog.close();
          break;
        }
        case 'notice':
          openNotice(button);
          break;
        case 'close':
          if (dialog.open) dialog.close();
          else closeDetail();
          break;
        case 'show-orders':
          dialog.close();
          closeDetail();
          resetFilters();
          break;
        default:
          break;
      }
    }, eventOptions);

    renderOverview();
    syncFilters();
    renderList();
    renderedRoots.set(root, { listeners, refreshOrders });
  }

  window.CareAdmin = { render, update, unmount };
})();
