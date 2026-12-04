import fs from 'node:fs';
import { expandCart, generateCandidates } from '../../src/services/pricing/candidate-generator.js';
import { normalizeResult } from '../../src/services/pricing/pricing-engine.js';
import { ComplexityError } from '../../src/utils/errors.js';
import { CTX, LIMITS, R, cart, compile, orderFixed, orderPct, price } from './helpers.js';

const gen = (raw, lines, { context = {}, excluded = new Map(), maxCandidates = 5000 } = {}) =>
  generateCandidates(compile(raw), expandCart(cart(...lines)), { ...CTX, ...context }, { excluded, maxCandidates });

describe('expandCart', () => {
  test('stable unit IDs, request line order, gross', () => {
    const lines = expandCart(cart(['B', 'P', 'C', 2, 150], ['A', 'Q', 'C', 1, 70]));
    expect(lines.map((l) => l.lineId)).toEqual(['B', 'A']);
    expect(lines[0]).toMatchObject({ idx: 0, qty: 2, unitPrice: 150, gross: 300, unitIds: ['B#1', 'B#2'] });
  });
});

describe('item rules', () => {
  test('ITEM_PERCENT: per-unit floor, qty > 1 gives multiplicity', () => {
    const { patterns, ruleStatus } = gen([R.percent('P', { productIds: ['A'] }, 4000)], [['L1', 'A', 'C', 3, 1999], ['L2', 'B', 'C', 1, 500]]);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({
      patternId: 'P|L1x1', needs: [[0, 1]], maxMultiplicity: 3, savingMinor: 799, discountByLine: [[0, 799]], perUnitMax: [[0, 799]],
    });
    expect([...ruleStatus]).toEqual([['P', 'HAS_CANDIDATES']]);
  });

  test('ITEM_FIXED UNIT is capped at the unit price; zero-saving patterns are dropped', () => {
    const { patterns } = gen([R.fixed('F', { categoryIds: ['C'] }, 300)], [['L1', 'A', 'C', 2, 200], ['L2', 'B', 'C', 1, 1000]]);
    expect(patterns.map((p) => [p.patternId, p.savingMinor])).toEqual([['F|L2x1', 300], ['F|L1x1', 200]]);
    expect(gen([R.percent('Z', { productIds: ['A'] }, 0)], [['L1', 'A', 'C', 1, 100]]).patterns).toHaveLength(0);
  });

  test('ITEM_FIXED LINE claims the whole line, caps at gross, splits by unit price', () => {
    const { patterns } = gen([R.fixed('F', { productIds: ['A'] }, 1000, 'LINE')], [['L1', 'A', 'C', 3, 500]]);
    expect(patterns[0]).toMatchObject({ needs: [[0, 3]], maxMultiplicity: 1, savingMinor: 1000, unitDiscounts: [[0, [333, 333, 334]]] });
    const capped = gen([R.fixed('F', { productIds: ['A'] }, 5000, 'LINE')], [['L1', 'A', 'C', 3, 500]]);
    expect(capped.patterns[0].savingMinor).toBe(1500);
  });
});

