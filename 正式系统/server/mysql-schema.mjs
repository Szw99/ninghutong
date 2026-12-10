import { createHash } from 'node:crypto';
import { initialHospitalPrices } from './hospital-storage.mjs';
import { initialSystemDepartments } from './system-settings.mjs';

const schemaVersion = '3';
const indexVersion = '1';
const tableOptions = 'ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin';
const performanceIndexes = {
  sessions: { sessions_owner_role: '(owner_key, role)' },
  orders: {
    orders_type_recent: '(type, created_at DESC, row_id DESC)',
    orders_status_recent: '(status, created_at DESC, row_id DESC, type)',
  },
};

function indexDefinitions(table) {
  return Object.entries(performanceIndexes[table]).map(([name, columns]) => `INDEX ${name} ${columns}`);
}

const settingsTable = `CREATE TABLE settings (
  name VARCHAR(50) PRIMARY KEY,
  value VARCHAR(50) NOT NULL
) ${tableOptions}`;

const sessionsTable = `CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  role VARCHAR(10) NOT NULL CHECK (role IN ('patient', 'manager', 'admin')),
  owner_key VARCHAR(255) NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  INDEX sessions_expiration (expires_at),
  ${indexDefinitions('sessions').join(',\n  ')}
) ${tableOptions}`;

const wechatPatientsTable = `CREATE TABLE IF NOT EXISTS wechat_patients (
  owner_key VARCHAR(255) PRIMARY KEY,
  created_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
) ${tableOptions}`;

const managerAccessTable = `CREATE TABLE IF NOT EXISTS manager_access (
  owner_key VARCHAR(255) PRIMARY KEY,
  granted_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revoked_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin
) ${tableOptions}`;

const ordersTable = `CREATE TABLE IF NOT EXISTS orders (
  row_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id VARCHAR(80) NOT NULL UNIQUE,
  owner_key VARCHAR(255) NOT NULL,
  request_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  type VARCHAR(10) NOT NULL CHECK (type IN ('home', 'hospital')),
  status VARCHAR(20) NOT NULL CHECK (status IN ('reserved', 'paid', 'refundRequested', 'refunded')),
  payment VARCHAR(10) NOT NULL CHECK (payment IN ('offline', 'paid', 'refunded')),
  created_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  patient VARCHAR(100) NOT NULL,
  self_care VARCHAR(10) NOT NULL DEFAULT '' CHECK (self_care IN ('', '自理', '半自理', '不能自理')),
  address VARCHAR(100) NOT NULL,
  floor VARCHAR(100) NOT NULL,
  contact VARCHAR(100) NOT NULL,
  phone VARCHAR(25) NOT NULL,
  phone_digits VARCHAR(15) NOT NULL,
  dial_phone VARCHAR(16) NOT NULL,
  note VARCHAR(200) NOT NULL,
  amount BIGINT CHECK (amount IS NULL OR amount >= 0),
  department VARCHAR(100) NOT NULL DEFAULT '',
  bed VARCHAR(100) NOT NULL DEFAULT '' CHECK (bed NOT REGEXP '[^0-9]'),
  no_bed TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (no_bed IN (0, 1)),
  gender VARCHAR(10) NOT NULL DEFAULT '' CHECK (gender IN ('', '男护工', '女护工')),
  consent TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (consent IN (0, 1)),
  refund_reason VARCHAR(200) NOT NULL DEFAULT '',
  UNIQUE KEY orders_owner_request (owner_key, request_key),
  INDEX orders_owner_recent (owner_key, created_at DESC, row_id DESC),
  INDEX orders_recent (created_at DESC, row_id DESC),
  ${indexDefinitions('orders').join(',\n  ')}
) ${tableOptions}`;

const hospitalCheckoutTables = {
  hospital_price_catalog: `
    id TINYINT UNSIGNED PRIMARY KEY CHECK (id = 1),
    revision INT UNSIGNED NOT NULL CHECK (revision >= 1),
    items_json JSON NOT NULL
  `,
  hospital_price_history: `
    revision INT UNSIGNED PRIMARY KEY CHECK (revision >= 2),
    changed_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    changed_by VARCHAR(255) NOT NULL,
    changes_json JSON NOT NULL
  `,
  hospital_order_evidence: `
    order_id VARCHAR(80) PRIMARY KEY,
    signed_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    signature_json JSON NOT NULL,
    agreement_json JSON NOT NULL,
    quote_json JSON NOT NULL
  `,
};

