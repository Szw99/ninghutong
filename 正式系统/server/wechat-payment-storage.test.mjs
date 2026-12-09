import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { hospitalCheckoutFrom, hospitalDate, scheduledHospitalAgreement } from './hospital-checkout.mjs';
import { trialHospitalCheckout } from './fixtures/hospital.mjs';
import { demoHospitalFieldsFrom, homeFieldsFrom } from './validation.mjs';
import { openStore } from './store.mjs';

const owner = 'wechat:' + 'a'.repeat(64);
const anotherOwner = 'wechat:' + 'b'.repeat(64);
const manager = 'wechat:' + 'c'.repeat(64);
const patientFields = { patient: '测试姓名', selfCare: '自理', contact: '测试联系人', phone: '13800000000' };
const home = homeFieldsFrom({ ...patientFields, address: '联调地址' });
const hospital = demoHospitalFieldsFrom({
  ...patientFields, department: '骨科病区', bed: '012', gender: '女护工', consent: true,
});
const checkout = () => hospitalCheckoutFrom({
  ...trialHospitalCheckout, tierId: 'standard-day',
  agreementVersion: scheduledHospitalAgreement.version,
  startDate: hospitalDate.format(new Date()), prepaidDays: 3,
});

test('备付订单锁定签署报价，只有验款成功才生成可查询订单并排入通知', async t => {
  const store = openStore(':memory:', 'production');
  t.after(() => store.close());
  store.rememberWechatOpenId(owner, 'openid-one');
  assert.equal(store.wechatOpenId(owner), 'openid-one');
  assert.equal(store.wechatOpenId(anotherOwner), null);
  const original = checkout();
  const pending = store.prepareHospitalPayment(owner, 'same-request', hospital, original, 'openid-one');
  assert.deepEqual(pending, { id: pending.id, openid: 'openid-one', totalCents: 78000, transactionId: null });
  assert.equal(store.getHospitalPayment(pending.id, anotherOwner), null);
  assert.equal(store.getOrder(pending.id, owner, 'patient'), null);
  assert.deepEqual(store.recent('manager'), []);
  assert.equal(store.claimOrderNotice(Date.now(), 'lease-a'), null);

  store.updateHospitalPrices({
    revision: 1, action: 'update',
    tier: { id: 'standard-day', name: '新价', unit: '天', priceCents: 30000 },
  }, 'test');
  assert.deepEqual(store.prepareHospitalPayment(owner, 'same-request', hospital, original, 'openid-one'), pending);
  assert.equal(store.prepareHospitalPayment(owner, 'same-request', { ...hospital, bed: '013' }, original, 'openid-one'), null);
  const proof = { orderId: pending.id, totalCents: 78000, transactionId: 'wx-payment-one', openid: pending.openid };
  assert.throws(() => store.settleHospitalPayment({ ...proof, totalCents: 77999 }), { code: 'PAYMENT_PROOF_MISMATCH' });
  assert.throws(() => store.settleHospitalPayment({ ...proof, openid: 'other-openid' }), { code: 'PAYMENT_PROOF_MISMATCH' });
  // A distinct service may use the same request key without compromising settlement.
  store.placeOrder(owner, 'same-request', home);
  const paid = store.settleHospitalPayment(proof, { noticeRecipients: [manager, manager] });
  assert.equal(paid.created, true);
  assert.equal(paid.order.id, pending.id);
  assert.equal(paid.order.amount, 780);
  assert.equal(paid.order.status, 'paid');
  assert.equal(store.hospitalOrderEvidence(pending.id, owner).quote.prepaidDays, 3);
  assert.equal(store.hospitalOrderEvidence(pending.id, owner).agreement.version, original.agreementVersion);
  assert.equal(store.getHospitalPayment(pending.id, owner).transactionId, proof.transactionId);
  assert.deepEqual(store.settleHospitalPayment(proof, { noticeRecipients: [manager] }), { order: paid.order, created: false });
  assert.throws(() => store.settleHospitalPayment({ ...proof, transactionId: 'different-payment' }), { code: 'PAYMENT_PROOF_MISMATCH' });
  const newer = store.prepareHospitalPayment(owner, 'another-request', hospital, { ...original, priceRevision: 2 }, pending.openid);
  assert.throws(() => store.settleHospitalPayment({ ...proof, orderId: newer.id, totalCents: newer.totalCents }),
    { code: 'PAYMENT_PROOF_MISMATCH' });
  assert.equal(store.getOrder(newer.id, owner, 'patient'), null);
  const message = store.claimOrderNotice(Date.now(), 'lease-b');
  assert.deepEqual([message.orderId, message.type, message.recipientKey], [pending.id, 'hospital', manager]);
  assert.equal(store.claimOrderNotice(Date.now(), 'lease-c'), null);
  assert.equal(store.finishOrderNotice(message.id, 'lease-c', {status:'sent'}), false);
  assert.equal(store.finishOrderNotice(message.id, 'lease-b', {status:'sent'}), true);
  assert.equal(store.claimOrderNotice(Date.now(), 'lease-d'), null);
});

