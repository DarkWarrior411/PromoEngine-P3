// Wires the pure pipeline: expand -> candidates -> optimize -> materialize -> allocate -> trace.
import { canonicalize } from '../../utils/canonical-json.js';
import { expandCart, generateCandidates } from './candidate-generator.js';
import { materialize, optimize } from './optimizer.js';
import { evaluateOrder } from './order-basis.js';
import { allocateLargestRemainder } from './discount-allocator.js';
import { buildTrace } from './trace-builder.js';

/**
 * @param limits { MAX_CANDIDATES, MAX_SEARCH_NODES } (same keys as config)
 * @throws ComplexityError
 */
export function priceCart({ compiled, cart, context, excluded = new Map(), limits, currency }) {
  const lines = expandCart(cart);
  const { patterns, ruleStatus, notApplicableCount } = generateCandidates(compiled, lines, context, { excluded, maxCandidates: limits.MAX_CANDIDATES });
  const solution = optimize(patterns, lines, { maxNodes: limits.MAX_SEARCH_NODES });
  const applications = materialize(solution, patterns, lines);

  const unitItem = new Map();
  for (const a of applications) for (const [u, d] of a.discounts) unitItem.set(u, (unitItem.get(u) ?? 0) + d);
  const lineItem = lines.map((l) => l.unitIds.reduce((s, u) => s + (unitItem.get(u) ?? 0), 0));

  // Order discount: split across scope lines by net, then across each line's units by net.
  const unitOrder = new Map();
  if (solution.orderPatternIdx !== null) {
    const p = patterns[solution.orderPatternIdx];
    const ev = evaluateOrder(p, lines.map((l) => l.gross), lineItem);
    const scope = p.order.scopeLineIdx;
    const shares = allocateLargestRemainder(ev.discountMinor, scope.map((i) => lines[i].gross - lineItem[i]));
    scope.forEach((i, s) => {
      const nets = lines[i].unitIds.map((u) => lines[i].unitPrice - (unitItem.get(u) ?? 0));
      allocateLargestRemainder(shares[s], nets).forEach((d, j) => unitOrder.set(lines[i].unitIds[j], d));
    });
  }

  const outLines = lines.map((l, i) => {
    const units = l.unitIds.map((unitId) => {
      const itemDiscountMinor = unitItem.get(unitId) ?? 0;
      const orderDiscountMinor = unitOrder.get(unitId) ?? 0;
      return { unitId, grossMinor: l.unitPrice, itemDiscountMinor, orderDiscountMinor, netMinor: l.unitPrice - itemDiscountMinor - orderDiscountMinor };
    });
    const orderDiscountMinor = units.reduce((s, u) => s + u.orderDiscountMinor, 0);
    return {
      lineId: l.lineId, unitIds: l.unitIds, grossMinor: l.gross, itemDiscountMinor: lineItem[i], orderDiscountMinor,
      discountMinor: lineItem[i] + orderDiscountMinor, netMinor: l.gross - lineItem[i] - orderDiscountMinor, units,
    };
  });

  const trace = buildTrace({ compiled, patterns, ruleStatus, notApplicableCount, solution, applications, lines });
  const subtotalMinor = lines.reduce((s, l) => s + l.gross, 0);
  const discountMinor = solution.itemSavingMinor + solution.orderDiscountMinor;
  const result = {
    ruleSetId: compiled.ruleSetId, ruleSetVersion: compiled.version, contentHash: compiled.contentHash, currency,
    subtotalMinor, discountMinor, totalMinor: subtotalMinor - discountMinor, lines: outLines,
    trace: { ruleSetVersion: compiled.version, contentHash: compiled.contentHash, ...trace },
    stats: solution.stats,
  };
  selfCheck(result, solution);
  return result;
}

// Cheap invariants; a failure is a bug, so throw.
function selfCheck(r, solution) {
  const fail = (m) => { throw new Error(`Pricing invariant failed: ${m}`); };
  const lineSum = (f) => r.lines.reduce((s, l) => s + l[f], 0);
  if (r.totalMinor !== solution.totalMinor) fail('total differs from optimizer');
  if (lineSum('netMinor') !== r.totalMinor) fail('line nets do not sum to total');
  if (lineSum('discountMinor') !== r.discountMinor) fail('line discounts do not sum to discount');
  if (lineSum('orderDiscountMinor') !== solution.orderDiscountMinor) fail('order allocation is not exact');
  if (r.trace.applied.reduce((s, a) => s + a.savingMinor, 0) !== r.discountMinor) fail('trace savings differ from discount');
  if (r.lines.some((l) => l.netMinor < 0 || l.units.some((u) => u.netMinor < 0))) fail('negative net');
}

/** Drops `stats` and fixes key order, so replay compares are exact. */
export function normalizeResult(result) {
  return JSON.parse(canonicalize({ ...result, stats: undefined })); // canonicalize skips undefined keys
}