describe('BUY_X_GET_Y', () => {
  test('CHEAPEST rejects splits that make an expensive unit free', () => {
    const rule = R.bxgy('B', { categoryIds: ['X'], quantity: 1 }, { categoryIds: ['X'], quantity: 1 }, 10000);
    const { patterns } = gen([rule], [['A', 'PA', 'X', 1, 100], ['B', 'PB', 'X', 1, 300]]);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({ needs: [[0, 1], [1, 1]], savingMinor: 100, unitDiscounts: [[0, [100]], [1, [0]]] });
  });

  test('only cheapest eligible get line is selected; multiplicity from need counts', () => {
    const rule = R.bxgy('B', { productIds: ['S'], quantity: 2 }, { productIds: ['C1', 'C2'], quantity: 1 }, 10000);
    const { patterns } = gen([rule], [['L1', 'S', 'X', 4, 1000], ['L2', 'C1', 'Y', 2, 500], ['L3', 'C2', 'Y', 1, 800]]);
    expect(patterns.map((p) => [p.needs, p.savingMinor, p.maxMultiplicity])).toEqual([
      [[[0, 2], [1, 1]], 500, 2],
    ]);
  });

  test('CAP/HAT regression: CAP (500) is free, HAT (1000) is not free, total is 5000', () => {
    const rule = R.bxgy('B2G1', { productIds: ['SHIRT'], quantity: 2 }, { productIds: ['CAP', 'HAT'], quantity: 1 }, 10000);
    const lines = [['L1', 'SHIRT', 'TOP', 2, 2000], ['L2', 'CAP', 'ACC', 1, 500], ['L3', 'HAT', 'ACC', 1, 1000]];
    const { patterns } = gen([rule], lines);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({ needs: [[0, 2], [1, 1]], savingMinor: 500, unitDiscounts: [[0, [0, 0]], [1, [500]]] });

    const res = price([rule], lines);
    expect(res.totalMinor).toBe(5000);
    expect(res.discountMinor).toBe(500);
    expect(res.lines.find((l) => l.lineId === 'L2').netMinor).toBe(0);
    expect(res.lines.find((l) => l.lineId === 'L3').netMinor).toBe(1000);
  });

  test('get.quantity > 1 spanning multiple lines selects strictly cheapest units', () => {
    const rule = R.bxgy('B', { productIds: ['S'], quantity: 2 }, { productIds: ['C1', 'C2', 'C3'], quantity: 2 }, 10000);
    const lines = [['L1', 'S', 'X', 2, 2000], ['L2', 'C1', 'Y', 1, 500], ['L3', 'C2', 'Y', 1, 600], ['L4', 'C3', 'Y', 1, 1000]];
    const { patterns } = gen([rule], lines);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({
      needs: [[0, 2], [1, 1], [2, 1]],
      savingMinor: 1100,
      unitDiscounts: [[0, [0, 0]], [1, [500]], [2, [600]]],
    });
  });

  test('boundary price tie allows either tied item but never a higher-priced item', () => {
    const rule = R.bxgy('B', { productIds: ['S'], quantity: 2 }, { productIds: ['C1', 'C2', 'C3', 'H'], quantity: 2 }, 10000);
    const lines = [
      ['L1', 'S', 'X', 2, 2000],
      ['L2', 'C1', 'Y', 1, 500],
      ['L3', 'C2', 'Y', 1, 700],
      ['L4', 'C3', 'Y', 1, 700],
      ['L5', 'H', 'Y', 1, 1000],
    ];
    const { patterns } = gen([rule], lines);
    expect(patterns).toHaveLength(2);
    expect(patterns.map((p) => p.needs)).toEqual([
      [[0, 2], [1, 1], [2, 1]],
      [[0, 2], [1, 1], [3, 1]],
    ]);
    expect(patterns.every((p) => p.savingMinor === 1200)).toBe(true);
  });

  test('overlapping buy and get selectors never count a unit twice', () => {
    const rule = R.bxgy('B', { categoryIds: ['X'], quantity: 2 }, { categoryIds: ['X'], quantity: 1 }, 10000);
    const { patterns } = gen([rule], [['L1', 'A', 'X', 2, 500], ['L2', 'B', 'X', 1, 1000]]);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({ needs: [[0, 2], [1, 1]], savingMinor: 500 });
  });

  test('no eligible get unit remaining after buy allocation is NOT_APPLICABLE', () => {
    const rule = R.bxgy('B', { productIds: ['S'], quantity: 2 }, { productIds: ['S'], quantity: 1 }, 10000);
    const { patterns, ruleStatus } = gen([rule], [['L1', 'S', 'X', 2, 1000]]);
    expect(patterns).toHaveLength(0);
    expect(ruleStatus.get('B')).toMatchObject({ reason: 'NOT_APPLICABLE' });
  });

  test('multiple BUY_X_GET_Y applications with sufficient quantities', () => {
    const rule = R.bxgy('B', { productIds: ['SHIRT'], quantity: 2 }, { productIds: ['CAP', 'HAT'], quantity: 1 }, 10000);
    const lines = [['L1', 'SHIRT', 'TOP', 4, 2000], ['L2', 'CAP', 'ACC', 2, 500], ['L3', 'HAT', 'ACC', 1, 1000]];
    const res = price([rule], lines);
    expect(res.totalMinor).toBe(8000 + 1000);
    expect(res.discountMinor).toBe(1000);
    expect(res.trace.applied[0].applications).toHaveLength(2);
  });

  test('deterministic across 1,000 repeated runs', () => {
    const rule = R.bxgy('B2G1', { productIds: ['SHIRT'], quantity: 2 }, { productIds: ['CAP', 'HAT'], quantity: 1 }, 10000);
    const lines = [['L1', 'SHIRT', 'TOP', 2, 2000], ['L2', 'CAP', 'ACC', 1, 500], ['L3', 'HAT', 'ACC', 1, 1000]];
    const first = JSON.stringify(normalizeResult(price([rule], lines)));
    for (let i = 0; i < 1000; i++) {
      expect(JSON.stringify(normalizeResult(price([rule], lines)))).toBe(first);
    }
  });

  test('same line as buy and get: buy units come first in claim order', () => {
    const rule = R.bxgy('B', { productIds: ['S'], quantity: 2 }, { productIds: ['S'], quantity: 1 }, 5000);
    const { patterns } = gen([rule], [['L1', 'S', 'X', 3, 1000]]);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({ needs: [[0, 3]], maxMultiplicity: 1, savingMinor: 500, unitDiscounts: [[0, [0, 0, 500]]] });
  });

  test('buy without any get line is NOT_APPLICABLE', () => {
    const rule = R.bxgy('B', { productIds: ['S'], quantity: 1 }, { productIds: ['NONE'], quantity: 1 }, 10000);
    expect(gen([rule], [['L1', 'S', 'X', 1, 100]]).ruleStatus.get('B')).toMatchObject({ reason: 'NOT_APPLICABLE' });
  });
});

