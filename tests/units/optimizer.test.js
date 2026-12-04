import { expandCart, generateCandidates } from '../../src/services/pricing/candidate-generator.js';
import { compareSolutions, materialize, optimize } from '../../src/services/pricing/optimizer.js';
import { ComplexityError } from '../../src/utils/errors.js';
import { oracle } from '../../harness/oracle.js';
import { greedy } from '../../harness/greedy-baseline.js';
import { CTX, R, cart, compile, orderFixed, orderPct } from './helpers.js';

function build(raw, lineSpecs) {
  const lines = expandCart(cart(...lineSpecs));
  const { patterns } = generateCandidates(compile(raw), lines, CTX, { maxCandidates: 5000 });
  return { lines, patterns };
}
const run = (raw, specs, maxNodes = 2_000_000) => {
  const { lines, patterns } = build(raw, specs);
  return { lines, patterns, sol: optimize(patterns, lines, { maxNodes }) };
};
const ruleIds = (sol, patterns) => [...sol.picks.map((p) => patterns[p.patternIdx].ruleId), ...(sol.orderPatternIdx === null ? [] : [patterns[sol.orderPatternIdx].ruleId])].sort();

const G01_RULES = [
  R.bxgy('B2G1', { productIds: ['SHIRT'], quantity: 2 }, { productIds: ['CAP'], quantity: 1 }, 10000),
  R.percent('SHIRT40', { productIds: ['SHIRT'] }, 4000),
];
const G01_CART = [['L1', 'SHIRT', 'APPAREL', 2, 2000], ['L2', 'CAP', 'ACC', 1, 1000]];

