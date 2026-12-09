import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCareServer } from '../server/index.mjs';

const sample = {
  patient: '联调·照护人',
  selfCare: '半自理',
  address: '联调路 8 号 2 栋',
  floor: 'A-302',
  contact: '联调联系人',
  phone: '(0375) 1234567',
  note: '需要协助出行。',
};

async function fixture(t, config = {}) {
  const active = new Set();
  const directory = await mkdtemp(join(tmpdir(), 'pingmei-care-test-'));
  t.after(async () => {
    for (const app of active) await app.close();
    for (const name of await readdir(directory)) await unlink(join(directory, name));
    await rmdir(directory);
  });
  return async () => {
    const app = createCareServer({
      dbPath: join(directory, 'care.sqlite'),
      mode: 'local',
      ...config,
    });
    active.add(app);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const base = 'http://127.0.0.1:' + app.server.address().port;
    async function call(path, { method = 'GET', token, cookie, body, key } = {}) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = 'Bearer ' + token;
      if (cookie) headers.Cookie = cookie;
      if (key) headers['Idempotency-Key'] = key;
      const response = await fetch(base + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      return {
        status: response.status,
        cookie: response.headers.get('set-cookie'),
        body: await response.json(),
      };
    }
    async function local(identity) {
      const result = await call('/api/auth/local', {
        method: 'POST',
        body: { identity },
      });
      assert.equal(result.status, 200);
      assert.ok(result.body.token);
      return result.body.token;
    }
    async function loginAdmin() {
      const result = await call('/api/auth/admin', {
        method: 'POST',
        body: { username: 'dev-admin', password: 'dev-care-2026' },
      });
      assert.equal(result.status, 200);
      assert.match(result.cookie, /HttpOnly/i);
      return result.cookie.split(';')[0];
    }
    async function order(token, key, data = sample) {
      return call('/api/patient/orders', { method: 'POST', body: data, token, key });
    }
    return {
      call, local, loginAdmin, order,
      async close() { await app.close(); active.delete(app); },
    };
  };
}

test('居家预约只写一次，三个端查同一笔，原记录重启后可读取', async t => {
  const start = await fixture(t);
  let app = await start();
  const patient = await app.local('patient');
  const manager = await app.local('manager');
  const administrator = await app.loginAdmin();
  const [first, replay] = await Promise.all([
    app.order(patient, 'home-booking-test-1'),
    app.order(patient, 'home-booking-test-1'),
  ]);
  assert.deepEqual([first.status, replay.status].sort(), [200, 201]);
  const order = first.body.order;
  assert.equal(replay.body.order.id, order.id);
  assert.equal(order.type, 'home');
  assert.equal(order.status, 'reserved');
  assert.equal(order.payment, 'offline');
  assert.equal(order.selfCare, sample.selfCare);
  assert.equal(order.floor, sample.floor);

  const fromPatient = await app.call('/api/patient/orders/' + order.id, { token: patient });
  const fromManager = await app.call('/api/manage/orders/' + order.id, { token: manager });
  const fromAdmin = await app.call('/api/manage/orders/' + order.id, { cookie: administrator });
  for (const result of [fromPatient, fromManager, fromAdmin]) {
    assert.equal(result.status, 200);
    assert.equal(result.body.order.id, order.id);
    assert.equal(result.body.order.phone, sample.phone);
    assert.equal(result.body.order.address, sample.address);
    assert.equal(result.body.order.selfCare, sample.selfCare);
    assert.equal(result.body.order.status, 'reserved');
  }
  assert.equal((await app.call('/api/manage/overview', { cookie: administrator })).body.home, 1);
  await app.close();
  app = await start();
  const renewedSession = await app.local('patient');
  const afterRestart = await app.call('/api/patient/orders/' + order.id, { token: renewedSession });
  assert.equal(afterRestart.status, 200);
  assert.equal(afterRestart.body.order.createdAt, order.createdAt);
});

test('居家字段错误、重复意图和订单所属由服务端判定', async t => {
  const start = await fixture(t);
  const app = await start();
  const patient = await app.local('patient');
  const other = await app.local('patient-other');
  const manager = await app.local('manager');

  const bad = await app.order(patient, 'home-booking-invalid', {
    ...sample, patient: ' ', selfCare: '', address: '', contact: '', phone: '0375abcd',
  });
  assert.equal(bad.status, 422);
  assert.deepEqual(Object.keys(bad.body.error.fields).sort(), ['address', 'contact', 'patient', 'phone', 'selfCare']);
  const unknownAbility = await app.order(patient, 'home-booking-invalid-ability', { ...sample, selfCare: '未知档位' });
  assert.equal(unknownAbility.status, 422);
  assert.ok(unknownAbility.body.error.fields.selfCare);
  assert.equal((await app.call('/api/patient/orders', { token: patient })).body.total, 0);
  const allowed = await app.order(patient, 'home-booking-valid');
  assert.equal(allowed.status, 201);
  const different = await app.order(patient, 'home-booking-valid', { ...sample, floor: 'B-501' });
  assert.equal(different.status, 409);

  const foreign = await app.call('/api/patient/orders/' + allowed.body.order.id, { token: other });
  assert.equal(foreign.status, 404);
  assert.equal((await app.call('/api/patient/orders', { token: other })).body.total, 0);
  assert.equal((await app.call('/api/manage/orders', { token: patient })).status, 403);
  assert.equal((await app.call('/api/manage/orders')).status, 401);
  assert.equal((await app.order(manager, 'home-booking-denied')).status, 403);
});

test('管理端每批六笔，后台最小展示字段可按归一化电话查询', async t => {
  const start = await fixture(t);
  const app = await start();
  const patient = await app.local('patient');
  const manager = await app.local('manager');
  const admin = await app.loginAdmin();
  for (let i = 0; i < 8; i += 1) {
    assert.equal((await app.order(patient, 'home-booking-page-' + i, {
      ...sample, address: sample.address + ' ' + i,
    })).status, 201);
  }
  const first = (await app.call('/api/manage/orders?service=home&status=reserved', { token: manager })).body;
  const second = (await app.call('/api/manage/orders?service=home&status=reserved&page=2', { token: manager })).body;
  assert.equal(first.orders.length, 6);
  assert.equal(first.hasMore, true);
  assert.equal(second.orders.length, 2);
  assert.equal(second.hasMore, false);
  assert.equal(new Set([...first.orders, ...second.orders].map(o => o.id)).size, 8);
  assert.equal((await app.call('/api/manage/orders?service=hospital', { token: manager })).body.total, 0);
  const submitted = await app.call('/api/manage/orders?status=submitted', { token: manager });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.total, 0);
  const search = (await app.call('/api/manage/orders?q=03751234567', { cookie: admin })).body;
  assert.equal(search.total, 8);
  assert.equal(search.orders[0].id, first.orders[0].id);
  assert.equal(search.orders[0].contact, sample.contact);
  assert.equal(search.orders[0].phone, undefined);
  assert.equal(search.orders[0].dialPhone, undefined);
  assert.equal(first.orders[0].dialPhone, '03751234567');
  const recent = (await app.call('/api/manage/recent', { token: manager })).body.orders;
  assert.deepEqual(recent.map(o => o.id), first.orders.slice(0, 3).map(o => o.id));
});
