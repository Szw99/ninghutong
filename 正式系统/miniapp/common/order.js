const statuses = {
  reserved: '预约成功',
  paid: '支付成功',
  refundRequested: '退款申请中',
  refunded: '已退款',
  submitted: '订单提交成功'
};
const unpaidOrderStatuses = { paid: '订单确认成功', refundRequested: '退款申请中', refunded: '退款流程已完成' };

const orderFollowUp = {
  reserved: '护理公司将来电确认。',
  paid: '护理公司将来电安排护工。',
  testPaid: '订单已确认，本次未扣款。'
};

function orderStatusLabel(status, demo = false) {
  return (demo && unpaidOrderStatuses[status]) || statuses[status] || statuses.submitted;
}

function withDisplay(order) {
  const created = new Date(order.createdAt);
  const timeText = Number.isFinite(created.getTime())
    ? new Date(created.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ')
    : '';
  return {
    ...order,
    typeText: order.type === 'hospital' ? '医院陪护' : '居家陪护',
    statusText: orderStatusLabel(order.status, order.demo),
    timeText
  };
}

function mergeOrders(current, incoming) {
  const seen = new Set(current.map(order => order.id));
  return current.concat(incoming.filter(order => {
    if (seen.has(order.id)) return false;
    seen.add(order.id);
    return true;
  }).map(withDisplay));
}

function openDetail(role, id) {
  wx.navigateTo({ url: '/pages/detail/index?role=' + role + '&id=' + encodeURIComponent(id) });
}

function dial(value) {
  if (!value) return;
  const result = value.replace(/[ ()-]/g, '');
  if (!/^\+?[0-9]{7,15}$/.test(result)) {
    wx.showToast({ title: '可在详情查看联系电话', icon: 'none' });
    return;
  }
  wx.makePhoneCall({ phoneNumber: result });
}

module.exports = { orderStatusLabel, orderFollowUp, withDisplay, mergeOrders, openDetail, dial };