describe('optimizer', () => {
  test('G01: optimum 3400, greedy 4000', () => {
    const { sol, patterns, lines } = run(G01_RULES, G01_CART);
    expect(sol.totalMinor).toBe(3400);
    expect(ruleIds(sol, patterns)).toEqual(['SHIRT40']);
    expect(greedy(patterns, lines).totalMinor).toBe(4000);
    expect(oracle(patterns, lines).totalMinor).toBe(3400);
    expect(sol.stats).toMatchObject({ candidates: 2 });
    expect(sol.stats.nodes).toBeGreaterThan(0);
  });

  test('multiplicity: repeated applications on a quantity line', () => {
    const { sol } = run([R.percent('P', { productIds: ['A'] }, 1000)], [['L1', 'A', 'C', 5, 1000]]);
    expect(sol.picks).toEqual([{ patternIdx: 0, multiplicity: 5 }]);
    expect(sol.totalMinor).toBe(4500);
  });

  test('exclusivity group: only the best rule of a group is selected', () => {
    const rules = [
      R.percent('A', { productIds: ['P1'] }, 2000, { exclusivityGroup: 'G' }),
      R.percent('B', { productIds: ['P2'] }, 2000, { exclusivityGroup: 'G' }),
    ];
    const { sol, patterns } = run(rules, [['L1', 'P1', 'C', 1, 1000], ['L2', 'P2', 'C', 1, 1500]]);
    expect(ruleIds(sol, patterns)).toEqual(['B']);
    expect(sol.totalMinor).toBe(2500 - 300);
  });

  test('same rule may use several patterns inside its group', () => {
    const rule = R.percent('A', { categoryIds: ['C'] }, 1000, { exclusivityGroup: 'G' });
    const { sol } = run([rule], [['L1', 'P1', 'C', 1, 1000], ['L2', 'P2', 'C', 1, 1000]]);
    expect(sol.totalMinor).toBe(1800);
  });

  test('unit conflict: two item rules cannot discount the same unit', () => {
    const rules = [R.percent('A', { productIds: ['P'] }, 3000), R.percent('B', { productIds: ['P'] }, 2000)];
    const { sol } = run(rules, [['L1', 'P', 'C', 1, 1000]]);
    expect(sol.totalMinor).toBe(700);
    expect(sol.picks).toHaveLength(1);
  });

  test('non-stackable order rule claims its scope; stackable one combines with items', () => {
    const item = R.percent('I', { productIds: ['P'] }, 1000);
    const specs = [['L1', 'P', 'C', 1, 1000]];
    // Item saves 100; order 150 needs all units free, so it replaces the item rule.
    const blocked = run([item, R.order('O', 500, orderFixed(150))], specs);
    expect(blocked.sol.totalMinor).toBe(850);
    expect(ruleIds(blocked.sol, blocked.patterns)).toEqual(['O']);
    const stack = run([item, R.order('O', 500, orderFixed(150), { stackable: true })], specs);
    expect(stack.sol.totalMinor).toBe(750);
    expect(ruleIds(stack.sol, stack.patterns)).toEqual(['I', 'O']);
  });

  test('at most one order rule is selected', () => {
    const rules = [R.order('O1', 0, orderFixed(0)), R.order('O2', 100, orderPct(1000), { stackable: true }), R.order('O3', 100, orderPct(2000), { stackable: true })];
    const { sol, patterns } = run(rules, [['L1', 'P', 'C', 1, 1000]]);
    expect(ruleIds(sol, patterns)).toEqual(['O3']);
    expect(sol.totalMinor).toBe(800);
  });

  test('order basis interaction (G06 shape): bigger item discount breaks the threshold', () => {
    const rules = [
      R.percent('ITEM', { productIds: ['P'] }, 2000),
      R.order('ORD', 4000, orderFixed(500), { stackable: true }),
    ];
    const specs = [['L1', 'P', 'C', 1, 3000], ['L2', 'Q', 'C', 1, 2000]];
    const { sol, patterns, lines } = run(rules, specs);
    // ITEM saves 600 but leaves net 4400 >= 4000, so both apply: 5000-600-500.
    expect(sol.totalMinor).toBe(3900);
    const tight = run([rules[0], R.order('ORD', 4500, orderFixed(500), { stackable: true })], specs);
    // Item first leaves 4400 < 4500: best is order alone (4500) or item alone (4400).
    expect(tight.sol.totalMinor).toBe(4400);
    expect(greedy(patterns, lines).totalMinor).toBe(3900);
  });

  test('strict prune: an equal-saving solution with higher priority still wins', () => {
    const rules = [
      R.bundle('B1', [{ productIds: ['P1'], quantity: 1 }, { productIds: ['P2'], quantity: 1 }], 900, { priority: 1 }),
      R.percent('B2', { productIds: ['P1'] }, 1000, { priority: 9 }),
      R.percent('B3', { productIds: ['P2'] }, 1000, { priority: 9 }),
    ];
    const { sol, patterns } = run(rules, [['L1', 'P1', 'C', 1, 600], ['L2', 'P2', 'C', 1, 400]]);
    expect(sol.totalMinor).toBe(900);
    expect(ruleIds(sol, patterns)).toEqual(['B2', 'B3']);
  });

  test('ties: equal totals resolve deterministically (a longer rule list wins); result stable over 1000 runs', () => {
    const rules = [R.percent('Z', { productIds: ['P'] }, 1000), R.percent('A', { productIds: ['P'] }, 1000)];
    const { lines, patterns } = build(rules, [['L1', 'P', 'C', 2, 1000]]);
    const run1 = () => JSON.stringify({ ...optimize(patterns, lines, { maxNodes: 1e6 }), stats: 0 }); // elapsedMs varies
    const first = run1();
    for (let i = 0; i < 1000; i++) expect(run1()).toBe(first);
    expect(ruleIds(JSON.parse(first), patterns)).toEqual(['A', 'Z']);
  });

  test('node limit throws ComplexityError instead of a partial answer', () => {
    const rules = Array.from({ length: 8 }, (_, i) => R.percent(`R${i}`, { productIds: ['P'] }, 100 + i));
    expect(() => run(rules, [['L1', 'P', 'C', 6, 1000]], 3)).toThrow(ComplexityError);
  });

  test('materialize: lowest free units, buy before get, deterministic application IDs', () => {
    const { sol, patterns, lines } = run(G01_RULES.slice(0, 1), [['L1', 'SHIRT', 'A', 4, 2000], ['L2', 'CAP', 'B', 2, 1000]]);
    const apps = materialize(sol, patterns, lines);
    expect(apps.map((a) => a.applicationId)).toEqual([
      'B2G1:L1#1,L1#2,L2#1',
      'B2G1:L1#3,L1#4,L2#2',
    ]);
    expect(apps[0].discounts).toEqual([['L1#1', 0], ['L1#2', 0], ['L2#1', 1000]]);
  });

  test('compareSolutions is transitive: the A/B/C cycle from the review is ordered, and a fuzz finds no violation', () => {
    const P = [['m', 5], ['a', 1], ['n', 5], ['b', 1], ['c', 2]].map(([ruleId, priority]) => ({ ruleId, priority, patternId: ruleId, unitDiscounts: [] }));
    const S = (...ix) => ({ totalMinor: 100, orderPatternIdx: null, picks: ix.map((patternIdx) => ({ patternIdx, multiplicity: 1 })) });
    const cmp = (a, b) => Math.sign(compareSolutions(a, b, P, []));
    expect([cmp(S(0, 1), S(2, 3)), cmp(S(2, 3), S(0, 4)), cmp(S(0, 4), S(0, 1))]).not.toEqual([-1, -1, -1]);
    let seed = 42;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const pats = Array.from({ length: 6 }, (_, i) => ({ ruleId: `r${i}`, priority: rnd(3), patternId: `r${i}`, unitDiscounts: [] }));
    const sols = Array.from({ length: 40 }, () => S(...pats.map((_, i) => i).filter(() => rnd(2))));
    let bad = 0;
    for (const a of sols) for (const b of sols) for (const c of sols) {
      if (compareSolutions(a, b, pats, []) <= 0 && compareSolutions(b, c, pats, []) <= 0 && compareSolutions(a, c, pats, []) > 0) bad++;
    }
    expect(bad).toBe(0);
  });

  test('ties: identical rules do not blow up the search', () => {
    const rules = ['A', 'B', 'C', 'D'].map((id) => R.fixed(id, { productIds: ['P'] }, 100));
    const { sol } = run(rules, [['L1', 'P', 'C', 300, 1000]], 20000);
    expect(sol.totalMinor).toBe(300000 - 30000);
  });

  test('ties: twin-rule trimming agrees with the oracle', () => {
    const rules = [R.fixed('B', { productIds: ['P'] }, 100, 'UNIT', { priority: 2 }), R.fixed('A', { productIds: ['P'] }, 100), R.fixed('C', { productIds: ['P'] }, 100)];
    for (const qty of [1, 2, 3, 4, 5]) {
      const { lines, patterns, sol } = run(rules, [['L1', 'P', 'C', qty, 1000]]);
      const want = oracle(patterns, lines);
      expect(JSON.stringify(sol.picks)).toBe(JSON.stringify(want.picks));
    }
  });

  test('compareSolutions: more rules wins on a prefix, then lower total first', () => {
    const rules = [R.percent('A', { productIds: ['P'] }, 0 + 1000), R.percent('B', { productIds: ['Q'] }, 1000)];
    const { patterns, lines } = build(rules, [['L1', 'P', 'C', 1, 1000], ['L2', 'Q', 'C', 1, 1000]]);
    const mk = (idx, total) => ({ picks: idx.map((patternIdx) => ({ patternIdx, multiplicity: 1 })), orderPatternIdx: null, totalMinor: total });
    expect(compareSolutions(mk([0, 1], 5), mk([0], 5), patterns, lines)).toBeLessThan(0);
    expect(compareSolutions(mk([0], 4), mk([0, 1], 5), patterns, lines)).toBeLessThan(0);
  });
});

