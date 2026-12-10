import { randomUUID } from 'node:crypto';
import { decodeJson } from './hospital-storage.mjs';
import { normalizePhone, RequestError } from './validation.mjs';

export const defaultCompanyPhone = '13694770135';
export const defaultDepartments = [
  { id: 'internal', name: '内科病区', active: true },
  { id: 'surgery', name: '外科病区', active: true },
  { id: 'orthopedics', name: '骨科病区', active: true },
  { id: 'neurology', name: '神经内科病区', active: true },
];

const departmentIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const maxDepartments = 50;
const maxAgreementSections = 20;

export function initialSystemDepartments() {
  return JSON.stringify(defaultDepartments);
}

function validRevision(revision) {
  return Number.isSafeInteger(revision) && revision > 0;
}

function cleanText(value, { label, required = false, limit, multiline = false }) {
  if (typeof value !== 'string') return { value: '', error: '请填写有效的' + label };
  const trimmed = value.trim();
  if (required && !trimmed) return { value: '', error: '请填写' + label };
  if ([...trimmed].length > limit) return { value: trimmed, error: label + '不能超过 ' + limit + ' 个字符' };
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
      || (!multiline && /[\r\n\t]/.test(trimmed))) {
    return { value: trimmed, error: label + '包含不支持的字符' };
  }
  return { value: trimmed, error: '' };
}

export function systemSettingsRecord(row, { envCompanyPhone = '', fallbackAgreement = null } = {}) {
  const departments = decodeJson(row.departments_json);
  const customAgreement = row.agreement_json ? decodeJson(row.agreement_json) : null;
  const storedPhone = row.company_phone || '';
  return {
    revision: Number(row.revision),
    departments,
    activeDepartments: departments.filter(item => item.active).map(item => item.name),
    companyPhone: storedPhone || envCompanyPhone || defaultCompanyPhone,
    agreementSequence: Number(row.agreement_seq || 0),
    agreementCustomized: Boolean(customAgreement),
    agreement: customAgreement || fallbackAgreement,
    updatedAt: row.updated_at || '',
    updatedBy: row.updated_by || '',
  };
}

export function editableSystemSettings(row, options = {}) {
  const record = systemSettingsRecord(row, options);
  return {
    ...record,
    storedPhone: row.company_phone || '',
    customAgreement: row.agreement_json ? decodeJson(row.agreement_json) : null,
  };
}

export function systemSettingsRowValues(next, updatedAt, updatedBy) {
  return [
    next.revision,
    JSON.stringify(next.departments),
    next.storedPhone ?? next.companyPhone ?? '',
    next.agreementSequence,
    next.customAgreement ? JSON.stringify(next.customAgreement) : null,
    updatedAt,
    updatedBy,
  ];
}

export function systemSettingsUpdateFrom(body) {
  const { revision, section } = body || {};
  if (!validRevision(revision)) {
    throw new RequestError(422, 'SYSTEM_SETTINGS_INVALID', '请重新读取系统设置后再保存');
  }
  if (section === 'hotline') return hotlineUpdateFrom(body, revision);
  if (section === 'department') return departmentUpdateFrom(body, revision);
  if (section === 'agreement') return agreementUpdateFrom(body, revision);
  throw new RequestError(422, 'SYSTEM_SETTINGS_INVALID', '不支持的系统设置项');
}

function hotlineUpdateFrom(body, revision) {
  const { value: companyPhone, error } = cleanText(body.companyPhone ?? '', {
    label: '护理咨询热线', required: true, limit: 25,
  });
  if (error) throw new RequestError(422, 'INVALID_FIELDS', error, { companyPhone: error });
  if (!normalizePhone(companyPhone)) {
    const message = '请输入有效的联系电话（7 至 15 位数字，可用空格、括号和连字符）';
    throw new RequestError(422, 'INVALID_FIELDS', message, { companyPhone: message });
  }
  return { revision, section: 'hotline', companyPhone };
}

function departmentUpdateFrom(body, revision) {
  const { action, id, active } = body;
  if (!['create', 'update', 'toggle', 'delete'].includes(action)) {
    throw new RequestError(422, 'SYSTEM_SETTINGS_INVALID', '不支持的科室操作');
  }
  if (action !== 'create' && (typeof id !== 'string' || !departmentIdPattern.test(id))) {
    throw new RequestError(422, 'INVALID_FIELDS', '请选择有效的科室', { id: '请选择有效的科室' });
  }
  if (action === 'create' || action === 'update') {
    const { value: name, error } = cleanText(body.name ?? '', { label: '科室名称', required: true, limit: 40 });
    if (error) throw new RequestError(422, 'INVALID_FIELDS', error, { name: error });
    return { revision, section: 'department', action, id, name };
  }
  if (action === 'toggle') {
    if (typeof active !== 'boolean') {
      throw new RequestError(422, 'INVALID_FIELDS', '请指定科室启用状态', { active: '请指定科室启用状态' });
    }
    return { revision, section: 'department', action, id, active };
  }
  return { revision, section: 'department', action, id };
}

