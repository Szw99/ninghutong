import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createCareServer } from './index.mjs';

const pricePath = '/api/admin/hospital-prices';
const listPath = '/api/hospital/prices';
const orderPath = '/api/demo/patient/hospital-orders';
const credentials = { username: 'pricing-fixture', password: 'checkout-local-fixture' };
const fields = {
  department: '内科病区', bed: '012', noBed: false, patient: '本地测试患者', selfCare: '自理',
  gender: '女护工', contact: '本地测试联系人', phone: '13800000000', consent: true,
};
const signature = {
  name: '测试家属', role: 'family', relationship: '女儿',
  strokes: [[[142, 306], [203, 727], [375, 414]], [[294, 549], [662, 261], [858, 704]]],
};

async function start(t, mode) {
  const app = createCareServer({ mode, adminUsername: credentials.username, adminPassword: credentials.password });
  t.after(() => app.close());
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const call = async (path, { body, token, cookie, key } = {}) => {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    if (cookie) headers.Cookie = cookie;
    if (key) headers['Idempotency-Key'] = key;
    const result = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: result.status, cookie: result.headers.get('set-cookie')?.split(';')[0], data: await result.json() };
  };
  const login = async identity => (await call('/api/auth/local', { body: { identity } })).data.token;
  const admin = async () => {
    const result = await call('/api/auth/admin', { body: credentials });
    assert.equal(result.status, 200);
    return result.cookie;
  };
  return { call, login, admin };
}

test('预付报价冻结在订单中，三端查单显示同一开始日期、天数和金额', async t => {
  const { call, login, admin } = await start(t, 'demo');
  const patient = await login('patient');
  const manager = await login('manager');
  const cookie = await admin();
  const startDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const prepaidDays = 3;
  const tierId = 'standard-24';
  const { data: { agreement } } = await call(listPath + '?scheduled=1');
  const quotePath = '/api/hospital/quote?tierId=' + tierId + '&startDate=' + startDate + '&prepaidDays=' + prepaidDays;
  const { data: { quote, agreementVersion } } = await call(quotePath);
  assert.equal(agreementVersion, agreement.version);
  assert.notEqual(agreement.version, (await call(listPath)).data.agreement.version);
  assert.deepEqual({ startDate: quote.startDate, prepaidDays: quote.prepaidDays, quantity: quote.quantity, cents: quote.totalCents }, {
    startDate, prepaidDays: 3, quantity: 3, cents: 84_000,
  });
  const halfDay = (await call(quotePath.replace('standard-24', 'ordinary-12'))).data.quote;
  assert.equal(halfDay.quantity, 6);
  assert.equal(halfDay.totalCents, 96_000);

  const draft = { ...fields, tierId, startDate, prepaidDays, priceRevision: quote.revision, agreementVersion, signature };
  const submitted = await call(orderPath, {
    token: patient, key: 'prepaid-snapshot', body: { ...draft, amount: 1, quantity: 1 },
  });
  assert.equal(submitted.status, 201);
  const { order } = submitted.data;
  assert.equal(order.amount, 840);
  assert.deepEqual(order.hospitalQuote, quote);
  for (const [path, auth] of [
    ['/api/patient/orders/', { token: patient }],
    ['/api/manage/orders/', { token: manager }],
    ['/api/manage/orders/', { cookie }],
  ]) {
    assert.deepEqual((await call(path + order.id, auth)).data.order.hospitalQuote, quote);
    assert.deepEqual((await call(path.slice(0, -1), auth)).data.orders[0].hospitalQuote, quote);
  }
  assert.deepEqual((await call('/api/manage/recent', { cookie })).data.orders[0].hospitalQuote, quote);
  const evidence = (await call('/api/admin/orders/' + order.id + '/agreement', { cookie })).data.evidence;
  assert.deepEqual(evidence.quote, quote);
  assert.deepEqual(evidence.agreement, agreement);
  assert.equal((await call(orderPath, { token: patient, key: 'prepaid-snapshot', body: { ...draft, prepaidDays: 4 } })).data.error.code,
    'IDEMPOTENCY_CONFLICT');
});

