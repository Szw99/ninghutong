import assert from 'node:assert/strict';
import test from 'node:test';
import { agreementSignatureDetails, hospitalPriceFieldUpdate, mergeHospitalTierDraft, priceCents, savedHospitalTier, signaturePathMarkup } from '../web-admin/hospital-admin.js';

test('医院陪护金额按分转换，拦截不能保存的格式和金额', () => {
  assert.equal(priceCents('0.29'), 29);
  assert.equal(priceCents('138.1'), 13810);
  assert.equal(priceCents('42949672.95'), 4294967295);
  for (const invalid of ['', '0', '-5', '10.005', '1e2', '42949672.96']) {
    assert.equal(priceCents(invalid), null);
  }
});

test('并发编辑保留独立字段修改，只标记冲突字段', () => {
  const before = { name: '普通陪护', unit: '12小时', priceCents: 12000 };
  const draft = { name: '一对一陪护', unit: '12小时', priceCents: '125.00' };
  const latest = { name: '普通陪护', unit: '24小时', priceCents: 12200 };
  const result = mergeHospitalTierDraft(before, draft, latest);
  assert.deepEqual(result.values, { name: '一对一陪护', unit: '24小时', priceCents: '125.00' });
  assert.deepEqual([...result.conflicts], ['priceCents']);
  const refreshed = mergeHospitalTierDraft(latest, result.values, latest, result.conflicts);
  assert.deepEqual([...refreshed.conflicts], ['priceCents']);
  const resolved = mergeHospitalTierDraft(latest, result.values, { ...latest, priceCents: 12500 }, result.conflicts);
  assert.equal(resolved.conflicts.size, 0);
});

test('行内失焦只提交本次字段，随后一项沿用服务器最新行和版本', () => {
  const item = { id: 'service-12', name: '普通陪护', unit: '12小时', priceCents: 16000 };
  const nameSave = hospitalPriceFieldUpdate(item, 3, 'name', '  一对一陪护 ');
  assert.deepEqual(nameSave, { ...item, revision: 3, action: 'update', name: '一对一陪护' });

  const latest = { ...item, name: nameSave.name, unit: '天' };
  assert.deepEqual(hospitalPriceFieldUpdate(latest, 4, 'priceCents', '178.55'), {
    ...latest, revision: 4, action: 'update', priceCents: 17855
  });
  assert.equal(hospitalPriceFieldUpdate(latest, 4, 'priceCents', '178.555').priceCents, null);
});

test('保存响应丢失时核对项目全字段，编辑须匹配原档位', () => {
  const saved = { id: 'b', name: '新增陪护', unit: '天', priceCents: 18050 };
  assert.equal(savedHospitalTier({ ...saved, action: 'create' }, [saved]), saved);
  assert.equal(savedHospitalTier({ ...saved, unit: '12小时', action: 'create' }, [saved]), undefined);
  assert.equal(savedHospitalTier({ ...saved, id: 'a', action: 'update' }, [saved]), undefined);
  assert.equal(savedHospitalTier({ ...saved, name: '别名', action: 'update' }, [saved]), undefined);
  assert.equal(savedHospitalTier({ ...saved, action: 'update' }, [saved]), saved);
});

test('只显示有效范围的签名路径，阻止数据注入 SVG 属性', () => {
  assert.match(signaturePathMarkup([[[1, 2], [1000, 998]], [[78, 69]]]), /M1 2 L1000 998/);
  assert.match(signaturePathMarkup([[[78, 69]]]), /M78 69 L78 69/);
  assert.equal(signaturePathMarkup([[[0, 1], ['3\" onload=\"', 4]]]), '');
  assert.equal(signaturePathMarkup([[[0, 1001], [1, 28]]]), '');
  assert.equal(signaturePathMarkup([Array.from({ length: 2401 }, () => [1, 2])]), '');
});

test('纯笔迹新签名等比回显，历史签署信息按存档展示', () => {
  const strokes = [[[0, 4], [150, 250]]];
  assert.deepEqual(agreementSignatureDetails({ strokes }), { fields: [], aspect: 'xMidYMid meet' });
  assert.deepEqual(agreementSignatureDetails({ strokes, name: '甲', role: 'family', relationship: '子女' }), {
    fields: [['签署人', '甲'], ['签署身份', '家属'], ['与被照护人关系', '子女']], aspect: 'none',
  });
});
