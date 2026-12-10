import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { trialHospitalCheckout, trialHospitalPrice } from './fixtures/hospital.mjs';

const mysqlUrl = process.env.CARE_TEST_MYSQL_URL;
const optIn = { skip: !mysqlUrl && '设置 CARE_TEST_MYSQL_URL 后运行 MySQL 联调' };

const home = {
  patient: '测试·照护人🍀', selfCare: '半自理', address: '联调路 8 号', floor: 'A-302',
  contact: '联调联系人', phone: '(0375) 1234567', note: '需要协助出行。',
};
const hospital = {
  patient: home.patient, selfCare: home.selfCare, contact: home.contact, phone: home.phone,
  note: home.note, department: '内科病区', bed: '012', noBed: false, gender: '女护工', consent: true,
  ...trialHospitalCheckout,
};

async function fixture(t) {
  const { createMysqlCareServer } = await import('./index.mjs');
  assert.equal(typeof createMysqlCareServer, 'function');
  const { createConnection } = await import('mysql2/promise');
  let url;
  try {
    url = new URL(mysqlUrl);
  } catch {
    throw new Error('CARE_TEST_MYSQL_URL 格式无效');
  }
  assert.equal(url.protocol, 'mysql:');
  assert.ok(url.pathname === '' || url.pathname === '/', '测试连接不要指定数据库');
  const database = 'ninghutong_integration_' + randomBytes(8).toString('hex');
  const credentials = {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
  if (process.env.CARE_TEST_MYSQL_CA) {
    credentials.ssl = { ca: await readFile(process.env.CARE_TEST_MYSQL_CA) };
  }
  const connection = await createConnection(credentials);
  const active = new Set();
  let created = false;
  t.after(async () => {
    try {
      await Promise.all([...active].map((app) => app.close()));
    } finally {
      try {
        if (created) await connection.query('DROP DATABASE ??', [database]);
      } finally {
        await connection.end();
      }
    }
  });
  await connection.query('CREATE DATABASE ??', [database]);
  created = true;
  await connection.query('USE ??', [database]);
  const mysql = { ...credentials, database };

  async function start(mode = 'local', options) {
    const app = await createMysqlCareServer({ mysql, mode, ...options });
    active.add(app);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const base = 'http://127.0.0.1:' + app.server.address().port;
    async function call(path, { body, token, cookie, key } = {}) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = 'Bearer ' + token;
      if (cookie) headers.Cookie = cookie;
      if (key) headers['Idempotency-Key'] = key;
      const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
      });
      return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie') };
    }
    return {
      call,
      async identity(identity) {
        const response = await call('/api/auth/local', { body: { identity } });
        assert.equal(response.status, 200);
        assert.ok(response.body.token);
        return { token: response.body.token };
      },
      async admin() {
        const response = await call('/api/auth/admin', { body: { username: 'dev-admin', password: 'dev-care-2026' } });
        assert.equal(response.status, 200);
        assert.match(response.cookie, /HttpOnly/i);
        return { cookie: response.cookie.split(';')[0] };
      },
      async close() {
        await app.close();
        active.delete(app);
      },
    };
  }

  return {
    start,
    async query(statement, params) {
      const [rows] = await connection.query(statement, params);
      return rows;
    },
    createMysqlCareServer,
    mysql,
  };
}

