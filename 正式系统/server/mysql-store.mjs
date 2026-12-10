import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { migrateMysql } from './mysql-schema.mjs';
import {
  digest, isWechatOwnerKey, managerAccessRecord, orderDetail, orderNumber,
  orderPage, orderQueries, orderSummary, requireWechatOwnerKey, sessionSeconds,
} from './store.mjs';
import {
  createHospitalQuote, decodeJson, hospitalAgreementRecord, hospitalCatalogRecord, hospitalCheckoutIdentity,
  hospitalEvidenceSql, hospitalHistoryRecord, orderSummaryQuoteColumn, orderWithHospitalQuote, requireHospitalCheckout, updateHospitalCatalog,
} from './hospital-storage.mjs';
import { RequestError } from './validation.mjs';
import {
  applySystemSettingsUpdate, editableSystemSettings, systemSettingsRecord, systemSettingsRowValues,
} from './system-settings.mjs';
import { cleanFailureMessage, refundNumber, refundRecord } from './order-refunds.mjs';
import {
  createWechatPaymentQuote, noticeLeaseMs, noticeRecord, noticeResultValues, paidHospitalValues, paymentLifecycle,
  paymentProofMismatch, paymentRecord, pendingPaymentSummary, requireClosureReason, requirePaymentCheckout,
  requirePaymentProof, requireWechatOpenId,
} from './wechat-payment-storage.mjs';

const insertHomeSql = `
  INSERT INTO orders (
    order_id, owner_key, request_key, request_hash, type, status, payment, created_at,
    patient, self_care, address, floor, contact, phone, phone_digits, dial_phone, note
  ) VALUES (?, ?, ?, ?, 'home', 'reserved', 'offline', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const insertHospitalSql = `
  INSERT INTO orders (
    order_id, owner_key, request_key, request_hash, type, status, payment, created_at,
    patient, self_care, address, floor, contact, phone, phone_digits, dial_phone, note,
    amount, department, bed, no_bed, gender, consent
  ) VALUES (?, ?, ?, ?, 'hospital', 'paid', 'paid', ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const orderSummaryColumns = 'row_id, order_id, type, status, created_at, address, floor, department, no_bed, bed, patient, contact, amount, payment, dial_phone';
const readHospitalCatalogSql = 'SELECT revision, items_json FROM hospital_price_catalog WHERE id = 1';
const readSystemConfigSql = 'SELECT revision, departments_json, company_phone, agreement_seq, agreement_json, updated_at, updated_by FROM system_config WHERE id = 1';
const paymentByRequestSql = 'SELECT * FROM hospital_payments WHERE owner_key = ? AND request_key = ?';
const paymentByIdSql = 'SELECT * FROM hospital_payments WHERE order_id = ?';
const paymentStateSelectSql = `SELECT p.*, c.closed_at, c.reason AS close_reason
  FROM hospital_payments AS p
  LEFT JOIN hospital_payment_closures AS c ON c.order_id = p.order_id`;
const latestRefundByOrderSql = 'SELECT * FROM order_refunds WHERE order_id = ? ORDER BY created_at DESC, refund_id DESC LIMIT 1';
const expiredSessionCleanupInterval = 60_000;
const expiredSessionCleanupLimit = 500;
const orderDeadlockRetries = 2;

async function retryOrderWrite(run) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      // Concurrent inserts of the same key can deadlock after the transaction holding it rolls back.
      if (error.code !== 'ER_LOCK_DEADLOCK' || attempt === orderDeadlockRetries) throw error;
    }
  }
}

