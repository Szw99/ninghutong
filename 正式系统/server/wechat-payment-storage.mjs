import { hospitalScheduleFrom } from './hospital-checkout.mjs';
import { createHospitalQuote, requireHospitalCheckout } from './hospital-storage.mjs';
import { RequestError } from './validation.mjs';

const openIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const transactionIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const availableNoticeStatuses = ['sent', 'retry', 'failed', 'uncertain', 'skipped'];
export const noticeLeaseMs = 60_000;

export function requireWechatOpenId(openid) {
  if (typeof openid !== 'string' || !openIdPattern.test(openid)) {
    throw new RequestError(422, 'WECHAT_PAYMENT_IDENTITY_REQUIRED', '请重新进行微信登录后再付款。');
  }
}

export function requirePaymentCheckout(checkout, openid) {
  requireWechatOpenId(openid);
  requireHospitalCheckout(checkout);
  hospitalScheduleFrom(checkout.schedule || {}, { required: true });
}

export function createWechatPaymentQuote(catalog, checkout) {
  const quote = createHospitalQuote(catalog, checkout);
  if (quote.totalCents > 2_147_483_647) {
    throw new RequestError(422, 'WECHAT_PAYMENT_AMOUNT_LIMIT', '预付金额超出微信支付限额，请调整预付天数。');
  }
  return quote;
}

export function paymentRecord(row) {
  return row ? {
    id: row.order_id,
    openid: row.openid,
    totalCents: Number(row.total_cents),
    transactionId: row.transaction_id,
  } : null;
}

export function paymentProofMismatch() {
  return new RequestError(409, 'PAYMENT_PROOF_MISMATCH', '支付结果与该笔订单不一致。');
}

export function requirePaymentProof(row, { transactionId, openid, totalCents }) {
  if (typeof transactionId !== 'string' || !transactionIdPattern.test(transactionId)
      || row.openid !== openid || Number(row.total_cents) !== totalCents
      || (row.transaction_id !== null && row.transaction_id !== transactionId)) {
    throw paymentProofMismatch();
  }
}

export function paidHospitalValues(fields, totalCents) {
  const { patient, selfCare, contact, phone, dialPhone, note, department, bed, noBed, gender, consent } = fields;
  return [patient, selfCare, contact, phone, dialPhone.replace(/[^0-9]/g, ''), dialPhone, note,
    totalCents, department, bed, Number(noBed), gender, Number(consent)];
}

export function noticeRecord(row) {
  return {
    id: String(row.id), orderId: row.order_id, type: row.order_type, recipientKey: row.recipient_key,
    occurredAt: row.occurred_at, attempts: Number(row.attempts) + 1,
  };
}

export function noticeResultValues({ status, nextAttemptAt, code = '' }) {
  if (!availableNoticeStatuses.includes(status)
      || (status === 'retry' && (!Number.isSafeInteger(nextAttemptAt) || nextAttemptAt < 1))) {
    throw new Error('新单通知投递状态无效');
  }
  return [status === 'retry' ? 'pending' : status, status === 'retry' ? nextAttemptAt : 0,
    /^[A-Za-z0-9._-]{1,64}$/.test(code) ? code : ''];
}
