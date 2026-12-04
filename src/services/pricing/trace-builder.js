// Builds the explanation trace from the optimizer's solution (plan 2.7). It never re-runs selection.
import { cmpStr, sortBy } from '../../utils/stable-sort.js';
import { evaluateOrder } from './order-basis.js';

const pct = (bp) => `${bp / 100}%`;

function describe(rule, units, saving) {
  const n = `${units.length} unit(s)`;
  const e = rule.effect;
  switch (rule.effectType) {
    case 'ITEM_PERCENT': return `${pct(e.basisPoints)} off ${n}`;
    case 'ITEM_FIXED': return `${e.amountMinor} minor off per ${e.applyTo === 'LINE' ? 'line' : 'unit'}, ${n}`;
    case 'BUY_X_GET_Y': return `Buy ${rule.buy.quantity} get ${rule.get.quantity} at ${pct(e.discountBasisPoints)} off, ${n} claimed`;
    case 'BUNDLE_PRICE': return `Bundle sold at ${e.bundlePriceMinor} minor, ${n} claimed`;
    default: return `${e.discountType === 'FIXED' ? `${e.amountMinor} minor` : pct(e.basisPoints)} off order (${saving} minor)`;
  }
}

/** @returns {{applied: object[], rejected: object[], notApplicableCount: number}} sorted by rule ID */
export function buildTrace({ compiled, patterns, ruleStatus, notApplicableCount = 0, solution, applications, lines }) {
  const byRule = new Map();
  for (const a of applications) byRule.set(a.ruleId, [...(byRule.get(a.ruleId) ?? []), a]);

  const applied = [...byRule].map(([id, apps]) => {
    const rule = compiled.rulesById.get(id);
    const units = sortBy(apps.flatMap((a) => a.units), (u) => u);
    const savingMinor = apps.reduce((s, a) => s + a.savingMinor, 0);
    return {
      rule: id, type: rule.type, priority: rule.priority, units, savingMinor,
      applications: apps.map((a) => a.applicationId).sort(cmpStr), details: describe(rule, units, savingMinor),
    };
  }).sort((a, b) => cmpStr(a.rule, b.rule));

  // Final state of the solution: claimed units and item discount per line.
  const claimed = new Array(lines.length).fill(0);
  const itemDisc = new Array(lines.length).fill(0);
  for (const { patternIdx, multiplicity: m } of solution.picks) {
    for (const [i, c] of patterns[patternIdx].needs) claimed[i] += c * m;
    for (const [i, d] of patterns[patternIdx].discountByLine) itemDisc[i] += d * m;
  }
  const chosen = solution.orderPatternIdx === null ? null : patterns[solution.orderPatternIdx];
  if (chosen?.order.claimsScope) chosen.order.scopeLineIdx.forEach((i) => { claimed[i] = lines[i].qty; });
  const lineGross = lines.map((l) => l.gross);
  const zeros = lines.map(() => 0);
  const optimum = solution.itemSavingMinor + solution.orderDiscountMinor;
  const blocked = (p) => p.needs.some(([i, c]) => lines[i].qty - claimed[i] < c)
    || (p.order?.claimsScope && p.order.scopeLineIdx.some((i) => claimed[i] > 0));

  const rejected = [];
  for (const [id, status] of ruleStatus) {
    if (byRule.has(id)) continue;
    const rule = compiled.rulesById.get(id);
    const mine = patterns.filter((p) => p.ruleId === id);
    const rival = rule.exclusivityGroup === null ? undefined
      : applied.find((a) => compiled.rulesById.get(a.rule).exclusivityGroup === rule.exclusivityGroup);
    // A non-stackable order rule never coexists with item discounts on its scope, so test it on gross values.
    const ev = rule.effectType === 'ORDER_THRESHOLD' && status === 'HAS_CANDIDATES'
      ? evaluateOrder(mine[0], lineGross, mine[0].order.claimsScope ? zeros : itemDisc) : null;
    let reason;
    let details;
    if (status !== 'HAS_CANDIDATES') ({ reason, details } = status);
    else if (rival) [reason, details] = [`EXCLUSIVE_WITH:${rival.rule}`, `Same exclusivity group ${rule.exclusivityGroup}`];
    else if (ev && !ev.eligible) [reason, details] = ['MINIMUM_SPEND_NOT_MET', `Basis ${ev.basisAmountMinor} is below minimum ${rule.minimumSubtotalMinor}`];
    else if ((solution.bestSavingByRule.get(id) ?? 0) === optimum && mine.every(blocked)) { // lost only on a tie-break
      [reason, details] = ['UNIT_ALREADY_CLAIMED', 'Needed units are used by selected promotions'];
    } else {
      const vs = applied.filter((a) => mine.some((p) => p.needs.some(([i]) => lines[i].unitIds.some((u) => a.units.includes(u))) || p.order)).map((a) => a.rule);
      [reason, details] = ['WORSE_TOTAL', `Every valid combination containing this rule produces a higher final total than the selected combination${vs.length ? `; competes with ${vs.join(', ')}` : ''}`];
    }
    rejected.push({ rule: id, reason, details });
  }
  return { applied, rejected: rejected.sort((a, b) => cmpStr(a.rule, b.rule)), notApplicableCount };
}
