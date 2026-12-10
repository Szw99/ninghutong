import { icon } from './demo-icons.js';
import { agreementSignatureDetails, signaturePathMarkup } from './hospital-admin.js';
import {
  amountFormat, date, escape, fullDate, isTestOrder, serviceName, statusBadge, statuses, testStatuses,
} from './order-format.js';

export function listMessage(title, copy, retry = false) {
  return `<div class="admin-empty">${icon('inbox')}<strong>${title}</strong><span>${copy}</span>
    ${retry ? '<button type="button" class="admin-text-button" data-admin-action="retry-list">重新加载</button>' : ''}</div>`;
}

function orderRowMarkup(order, { detailId, testTransactions }) {
  const id = escape(order.id);
  const kind = order.type === 'home' ? 'home' : 'hospital';
  const quote = order.hospitalQuote;
  const prepaid = kind === 'hospital' && quote?.prepaidDays;
  return `<tr role="row"${order.id === detailId ? ' class="admin-row-selected"' : ''}${prepaid ? ' data-prepaid' : ''}>
    <td class="admin-column-reference" role="cell"><span class="admin-card-field-label">订单号</span><strong class="admin-cell-text admin-order-id">${id}</strong></td>
    <td class="admin-column-kind" role="cell"><span class="admin-service admin-service--${kind}"><span class="admin-table-service-icon">${icon(kind)}</span>${serviceName(order)}</span></td>
    <td class="admin-column-contact" role="cell"><span class="admin-cell-text"><span class="admin-card-field-label">联系人</span><strong>${escape(order.contact || '—')}</strong></span></td>
    <td class="admin-column-patient" role="cell"><span class="admin-cell-text"><span class="admin-card-field-label">被照护人</span>${escape(order.patient || '—')}</span></td>
    <td class="admin-column-place" role="cell"><span class="admin-cell-text">${escape(order.location || '—')}</span></td>
    <td class="admin-column-start-date" role="cell"><span class="admin-card-field-label">开始日期</span>${prepaid ? escape(quote.startDate) : '—'}</td>
    <td class="admin-column-prepaid-days" role="cell"><span class="admin-card-field-label">预付天数</span>${prepaid ? escape(quote.prepaidDays) + ' 天' : '—'}</td>
    <td class="admin-column-prepaid-amount" role="cell"><span class="admin-card-field-label">${isTestOrder(order, testTransactions) ? '测试预付' : '预付金额'}</span><span class="admin-prepaid-value">${prepaid ? amountFormat.format(order.amount) : '—'}</span></td>
    <td class="admin-column-status" role="cell">${statusBadge(order, testTransactions)}</td>
    <td class="admin-column-time" role="cell"><time datetime="${escape(order.createdAt)}">${date(order.createdAt)}</time></td>
    <td class="admin-column-action" role="cell"><button type="button" class="admin-row-link" data-admin-action="detail" data-admin-id="${id}">查看详情${icon('chevron')}<span class="admin-sr-only"> ${id}</span></button></td>
  </tr>`;
}

export function ordersTableMarkup(orders, { page, totalPages, filtered, detailId, testTransactions }) {
  if (!orders.length) {
    return filtered
      ? listMessage('暂无符合条件的订单', '可以修改搜索词或清除筛选。')
      : listMessage('暂无订单', '');
  }
  return `<div class="admin-table-frame" tabindex="0" role="region" aria-label="订单表格">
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
      <tbody role="rowgroup">${orders.map((order) => orderRowMarkup(order, { detailId, testTransactions })).join('')}</tbody>
    </table>
  </div>
  <div class="admin-pagination" aria-label="订单分页">
    <button type="button" class="admin-page-button" data-admin-action="page" data-admin-step="-1" ${page <= 1 ? 'disabled' : ''} aria-label="上一页">${icon('left')}</button>
    <span>第 ${page} / ${totalPages} 页</span>
    <button type="button" class="admin-page-button" data-admin-action="page" data-admin-step="1" ${page >= totalPages ? 'disabled' : ''} aria-label="下一页">${icon('chevron')}</button>
  </div>`;
}

export function panelHeader(title, subtitle, id, feedback = '') {
  return `<div class="admin-panel-header"><div><h2 id="${id}">${title}</h2>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}${feedback}</div><button type="button" class="admin-icon-button" data-admin-action="close" aria-label="关闭">${icon('close')}</button></div>`;
}

function field(label, value, wide = false) {
  return `<div${wide ? ' class="admin-detail-wide"' : ''}><dt>${label}</dt><dd>${escape(value || '—')}</dd></div>`;
}

function prepaidAmountField(quote, testOrder) {
  return field(testOrder ? '测试预付金额' : '预付金额', amountFormat.format(quote.totalCents / 100));
}

function scheduleFields(quote) {
  return quote?.prepaidDays ? field('护理开始日期', quote.startDate) + field('预付天数', quote.prepaidDays + ' 天') : '';
}

export function detailPageBar(order, feedback = '') {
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

function refundSectionMarkup(order, { refundEnabled, refundReview }) {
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
  const reviewState = refundReview?.orderId === order.id ? refundReview : null;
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

export function detailMarkup(order, { testTransactions, refundEnabled, refundReview }) {
  const hospital = order.type === 'hospital';
  const testOrder = isTestOrder(order, testTransactions);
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
      ${refundSectionMarkup(order, { refundEnabled, refundReview })}
      ${detailCard('服务与照护信息', serviceFields, hospital ? 'bed' : 'home')}
      ${detailCard('联系人与订单计费', billingFields, 'clipboard')}
    </div>`;
}

export function agreementHeaderMarkup() {
  return `<header class="admin-panel-header admin-agreement-header">
      <div><h2 id="care-admin-agreement">服务知情同意书</h2></div>
      <button type="button" class="admin-icon-button" data-admin-action="close" aria-label="关闭">${icon('close')}</button>
    </header>`;
}

function agreementClauseTitle(title) {
  const text = String(title || '').trim();
  if (!text) return '';
  return text.endsWith('。') ? text : `${text}。`;
}

export function agreementMarkup(evidence) {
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

  return `${agreementHeaderMarkup()}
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
