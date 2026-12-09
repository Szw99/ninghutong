import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createConnection } from 'mysql2/promise';
import { openMysqlStore } from './mysql-store.mjs';

const mysqlUrl = process.env.CARE_TEST_MYSQL_URL;
const optIn = { skip: !mysqlUrl && '设置 CARE_TEST_MYSQL_URL 后运行 MySQL 签单并发回归' };
const owner = 'local:synthetic-checkout-concurrency';
const commonFields = {
  patient: '测试被照护人', selfCare: '半自理', contact: '测试联系人', phone: '18900000123', dialPhone: '18900000123', note: '',
};
const hospitalFields = { ...commonFields, department: '内科病区', bed: '012', noBed: false, gender: '男护工', consent: true };
const homeFields = { ...commonFields, address: '测试地址', floor: '1 楼' };

async function holdOrderKey(connection, key) {
  await connection.beginTransaction();
  await connection.execute(`INSERT INTO orders (
    order_id, owner_key, request_key, request_hash, type, status, payment, created_at,
    patient, self_care, address, floor, contact, phone, phone_digits, dial_phone, note
  ) VALUES (?, ?, ?, ?, 'home', 'reserved', 'offline', ?, '', '', '', '', '', '', '', '', '')`,
  ['TEST-' + key, owner, key, 'a'.repeat(64), '2026-12-06T00:00:00.000Z']);
}

async function waitForBlockedInserts(connection, database, expected) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [sessions] = await connection.query('SHOW FULL PROCESSLIST');
    const inserts = sessions.filter(session => session.db === database && /^\s*INSERT INTO orders/.test(session.Info ?? ''));
    if (inserts.length === expected) return;
    await delay(25);
  }
  assert.fail('等待同提交标识上的并行订单写入超时');
}

test('MySQL 先行事务回滚后，重复签单及居家冲突都得到可恢复结果', optIn, async (t) => {
  const url = new URL(mysqlUrl);
  assert.equal(url.protocol, 'mysql:');
  assert.ok(url.pathname === '/' || !url.pathname, '测试连接无需指定数据库');
  const mysql = {
    host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  };
  if (process.env.CARE_TEST_MYSQL_CA) mysql.ssl = { ca: await readFile(process.env.CARE_TEST_MYSQL_CA) };
  const database = 'ninghutong_integration_checkout_race_' + randomBytes(8).toString('hex');
  const connection = await createConnection(mysql);
  const stores = [];
  let created = false;
  t.after(async () => {
    try {
      await connection.rollback();
      await Promise.all(stores.map(store => store.close()));
      if (created) await connection.query('DROP DATABASE ??', [database]);
    } finally {
      await connection.end();
    }
  });
  await connection.query('CREATE DATABASE ??', [database]);
  created = true;
  await connection.query('USE ??', [database]);
  for (let i = 0; i < 4; i += 1) stores.push(await openMysqlStore({ ...mysql, database }, 'demo'));

  const catalog = await stores[0].hospitalPrices();
  const checkout = {
    tierId: catalog.items[0].id, priceRevision: catalog.revision, agreementVersion: 'test-agreement',
    agreement: { version: 'test-agreement' },
    signature: { role: 'patient', name: hospitalFields.patient, relationship: '', strokes: [[[5, 5], [20, 14], [25, 45]]] },
  };
  for (const [key, includeHome, commit] of [
    ['same-hospital', false, false], ['home-hospital-race', true, false], ['already-committed-home', true, true],
  ]) {
    await holdOrderKey(connection, key);
    const requests = stores.map((store, index) => includeHome && index >= 2
      ? store.placeOrder(owner, key, homeFields)
      : store.placeDemoHospitalOrder(owner, key, hospitalFields, checkout));
    const settled = Promise.allSettled(requests);
    await waitForBlockedInserts(connection, database, requests.length);
    if (commit) await connection.commit();
    else await connection.rollback();

    const results = await settled;
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    const completed = results.map(result => result.value);
    const [orders] = await connection.execute(`SELECT o.order_id AS id, o.type, e.order_id AS signed
      FROM orders o LEFT JOIN hospital_order_evidence e ON e.order_id = o.order_id
      WHERE o.owner_key = ? AND o.request_key = ?`, [owner, key]);
    assert.equal(orders.length, 1);
    const [order] = orders;
    assert.equal(order.signed, order.type === 'hospital' ? order.id : null);
    if (commit) {
      assert.equal(order.type, 'home');
      assert.ok(completed.every(item => item === null));
    } else {
      assert.equal(completed.filter(item => item?.created).length, 1);
      for (const [index, result] of completed.entries()) {
        const expectedType = includeHome && index >= 2 ? 'home' : 'hospital';
        if (expectedType === order.type) assert.equal(result.order.id, order.id);
        else assert.equal(result, null);
      }
    }
  }
});
