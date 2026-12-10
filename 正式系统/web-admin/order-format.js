export const types = { hospital: '医院陪护', home: '居家陪护' };

export const statuses = {
  paid: '支付成功',
  reserved: '预约成功',
  refundRequested: '退款申请中',
  refunded: '已退款',
  submitted: '订单提交成功',
};

export const testStatuses = {
  paid: '测试支付成功',
  refundRequested: '测试退款申请',
  refunded: '测试已退款',
};

export const filterOptions = {
  type: [['', '全部服务'], ...Object.entries(types)],
  status: [['', '全部状态'], ...Object.entries(statuses)],
};

export const overviewCards = [
  ['clipboard', '全部订单', 'all', ''],
  ['card', '退款申请', 'refundRequested', 'refundRequested'],
  ['hospital', '医院陪护', 'hospital', 'hospital'],
  ['home', '居家预约', 'home', 'home'],
];

const dateOptions = {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  hourCycle: 'h23', timeZone: 'Asia/Shanghai',
};

export const shortDate = new Intl.DateTimeFormat('zh-CN', dateOptions);
export const fullDate = new Intl.DateTimeFormat('zh-CN', { ...dateOptions, year: 'numeric' });
export const amountFormat = new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency: 'CNY', minimumFractionDigits: 2,
});

export function escape(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (character) => entities[character]);
}

export function date(value, formatter = shortDate) {
  const createdAt = new Date(value);
  return !value || Number.isNaN(createdAt.getTime()) ? '—' : formatter.format(createdAt);
}

export function orderStatus(order) {
  return Object.hasOwn(statuses, order.status) ? order.status : 'submitted';
}

export function serviceName(order) {
  return Object.hasOwn(types, order.type) ? types[order.type] : '—';
}

export function isTestOrder(order, testTransactions = false) {
  return order.demo === true || (testTransactions && order.type === 'hospital');
}

export function statusBadge(order, testTransactions = false) {
  const status = orderStatus(order);
  const label = isTestOrder(order, testTransactions) ? testStatuses[status] || statuses[status] : statuses[status];
  return `<span class="admin-status admin-status--${status}">${label}</span>`;
}
