// Pure pricing-pipeline profiler (30 lines, 500 rules, 5000 products, 300 carts).
// Usage: node harness/profile-quote.mjs
import { generateCarts, generateRules, PRODUCTS } from './generate-carts.js';
import { validateRuleSet } from '../src/services/pricing/rule-validator.js';
import { compileRuleSet } from '../src/services/pricing/rule-compiler.js';
import { expandCart, generateCandidates } from '../src/services/pricing/candidate-generator.js';
import { optimize, materialize } from '../src/services/pricing/optimizer.js';
import { buildTrace } from '../src/services/pricing/trace-builder.js';
import { priceCart } from '../src/services/pricing/pricing-engine.js';

const rules = validateRuleSet(generateRules({ seed: 1, count: 500, products: PRODUCTS })).rules;
const compiled = compileRuleSet({ ruleSetId: 'rs-prof', version: 1, contentHash: 'h1', rules });
const carts = generateCarts({ seed: 1, count: 300, lines: 30, products: PRODUCTS });
const context = { asOf: '2026-12-04T10:00:00.000Z', visitsThisMonth: null, unavailableRuleIds: [] };
const limits = { MAX_CANDIDATES: 5000, MAX_SEARCH_NODES: 1_000_000 };

for (let i = 0; i < 30; i++) priceCart({ compiled, cart: carts[i], context, limits, currency: 'INR' });

const tTotal = [];
const tGen = [];
const tOpt = [];
const tTrace = [];
let maxNodes = 0;

for (const cart of carts) {
  const s0 = process.hrtime.bigint();
  const lines = expandCart(cart);
  const s1 = process.hrtime.bigint();
  const { patterns, ruleStatus, notApplicableCount } = generateCandidates(compiled, lines, context, { maxCandidates: limits.MAX_CANDIDATES });
  const s2 = process.hrtime.bigint();
  const solution = optimize(patterns, lines, { maxNodes: limits.MAX_SEARCH_NODES });
  const s3 = process.hrtime.bigint();
  const applications = materialize(solution, patterns, lines);
  const trace = buildTrace({ compiled, patterns, ruleStatus, notApplicableCount, solution, applications, lines });
  const s4 = process.hrtime.bigint();
  void trace;
  tGen.push(Number(s2 - s1) / 1e6);
  tOpt.push(Number(s3 - s2) / 1e6);
  tTrace.push(Number(s4 - s3) / 1e6);
  tTotal.push(Number(s4 - s0) / 1e6);
  if (solution.stats.nodes > maxNodes) maxNodes = solution.stats.nodes;
}

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)].toFixed(3));
};

console.log(JSON.stringify({
  carts: carts.length,
  maxNodes,
  totalMs: { p50: pct(tTotal, 50), p95: pct(tTotal, 95), p99: pct(tTotal, 99), max: pct(tTotal, 100) },
  genMs: { p50: pct(tGen, 50), p95: pct(tGen, 95), p99: pct(tGen, 99) },
  optMs: { p50: pct(tOpt, 50), p95: pct(tOpt, 95), p99: pct(tOpt, 99) },
  traceMs: { p50: pct(tTrace, 50), p95: pct(tTrace, 95), p99: pct(tTrace, 99) },
}, null, 2));
