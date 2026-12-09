// 患者端的未提交资料、筛选和提交回执只留在当前小程序进程里。
const drafts = {};
const submissions = {};
let orderService = 'all';
let orderResult;

function readDraft(type) {
  return drafts[type] || {};
}

function updateDraft(type, changes) {
  drafts[type] = { ...readDraft(type), ...changes };
}

function readSubmission(type, identity) {
  return submissions[type]?.get(identity);
}

function saveSubmission(type, identity, submission) {
  if (!submissions[type]) submissions[type] = new Map();
  submissions[type].set(identity, submission);
}

function clearDraft(type) {
  delete drafts[type];
  delete submissions[type];
}

function resetPatientState() {
  for (const type of Object.keys(drafts)) delete drafts[type];
  for (const type of Object.keys(submissions)) delete submissions[type];
  orderService = 'all';
  orderResult = null;
}

function saveOrderResult({ order, receivedAt }, { identity, token }) {
  if (order.type === 'home' ? order.status !== 'reserved'
    : order.type !== 'hospital' || order.status !== 'paid' || order.payment !== 'paid') return;
  const quote = order.hospitalQuote;
  orderResult = {
    order: {
      id: order.id, type: order.type, status: order.status, payment: order.payment, demo: order.demo,
      ...(quote?.prepaidDays && {
        amount: order.amount, hospitalQuote: { startDate: quote.startDate, prepaidDays: quote.prepaidDays }
      })
    },
    identity, token, expiresAt: receivedAt + 30_000
  };
}

function takeOrderResult(id, session) {
  const result = orderResult;
  if (!result) return null;
  if (Date.now() >= result.expiresAt || session?.identity !== result.identity || session?.token !== result.token) {
    orderResult = null;
    return null;
  }
  if (id !== result.order.id) return null;
  orderResult = null;
  return result.order;
}

function selectedOrderService() {
  return orderService;
}

function selectOrderService(service) {
  orderService = service;
}

module.exports = {
  readDraft, updateDraft, readSubmission, saveSubmission, clearDraft, resetPatientState,
  saveOrderResult, takeOrderResult, selectedOrderService, selectOrderService
};