test('新订单拒绝错误日期与天数，原请求跨日期仍可重试', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-05T15:50:00.000Z') });
  const { call, login } = await start(t, 'demo');
  const patient = await login('patient');
  const tierId = 'standard-day';
  const quotePath = '/api/hospital/quote?tierId=' + tierId;
  for (const query of ['&startDate=2026-12-05', '&prepaidDays=1', '&startDate=2026-02-30&prepaidDays=1',
    '&startDate=2026-12-04&prepaidDays=1', '&startDate=2026-12-05&prepaidDays=1.5', '&startDate=2026-12-05&prepaidDays=0',
    '&startDate=2026-12-05&prepaidDays=366']) {
    const invalid = await call(quotePath + query);
    assert.equal(invalid.status, 422, query);
    assert.equal(invalid.data.error.code, 'HOSPITAL_SCHEDULE_INVALID', query);
  }
  const { data: { quote, agreementVersion } } = await call(quotePath + '&startDate=2026-12-05&prepaidDays=1');
  assert.equal(quote.startDate, '2026-12-05');
  assert.equal(quote.totalCents, 26_000);
  const draft = { ...fields, tierId, startDate: quote.startDate, prepaidDays: 1, priceRevision: quote.revision, agreementVersion, signature };
  const submit = (key, body = draft) => call(orderPath, { token: patient, key, body });
  assert.equal((await submit('invalid-json-days', { ...draft, prepaidDays: '1' })).status, 422);
  const missingSchedule = (await submit('no-schedule', { ...draft, startDate: undefined, prepaidDays: undefined })).data.error;
  assert.equal(missingSchedule.code, 'HOSPITAL_SCHEDULE_INVALID');
  assert.deepEqual(Object.keys(missingSchedule.fields), ['startDate', 'prepaidDays']);
  const created = await submit('rollover');
  assert.equal(created.status, 201);
  t.mock.timers.setTime(Date.parse('2026-12-05T16:10:00.000Z'));
  const replay = await submit('rollover');
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.data.order, created.data.order);
  assert.equal((await submit('new-after-rollover')).data.error.code, 'HOSPITAL_SCHEDULE_INVALID');
});