function agreementUpdateFrom(body, revision) {
  const errors = {};
  const specs = [
    ['title', '协议标题', true, 60, false],
    ['partyA', '甲方名称', true, 40, false],
    ['partyB', '乙方名称', true, 40, false],
    ['company', '护理公司名称', true, 80, false],
    ['notice', '协议顶部提示', false, 300, true],
  ];
  const agreement = {};
  for (const [key, label, required, limit, multiline] of specs) {
    const { value, error } = cleanText(body[key] ?? '', { label, required, limit, multiline });
    if (error) errors[key] = error;
    agreement[key] = value;
  }
  if (!Array.isArray(body.sections) || !body.sections.length) {
    errors.sections = '请至少填写一条协议条款';
  } else if (body.sections.length > maxAgreementSections) {
    errors.sections = '协议条款不能超过 ' + maxAgreementSections + ' 条';
  } else {
    const sections = [];
    for (let index = 0; index < body.sections.length; index += 1) {
      const entry = body.sections[index] || {};
      const title = cleanText(entry.title ?? '', { label: '条款标题', required: true, limit: 60 });
      const content = cleanText(entry.content ?? '', { label: '条款正文', required: true, limit: 1500, multiline: true });
      if (title.error) errors[`sections.${index}.title`] = title.error;
      if (content.error) errors[`sections.${index}.content`] = content.error;
      sections.push({ title: title.value, content: content.value });
    }
    agreement.sections = sections;
  }
  if (Object.keys(errors).length) {
    throw new RequestError(422, 'INVALID_FIELDS', '请检查知情同意书内容', errors);
  }
  return { revision, section: 'agreement', agreement };
}

function sameAgreementContent(left, right) {
  if (!left || !right) return false;
  return left.title === right.title && left.partyA === right.partyA && left.partyB === right.partyB
    && left.company === right.company && left.notice === right.notice
    && JSON.stringify(left.sections) === JSON.stringify(right.sections);
}

export function applySystemSettingsUpdate(current, update, { fallbackAgreement = null } = {}) {
  if (update.revision !== current.revision) {
    throw new RequestError(409, 'SYSTEM_SETTINGS_CONFLICT', '系统设置已被更新，请刷新后再保存。');
  }
  if (update.section === 'hotline') {
    if (update.companyPhone === current.companyPhone && current.storedPhone === update.companyPhone) {
      return { changed: false, next: current };
    }
    return {
      changed: true,
      next: { ...current, revision: current.revision + 1, storedPhone: update.companyPhone, companyPhone: update.companyPhone },
    };
  }
  if (update.section === 'department') {
    const list = current.departments.map(item => ({ ...item }));
    const index = list.findIndex(item => item.id === update.id);
    if (update.action !== 'create' && index < 0) {
      throw new RequestError(404, 'DEPARTMENT_NOT_FOUND', '未找到对应科室，请刷新后重试。');
    }
    if (update.action === 'create') {
      if (list.length >= maxDepartments) {
        throw new RequestError(422, 'INVALID_FIELDS', '病区或科室数量不能超过 ' + maxDepartments + ' 个', {
          name: '病区或科室数量不能超过 ' + maxDepartments + ' 个',
        });
      }
      if (list.some(item => item.name === update.name)) {
        throw new RequestError(422, 'DEPARTMENT_DUPLICATE', '该科室名称已存在', { name: '该科室名称已存在' });
      }
      list.push({ id: 'dept-' + randomUUID(), name: update.name, active: true });
    } else if (update.action === 'update') {
      if (list[index].name === update.name) return { changed: false, next: current };
      if (list.some(item => item.id !== update.id && item.name === update.name)) {
        throw new RequestError(422, 'DEPARTMENT_DUPLICATE', '该科室名称已存在', { name: '该科室名称已存在' });
      }
      list[index].name = update.name;
    } else if (update.action === 'toggle') {
      if (list[index].active === update.active) return { changed: false, next: current };
      if (!update.active && list.filter(item => item.active).length <= 1) {
        throw new RequestError(422, 'DEPARTMENT_LAST_ACTIVE', '至少保留一个启用中的病区或科室');
      }
      list[index].active = update.active;
    } else if (update.action === 'delete') {
      if (list[index].active && list.filter(item => item.active).length <= 1) {
        throw new RequestError(422, 'DEPARTMENT_LAST_ACTIVE', '至少保留一个启用中的病区或科室');
      }
      list.splice(index, 1);
    }
    return {
      changed: true,
      next: { ...current, revision: current.revision + 1, departments: list },
    };
  }
  if (update.section === 'agreement') {
    const baseline = current.customAgreement || fallbackAgreement;
    if (current.customAgreement && sameAgreementContent(current.customAgreement, update.agreement)) {
      return { changed: false, next: current };
    }
    const nextSeq = current.agreementSequence + 1;
    const agreement = { version: 'hospital-agreement-v' + nextSeq, ...update.agreement };
    if (!current.customAgreement && baseline && sameAgreementContent(baseline, update.agreement)) {
      // Saving the default text explicitly turns it into a formal managed version.
    }
    return {
      changed: true,
      next: {
        ...current,
        revision: current.revision + 1,
        agreementSequence: nextSeq,
        customAgreement: agreement,
      },
    };
  }
  throw new RequestError(422, 'SYSTEM_SETTINGS_INVALID', '不支持的系统设置项');
}
