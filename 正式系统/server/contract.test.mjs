import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCareServer } from './index.mjs';

const fixture = {
  patient: '陪护验收·甲', selfCare: '自理', address: '本地联调路1号', floor: 'A-302',
  contact: '家属·乙', phone: '+86 (375) 1234-5678', note: '到达后，请先联系。',
};

async function start(options) {
  const app = createCareServer(options);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  async function request(path, { body, token, cookie, key, method, forwarded } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    if (cookie) headers.Cookie = cookie;
    if (key) headers['Idempotency-Key'] = key;
    if (forwarded) headers['X-Forwarded-For'] = forwarded;
    const response = await fetch(`${origin}${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, cookie: response.headers.get('Set-Cookie'), data: await response.json() };
  }
  return { request, origin, close: app.close };
}

async function localToken(request, identity) {
  const login = await request('/api/auth/local', { body: { identity } });
  assert.equal(login.status, 200);
  return login.data.token;
}

test('invalid text is rejected without truncating or creating an order', async (t) => {
  const app = await start({ dbPath: ':memory:' });
  t.after(app.close);
  const patient = await localToken(app.request, 'patient');
  const manager = await localToken(app.request, 'manager');
  const invalid = await app.request('/api/patient/orders', {
    body: { ...fixture, patient: ' ', phone: '0375A12345678', note: '测'.repeat(201) }, token: patient, key: 'invalid',
  });
  assert.equal(invalid.status, 422);
  assert.ok(invalid.data.error.fields.patient);
  assert.ok(invalid.data.error.fields.phone);
  assert.ok(invalid.data.error.fields.note);
  assert.equal((await app.request('/api/manage/overview', { token: manager })).data.all, 0);
  const hospital = await app.request('/api/patient/orders', {
    body: { ...fixture, type: 'hospital' }, token: patient, key: 'hospital',
  });
  assert.equal(hospital.status, 422);
  assert.equal((await app.request('/api/manage/overview', { token: manager })).data.all, 0);
});

test('mobile cursor continues the existing list when a new reservation is inserted', async (t) => {
  const app = await start({ dbPath: ':memory:' });
  t.after(app.close);
  const patient = await localToken(app.request, 'patient');
  const manager = await localToken(app.request, 'manager');
  const ids = [];
  for (let i = 0; i < 7; i++) {
    const result = await app.request('/api/patient/orders', {
      body: { ...fixture, note: String(i) }, token: patient, key: `page-${i}`,
    });
    assert.equal(result.status, 201);
    ids.push(result.data.order.id);
  }
  const one = (await app.request('/api/manage/orders?page=1&status=reserved', { token: manager })).data;
  assert.equal(one.total, 7);
  assert.equal(one.pageSize, 6);
  assert.equal(one.hasMore, true);
  await app.request('/api/patient/orders', { body: fixture, token: patient, key: 'new-on-top' });
  const two = (await app.request('/api/manage/orders?page=2&status=reserved&cursor=' + one.nextCursor, { token: manager })).data;
  assert.equal(two.total, 8);
  assert.equal(two.hasMore, false);
  assert.deepEqual([...one.orders, ...two.orders].map((o) => o.id), ids.reverse());
});

test('a patient can check an uncertain submission by its key without creating or exposing an order', async (t) => {
  const app = await start({ dbPath: ':memory:' });
  t.after(app.close);
  const patient = await localToken(app.request, 'patient');
  const other = await localToken(app.request, 'patient-other');
  const manager = await localToken(app.request, 'manager');
  const key = 'reconcile:1';
  const lookup = '/api/patient/orders/by-request?requestKey=' + encodeURIComponent(key);
  assert.equal((await app.request(lookup)).status, 401);
  assert.equal((await app.request(lookup, { token: manager })).status, 403);
  assert.equal((await app.request(lookup, { token: patient })).status, 404);
  const submitted = await app.request('/api/patient/orders', { body: fixture, token: patient, key });
  assert.equal(submitted.status, 201);
  const found = await app.request(lookup, { token: patient });
  assert.equal(found.status, 200);
  assert.deepEqual(found.data, submitted.data);
  assert.equal((await app.request(lookup, { token: other })).status, 404);
  assert.equal((await app.request('/api/patient/orders/by-request?requestKey=%20', { token: patient })).status, 400);
  assert.equal((await app.request('/api/patient/orders', { token: patient })).data.total, 1);
});

test('production startup requires credentials and never exposes the local identity entry', async (t) => {
  assert.throws(() => createCareServer({ mode: 'production', dbPath: ':memory:' }));
  const app = await start({
    dbPath: ':memory:', mode: 'production', adminUsername: 'configured-admin', adminPassword: 'configured-test-password',
  });
  t.after(app.close);
  assert.equal((await app.request('/api/auth/local', { body: { identity: 'patient' } })).status, 404);
  assert.equal((await app.request('/api/auth/wechat', { body: { code: 'unconfigured' } })).status, 503);
  assert.equal((await app.request('/api/config')).data.features.homeBooking, false);
  assert.equal((await app.request('/api/config')).data.features.demoComparison, false);
  assert.equal((await app.request('/demo/')).status, 404);
  assert.equal((await app.request('/api/auth/admin', { body: { username: 'dev-admin', password: 'dev-care-2026' } })).status, 401);
  const login = await app.request('/api/auth/admin', { body: { username: 'configured-admin', password: 'configured-test-password' } });
  assert.equal(login.status, 200);
  assert.match(login.cookie, /; Secure/);
});

test('only explicitly trusted local proxy requests use the forwarded address for admin login limits', async (t) => {
  const administrator = { username: 'proxy-admin', password: 'proxy-test-password' };
  for (const trustLocalProxy of [true, false]) {
    const app = await start({ mode: 'production', adminUsername: administrator.username,
      adminPassword: administrator.password, trustLocalProxy });
    t.after(app.close);
    for (let attempt = 0; attempt < 8; attempt++) {
      const wrong = await app.request('/api/auth/admin', {
        forwarded: '192.0.2.10', body: { ...administrator, password: 'wrong' },
      });
      assert.equal(wrong.status, 401);
    }
    assert.equal((await app.request('/api/auth/admin', { forwarded: '192.0.2.10', body: administrator })).status, 429);
    assert.equal((await app.request('/api/auth/admin', { forwarded: '192.0.2.11', body: administrator })).status,
      trustLocalProxy ? 200 : 429);
  }
});

test('concurrent admin credential checks keep the per-address failure limit', async (t) => {
  const administrator = { username: 'concurrent-admin', password: 'fixture-password' };
  const app = await start({ mode: 'production', adminUsername: administrator.username,
    adminPassword: administrator.password, trustLocalProxy: true });
  t.after(app.close);
  const responses = await Promise.all(Array.from({ length: 10 }, () => app.request('/api/auth/admin', {
    forwarded: '192.0.2.10', body: { ...administrator, password: 'incorrect' },
  })));
  assert.equal(responses.filter(response => response.status === 401).length, 8);
  assert.equal(responses.filter(response => response.status === 429).length, 2);
  const allowed = await app.request('/api/auth/admin', { forwarded: '192.0.2.11', body: administrator });
  assert.equal(allowed.status, 200);
});

test('selecting MySQL with missing settings stops startup without falling back to SQLite', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'medcare-mysql-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'fallback.sqlite');
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./index.mjs', import.meta.url))], {
    env: {
      ...process.env, CARE_MODE: 'local', CARE_DB_DRIVER: 'mysql', CARE_DB: dbPath,
      CARE_MYSQL_USER: '', CARE_MYSQL_PASSWORD: '', CARE_MYSQL_DATABASE: '', APP_PORT: '-1',
    },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CARE_MYSQL_USER.*CARE_MYSQL_PASSWORD.*CARE_MYSQL_DATABASE/);
  await assert.rejects(readFile(dbPath), { code: 'ENOENT' });
});

test('local visual comparison serves the original Demo, including its source styles', async (t) => {
  const app = await start({ dbPath: ':memory:' });
  t.after(app.close);
  assert.equal((await app.request('/api/config')).data.features.demoComparison, true);
  for (const filename of ['index.html', 'admin.css', 'home-reference.css']) {
    const response = await fetch(app.origin + '/demo/' + filename);
    assert.equal(response.status, 200);
    const source = await readFile(new URL('../../陪护原型/' + filename, import.meta.url));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), source);
  }
});

test('本地联调后台独立登录，原型保留自己的入口', async (t) => {
  const app = await start({ mode: 'demo', dbPath: ':memory:' });
  t.after(app.close);
  const [admin, script, prototype] = await Promise.all(['/admin/', '/admin/admin.js', '/demo/'].map(path =>
    fetch(app.origin + path)
  ));
  for (const response of [admin, script, prototype]) assert.equal(response.status, 200);
  const html = await admin.text();
  assert.equal(html.includes('href="/demo/'), false, '后台页面不包含原型导航');
  assert.equal(/<header\b/.test(html), false, '登录页没有全局顶栏');
  assert.match(html, /<main\b[^>]*id="workspace"/);
  assert.equal((await script.text()).includes('/demo/#'), false, '本地功能开关不会重新接入原型导航');
  assert.equal((await app.request('/api/config')).data.features.demoTransactions, true);
  assert.match(await prototype.text(), /data-view="patient"/);
});

test('a local database cannot be opened as a production database', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'medcare-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'orders.sqlite');
  const local = createCareServer({ dbPath });
  await local.close();
  assert.throws(
    () => createCareServer({ dbPath, mode: 'production', adminUsername: 'configured-admin', adminPassword: 'configured-password' }),
    /数据库与当前运行环境不一致/,
  );
});

test('older reservations stay readable when self-care is added', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'medcare-form-'));
  const dbPath = join(dir, 'orders.sqlite');
  let initial;
  let updated;
  t.after(async () => {
    await updated?.close();
    await initial?.close();
    await rm(dir, { recursive: true, force: true });
  });
  initial = await start({ dbPath });
  const patient = await localToken(initial.request, 'patient');
  const placed = await initial.request('/api/patient/orders', { token: patient, body: fixture, key: 'before-form-upgrade' });
  assert.equal(placed.status, 201);
  await initial.close();

  const previous = new DatabaseSync(dbPath);
  try {
    previous.exec(`
      ALTER TABLE orders DROP COLUMN self_care;
      ALTER TABLE orders DROP COLUMN department;
      ALTER TABLE orders DROP COLUMN bed;
      ALTER TABLE orders DROP COLUMN no_bed;
      ALTER TABLE orders DROP COLUMN gender;
      ALTER TABLE orders DROP COLUMN consent;
      ALTER TABLE orders DROP COLUMN refund_reason;
      PRAGMA user_version = 1;
    `);
  } finally {
    previous.close();
  }

  updated = await start({ dbPath });
  const loaded = await updated.request('/api/patient/orders/' + placed.data.order.id, { token: patient });
  assert.equal(loaded.status, 200);
  assert.equal(loaded.data.order.id, placed.data.order.id);
  assert.equal(loaded.data.order.patient, fixture.patient);
  assert.equal(loaded.data.order.selfCare, '');
});
