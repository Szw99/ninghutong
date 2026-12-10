import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hospitalDate } from './hospital-checkout.mjs';
import {
  createWechatPaymentQuote, noticeLeaseMs, noticeRecord, noticeResultValues, paidHospitalValues, paymentLifecycle,
  paymentProofMismatch, paymentRecord, pendingPaymentSummary, requireClosureReason, requirePaymentCheckout,
  requirePaymentProof, requireWechatOpenId,
} from './wechat-payment-storage.mjs';
import {
  createHospitalQuote, decodeJson, hospitalAgreementRecord, hospitalCatalogRecord, hospitalCheckoutIdentity,
  hospitalEvidenceSql, hospitalHistoryRecord, initialHospitalPrices, orderSummaryQuoteColumn, orderWithHospitalQuote,
  requireHospitalCheckout, updateHospitalCatalog,
} from './hospital-storage.mjs';
import { RequestError } from './validation.mjs';
import {
  applySystemSettingsUpdate, editableSystemSettings, initialSystemDepartments, systemSettingsRecord, systemSettingsRowValues,
} from './system-settings.mjs';
import { cleanFailureMessage, refundNumber, refundRecord } from './order-refunds.mjs';

export const pageSize = 6;
export const sessionSeconds = 8 * 60 * 60;
function migrate(db, mode) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > 5) throw new Error('数据库版本高于当前服务支持的版本');
    if (version === 0) {
      db.exec(`
        CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE sessions (
          token_hash TEXT PRIMARY KEY,
          role TEXT NOT NULL CHECK (role IN ('patient', 'manager', 'admin')),
          owner_key TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX sessions_expiration ON sessions(expires_at);

        CREATE TABLE orders (
          row_id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id TEXT NOT NULL UNIQUE,
          owner_key TEXT NOT NULL,
          request_key TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('home', 'hospital')),
          status TEXT NOT NULL CHECK (status IN ('reserved', 'paid', 'refundRequested', 'refunded')),
          payment TEXT NOT NULL CHECK (payment IN ('offline', 'paid', 'refunded')),
          created_at TEXT NOT NULL,
          patient TEXT NOT NULL,
          self_care TEXT NOT NULL DEFAULT '' CHECK (self_care IN ('', '自理', '半自理', '不能自理')),
          address TEXT NOT NULL,
          floor TEXT NOT NULL,
          contact TEXT NOT NULL,
          phone TEXT NOT NULL,
          phone_digits TEXT NOT NULL,
          dial_phone TEXT NOT NULL,
          note TEXT NOT NULL,
          amount INTEGER CHECK (amount IS NULL OR amount >= 0),
          UNIQUE (owner_key, request_key)
        ) STRICT;
        CREATE INDEX orders_owner_recent ON orders(owner_key, created_at DESC, row_id DESC);
        CREATE INDEX orders_recent ON orders(created_at DESC, row_id DESC);
      `);
      db.prepare('INSERT INTO settings (name, value) VALUES (?, ?)').run('environment', mode);
    }
    const environment = db.prepare('SELECT value FROM settings WHERE name = ?').get('environment');
    if (environment?.value !== mode) throw new Error('数据库与当前运行环境不一致');
    if (version === 1) {
      db.exec(`
        ALTER TABLE orders ADD COLUMN self_care TEXT NOT NULL DEFAULT ''
          CHECK (self_care IN ('', '自理', '半自理', '不能自理'));
      `);
    }
    if (version < 3) {
      db.exec(`
        ALTER TABLE orders ADD COLUMN department TEXT NOT NULL DEFAULT '';
        ALTER TABLE orders ADD COLUMN bed TEXT NOT NULL DEFAULT '' CHECK (bed NOT GLOB '*[^0-9]*');
        ALTER TABLE orders ADD COLUMN no_bed INTEGER NOT NULL DEFAULT 0 CHECK (no_bed IN (0, 1));
        ALTER TABLE orders ADD COLUMN gender TEXT NOT NULL DEFAULT '' CHECK (gender IN ('', '男护工', '女护工'));
        ALTER TABLE orders ADD COLUMN consent INTEGER NOT NULL DEFAULT 0 CHECK (consent IN (0, 1));
        ALTER TABLE orders ADD COLUMN refund_reason TEXT NOT NULL DEFAULT '';
      `);
    }
    if (version < 4) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wechat_patients (
          owner_key TEXT PRIMARY KEY,
          created_at TEXT NOT NULL
        ) STRICT;
      `);
    }
    if (version < 5) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS manager_access (
          owner_key TEXT PRIMARY KEY,
          granted_at TEXT NOT NULL,
          revoked_at TEXT
        ) STRICT;
        PRAGMA user_version = 5;
      `);
    }
    // This is an additive feature. Keep the existing schema version readable on rollback.
    db.exec(`
      CREATE TABLE IF NOT EXISTS hospital_price_catalog (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        items_json TEXT NOT NULL CHECK (json_valid(items_json))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS hospital_price_history (
        revision INTEGER PRIMARY KEY CHECK (revision >= 2),
        changed_at TEXT NOT NULL,
        changed_by TEXT NOT NULL,
        changes_json TEXT NOT NULL CHECK (json_valid(changes_json))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS hospital_order_evidence (
        order_id TEXT PRIMARY KEY,
        signed_at TEXT NOT NULL,
        signature_json TEXT NOT NULL CHECK (json_valid(signature_json)),
        agreement_json TEXT NOT NULL CHECK (json_valid(agreement_json)),
        quote_json TEXT NOT NULL CHECK (json_valid(quote_json))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS wechat_openids (
        owner_key TEXT PRIMARY KEY,
        openid TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS hospital_payments (
        order_id TEXT PRIMARY KEY,
        owner_key TEXT NOT NULL,
        request_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        signed_at TEXT NOT NULL,
        openid TEXT NOT NULL,
        total_cents INTEGER NOT NULL CHECK (total_cents > 0),
        snapshot_json TEXT CHECK (json_valid(snapshot_json)),
        transaction_id TEXT UNIQUE,
        UNIQUE (owner_key, request_key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS hospital_payment_closures (
        order_id TEXT PRIMARY KEY,
        closed_at TEXT NOT NULL,
        reason TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS order_refunds (
        refund_id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        owner_key TEXT NOT NULL,
        reason TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        status TEXT NOT NULL CHECK (status IN ('pending', 'rejected', 'processing', 'succeeded', 'failed')),
        reject_reason TEXT NOT NULL DEFAULT '',
        reviewed_by TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT NOT NULL DEFAULT '',
        wechat_refund_id TEXT,
        failure_message TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS order_refunds_order_recent ON order_refunds(order_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS order_notice_outbox (
        id INTEGER PRIMARY KEY,
        order_id TEXT NOT NULL,
        order_type TEXT NOT NULL CHECK (order_type IN ('hospital', 'home')),
        recipient_key TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'uncertain', 'skipped')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        lease_id TEXT,
        lease_until INTEGER,
        code TEXT NOT NULL DEFAULT '',
        UNIQUE (order_id, recipient_key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS system_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        departments_json TEXT NOT NULL CHECK (json_valid(departments_json)),
        company_phone TEXT NOT NULL DEFAULT '',
        agreement_seq INTEGER NOT NULL DEFAULT 0,
        agreement_json TEXT CHECK (agreement_json IS NULL OR json_valid(agreement_json)),
        updated_at TEXT NOT NULL DEFAULT '',
        updated_by TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE INDEX IF NOT EXISTS order_notice_due ON order_notice_outbox(status, next_attempt_at, id);
      CREATE INDEX IF NOT EXISTS order_notice_lease ON order_notice_outbox(status, lease_until);
    `);
    db.prepare(`INSERT INTO hospital_price_catalog (id, revision, items_json) VALUES (1, 1, ?)
      ON CONFLICT (id) DO NOTHING`).run(initialHospitalPrices());
    db.prepare(`INSERT INTO system_config (id, revision, departments_json) VALUES (1, 1, ?)
      ON CONFLICT (id) DO NOTHING`).run(initialSystemDepartments());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function isWechatOwnerKey(ownerKey) {
  return typeof ownerKey === 'string' && /^wechat:[a-f0-9]{64}$/.test(ownerKey);
}

