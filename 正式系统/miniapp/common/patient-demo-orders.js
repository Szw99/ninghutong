const { getConfig } = require('./api');
const { environment } = require('./config');
const { withDisplay } = require('./order');

const demoAmount = '¥200.00';

async function enabled() {
  if (!environment().local) return false;
  try {
    const { features } = await getConfig();
    return !!features && features.demoTransactions === true;
  } catch {
    return false;
  }
}

function orderLocation(order) {
  if (order.type === 'hospital' && order.department) {
    const bed = order.noBed ? '暂未分配床位' : order.bed ? order.bed + ' 床' : '';
    return [order.department, bed].filter(Boolean).join(' · ');
  }
  if (order.type === 'home' && order.address) {
    return [order.address, order.floor].filter(Boolean).join(' ');
  }
  return order.location || '';
}

function canRequestRefund(order) {
  return order.type === 'hospital' && order.status === 'paid' && order.payment === 'paid'
    && (!order.refund || order.refund.status === 'rejected')
    && !order.refundReason;
}

function displayPatientOrder(order) {
  const amount = order.payment === 'paid' && Number.isFinite(order.amount)
    ? '¥' + order.amount.toFixed(2)
    : '';
  return {
    ...withDisplay(order),
    patientLocation: orderLocation(order),
    displayPayment: order.payment === 'paid' ? [order.demo ? '未扣款' : '已付款', amount].filter(Boolean).join(' · ')
      : order.payment === 'refunded' ? (order.demo ? '无款项退回' : '已退款') : '—'
  };
}

module.exports = { demoAmount, enabled, orderLocation, canRequestRefund, displayPatientOrder };