describe('BUNDLE_PRICE', () => {
  test('saving = gross - bundle price; need vectors are deduplicated', () => {
    const rule = R.bundle('N', [{ categoryIds: ['X'], quantity: 1 }, { categoryIds: ['X'], quantity: 1 }], 700);
    const { patterns } = gen([rule], [['L1', 'A', 'X', 1, 500], ['L2', 'B', 'X', 1, 500]]);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({ needs: [[0, 1], [1, 1]], savingMinor: 300, unitDiscounts: [[0, [150]], [1, [150]]] });
  });

  test('overlapping slots give distinct unit combinations; non-positive saving is dropped', () => {
    const rule = R.bundle('N', [{ productIds: ['A'], quantity: 1 }, { categoryIds: ['X'], quantity: 1 }], 700);
    const lines = [['L1', 'A', 'X', 2, 500], ['L2', 'B', 'X', 1, 500]];
    expect(gen([rule], lines).patterns.map((p) => p.needs)).toEqual([[[0, 1], [1, 1]], [[0, 2]]]);
    expect(gen([R.bundle('N', rule.conditions.items, 1000)], lines).patterns).toHaveLength(0);
  });
});

describe('ORDER_THRESHOLD', () => {
  test('one pattern; eligibility is left to the leaf; claimsScope = not stackable', () => {
    const rules = [
      R.order('O1', 1000, orderFixed(100), { scope: { categoryIds: ['X'] } }),
      R.order('O2', 1000, orderPct(500), { stackable: true }),
    ];
    const { patterns } = gen(rules, [['L1', 'A', 'X', 1, 10], ['L2', 'B', 'Y', 1, 10]]);
    expect(patterns).toHaveLength(2);
    const o1 = patterns.find((p) => p.ruleId === 'O1');
    expect(o1).toMatchObject({ needs: [], maxMultiplicity: 1, savingMinor: 0, group: null });
    expect(o1.order).toMatchObject({ scopeLineIdx: [0], claimsScope: true, minimum: 1000, basis: 'POST_ITEM_DISCOUNT_SUBTOTAL' });
    expect(patterns.find((p) => p.ruleId === 'O2').order).toMatchObject({ scopeLineIdx: [0, 1], claimsScope: false, discountType: 'PERCENT', basisPoints: 500 });
  });

  test('order rule with a scope matching nothing is omitted', () => {
    const { ruleStatus } = gen([R.order('O', 0, orderFixed(0), { scope: { productIds: ['NONE'] } })], [['L1', 'A', 'X', 1, 10]]);
    expect(ruleStatus.size).toBe(0);
  });
});

