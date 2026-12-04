import { compile, R } from './helpers.js';

describe('rule-compiler', () => {
  const rules = [
    R.percent('B', { productIds: ['SHIRT'], categoryIds: ['APPAREL'] }, 1000),
    R.percent('A', { productIds: ['SHIRT'] }, 500),
    R.percent('OFF', { productIds: ['SHIRT'] }, 500, { active: false }),
    R.bxgy('X', { productIds: ['SHIRT'], quantity: 1 }, { categoryIds: ['CAPS'], quantity: 1 }, 10000),
    R.order('O', 1000, { discountType: 'FIXED', amountMinor: 100 }),
  ];
  const c = compile(rules);

  test('indexes by product and category with sorted rule IDs; inactive skipped', () => {
    expect(c.byProduct.get('SHIRT')).toEqual(['A', 'B', 'X']);
    expect(c.byCategory.get('APPAREL')).toEqual(['B']);
    expect(c.byCategory.get('CAPS')).toEqual(['X']);
    expect(c.rulesById.has('OFF')).toBe(false);
    expect(c.orderRuleIds).toEqual(['O']);
    expect(c.hasVisitRules).toBe(false);
    expect(c.restrictedRuleIds).toEqual([]);
  });

  test('is frozen and detached from the input', () => {
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.rulesById.get('A'))).toBe(true);
    expect(Object.isFrozen(c.byProduct.get('SHIRT'))).toBe(true);
  });

  test('visit and customer-limit rules are flagged', () => {
    const nth = { ...R.percent('N', { productIds: ['P'] }, 100), type: 'NTH_VISIT', effectType: 'ITEM_PERCENT' };
    nth.conditions.visit = { nth: 2 };
    const once = { ...R.percent('L', { productIds: ['P'] }, 100), type: 'ONCE_PER_30_DAYS', effectType: 'ITEM_PERCENT' };
    once.conditions.customerLimit = { periodDays: 30 };
    const c2 = compile([nth, once]);
    expect(c2.hasVisitRules).toBe(true);
    expect(c2.restrictedRuleIds).toEqual(['L']);
  });
});