const paymentIntegrationTables = {
  wechat_openids: `
    owner_key VARCHAR(255) PRIMARY KEY,
    openid VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
  `,
  hospital_payments: `
    order_id VARCHAR(80) PRIMARY KEY,
    owner_key VARCHAR(255) NOT NULL,
    request_key VARCHAR(128) NOT NULL,
    request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    signed_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    openid VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    total_cents BIGINT NOT NULL CHECK (total_cents > 0),
    snapshot_json JSON,
    transaction_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin UNIQUE,
    UNIQUE KEY hospital_payments_owner_request (owner_key, request_key)
  `,
  hospital_payment_closures: `
    order_id VARCHAR(80) PRIMARY KEY,
    closed_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    reason VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
  `,
  order_refunds: `
    refund_id VARCHAR(80) PRIMARY KEY,
    order_id VARCHAR(80) NOT NULL,
    owner_key VARCHAR(255) NOT NULL,
    reason VARCHAR(200) NOT NULL,
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    status VARCHAR(20) NOT NULL CHECK (status IN ('pending', 'rejected', 'processing', 'succeeded', 'failed')),
    reject_reason VARCHAR(200) NOT NULL DEFAULT '',
    reviewed_by VARCHAR(255) NOT NULL DEFAULT '',
    reviewed_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
    wechat_refund_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin,
    failure_message VARCHAR(200) NOT NULL DEFAULT '',
    created_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    updated_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    INDEX order_refunds_order_recent (order_id, created_at DESC)
  `,
  order_notice_outbox: `
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    order_id VARCHAR(80) NOT NULL,
    order_type VARCHAR(10) NOT NULL CHECK (order_type IN ('hospital', 'home')),
    recipient_key VARCHAR(255) NOT NULL,
    occurred_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'uncertain', 'skipped')),
    attempts INT UNSIGNED NOT NULL DEFAULT 0,
    next_attempt_at BIGINT UNSIGNED NOT NULL DEFAULT 0,
    lease_id VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin,
    lease_until BIGINT UNSIGNED,
    code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
    UNIQUE KEY order_notice_recipient (order_id, recipient_key),
    INDEX order_notice_due (status, next_attempt_at, id),
    INDEX order_notice_lease (status, lease_until)
  `,
};

const systemConfigTable = `
  id TINYINT UNSIGNED PRIMARY KEY CHECK (id = 1),
  revision INT UNSIGNED NOT NULL CHECK (revision >= 1),
  departments_json JSON NOT NULL,
  company_phone VARCHAR(25) NOT NULL DEFAULT '',
  agreement_seq INT UNSIGNED NOT NULL DEFAULT 0,
  agreement_json JSON,
  updated_at VARCHAR(27) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  updated_by VARCHAR(255) NOT NULL DEFAULT ''
`;

async function addSystemConfig(connection, tables) {
  if (!tables.has('system_config')) {
    await connection.query(`CREATE TABLE IF NOT EXISTS system_config (${systemConfigTable}) ${tableOptions}`);
  } else if (tables.get('system_config') !== 'BASE TABLE') {
    throw new Error('MySQL 系统设置数据表结构不兼容');
  }
  await connection.execute(`INSERT INTO system_config (id, revision, departments_json) VALUES (1, 1, ?)
    ON DUPLICATE KEY UPDATE id = id`, [initialSystemDepartments()]);
}

async function addPaymentIntegration(connection, tables) {
  for (const [name, columns] of Object.entries(paymentIntegrationTables)) {
    if (!tables.has(name)) await connection.query(`CREATE TABLE IF NOT EXISTS ${name} (${columns}) ${tableOptions}`);
    else if (tables.get(name) !== 'BASE TABLE') throw new Error('MySQL 支付和通知数据表结构不兼容');
  }
}

async function addHospitalCheckout(connection, tables, version) {
  const entries = Object.entries(hospitalCheckoutTables);
  if (version === '1') {
    if (entries.some(([name]) => tables.get(name) !== 'BASE TABLE')) throw new Error('MySQL 医院陪护数据表不完整');
    return;
  }
  if (version !== undefined || entries.some(([name]) => tables.has(name) && tables.get(name) !== 'BASE TABLE')) {
    throw new Error('MySQL 医院陪护数据表版本与当前服务不兼容');
  }
  // Add new tables under the existing schema lock without changing the rollback-compatible marker.
  for (const [name, columns] of entries) {
    if (!tables.has(name)) await connection.query(`CREATE TABLE IF NOT EXISTS ${name} (${columns}) ${tableOptions}`);
  }
  await connection.execute(`INSERT INTO hospital_price_catalog (id, revision, items_json) VALUES (1, 1, ?)
    ON DUPLICATE KEY UPDATE id = id`, [initialHospitalPrices()]);
  await connection.execute("INSERT INTO settings (name, value) VALUES ('hospital_checkout_schema', '1')");
}

