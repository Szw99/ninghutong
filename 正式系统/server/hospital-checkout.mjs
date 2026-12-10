import { RequestError } from './validation.mjs';

export const hospitalPriceDefaults = [
  { id: 'ordinary-12', name: '一对一普通患者', unit: '12小时', priceCents: 16_000 },
  { id: 'standard-12', name: '一对一', unit: '12小时', priceCents: 18_000 },
  { id: 'critical-12', name: '一对一重症患者', unit: '12小时', priceCents: 22_000 },
  { id: 'standard-day', name: '一对一服务', unit: '天', priceCents: 26_000 },
  { id: 'ordinary-24', name: '一对一普通患者', unit: '24小时', priceCents: 24_000 },
  { id: 'critical-24', name: '一对一重症患者', unit: '24小时', priceCents: 30_000 },
  { id: 'standard-24', name: '一对一服务', unit: '24小时', priceCents: 28_000 },
  { id: 'severe-day', name: '一对一服务（重患）', unit: '天', priceCents: 34_000 },
  { id: 'tracheotomy-day', name: '一对一服务（气切，完全不能自理）', unit: '天', priceCents: 38_000 },
];

export const hospitalAgreement = {
  version: 'hospital-preview-4',
  title: '住院陪护服务知情同意书',
  partyA: '患者或家属',
  partyB: '陪护服务人员',
  company: '赤峰市健宁养老护理有限公司',
  notice: '正式服务条款及收费规则待院方和护理公司确认，本次确认订单不会扣款。',
  sections: [
    { title: '一、患者和家属', content: '请如实说明患者的照护需求，核对病区、床位和联系人信息。如服务需要变化，请及时联系护理公司。对服务安排有疑问，可先咨询再决定是否签署。' },
    { title: '二、陪护服务人员', content: '陪护人员按确认的服务范围协助日常生活，例如进食、洗漱和如厕。涉及用药、伤口、管路及医疗设备的事项，请联系病区医护人员。' },
    { title: '三、护理公司', content: '护理公司核对服务需求并安排陪护人员，受理服务咨询和反馈。服务开始时间、具体内容和调整方式，以双方确认的安排为准。' },
    { title: '四、特别说明', content: '请患者和家属妥善保管随身物品。患者出现不适或紧急情况时，请及时联系病区医护人员。阅读协议后请手写签名。' },
    { title: '五、收费情况说明', content: '预计金额按所选档位的一个计费周期展示。12小时、24小时和按天分别按所选档位标示。正式计费起止时间、不满一个周期、特殊病区和节假日的收费规则待确认。签署及确认订单均不会扣款。' },
  ],
};

export const scheduledHospitalAgreement = {
  ...hospitalAgreement,
  version: 'hospital-preview-5',
  sections: [...hospitalAgreement.sections.slice(0, -1), {
    title: '五、收费情况说明',
    content: '订单按所选开始日期和预付天数确认。每个预付日按 24 小时计算，12 小时档按两个计费周期计算，24 小时和按天档按一个计费周期计算。正式计费起止时间、不满一个周期、特殊病区和节假日的收费规则待确认。签署及确认订单均不会扣款。',
  }],
};

export const hospitalDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});

const tierIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const tierUnits = new Set(['12小时', '24小时', '天']);
const maxPriceCents = 4_294_967_295;
const maxPrepaidDays = 365;

function scheduleError(fields) {
  return new RequestError(422, 'HOSPITAL_SCHEDULE_INVALID', '请检查护理开始日期和预付天数', fields);
}

export function hospitalScheduleFrom({ startDate, prepaidDays }, { required = false } = {}) {
  if (!required && startDate === undefined && prepaidDays === undefined) return null;
  const errors = {};
  const time = typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDate)
    ? Date.parse(startDate + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== startDate) {
    errors.startDate = '请选择有效的护理开始日期';
  }
  if (!Number.isInteger(prepaidDays) || prepaidDays < 1 || prepaidDays > maxPrepaidDays) {
    errors.prepaidDays = '请选择 1 至 ' + maxPrepaidDays + ' 天';
  }
  if (Object.keys(errors).length) throw scheduleError(errors);
  return { startDate, prepaidDays };
}

export function hospitalQuoteFor(catalog, tierId, schedule = null) {
  const item = catalog.items.find(candidate => candidate.id === tierId);
  if (!item) throw new RequestError(422, 'HOSPITAL_TIER_REQUIRED', '请选择医院陪护服务档位');
  if (schedule && schedule.startDate < hospitalDate.format(new Date())) {
    throw scheduleError({ startDate: '护理开始日期不能早于今天' });
  }
  const quantity = schedule ? schedule.prepaidDays * (item.unit === '12小时' ? 2 : 1) : 1;
  return {
    tierId: item.id, name: item.name, unit: item.unit, revision: catalog.revision,
    ...schedule, unitPriceCents: item.priceCents, quantity, totalCents: item.priceCents * quantity,
  };
}

function validRevision(revision) {
  return Number.isSafeInteger(revision) && revision > 0;
}

