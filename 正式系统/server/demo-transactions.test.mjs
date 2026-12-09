import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createCareServer } from './index.mjs';
import { trialHospitalCheckout, trialHospitalPrice } from './fixtures/hospital.mjs';

const hospital = {
  department: '内科病区', bed: '012', noBed: false, patient: '李阿姨', selfCare: '自理',
  gender: '男护工', contact: '小李', phone: '0375 1234-5678', note: '先联系', consent: true,
  ...trialHospitalCheckout,
};
const home = {
  address: '本地联调路1号', floor: 'A-302', patient: '陈先生', selfCare: '自理',
  contact: '小陈', phone: '0375 1234-5678',
};
const production = { mode: 'production', adminUsername: 'configured-admin', adminPassword: 'configured-test-password' };
const hospitalPath = '/api/demo/patient/hospital-orders';
const refundPath = (id) => '/api/demo/patient/orders/' + id + '/refund';

async function start(t, options) {
  const app = createCareServer(options);
  t.after(async () => {
    await app.close();
    await options.cleanup?.();
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function request(path, { body, token, cookie, key, headers = {} } = {}) {
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    if (cookie) headers.Cookie = cookie;
    if (key) headers['Idempotency-Key'] = key;
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST', headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, cookie: response.headers.get('Set-Cookie'), data: await response.json() };
  }
  return Object.assign(request, { base });
}

async function localToken(request, identity) {
  const response = await request('/api/auth/local', { body: { identity } });
  assert.equal(response.status, 200);
  return response.data.token;
}

function statusWithHost(url, host) {
  return new Promise((resolve, reject) => {
    get(url, { headers: { Host: host } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).once('error', reject);
  });
}

test('demo routes require an explicit loopback environment and cannot share a database', async (t) => {
  const demo = await start(t, { mode: 'demo' });
  const local = await start(t, { mode: 'local' });
  const real = await start(t, production);
  assert.equal((await demo('/api/config')).data.features.demoTransactions, true);
  assert.equal(await statusWithHost(demo.base + '/api/config', 'care.example.net'), 404);
  assert.equal((await demo('/api/config', { headers: { Origin: 'https://care.example.net' } })).status, 403);
  assert.equal((await demo(hospitalPath, { body: hospital, headers: { Origin: 'https://care.example.net' } })).status, 403);
  for (const request of [local, real]) {
    assert.equal((await request('/api/config')).data.features.demoTransactions, false);
    assert.equal((await request(hospitalPath, { body: hospital })).status, 404);
    assert.equal((await request(refundPath('example'), { body: { reason: '演示' } })).status, 404);
  }
  assert.equal((await real('/api/auth/wechat', { body: { code: 'unconfigured' } })).status, 503);

  const dir = await mkdtemp(join(tmpdir(), 'care-demo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const options of [{ mode: 'local' }, production]) {
    const dbPath = join(dir, options.mode + '.sqlite');
    await createCareServer({ ...options, dbPath }).close();
    assert.throws(() => createCareServer({ mode: 'demo', dbPath }), /数据库与当前运行环境不一致/);
  }
  const demoPath = join(dir, 'demo.sqlite');
  await createCareServer({ mode: 'demo', dbPath: demoPath }).close();
  assert.throws(() => createCareServer({ dbPath: demoPath }), /数据库与当前运行环境不一致/);
  assert.throws(() => createCareServer({ ...production, dbPath: demoPath }), /数据库与当前运行环境不一致/);

  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./index.mjs', import.meta.url)), '--demo'], {
    env: { ...process.env, APP_HOST: '0.0.0.0', APP_PORT: '0', CARE_DB: join(dir, 'refused.sqlite') },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /回环/);
});

test('demo hospital booking uses validated Demo fields and a server-determined order snapshot', async (t) => {
  const request = await start(t, { mode: 'demo' });
  const token = await localToken(request, 'patient');
  const manager = await localToken(request, 'manager');
  const addressCases = [
    ['12床', false], [' 012', false], ['012 ', false], ['-12', false], ['1.2', false], ['１２', false], ['', false],
  ];
  for (const [index, [bed, noBed]] of addressCases.entries()) {
    const result = await request(hospitalPath, { body: { ...hospital, bed, noBed }, token, key: 'bed-' + index });
    assert.equal(result.status, 422);
    assert.ok(result.data.error.fields.bed);
  }
  const invalid = await request(hospitalPath, {
    body: { ...hospital, department: '其他', selfCare: '无选项', gender: '其他', phone: '0375A1234567', consent: false },
    token, key: 'validation',
  });
  assert.equal(invalid.status, 422);
  for (const field of ['department', 'selfCare', 'gender', 'phone', 'consent']) assert.ok(invalid.data.error.fields[field]);
  assert.equal((await request('/api/manage/overview', { token: manager })).data.all, 0);
  assert.equal((await request(hospitalPath, { body: hospital, key: 'authorization' })).status, 401);
  assert.equal((await request(hospitalPath, { body: hospital, token: manager, key: 'authorization' })).status, 403);
  assert.equal((await request(hospitalPath, { body: hospital, token })).status, 400);

  const created = await request(hospitalPath, { body: { ...hospital, amount: 1, status: 'refunded' }, token, key: 'hospital' });
  assert.equal(created.status, 201);
  const { order } = created.data;
  assert.deepEqual([
    order.type, order.status, order.payment, order.amount, order.department, order.bed, order.noBed,
    order.selfCare, order.gender, order.consent, order.location,
  ], ['hospital', 'paid', 'paid', trialHospitalPrice, hospital.department, '012', false, hospital.selfCare, hospital.gender, true, '内科病区 · 012 床']);
  const ownList = (await request('/api/patient/orders?service=hospital', { token })).data;
  assert.equal(ownList.orders.find(({ id }) => id === order.id).payment, 'paid');
  const duplicate = await request(hospitalPath, { body: hospital, token, key: 'hospital' });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.order.id, order.id);
  const changed = await request(hospitalPath, { body: { ...hospital, bed: '013' }, token, key: 'hospital' });
  assert.equal(changed.status, 409);
  assert.equal((await request('/api/patient/orders', { body: home, token, key: 'hospital' })).status, 409);

  const pendingBedOptions = { body: { ...hospital, bed: '原床号', noBed: true }, token, key: 'no-bed' };
  const pendingBedAttempts = await Promise.all([request(hospitalPath, pendingBedOptions), request(hospitalPath, pendingBedOptions)]);
  assert.deepEqual(pendingBedAttempts.map(({ status }) => status).sort(), [200, 201]);
  assert.equal(pendingBedAttempts[0].data.order.id, pendingBedAttempts[1].data.order.id);
  const pendingBed = pendingBedAttempts.find(({ status }) => status === 201);
  assert.equal(pendingBed.status, 201);
  assert.equal(pendingBed.data.order.bed, '');
  assert.equal(pendingBed.data.order.noBed, true);
  assert.equal(pendingBed.data.order.location, '内科病区 · 暂未分配床位');
  assert.equal(pendingBed.data.order.demo, true);
  const managementList = (await request('/api/manage/orders?service=hospital', { token: manager })).data;
  assert.equal(managementList.total, 2);
  assert.equal(managementList.orders.find(({ id }) => id === pendingBed.data.order.id).location,
    '内科病区 · 暂未分配床位');
});

test('only an owned hospital order can record a persistent demo refund application', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'care-demo-refund-'));
  const dbPath = join(dir, 'orders.sqlite');
  const request = await start(t, { mode: 'demo', dbPath, cleanup: () => rm(dir, { recursive: true, force: true }) });
  const token = await localToken(request, 'patient');
  const other = await localToken(request, 'patient-other');
  const manager = await localToken(request, 'manager');
  const admin = await request('/api/auth/admin', { body: { username: 'dev-admin', password: 'dev-care-2026' } });
  assert.equal(admin.status, 200);
  const cookie = admin.cookie.split(';')[0];
  const created = await request(hospitalPath, { body: hospital, token, key: 'hospital' });
  const reservation = await request('/api/patient/orders', { body: home, token, key: 'home' });
  assert.equal(created.status, 201);
  assert.equal(reservation.status, 201);
  assert.equal(reservation.data.order.payment, 'offline');
  const { id } = created.data.order;
  const body = { reason: '  填错了住院信息  ' };
  assert.equal((await request(refundPath(id), { body })).status, 401);
  assert.equal((await request(refundPath(id), { body, token: manager })).status, 403);
  assert.equal((await request(refundPath(id), { body, token: other })).status, 404);
  assert.equal((await request(refundPath(reservation.data.order.id), { body, token })).status, 409);
  for (const reason of ['', ' ', '测'.repeat(201)]) {
    const error = await request(refundPath(id), { body: { reason }, token });
    assert.equal(error.status, 422);
    assert.ok(error.data.error.fields.reason);
  }
  const attempts = await Promise.all([request(refundPath(id), { body, token }), request(refundPath(id), { body, token })]);
  assert.deepEqual(attempts.map((attempt) => attempt.status), [200, 200]);
  assert.deepEqual(attempts.map((attempt) => attempt.data.order.refundReason), ['填错了住院信息', '填错了住院信息']);
  assert.equal((await request(refundPath(id), { body: { reason: '另一个原因' }, token })).status, 409);
  for (const [path, auth] of [
    ['/api/patient/orders/' + id, { token }], ['/api/manage/orders/' + id, { token: manager }], ['/api/manage/orders/' + id, { cookie }],
  ]) {
    const response = await request(path, auth);
    assert.equal(response.status, 200);
    assert.equal(response.data.order.status, 'refundRequested');
    assert.equal(response.data.order.payment, 'paid');
    assert.equal(response.data.order.amount, trialHospitalPrice);
    assert.equal(response.data.order.refundReason, '填错了住院信息');
  }
  assert.deepEqual((await request('/api/manage/overview', { cookie })).data, { all: 2, hospital: 1, home: 1, refundRequested: 1 });
  assert.equal((await request('/api/manage/orders?status=refundRequested', { token: manager })).data.orders[0].id, id);

  // The resolved status is test fixture data. The application exposes no transition to it.
  const fixtureDb = new DatabaseSync(dbPath);
  try {
    fixtureDb.prepare("UPDATE orders SET status = 'refunded', payment = 'refunded' WHERE order_id = ?").run(id);
  } finally {
    fixtureDb.close();
  }
  assert.equal((await request(refundPath(id), { body, token })).status, 409);
  assert.equal((await request('/api/patient/orders', { token })).data.orders.find((order) => order.id === id).status, 'refunded');
  assert.equal((await request('/api/manage/orders?status=refunded', { token: manager })).data.orders[0].id, id);
  assert.equal((await request('/api/manage/overview', { cookie })).data.refundRequested, 0);
});