export async function openMysqlStore({
  host = '127.0.0.1', port = 3306, socketPath, user, password, database, ssl,
} = {}, mode) {
  if (!user?.trim() || !password || !database?.trim()) {
    throw new Error('请配置 CARE_MYSQL_USER、CARE_MYSQL_PASSWORD 和 CARE_MYSQL_DATABASE');
  }
  const mysqlPort = Number(port);
  if (!socketPath && (!Number.isInteger(mysqlPort) || mysqlPort < 1 || mysqlPort > 65535)) {
    throw new Error('CARE_MYSQL_PORT 必须是有效的端口号');
  }
  const pool = mysql.createPool({
    host, port: mysqlPort, socketPath, user, password, database, ssl,
    charset: 'UTF8MB4_UNICODE_CI', connectionLimit: 5, supportBigNumbers: true,
  });
  try {
    await migrateMysql(pool, mode);
  } catch (error) {
    await pool.end();
    throw error;
  }

  async function one(sql, params, connection = pool) {
    const [rows] = await connection.execute(sql, params);
    return rows[0];
  }

  function readByRequest(ownerKey, requestKey, connection = pool) {
    return one('SELECT * FROM orders WHERE owner_key = ? AND request_key = ?', [ownerKey, requestKey], connection);
  }

  function readQuotedByRequest(ownerKey, requestKey, connection = pool) {
    return one(orderWithHospitalQuote + ' WHERE orders.owner_key = ? AND orders.request_key = ?', [ownerKey, requestKey], connection);
  }

  const allowLocalManager = mode === 'local' || mode === 'demo';
  let nextSessionCleanup = 0;
  let expiredSessionCleanup;

  async function createSession(connection, role, ownerKey, now = Date.now()) {
    const token = randomBytes(32).toString('base64url');
    await connection.execute('INSERT INTO sessions (token_hash, role, owner_key, expires_at) VALUES (?, ?, ?, ?)',
      [digest(token), role, ownerKey, now + sessionSeconds * 1000]);
    return token;
  }

  function scheduleExpiredSessionCleanup(now = Date.now()) {
    if (expiredSessionCleanup || now < nextSessionCleanup) return;
    nextSessionCleanup = now + expiredSessionCleanupInterval;
    expiredSessionCleanup = pool.execute('DELETE FROM sessions WHERE expires_at <= ? ORDER BY expires_at LIMIT ?',
      [now, expiredSessionCleanupLimit])
      .catch(() => { console.warn('MySQL 已过期会话清理失败，下次登录时会重试'); })
      .finally(() => { expiredSessionCleanup = undefined; });
  }

  async function transaction(run, { readCommitted = false } = {}) {
    const connection = await pool.getConnection();
    try {
      if (readCommitted) await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.beginTransaction();
      const result = await run(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        connection.destroy();
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  async function place(sql, ownerKey, requestKey, fingerprint, values, connection = pool) {
    const now = new Date();
    let duplicate;
    try {
      await connection.execute(sql, [orderNumber(now), ownerKey, requestKey, fingerprint, now.toISOString(), ...values]);
    } catch (error) {
      if (error.code !== 'ER_DUP_ENTRY') throw error;
      duplicate = error;
    }
    const row = await readByRequest(ownerKey, requestKey, connection);
    if (!row) throw duplicate ?? new Error('新订单无法读取');
    return row.request_hash === fingerprint ? { order: orderDetail(row, 'patient', mode), created: !duplicate } : null;
  }

  async function enqueueOrderNotices(connection, id, type, occurredAt, recipients) {
    for (const recipient of new Set(recipients)) {
      requireWechatOwnerKey(recipient);
      await connection.execute(`INSERT INTO order_notice_outbox (order_id, order_type, recipient_key, occurred_at)
        VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`, [id, type, recipient, occurredAt]);
    }
  }

  return {
    async close() {
      await expiredSessionCleanup;
      await pool.end();
    },
    async registerWechatPatient(ownerKey) {
      await pool.execute(`INSERT INTO wechat_patients (owner_key, created_at) VALUES (?, ?)
        ON DUPLICATE KEY UPDATE created_at = created_at`, [ownerKey, new Date().toISOString()]);
    },
    async rememberWechatOpenId(ownerKey, openid) {
      requireWechatOwnerKey(ownerKey);
      requireWechatOpenId(openid);
      await pool.execute(`INSERT INTO wechat_openids (owner_key, openid) VALUES (?, ?)
        ON DUPLICATE KEY UPDATE openid = openid`, [ownerKey, openid]);
      if ((await one('SELECT openid FROM wechat_openids WHERE owner_key = ?', [ownerKey])).openid !== openid) {
        throw paymentProofMismatch();
      }
    },
    async wechatOpenId(ownerKey) {
      return (await one('SELECT openid FROM wechat_openids WHERE owner_key = ?', [ownerKey]))?.openid ?? null;
    },
    async managerAccess(ownerKey) {
      if (!isWechatOwnerKey(ownerKey)) return false;
      const manager = await one('SELECT revoked_at FROM manager_access WHERE owner_key = ?', [ownerKey]);
      return manager?.revoked_at === null;
    },
    async grantManagerAccess(ownerKey) {
      requireWechatOwnerKey(ownerKey);
      return transaction(async connection => {
        const now = new Date().toISOString();
        await connection.execute(`
          INSERT INTO manager_access (owner_key, granted_at) VALUES (?, ?)
          ON DUPLICATE KEY UPDATE granted_at = IF(revoked_at IS NULL, granted_at, ?), revoked_at = NULL
        `, [ownerKey, now, now]);
        return managerAccessRecord(await one('SELECT * FROM manager_access WHERE owner_key = ?', [ownerKey], connection));
      });
    },
    async revokeManagerAccess(ownerKey) {
      requireWechatOwnerKey(ownerKey);
      return transaction(async connection => {
        await connection.execute('UPDATE manager_access SET revoked_at = COALESCE(revoked_at, ?) WHERE owner_key = ?',
          [new Date().toISOString(), ownerKey]);
        const manager = await one('SELECT * FROM manager_access WHERE owner_key = ?', [ownerKey], connection);
        if (!manager) return null;
        const [sessions] = await connection.execute("SELECT token_hash FROM sessions WHERE role = 'manager' AND owner_key = ?", [ownerKey]);
        // The grant row lock blocks new manager sessions. Delete by primary key to avoid locking unrelated sessions.
        for (let offset = 0; offset < sessions.length; offset += 100) {
          const hashes = sessions.slice(offset, offset + 100).map(session => session.token_hash);
          await connection.execute(`DELETE FROM sessions WHERE token_hash IN (${hashes.map(() => '?').join(', ')})`, hashes);
        }
        return managerAccessRecord(manager);
      });
    },
    async listManagerAccess() {
      const [rows] = await pool.query('SELECT * FROM manager_access ORDER BY owner_key');
      return rows.map(managerAccessRecord);
    },
    async newManagerSession(ownerKey) {
      if (!isWechatOwnerKey(ownerKey)) return null;
      const token = await transaction(async connection => {
        const manager = await one('SELECT revoked_at FROM manager_access WHERE owner_key = ? FOR UPDATE', [ownerKey], connection);
        return manager?.revoked_at === null ? createSession(connection, 'manager', ownerKey) : null;
      });
      if (token) scheduleExpiredSessionCleanup();
      return token;
    },
    async newSession(role, ownerKey) {
      if (role === 'manager' && (!allowLocalManager || ownerKey !== 'local-manager')) {
        throw new Error('管理端会话需要有效授权');
      }
      const token = await createSession(pool, role, ownerKey);
      scheduleExpiredSessionCleanup();
      return token;
    },
    session(token) {
      return token ? one(`
        SELECT s.role, s.owner_key FROM sessions s
        WHERE s.token_hash = ? AND s.expires_at > ? AND (
          s.role <> 'manager' OR (? = 1 AND s.owner_key = 'local-manager')
          OR EXISTS (SELECT 1 FROM manager_access m WHERE m.owner_key = s.owner_key AND m.revoked_at IS NULL)
        )
      `, [digest(token), Date.now(), Number(allowLocalManager)]) : null;
    },
    async revoke(token) {
      if (token) await pool.execute('DELETE FROM sessions WHERE token_hash = ?', [digest(token)]);
    },
    placeOrder(ownerKey, requestKey, fields, { noticeRecipients = [] } = {}) {
      const { patient, selfCare, address, floor, contact, phone, dialPhone, note } = fields;
      const fingerprint = digest(JSON.stringify(fields));
      const values = [patient, selfCare, address, floor, contact, phone, dialPhone.replace(/[^0-9]/g, ''), dialPhone, note];
      if (!noticeRecipients.length) return retryOrderWrite(() => place(insertHomeSql, ownerKey, requestKey, fingerprint, values));
      return retryOrderWrite(() => transaction(async connection => {
        const result = await place(insertHomeSql, ownerKey, requestKey, fingerprint, values, connection);
        if (result?.created) await enqueueOrderNotices(connection, result.order.id, 'home', result.order.createdAt, noticeRecipients);
        return result;
      }, { readCommitted: true }));
    },
    claimOrderNotice(now, leaseId) {
      return retryOrderWrite(() => transaction(async connection => {
        await connection.execute(`UPDATE order_notice_outbox
          SET status = 'uncertain', code = 'lease-expired', lease_id = NULL, lease_until = NULL
          WHERE status = 'sending' AND lease_until <= ?`, [now]);
        const row = await one(`SELECT * FROM order_notice_outbox
          WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [now], connection);
        if (!row) return null;
        await connection.execute(`UPDATE order_notice_outbox SET
          status = 'sending', attempts = attempts + 1, lease_id = ?, lease_until = ? WHERE id = ?`,
        [leaseId, now + noticeLeaseMs, row.id]);
        return noticeRecord(row);
      }, { readCommitted: true }));
    },
    async finishOrderNotice(id, leaseId, result) {
      const [update] = await pool.execute(`UPDATE order_notice_outbox SET
        status = ?, next_attempt_at = ?, code = ?, lease_id = NULL, lease_until = NULL
        WHERE id = ? AND status = 'sending' AND lease_id = ?`, [...noticeResultValues(result), id, leaseId]);
      return update.affectedRows === 1;
    },
    async hospitalPrices() {
      return hospitalCatalogRecord(await one(readHospitalCatalogSql, []));
    },
    async systemSettings(options) {
      return systemSettingsRecord(await one(readSystemConfigSql, []), options);
    },
    updateSystemSettings(update, changedBy, options) {
      return transaction(async connection => {
        const row = await one(readSystemConfigSql + ' FOR UPDATE', [], connection);
        const current = editableSystemSettings(row, options);
        const { changed, next } = applySystemSettingsUpdate(current, update, options);
        if (changed) {
          const updatedAt = new Date().toISOString();
          await connection.execute(`UPDATE system_config
            SET revision = ?, departments_json = ?, company_phone = ?, agreement_seq = ?, agreement_json = ?, updated_at = ?, updated_by = ?
            WHERE id = 1`, systemSettingsRowValues(next, updatedAt, changedBy));
          return systemSettingsRecord(await one(readSystemConfigSql, [], connection), options);
        }
        return systemSettingsRecord(row, options);
      });
    },
    async hospitalPriceHistory() {
      const [rows] = await pool.query(`SELECT revision, changed_at, changed_by, changes_json
        FROM hospital_price_history ORDER BY revision DESC`);
      return rows.map(hospitalHistoryRecord);
    },
    updateHospitalPrices(update, changedBy) {
      return transaction(async connection => {
        const current = hospitalCatalogRecord(await one(readHospitalCatalogSql + ' FOR UPDATE', [], connection));
        const { catalog, changes } = updateHospitalCatalog(current, update);
        if (changes.length) {
          await connection.execute('UPDATE hospital_price_catalog SET revision = ?, items_json = ? WHERE id = 1',
            [catalog.revision, JSON.stringify(catalog.items)]);
          await connection.execute(`INSERT INTO hospital_price_history (revision, changed_at, changed_by, changes_json)
            VALUES (?, ?, ?, ?)`, [catalog.revision, new Date().toISOString(), changedBy, JSON.stringify(changes)]);
        }
        return catalog;
      });
    },
    placeDemoHospitalOrder(ownerKey, requestKey, fields, checkout) {
      if (mode !== 'demo') throw new Error('当前环境不能写入演示订单');
      requireHospitalCheckout(checkout);
      const fingerprint = digest(hospitalCheckoutIdentity(fields, checkout));
      function replay(row) {
        return row.request_hash === fingerprint ? { order: orderDetail(row, 'patient', mode), created: false } : null;
      }
      return retryOrderWrite(() => transaction(async connection => {
        const existing = await readQuotedByRequest(ownerKey, requestKey, connection);
        if (existing) return replay(existing);
        const catalog = hospitalCatalogRecord(await one(readHospitalCatalogSql + ' FOR SHARE', [], connection));
        // A price writer may have committed while this checkout waited for the catalog lock.
        const existingAfterLock = await readQuotedByRequest(ownerKey, requestKey, connection);
        if (existingAfterLock) return replay(existingAfterLock);
        const quote = createHospitalQuote(catalog, checkout);
        const now = new Date();
        const id = orderNumber(now);
        const signedAt = now.toISOString();
        try {
          await connection.execute(insertHospitalSql, [id, ownerKey, requestKey, fingerprint, signedAt,
            ...paidHospitalValues(fields, quote.totalCents)]);
        } catch (error) {
          if (error.code !== 'ER_DUP_ENTRY') throw error;
          const order = await readQuotedByRequest(ownerKey, requestKey, connection);
          if (!order) throw error;
          return replay(order);
        }
        await connection.execute(`INSERT INTO hospital_order_evidence
          (order_id, signed_at, signature_json, agreement_json, quote_json) VALUES (?, ?, ?, ?, ?)`,
        [id, signedAt, JSON.stringify(checkout.signature), JSON.stringify(checkout.agreement), JSON.stringify(quote)]);
        const order = await readQuotedByRequest(ownerKey, requestKey, connection);
        return { order: orderDetail(order, 'patient', mode), created: true };
      }, { readCommitted: true }));
    },
    prepareHospitalPayment(ownerKey, requestKey, fields, checkout, openid) {
      requireWechatOwnerKey(ownerKey);
      requirePaymentCheckout(checkout, openid);
      const fingerprint = digest(hospitalCheckoutIdentity(fields, checkout));
      const replay = row => row.request_hash === fingerprint && row.openid === openid ? paymentRecord(row) : null;
      return retryOrderWrite(() => transaction(async connection => {
        const existing = await one(paymentByRequestSql, [ownerKey, requestKey], connection);
        if (existing) return replay(existing);
        const catalog = hospitalCatalogRecord(await one(readHospitalCatalogSql + ' FOR SHARE', [], connection));
        const existingAfterLock = await one(paymentByRequestSql, [ownerKey, requestKey], connection);
        if (existingAfterLock) return replay(existingAfterLock);
        const quote = createWechatPaymentQuote(catalog, checkout);
        const now = new Date();
        const id = orderNumber(now);
        const snapshot = JSON.stringify({ fields, quote, agreement: checkout.agreement, signature: checkout.signature });
        try {
          await connection.execute(`INSERT INTO hospital_payments
            (order_id, owner_key, request_key, request_hash, signed_at, openid, total_cents, snapshot_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, ownerKey, requestKey, fingerprint, now.toISOString(), openid, quote.totalCents, snapshot]);
        } catch (error) {
          if (error.code !== 'ER_DUP_ENTRY') throw error;
          const payment = await one(paymentByRequestSql, [ownerKey, requestKey], connection);
          if (!payment) throw error;
          return replay(payment);
        }
        return { id, openid, totalCents: quote.totalCents, transactionId: null };
      }, { readCommitted: true }));
    },
    async getHospitalPayment(id, ownerKey) {
      const row = await one(paymentByIdSql, [id]);
      return row && (ownerKey === undefined || row.owner_key === ownerKey) ? paymentRecord(row) : null;
    },
    async getHospitalPaymentByRequest(ownerKey, requestKey) {
      return paymentRecord(await one(paymentByRequestSql, [ownerKey, requestKey]));
    },
    async getHospitalPaymentState(id, ownerKey, options) {
      const row = await one(paymentStateSelectSql + ' WHERE p.order_id = ?', [id]);
      return row && (ownerKey === undefined || row.owner_key === ownerKey) ? paymentLifecycle(row, options) : null;
    },
    async getHospitalPaymentStateByRequest(ownerKey, requestKey, options) {
      const row = await one(paymentStateSelectSql + ' WHERE p.owner_key = ? AND p.request_key = ?', [ownerKey, requestKey]);
      return paymentLifecycle(row, options);
    },
    async listPendingHospitalPayments(ownerKey, options) {
      const [rows] = await pool.execute(
        paymentStateSelectSql + ' WHERE p.owner_key = ? AND p.transaction_id IS NULL AND c.order_id IS NULL ORDER BY p.signed_at DESC LIMIT 10',
        [ownerKey],
      );
      return rows.map(row => pendingPaymentSummary(row, options)).filter(Boolean);
    },
    async closeHospitalPayment(id, reason) {
      requireClosureReason(reason);
      const [result] = await pool.execute(`INSERT IGNORE INTO hospital_payment_closures (order_id, closed_at, reason)
        SELECT order_id, ?, ? FROM hospital_payments WHERE order_id = ? AND transaction_id IS NULL`,
      [new Date().toISOString(), reason, id]);
      return result.affectedRows === 1;
    },
    settleHospitalPayment(proof, { noticeRecipients = [] } = {}) {
      return retryOrderWrite(() => transaction(async connection => {
        const row = await one(paymentByIdSql + ' FOR UPDATE', [proof.orderId], connection);
        if (!row) return null;
        requirePaymentProof(row, proof);
        const readOrder = () => one(orderWithHospitalQuote + ' WHERE orders.order_id = ?', [row.order_id], connection);
        if (row.transaction_id) return { order: orderDetail(await readOrder(), 'patient', mode), created: false };
        const { fields, quote, agreement, signature } = decodeJson(row.snapshot_json);
        try {
          await connection.execute('UPDATE hospital_payments SET transaction_id = ?, snapshot_json = NULL WHERE order_id = ?',
            [proof.transactionId, row.order_id]);
        } catch (error) {
          if (error.code === 'ER_DUP_ENTRY') throw paymentProofMismatch();
          throw error;
        }
        const paidAt = new Date().toISOString();
        await connection.execute(insertHospitalSql, [row.order_id, row.owner_key, 'wechat-pay/' + row.order_id,
          row.request_hash, paidAt, ...paidHospitalValues(fields, quote.totalCents)]);
        await connection.execute(`INSERT INTO hospital_order_evidence
          (order_id, signed_at, signature_json, agreement_json, quote_json) VALUES (?, ?, ?, ?, ?)`,
        [row.order_id, row.signed_at, JSON.stringify(signature), JSON.stringify(agreement), JSON.stringify(quote)]);
        await enqueueOrderNotices(connection, row.order_id, 'hospital', paidAt, noticeRecipients);
        return { order: orderDetail(await readOrder(), 'patient', mode), created: true };
      }, { readCommitted: true }));
    },
    async applyForRefund(id, ownerKey, reason) {
      return transaction(async connection => {
        const row = await one(orderWithHospitalQuote + ' WHERE orders.order_id = ? AND orders.owner_key = ? FOR UPDATE', [id, ownerKey], connection);
        if (!row) return null;
        if (row.type !== 'hospital' || row.payment !== 'paid') {
          throw new RequestError(409, 'REFUND_UNAVAILABLE', '该订单当前无法申请退款');
        }
        const latest = await one(latestRefundByOrderSql + ' FOR UPDATE', [id], connection);
        if (row.status === 'refundRequested') {
          if (row.refund_reason === reason && (!latest || ['pending', 'processing', 'failed'].includes(latest.status))) {
            return orderDetail(row, 'patient', mode, refundRecord(latest));
          }
          throw new RequestError(409, 'REFUND_UNAVAILABLE', '该订单已有进行中的退款申请');
        }
        if (row.status !== 'paid' || !Number(row.amount)) {
          throw new RequestError(409, 'REFUND_UNAVAILABLE', '该订单当前无法申请退款');
        }
        const now = new Date();
        const iso = now.toISOString();
        const refundId = refundNumber(now);
        await connection.execute(`INSERT INTO order_refunds
          (refund_id, order_id, owner_key, reason, amount_cents, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        [refundId, id, ownerKey, reason, Number(row.amount), iso, iso]);
        await connection.execute(`UPDATE orders SET status = 'refundRequested', refund_reason = ? WHERE order_id = ?`, [reason, id]);
        const updated = await one(orderWithHospitalQuote + ' WHERE orders.order_id = ?', [id], connection);
        const createdRefund = await one(latestRefundByOrderSql, [id], connection);
        return orderDetail(updated, 'patient', mode, refundRecord(createdRefund));
      });
    },
    async applyForDemoRefund(id, ownerKey, reason) {
      if (mode !== 'demo') throw new Error('当前环境不能写入演示退款申请');
      return this.applyForRefund(id, ownerKey, reason);
    },
    async rejectRefund(id, rejectReason, reviewedBy) {
      return transaction(async connection => {
        const row = await one(orderWithHospitalQuote + ' WHERE orders.order_id = ? FOR UPDATE', [id], connection);
        if (!row) return null;
        if (row.type !== 'hospital' || row.status !== 'refundRequested' || row.payment !== 'paid') {
          throw new RequestError(409, 'REFUND_REVIEW_CONFLICT', '该订单当前不在待审核退款状态');
        }
        let latest = await one(latestRefundByOrderSql + ' FOR UPDATE', [id], connection);
        const now = new Date().toISOString();
        if (!latest) {
          const refundId = refundNumber();
          await connection.execute(`INSERT INTO order_refunds
            (refund_id, order_id, owner_key, reason, amount_cents, status, reject_reason, reviewed_by, reviewed_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'rejected', ?, ?, ?, ?, ?)`,
          [refundId, id, row.owner_key, row.refund_reason || '退款申请', Number(row.amount), rejectReason, reviewedBy, now, now, now]);
        } else if (['pending', 'failed'].includes(latest.status)) {
          await connection.execute(`UPDATE order_refunds
            SET status = 'rejected', reject_reason = ?, failure_message = '', reviewed_by = ?, reviewed_at = ?, updated_at = ?
            WHERE refund_id = ?`, [rejectReason, reviewedBy, now, now, latest.refund_id]);
        } else {
          throw new RequestError(409, 'REFUND_REVIEW_CONFLICT', '当前退款已在处理中或已完成，无法驳回');
        }
        await connection.execute(`UPDATE orders SET status = 'paid', refund_reason = '' WHERE order_id = ?`, [id]);
        const updated = await one(orderWithHospitalQuote + ' WHERE orders.order_id = ?', [id], connection);
        latest = await one(latestRefundByOrderSql, [id], connection);
        return orderDetail(updated, 'admin', mode, refundRecord(latest));
      });
    },
    async beginRefundExecution(id, reviewedBy) {
      return transaction(async connection => {
        const row = await one(orderWithHospitalQuote + ' WHERE orders.order_id = ? FOR UPDATE', [id], connection);
        if (!row) return null;
        if (row.type !== 'hospital' || row.status !== 'refundRequested' || row.payment !== 'paid') {
          throw new RequestError(409, 'REFUND_REVIEW_CONFLICT', '该订单当前不在待审核退款状态');
        }
        const latest = await one(latestRefundByOrderSql + ' FOR UPDATE', [id], connection);
        const now = new Date();
        const iso = now.toISOString();
        let refundId;
        let reason = row.refund_reason || '医院陪护退款';
        const amountCents = Number(row.amount);
        if (!latest) {
          refundId = refundNumber(now);
          await connection.execute(`INSERT INTO order_refunds
            (refund_id, order_id, owner_key, reason, amount_cents, status, reviewed_by, reviewed_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'processing', ?, ?, ?, ?)`,
          [refundId, id, row.owner_key, reason, amountCents, reviewedBy, iso, iso, iso]);
        } else if (latest.status === 'pending') {
          refundId = latest.refund_id;
          reason = latest.reason;
          await connection.execute(`UPDATE order_refunds
            SET status = 'processing', failure_message = '', reviewed_by = ?, reviewed_at = ?, updated_at = ?
            WHERE refund_id = ?`, [reviewedBy, iso, iso, refundId]);
        } else if (latest.status === 'failed') {
          refundId = refundNumber(now);
          reason = latest.reason;
          await connection.execute(`INSERT INTO order_refunds
            (refund_id, order_id, owner_key, reason, amount_cents, status, reviewed_by, reviewed_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'processing', ?, ?, ?, ?)`,
          [refundId, id, row.owner_key, reason, amountCents, reviewedBy, iso, iso, iso]);
        } else {
          throw new RequestError(409, 'REFUND_REVIEW_CONFLICT', '该订单退款正在处理中或已完成');
        }
        const current = await one('SELECT * FROM order_refunds WHERE refund_id = ?', [refundId], connection);
        return { refund: refundRecord(current), orderId: id, totalCents: amountCents, refundCents: amountCents, reason };
      });
    },
    async finishRefundExecution(refundId, { status, wechatRefundId = null, failureMessage = '' }) {
      return transaction(async connection => {
        const refundRow = await one('SELECT * FROM order_refunds WHERE refund_id = ? FOR UPDATE', [refundId], connection);
        if (!refundRow) return null;
        const orderRow = await one(orderWithHospitalQuote + ' WHERE orders.order_id = ? FOR UPDATE', [refundRow.order_id], connection);
        if (!orderRow) return null;
        if (refundRow.status === 'succeeded') {
          return orderDetail(orderRow, 'admin', mode, refundRecord(refundRow));
        }
        const now = new Date().toISOString();
        const nextWechatId = wechatRefundId || refundRow.wechat_refund_id;
        if (status === 'succeeded') {
          await connection.execute(`UPDATE order_refunds
            SET status = 'succeeded', wechat_refund_id = ?, failure_message = '', updated_at = ?
            WHERE refund_id = ?`, [nextWechatId, now, refundId]);
          await connection.execute(`UPDATE orders SET status = 'refunded', payment = 'refunded' WHERE order_id = ?`, [refundRow.order_id]);
        } else if (status === 'processing') {
          await connection.execute(`UPDATE order_refunds
            SET status = 'processing', wechat_refund_id = ?, failure_message = '', updated_at = ?
            WHERE refund_id = ?`, [nextWechatId, now, refundId]);
        } else {
          await connection.execute(`UPDATE order_refunds
            SET status = 'failed', wechat_refund_id = ?, failure_message = ?, updated_at = ?
            WHERE refund_id = ?`, [nextWechatId, cleanFailureMessage(failureMessage), now, refundId]);
        }
        const updatedOrder = await one(orderWithHospitalQuote + ' WHERE orders.order_id = ?', [refundRow.order_id], connection);
        const updatedRefund = await one('SELECT * FROM order_refunds WHERE refund_id = ?', [refundId], connection);
        return orderDetail(updatedOrder, 'admin', mode, refundRecord(updatedRefund));
      });
    },
    async getOrderRefund(orderId) {
      return refundRecord(await one(latestRefundByOrderSql, [orderId]));
    },
    async getRefundById(refundId) {
      return refundRecord(await one('SELECT * FROM order_refunds WHERE refund_id = ?', [refundId]));
    },
    async searchOrders({ role, ...filters }) {
      const { countSql, countParams, anchorSql, anchorParams, pageQuery } =
        orderQueries(filters, { columns: orderSummaryColumns, expandedCursor: true });
      async function readPage(connection, anchor) {
        const { sql, params } = pageQuery(anchor);
        // One statement keeps the page and exact count in the same snapshot,
        // including when the requested page is empty.
        const [rows] = await connection.execute(`
          SELECT totals.count, page_rows.*
          FROM (${countSql}) AS totals
          LEFT JOIN (${sql}) AS page_rows ON TRUE
          ORDER BY page_rows.created_at DESC, page_rows.row_id DESC
        `, [...countParams, ...params]);
        return orderPage(rows[0].row_id === null ? [] : rows, rows[0].count, filters.page, role, mode);
      }
      if (!anchorSql) return readPage(pool, null);
      const connection = await pool.getConnection();
      try {
        await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await connection.query('START TRANSACTION READ ONLY');
        const anchor = await one(anchorSql, anchorParams, connection);
        const result = await readPage(connection, anchor);
        await connection.commit();
        return result;
      } catch (error) {
        try {
          await connection.rollback();
        } catch {
          connection.destroy();
        }
        throw error;
      } finally {
        connection.release();
      }
    },
    async getOrder(id, ownerKey, role) {
      const row = ownerKey
        ? await one(orderWithHospitalQuote + ' WHERE orders.order_id = ? AND orders.owner_key = ?', [id, ownerKey])
        : await one(orderWithHospitalQuote + ' WHERE orders.order_id = ?', [id]);
      if (!row) return null;
      const refund = row.type === 'hospital' ? refundRecord(await one(latestRefundByOrderSql, [row.order_id])) : null;
      return orderDetail(row, role, mode, refund);
    },
    async getOrderByRequest(ownerKey, requestKey) {
      const row = await readQuotedByRequest(ownerKey, requestKey);
      return row ? orderDetail(row, 'patient', mode) : null;
    },
    async hospitalOrderEvidence(id, ownerKey = null) {
      const row = ownerKey === null
        ? await one(hospitalEvidenceSql, [id])
        : await one(hospitalEvidenceSql + ' AND orders.owner_key = ?', [id, ownerKey]);
      return hospitalAgreementRecord(row);
    },
    async overview() {
      const { total, hospital, home, refundRequested } = await one(`
        SELECT COUNT(*) AS total, COUNT(CASE WHEN type = 'hospital' THEN 1 END) AS hospital,
          COUNT(CASE WHEN type = 'home' THEN 1 END) AS home,
          COUNT(CASE WHEN status = 'refundRequested' THEN 1 END) AS refundRequested
        FROM orders
      `, []);
      return { all: Number(total), hospital: Number(hospital), home: Number(home), refundRequested: Number(refundRequested) };
    },
    async recent(role) {
      const [rows] = await pool.execute(
        `SELECT ${orderSummaryColumns}, ${orderSummaryQuoteColumn} FROM orders ORDER BY created_at DESC, row_id DESC LIMIT 3`);
      return rows.map(row => orderSummary(row, role, mode));
    },
  };
}