test('MySQL 跨实例重复提交、三端查单、权限、滚动分页与重启', optIn, async (t) => {
  const { start } = await fixture(t);
  const [app, parallel] = await Promise.all([start(), start()]);
  const [patient, other, manager, admin] = await Promise.all([
    app.identity('patient'), app.identity('patient-other'), app.identity('manager'), app.admin(),
  ]);
  const post = { ...patient, body: home, key: 'same-intent-A' };
  const submitted = await Promise.all([
    app.call('/api/patient/orders', post), parallel.call('/api/patient/orders', post),
  ]);
  assert.deepEqual(submitted.map(({ status }) => status).sort(), [200, 201]);
  const order = submitted[0].body.order;
  assert.equal(submitted[1].body.order.id, order.id);
  assert.equal(order.payment, 'offline');
  assert.equal(order.status, 'reserved');
  assert.equal(order.createdAt, new Date(order.createdAt).toISOString());
  assert.equal((await app.call('/api/patient/orders', { ...post, body: { ...home, floor: 'B-504' } })).status, 409);

  const lookup = '/api/patient/orders/by-request?requestKey=' + post.key;
  assert.deepEqual(await parallel.call(lookup, patient).then(({ status, body }) => ({ status, body })), {
    status: 200, body: { order },
  });
  assert.equal((await parallel.call(lookup, other)).status, 404);

  const patientPath = '/api/patient/orders/' + order.id;
  const managePath = '/api/manage/orders/' + order.id;
  for (const [path, auth] of [[patientPath, patient], [managePath, manager], [managePath, admin]]) {
    const response = await parallel.call(path, auth);
    assert.equal(response.status, 200);
    const stored = response.body.order;
    assert.equal(stored.id, order.id);
    assert.equal(stored.patient, home.patient);
    assert.equal(stored.phone, home.phone);
    assert.equal(stored.selfCare, home.selfCare);
    assert.equal(stored.floor, home.floor);
  }
  assert.equal((await app.call(patientPath, other)).status, 404);
  assert.equal((await app.call('/api/manage/orders', patient)).status, 403);
  assert.equal((await app.call('/api/manage/orders')).status, 401);
  assert.equal((await app.call('/api/patient/orders', { ...post, ...manager })).status, 403);

  const ids = [order.id];
  for (const key of ['same-intent-a', 'page-2', 'page-3', 'page-4', 'page-5', 'page-6']) {
    const response = await app.call('/api/patient/orders', { ...post, key });
    assert.equal(response.status, 201);
    ids.push(response.body.order.id);
  }
  const list = '/api/manage/orders?service=home&status=reserved';
  const first = (await app.call(list, manager)).body;
  assert.equal(first.total, 7);
  assert.equal(first.orders.length, 6);
  assert.equal(first.orders[0].dialPhone, '03751234567');
  const newer = await parallel.call('/api/patient/orders', { ...post, key: 'new-ahead' });
  assert.equal(newer.status, 201);
  const second = (await app.call(list + '&page=2&cursor=' + first.nextCursor, manager)).body;
  assert.equal(second.total, 8);
  assert.equal(second.hasMore, false);
  assert.deepEqual([...first.orders, ...second.orders].map(({ id }) => id), ids.reverse());
  const found = (await app.call('/api/manage/orders?q=03751234567', admin)).body;
  assert.equal(found.total, 8);
  assert.equal(found.orders[0].id, newer.body.order.id);
  assert.equal(found.orders[0].phone, undefined);
  assert.equal(found.orders[0].dialPhone, undefined);
  const counts = (await app.call('/api/manage/overview', admin)).body;
  assert.deepEqual(counts, { all: 8, hospital: 0, home: 8, refundRequested: 0 });
  const emptyPage = (await app.call('/api/manage/orders?page=3', admin)).body;
  assert.deepEqual(emptyPage, { orders: [], total: 8, page: 3, pageSize: 6, hasMore: false });
  const noMatches = (await app.call('/api/manage/orders?status=refundRequested', admin)).body;
  assert.deepEqual(noMatches, { orders: [], total: 0, page: 1, pageSize: 6, hasMore: false });
  const invalidCursor = await app.call('/api/manage/orders?status=refundRequested&cursor=' + first.nextCursor, manager);
  assert.equal(invalidCursor.status, 400);
  assert.equal(invalidCursor.body.error.code, 'INVALID_CURSOR');

  await app.close();
  await parallel.close();
  const restarted = await start();
  const afterRestart = await restarted.call(patientPath, patient);
  assert.equal(afterRestart.status, 200);
  assert.equal(afterRestart.body.order.createdAt, order.createdAt);
});