export function requireWechatOwnerKey(ownerKey) {
  if (!isWechatOwnerKey(ownerKey)) throw new Error('请使用有效的微信账号标识');
}

export function managerAccessRecord(row) {
  return row ? {
    ownerKey: row.owner_key, active: row.revoked_at === null, grantedAt: row.granted_at, revokedAt: row.revoked_at,
  } : null;
}

export function orderNumber(now) {
  return 'PH' + hospitalDate.format(now).replaceAll('-', '').slice(2) + randomBytes(4).toString('hex').toUpperCase();
}

function orderLocation(row, role) {
  if (row.type === 'home' || !row.department) {
    return [row.address, row.floor].filter(Boolean).join(role === 'patient' ? ' ' : ' · ');
  }
  return row.department + ' · ' + (row.no_bed ? '暂未分配床位' : row.bed + ' 床');
}

export function orderSummary(row, role, mode) {
  const summary = {
    id: row.order_id,
    type: row.type,
    status: row.status,
    createdAt: row.created_at,
    location: orderLocation(row, role),
    patient: row.patient,
    contact: row.contact,
    amount: row.amount === null ? null : row.amount / 100,
  };
  if (role === 'patient' && row.type === 'hospital') summary.payment = row.payment;
  if (mode === 'demo' && row.type === 'hospital') summary.demo = true;
  if (row.type === 'hospital' && row.hospital_quote_json != null) summary.hospitalQuote = decodeJson(row.hospital_quote_json);
  if (role === 'manager') summary.dialPhone = row.dial_phone;
  return summary;
}

