import { normalizeResult } from '../../src/services/pricing/pricing-engine.js';
import { ComplexityError } from '../../src/utils/errors.js';
import { R, orderFixed, orderPct, price } from './helpers.js';

const SHIRT_RULES = [
  R.bxgy('PROMO_B2G1', { productIds: ['SHIRT'], quantity: 2 }, { productIds: ['CAP'], quantity: 1 }, 10000),
  R.percent('PROMO_SHIRT_40', { productIds: ['SHIRT'] }, 4000),
];
const SHIRT_CART = [['L1', 'SHIRT', 'APPAREL', 2, 2000], ['L2', 'CAP', 'ACC', 1, 1000]];

const reasons = (r) => Object.fromEntries(r.trace.rejected.map((x) => [x.rule, x.reason]));

describe('priceCart: response shape (spec 10.3 example)', () => {
  const r = price(SHIRT_RULES, SHIRT_CART);
  test('totals, lines and trace', () => {
    expect(r).toMatchObject({ ruleSetId: 'rs1', ruleSetVersion: 1, contentHash: 'h1', currency: 'INR', subtotalMinor: 5000, discountMinor: 1600, totalMinor: 3400 });
    expect(r.lines[0]).toMatchObject({
      lineId: 'L1', unitIds: ['L1#1', 'L1#2'], grossMinor: 4000, itemDiscountMinor: 1600, orderDiscountMinor: 0, discountMinor: 1600, netMinor: 2400,
    });
    expect(r.lines[0].units).toEqual([
      { unitId: 'L1#1', grossMinor: 2000, itemDiscountMinor: 800, orderDiscountMinor: 0, netMinor: 1200 },
      { unitId: 'L1#2', grossMinor: 2000, itemDiscountMinor: 800, orderDiscountMinor: 0, netMinor: 1200 },
    ]);
    expect(r.lines[1]).toMatchObject({ lineId: 'L2', discountMinor: 0, netMinor: 1000 });
    expect(r.trace).toMatchObject({ ruleSetVersion: 1, contentHash: 'h1' });
    expect(r.trace.applied).toEqual([{
      rule: 'PROMO_SHIRT_40', type: 'ITEM_PERCENT', priority: 1, units: ['L1#1', 'L1#2'], savingMinor: 1600,
      applications: ['PROMO_SHIRT_40:L1#1', 'PROMO_SHIRT_40:L1#2'], details: '40% off 2 unit(s)',
    }]);
    expect(r.trace.rejected).toEqual([{
      rule: 'PROMO_B2G1',
      reason: 'WORSE_TOTAL',
      details: 'Every valid combination containing this rule produces a higher final total than the selected combination; competes with PROMO_SHIRT_40',
    }]);
    expect(r.stats).toMatchObject({ candidates: 2 });
  });
});