test('MySQL 隔离演示库并保持退款申请的重试语义', optIn, async (t) => {
  const { start, createMysqlCareServer, mysql } = await fixture(t);
  const app = await start('demo');
  const checkout = '/api/demo/patient/hospital-orders';
  const [patient, other, manager] = await Promise.all([
    app.identity('patient'), app.identity('patient-other'), app.identity('manager'),
  ]);
  const outgoing = { ...patient, body: hospital, key: 'hospital' };
  const place = await Promise.all([app.call(checkout, outgoing), app.call(checkout, outgoing)]);
  assert.deepEqual(place.map(result => result.status).sort(), [200, 201]);
  const created = place.find(result => result.status === 201);
  const { id } = created.body.order;
  assert.equal(created.body.order.bed, '012');
  assert.equal(created.body.order.amount, trialHospitalPrice);
  assert.equal(created.body.order.agreementSigned, true);
  const evidencePath = '/api/patient/orders/' + id + '/agreement';
  const evidence = (await app.call(evidencePath, patient)).body.evidence;
  assert.deepEqual(evidence.signature, hospital.signature);
  assert.equal((await app.call(evidencePath, other)).status, 404);
  const { cookie } = await app.admin();
  const pricesPath = '/api/admin/hospital-prices';
  const prices = (await app.call(pricesPath, { cookie })).body;
  const items = prices.items.map(({id: tier, priceCents}) => ({
    id: tier, priceCents: tier === hospital.tierId ? priceCents + 1000 : priceCents
  }));
  const update = await app.call(pricesPath, { cookie, body: { revision: prices.revision, items } });
  assert.equal(update.status, 200);
  assert.equal((await app.call(checkout, { ...outgoing, key: 'stale-hospital' })).body.error.code, 'HOSPITAL_PRICE_CHANGED');
  assert.equal((await app.call(checkout, outgoing)).body.order.amount, trialHospitalPrice);
  const refund = '/api/demo/patient/orders/' + id + '/refund';
  const body = { reason: '  填错了住院信息  ' };
  assert.equal((await app.call(refund, { ...other, body })).status, 404);
  const attempts = await Promise.all([app.call(refund, { ...patient, body }), app.call(refund, { ...patient, body })]);
  for (const response of attempts) {
    assert.equal(response.status, 200);
    assert.equal(response.body.order.refundReason, '填错了住院信息');
  }
  assert.equal((await app.call(refund, { ...patient, body: { reason: '另一个原因' } })).status, 409);
  const detail = (await app.call('/api/manage/orders/' + id, manager)).body.order;
  assert.equal(detail.status, 'refundRequested');
  assert.equal(detail.payment, 'paid');

  await app.close();
  await assert.rejects(() => createMysqlCareServer({ mysql, mode: 'local' }), /数据库与当前运行环境不一致/);
  const restarted = await start('demo');
  const persisted = (await restarted.call('/api/manage/orders/' + id, manager)).body.order;
  assert.equal(persisted.refundReason, '填错了住院信息');
  assert.deepEqual((await restarted.call(evidencePath, patient)).body.evidence, evidence);
  assert.equal((await restarted.call('/api/hospital/prices')).body.revision, prices.revision + 1);
});

