const { groups, normalize, validate } = require('./appointment');
const { priceText } = require('./hospital-agreement');

const defaultDepartments = ['内科病区', '外科病区', '骨科病区', '神经内科病区'];
const bedField = { name: 'bed', label: '床位号', placeholder: '请输入数字床位号', type: 'number', required: true };
const genderField = { name: 'gender', label: '希望安排的护工性别', type: 'choice', options: ['男护工', '女护工'], required: true };
const contactFields = groups[2].fields;
const noteField = groups[3].fields[0];
const patientFields = groups[0].fields.concat(contactFields);
const displayOrder = ['department', 'bed', 'patient', 'selfCare', 'contact', 'phone', 'gender', 'tierId', 'startDate', 'prepaidDays', 'note'];
const inputs = ['bed', 'patient', 'contact', 'phone', 'note'];
const maxPrepaidDays = 365;
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const formTitle = '医院陪护信息填写';

function todayInChina() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function calendarMonth(month, startDate) {
  const today = todayInChina();
  const [year, monthNumber] = month.split('-').map(Number);
  const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1));
  const blanks = (firstDay.getUTCDay() + 6) % 7;
  const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const calendarDays = Array.from({ length: blanks + dayCount }, (_, index) => {
    const number = index - blanks + 1;
    const date = number > 0 ? month + '-' + String(number).padStart(2, '0') : '';
    return { key: index, number, date, disabled: date < today, selected: date === startDate };
  });
  return { calendarMonth: month, calendarTitle: year + '年' + monthNumber + '月', calendarDays, canGoBackMonth: month > today.slice(0, 7) };
}

function prepaidTotal(tier, days) {
  if (!tier) return '';
  const unitsPerDay = tier.unit === '12小时' ? 2 : 1;
  return priceText(tier.priceCents * unitsPerDay * days);
}

function scheduleErrors({ startDate, prepaidDays, submissionPending }) {
  if (submissionPending) return {};
  const errors = {};
  if (!startDate || startDate < todayInChina()) errors.startDate = '请选择今天或之后的开始日期';
  if (!Number.isInteger(prepaidDays) || prepaidDays < 1 || prepaidDays > maxPrepaidDays) {
    errors.prepaidDays = '请输入 1 至 ' + maxPrepaidDays + ' 的整数天数';
  }
  return errors;
}

function infoErrors(values, allowedDepartments = defaultDepartments) {
  const errors = validate(normalize(values));
  delete errors.address;
  if (!values.department) errors.department = '请选择病区或科室';
  else if (!allowedDepartments.includes(values.department)) errors.department = '原病区或科室已停用，请重新选择';
  if (!values.noBed && !/^[0-9]+$/.test(values.bed)) {
    errors.bed = values.bed ? '床位号只能填写数字' : '请填写床位号';
  }
  if (!values.noBed && values.bed.length > 100) errors.bed = '请控制在 100 个字符以内。';
  if (!genderField.options.includes(values.gender)) errors.gender = '请选择希望安排的护工性别';
  return errors;
}

module.exports = {
  defaultDepartments, bedField, genderField, contactFields, noteField, patientFields,
  displayOrder, inputs, maxPrepaidDays, weekdays, formTitle,
  todayInChina, calendarMonth, prepaidTotal, scheduleErrors, infoErrors,
};
