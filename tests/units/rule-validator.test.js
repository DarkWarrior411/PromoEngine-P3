import fs from 'node:fs';
import { MAX_VISIT_NTH, validateRuleSet } from '../../src/services/pricing/rule-validator.js';

const dir = new URL('../fixtures/rules/', import.meta.url);
const load = (sub) => fs.readdirSync(new URL(`${sub}/`, dir)).map((f) => [f, JSON.parse(fs.readFileSync(new URL(`${sub}/${f}`, dir), 'utf8'))]);
const valid = (file) => load('valid').find(([f]) => f === file)[1][0];

describe('rule-validator valid fixtures', () => {
  test.each(load('valid'))('%s validates', (_name, rules) => {
    const res = validateRuleSet(rules);
    expect(res.errors).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(res.rules).toHaveLength(1);
  });

  test('normalized shape: order rule defaults basis, flat selector', () => {
    const [order] = validateRuleSet([valid('order-threshold.json')]).rules;
    expect(order.basis).toBe('POST_ITEM_DISCOUNT_SUBTOTAL');
    expect(order.minimumSubtotalMinor).toBe(2000);
    const [bx] = validateRuleSet([valid('buy-x-get-y.json')]).rules;
    expect(bx.buy).toEqual({ productIds: ['SHIRT'], categoryIds: [], quantity: 2 });
    expect(bx.get.selection).toBe('CHEAPEST');
  });

  test('wrapper and direct forms normalize to the same rule (except original type)', () => {
    const wrapped = valid('nth-visit.json');
    const direct = { ...wrapped, type: 'ITEM_PERCENT' };
    delete direct.effectType;
    const a = validateRuleSet([wrapped]).rules[0];
    const b = validateRuleSet([direct]).rules[0];
    expect(a.type).toBe('NTH_VISIT');
    expect({ ...a, type: null }).toEqual({ ...b, type: null });
    expect(a.effectType).toBe('ITEM_PERCENT');
    expect(a.visitNth).toBe(3);
  });

  test('once-per-30-days sets limitDays; date window is normalized', () => {
    const r = valid('once-per-30-days.json');
    r.conditions.validFrom = '2026-01-01T00:00:00Z';
    r.conditions.validTo = '2026-02-01T00:00:00.000Z';
    const [n] = validateRuleSet([r]).rules;
    expect(n.limitDays).toBe(30);
    expect(n.validFrom).toBe('2026-01-01T00:00:00.000Z');
  });

  test('inactive rules are still validated', () => {
    const r = { ...valid('item-percent.json'), active: false, effect: { basisPoints: -1 } };
    expect(validateRuleSet([r]).ok).toBe(false);
  });
});

describe('rule-validator invalid fixtures', () => {
  test.each(load('invalid'))('%s rejected with exact path and code', (_name, { expect: want, rules }) => {
    const res = validateRuleSet(rules);
    expect(res.ok).toBe(false);
    expect(res.errors).toContainEqual({ path: want.path, code: want.code, message: expect.any(String) });
  });

  test('wrapper without its condition, bad wrapper effectType, non-array input', () => {
    const base = valid('nth-visit.json');
    const noVisit = { ...base, conditions: { productIds: ['SHIRT'] } };
    expect(validateRuleSet([noVisit]).errors[0]).toMatchObject({ path: 'rules[0].conditions.visit', code: 'REQUIRED' });
    const badEffect = { ...base, effectType: 'NTH_VISIT' };
    expect(validateRuleSet([badEffect]).errors[0]).toMatchObject({ path: 'rules[0].effectType', code: 'INVALID_ENUM' });
    expect(validateRuleSet({}).errors[0]).toMatchObject({ path: 'rules', code: 'INVALID_TYPE' });
  });

  test('separator characters in IDs are rejected; limit days must be 30', () => {
    const r = valid('item-percent.json');
    expect(validateRuleSet([{ ...r, id: 'A#1' }]).errors[0]).toMatchObject({ path: 'rules[0].id', code: 'INVALID_ID' });
    const once = valid('once-per-30-days.json');
    once.conditions.customerLimit.periodDays = 7;
    expect(validateRuleSet([once]).errors[0]).toMatchObject({ path: 'rules[0].conditions.customerLimit.periodDays' });
  });

  test('bundle limits and BxGy unit cap', () => {
    const bundle = valid('bundle-price.json');
    bundle.conditions.items = [{ productIds: ['A'], quantity: 21 }];
    expect(validateRuleSet([bundle]).ok).toBe(false);
    const bx = valid('buy-x-get-y.json');
    bx.conditions.buy.quantity = 20;
    expect(validateRuleSet([bx]).errors[0]).toMatchObject({ code: 'OUT_OF_RANGE' });
  });

  test('does not mutate or repair input', () => {
    const r = { ...valid('item-percent.json'), effect: { basisPoints: '4000' } };
    const copy = JSON.stringify(r);
    expect(validateRuleSet([r]).ok).toBe(false);
    expect(JSON.stringify(r)).toBe(copy);
  });

  test('visit.nth boundaries: allows 31, 32, MAX_VISIT_NTH; rejects 0, -1, 1.5, above max', () => {
    const mk = (nth) => {
      const r = valid('nth-visit.json');
      r.conditions.visit.nth = nth;
      return r;
    };
    expect(validateRuleSet([mk(31)]).ok).toBe(true);
    expect(validateRuleSet([mk(32)]).ok).toBe(true);
    expect(validateRuleSet([mk(MAX_VISIT_NTH)]).ok).toBe(true);
    expect(validateRuleSet([mk(0)]).errors[0]).toMatchObject({ path: 'rules[0].conditions.visit.nth', code: 'OUT_OF_RANGE' });
    expect(validateRuleSet([mk(-1)]).errors[0]).toMatchObject({ path: 'rules[0].conditions.visit.nth', code: 'OUT_OF_RANGE' });
    expect(validateRuleSet([mk(1.5)]).errors[0]).toMatchObject({ path: 'rules[0].conditions.visit.nth', code: 'INVALID_TYPE' });
    expect(validateRuleSet([mk(MAX_VISIT_NTH + 1)]).errors[0]).toMatchObject({ path: 'rules[0].conditions.visit.nth', code: 'OUT_OF_RANGE' });
  });
});