test('MySQL 档位新增和编辑可跨实例读取，版本冲突不会覆盖价格', optIn, async (t) => {
  const { start } = await fixture(t);
  const [app, parallel] = await Promise.all([start('demo'), start('demo')]);
  const [administrator, patient] = await Promise.all([app.admin(), app.identity('patient')]);
  const pricesPath = '/api/admin/hospital-prices';
  const first = (await app.call(pricesPath, administrator)).body;
  const create = { revision: first.revision, action: 'create', name: '综合照护套餐', unit: '24小时', priceCents: 32_500 };
  const added = await app.call(pricesPath, { ...administrator, body: create });
  assert.equal(added.status, 200);
  assert.equal(added.body.items.length, first.items.length + 1);
  const tier = added.body.items.at(-1);
  const startDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const prepaidDays = 2;
  const quotePath = '/api/hospital/quote?tierId=' + tier.id + '&startDate=' + startDate + '&prepaidDays=' + prepaidDays;
  const oldQuote = (await parallel.call(quotePath)).body;
  const body = {
    ...hospital, tierId: tier.id, startDate, prepaidDays,
    priceRevision: oldQuote.quote.revision, agreementVersion: oldQuote.agreementVersion,
  };
  const key = 'dynamic-tier-snapshot';
  const orderPath = '/api/demo/patient/hospital-orders';
  const placed = await parallel.call(orderPath, { ...patient, body, key });
  assert.equal(placed.status, 201);
  assert.equal(placed.body.order.amount, 650);

  const update = { revision: added.body.revision, action: 'update', id: tier.id, name: '综合照护全天套餐', unit: '天' };
  const saves = await Promise.all([
    app.call(pricesPath, { ...administrator, body: { ...update, priceCents: 34_500 } }),
    parallel.call(pricesPath, { ...administrator, body: { ...update, priceCents: 35_600 } }),
  ]);
  assert.deepEqual(saves.map(save => save.status).sort(), [200, 409]);
  assert.equal(saves.find(save => save.status === 409).body.error.code, 'HOSPITAL_PRICE_CHANGED');
  const finalCatalog = saves.find(save => save.status === 200).body;
  const updated = finalCatalog.items.at(-1);
  assert.deepEqual(finalCatalog.history[0].changes[0].before, {
    name: create.name, unit: create.unit, priceCents: create.priceCents,
  });
  assert.deepEqual(finalCatalog.history[0].changes[0].after, {
    name: update.name, unit: update.unit, priceCents: updated.priceCents,
  });
  const replay = await app.call(orderPath, { ...patient, body, key });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.order.hospitalQuote, oldQuote.quote);

  await Promise.all([app.close(), parallel.close()]);
  const restarted = await start('demo');
  assert.deepEqual((await restarted.call(pricesPath, administrator)).body, finalCatalog);
  const persisted = (await restarted.call('/api/manage/orders', administrator)).body.orders[0];
  assert.deepEqual(persisted.hospitalQuote, oldQuote.quote);
  assert.equal(persisted.hospitalQuote.startDate, startDate);
  assert.equal(persisted.hospitalQuote.prepaidDays, prepaidDays);
  const latestQuote = (await restarted.call(quotePath)).body.quote;
  assert.equal(latestQuote.name, update.name);
  assert.equal(latestQuote.unit, update.unit);
  assert.equal(latestQuote.totalCents, updated.priceCents * prepaidDays);
});

