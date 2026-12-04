// Shared builders for pricing tests: raw rules, compile, cart, price.
import { validateRuleSet } from '../../src/services/pricing/rule-validator.js';
import { compileRuleSet } from '../../src/services/pricing/rule-compiler.js';
import { priceCart } from '../../src/services/pricing/pricing-engine.js';

export const LIMITS = { MAX_CANDIDATES: 5000, MAX_SEARCH_NODES: 2_000_000 };
export const CTX = { asOf: '2026-12-04T10:00:00.000Z', visitsThisMonth: null, unavailableRuleIds: [] };

const base = (id, type, o) => ({ id, name: id, type, priority: 1, active: true, stackable: false, exclusivityGroup: null, ...o });

export const R = {
  percent: (id, sel, bp, o = {}) => base(id, 'ITEM_PERCENT', { conditions: { ...sel }, effect: { basisPoints: bp }, ...o }),
  fixed: (id, sel, amountMinor, applyTo = 'UNIT', o = {}) => base(id, 'ITEM_FIXED', { conditions: { ...sel }, effect: { amountMinor, applyTo }, ...o }),
  bxgy: (id, buy, get, bp, o = {}) => base(id, 'BUY_X_GET_Y', {
    conditions: { buy, get: { selection: 'CHEAPEST', ...get } }, effect: { discountBasisPoints: bp }, ...o,
  }),
  bundle: (id, items, bundlePriceMinor, o = {}) => base(id, 'BUNDLE_PRICE', { conditions: { items }, effect: { bundlePriceMinor }, ...o }),
  order: (id, minimumSubtotalMinor, effect, { basis, scope, ...o } = {}) => base(id, 'ORDER_THRESHOLD', {
    conditions: { minimumSubtotalMinor, ...(basis && { basis }), ...(scope && { scope }) }, effect, ...o,
  }),
};

export const orderFixed = (amountMinor) => ({ discountType: 'FIXED', amountMinor });
export const orderPct = (basisPoints) => ({ discountType: 'PERCENT', basisPoints });

export function normRules(raw) {
  const res = validateRuleSet(raw);
  if (!res.ok) throw new Error(JSON.stringify(res.errors));
  return res.rules;
}

export const compile = (raw, version = 1) => compileRuleSet({ ruleSetId: 'rs1', version, contentHash: `h${version}`, rules: normRules(raw) });

/** line = [lineId, productId, categoryId, quantity, unitPriceMinor] */
export const cart = (...lines) => ({
  lines: lines.map(([lineId, productId, categoryId, quantity, unitPriceMinor]) => ({ lineId, productId, categoryId, quantity, unitPriceMinor })),
});

export const price = (raw, lines, { context = {}, excluded, limits = LIMITS } = {}) =>
  priceCart({ compiled: compile(raw), cart: cart(...lines), context: { ...CTX, ...context }, excluded, limits, currency: 'INR' });
