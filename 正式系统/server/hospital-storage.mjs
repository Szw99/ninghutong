import { randomUUID } from 'node:crypto';
import { hospitalPriceDefaults, hospitalQuoteFor } from './hospital-checkout.mjs';
import { RequestError } from './validation.mjs';

export function initialHospitalPrices() {
  return JSON.stringify(hospitalPriceDefaults);
}

export function hospitalCatalogRecord(row) {
  return { revision: Number(row.revision), items: decodeJson(row.items_json) };
}

export function hospitalHistoryRecord(row) {
  return {
    revision: Number(row.revision), changedAt: row.changed_at, changedBy: row.changed_by,
    changes: decodeJson(row.changes_json),
  };
}

export function updateHospitalCatalog(current, { revision, action, items, tier }) {
  requireCurrentPrice(current, revision);
  return action ? updateHospitalTier(current, action, tier) : updateHospitalAmounts(current, items);
}

function updateHospitalAmounts(current, prices) {
  if (prices.size !== current.items.length || current.items.some(item => !prices.has(item.id))) {
    throw new RequestError(422, 'HOSPITAL_PRICES_INVALID', '请提交完整的档位价格');
  }
  const changes = [];
  const updatedItems = current.items.map(({ id, name, unit, priceCents }) => {
    const afterCents = prices.get(id);
    if (afterCents !== priceCents) changes.push({ id, name, unit, beforeCents: priceCents, afterCents });
    return { id, name, unit, priceCents: afterCents };
  });
  return catalogChange(current, updatedItems, changes);
}

function updateHospitalTier(current, action, { id, name, unit, priceCents }) {
  const index = current.items.findIndex(item => item.id === id);
  if (action === 'update' && index < 0) {
    throw new RequestError(404, 'HOSPITAL_TIER_NOT_FOUND', '陪护档位不存在，请重新读取价目表。');
  }
  if (current.items.some(item => item.id !== id && item.name === name && item.unit === unit)) {
    const message = '相同名称和计费单位的陪护项目已存在';
    throw new RequestError(422, 'HOSPITAL_TIER_DUPLICATE', message, { name: message });
  }

  const beforeItem = current.items[index];
  if (beforeItem?.name === name && beforeItem.unit === unit && beforeItem.priceCents === priceCents) {
    return { catalog: current, changes: [] };
  }
  const after = { name, unit, priceCents };
  const before = beforeItem ? { name: beforeItem.name, unit: beforeItem.unit, priceCents: beforeItem.priceCents } : null;
  const next = { id: beforeItem?.id ?? 'tier-' + randomUUID(), ...after };
  const updatedItems = current.items.slice();
  if (beforeItem) updatedItems[index] = next;
  else updatedItems.push(next);
  return catalogChange(current, updatedItems, [{
    id: next.id, name, unit, action, before, after, beforeCents: before?.priceCents ?? null, afterCents: priceCents,
  }]);
}

function catalogChange(current, items, changes) {
  return changes.length ? {
    catalog: { revision: current.revision + 1, items }, changes,
  } : { catalog: current, changes };
}

export function requireHospitalCheckout(checkout) {
  if (!checkout?.signature || !checkout.agreement) {
    throw new RequestError(422, 'HOSPITAL_SIGNATURE_REQUIRED', '请先完成服务协议签名');
  }
}

export function hospitalCheckoutIdentity(fields, { tierId, priceRevision, agreementVersion, signature, schedule }) {
  return JSON.stringify({ type: 'hospital', fields, tierId, priceRevision, agreementVersion, signature, ...schedule });
}

export function createHospitalQuote(catalog, { tierId, priceRevision, agreementVersion, agreement, schedule }) {
  if (agreementVersion !== agreement.version) {
    throw new RequestError(409, 'HOSPITAL_AGREEMENT_CHANGED', '服务协议已更新，请重新阅读并签名。');
  }
  requireCurrentPrice(catalog, priceRevision);
  return hospitalQuoteFor(catalog, tierId, schedule);
}

export function hospitalAgreementRecord(row) {
  return row ? {
    orderId: row.order_id, signedAt: row.signed_at, signature: decodeJson(row.signature_json),
    agreement: decodeJson(row.agreement_json), quote: decodeJson(row.quote_json),
  } : null;
}

export const orderWithHospitalQuote = `SELECT orders.*, evidence.quote_json AS hospital_quote_json
  FROM orders LEFT JOIN hospital_order_evidence AS evidence ON orders.order_id = evidence.order_id`;

export const orderSummaryQuoteColumn = `(SELECT evidence.quote_json FROM hospital_order_evidence AS evidence
  WHERE evidence.order_id = orders.order_id) AS hospital_quote_json`;

export const hospitalEvidenceSql = `SELECT evidence.* FROM hospital_order_evidence AS evidence
  JOIN orders ON orders.order_id = evidence.order_id WHERE evidence.order_id = ? AND orders.type = 'hospital'`;

export function decodeJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function requireCurrentPrice(catalog, revision) {
  if (revision !== catalog.revision) {
    throw new RequestError(409, 'HOSPITAL_PRICE_CHANGED', '收费价格已更新，请刷新后重新确认。');
  }
}