describe('pre-filters', () => {
  const nth = (id, n) => {
    const r = R.percent(id, { productIds: ['A'] }, 1000);
    return { ...r, type: 'NTH_VISIT', effectType: 'ITEM_PERCENT', conditions: { ...r.conditions, visit: { nth: n } } };
  };
  const lines = [['L1', 'A', 'C', 1, 1000]];

  test('visit mismatch and null count give VISIT_REQUIREMENT_NOT_MET; match passes', () => {
    expect(gen([nth('V', 3)], lines, { context: { visitsThisMonth: 2 } }).ruleStatus.get('V').reason).toBe('VISIT_REQUIREMENT_NOT_MET');
    expect(gen([nth('V', 3)], lines, { context: { visitsThisMonth: null } }).ruleStatus.get('V').reason).toBe('VISIT_REQUIREMENT_NOT_MET');
    expect(gen([nth('V', 3)], lines, { context: { visitsThisMonth: 3 } }).ruleStatus.get('V')).toBe('HAS_CANDIDATES');
  });

  test('caller exclusions, unavailable rules and date windows', () => {
    const r = R.percent('P', { productIds: ['A'] }, 1000);
    expect(gen([r], lines, { excluded: new Map([['P', 'CUSTOMER_LIMIT_UNAVAILABLE']]) }).ruleStatus.get('P').reason).toBe('CUSTOMER_LIMIT_UNAVAILABLE');
    expect(gen([r], lines, { context: { unavailableRuleIds: ['P'] } }).ruleStatus.get('P').reason).toBe('CUSTOMER_LIMIT_UNAVAILABLE');
    const windowed = { ...r, conditions: { ...r.conditions, validFrom: '2026-12-05T00:00:00Z' } };
    expect(gen([windowed], lines).ruleStatus.get('P').reason).toBe('NOT_APPLICABLE');
    const ended = { ...r, conditions: { ...r.conditions, validTo: '2026-12-04T10:00:00Z' } };
    expect(gen([ended], lines).ruleStatus.get('P').reason).toBe('NOT_APPLICABLE');
    expect(gen([r], lines, { excluded: new Map([['P', 'X']]) }).patterns).toHaveLength(0);
  });

  test('rules matching no cart unit are not in the status map', () => {
    expect(gen([R.percent('P', { productIds: ['ZZ'] }, 1000)], lines).ruleStatus.size).toBe(0);
  });
});

describe('determinism and limits', () => {
  test('sorted by saving desc, priority desc, ruleId; identical on repeat', () => {
    const rules = [
      R.percent('B', { productIds: ['A'] }, 1000, { priority: 5 }),
      R.percent('A', { productIds: ['A'] }, 1000, { priority: 1 }),
      R.percent('C', { productIds: ['A'] }, 2000),
    ];
    const lines = [['L1', 'A', 'C', 2, 1000]];
    const a = gen(rules, lines);
    expect(a.patterns.map((p) => p.ruleId)).toEqual(['C', 'B', 'A']);
    expect(gen(rules, lines)).toEqual(a);
  });

  test('maxCandidates throws ComplexityError', () => {
    const rules = [R.percent('P', { productIds: ['A'] }, 1000)];
    const lines = [['L1', 'A', 'C', 1, 100], ['L2', 'A', 'C', 1, 100], ['L3', 'A', 'C', 1, 100]];
    expect(() => gen(rules, lines, { maxCandidates: 2 })).toThrow(ComplexityError);
    expect(gen(rules, lines, { maxCandidates: LIMITS.MAX_CANDIDATES }).patterns).toHaveLength(3);
  });

  test('raw split enumeration is also capped', () => {
    const rule = R.bxgy('B', { categoryIds: ['X'], quantity: 3 }, { categoryIds: ['X'], quantity: 3 }, 10000);
    const lines = Array.from({ length: 12 }, (_, i) => [`L${i}`, `P${i}`, 'X', 5, 100]);
    expect(() => gen([rule], lines, { maxCandidates: 10 })).toThrow(ComplexityError);
  });

  test('generator modules do not import the database', () => {
    for (const f of ['candidate-generator.js', 'rule-compiler.js', 'optimizer.js', 'pricing-engine.js', 'trace-builder.js']) {
      expect(fs.readFileSync(new URL(`../../src/services/pricing/${f}`, import.meta.url), 'utf8')).not.toMatch(/from 'pg'|db\/|Date\.now|new Date\(\)/);
    }
  });
});
