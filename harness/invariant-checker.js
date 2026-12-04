// Pure invariant checks (spec 13.2) and the golden-case evaluator. Never imported by src/.
import { validateRuleSet } from '../src/services/pricing/rule-validator.js';
import { compileRuleSet } from '../src/services/pricing/rule-compiler.js';
import { expandCart, generateCandidates } from '../src/services/pricing/candidate-generator.js';
import { normalizeResult, priceCart } from '../src/services/pricing/pricing-engine.js';
import { oracle } from './oracle.js';
import { greedy } from './greedy-baseline.js';

const LIMITS = { MAX_CANDIDATES: 5000, MAX_SEARCH_NODES: 2_000_000 };
const isSorted = (a) => a.every((x, i) => i === 0 || a[i - 1] <= x);

export function compileRaw(rawRules) {
  const res = validateRuleSet(rawRules);
  if (!res.ok) throw new Error(`Invalid rules: ${JSON.stringify(res.errors)}`);
  return { rules: res.rules, compiled: compileRuleSet({ ruleSetId: 'golden', version: 1, contentHash: 'golden', rules: res.rules }) };
}

/** @returns {string[]} violated invariants; empty means all hold */
export function checkResult(result, { rules, cart }) {
  const bad = [];
  const rule = new Map(rules.map((r) => [r.id, r]));
  const sum = (xs) => xs.reduce((s, x) => s + x, 0);
  if (result.totalMinor !== result.subtotalMinor - result.discountMinor) bad.push('total != subtotal - discount');
  if (result.discountMinor < 0 || result.discountMinor > result.subtotalMinor) bad.push('discount outside 0..subtotal');
  if (result.lines.some((l) => l.netMinor < 0 || l.units.some((u) => u.netMinor < 0))) bad.push('negative net');
  if (sum(result.lines.map((l) => l.netMinor)) !== result.totalMinor) bad.push('line nets do not sum to total');
  if (result.lines.length !== cart.lines.length) bad.push('line count differs from cart');
  result.lines.forEach((l) => {
    if (sum(l.units.map((u) => u.netMinor)) !== l.netMinor) bad.push(`unit nets differ from line ${l.lineId}`);
    if (sum(l.units.map((u) => u.orderDiscountMinor)) !== l.orderDiscountMinor) bad.push(`unit order discounts differ from line ${l.lineId}`);
  });

  const applied = result.trace.applied;
  const orderSaving = sum(applied.filter((a) => rule.get(a.rule).effectType === 'ORDER_THRESHOLD').map((a) => a.savingMinor));
  if (sum(result.lines.map((l) => l.orderDiscountMinor)) !== orderSaving) bad.push('order allocation differs from order discount');
  if (sum(applied.map((a) => a.savingMinor)) !== result.discountMinor) bad.push('trace savings differ from discount');

  // No unit claimed twice by non-stackable applications; one applied rule per exclusivity group.
  const claimed = new Set();
  for (const a of applied.filter((x) => !rule.get(x.rule).stackable)) {
    for (const app of a.applications) {
      for (const u of app.slice(app.indexOf(':') + 1).split(',')) {
        if (claimed.has(u)) bad.push(`unit ${u} claimed twice`);
        claimed.add(u);
      }
    }
  }
  const groups = applied.map((a) => rule.get(a.rule).exclusivityGroup).filter((g) => g !== null);
  if (new Set(groups).size !== groups.length) bad.push('two applied rules share an exclusivity group');

  const ruleIds = (xs) => xs.map((x) => x.rule);
  if (!isSorted(ruleIds(applied)) || !isSorted(ruleIds(result.trace.rejected))) bad.push('trace not sorted by rule');
  if (applied.some((a) => !isSorted(a.units) || !isSorted(a.applications))) bad.push('applied units or applications not sorted');
  return bad;
}

/** Run one golden case through the engine, oracle and greedy baseline. */
export function evaluateCase(c) {
  const failures = [];
  const { rules, compiled } = compileRaw(c.rules);
  const run = () => priceCart({ compiled, cart: c.cart, context: c.context, limits: LIMITS, currency: 'INR' });
  const result = run();
  failures.push(...checkResult(result, { rules, cart: c.cart }));

  const lines = expandCart(c.cart);
  const { patterns } = generateCandidates(compiled, lines, c.context, { maxCandidates: LIMITS.MAX_CANDIDATES });
  const oracleTotal = oracle(patterns, lines).totalMinor;
  const greedyTotal = greedy(patterns, lines).totalMinor;

  if (result.totalMinor !== c.expectedTotalMinor) failures.push(`total ${result.totalMinor} != expected ${c.expectedTotalMinor}`);
  if (oracleTotal !== result.totalMinor) failures.push(`oracle total ${oracleTotal} != optimizer ${result.totalMinor}`);
  const got = result.trace.applied.map((a) => a.rule);
  if (JSON.stringify(got) !== JSON.stringify([...c.expectedAppliedRuleIds].sort())) failures.push(`applied ${got} != expected ${c.expectedAppliedRuleIds}`);
  for (const [id, reason] of Object.entries(c.expectedRejected ?? {})) {
    const r = result.trace.rejected.find((x) => x.rule === id);
    if (r?.reason !== reason) failures.push(`rejected ${id}: ${r?.reason} != ${reason}`);
  }
  const isGreedyFailure = greedyTotal > result.totalMinor;
  if (isGreedyFailure !== c.greedyFailure) failures.push(`greedyFailure flag ${c.greedyFailure} but greedy ${greedyTotal} vs optimizer ${result.totalMinor}`);
  // Same cart and rules must give an identical normalized result.
  const first = JSON.stringify(normalizeResult(result));
  for (let i = 0; i < 10; i++) if (JSON.stringify(normalizeResult(run())) !== first) failures.push('result not deterministic');

  return { id: c.id, pass: failures.length === 0, failures, total: result.totalMinor, greedyTotal, oracleTotal, nodes: result.stats.nodes };
}
