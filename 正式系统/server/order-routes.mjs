import { hospitalCheckoutFrom } from './hospital-checkout.mjs';
import { bodyFrom, json, mustAuthenticate, notFound, rawBodyFrom } from './http-helpers.mjs';
import { refundReasonFrom, rejectReasonFrom } from './order-refunds.mjs';
import { demoHospitalFieldsFrom, demoRefundReasonFrom, RequestError, requestKeyFrom } from './validation.mjs';

function mapWechatRefundStatus(status) {
  if (status === 'SUCCESS') return 'succeeded';
  if (status === 'PROCESSING') return 'processing';
  return 'failed';
}

function closedPaymentError(reason) {
  return new RequestError(409, 'HOSPITAL_PAYMENT_CLOSED',
    reason === 'cancelled' ? '这笔付款已取消，请重新核对订单后付款' : '这笔付款已超时关闭，请重新核对订单后付款');
}

export function createOrderHandlers({
  store, payment, adminUsername, scheduledAgreement, readSettings, noticeOptions, worker, now, paymentExpiryMs,
}) {
  const paymentWindow = () => ({ now: now(), expiryMs: paymentExpiryMs });

  async function applyWechatRefundResult(refundRecord, remote) {
    if (remote.orderId !== refundRecord.orderId || remote.refundCents !== refundRecord.amountCents) {
      throw new RequestError(409, 'REFUND_PROOF_MISMATCH', '退款结果与该笔订单金额不匹配');
    }
    const status = mapWechatRefundStatus(remote.status);
    return store.finishRefundExecution(refundRecord.id, {
      status,
      wechatRefundId: remote.wechatRefundId,
      failureMessage: status === 'failed' ? '微信退款异常（' + remote.status + '），请核实后重试。' : '',
    });
  }

  async function verifyHospitalPayment(trade) {
    if (!trade?.paid) return null;
    const result = await store.settleHospitalPayment(trade, noticeOptions);
    if (!result) throw notFound();
    if (result.created) worker?.kick();
    return result.order;
  }

  async function closeUnpaidAttempt(attempt, reason) {
    if (!attempt.closedAt && typeof payment?.gateway?.closePayment === 'function') {
      try {
        await payment.gateway.closePayment(attempt.id);
      } catch {
        // Best effort remote close; local closure still prevents re-issuing cashier params.
      }
    }
    await store.closeHospitalPayment(attempt.id, reason);
  }

  async function queryHospitalPayment(attempt) {
    if (attempt.transactionId) return store.getOrder(attempt.id, null, 'patient');
    const trade = await payment.gateway.queryPayment(attempt.id);
    if (trade?.orderId && trade.orderId !== attempt.id) throw new RequestError(502, 'PAYMENT_ORDER_MISMATCH', '支付查单返回的订单不匹配');
    if (['CLOSED', 'REVOKED'].includes(trade?.tradeState)) {
      await store.closeHospitalPayment(attempt.id, 'remote_closed');
      throw closedPaymentError('remote_closed');
    }
    return verifyHospitalPayment(trade);
  }

  async function handlePaymentRoute(request, response, routeKey) {
    switch (routeKey) {
      case 'POST /api/patient/hospital-payments': {
        if (!payment) throw notFound();
        const patient = await mustAuthenticate(store, request, ['patient']);
        const openid = await store.wechatOpenId(patient.owner_key);
        if (!openid) throw new RequestError(401, 'WECHAT_PAYMENT_LOGIN_REQUIRED', '请重新登录微信后再支付');
        const key = requestKeyFrom(request.headers['idempotency-key']);
        const body = await bodyFrom(request, 32 * 1024);
        const settings = await readSettings();
        const fields = demoHospitalFieldsFrom(body, settings.activeDepartments);
        const checkout = hospitalCheckoutFrom(body, scheduledAgreement, {
          customAgreement: settings.agreementCustomized ? settings.agreement : null,
        });
        const attempt = await store.prepareHospitalPayment(patient.owner_key, key, fields, checkout, openid);
        if (!attempt) throw new RequestError(409, 'IDEMPOTENCY_CONFLICT', '此次提交内容已变化，请重新提交');
        const state = await store.getHospitalPaymentState(attempt.id, patient.owner_key, paymentWindow());
        const order = await queryHospitalPayment(state);
        if (order) return json(response, 200, { order });
        if (state.closed) {
          await closeUnpaidAttempt(state, state.closeReason || 'expired');
          throw closedPaymentError(state.closeReason);
        }
        const paymentParams = await payment.gateway.createPayment({
          orderId: state.id, openid, totalCents: state.totalCents, expiresAt: state.expiresAt,
        });
        return json(response, 200, {
          orderId: state.id, expiresAt: state.expiresAt, remainingSeconds: state.remainingSeconds, payment: paymentParams,
        });
      }
      case 'POST /api/patient/hospital-payments/query': {
        if (!payment) throw notFound();
        const patient = await mustAuthenticate(store, request, ['patient']);
        const { id, requestKey, resume } = await bodyFrom(request);
        if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,32}$/.test(id))) throw notFound();
        const state = id
          ? await store.getHospitalPaymentState(id, patient.owner_key, paymentWindow())
          : await store.getHospitalPaymentStateByRequest(patient.owner_key, requestKeyFrom(requestKey), paymentWindow());
        if (!state) throw notFound();
        const order = await queryHospitalPayment(state);
        if (order) return json(response, 200, { order });
        if (state.closed) {
          await closeUnpaidAttempt(state, state.closeReason || 'expired');
          throw closedPaymentError(state.closeReason);
        }
        if (resume === true) {
          const paymentParams = await payment.gateway.createPayment({
            orderId: state.id, openid: state.openid, totalCents: state.totalCents, expiresAt: state.expiresAt,
          });
          return json(response, 200, {
            orderId: state.id, expiresAt: state.expiresAt, remainingSeconds: state.remainingSeconds, payment: paymentParams,
          });
        }
        return json(response, 200, {
          orderId: state.id, paid: false, expiresAt: state.expiresAt, remainingSeconds: state.remainingSeconds,
        });
      }
      case 'GET /api/patient/hospital-payments/pending': {
        const patient = await mustAuthenticate(store, request, ['patient']);
        if (!payment) return json(response, 200, { payments: [] });
        const payments = await store.listPendingHospitalPayments(patient.owner_key, paymentWindow());
        return json(response, 200, { payments });
      }
      case 'POST /api/patient/hospital-payments/close': {
        if (!payment) throw notFound();
        const patient = await mustAuthenticate(store, request, ['patient']);
        const { id } = await bodyFrom(request);
        if (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,32}$/.test(id)) throw notFound();
        const state = await store.getHospitalPaymentState(id, patient.owner_key, paymentWindow());
        if (!state) throw notFound();
        const order = await queryHospitalPayment(state);
        if (order) return json(response, 200, { order });
        await closeUnpaidAttempt(state, state.expired ? 'expired' : 'cancelled');
        return json(response, 200, { closed: true, orderId: state.id });
      }
      case 'POST /api/wechat/pay/notify': {
        if (!payment) throw notFound();
        const raw = await rawBodyFrom(request, 32 * 1024);
        const trade = await payment.gateway.readNotification(raw, request.headers);
        await verifyHospitalPayment(trade);
        response.writeHead(204);
        return response.end();
      }
      case 'POST /api/wechat/refund/notify': {
        if (!payment || typeof payment.gateway.readRefundNotification !== 'function') throw notFound();
        const raw = await rawBodyFrom(request, 32 * 1024);
        const remote = await payment.gateway.readRefundNotification(raw, request.headers);
        const existing = await store.getRefundById(remote.refundId);
        if (!existing) throw notFound();
        await applyWechatRefundResult(existing, remote);
        response.writeHead(204);
        return response.end();
      }
      default:
        return false;
    }
  }

  async function handleOrderParamRoute(request, response, method, pathname, { demoTransactions }) {
    const agreement = /^\/api\/(patient|admin)\/orders\/([A-Za-z0-9-]{1,80})\/agreement$/.exec(pathname);
    if (method === 'GET' && agreement) {
      const role = agreement[1];
      const session = await mustAuthenticate(store, request, [role]);
      const evidence = await store.hospitalOrderEvidence(agreement[2], role === 'patient' ? session.owner_key : null);
      if (!evidence) throw notFound();
      return json(response, 200, { evidence });
    }
    if (demoTransactions && method === 'POST') {
      const refund = /^\/api\/demo\/patient\/orders\/([A-Za-z0-9-]{1,80})\/refund$/.exec(pathname);
      if (refund) {
        const patient = await mustAuthenticate(store, request, ['patient']);
        const reason = demoRefundReasonFrom(await bodyFrom(request));
        const order = await store.applyForDemoRefund(refund[1], patient.owner_key, reason);
        if (!order) throw notFound();
        return json(response, 200, { order });
      }
    }
    const patientRefund = /^\/api\/patient\/orders\/([A-Za-z0-9-]{1,80})\/refund$/.exec(pathname);
    if (method === 'POST' && patientRefund) {
      if (!payment && !demoTransactions) throw notFound();
      const patient = await mustAuthenticate(store, request, ['patient']);
      const reason = refundReasonFrom(await bodyFrom(request));
      const order = await store.applyForRefund(patientRefund[1], patient.owner_key, reason);
      if (!order) throw notFound();
      return json(response, 200, { order });
    }
    const manageRefund = /^\/api\/manage\/orders\/([A-Za-z0-9-]{1,80})\/refund\/(approve|reject|sync)$/.exec(pathname);
    if (method === 'POST' && manageRefund) {
      if (!payment && !demoTransactions) throw notFound();
      const session = await mustAuthenticate(store, request, ['manager', 'admin']);
      const orderId = manageRefund[1];
      const action = manageRefund[2];
      const reviewer = session.role === 'admin' ? adminUsername : session.owner_key;
      if (action === 'reject') {
        const rejectReason = rejectReasonFrom(await bodyFrom(request));
        const order = await store.rejectRefund(orderId, rejectReason, reviewer);
        if (!order) throw notFound();
        return json(response, 200, { order });
      }
      if (action === 'sync') {
        if (!payment || typeof payment.gateway.queryRefund !== 'function') throw notFound();
        const existing = await store.getOrderRefund(orderId);
        if (!existing) throw notFound();
        if (existing.status !== 'processing') {
          const order = await store.getOrder(orderId, null, session.role);
          return json(response, 200, { order });
        }
        const remote = await payment.gateway.queryRefund(existing.id);
        const order = remote
          ? await applyWechatRefundResult(existing, remote)
          : await store.getOrder(orderId, null, session.role);
        return json(response, 200, { order });
      }
      const execution = await store.beginRefundExecution(orderId, reviewer);
      if (!execution) throw notFound();
      if (!payment) {
        const order = await store.finishRefundExecution(execution.refund.id, { status: 'succeeded' });
        return json(response, 200, { order });
      }
      try {
        const remote = await payment.gateway.createRefund({
          orderId: execution.orderId,
          refundId: execution.refund.id,
          totalCents: execution.totalCents,
          refundCents: execution.refundCents,
          reason: execution.reason,
        });
        const order = await applyWechatRefundResult(execution.refund, remote);
        return json(response, 200, { order });
      } catch (error) {
        const order = await store.finishRefundExecution(execution.refund.id, {
          status: 'failed',
          failureMessage: error instanceof RequestError ? error.message : '微信退款请求失败，请稍后重试。',
        });
        return json(response, 200, { order });
      }
    }
    const detail = /^\/api\/(patient|manage)\/orders\/([A-Za-z0-9-]{1,80})$/.exec(pathname);
    if (method !== 'GET' || !detail) throw notFound();
    const own = detail[1] === 'patient';
    const session = await mustAuthenticate(store, request, own ? ['patient'] : ['manager', 'admin']);
    const order = await store.getOrder(detail[2], own ? session.owner_key : null, session.role);
    if (!order) throw notFound();
    return json(response, 200, { order });
  }

  return { handlePaymentRoute, handleOrderParamRoute };
}
