import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAgreementDraft, validateDepartmentName, validateHotlineInput } from '../web-admin/system-settings.js';

test('后台系统设置校验热线格式、科室重名与协议必填字段', () => {
  assert.equal(validateHotlineInput('13694770135'), '');
  assert.equal(validateHotlineInput('0375-8888666'), '');
  assert.notEqual(validateHotlineInput(''), '');
  assert.notEqual(validateHotlineInput('12345'), '');
  assert.notEqual(validateHotlineInput('abc13694770135'), '');

  const existing = [{ id: 'd1', name: '内科病区', active: true }];
  assert.equal(validateDepartmentName('心内科病区', existing), '');
  assert.notEqual(validateDepartmentName('内科病区', existing), '');
  assert.equal(validateDepartmentName('内科病区', existing, 'd1'), '');
  assert.notEqual(validateDepartmentName('   ', existing), '');

  const validAgreement = {
    title: '住院陪护服务知情同意书',
    partyA: '患者或家属',
    partyB: '陪护员',
    company: '赤峰市健宁养老护理有限公司',
    notice: '',
    sections: [{ title: '一、服务说明', content: '内容正文' }],
  };
  assert.deepEqual(validateAgreementDraft(validAgreement), {});
  const broken = validateAgreementDraft({ ...validAgreement, title: '', sections: [{ title: '', content: '' }] });
  assert.ok(broken.title);
  assert.ok(broken['sections.0.title']);
  assert.ok(broken['sections.0.content']);
});