describe('priceCart: every reject reason', () => {
  test('NOT_APPLICABLE (no get line)', () => {
    const r = price([R.bxgy('B', { productIds: ['S'], quantity: 1 }, { productIds: ['NONE'], quantity: 1 }, 10000)], [['L1', 'S', 'C', 1, 100]]);
    expect(reasons(r)).toEqual({ B: 'NOT_APPLICABLE' });
  });

  test('VISIT_REQUIREMENT_NOT_MET', () => {
    const r0 = R.percent('V', { productIds: ['A'] }, 1000);
    const nth = { ...r0, type: 'NTH_VISIT', effectType: 'ITEM_PERCENT', conditions: { ...r0.conditions, visit: { nth: 3 } } };
    expect(reasons(price([nth], [['L1', 'A', 'C', 1, 100]], { context: { visitsThisMonth: 2 } }))).toEqual({ V: 'VISIT_REQUIREMENT_NOT_MET' });
    expect(price([nth], [['L1', 'A', 'C', 1, 1000]], { context: { visitsThisMonth: 3 } }).totalMinor).toBe(900);
  });

  test('CUSTOMER_LIMIT_UNAVAILABLE from the excluded map and from the context', () => {
    const rules = [R.percent('L', { productIds: ['A'] }, 1000)];
    const specs = [['L1', 'A', 'C', 1, 1000]];
    const viaMap = price(rules, specs, { excluded: new Map([['L', 'CUSTOMER_LIMIT_UNAVAILABLE']]) });
    expect(reasons(viaMap)).toEqual({ L: 'CUSTOMER_LIMIT_UNAVAILABLE' });
    expect(viaMap.trace.rejected[0].details).toMatch(/30-day limit/);
    expect(viaMap.totalMinor).toBe(1000);
    const viaCtx = price(rules, specs, { context: { unavailableRuleIds: ['L'] } });
    expect(reasons(viaCtx)).toEqual({ L: 'CUSTOMER_LIMIT_UNAVAILABLE' });
    expect(viaCtx.trace.rejected[0].details).toMatch(/30-day limit/);
  });

  test('EXCLUSIVE_WITH names the selected rule of the group', () => {
    const rules = [
      R.percent('A', { productIds: ['P1'] }, 2000, { exclusivityGroup: 'G' }),
      R.percent('B', { productIds: ['P2'] }, 2000, { exclusivityGroup: 'G' }),
    ];
    const r = price(rules, [['L1', 'P1', 'C', 1, 1000], ['L2', 'P2', 'C', 1, 1500]]);
    expect(r.trace.applied.map((a) => a.rule)).toEqual(['B']);
    expect(reasons(r)).toEqual({ A: 'EXCLUSIVE_WITH:B' });
  });

  test('MINIMUM_SPEND_NOT_MET and WORSE_TOTAL', () => {
    const rules = [
      R.percent('I', { productIds: ['P'] }, 1000),
      R.percent('I2', { productIds: ['P'] }, 500),
      R.order('BIG', 100000, orderFixed(100)),
      R.order('O2', 100, orderPct(1000), { stackable: true }),
      R.order('O3', 100, orderPct(2000), { stackable: true }),
    ];
    const r = price(rules, [['L1', 'P', 'C', 1, 1000]]);
    expect(reasons(r)).toEqual({ BIG: 'MINIMUM_SPEND_NOT_MET', I2: 'WORSE_TOTAL', O2: 'WORSE_TOTAL' });
    expect(r.trace.applied.map((a) => a.rule)).toEqual(['I', 'O3']);
  });

  test('UNIT_ALREADY_CLAIMED only when the rule lost on a tie-break', () => {
    const r = price([R.percent('A', { productIds: ['P'] }, 1000), R.percent('B', { productIds: ['P'] }, 1000)], [['L1', 'P', 'C', 1, 1000]]);
    expect(reasons(r)).toEqual({ B: 'UNIT_ALREADY_CLAIMED' });
  });

  test('non-stackable order rule is tested on gross values, not on final item discounts', () => {
    const r = price([R.percent('I', { productIds: ['P'] }, 5000), R.order('O', 800, orderPct(1000))], [['L1', 'P', 'C', 1, 1000]]);
    expect(reasons(r)).toEqual({ O: 'WORSE_TOTAL' });
  });

  test('stats carry elapsed time', () => {
    expect(price(SHIRT_RULES, SHIRT_CART).stats.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  test('3 identical 100-off rules on one line of 300 units price fast without ComplexityError', () => {
    const rules = ['A', 'B', 'C'].map((id) => R.fixed(id, { productIds: ['P'] }, 100));
    const t = Date.now();
    const r = price(rules, [['L1', 'P', 'C', 300, 1000]]);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(r.discountMinor).toBe(30000);
    expect(r.trace.applied.map((a) => a.rule)).toEqual(['A', 'B', 'C']);
  });

  test('date window gives NOT_APPLICABLE', () => {
    const r0 = R.percent('W', { productIds: ['A'] }, 1000);
    const w = { ...r0, conditions: { ...r0.conditions, validTo: '2026-01-01T00:00:00Z' } };
    expect(reasons(price([w], [['L1', 'A', 'C', 1, 100]]))).toEqual({ W: 'NOT_APPLICABLE' });
  });
});

describe('priceCart: allocation and invariants', () => {
  test('order discount 1000 over three equal lines is 333, 333, 334 and sums exactly', () => {
    const r = price([R.order('O', 3000, orderFixed(1000))], [['L1', 'A', 'C', 1, 1000], ['L2', 'B', 'C', 1, 1000], ['L3', 'D', 'C', 1, 1000]]);
    expect(r.lines.map((l) => l.orderDiscountMinor)).toEqual([333, 333, 334]);
    expect(r.totalMinor).toBe(2000);
    expect(r.trace.applied[0]).toMatchObject({ rule: 'O', savingMinor: 1000, units: ['L1#1', 'L2#1', 'L3#1'] });
  });

  test('order discount is split across units of a line by net and capped', () => {
    const r2 = price([R.order('O', 300, orderFixed(300), { stackable: true })], [['L1', 'A', 'C', 3, 100], ['L2', 'B', 'C', 1, 100]]);
    expect(r2.lines.map((l) => l.orderDiscountMinor)).toEqual([225, 75]);
    expect(r2.lines[0].units.map((u) => u.orderDiscountMinor)).toEqual([75, 75, 75]);
  });

  test('discount is capped at the line value; no negative nets', () => {
    const r = price([R.fixed('F', { productIds: ['A'] }, 5000, 'LINE')], [['L1', 'A', 'C', 2, 300]]);
    expect(r.lines[0].netMinor).toBe(0);
    expect(r.discountMinor).toBe(600);
    expect(r.lines.every((l) => l.units.every((u) => u.netMinor >= 0))).toBe(true);
  });

  test('no match: no discount, empty trace', () => {
    const r = price([R.percent('P', { productIds: ['ZZ'] }, 1000)], [['L1', 'A', 'C', 1, 100]]);
    expect(r.discountMinor).toBe(0);
    expect(r.trace).toMatchObject({ applied: [], rejected: [] });
  });

  test('sums hold and all trace arrays are sorted on a mixed cart', () => {
    const rules = [
      R.percent('Z1', { productIds: ['A'] }, 1000),
      R.bundle('B1', [{ productIds: ['B'], quantity: 1 }, { productIds: ['D'], quantity: 1 }], 1500),
      R.bxgy('X1', { productIds: ['E'], quantity: 2 }, { productIds: ['F'], quantity: 1 }, 10000),
      R.order('O1', 3000, orderPct(500), { stackable: true }),
    ];
    const r = price(rules, [['L1', 'A', 'C', 3, 700], ['L2', 'B', 'C', 2, 900], ['L3', 'D', 'C', 2, 800], ['L4', 'E', 'C', 4, 300], ['L5', 'F', 'C', 2, 200]]);
    expect(r.trace.applied.reduce((s, a) => s + a.savingMinor, 0)).toBe(r.discountMinor);
    expect(r.lines.reduce((s, l) => s + l.netMinor, 0)).toBe(r.totalMinor);
    expect(r.totalMinor).toBe(r.subtotalMinor - r.discountMinor);
    const sorted = (a) => [...a].sort();
    r.trace.applied.forEach((a) => {
      expect(a.units).toEqual(sorted(a.units));
      expect(a.applications).toEqual(sorted(a.applications));
    });
    expect(r.trace.applied.map((a) => a.rule)).toEqual(sorted(r.trace.applied.map((a) => a.rule)));
    expect(r.trace.rejected.map((a) => a.rule)).toEqual(sorted(r.trace.rejected.map((a) => a.rule)));
  });

  test('normalizeResult drops stats and is identical over 1000 runs', () => {
    const first = JSON.stringify(normalizeResult(price(SHIRT_RULES, SHIRT_CART)));
    expect(first).not.toContain('"stats"');
    for (let i = 0; i < 1000; i++) expect(JSON.stringify(normalizeResult(price(SHIRT_RULES, SHIRT_CART)))).toBe(first);
  });

  test('complexity errors propagate', () => {
    const rules = Array.from({ length: 8 }, (_, i) => R.percent(`R${i}`, { productIds: ['P'] }, 100 + i));
    expect(() => price(rules, [['L1', 'P', 'C', 6, 1000]], { limits: { MAX_CANDIDATES: 5000, MAX_SEARCH_NODES: 3 } })).toThrow(ComplexityError);
  });

  test('trace notApplicableCount summarizes nonmatching item/order rules without double-counting rejected rules', () => {
    const rules = [
      R.percent('NO_ITEM', { productIds: ['ZZ'] }, 1000),
      R.order('NO_ORDER_SCOPE', 100, orderFixed(50), { scope: { productIds: ['ZZ'] } }),
      R.order('MIN_MISS', 5000, orderFixed(100)),
      R.percent('HIT', { productIds: ['A'] }, 1000),
    ];
    const r = price(rules, [['L1', 'A', 'C', 1, 1000]]);
    expect(r.trace.applied.map((a) => a.rule)).toEqual(['HIT']);
    expect(r.trace.rejected.map((x) => [x.rule, x.reason])).toEqual([['MIN_MISS', 'MINIMUM_SPEND_NOT_MET']]);
    expect(r.trace.notApplicableCount).toBe(2);
  });

  test('non-beneficial bundle (equal to or above gross) is not applied and explained in trace', () => {
    const equalGross = price(
      [R.bundle('B_EQ', [{ productIds: ['A'], quantity: 1 }, { productIds: ['B'], quantity: 1 }], 1000)],
      [['L1', 'A', 'C', 1, 500], ['L2', 'B', 'C', 1, 500]],
    );
    expect(equalGross.discountMinor).toBe(0);
    expect(equalGross.trace.rejected).toEqual([{
      rule: 'B_EQ',
      reason: 'NOT_APPLICABLE',
      details: expect.stringMatching(/Bundle price is equal to or above/),
    }]);

    const aboveGross = price(
      [R.bundle('B_HI', [{ productIds: ['A'], quantity: 1 }, { productIds: ['B'], quantity: 1 }], 1200)],
      [['L1', 'A', 'C', 1, 500], ['L2', 'B', 'C', 1, 500]],
    );
    expect(aboveGross.discountMinor).toBe(0);
    expect(aboveGross.trace.rejected[0]).toMatchObject({ rule: 'B_HI', reason: 'NOT_APPLICABLE' });
  });

  test('32nd-visit promotion applies when visitsThisMonth === 32', () => {
    const r0 = R.percent('V32', { productIds: ['A'] }, 1000);
    const nth32 = { ...r0, type: 'NTH_VISIT', effectType: 'ITEM_PERCENT', conditions: { ...r0.conditions, visit: { nth: 32 } } };
    expect(price([nth32], [['L1', 'A', 'C', 1, 1000]], { context: { visitsThisMonth: 32 } }).totalMinor).toBe(900);
    expect(reasons(price([nth32], [['L1', 'A', 'C', 1, 1000]], { context: { visitsThisMonth: 31 } }))).toEqual({ V32: 'VISIT_REQUIREMENT_NOT_MET' });
  });
});