export function orderDetail(row, role, mode, refund = null) {
  return {
    ...orderSummary(row, role, mode),
    dialPhone: row.dial_phone,
    selfCare: row.self_care,
    address: row.address,
    floor: row.floor,
    phone: row.phone,
    note: row.note,
    payment: row.payment,
    ...(row.type === 'hospital' && {
      department: row.department,
      bed: row.bed,
      noBed: Boolean(row.no_bed),
      gender: row.gender,
      consent: Boolean(row.consent),
      refundReason: row.refund_reason,
      ...(row.hospital_quote_json == null ? {} : { agreementSigned: true }),
      ...(refund ? { refund } : {}),
    }),
  };
}

function makeFilters({ ownerKey, service, status, q }) {
  const clauses = [];
  const values = [];
  if (ownerKey) { clauses.push('owner_key = ?'); values.push(ownerKey); }
  if (service !== 'all') { clauses.push('type = ?'); values.push(service); }
  if (status !== 'all') { clauses.push('status = ?'); values.push(status); }
  if (q) {
    const terms = ['order_id', 'contact', 'patient', 'phone'].map((field) => 'instr(lower(' + field + '), lower(?)) > 0');
    values.push(q, q, q, q);
    const digits = q.replace(/[^0-9]/g, '');
    if (digits && /^[0-9+ ()-]+$/.test(q)) {
      terms.push('instr(phone_digits, ?) > 0');
      values.push(digits);
    }
    clauses.push('(' + terms.join(' OR ') + ')');
  }
  return { where: clauses.length ? ' WHERE ' + clauses.join(' AND ') : '', values };
}

export function orderQueries({ page, cursor, ...filters }, { columns = '*', expandedCursor = false } = {}) {
  const { where, values } = makeFilters(filters);
  const condition = where ? where + ' AND ' : ' WHERE ';
  return {
    countSql: 'SELECT count(*) AS count FROM orders' + where,
    countParams: values,
    anchorSql: cursor ? 'SELECT created_at, row_id FROM orders' + condition + 'order_id = ?' : null,
    anchorParams: cursor ? [...values, cursor] : [],
    pageQuery(anchor) {
      if (cursor && !anchor) throw new RequestError(400, 'INVALID_CURSOR', '列表位置已变化，请刷新后再试');
      const cursorClause = expandedCursor
        ? '(created_at < ? OR (created_at = ? AND row_id < ?))'
        : '(created_at, row_id) < (?, ?)';
      const pageWhere = cursor ? condition + cursorClause : where;
      const pageValues = cursor
        ? [...values, anchor.created_at, ...(expandedCursor ? [anchor.created_at] : []), anchor.row_id]
        : values;
      return {
        sql: `SELECT ${columns}, ${orderSummaryQuoteColumn} FROM orders${pageWhere} ORDER BY created_at DESC, row_id DESC LIMIT ? OFFSET ?`,
        params: [...pageValues, pageSize + 1, cursor ? 0 : (page - 1) * pageSize],
      };
    },
  };
}

export function orderPage(rows, count, page, role, mode) {
  const hasMore = rows.length > pageSize;
  const resultRows = rows.slice(0, pageSize);
  return {
    orders: resultRows.map(row => orderSummary(row, role, mode)),
    total: Number(count),
    page,
    pageSize,
    hasMore,
    ...(hasMore && role !== 'patient' ? { nextCursor: resultRows.at(-1).order_id } : {}),
  };
}

