// Exact branch and bound over count patterns (plan 2.2). Never returns a partial best.
import { cmpArrays, cmpStr, sortBy } from '../../utils/stable-sort.js';
import { ComplexityError } from '../../utils/errors.js';
import { evaluateOrder } from './order-basis.js';

/** Distinct selected rules as [{id, priority}] sorted by priority desc, id asc. */
function ruleList(sol, patterns) {
  const m = new Map();
  for (const { patternIdx } of sol.picks) m.set(patterns[patternIdx].ruleId, patterns[patternIdx].priority);
  if (sol.orderPatternIdx !== null) m.set(patterns[sol.orderPatternIdx].ruleId, patterns[sol.orderPatternIdx].priority);
  return [...m].map(([id, priority]) => ({ id, priority })).sort((a, b) => b.priority - a.priority || cmpStr(a.id, b.id));
}

/** Spec 5.5 / plan 2.3. Negative result means `a` is better. */
export function compareSolutions(a, b, patterns, lines) {
  if (a.totalMinor !== b.totalMinor) return a.totalMinor - b.totalMinor;
  const ra = ruleList(a, patterns);
  const rb = ruleList(b, patterns);
  const n = Math.min(ra.length, rb.length);
  // Compare priority sequences only (transitive); rule IDs come after.
  for (let j = 0; j < n; j++) if (ra[j].priority !== rb[j].priority) return rb[j].priority - ra[j].priority;
  if (ra.length !== rb.length) return rb.length - ra.length;
  const c = cmpArrays(ra.map((r) => r.id).sort(cmpStr), rb.map((r) => r.id).sort(cmpStr));
  if (c !== 0) return c;
  const ids = (s) => materialize(s, patterns, lines).map((x) => x.applicationId).sort(cmpStr);
  const c4 = cmpArrays(ids(a), ids(b));
  if (c4 !== 0) return c4;
  // Same claimed units can come from different patterns (BxGy variants); order by pattern ID so the result is total.
  const pids = (s) => [...s.picks.map((p) => `${patterns[p.patternIdx].patternId}x${p.multiplicity}`),
    ...(s.orderPatternIdx === null ? [] : [patterns[s.orderPatternIdx].patternId])].sort(cmpStr);
  return cmpArrays(pids(a), pids(b));
}

/**
 * @returns {{picks: {patternIdx: number, multiplicity: number}[], orderPatternIdx: number|null,
 *   itemSavingMinor: number, orderDiscountMinor: number, totalMinor: number, stats: object}}
 * @throws ComplexityError when the node limit is hit
 */