async function addPerformanceIndexes(connection) {
  const [rows] = await connection.query(`SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName
    FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('sessions', 'orders')`);
  const existing = new Set(rows.map(({ tableName, indexName }) => `${tableName}.${indexName}`));
  const pending = Object.entries(performanceIndexes).map(([table, indexes]) => {
    const missing = Object.entries(indexes).filter(([name]) => !existing.has(`${table}.${name}`));
    return [table, missing.map(([name, columns]) => `ADD INDEX ${name} ${columns}`)];
  }).filter(([, additions]) => additions.length);
  if (pending.length) {
    const [[{ lockWaitTimeout }]] = await connection.query('SELECT @@SESSION.lock_wait_timeout AS lockWaitTimeout');
    await connection.query('SET SESSION lock_wait_timeout = 3');
    try {
      for (const [table, additions] of pending) {
        await connection.query(`ALTER TABLE ${table} ${additions.join(', ')}, ALGORITHM=INPLACE, LOCK=NONE`);
      }
    } catch (error) {
      if (error.code === 'ER_LOCK_WAIT_TIMEOUT') {
        console.warn('MySQL 表锁繁忙，服务继续使用现有索引，下次启动时再补建');
        return;
      }
      if (!['ER_TABLEACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_SPECIFIC_ACCESS_DENIED_ERROR'].includes(error.code)) throw error;
      console.warn('MySQL 账号暂时无权补建性能索引，服务继续使用现有索引');
      return;
    } finally {
      await connection.query('SET SESSION lock_wait_timeout = ?', [Number(lockWaitTimeout)]);
    }
  }
  // Keep schema_version compatible with the previous service during a rollback.
  await connection.execute(`INSERT INTO settings (name, value) VALUES ('index_version', ?)
    ON DUPLICATE KEY UPDATE value = ?`, [indexVersion, indexVersion]);
}

export async function migrateMysql(pool, mode) {
  const connection = await pool.getConnection();
  let lockName;
  let locked = false;
  try {
    const [[{ name }]] = await connection.query('SELECT DATABASE() AS name');
    if (!name) throw new Error('请指定宁护通专用的 MySQL 数据库');
    const databaseHash = createHash('sha256').update(name.toLowerCase()).digest('base64url');
    lockName = 'ninghutong-schema:' + databaseHash;
    const [[{ acquired }]] = await connection.execute('SELECT GET_LOCK(?, 15) AS acquired', [lockName]);
    if (acquired !== 1) throw new Error('未能获取 MySQL 初始化锁，请重试启动');
    locked = true;

    const [objects] = await connection.query(`SELECT TABLE_NAME AS name, TABLE_TYPE AS type
      FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`);
    const tables = new Map(objects.map(({ name, type }) => [name, type]));
    if (!tables.has('settings')) {
      if (tables.size) throw new Error('MySQL 数据库不为空且未由宁护通初始化');
      await connection.query(settingsTable);
      tables.set('settings', 'BASE TABLE');
    }
    if (tables.get('settings') !== 'BASE TABLE') throw new Error('MySQL 数据库结构不兼容');

    const [markers] = await connection.query(`SELECT name, value FROM settings
      WHERE name IN ('environment', 'schema_version', 'index_version', 'hospital_checkout_schema')`);
    const settings = new Map(markers.map(({ name, value }) => [name, value]));
    // Mark the environment before creating business tables. MySQL DDL commits implicitly.
    if (!settings.size) {
      const [existing] = await connection.query('SELECT 1 FROM settings LIMIT 1');
      if (tables.size !== 1 || existing.length) throw new Error('MySQL 数据库不为空且未由宁护通初始化');
      await connection.execute("INSERT INTO settings (name, value) VALUES ('environment', ?), ('schema_version', '0')", [mode]);
      settings.set('environment', mode);
      settings.set('schema_version', '0');
    }

    if (settings.get('environment') !== mode) throw new Error('数据库与当前运行环境不一致');
    const version = settings.get('schema_version');
    const originalTables = ['sessions', 'orders'];
    const patientTables = [...originalTables, 'wechat_patients'];
    const businessTables = [...patientTables, 'manager_access'];
    if (version === schemaVersion) {
      if (businessTables.some(name => tables.get(name) !== 'BASE TABLE')) {
        throw new Error('MySQL 数据库结构不完整');
      }
      if (settings.get('index_version') !== indexVersion) await addPerformanceIndexes(connection);
      await addHospitalCheckout(connection, tables, settings.get('hospital_checkout_schema'));
      await addPaymentIntegration(connection, tables);
      await addSystemConfig(connection, tables);
      return;
    }
    if (version !== '0' && version !== '1' && version !== '2') throw new Error('MySQL 数据库版本与当前服务不兼容');
    if (businessTables.some(name => tables.has(name) && tables.get(name) !== 'BASE TABLE')) {
      throw new Error('MySQL 数据库结构不兼容');
    }

    if (version === '0') {
      await connection.query(sessionsTable);
      await connection.query(ordersTable);
    } else if ((version === '1' ? originalTables : patientTables).some(name => !tables.has(name))) {
      throw new Error('MySQL 数据库结构不完整');
    }
    if (version !== '2') await connection.query(wechatPatientsTable);
    await connection.query(managerAccessTable);
    await connection.execute("UPDATE settings SET value = ? WHERE name = 'schema_version'", [schemaVersion]);
    if (settings.get('index_version') !== indexVersion) await addPerformanceIndexes(connection);
    await addHospitalCheckout(connection, tables, settings.get('hospital_checkout_schema'));
    await addPaymentIntegration(connection, tables);
    await addSystemConfig(connection, tables);
  } finally {
    let reusable = true;
    if (locked) {
      try {
        const [[{ released }]] = await connection.execute('SELECT RELEASE_LOCK(?) AS released', [lockName]);
        reusable = released === 1;
      } catch {
        reusable = false;
      }
    }
    if (reusable) connection.release();
    else connection.destroy();
  }
}