export function openStore(dbPath, mode) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    migrate(db, mode);
    db.exec('PRAGMA journal_mode = WAL');
  } catch (error) {
    db.close();
    throw error;
  }

  const saveWechatPatient = db.prepare(`INSERT INTO wechat_patients (owner_key, created_at) VALUES (?, ?)
    ON CONFLICT (owner_key) DO NOTHING`);
  const allowLocalManager = mode === 'local' || mode === 'demo';
  const findManager = db.prepare('SELECT * FROM manager_access WHERE owner_key = ?');
  const listManagers = db.prepare('SELECT * FROM manager_access ORDER BY owner_key');
  const grantManager = db.prepare(`
    INSERT INTO manager_access (owner_key, granted_at) VALUES (?, ?)
    ON CONFLICT (owner_key) DO UPDATE SET
      granted_at = CASE WHEN manager_access.revoked_at IS NULL THEN manager_access.granted_at ELSE excluded.granted_at END,
      revoked_at = NULL
    RETURNING *
  `);
  const revokeManager = db.prepare(`
    UPDATE manager_access SET revoked_at = COALESCE(revoked_at, ?) WHERE owner_key = ? RETURNING *
  `);
  const deleteManagerSessions = db.prepare("DELETE FROM sessions WHERE role = 'manager' AND owner_key = ?");
  const saveSession = db.prepare('INSERT INTO sessions (token_hash, role, owner_key, expires_at) VALUES (?, ?, ?, ?)');
  const readSession = db.prepare(`
    SELECT s.role, s.owner_key FROM sessions s
    WHERE s.token_hash = ? AND s.expires_at > ? AND (
      s.role <> 'manager' OR (? = 1 AND s.owner_key = 'local-manager')
      OR EXISTS (SELECT 1 FROM manager_access m WHERE m.owner_key = s.owner_key AND m.revoked_at IS NULL)
    )
  `);
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const insertOrder = db.prepare(`
    INSERT INTO orders (
      order_id, owner_key, request_key, request_hash, type, status, payment, created_at,
      patient, self_care, address, floor, contact, phone, phone_digits, dial_phone, note
    ) VALUES (?, ?, ?, ?, 'home', 'reserved', 'offline', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_key, request_key) DO NOTHING RETURNING *
  `);
  const insertPaidHospitalOrder = db.prepare(`
    INSERT INTO orders (
      order_id, owner_key, request_key, request_hash, type, status, payment, created_at,
      patient, self_care, address, floor, contact, phone, phone_digits, dial_phone, note,
      amount, department, bed, no_bed, gender, consent
    ) VALUES (?, ?, ?, ?, 'hospital', 'paid', 'paid', ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_key, request_key) DO NOTHING RETURNING *
  `);
  const requestDemoRefund = mode === 'demo' ? db.prepare(`
    UPDATE orders SET status = 'refundRequested', refund_reason = ?
    WHERE order_id = ? AND owner_key = ? AND type = 'hospital' AND status = 'paid' AND payment = 'paid'
      AND refund_reason = ''
  `) : null;
  const readByRequest = db.prepare('SELECT * FROM orders WHERE owner_key = ? AND request_key = ?');
  const orderByIdWithQuote = db.prepare(orderWithHospitalQuote + ' WHERE orders.order_id = ?');
  const ownedOrderWithQuote = db.prepare(orderWithHospitalQuote + ' WHERE orders.order_id = ? AND orders.owner_key = ?');
  const requestOrderWithQuote = db.prepare(orderWithHospitalQuote + ' WHERE orders.owner_key = ? AND orders.request_key = ?');
  const readHospitalPrices = db.prepare('SELECT revision, items_json FROM hospital_price_catalog WHERE id = 1');
  const readSystemConfig = db.prepare(`SELECT revision, departments_json, company_phone, agreement_seq, agreement_json, updated_at, updated_by
    FROM system_config WHERE id = 1`);
  const saveSystemConfig = db.prepare(`UPDATE system_config
    SET revision = ?, departments_json = ?, company_phone = ?, agreement_seq = ?, agreement_json = ?, updated_at = ?, updated_by = ?
    WHERE id = 1`);
  const saveHospitalPrices = db.prepare('UPDATE hospital_price_catalog SET revision = ?, items_json = ? WHERE id = 1');
  const savePriceHistory = db.prepare(`INSERT INTO hospital_price_history (revision, changed_at, changed_by, changes_json)
    VALUES (?, ?, ?, ?)`);
  const readPriceHistory = db.prepare(`SELECT revision, changed_at, changed_by, changes_json
    FROM hospital_price_history ORDER BY revision DESC`);
  const saveHospitalEvidence = db.prepare(`INSERT INTO hospital_order_evidence
    (order_id, signed_at, signature_json, agreement_json, quote_json) VALUES (?, ?, ?, ?, ?)`);
  const readHospitalEvidence = db.prepare(hospitalEvidenceSql);
  const readOwnedHospitalEvidence = db.prepare(hospitalEvidenceSql + ' AND orders.owner_key = ?');
  const saveWechatOpenId = db.prepare(`INSERT INTO wechat_openids (owner_key, openid) VALUES (?, ?)
    ON CONFLICT (owner_key) DO NOTHING`);
  const readWechatOpenId = db.prepare('SELECT openid FROM wechat_openids WHERE owner_key = ?');
  const paymentByRequest = db.prepare('SELECT * FROM hospital_payments WHERE owner_key = ? AND request_key = ?');
  const paymentById = db.prepare('SELECT * FROM hospital_payments WHERE order_id = ?');
  const paymentStateById = db.prepare(`SELECT p.*, c.closed_at, c.reason AS close_reason
    FROM hospital_payments AS p
    LEFT JOIN hospital_payment_closures AS c ON c.order_id = p.order_id
    WHERE p.order_id = ?`);
  const paymentStateByRequest = db.prepare(`SELECT p.*, c.closed_at, c.reason AS close_reason
    FROM hospital_payments AS p
    LEFT JOIN hospital_payment_closures AS c ON c.order_id = p.order_id
    WHERE p.owner_key = ? AND p.request_key = ?`);
  const pendingPaymentsByOwner = db.prepare(`SELECT p.*, c.closed_at, c.reason AS close_reason
    FROM hospital_payments AS p
    LEFT JOIN hospital_payment_closures AS c ON c.order_id = p.order_id
    WHERE p.owner_key = ? AND p.transaction_id IS NULL AND c.order_id IS NULL
    ORDER BY p.signed_at DESC LIMIT 10`);
  const insertPaymentClosure = db.prepare(`INSERT INTO hospital_payment_closures (order_id, closed_at, reason)
    SELECT order_id, ?, ? FROM hospital_payments WHERE order_id = ? AND transaction_id IS NULL
    ON CONFLICT (order_id) DO NOTHING`);
  const latestRefundByOrder = db.prepare('SELECT * FROM order_refunds WHERE order_id = ? ORDER BY created_at DESC, refund_id DESC LIMIT 1');
  const refundById = db.prepare('SELECT * FROM order_refunds WHERE refund_id = ?');
  const insertRefund = db.prepare(`INSERT INTO order_refunds
    (refund_id, order_id, owner_key, reason, amount_cents, status, reject_reason, reviewed_by, reviewed_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateRefundReject = db.prepare(`UPDATE order_refunds
    SET status = 'rejected', reject_reason = ?, failure_message = '', reviewed_by = ?, reviewed_at = ?, updated_at = ?
    WHERE refund_id = ?`);
  const updateRefundBegin = db.prepare(`UPDATE order_refunds
    SET status = 'processing', failure_message = '', reviewed_by = ?, reviewed_at = ?, updated_at = ?
    WHERE refund_id = ?`);
  const updateRefundResult = db.prepare(`UPDATE order_refunds
    SET status = ?, wechat_refund_id = ?, failure_message = ?, updated_at = ?
    WHERE refund_id = ?`);
  const setOrderRefundRequested = db.prepare(`UPDATE orders SET status = 'refundRequested', refund_reason = ? WHERE order_id = ?`);
  const resetOrderPaid = db.prepare(`UPDATE orders SET status = 'paid', refund_reason = '' WHERE order_id = ?`);
  const setOrderRefunded = db.prepare(`UPDATE orders SET status = 'refunded', payment = 'refunded' WHERE order_id = ?`);
  const paymentByTransaction = db.prepare('SELECT order_id FROM hospital_payments WHERE transaction_id = ?');
  const insertPayment = db.prepare(`INSERT INTO hospital_payments
    (order_id, owner_key, request_key, request_hash, signed_at, openid, total_cents, snapshot_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`);
  const recordPaymentSuccess = db.prepare('UPDATE hospital_payments SET transaction_id = ?, snapshot_json = NULL WHERE order_id = ?');
  const insertOrderNotice = db.prepare(`INSERT INTO order_notice_outbox (order_id, order_type, recipient_key, occurred_at)
    VALUES (?, ?, ?, ?) ON CONFLICT (order_id, recipient_key) DO NOTHING`);
  const expireOrderNotices = db.prepare(`UPDATE order_notice_outbox
    SET status = 'uncertain', code = 'lease-expired', lease_id = NULL, lease_until = NULL
    WHERE status = 'sending' AND lease_until <= ?`);
  const nextOrderNotice = db.prepare(`SELECT * FROM order_notice_outbox
    WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at, id LIMIT 1`);
  const claimNotice = db.prepare(`UPDATE order_notice_outbox SET
    status = 'sending', attempts = attempts + 1, lease_id = ?, lease_until = ? WHERE id = ?`);
  const finishNotice = db.prepare(`UPDATE order_notice_outbox SET
    status = ?, next_attempt_at = ?, code = ?, lease_id = NULL, lease_until = NULL
    WHERE id = ? AND status = 'sending' AND lease_id = ?`);
  const summaries = db.prepare(`
    SELECT count(*) AS "all", count(*) FILTER (WHERE type = 'hospital') AS hospital,
      count(*) FILTER (WHERE type = 'home') AS home,
      count(*) FILTER (WHERE status = 'refundRequested') AS "refundRequested"
    FROM orders
  `);
  const recent = db.prepare(`SELECT *, ${orderSummaryQuoteColumn} FROM orders ORDER BY created_at DESC, row_id DESC LIMIT 3`);

  function placedOrder(added, ownerKey, requestKey, fingerprint) {
    if (added) return { order: orderDetail(added, 'patient', mode), created: true };
    const existing = readByRequest.get(ownerKey, requestKey);
    return existing?.request_hash === fingerprint ? { order: orderDetail(existing, 'patient', mode), created: false } : null;
  }

  function createSession(role, ownerKey) {
    const now = Date.now();
    const token = randomBytes(32).toString('base64url');
    deleteExpired.run(now);
    saveSession.run(digest(token), role, ownerKey, now + sessionSeconds * 1000);
    return token;
  }

  function transaction(run) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function enqueueOrderNotices(id, type, occurredAt, recipients) {
    for (const recipient of new Set(recipients)) {
      requireWechatOwnerKey(recipient);
      insertOrderNotice.run(id, type, recipient, occurredAt);
    }
  }

  return {
    close: () => db.close(),
    registerWechatPatient(ownerKey) {
      saveWechatPatient.run(ownerKey, new Date().toISOString());
    },
    rememberWechatOpenId(ownerKey, openid) {
      requireWechatOwnerKey(ownerKey);
      requireWechatOpenId(openid);
      saveWechatOpenId.run(ownerKey, openid);
      if (readWechatOpenId.get(ownerKey).openid !== openid) throw paymentProofMismatch();
    },
    wechatOpenId(ownerKey) {
      return readWechatOpenId.get(ownerKey)?.openid ?? null;
    },
    managerAccess(ownerKey) {
      return isWechatOwnerKey(ownerKey) && findManager.get(ownerKey)?.revoked_at === null;
    },
    grantManagerAccess(ownerKey) {
      requireWechatOwnerKey(ownerKey);
      return managerAccessRecord(grantManager.get(ownerKey, new Date().toISOString()));
    },
    revokeManagerAccess(ownerKey) {
      requireWechatOwnerKey(ownerKey);
      return transaction(() => {
        const record = revokeManager.get(new Date().toISOString(), ownerKey);
        if (record) deleteManagerSessions.run(ownerKey);
        return managerAccessRecord(record);
      });
    },
    listManagerAccess() {
      return listManagers.all().map(managerAccessRecord);
    },
    newManagerSession(ownerKey) {
      if (!isWechatOwnerKey(ownerKey)) return null;
      return transaction(() => findManager.get(ownerKey)?.revoked_at === null ? createSession('manager', ownerKey) : null);
    },
    newSession(role, ownerKey) {
      if (role === 'manager' && (!allowLocalManager || ownerKey !== 'local-manager')) {
        throw new Error('管理端会话需要有效授权');
      }
      return createSession(role, ownerKey);
    },
    session(token) {
      return token ? readSession.get(digest(token), Date.now(), Number(allowLocalManager)) : null;
    },
    revoke(token) {
      if (token) deleteSession.run(digest(token));
    },
    placeOrder(ownerKey, requestKey, fields, { noticeRecipients = [] } = {}) {
      const fingerprint = digest(JSON.stringify(fields));
      const now = new Date();
      const { patient, selfCare, address, floor, contact, phone, dialPhone, note } = fields;
      const place = () => {
        const added = insertOrder.get(orderNumber(now), ownerKey, requestKey, fingerprint, now.toISOString(),
          patient, selfCare, address, floor, contact, phone, dialPhone.replace(/[^0-9]/g, ''), dialPhone, note);
        if (added) enqueueOrderNotices(added.order_id, 'home', added.created_at, noticeRecipients);
        return placedOrder(added, ownerKey, requestKey, fingerprint);
      };
      return noticeRecipients.length ? transaction(place) : place();
    },
    claimOrderNotice(now, leaseId) {
      return transaction(() => {
        expireOrderNotices.run(now);
        const row = nextOrderNotice.get(now);
        if (!row) return null;
        claimNotice.run(leaseId, now + noticeLeaseMs, row.id);
        return noticeRecord(row);
      });
    },
    finishOrderNotice(id, leaseId, result) {
      return finishNotice.run(...noticeResultValues(result), id, leaseId).changes === 1;
    },
    hospitalPrices() {
      return hospitalCatalogRecord(readHospitalPrices.get());
    },
    systemSettings(options) {
      return systemSettingsRecord(readSystemConfig.get(), options);
    },
    updateSystemSettings(update, changedBy, options) {
      return transaction(() => {
        const row = readSystemConfig.get();
        const current = editableSystemSettings(row, options);
        const { changed, next } = applySystemSettingsUpdate(current, update, options);
        if (changed) {
          saveSystemConfig.run(...systemSettingsRowValues(next, new Date().toISOString(), changedBy));
          return systemSettingsRecord(readSystemConfig.get(), options);
        }
        return systemSettingsRecord(row, options);
      });
    },
    hospitalPriceHistory() {
      return readPriceHistory.all().map(hospitalHistoryRecord);
    },
    updateHospitalPrices(update, changedBy) {
      return transaction(() => {
        const { catalog, changes } = updateHospitalCatalog(hospitalCatalogRecord(readHospitalPrices.get()), update);
        if (changes.length) {
          saveHospitalPrices.run(catalog.revision, JSON.stringify(catalog.items));
          savePriceHistory.run(catalog.revision, new Date().toISOString(), changedBy, JSON.stringify(changes));
        }
        return catalog;
      });
    },
    placeDemoHospitalOrder(ownerKey, requestKey, fields, checkout) {
      if (mode !== 'demo') throw new Error('当前环境不能写入演示订单');
      requireHospitalCheckout(checkout);
      const fingerprint = digest(hospitalCheckoutIdentity(fields, checkout));
      return transaction(() => {
        const existing = requestOrderWithQuote.get(ownerKey, requestKey);
        if (existing) {
          return existing.request_hash === fingerprint ? { order: orderDetail(existing, 'patient', mode), created: false } : null;
        }
        const quote = createHospitalQuote(hospitalCatalogRecord(readHospitalPrices.get()), checkout);
        const now = new Date();
        const added = insertPaidHospitalOrder.get(orderNumber(now), ownerKey, requestKey, fingerprint, now.toISOString(),
          ...paidHospitalValues(fields, quote.totalCents));
        const quoteJson = JSON.stringify(quote);
        saveHospitalEvidence.run(added.order_id, now.toISOString(), JSON.stringify(checkout.signature),
          JSON.stringify(checkout.agreement), quoteJson);
        return { order: orderDetail({ ...added, hospital_quote_json: quote }, 'patient', mode), created: true };
      });
    },
    prepareHospitalPayment(ownerKey, requestKey, fields, checkout, openid) {
      requireWechatOwnerKey(ownerKey);
      requirePaymentCheckout(checkout, openid);
      const fingerprint = digest(hospitalCheckoutIdentity(fields, checkout));
      return transaction(() => {
        const existing = paymentByRequest.get(ownerKey, requestKey);
        if (existing) return existing.request_hash === fingerprint && existing.openid === openid ? paymentRecord(existing) : null;
        const quote = createWechatPaymentQuote(hospitalCatalogRecord(readHospitalPrices.get()), checkout);
        const now = new Date();
        const snapshot = JSON.stringify({ fields, quote, agreement: checkout.agreement, signature: checkout.signature });
        return paymentRecord(insertPayment.get(orderNumber(now), ownerKey, requestKey, fingerprint, now.toISOString(),
          openid, quote.totalCents, snapshot));
      });
    },
    getHospitalPayment(id, ownerKey) {
      const row = paymentById.get(id);
      return row && (ownerKey === undefined || row.owner_key === ownerKey) ? paymentRecord(row) : null;
    },
    getHospitalPaymentByRequest(ownerKey, requestKey) {
      return paymentRecord(paymentByRequest.get(ownerKey, requestKey));
    },
    getHospitalPaymentState(id, ownerKey, options) {
      const row = paymentStateById.get(id);
      return row && (ownerKey === undefined || row.owner_key === ownerKey) ? paymentLifecycle(row, options) : null;
    },
    getHospitalPaymentStateByRequest(ownerKey, requestKey, options) {
      return paymentLifecycle(paymentStateByRequest.get(ownerKey, requestKey), options);
    },
    listPendingHospitalPayments(ownerKey, options) {
      return pendingPaymentsByOwner.all(ownerKey).map(row => pendingPaymentSummary(row, options)).filter(Boolean);
    },
    closeHospitalPayment(id, reason) {
      requireClosureReason(reason);
      return insertPaymentClosure.run(new Date().toISOString(), reason, id).changes === 1;
    },
    settleHospitalPayment(proof, { noticeRecipients = [] } = {}) {
      return transaction(() => {
        const row = paymentById.get(proof.orderId);
        if (!row) return null;
        requirePaymentProof(row, proof);
        if (row.transaction_id) return { order: orderDetail(orderByIdWithQuote.get(row.order_id), 'patient', mode), created: false };
        if (paymentByTransaction.get(proof.transactionId)) throw paymentProofMismatch();
        const { fields, quote, agreement, signature } = decodeJson(row.snapshot_json);
        const paidAt = new Date().toISOString();
        const added = insertPaidHospitalOrder.get(row.order_id, row.owner_key, 'wechat-pay/' + row.order_id,
          row.request_hash, paidAt, ...paidHospitalValues(fields, quote.totalCents));
        saveHospitalEvidence.run(row.order_id, row.signed_at, JSON.stringify(signature), JSON.stringify(agreement), JSON.stringify(quote));
        recordPaymentSuccess.run(proof.transactionId, row.order_id);
        enqueueOrderNotices(row.order_id, 'hospital', paidAt, noticeRecipients);
        return { order: orderDetail({ ...added, hospital_quote_json: quote }, 'patient', mode), created: true };
      });
    },
    applyForRefund(id, ownerKey, reason) {
      return transaction(() => {
        const row = ownedOrderWithQuote.get(id, ownerKey);
        if (!row) return null;
        if (row.type !== 'hospital' || row.payment !== 'paid') {
          throw new RequestError(409, 'REFUND_UNAVAILABLE', '该订单当前无法申请退款');
        }
        const latest = latestRefundByOrder.get(id);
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
        insertRefund.run(refundNumber(now), id, ownerKey, reason, Number(row.amount), 'pending', '', '', '', iso, iso);
        setOrderRefundRequested.run(reason, id);
        return orderDetail(orderByIdWithQuote.get(id), 'patient', mode, refundRecord(latestRefundByOrder.get(id)));
      });
    },
    applyForDemoRefund(id, ownerKey, reason) {
      if (!requestDemoRefund) throw new Error('当前环境不能写入演示退款申请');
      return this.applyForRefund(id, ownerKey, reason);
    },
    rejectRefund(id, rejectReason, reviewedBy) {
      return transaction(() => {
        const row = orderByIdWithQuote.get(id);
        if (!row) return null;
        if (row.type !== 'hospital' || row.status !== 'refundRequested' || row.payment !== 'paid') {
          throw new RequestError(409, 'REFUND_REVIEW_CONFLICT', '该订单当前不在待审核退款状态');
        }
        const latest = latestRefundByOrder.get(id);
        const now = new Date().toISOString();
        if (!latest) {
          insertRefund.run(refundNumber(), id, row.owner_key, row.refund_reason || '退款申请', Number(row.amount),
            'rejected', rejectReason, reviewedBy, now, now, now);
        } else if (['pending', 'failed'].includes(latest.status)) {
          updateRefundReject.run(rejectReason, reviewedBy, now, now, latest.refund_id);
        } else {
          throw new RequestError(409, 'REFUND_REVIEW_CONFLICT', '当前退款已在处理中或已完成，无法驳回');
        }
        resetOrderPaid.run(id);
        return orderDetail(orderByIdWithQuote.get(id), 'admin', mode, refundRecord(latestRefundByOrder.get(id)));
      });
    },
    beginRefundExecution(id, reviewedBy) {
      return transaction(() => {
        const row = orderByIdWithQuote.get(id);
        if (!row) return null;
        if (row.type !== 'hospital' || row.status !== 'refundRequested' || row.payment !== 'paid') {
          throw new RequestError(409, 'REFUND_REVIEW_CONFLICT', '该订单当前不在待审核退款状态');
        }
        const latest = latestRefundByOrder.get(id);
        const now = new Date();
        const iso = now.toISOString();
        let refundId;
        let reason = row.refund_reason || '医院陪护退款';
        const amountCents = Number(row.amount);
        if (!latest) {
          refundId = refundNumber(now);
          insertRefund.run(refundId, id, row.owner_key, reason, amountCents, 'processing', '', reviewedBy, iso, iso, iso);
        } else if (latest.status === 'pending') {
          refundId = latest.refund_id;
          reason = latest.reason;
          updateRefundBegin.run(reviewedBy, iso, iso, refundId);
        } else if (latest.status === 'failed') {
          refundId = refundNumber(now);
          reason = latest.reason;
          insertRefund.run(refundId, id, row.owner_key, reason, amountCents, 'processing', '', reviewedBy, iso, iso, iso);
        } else {
          throw new RequestError(409, 'REFUND_REVIEW_CONFLICT', '该订单退款正在处理中或已完成');
        }
        return { refund: refundRecord(refundById.get(refundId)), orderId: id, totalCents: amountCents, refundCents: amountCents, reason };
      });
    },
    finishRefundExecution(refundId, { status, wechatRefundId = null, failureMessage = '' }) {
      return transaction(() => {
        const refundRow = refundById.get(refundId);
        if (!refundRow) return null;
        const orderRow = orderByIdWithQuote.get(refundRow.order_id);
        if (!orderRow) return null;
        if (refundRow.status === 'succeeded') {
          return orderDetail(orderRow, 'admin', mode, refundRecord(refundRow));
        }
        const now = new Date().toISOString();
        const nextWechatId = wechatRefundId || refundRow.wechat_refund_id;
        if (status === 'succeeded') {
          updateRefundResult.run('succeeded', nextWechatId, '', now, refundId);
          setOrderRefunded.run(refundRow.order_id);
        } else if (status === 'processing') {
          updateRefundResult.run('processing', nextWechatId, '', now, refundId);
        } else {
          updateRefundResult.run('failed', nextWechatId, cleanFailureMessage(failureMessage), now, refundId);
        }
        return orderDetail(orderByIdWithQuote.get(refundRow.order_id), 'admin', mode, refundRecord(refundById.get(refundId)));
      });
    },
    getOrderRefund(orderId) {
      return refundRecord(latestRefundByOrder.get(orderId));
    },
    getRefundById(refundId) {
      return refundRecord(refundById.get(refundId));
    },
    searchOrders({ role, ...filters }) {
      const { countSql, countParams, anchorSql, anchorParams, pageQuery } = orderQueries(filters);
      const { count } = db.prepare(countSql).get(...countParams);
      const anchor = anchorSql ? db.prepare(anchorSql).get(...anchorParams) : null;
      const { sql, params } = pageQuery(anchor);
      return orderPage(db.prepare(sql).all(...params), count, filters.page, role, mode);
    },
    getOrder(id, ownerKey, role) {
      const row = ownerKey ? ownedOrderWithQuote.get(id, ownerKey) : orderByIdWithQuote.get(id);
      if (!row) return null;
      const refund = row.type === 'hospital' ? refundRecord(latestRefundByOrder.get(row.order_id)) : null;
      return orderDetail(row, role, mode, refund);
    },
    getOrderByRequest(ownerKey, requestKey) {
      const row = requestOrderWithQuote.get(ownerKey, requestKey);
      return row ? orderDetail(row, 'patient', mode) : null;
    },
    hospitalOrderEvidence(id, ownerKey = null) {
      const row = ownerKey === null ? readHospitalEvidence.get(id) : readOwnedHospitalEvidence.get(id, ownerKey);
      return hospitalAgreementRecord(row);
    },
    overview: () => summaries.get(),
    recent: (role) => recent.all().map((row) => orderSummary(row, role, mode)),
  };
}