// Seeded random carts: B&B must agree with the exhaustive oracle, including tie-breaks.
describe('optimizer vs oracle', () => {
  test('500 seeded random small carts agree on solution and total', () => {
    let seed = 987654321;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const pick = (a) => a[rnd(a.length)];
    const PRODUCTS = ['P1', 'P2', 'P3'];
    const CATS = ['C1', 'C2'];
    const sel = () => (rnd(2) ? { productIds: [pick(PRODUCTS)] } : { categoryIds: [pick(CATS)] });
    const slot = () => ({ ...sel(), quantity: 1 + rnd(2) });
    let tested = 0;
    let greedyWorse = 0;
    for (let t = 0; t < 500; t++) {
      const specs = Array.from({ length: 1 + rnd(4) }, (_, i) => [`L${i}`, pick(PRODUCTS), pick(CATS), 1 + rnd(3), 100 * (1 + rnd(5))]);
      const raw = Array.from({ length: 1 + rnd(6) }, (_, i) => {
        const o = { priority: rnd(3), exclusivityGroup: rnd(4) === 0 ? 'G' : null };
        const id = `R${i}`;
        switch (rnd(5)) {
          case 0: return R.percent(id, sel(), 500 * (1 + rnd(8)), o);
          case 1: return R.fixed(id, sel(), 50 * (1 + rnd(6)), rnd(2) ? 'UNIT' : 'LINE', o);
          case 2: return R.bxgy(id, slot(), slot(), pick([5000, 10000]), o);
          case 3: return R.bundle(id, [slot(), slot()], 100 * (1 + rnd(6)), o);
          default: {
            const stackable = rnd(2) === 0;
            const min = 100 * rnd(10);
            return R.order(id, min, rnd(2) ? orderFixed(Math.min(min, 50 * rnd(4))) : orderPct(500 * rnd(6)), {
              ...o, stackable, basis: pick(['POST_ITEM_DISCOUNT_SUBTOTAL', 'ORIGINAL_SUBTOTAL']), ...(rnd(3) === 0 && { scope: sel() }),
            });
          }
        }
      });
      let built;
      try {
        built = build(raw, specs);
      } catch (e) {
        if (e instanceof ComplexityError) continue;
        throw e;
      }
      const { lines, patterns } = built;
      const space = patterns.filter((p) => !p.order).reduce((s, p) => s * (p.maxMultiplicity + 1), 1);
      if (space > 40000) continue;
      tested++;
      const got = optimize(patterns, lines, { maxNodes: 5_000_000 });
      const want = oracle(patterns, lines);
      expect(got.totalMinor).toBe(want.totalMinor);
      const shape = (s) => JSON.stringify({ picks: s.picks, o: s.orderPatternIdx });
      expect(shape(got)).toBe(shape(want));
      if (greedy(patterns, lines).totalMinor > got.totalMinor) greedyWorse++;
    }
    expect(tested).toBeGreaterThan(400);
    expect(greedyWorse).toBeGreaterThan(0);
  });
});