test('预约首次提交一人一条通知，明确可重试才会重发，失联发送自动标为不确定', t => {
  const store = openStore(':memory:', 'production');
  t.after(() => store.close());
  const saved = store.placeOrder(owner, 'home-one', home, { noticeRecipients: [manager] });
  assert.equal(store.placeOrder(owner, 'home-one', home, { noticeRecipients: [manager] }).created, false);
  const now = Date.now();
  const message = store.claimOrderNotice(now, 'initial');
  assert.deepEqual([message.orderId, message.type, message.attempts], [saved.order.id, 'home', 1]);
  assert.equal(store.finishOrderNotice(message.id, 'initial', { status: 'retry', nextAttemptAt: now + 1000, code: 'rate-limited' }), true);
  assert.equal(store.claimOrderNotice(now + 999, 'early'), null);
  const retry = store.claimOrderNotice(now + 1000, 'retry');
  assert.equal(retry.attempts, 2);
  assert.equal(store.claimOrderNotice(now + 600_000, 'expired'), null);
  assert.equal(store.finishOrderNotice(message.id, 'retry', { status: 'sent' }), false);
});

test('超出支付网关金额上限时不留下待付款记录', t => {
  const store = openStore(':memory:', 'production');
  t.after(() => store.close());
  store.updateHospitalPrices({
    revision: 1, action: 'update',
    tier: { id: 'standard-day', name: '高价档测试', unit: '天', priceCents: 1_000_000_000 },
  }, 'test');
  assert.throws(() => store.prepareHospitalPayment(owner, 'huge-amount', hospital,
    { ...checkout(), priceRevision: 2 }, 'openid-one'), { code: 'WECHAT_PAYMENT_AMOUNT_LIMIT' });
  assert.equal(store.getHospitalPaymentByRequest(owner, 'huge-amount'), null);
});

const mysqlUrl = process.env.CARE_TEST_MYSQL_URL;
test('MySQL 并发预下单和验款只写一单，通知只由一个实例领取', {
  skip: !mysqlUrl && '设置 CARE_TEST_MYSQL_URL 后运行 MySQL 微信支付和通知联调',
}, async t => {
  const { createConnection } = await import('mysql2/promise');
  const { openMysqlStore } = await import('./mysql-store.mjs');
  const url = new URL(mysqlUrl);
  assert.equal(url.protocol, 'mysql:');
  assert.ok(url.pathname === '' || url.pathname === '/', '测试连接不要指定数据库');
  const mysql = {
    host: url.hostname, port: Number(url.port || 3306),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  };
  if (process.env.CARE_TEST_MYSQL_CA) mysql.ssl = { ca: await readFile(process.env.CARE_TEST_MYSQL_CA) };
  const database = 'ninghutong_integration_payment_' + randomBytes(8).toString('hex');
  const connection = await createConnection(mysql);
  const stores = [];
  let created = false;
  t.after(async () => {
    try {
      await Promise.all(stores.map(store => store.close()));
      if (created) await connection.query('DROP DATABASE ??', [database]);
    } finally {
      await connection.end();
    }
  });
  await connection.query('CREATE DATABASE ??', [database]);
  created = true;
  const first = await openMysqlStore({ ...mysql, database }, 'production');
  stores.push(first);
  const second = await openMysqlStore({ ...mysql, database }, 'production');
  stores.push(second);

  await first.rememberWechatOpenId(owner, 'openid-one');
  assert.equal(await second.wechatOpenId(owner), 'openid-one');
  const original = checkout();
  const [pending, replay] = await Promise.all(stores.map(store =>
    store.prepareHospitalPayment(owner, 'same-request', hospital, original, 'openid-one')));
  assert.deepEqual(replay, pending);
  assert.deepEqual(await first.getHospitalPaymentByRequest(owner, 'same-request'), pending);
  assert.equal(await second.getOrder(pending.id, owner, 'patient'), null);
  const proof = { orderId: pending.id, transactionId: 'test-wechat-txn', totalCents: pending.totalCents, openid: pending.openid };
  const results = await Promise.all(stores.map(store => store.settleHospitalPayment(proof, { noticeRecipients: [manager] })));
  assert.equal(results.filter(result => result.created).length, 1);
  assert.deepEqual(results[0].order, results[1].order);
  assert.equal((await second.hospitalOrderEvidence(pending.id, owner)).quote.prepaidDays, 3);
  const now = Date.now();
  const notices = await Promise.all(stores.map((store, index) => store.claimOrderNotice(now, 'lease-' + index)));
  assert.equal(notices.filter(Boolean).length, 1);
  const held = notices.findIndex(Boolean);
  assert.equal(notices[held].orderId, pending.id);
  assert.equal(await first.finishOrderNotice(notices[held].id, 'lease-' + held, { status: 'sent' }), true);

  const homeResults = await Promise.all(stores.map(store => store.placeOrder(owner, 'same-request', home, { noticeRecipients: [manager] })));
  assert.equal(homeResults.filter(result => result.created).length, 1);
  assert.equal(homeResults[0].order.id, homeResults[1].order.id);
  const homeNotice = await second.claimOrderNotice(now, 'home-lease');
  assert.equal(homeNotice.type, 'home');
  assert.equal(await second.finishOrderNotice(homeNotice.id, 'home-lease', { status: 'skipped' }), true);
  assert.equal(await first.claimOrderNotice(now, 'unused'), null);
});