export function optimize(patterns, lines, { maxNodes }) {
  const L = lines.length;
  const n = patterns.length;
  const lineGross = lines.map((l) => l.gross);
  const subtotal = lineGross.reduce((s, g) => s + g, 0);
  const free = lines.map((l) => l.qty);
  const itemDisc = new Array(L).fill(0);
  const owner = new Map(); // exclusivity group -> ruleId
  const stack = [];
  let orderIdx = null;
  let itemSaving = 0;
  let nodes = 0;
  let pruned = 0;
  let best = null;
  let bestSaving = -1;
  const t0 = performance.now();
  const bestWith = new Map(); // ruleId -> best saving over leaves containing it (for the trace)

  // Interchangeable patterns (same needs and discounts, no group) would make ties explode.
  // Each such pattern tries only: all, all minus one unit per later twin, one, none.
  const key = (p) => (p.order || p.group !== null ? null : JSON.stringify([p.needs, p.discountByLine]));
  const twinsAfter = patterns.map((p, k) => (key(p) === null ? 0 : patterns.filter((q, j) => j > k && key(q) === key(p)).length));

  // suffixPerUnit[k][i]: max per-unit discount on line i over item patterns k..n-1.
  const suffixPerUnit = new Array(n + 1);
  suffixPerUnit[n] = new Array(L).fill(0);
  const orderMax = new Array(n).fill(0); // optimistic order discount per order pattern
  const zeros = new Array(L).fill(0);
  for (let k = n - 1; k >= 0; k--) {
    const s = suffixPerUnit[k + 1].slice();
    for (const [i, v] of patterns[k].perUnitMax) if (v > s[i]) s[i] = v;
    suffixPerUnit[k] = s;
    if (patterns[k].order) orderMax[k] = evaluateOrder(patterns[k], lineGross, zeros).discountMinor;
  }

  // Best order discount still possible from patterns k..: scope-claiming rules need untouched scope lines.
  const orderByMax = patterns.map((_, k) => k).filter((k) => patterns[k].order).sort((a, b) => orderMax[b] - orderMax[a]);
  function orderBound(k) {
    if (orderIdx !== null) return orderMax[orderIdx];
    for (const j of orderByMax) {
      if (j < k) continue;
      const o = patterns[j].order;
      if (!o.claimsScope || o.scopeLineIdx.every((i) => free[i] === lines[i].qty)) return orderMax[j];
    }
    return 0;
  }

  function maxMultiplicity(k) {
    const p = patterns[k];
    if (p.group !== null && owner.has(p.group) && owner.get(p.group) !== p.ruleId) return 0;
    if (p.order) {
      if (orderIdx !== null) return 0;
      if (p.order.claimsScope && p.order.scopeLineIdx.some((i) => free[i] !== lines[i].qty)) return 0;
      return 1;
    }
    let m = p.maxMultiplicity;
    for (const [i, c] of p.needs) m = Math.min(m, Math.floor(free[i] / c));
    return m;
  }
  function apply(k, m, sign) {
    const p = patterns[k];
    for (const [i, c] of p.needs) free[i] -= sign * c * m;
    for (const [i, d] of p.discountByLine) itemDisc[i] += sign * d * m;
    itemSaving += sign * p.savingMinor * m;
    if (p.order?.claimsScope) for (const i of p.order.scopeLineIdx) free[i] = sign > 0 ? 0 : lines[i].qty;
  }

  function leaf() {
    let orderDiscount = 0;
    if (orderIdx !== null) {
      const ev = evaluateOrder(patterns[orderIdx], lineGross, itemDisc);
      if (!ev.eligible || ev.discountMinor === 0) return; // the same picks without it are searched on their own branch
      orderDiscount = ev.discountMinor;
    }
    const saving = itemSaving + orderDiscount;
    for (const [k] of stack) bestWith.set(patterns[k].ruleId, Math.max(bestWith.get(patterns[k].ruleId) ?? 0, saving));
    if (orderIdx !== null) bestWith.set(patterns[orderIdx].ruleId, Math.max(bestWith.get(patterns[orderIdx].ruleId) ?? 0, saving));
    if (saving < bestSaving) return;
    const cand = {
      picks: stack.map(([patternIdx, multiplicity]) => ({ patternIdx, multiplicity })),
      orderPatternIdx: orderIdx, itemSavingMinor: itemSaving, orderDiscountMinor: orderDiscount, totalMinor: subtotal - saving,
    };
    if (saving > bestSaving || compareSolutions(cand, best, patterns, lines) < 0) {
      best = cand;
      bestSaving = saving;
    }
  }

  function search(from) {
    if (++nodes > maxNodes) throw new ComplexityError('Search node limit exceeded; cart cannot be priced exactly');
    let k = from;
    let mMax = 0;
    while (k < n && (mMax = maxMultiplicity(k)) === 0) k++; // such a pattern stays infeasible deeper in this subtree
    if (k === n) return leaf();
    const orderUb = orderBound(k);
    let bound = itemSaving + orderUb;
    for (let i = 0; i < L; i++) bound += free[i] * suffixPerUnit[k][i];
    if (bound < bestSaving) { // strict: equal totals must still be explored for tie-breaks
      pruned++;
      return;
    }
    const p = patterns[k];
    const opts = twinsAfter[k] > 0 ? [...new Set([mMax, mMax - twinsAfter[k], 1, 0])].filter((m) => m >= 0 && m <= mMax) : null;
    for (let m = mMax; m >= 0; m--) {
      if (opts && !opts.includes(m)) continue;
      if (m === 0) {
        search(k + 1);
        break;
      }
      const setOwner = p.group !== null && !owner.has(p.group);
      if (setOwner) owner.set(p.group, p.ruleId);
      if (p.order) orderIdx = k;
      apply(k, m, 1);
      if (!p.order) stack.push([k, m]); // the order pattern is reported via orderPatternIdx
      search(k + 1);
      if (!p.order) stack.pop();
      apply(k, m, -1);
      if (p.order) orderIdx = null;
      if (setOwner) owner.delete(p.group);
    }
  }

  search(0);
  return { ...best, bestSavingByRule: bestWith, stats: { candidates: n, nodes, pruned, elapsedMs: performance.now() - t0 } };
}

/**
 * Assign concrete unit IDs. Walk picks in pattern order; take the lowest free units of each need line.
 * Each application: {applicationId, ruleId, patternIdx, units (sorted), discounts: [[unitId, minor]], savingMinor}.
 */
export function materialize(solution, patterns, lines) {
  const next = new Array(lines.length).fill(0);
  const todo = solution.picks.map((p) => [p.patternIdx, p.multiplicity]);
  if (solution.orderPatternIdx !== null) todo.push([solution.orderPatternIdx, 1]);
  todo.sort((a, b) => a[0] - b[0]);
  const apps = [];
  for (const [k, m] of todo) {
    const p = patterns[k];
    for (let r = 0; r < m; r++) {
      let units;
      let discounts = [];
      let savingMinor;
      if (p.order) {
        units = p.order.scopeLineIdx.flatMap((i) => lines[i].unitIds);
        if (p.order.claimsScope) p.order.scopeLineIdx.forEach((i) => { next[i] = lines[i].qty; });
        savingMinor = solution.orderDiscountMinor;
      } else {
        units = [];
        for (const [i, d] of p.unitDiscounts) {
          const taken = lines[i].unitIds.slice(next[i], next[i] + d.length);
          next[i] += d.length;
          units.push(...taken);
          taken.forEach((u, j) => discounts.push([u, d[j]]));
        }
        savingMinor = p.savingMinor;
      }
      units = sortBy(units, (u) => u);
      discounts = sortBy(discounts, (x) => x[0]);
      apps.push({ applicationId: `${p.ruleId}:${units.join(',')}`, ruleId: p.ruleId, patternIdx: k, units, discounts, savingMinor });
    }
  }
  return apps;
}
