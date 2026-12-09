import config from '../miniapp/common/config.js';
import { hospitalDate, scheduledHospitalAgreement, hospitalPriceDefaults } from '../server/hospital-checkout.mjs';

globalThis.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  getDeviceInfo: () => ({ platform: 'devtools' }),
};

async function checkDevTools() {
  const { origin, local } = config.environment();
  const url = URL.parse(origin);
  if (!local || url?.protocol !== 'http:' || url.origin !== origin
      || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('主项目的微信开发者工具接口应为本机回环地址。');
  }

  let response;
  try {
    response = await fetch(new URL('/api/hospital/prices?scheduled=1', url), {
      redirect: 'manual',
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    throw new Error('无法连接 ' + origin + '。请在正式系统目录运行 npm run demo。');
  }
  if (response.status === 404) {
    throw new Error(origin + ' 的服务缺少陪护价格接口。请停止占用该端口的旧服务，再运行 npm run demo。');
  }
  if (!response.ok) {
    throw new Error(origin + ' 的陪护价格接口返回 HTTP ' + response.status + '。请检查本地服务。');
  }

  const catalog = await response.json().catch(() => null);
  const items = catalog?.items;
  const ids = new Set(Array.isArray(items) ? items.map(item => item?.id) : []);
  if (!Array.isArray(items) || ids.size !== items.length
      || !hospitalPriceDefaults.every(tier => ids.has(tier.id))
      || !items.every(item => typeof item?.id === 'string' && item.id
        && typeof item.name === 'string' && item.name && typeof item.unit === 'string' && item.unit
        && Number.isInteger(item.priceCents) && item.priceCents > 0)) {
    throw new Error(origin + ' 的陪护档位不完整。请检查本地服务版本和价格数据。');
  }
  if (catalog.agreement?.version !== scheduledHospitalAgreement.version) {
    throw new Error(origin + ' 的协议版本与本地代码不一致。请重新启动最新的联调服务。');
  }
  if (catalog.trialOrdering !== true) {
    throw new Error(origin + ' 只开启了普通开发模式。请停止当前本地服务，再运行 npm run demo。');
  }
  const startDate = hospitalDate.format(new Date());
  const tier = items[0];
  const prepaidDays = 2;
  const quoteUrl = new URL('/api/hospital/quote', url);
  quoteUrl.search = new URLSearchParams({ tierId: tier.id, startDate, prepaidDays });
  const quoted = await fetch(quoteUrl, { redirect: 'manual', signal: AbortSignal.timeout(3000) })
    .then(result => result.ok ? result.json() : null).catch(() => null);
  const expectedCents = tier.priceCents * prepaidDays * (tier.unit === '12小时' ? 2 : 1);
  if (quoted?.quote?.startDate !== startDate || quoted.quote.prepaidDays !== prepaidDays
      || quoted.quote.totalCents !== expectedCents || quoted.agreementVersion !== catalog.agreement.version) {
    throw new Error(origin + ' 未返回正确的预付报价。请重新启动最新的联调服务。');
  }
  console.log('微信开发者工具联调检查通过。' + origin + ' 已返回 ' + items.length + ' 档价格及预付报价，并开启签字和模拟下单。');
}

try {
  await checkDevTools();
} catch (error) {
  console.error('微信开发者工具联调检查未通过。' + error.message);
  process.exitCode = 1;
}
