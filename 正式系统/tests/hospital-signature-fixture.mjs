export const tier = { id: 'hospital-standard', name: '样本医院陪护', unit: '天', priceCents: 12800 };
export const agreement = {
  version: 'agreement-test', title: '住院陪护服务知情同意书',
  partyA: '患者', partyB: '代办家属', company: '赤峰市健宁养老护理有限公司',
  notice: '联调协议', sections: [{ title: '服务内容', content: '护理服务。' }]
};
export const quote = {
  tierId: tier.id, name: tier.name, unit: tier.unit, revision: 'price-test',
  unitPriceCents: tier.priceCents, quantity: 1, totalCents: tier.priceCents
};

export function respondHospitalPricing(options, enabled = true) {
  const { pathname: route, searchParams } = new URL(options.url);
  if (route === '/api/hospital/prices') {
    options.success({ statusCode: 200, data: { revision: quote.revision, items: [tier], agreement, trialOrdering: enabled } });
    return true;
  }
  if (route === '/api/hospital/quote') {
    const startDate = searchParams.get('startDate');
    const prepaidDays = Number(searchParams.get('prepaidDays'));
    const currentQuote = startDate && prepaidDays
      ? { ...quote, startDate, prepaidDays, quantity: prepaidDays, totalCents: prepaidDays * quote.unitPriceCents }
      : quote;
    options.success({ statusCode: 200, data: { quote: currentQuote, agreementVersion: agreement.version } });
    return true;
  }
  return false;
}

export function signHospitalAgreement(page) {
  page.openConsent();
  page.openSignature();
  page.signatureBounds = { width: 250, height: 120, left: 0, top: 0 };
  page.startStroke({ touches: [{ x: 20, y: 20 }] });
  page.moveStroke({ touches: [{ x: 60, y: 45 }] });
  page.endStroke({ changedTouches: [{ x: 65, y: 44 }] });
  page.confirmSignature();
}
