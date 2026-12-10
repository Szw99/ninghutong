import assert from 'node:assert/strict';
import test from 'node:test';
import { createCareServer } from './index.mjs';
import { scheduledHospitalAgreement, hospitalDate } from './hospital-checkout.mjs';

const validSignature = { strokes: [[[10, 10], [60, 40], [110, 80]]] };

async function start(t, options = { mode: 'demo' }) {
  const app = createCareServer(options);
  t.after(app.close);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  return async function call(path, { method, body, token, cookie, key } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    if (cookie) headers.Cookie = cookie;
    if (key) headers['Idempotency-Key'] = key;
    const response = await fetch(origin + path, {
      method: method ?? (body !== undefined ? 'POST' : 'GET'),
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
  };
}

async function adminCookie(call) {
  const login = await call('/api/auth/admin', { body: { username: 'dev-admin', password: 'dev-care-2026' } });
  assert.equal(login.status, 200);
  return login.headers.get('set-cookie').split(';')[0];
}

async function patientToken(call) {
  const login = await call('/api/auth/local', { body: { identity: 'patient' } });
  assert.equal(login.status, 200);
  return login.data.token;
}

test('系统设置仅后台管理员可读写，热线修改立即同步到公开配置', async t => {
  const call = await start(t, { mode: 'local' });
  assert.equal((await call('/api/admin/settings')).status, 401);
  const token = await patientToken(call);
  assert.equal((await call('/api/admin/settings', { token })).status, 403);

  const cookie = await adminCookie(call);
  const initial = await call('/api/admin/settings', { cookie });
  assert.equal(initial.status, 200);
  assert.equal(initial.data.companyPhone, '13694770135');
  assert.equal(initial.data.departments.length, 4);

  const badPhone = await call('/api/admin/settings', {
    cookie,
    body: { revision: initial.data.revision, section: 'hotline', companyPhone: 'abc-123' },
  });
  assert.equal(badPhone.status, 422);
  assert.ok(badPhone.data.error.fields.companyPhone);

  const updated = await call('/api/admin/settings', {
    cookie,
    body: { revision: initial.data.revision, section: 'hotline', companyPhone: '0375-8888666' },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.companyPhone, '0375-8888666');
  assert.equal(updated.data.revision, initial.data.revision + 1);

  const config = await call('/api/config');
  assert.equal(config.status, 200);
  assert.equal(config.data.companyPhone, '0375-8888666');

  const conflict = await call('/api/admin/settings', {
    cookie,
    body: { revision: initial.data.revision, section: 'hotline', companyPhone: '13800138000' },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error.code, 'SYSTEM_SETTINGS_CONFLICT');
});

test('科室增删改停用实时控制医院下单，停用不影响历史订单，至少保留一个启用科室', async t => {
  const call = await start(t, { mode: 'demo' });
  const cookie = await adminCookie(call);
  const token = await patientToken(call);
  const startDate = hospitalDate.format(new Date());

  let settings = (await call('/api/admin/settings', { cookie })).data;
  const added = await call('/api/admin/settings', {
    cookie,
    body: { revision: settings.revision, section: 'department', action: 'create', name: '心内科病区' },
  });
  assert.equal(added.status, 200);
  settings = added.data;
  assert.ok(settings.activeDepartments.includes('心内科病区'));
  const addedDept = settings.departments.find(item => item.name === '心内科病区');

  const dup = await call('/api/admin/settings', {
    cookie,
    body: { revision: settings.revision, section: 'department', action: 'create', name: '心内科病区' },
  });
  assert.equal(dup.status, 422);
  assert.equal(dup.data.error.code, 'DEPARTMENT_DUPLICATE');

  const prices = (await call('/api/hospital/prices?scheduled=1')).data;
  assert.ok(prices.departments.includes('心内科病区'));

  const order = await call('/api/demo/patient/hospital-orders', {
    token,
    key: 'dept-order-1',
    body: {
      department: '心内科病区', bed: '018', noBed: false,
      patient: '张大爷', selfCare: '半自理', contact: '张女士', phone: '13800138000',
      gender: '女护工', note: '', consent: true,
      tierId: prices.items[0].id, priceRevision: prices.revision,
      startDate, prepaidDays: 2,
      agreementVersion: prices.agreement.version, signature: validSignature,
    },
  });
  assert.equal(order.status, 201);
  assert.equal(order.data.order.department, '心内科病区');

  const disabled = await call('/api/admin/settings', {
    cookie,
    body: { revision: settings.revision, section: 'department', action: 'toggle', id: addedDept.id, active: false },
  });
  assert.equal(disabled.status, 200);
  settings = disabled.data;
  assert.equal(settings.activeDepartments.includes('心内科病区'), false);

  const blocked = await call('/api/demo/patient/hospital-orders', {
    token,
    key: 'dept-order-2',
    body: {
      department: '心内科病区', bed: '019', noBed: false,
      patient: '张大爷', selfCare: '半自理', contact: '张女士', phone: '13800138000',
      gender: '女护工', note: '', consent: true,
      tierId: prices.items[0].id, priceRevision: prices.revision,
      startDate, prepaidDays: 2,
      agreementVersion: prices.agreement.version, signature: validSignature,
    },
  });
  assert.equal(blocked.status, 422);
  assert.ok(blocked.data.error.fields.department);

  const history = await call('/api/patient/orders/' + order.data.order.id, { token });
  assert.equal(history.status, 200);
  assert.equal(history.data.order.department, '心内科病区');

  // Disable remaining active departments until only 1 is left, then verify last-active guard.
  const activeRest = settings.departments.filter(item => item.active);
  for (const dept of activeRest.slice(0, -1)) {
    const res = await call('/api/admin/settings', {
      cookie,
      body: { revision: settings.revision, section: 'department', action: 'toggle', id: dept.id, active: false },
    });
    assert.equal(res.status, 200);
    settings = res.data;
  }
  const lastActive = settings.departments.find(item => item.active);
  const rejectLastToggle = await call('/api/admin/settings', {
    cookie,
    body: { revision: settings.revision, section: 'department', action: 'toggle', id: lastActive.id, active: false },
  });
  assert.equal(rejectLastToggle.status, 422);
  assert.equal(rejectLastToggle.data.error.code, 'DEPARTMENT_LAST_ACTIVE');

  const rejectLastDelete = await call('/api/admin/settings', {
    cookie,
    body: { revision: settings.revision, section: 'department', action: 'delete', id: lastActive.id },
  });
  assert.equal(rejectLastDelete.status, 422);
  assert.equal(rejectLastDelete.data.error.code, 'DEPARTMENT_LAST_ACTIVE');
});

test('知情同意书保存自动升级版本，新单签新版，旧单永久保留旧协议原文', async t => {
  const call = await start(t, { mode: 'demo' });
  const cookie = await adminCookie(call);
  const token = await patientToken(call);
  const startDate = hospitalDate.format(new Date());

  const initialPrices = (await call('/api/hospital/prices?scheduled=1')).data;
  assert.equal(initialPrices.agreement.version, scheduledHospitalAgreement.version);

  const firstOrder = await call('/api/demo/patient/hospital-orders', {
    token,
    key: 'agree-order-1',
    body: {
      department: '内科病区', bed: '001', noBed: false,
      patient: '王大爷', selfCare: '自理', contact: '王先生', phone: '13900139000',
      gender: '男护工', note: '', consent: true,
      tierId: initialPrices.items[0].id, priceRevision: initialPrices.revision,
      startDate, prepaidDays: 1,
      agreementVersion: initialPrices.agreement.version, signature: validSignature,
    },
  });
  assert.equal(firstOrder.status, 201);

  const settings = (await call('/api/admin/settings', { cookie })).data;
  const saved = await call('/api/admin/settings', {
    cookie,
    body: {
      revision: settings.revision,
      section: 'agreement',
      title: '平煤总医院住院陪护正式协议',
      partyA: '患者或监护人',
      partyB: '陪护员',
      company: '赤峰市健宁养老护理有限公司',
      notice: '请仔细阅读本正式协议。',
      sections: [
        { title: '一、服务内容', content: '提供 24 小时生活照护服务。' },
        { title: '二、退费规则', content: '全额退款需提交申请并审核后原路退回。' },
      ],
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.agreement.version, 'hospital-agreement-v1');

  const updatedPrices = (await call('/api/hospital/prices?scheduled=1')).data;
  assert.equal(updatedPrices.agreement.version, 'hospital-agreement-v1');
  const updatedQuote = (await call(`/api/hospital/quote?tierId=${updatedPrices.items[0].id}&startDate=${startDate}&prepaidDays=1`)).data;
  assert.equal(updatedQuote.agreementVersion, 'hospital-agreement-v1');

  const staleSubmit = await call('/api/demo/patient/hospital-orders', {
    token,
    key: 'agree-order-2',
    body: {
      department: '内科病区', bed: '002', noBed: false,
      patient: '王大爷', selfCare: '自理', contact: '王先生', phone: '13900139000',
      gender: '男护工', note: '', consent: true,
      tierId: updatedPrices.items[0].id, priceRevision: updatedPrices.revision,
      startDate, prepaidDays: 1,
      agreementVersion: initialPrices.agreement.version, signature: validSignature,
    },
  });
  assert.equal(staleSubmit.status, 409);
  assert.equal(staleSubmit.data.error.code, 'HOSPITAL_AGREEMENT_CHANGED');

  const secondOrder = await call('/api/demo/patient/hospital-orders', {
    token,
    key: 'agree-order-3',
    body: {
      department: '内科病区', bed: '002', noBed: false,
      patient: '王大爷', selfCare: '自理', contact: '王先生', phone: '13900139000',
      gender: '男护工', note: '', consent: true,
      tierId: updatedPrices.items[0].id, priceRevision: updatedPrices.revision,
      startDate, prepaidDays: 1,
      agreementVersion: 'hospital-agreement-v1', signature: validSignature,
    },
  });
  assert.equal(secondOrder.status, 201);

  const oldEvidence = (await call('/api/admin/orders/' + firstOrder.data.order.id + '/agreement', { cookie })).data.evidence;
  const newEvidence = (await call('/api/admin/orders/' + secondOrder.data.order.id + '/agreement', { cookie })).data.evidence;
  assert.equal(oldEvidence.agreement.version, scheduledHospitalAgreement.version);
  assert.equal(newEvidence.agreement.version, 'hospital-agreement-v1');
  assert.equal(newEvidence.agreement.title, '平煤总医院住院陪护正式协议');
});