function validTierId(id) {
  return typeof id === 'string' && tierIdPattern.test(id);
}

function validPrice(priceCents) {
  return Number.isInteger(priceCents) && priceCents > 0 && priceCents <= maxPriceCents;
}

export function hospitalPriceUpdateFrom(body) {
  const { revision, action, items } = body;
  if (!validRevision(revision)) {
    throw new RequestError(422, 'HOSPITAL_PRICES_INVALID', '请重新读取价目表后保存');
  }

  if (action === 'create' || action === 'update') {
    const { id, unit, priceCents } = body;
    const name = signatureText(body.name, 60);
    const errors = {};
    if (action === 'update' && !validTierId(id)) errors.id = '请选择要编辑的陪护档位';
    if (!name) errors.name = '请填写有效的陪护项目名称，最多 60 个字符';
    if (!tierUnits.has(unit)) errors.unit = '请选择计费单位';
    if (!validPrice(priceCents)) errors.priceCents = '请填写有效金额，金额最小为一分钱';
    if (Object.keys(errors).length) {
      throw new RequestError(422, 'HOSPITAL_PRICES_INVALID', '请检查陪护项目资料', errors);
    }
    return { revision, action, tier: { id: action === 'update' ? id : undefined, name, unit, priceCents } };
  }

  if (action !== undefined || !Array.isArray(items) || !items.length) {
    throw new RequestError(422, 'HOSPITAL_PRICES_INVALID', '请提交完整的档位价格');
  }
  const prices = new Map();
  for (const item of items) {
    if (!validTierId(item?.id) || prices.has(item.id) || !validPrice(item.priceCents)) {
      throw new RequestError(422, 'HOSPITAL_PRICES_INVALID', '请填写有效的服务档位和价格，金额最小为一分钱');
    }
    prices.set(item.id, item.priceCents);
  }
  return { revision, items: prices };
}

function signatureError(message) {
  return new RequestError(422, 'HOSPITAL_SIGNATURE_REQUIRED', message ?? '请先签署服务知情同意书', {
    signature: message ?? '请先签署服务知情同意书',
  });
}

function signatureText(value, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  return [...text].length <= maxLength && !/[\u0000-\u001f\u007f]/.test(text) ? text : '';
}

function signatureFrom(value, agreementVersion) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw signatureError();
  }
  // Keep the original fingerprint for successful submissions retried from the first preview.
  const identity = agreementVersion === 'hospital-preview-1'
    && ['name', 'role', 'relationship'].some(key => Object.hasOwn(value, key))
    ? legacySignerFrom(value)
    : null;
  if (!Array.isArray(value.strokes) || !value.strokes.length || value.strokes.length > 64) {
    throw signatureError('请完成手写签名后再提交');
  }
  let points = 0;
  let length = 0;
  const strokes = [];
  for (const stroke of value.strokes) {
    if (!Array.isArray(stroke) || !stroke.length || (points += stroke.length) > 2400) {
      throw signatureError('签名内容无效，请重新签字');
    }
    const clean = [];
    for (const point of stroke) {
      if (!Array.isArray(point) || point.length !== 2
          || !point.every(coordinate => Number.isInteger(coordinate) && coordinate >= 0 && coordinate <= 1000)) {
        throw signatureError('签名内容无效，请重新签字');
      }
      const [x, y] = point;
      const prev = clean.at(-1);
      if (prev) length += Math.hypot(x - prev[0], y - prev[1]);
      clean.push([x, y]);
    }
    strokes.push(clean);
  }
  if (length < 24) throw signatureError('请完成手写签名后再提交');
  return identity ? { ...identity, strokes } : { strokes };
}

function legacySignerFrom(value) {
  const role = value.role;
  const name = signatureText(value.name, 50);
  const relationship = role === 'family' ? signatureText(value.relationship, 30) : '';
  if ((role !== 'patient' && role !== 'family') || !name || (role === 'family' && !relationship)) {
    throw signatureError();
  }
  return { name, role, relationship };
}

export function hospitalCheckoutFrom(body, paymentAgreement, { customAgreement = null } = {}) {
  const { tierId, priceRevision, agreementVersion } = body;
  if (!validTierId(tierId)) throw new RequestError(422, 'HOSPITAL_TIER_REQUIRED', '请选择医院陪护服务档位');
  if (!validRevision(priceRevision)) throw new RequestError(422, 'HOSPITAL_QUOTE_INVALID', '请先确认医院陪护报价');
  if (typeof agreementVersion !== 'string' || !/^[a-z0-9-]{1,50}$/.test(agreementVersion)) {
    throw signatureError();
  }
  const schedule = hospitalScheduleFrom(body, { required: !!paymentAgreement || agreementVersion === scheduledHospitalAgreement.version });
  const agreement = customAgreement || paymentAgreement || (schedule ? scheduledHospitalAgreement : hospitalAgreement);
  return { tierId, priceRevision, agreementVersion, signature: signatureFrom(body.signature, agreementVersion), agreement, schedule };
}
