const { authenticated } = require('./session');
const { requestKey } = require('./appointment');

const storagePrefix = 'care.hospital.payment.';
const payPath = '/patient/hospital-payments';

function pendingHospitalPayment(identity) {
  if (!identity) return '';
  const key = wx.getStorageSync(storagePrefix + identity);
  return typeof key === 'string' ? key : '';
}

function clearHospitalPayment(identity) {
  if (identity) wx.removeStorageSync(storagePrefix + identity);
}

function requestPayment(parameters) {
  return new Promise(resolve => {
    wx.requestPayment({
      ...parameters,
      success: () => resolve('completed'),
      fail: error => resolve(/cancel/i.test(error?.errMsg || '') ? 'cancelled' : 'unknown')
    });
  });
}

function formatRemainingText(remainingSeconds) {
  const minutes = Math.max(1, Math.ceil((Number(remainingSeconds) || 0) / 60));
  return '剩 ' + minutes + ' 分钟';
}

async function listPendingHospitalPayments(identity) {
  const data = await authenticated('patient', payPath + '/pending', { expectedIdentity: identity });
  const payments = Array.isArray(data?.payments) ? data.payments : [];
  return payments.map(item => ({ ...item, remainingText: formatRemainingText(item.remainingSeconds) }));
}

async function closeHospitalPayment(id, identity, pendingKey) {
  const result = await authenticated('patient', payPath + '/close', {
    method: 'POST', data: { id }, expectedIdentity: identity
  });
  if (identity && (!pendingKey || pendingHospitalPayment(identity) === pendingKey)) {
    clearHospitalPayment(identity);
  }
  return result;
}

async function payHospital({ identity, values, orderId, requestKey: targetKey, onStage }) {
  const previous = targetKey || (orderId ? '' : pendingHospitalPayment(identity));
  if (!orderId && !previous && !values) throw { message: '没有待处理的付款。' };
  const key = previous || (orderId ? '' : requestKey());
  if (!orderId && !previous) wx.setStorageSync(storagePrefix + identity, key);
  const send = (path, data) => authenticated('patient', path, {
    method: 'POST', data, ...(key ? { key } : {}), expectedIdentity: identity
  });
  let current;
  try {
    current = orderId
      ? await send(payPath + '/query', { id: orderId, resume: true })
      : previous
        ? await send(payPath + '/query', { requestKey: key, resume: true })
        : await send(payPath, values);
  } catch (error) {
    if (error.code === 'HOSPITAL_PAYMENT_CLOSED' || ((previous || orderId) && error.status === 404)
        || (!previous && !orderId && error.status >= 400 && error.status < 500 && error.code !== 'IDEMPOTENCY_CONFLICT')) {
      clearHospitalPayment(identity);
    }
    throw error;
  }
  if (current.order) {
    clearHospitalPayment(identity);
    return current.order;
  }
  if (!current.payment) throw { message: '暂时无法打开微信收银台，请稍后重试。' };
  onStage?.('cashier');
  const outcome = await requestPayment(current.payment);
  onStage?.('checking');
  const result = await send(payPath + '/query', { id: current.orderId }).catch(error => {
    if (error.code === 'HOSPITAL_PAYMENT_CLOSED') clearHospitalPayment(identity);
    throw error;
  });
  if (result.order) {
    clearHospitalPayment(identity);
    return result.order;
  }
  throw { message: outcome === 'cancelled' ? '你已取消付款，30 分钟内可继续付款。' : '付款结果待确认，请稍后查看。' };
}

module.exports = {
  pendingHospitalPayment, clearHospitalPayment, listPendingHospitalPayments, closeHospitalPayment, payHospital, formatRemainingText
};
