import { hospitalAgreement, hospitalPriceDefaults } from '../hospital-checkout.mjs';

export const trialHospitalPrice = hospitalPriceDefaults[0].priceCents / 100;

export const trialHospitalCheckout = {
  tierId: hospitalPriceDefaults[0].id,
  priceRevision: 1,
  agreementVersion: hospitalAgreement.version,
  signature: {
    strokes: [[[110, 160], [280, 560], [620, 345], [870, 630]]],
  },
};
