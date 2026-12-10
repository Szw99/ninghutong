export class RequestError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

const commonFields = {
  patient: { label: '被照护人', required: true, limit: 100 },
  selfCare: { label: '自理程度', limit: 10 },
  contact: { label: '联系人', required: true, limit: 100 },
  phone: { label: '联系电话', required: true, limit: 25 },
  note: { label: '备注', limit: 200, multiline: true },
};
// The home reservation fingerprint uses this field order in existing databases.
const homeFields = {
  patient: commonFields.patient,
  selfCare: commonFields.selfCare,
  address: { label: '服务地址', required: true, limit: 100 },
  floor: { label: '楼层或房号', limit: 100 },
  contact: commonFields.contact,
  phone: commonFields.phone,
  note: commonFields.note,
};
const selfCareOptions = new Set(['自理', '半自理', '不能自理']);
const departments = new Set(['内科病区', '外科病区', '骨科病区', '神经内科病区']);
const genders = new Set(['男护工', '女护工']);

export function normalizePhone(value) {
  if (!/^\+?[0-9 ()-]+$/.test(value)) return '';
  const digits = value.replace(/[^0-9]/g, '');
  if (!/^[0-9]{7,15}$/.test(digits)) return '';
  return value.startsWith('+') ? '+' + digits : digits;
}

function textFieldsFrom(body, definitions) {
  const fields = {};
  const errors = {};
  for (const [name, { label, required, limit, multiline }] of Object.entries(definitions)) {
    const input = body[name] ?? '';
    if (typeof input !== 'string') {
      errors[name] = '请填写有效的' + label;
      continue;
    }
    const value = input.trim();
    if (required && !value) {
      errors[name] = '请填写' + label;
    } else if ([...value].length > limit) {
      errors[name] = label + '不能超过 ' + limit + ' 个字符';
    } else if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
      || (!multiline && /[\r\n\t]/.test(value))) {
      errors[name] = label + '包含不支持的字符';
    }
    fields[name] = value;
  }
  return { fields, errors };
}

function appointmentFieldsFrom(body, definitions) {
  const { fields, errors } = textFieldsFrom(body, definitions);
  if (!errors.selfCare && !selfCareOptions.has(fields.selfCare)) {
    errors.selfCare = '请选择自理程度';
  }

  const dialPhone = normalizePhone(fields.phone ?? '');
  if (fields.phone && !dialPhone && !errors.phone) {
    errors.phone = '请输入有效的联系电话，可用数字、空格、括号和连字符';
  }
  return { fields: { ...fields, dialPhone }, errors };
}

function verifyFields(errors) {
  if (Object.keys(errors).length) {
    throw new RequestError(422, 'INVALID_FIELDS', '请检查预约资料', errors);
  }
}

export function homeFieldsFrom(body) {
  const { fields, errors } = appointmentFieldsFrom(body, homeFields);
  verifyFields(errors);
  return fields;
}

export function demoHospitalFieldsFrom(body, allowedDepartments = departments) {
  const validDepartments = allowedDepartments instanceof Set ? allowedDepartments : new Set(allowedDepartments);
  const { fields, errors } = appointmentFieldsFrom(body, commonFields);
  const { department, gender, consent } = body;
  const noBed = body.noBed === true;
  const bed = noBed ? '' : body.bed ?? '';
  if (!validDepartments.has(department)) errors.department = '请选择病区或科室';
  if (body.noBed !== undefined && typeof body.noBed !== 'boolean') errors.noBed = '请选择有效的床位分配状态';
  if (!noBed && !bed) {
    errors.bed = '请填写床位号';
  } else if (!noBed && (typeof bed !== 'string' || !/^[0-9]{1,100}$/.test(bed))) {
    errors.bed = '床位号只能填写数字，最多 100 位';
  }
  if (!genders.has(gender)) errors.gender = '请选择希望的护工性别';
  if (consent !== true) errors.consent = '请阅读并签署服务知情同意书';
  verifyFields(errors);
  return { ...fields, department, bed, noBed, gender, consent };
}

export function demoRefundReasonFrom(body) {
  const { fields, errors } = textFieldsFrom(body, {
    reason: { label: '退款原因', required: true, limit: 200, multiline: true },
  });
  if (errors.reason) throw new RequestError(422, 'INVALID_FIELDS', errors.reason, errors);
  return fields.reason;
}

export function requestKeyFrom(value) {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(value ?? '')) {
    throw new RequestError(400, 'INVALID_REQUEST_KEY', '提交标识无效，请重试');
  }
  return value;
}

const serviceFilters = new Set(['all', 'home', 'hospital']);
const statusFilters = new Set(['all', 'reserved', 'paid', 'refundRequested', 'refunded', 'submitted']);

export function listFiltersFrom(params, includeManagementFilters) {
  const service = params.get('service') || 'all';
  const status = includeManagementFilters ? params.get('status') || 'all' : 'all';
  const q = includeManagementFilters ? (params.get('q') ?? '').trim() : '';
  const cursor = includeManagementFilters ? params.get('cursor') || '' : '';
  const pageText = params.get('page') || '1';
  if (!serviceFilters.has(service) || !statusFilters.has(status)
      || !/^[1-9][0-9]{0,5}$/.test(pageText) || [...q].length > 100
      || (cursor && !/^[A-Za-z0-9-]{1,80}$/.test(cursor))) {
    throw new RequestError(400, 'INVALID_FILTERS', '列表筛选条件无效');
  }
  return { service, status, q, cursor, page: Number(pageText) };
}
