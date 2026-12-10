import { randomBytes } from 'node:crypto';
import { hospitalDate } from './hospital-checkout.mjs';
import { RequestError } from './validation.mjs';

const reasonLimit = 200;

export function refundNumber(now = new Date()) {
  return 'RF' + hospitalDate.format(now).replaceAll('-', '').slice(2) + randomBytes(4).toString('hex').toUpperCase();
}

function validateReason(body, field, label) {
  const input = body?.[field] ?? '';
  if (typeof input !== 'string') {
    throw new RequestError(422, 'INVALID_FIELDS', '请填写有效的' + label, { [field]: '请填写有效的' + label });
  }
  const value = input.trim();
  if (!value) {
    throw new RequestError(422, 'INVALID_FIELDS', '请填写' + label, { [field]: '请填写' + label });
  }
  if ([...value].length > reasonLimit) {
    const message = label + '不能超过 ' + reasonLimit + ' 个字符';
    throw new RequestError(422, 'INVALID_FIELDS', message, { [field]: message });
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    const message = label + '包含不支持的字符';
    throw new RequestError(422, 'INVALID_FIELDS', message, { [field]: message });
  }
  return value;
}

export function refundReasonFrom(body) {
  return validateReason(body, 'reason', '退款原因');
}

export function rejectReasonFrom(body) {
  return validateReason(body, 'rejectReason', '驳回原因');
}

export function refundRecord(row) {
  if (!row) return null;
  const amountCents = Number(row.amount_cents);
  return {
    id: row.refund_id,
    orderId: row.order_id,
    status: row.status,
    reason: row.reason,
    amountCents,
    amount: amountCents / 100,
    rejectReason: row.reject_reason || '',
    failureMessage: row.failure_message || '',
    reviewedBy: row.reviewed_by || '',
    reviewedAt: row.reviewed_at || '',
    wechatRefundId: row.wechat_refund_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function cleanFailureMessage(message) {
  const text = typeof message === 'string' ? message.trim() : '';
  return [...text].slice(0, 200).join('') || '微信退款受理失败，请稍后重试。';
}
