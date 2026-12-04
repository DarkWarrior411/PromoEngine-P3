// Spec 13.3 greedy baseline: best immediate saving first, never backtrack, then the best eligible order rule.
import { evaluateOrder } from '../src/services/pricing/order-basis.js';

/** Patterns arrive sorted by saving desc, priority desc, ruleId, patternId (generator order). */
export function greedy(patterns, lines) {
  const lineGross = lines.map((l) => l.gross);
  const subtotal = lineGross.reduce((s, g) => s + g, 0);
  const free = lines.map((l) => l.qty);
  const itemDisc = new Array(lines.length).fill(0);
  const owner = new Map();
  const picks = [];
  let itemSaving = 0;

  patterns.forEach((p, k) => {
    if (p.order || p.savingMinor === 0) return;
    if (p.group !== null && owner.has(p.group) && owner.get(p.group) !== p.ruleId) return;
    const m = Math.min(p.maxMultiplicity, ...p.needs.map(([i, c]) => Math.floor(free[i] / c)));
    if (m <= 0) return;
    if (p.group !== null) owner.set(p.group, p.ruleId);
    p.needs.forEach(([i, c]) => { free[i] -= c * m; });
    p.discountByLine.forEach(([i, d]) => { itemDisc[i] += d * m; });
    itemSaving += p.savingMinor * m;
    picks.push({ patternIdx: k, multiplicity: m });
  });

  let bestOrder = null;
  patterns.forEach((p, k) => {
    if (!p.order) return;
    if (p.group !== null && owner.has(p.group) && owner.get(p.group) !== p.ruleId) return;
    if (p.order.claimsScope && p.order.scopeLineIdx.some((i) => free[i] !== lines[i].qty)) return;
    const ev = evaluateOrder(p, lineGross, itemDisc);
    if (ev.eligible && ev.discountMinor > (bestOrder?.discount ?? 0)) bestOrder = { k, discount: ev.discountMinor };
  });
  const od = bestOrder?.discount ?? 0;
  return {
    picks, orderPatternIdx: bestOrder?.k ?? null, itemSavingMinor: itemSaving, orderDiscountMinor: od,
    totalMinor: subtotal - itemSaving - od,
  };
}