test('MySQL 微信首次登录跨实例只创建一个患者，重启后仍可查看本人订单', optIn, async (t) => {
  const { start, query } = await fixture(t);
  const accounts = new Map([
    ['patient-first-code', 'fake-openid-first-patient'],
    ['patient-retry-code', 'fake-openid-first-patient'],
    ['patient-restart-code', 'fake-openid-first-patient'],
    ['patient-other-code', 'fake-openid-other-patient'],
    ['manager-code', 'fake-openid-first-patient'],
  ]);
  const production = {
    adminUsername: 'mysql-test-admin',
    adminPassword: 'mysql-test-admin-password',
    wechat: {
      appId: 'wx1234567890abcdef',
      appSecret: 'test-secret',
      async fetch(input) {
        const url = new URL(input);
        assert.equal(url.origin + url.pathname, 'https://api.weixin.qq.com/sns/jscode2session');
        assert.equal(url.searchParams.get('appid'), 'wx1234567890abcdef');
        assert.equal(url.searchParams.get('secret'), 'test-secret');
        assert.equal(url.searchParams.get('grant_type'), 'authorization_code');
        const openid = accounts.get(url.searchParams.get('js_code'));
        assert.ok(openid);
        return Response.json({ openid, session_key: 'test-upstream-session-key' });
      },
    },
  };
  const [app, parallel] = await Promise.all([start('production', production), start('production', production)]);
  assert.deepEqual(await query('SELECT owner_key FROM wechat_patients'), []);
  const loginPath = '/api/auth/wechat';
  const [first, repeated] = await Promise.all([
    app.call(loginPath, { body: { code: 'patient-first-code', entry: 'patient' } }),
    parallel.call(loginPath, { body: { code: 'patient-retry-code', entry: 'patient' } }),
  ]);
  for (const response of [first, repeated]) {
    assert.equal(response.status, 200);
    assert.equal(response.body.role, 'patient');
    assert.ok(response.body.token);
    assert.ok(response.body.accountId);
    assert.doesNotMatch(JSON.stringify(response.body), /fake-openid|test-upstream-session-key/);
  }
  assert.equal(first.body.accountId, repeated.body.accountId);
  const patientRecord = await query('SELECT owner_key, created_at FROM wechat_patients');
  assert.equal(patientRecord.length, 1);
  assert.ok(patientRecord[0].owner_key);
  assert.ok(patientRecord[0].created_at);
  assert.equal((await app.call(loginPath, { body: { code: 'manager-code', entry: 'manager' } })).status, 403);

  const placed = await app.call('/api/patient/orders', {
    body: home, token: first.body.token, key: 'wechat-home-order',
  });
  assert.equal(placed.status, 201);
  const orderPath = '/api/patient/orders/' + placed.body.order.id;
  assert.equal((await parallel.call(orderPath, { token: repeated.body.token })).status, 200);
  await app.close();
  await parallel.close();

  const restarted = await start('production', production);
  const patient = await restarted.call(loginPath, { body: { code: 'patient-restart-code', entry: 'patient' } });
  assert.equal(patient.status, 200);
  assert.equal(patient.body.accountId, first.body.accountId);
  assert.deepEqual(await query('SELECT owner_key, created_at FROM wechat_patients'), patientRecord);
  const saved = await restarted.call(orderPath, { token: patient.body.token });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.order.id, placed.body.order.id);
  const other = await restarted.call(loginPath, { body: { code: 'patient-other-code', entry: 'patient' } });
  assert.equal(other.status, 200);
  assert.notEqual(other.body.accountId, patient.body.accountId);
  assert.equal((await restarted.call(orderPath, { token: other.body.token })).status, 404);
});

test('MySQL 自动升级 v1 并保留旧预约和会话', optIn, async (t) => {
  const { start, query } = await fixture(t);
  const legacy = await start();
  const patient = await legacy.identity('patient');
  const placed = await legacy.call('/api/patient/orders', { ...patient, body: home, key: 'before-schema-upgrade' });
  assert.equal(placed.status, 201);
  await legacy.close();
  await query('DROP TABLE IF EXISTS manager_access');
  await query('DROP TABLE IF EXISTS wechat_patients');
  await query("UPDATE settings SET value = '1' WHERE name = 'schema_version'");

  const [upgraded, parallel] = await Promise.all([start(), start()]);
  assert.deepEqual(await query("SELECT value FROM settings WHERE name = 'schema_version'"), [{ value: '3' }]);
  assert.deepEqual(await query('SELECT owner_key, created_at FROM wechat_patients'), []);
  assert.deepEqual(await query('SELECT owner_key FROM manager_access'), []);
  const stored = await parallel.call('/api/patient/orders/' + placed.body.order.id, patient);
  assert.equal(stored.status, 200);
  assert.deepEqual(stored.body.order, placed.body.order);
  await upgraded.close();
});