test('价格、手写签名、模拟订单、三端查单及价格变更形成同一个业务流程', async t => {
  const {call, login, admin} = await start(t, 'demo');
  const patient = await login('patient');
  const other = await login('patient-other');
  const manager = await login('manager');
  const cookie = await admin();
  const { status, data: catalog } = await call(listPath);
  assert.equal(status, 200);
  assert.equal(catalog.trialOrdering, true);
  assert.deepEqual(catalog.items.map(item => item.priceCents), [16000, 18000, 22000, 26000, 24000, 30000, 28000, 34000, 38000]);
  assert.equal(catalog.agreement.company, '赤峰市健宁养老护理有限公司');
  assert.equal((await call(pricePath)).status, 401);
  assert.equal((await call(pricePath, {token: patient})).status, 403);
  assert.equal((await call(pricePath, {token: manager, body: {}})).status, 403);
  const initial = (await call(pricePath, {cookie})).data;
  assert.deepEqual(initial.history, []);
  const tierId = catalog.items[0].id;
  const quotePath = '/api/hospital/quote?tierId=' + tierId;
  const current = (await call(quotePath)).data;
  assert.equal(current.quote.totalCents, 16000);
  assert.equal(current.quote.quantity, 1);
  const draft = { ...fields, tierId, priceRevision: current.quote.revision, agreementVersion: current.agreementVersion, signature };
  const submit = (key, body) => call(orderPath, {token: patient, key, body});
  assert.equal((await submit('unsigned', { ...draft, signature: undefined })).data.error.code, 'HOSPITAL_SIGNATURE_REQUIRED');
  assert.equal((await submit('legacy-no-family-relationship', {
    ...draft, agreementVersion: 'hospital-preview-1', signature: { ...signature, relationship: '' },
  })).status, 422);
  assert.equal((await submit('blank-sign', { ...draft, signature: { ...signature, strokes: [[[110, 110], [111, 111]]] } })).status, 422);
  assert.equal((await submit('old-agreement', { ...draft, agreementVersion: 'old-v1' })).data.error.code, 'HOSPITAL_AGREEMENT_CHANGED');
  assert.equal((await call('/api/patient/orders', {token: patient})).data.total, 0);

  const sameAttempts = await Promise.all([submit('first', draft), submit('first', draft)]);
  assert.deepEqual(sameAttempts.map(result => result.status).sort(), [200, 201]);
  const {order} = sameAttempts[0].data;
  assert.equal(order.amount, 160);
  assert.equal(order.agreementSigned, true);
  assert.equal(order.signature, undefined);
  assert.deepEqual(order.hospitalQuote, current.quote);

  const changes = initial.items.map(({id,priceCents}) => ({id, priceCents: id === tierId ? 17100 : priceCents}));
  assert.equal((await call(pricePath, {cookie, body: {revision: initial.revision, items: changes.slice(1)}})).status, 422);
  const changed = await call(pricePath, {cookie, body: {revision: initial.revision, items: changes}});
  assert.equal(changed.status, 200);
  assert.equal(changed.data.revision, initial.revision + 1);
  assert.deepEqual(changed.data.history[0].changes[0], {
    id: tierId, name: initial.items[0].name, unit: initial.items[0].unit, beforeCents: 16000, afterCents: 17100,
  });
  assert.equal(changed.data.history[0].changedBy, credentials.username);
  assert.equal((await call(pricePath, {cookie, body: {revision: initial.revision, items: changes}})).status, 409);
  assert.equal((await submit('stale-quote', draft)).data.error.code, 'HOSPITAL_PRICE_CHANGED');
  assert.deepEqual((await submit('first', draft)).data.order, order);
  assert.equal((await submit('first', { ...draft, contact: '改名联系人' })).data.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual((await call('/api/patient/orders/by-request?requestKey=first', {token: patient})).data.order, order);

  const updated = (await call(quotePath)).data;
  const next = await submit('second', {
    ...draft, priceRevision: updated.quote.revision,
    signature: { ...signature, role: 'patient', name: fields.patient, relationship: '' }, amount: 1, quantity: 12,
  });
  assert.equal(next.status, 201);
  assert.equal(next.data.order.amount, 171);
  assert.equal(next.data.order.hospitalQuote.quantity, 1);
  assert.equal((await call('/api/patient/orders', {token: patient})).data.total, 2);

  const patientOrder = '/api/patient/orders/' + order.id;
  const adminEvidence = '/api/admin/orders/' + order.id + '/agreement';
  const patientEvidence = patientOrder + '/agreement';
  const { evidence } = (await call(patientEvidence, {token: patient})).data;
  assert.ok(evidence.signedAt);
  assert.deepEqual(evidence.signature, { strokes: signature.strokes });
  assert.deepEqual(evidence.agreement, catalog.agreement);
  assert.deepEqual(evidence.quote, current.quote);
  assert.deepEqual((await call(adminEvidence, {cookie})).data.evidence, evidence);
  assert.equal((await call(patientEvidence, {token: other})).status, 404);
  assert.equal((await call(patientEvidence, {token: manager})).status, 403);
  assert.equal((await call(adminEvidence, {token: patient})).status, 403);
  const manage = (await call('/api/manage/orders/' + order.id, {token: manager})).data.order;
  assert.deepEqual(manage.hospitalQuote, current.quote);
  assert.equal(manage.agreementSigned, true);
  assert.equal(manage.signature, undefined);
  assert.equal((await call(patientOrder, {token: patient})).data.order.amount, 160);
});

test('正式环境可以读价目表和由管理员维护价格，测试订单入口不开放', async t => {
  const {call, admin} = await start(t, 'production');
  const cookie = await admin();
  const {data: catalog} = await call(listPath);
  assert.equal(catalog.trialOrdering, false);
  assert.equal(catalog.items.length, 9);
  assert.equal((await call(pricePath, {cookie})).status, 200);
  assert.equal((await call('/api/config')).data.features.hospitalBooking, false);
  assert.equal((await call(orderPath, {body: fields})).status, 404);
});

test('管理员新增和编辑档位后，患者可下单且已提交订单保留原始档位快照', async t => {
  const { call, login, admin } = await start(t, 'demo');
  const patient = await login('patient');
  const cookie = await admin();
  const { data: original } = await call(pricePath, { cookie });
  const create = {
    revision: original.revision, action: 'create', name: ' 术后专项陪护 ', unit: '12小时', priceCents: 29_950,
  };
  assert.equal((await call(pricePath, { body: create })).status, 401);
  assert.equal((await call(pricePath, { token: patient, body: create })).status, 403);
  assert.equal((await call(pricePath, { cookie, body: { ...create, unit: '小时' } })).status, 422);
  const added = await call(pricePath, { cookie, body: create });
  assert.equal(added.status, 200);
  const catalog = added.data;
  assert.equal(catalog.revision, original.revision + 1);
  assert.deepEqual(catalog.items.slice(0, -1), original.items);
  const item = catalog.items.at(-1);
  assert.match(item.id, /^[a-z0-9-]+$/);
  assert.deepEqual(item, { id: item.id, name: '术后专项陪护', unit: '12小时', priceCents: 29_950 });
  const publicCatalog = (await call(listPath)).data;
  assert.deepEqual(publicCatalog.items, catalog.items);
  assert.equal(publicCatalog.history, undefined);
  const createdHistory = catalog.history[0];
  assert.equal(createdHistory.changedBy, credentials.username);
  assert.deepEqual(createdHistory.changes[0], {
    id: item.id, name: item.name, unit: item.unit, beforeCents: null, afterCents: item.priceCents,
    action: 'create', before: null, after: { name: item.name, unit: item.unit, priceCents: item.priceCents },
  });
  assert.equal((await call(pricePath, { cookie, body: { ...create, revision: catalog.revision } })).data.error.code, 'HOSPITAL_TIER_DUPLICATE');
  assert.equal((await call(pricePath, { cookie, body: create })).data.error.code, 'HOSPITAL_PRICE_CHANGED');

  const quotePath = '/api/hospital/quote?tierId=' + item.id;
  const first = (await call(quotePath)).data;
  const draft = {
    ...fields, tierId: item.id, priceRevision: first.quote.revision, agreementVersion: first.agreementVersion,
    signature: { strokes: signature.strokes },
  };
  const submitted = await call(orderPath, { token: patient, body: draft, key: 'dynamic-tier-order' });
  assert.equal(submitted.status, 201);
  assert.deepEqual(submitted.data.order.hospitalQuote, first.quote);

  const changes = {
    revision: catalog.revision, action: 'update', id: item.id, name: '术后专项全天照护', unit: '天', priceCents: 38_740,
  };
  const edited = await call(pricePath, { cookie, body: changes });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.revision, catalog.revision + 1);
  assert.deepEqual(edited.data.items.at(-1), { id: item.id, name: changes.name, unit: changes.unit, priceCents: changes.priceCents });
  assert.deepEqual(edited.data.history[0].changes[0], {
    id: item.id, name: changes.name, unit: changes.unit, beforeCents: item.priceCents, afterCents: changes.priceCents,
    action: 'update', before: { name: item.name, unit: item.unit, priceCents: item.priceCents },
    after: { name: changes.name, unit: changes.unit, priceCents: changes.priceCents },
  });
  assert.equal(edited.data.history[1].changes[0].action, 'create');
  const updatedQuote = (await call(quotePath)).data.quote;
  assert.equal(updatedQuote.name, changes.name);
  assert.equal(updatedQuote.unit, changes.unit);
  assert.equal(updatedQuote.totalCents, changes.priceCents);
  assert.equal((await call(pricePath, { cookie, body: changes })).data.error.code, 'HOSPITAL_PRICE_CHANGED');
  const unchanged = await call(pricePath, { cookie, body: { ...changes, revision: edited.data.revision } });
  assert.deepEqual(unchanged.data, edited.data);
  assert.equal((await call(orderPath, { token: patient, body: draft, key: 'stale-dynamic-tier' })).data.error.code, 'HOSPITAL_PRICE_CHANGED');
  const replay = await call(orderPath, { token: patient, body: draft, key: 'dynamic-tier-order' });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.data.order, submitted.data.order);
  const evidence = (await call('/api/admin/orders/' + replay.data.order.id + '/agreement', { cookie })).data.evidence;
  assert.deepEqual(evidence.quote, first.quote);
});

