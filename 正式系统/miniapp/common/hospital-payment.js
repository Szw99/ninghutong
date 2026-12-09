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
  wx.removeStorageSync(storagePrefix + identity);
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

async function payHospital({ identity, values, onStage }) {
  const previous = pendingHospitalPayment(identity);
  if (!previous && !values) throw { message: '没有待处理的付款。' };
  const key = previous || requestKey();
  if (!previous) wx.setStorageSync(storagePrefix + identity, key);
  const send = (path, data) => authenticated('patient', path, {
    method: 'POST', data, key, expectedIdentity: identity
  });
  let current;
  try {
    current = previous
      ? await send(payPath + '/query', { requestKey: key, resume: true })
      : await send(payPath, values);
  } catch (error) {
    if (error.code === 'HOSPITAL_PAYMENT_CLOSED' || (previous && error.status === 404)
        || (!previous && error.status >= 400 && error.status < 500 && error.code !== 'IDEMPOTENCY_CONFLICT')) {
      clearHospitalPayment(identity);
    }
    throw error;
  }
  if (current.order) return current.order;
  if (!current.payment) throw { message: '暂时无法打开微信收银台，请稍后重试。' };
  onStage('cashier');
  const outcome = await requestPayment(current.payment);
  onStage('checking');
  const result = await send(payPath + '/query', { id: current.orderId }).catch(error => {
    if (error.code === 'HOSPITAL_PAYMENT_CLOSED') clearHospitalPayment(identity);
    throw error;
  });
  if (result.order) return result.order;
  throw { message: outcome === 'cancelled' ? '你已取消付款，可以继续上笔付款。' : '付款结果待确认，请稍后查看。' };
}

module.exports = { pendingHospitalPayment, clearHospitalPayment, payHospital };