test('MySQL v3 旧库补建性能索引后能保留订单和会话，兼容旧服务', optIn, async (t) => {
  const { start, query } = await fixture(t);
  const legacy = await start();
  const patient = await legacy.identity('patient');
  const placed = await legacy.call('/api/patient/orders', { ...patient, body: home, key: 'before-index-upgrade' });
  assert.equal(placed.status, 201);
  await legacy.close();
  await query('ALTER TABLE orders DROP INDEX orders_type_recent, DROP INDEX orders_status_recent');
  await query('ALTER TABLE sessions DROP INDEX sessions_owner_role');
  await query("DELETE FROM settings WHERE name = 'index_version'");

  const [upgraded, parallel] = await Promise.all([start(), start()]);
  const markers = await query("SELECT name, value FROM settings WHERE name IN ('index_version', 'schema_version') ORDER BY name");
  assert.deepEqual(markers, [{ name: 'index_version', value: '1' }, { name: 'schema_version', value: '3' }]);
  const indexes = await query(`SELECT DISTINCT INDEX_NAME AS name FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME IN ('orders_type_recent', 'orders_status_recent', 'sessions_owner_role')
    ORDER BY name`);
  assert.deepEqual(indexes.map(({ name }) => name), ['orders_status_recent', 'orders_type_recent', 'sessions_owner_role']);
  const stored = await parallel.call('/api/patient/orders/' + placed.body.order.id, patient);
  assert.equal(stored.status, 200);
  assert.deepEqual(stored.body.order, placed.body.order);
  await upgraded.close();
});

test('MySQL 登录后分批清理过期会话，旧令牌即时失效', optIn, async (t) => {
  const { start, query } = await fixture(t);
  const app = await start();
  const oldToken = 'expired-mysql-session-token';
  const tokens = [oldToken, ...Array.from({ length: 509 }, (_, index) => oldToken + index)];
  const now = Date.now();
  await query('INSERT INTO sessions (token_hash, role, owner_key, expires_at) VALUES ?', [
    tokens.map(token => [createHash('sha256').update(token).digest('hex'), 'patient', 'expired-owner', now - 1000]),
  ]);
  assert.equal((await app.call('/api/patient/orders', { token: oldToken })).status, 401);
  const current = await app.identity('patient');
  assert.equal((await app.call('/api/patient/orders', current)).status, 200);
  await app.close();
  const [remaining] = await query('SELECT COUNT(*) AS count FROM sessions WHERE expires_at <= ?', [now]);
  assert.equal(Number(remaining.count), 10);
});