test('只用手写笔迹即可签署，凭证与订单关联且无需填写签名身份', async t => {
  const { call, login, admin } = await start(t, 'demo');
  const patient = await login('patient');
  const other = await login('patient-other');
  const cookie = await admin();
  const { data: catalog } = await call(listPath);
  const tierId = catalog.items[0].id;
  const { data: { quote, agreementVersion } } = await call('/api/hospital/quote?tierId=' + tierId);
  const draft = {
    ...fields, tierId, priceRevision: quote.revision, agreementVersion, signature: { strokes: signature.strokes },
  };
  assert.equal((await call(orderPath, {
    token: patient, key: 'empty-ink', body: { ...draft, signature: { strokes: [] } },
  })).data.error.code, 'HOSPITAL_SIGNATURE_REQUIRED');
  const submitted = await call(orderPath, { token: patient, key: 'ink-only', body: draft });
  assert.equal(submitted.status, 201);
  const id = submitted.data.order.id;
  const patientView = '/api/patient/orders/' + id + '/agreement';
  const adminView = '/api/admin/orders/' + id + '/agreement';
  const evidence = (await call(patientView, { token: patient })).data.evidence;
  assert.deepEqual(evidence.signature, draft.signature);
  assert.deepEqual((await call(adminView, { cookie })).data.evidence, evidence);
  assert.equal((await call(patientView, { token: other })).status, 404);
  assert.equal((await call(orderPath, { token: patient, key: 'ink-only', body: draft })).data.order.id, id);
});
