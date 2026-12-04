// Exhaustive reference solver: every multiplicity vector, no bound. For small carts only.
import { compareSolutions } from '../src/services/pricing/optimizer.js';
import { evaluateOrder } from '../src/services/pricing/order-basis.js';

export function oracle(patterns, lines) {
  const items = patterns.map((p, k) => k).filter((k) => !patterns[k].order);
  const orders = patterns.map((p, k) => k).filter((k) => patterns[k].order);
  const lineGross = lines.map((l) => l.gross);
  const subtotal = lineGross.reduce((s, g) => s + g, 0);
  const m = new Array(patterns.length).fill(0);
  const used = new Array(lines.length).fill(0);
  let best = null;

  const groupsOk = (ks) => {
    const owner = new Map();
    for (const k of ks) {
      const { group, ruleId } = patterns[k];
      if (group !== null && owner.has(group) && owner.get(group) !== ruleId) return false;
      if (group !== null) owner.set(group, ruleId);
    }
    return true;
  };

  function leaf() {
    const picked = items.filter((k) => m[k] > 0);
    for (const o of [null, ...orders]) {
      if (!groupsOk(o === null ? picked : [...picked, o])) continue;
      const itemDisc = new Array(lines.length).fill(0);
      let itemSaving = 0;
      for (const k of picked) {
        for (const [i, d] of patterns[k].discountByLine) itemDisc[i] += d * m[k];
        itemSaving += patterns[k].savingMinor * m[k];
      }
      let od = 0;
      if (o !== null) {
        const p = patterns[o];
        if (p.order.claimsScope && p.order.scopeLineIdx.some((i) => used[i] > 0)) continue;
        const ev = evaluateOrder(p, lineGross, itemDisc);
        if (!ev.eligible || ev.discountMinor === 0) continue;
        od = ev.discountMinor;
      }
      const cand = {
        picks: picked.map((k) => ({ patternIdx: k, multiplicity: m[k] })), orderPatternIdx: o,
        itemSavingMinor: itemSaving, orderDiscountMinor: od, totalMinor: subtotal - itemSaving - od,
      };
      if (!best || compareSolutions(cand, best, patterns, lines) < 0) best = cand;
    }
  }

  (function rec(j) {
    if (j === items.length) return leaf();
    const p = patterns[items[j]];
    for (let c = 0; c <= p.maxMultiplicity; c++) {
      if (p.needs.some(([i, n]) => used[i] + n * c > lines[i].qty)) break;
      m[items[j]] = c;
      p.needs.forEach(([i, n]) => { used[i] += n * c; });
      rec(j + 1);
      p.needs.forEach(([i, n]) => { used[i] -= n * c; });
    }
    m[items[j]] = 0;
  })(0);
  return best;
}