test('MySQL 系统设置跨实例生效：热线、科室停用与知情同意书升版和版本冲突', optIn, async (t) => {
  const { start } = await fixture(t);
  const [first, second] = await Promise.all([start('demo'), start('demo')]);
  const admin = await first.admin();
  const patient = await second.identity('patient');

  const initial = await first.call('/api/admin/settings', admin);
  assert.equal(initial.status, 200);
  const rev0 = initial.body.revision;

  const updatedPhone = await first.call('/api/admin/settings', {
    ...admin,
    body: { revision: rev0, section: 'hotline', companyPhone: '0375-2721120' },
  });
  assert.equal(updatedPhone.status, 200);
  assert.equal(updatedPhone.body.revision, rev0 + 1);

  // 另一实例立即读到最新热线，且使用旧版本号保存时触发 409 乐观锁
  const config = await second.call('/api/config');
  assert.equal(config.body.companyPhone, '0375-2721120');
  const staleConflict = await second.call('/api/admin/settings', {
    ...admin,
    body: { revision: rev0, section: 'hotline', companyPhone: '0375-2721199' },
  });
  assert.equal(staleConflict.status, 409);

  // 新增科室并更新同意书 -> 自动升版，历史订单不受停用科室或新版协议影响
  const savedDepts = await second.call('/api/admin/settings', {
    ...admin,
    body: {
      revision: updatedPhone.body.revision,
      section: 'department',
      action: 'create',
      name: '心内科病区',
    },
  });
  assert.equal(savedDepts.status, 200);

  const saved = await second.call('/api/admin/settings', {
    ...admin,
    body: {
      revision: savedDepts.body.revision,
      section: 'agreement',
      title: savedDepts.body.agreement.title,
      partyA: savedDepts.body.agreement.partyA,
      partyB: savedDepts.body.agreement.partyB,
      company: savedDepts.body.agreement.company,
      notice: 'MySQL 跨实例正式条款说明',
      sections: savedDepts.body.agreement.sections,
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.agreement.version, 'hospital-agreement-v1');

  const placed = await first.call('/api/demo/patient/hospital-orders', {
    ...patient,
    key: 'mysql-settings-order-1',
    body: {
      ...hospital,
      department: '心内科病区',
      agreementVersion: saved.body.agreement.version,
    },
  });
  assert.equal(placed.status, 201);
  const evidence = await second.call(`/api/admin/orders/${placed.body.order.id}/agreement`, admin);
  assert.equal(evidence.status, 200);
  assert.equal(evidence.body.evidence.agreement.notice, 'MySQL 跨实例正式条款说明');
});

test('MySQL 医院待付款超时关闭与正式退款全链路（驳回重提、失败重试与回调到账）', optIn, async (t) => {
  const { start } = await fixture(t);
  let clock = Date.now();
  const paidOrders = new Map();
  const closedOrders = [];
  const refundOutcomes = [];
  const refundMeta = new Map();
  const wechat = {
    appId: 'wx1234567890abcdef',
    appSecret: 'test-secret',
    async fetch(url) {
      const code = new URL(url).searchParams.get('js_code');
      return Response.json({ openid: 'openid-' + code, session_key: 'session-' + code });
    },
  };
  const confirmedAgreement = {
    version: 'hospital-formal-v1',
    title: '住院陪护服务知情同意书',
    company: '赤峰市健宁养老护理有限公司',
    partyA: '患者或家属',
    partyB: '陪护服务人员',
    notice: '正式服务条款。',
    sections: [{ title: '一、服务说明', content: '按约定提供住院陪护服务。' }],
  };
  const payment = {
    appId: wechat.appId,
    agreement: confirmedAgreement,
    gateway: {
      async createPayment({ orderId }) { return { timeStamp: '1700000000', nonceStr: 'n', package: 'prepay_id=' + orderId, signType: 'RSA', paySign: 'sig' }; },
      async queryPayment(orderId) { return paidOrders.get(orderId) || { paid: false, tradeState: 'NOTPAY' }; },
      async closePayment(orderId) { closedOrders.push(orderId); },
      async readNotification(raw) { return JSON.parse(raw.toString('utf8')); },
      async createRefund({ orderId, refundId, refundCents }) {
        const next = refundOutcomes.shift() || 'SUCCESS';
        if (next === 'THROW') throw new Error('模拟微信超时');
        refundMeta.set(refundId, { orderId, refundCents });
        return { orderId, refundId, wechatRefundId: 'WX-' + refundId, status: next, refundCents };
      },
      async queryRefund(refundId) {
        const meta = refundMeta.get(refundId);
        return { ...meta, refundId, wechatRefundId: 'WX-' + refundId, status: 'SUCCESS' };
      },
      async readRefundNotification(raw) { return JSON.parse(raw.toString('utf8')); },
    },
  };
  const prodOptions = {
    adminUsername: 'mysql-admin',
    adminPassword: 'mysql-admin-password-2026',
    wechat,
    payment,
    now: () => clock,
    paymentExpiryMs: 30 * 60 * 1000,
  };
  const [first, second] = await Promise.all([start('production', prodOptions), start('production', prodOptions)]);
  const adminLogin = await first.call('/api/auth/admin', {
    body: { username: 'mysql-admin', password: 'mysql-admin-password-2026' },
  });
  const adminCookie = adminLogin.cookie.split(';')[0];
  const patientLogin = await first.call('/api/auth/wechat', { body: { code: 'p1', entry: 'patient' } });
  const patientToken = patientLogin.body.token;
  const prices = await first.call('/api/hospital/prices?scheduled=1');
  const checkoutBody = {
    patient: '测试患者', selfCare: '半自理', contact: '家属', phone: '13800138000', note: '',
    department: '内科病区', bed: '012', noBed: false, gender: '女护工', consent: true,
    tierId: prices.body.items[0].id, priceRevision: prices.body.revision,
    startDate: '2026-12-10', prepaidDays: 2,
    agreementVersion: confirmedAgreement.version,
    signature: trialHospitalCheckout.signature,
  };

  // 1) 未付款订单在 30 分钟内可见，超时自动关单并调用微信关单
  const pending1 = await first.call('/api/patient/hospital-payments', {
    token: patientToken, key: 'mysql-pay-expire', body: checkoutBody,
  });
  assert.equal(pending1.status, 200);
  const pendingList = await second.call('/api/patient/hospital-payments/pending', { token: patientToken });
  assert.equal(pendingList.body.payments.length, 1);
  assert.equal(pendingList.body.payments[0].id, pending1.body.orderId);

  clock = Date.parse(pending1.body.expiresAt) + 1000;
  const expiredQuery = await second.call('/api/patient/hospital-payments/query', {
    token: patientToken, body: { id: pending1.body.orderId, resume: true },
  });
  assert.equal(expiredQuery.status, 409);
  assert.ok(closedOrders.includes(pending1.body.orderId));

  // 2) 第二笔付款成功 -> 申请退款 -> 驳回 -> 重提 -> 首次失败 -> 重试返回 PROCESSING -> 回调完成
  clock = Date.now();
  const pending2 = await first.call('/api/patient/hospital-payments', {
    token: patientToken, key: 'mysql-pay-refund', body: checkoutBody,
  });
  assert.equal(pending2.status, 200);
  const orderId = pending2.body.orderId;
  const firstTier = prices.body.items[0];
  const totalCents = firstTier.priceCents * (firstTier.unit === '12小时' ? 4 : 2);
  const proof = { paid: true, orderId, openid: 'openid-p1', totalCents, transactionId: 'TX-MYSQL-1' };
  paidOrders.set(orderId, proof);
  const settled = await second.call('/api/patient/hospital-payments/query', {
    token: patientToken, body: { id: orderId },
  });
  assert.equal(settled.status, 200);
  assert.equal(settled.body.order.id, orderId);

  const applied = await first.call(`/api/patient/orders/${orderId}/refund`, {
    token: patientToken, body: { reason: '计划变更' },
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.order.status, 'refundRequested');

  const rejected = await second.call(`/api/manage/orders/${orderId}/refund/reject`, {
    cookie: adminCookie, body: { rejectReason: '请先联系护理部核实' },
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.order.status, 'paid');
  assert.equal(rejected.body.order.refund.rejectReason, '请先联系护理部核实');

  const reapplied = await first.call(`/api/patient/orders/${orderId}/refund`, {
    token: patientToken, body: { reason: '已核实需全额退款' },
  });
  assert.equal(reapplied.status, 200);

  refundOutcomes.push('THROW', 'PROCESSING');
  const failed = await second.call(`/api/manage/orders/${orderId}/refund/approve`, { cookie: adminCookie, body: {} });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.order.refund.status, 'failed');
  const firstRefundId = failed.body.order.refund.id;

  const retried = await first.call(`/api/manage/orders/${orderId}/refund/approve`, { cookie: adminCookie, body: {} });
  assert.equal(retried.status, 200);
  assert.equal(retried.body.order.refund.status, 'processing');
  const secondRefundId = retried.body.order.refund.id;
  assert.notEqual(secondRefundId, firstRefundId);

  const synced = await second.call(`/api/manage/orders/${orderId}/refund/sync`, { cookie: adminCookie, body: {} });
  assert.equal(synced.status, 200);
  assert.equal(synced.body.order.status, 'refunded');
  assert.equal(synced.body.order.refund.status, 'succeeded');
  const patientFinal = await first.call(`/api/patient/orders/${orderId}`, { token: patientToken });
  assert.equal(patientFinal.body.order.status, 'refunded');
  assert.equal(patientFinal.body.order.payment, 'refunded');
});
