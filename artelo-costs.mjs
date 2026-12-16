// Quote estimates, not customer retail/shipping charges or invoice evidence.
export const ARTELO_ORDER_COST_FIELDS = Object.freeze(['productionCost', 'arteloShipping', 'packaging',
  'branding', 'giftMessage', 'holidayFees', 'wholesaleDiscount', 'usSalesTax', 'gst', 'hst', 'pst', 'total']);

export function arteloQuoteCosts(value) {
  if (!value || ARTELO_ORDER_COST_FIELDS.some(name => typeof value[name] !== 'number' ||
    !Number.isFinite(value[name]) || value[name] < 0)) throw new Error('artelo_invalid_cost_response');
  const costs = Object.fromEntries(ARTELO_ORDER_COST_FIELDS.map(name => [name, value[name]]));
  const supplierTaxes = costs.usSalesTax + costs.gst + costs.hst + costs.pst;
  const additionalFees = costs.packaging + costs.branding + costs.giftMessage + costs.holidayFees;
  const expected = costs.productionCost + costs.arteloShipping + supplierTaxes + additionalFees - costs.wholesaleDiscount;
  // Keep fractional-cent supplier precision; fail closed on new/unexplained fees.
  if (Math.abs(expected - costs.total) > 0.000001) throw new Error('artelo_unexplained_quote_total');
  return { ...costs, supplierTaxes, additionalFees, estimateOnly: true };
}