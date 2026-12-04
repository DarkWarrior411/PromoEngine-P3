// Candidate generation as count patterns per line (plan 2.1). Pure: no DB, no clock.
import { mulBp } from '../../utils/money.js';
import { cmpStr } from '../../utils/stable-sort.js';
import { ComplexityError } from '../../utils/errors.js';
import { allocateLargestRemainder } from './discount-allocator.js';

const RAW_PER_CANDIDATE = 20; // cap on raw split enumeration, relative to maxCandidates

export function expandCart(cart) {
  return cart.lines.map((l, idx) => ({
    idx,
    lineId: l.lineId,
    productId: l.productId,
    categoryId: l.categoryId,
    qty: l.quantity,
    unitPrice: l.unitPriceMinor,
    gross: l.quantity * l.unitPriceMinor,
    unitIds: Array.from({ length: l.quantity }, (_, n) => `${l.lineId}#${n + 1}`),
  }));
}

const matches = (sel, line) => sel.productIds.includes(line.productId) || sel.categoryIds.includes(line.categoryId);
const sum = (a) => a.reduce((s, x) => s + x, 0);

/** All ways to spread `total` over slots with capacities `caps`. */
function* compositions(total, caps) {
  const rest = new Array(caps.length + 1).fill(0);
  for (let i = caps.length - 1; i >= 0; i--) rest[i] = rest[i + 1] + caps[i];
  const x = new Array(caps.length).fill(0);
  function* rec(i, left) {
    if (left > rest[i]) return;
    if (i === caps.length) {
      yield x.slice();
      return;
    }
    for (let c = Math.min(left, caps[i]); c >= 0; c--) {
      x[i] = c;
      yield* rec(i + 1, left - c);
    }
    x[i] = 0;
  }
  yield* rec(0, total);
}

/**
 * @returns {{patterns: object[], ruleStatus: Map<string, 'HAS_CANDIDATES' | {reason: string, details: string}>, notApplicableCount: number}}
 */
export function generateCandidates(compiled, lines, context, { excluded = new Map(), maxCandidates }) {
  const unavailable = new Set(context.unavailableRuleIds ?? []);
  const asOf = new Date(context.asOf).toISOString();
  const rawBudget = { left: maxCandidates * RAW_PER_CANDIDATE };
  const charge = () => {
    if (--rawBudget.left < 0) throw new ComplexityError('Too many promotion combinations to enumerate');
  };

  // Index lookup: only rules that match some cart unit (order rules are checked via scope).
  const relevant = new Set();
  for (const l of lines) {
    (compiled.byProduct.get(l.productId) ?? []).forEach((id) => relevant.add(id));
    (compiled.byCategory.get(l.categoryId) ?? []).forEach((id) => relevant.add(id));
  }
  compiled.orderRuleIds.forEach((id) => relevant.add(id));

  let notApplicableCount = compiled.rulesById.size - relevant.size;
  const patterns = [];
  const ruleStatus = new Map();
  const customerLimitMsg = 'This promotion is unavailable because the customer has already reserved or redeemed it within the 30-day limit.';
  for (const id of [...relevant].sort(cmpStr)) {
    const rule = compiled.rulesById.get(id);
    const isOrder = rule.effectType === 'ORDER_THRESHOLD';
    const scopeLineIdx = isOrder ? lines.filter((l) => !rule.scope || matches(rule.scope, l)).map((l) => l.idx) : null;
    if (isOrder && scopeLineIdx.length === 0) {
      notApplicableCount += 1;
      continue;
    }

    const reject = (reason, details) => ruleStatus.set(id, { reason, details });
    if (excluded.has(id)) {
      const reason = excluded.get(id);
      reject(reason, reason === 'CUSTOMER_LIMIT_UNAVAILABLE' ? customerLimitMsg : 'Rule excluded by the caller');
    } else if (unavailable.has(id)) reject('CUSTOMER_LIMIT_UNAVAILABLE', customerLimitMsg);
    else if (rule.visitNth !== null && context.visitsThisMonth !== rule.visitNth) {
      reject('VISIT_REQUIREMENT_NOT_MET', `Requires visit number ${rule.visitNth}`);
    } else if ((rule.validFrom && asOf < rule.validFrom) || (rule.validTo && asOf >= rule.validTo)) {
      reject('NOT_APPLICABLE', 'Outside the rule date window');
    } else {
      const { made, emptyReason } = isOrder
        ? { made: [orderPattern(rule, lines, scopeLineIdx)], emptyReason: null }
        : itemPatterns(rule, lines, charge);
      if (made.length === 0) reject('NOT_APPLICABLE', emptyReason ?? 'No eligible units form a discount');
      else {
        patterns.push(...made);
        ruleStatus.set(id, 'HAS_CANDIDATES');
      }
    }
  }
  if (patterns.length > maxCandidates) throw new ComplexityError(`Candidate count ${patterns.length} exceeds ${maxCandidates}`);
  patterns.sort((a, b) => b.savingMinor - a.savingMinor || b.priority - a.priority || cmpStr(a.ruleId, b.ruleId) || cmpStr(a.patternId, b.patternId));
  return { patterns, ruleStatus, notApplicableCount };
}

function basePattern(rule, patternId) {
  return {
    patternId, ruleId: rule.id, effectType: rule.effectType, priority: rule.priority,
    group: rule.exclusivityGroup, stackable: rule.stackable,
  };
}

function orderPattern(rule, lines, scopeLineIdx) {
  const e = rule.effect;
  return {
    ...basePattern(rule, `${rule.id}|ORDER`),
    needs: [], maxMultiplicity: 1, savingMinor: 0, discountByLine: [], unitDiscounts: [], perUnitMax: [],
    order: {
      basis: rule.basis, minimum: rule.minimumSubtotalMinor, discountType: e.discountType,
      amountMinor: e.amountMinor ?? 0, basisPoints: e.basisPoints ?? 0,
      scopeLineIdx, claimsScope: !rule.stackable,
    },
  };
}

/** Pattern from per-line per-unit discounts (in claim order). Needs come from the array lengths. */
function itemPattern(rule, lines, unitDiscounts, suffix = '') {
  const needs = unitDiscounts.map(([i, d]) => [i, d.length]);
  const key = needs.map(([i, c]) => `${lines[i].lineId}x${c}`).join(',');
  const discountByLine = unitDiscounts.map(([i, d]) => [i, sum(d)]);
  return {
    ...basePattern(rule, `${rule.id}|${key}${suffix}`),
    needs,
    maxMultiplicity: Math.min(...needs.map(([i, c]) => Math.floor(lines[i].qty / c))),
    savingMinor: sum(discountByLine.map(([, d]) => d)),
    discountByLine,
    unitDiscounts,
    perUnitMax: unitDiscounts.map(([i, d]) => [i, Math.max(...d)]),
    order: null,
  };
}

function itemPatterns(rule, lines, charge) {
  const e = rule.effect;
  const out = [];
  if (rule.effectType === 'ITEM_PERCENT' || rule.effectType === 'ITEM_FIXED') {
    for (const l of lines.filter((x) => matches(rule.selector, x))) {
      if (rule.effectType === 'ITEM_FIXED' && e.applyTo === 'LINE') {
        const total = Math.min(e.amountMinor, l.gross);
        // Weights are unit prices, so the split is equal with the remainder on the last unit.
        if (total > 0) out.push(itemPattern(rule, lines, [[l.idx, allocateLargestRemainder(total, l.unitIds.map(() => l.unitPrice))]]));
      } else {
        const d = rule.effectType === 'ITEM_PERCENT' ? mulBp(l.unitPrice, e.basisPoints) : Math.min(e.amountMinor, l.unitPrice);
        if (d > 0) out.push(itemPattern(rule, lines, [[l.idx, [d]]]));
      }
    }
    return { made: out, emptyReason: null };
  }
  if (rule.effectType === 'BUY_X_GET_Y') {
    return { made: buyXGetY(rule, lines, charge), emptyReason: null };
  }
  return bundle(rule, lines, charge);
}

function buyXGetY(rule, lines, charge) {
  const buyLines = lines.filter((l) => matches(rule.buy, l));
  const getLines = lines.filter((l) => matches(rule.get, l));
  if (buyLines.length === 0 || getLines.length === 0) return [];
  const bothIdx = new Set(buyLines.filter((l) => getLines.includes(l)).map((l) => l.idx));
  const best = new Map(); // dedupe key: needs + discounts; value keeps the smaller split key

  for (const b of compositions(rule.buy.quantity, buyLines.map((l) => l.qty))) {
    const bought = new Map(buyLines.map((l, k) => [l.idx, b[k]]));
    const remByIdx = new Map();
    const remLines = [];
    let totalRem = 0;
    for (const l of getLines) {
      const rem = l.qty - (bought.get(l.idx) ?? 0);
      if (rem > 0) {
        remByIdx.set(l.idx, rem);
        remLines.push(l);
        totalRem += rem;
      }
    }
    if (totalRem < rule.get.quantity) {
      charge();
      continue;
    }

    // Strict CHEAPEST: sort remaining eligible get-units by unit price ascending (stable lineId/idx tie-break).
    remLines.sort((a, c) => a.unitPrice - c.unitPrice || cmpStr(a.lineId, c.lineId) || a.idx - c.idx);
    let seen = 0;
    let boundaryPrice = 0;
    for (const l of remLines) {
      seen += remByIdx.get(l.idx);
      if (seen >= rule.get.quantity) {
        boundaryPrice = l.unitPrice;
        break;
      }
    }

    const fixedLines = remLines.filter((l) => l.unitPrice < boundaryPrice);
    const boundaryLines = remLines.filter((l) => l.unitPrice === boundaryPrice);
    const fixedCount = fixedLines.reduce((s, l) => s + remByIdx.get(l.idx), 0);
    const needBoundary = rule.get.quantity - fixedCount;
    const minBuy = Math.min(...buyLines.filter((l, k) => b[k] > 0 && bothIdx.has(l.idx)).map((l) => l.unitPrice));

    for (const bc of compositions(needBoundary, boundaryLines.map((l) => remByIdx.get(l.idx)))) {
      charge();
      const chosen = new Map();
      fixedLines.forEach((l) => chosen.set(l.idx, remByIdx.get(l.idx)));
      boundaryLines.forEach((l, k) => {
        if (bc[k] > 0) chosen.set(l.idx, bc[k]);
      });

      const g = getLines.map((l) => chosen.get(l.idx) ?? 0);
      // Also enforce buy/get overlap: a free unit cannot cost more than an overlapping bought unit.
      const maxGet = Math.max(...getLines.filter((_, k) => g[k] > 0).map((l) => l.unitPrice));
      if (maxGet > minBuy) continue;

      const per = new Map(); // lineIdx -> unit discounts, buy units first
      buyLines.forEach((l, k) => b[k] > 0 && per.set(l.idx, new Array(b[k]).fill(0)));
      getLines.forEach((l, k) => {
        if (g[k] === 0) return;
        const d = mulBp(l.unitPrice, rule.effect.discountBasisPoints);
        per.set(l.idx, [...(per.get(l.idx) ?? []), ...new Array(g[k]).fill(d)]);
      });
      const unitDiscounts = [...per].sort((x, y) => x[0] - y[0]);
      const p = itemPattern(rule, lines, unitDiscounts);
      if (p.savingMinor === 0) continue;
      const splitKey = `${b.join(',')}/${g.join(',')}`;
      const key = `${p.patternId}|${p.discountByLine.join(';')}`;
      if (!best.has(key) || splitKey < best.get(key).splitKey) best.set(key, { p, splitKey });
    }
  }
  return [...best.values()].map(({ p }) => ({ ...p, patternId: `${p.patternId}|${p.discountByLine.map(([, d]) => d).join(',')}` }));
}

function bundle(rule, lines, charge) {
  const slotLines = rule.items.map((s) => lines.filter((l) => matches(s, l)));
  const found = new Map();
  const used = new Array(lines.length).fill(0);
  (function rec(s) {
    if (s === rule.items.length) {
      const needs = used.map((c, i) => [i, c]).filter(([, c]) => c > 0);
      found.set(needs.map(([i, c]) => `${i}:${c}`).join(','), needs);
      return;
    }
    for (const comp of compositions(rule.items[s].quantity, slotLines[s].map((l) => l.qty - used[l.idx]))) {
      charge();
      slotLines[s].forEach((l, k) => { used[l.idx] += comp[k]; });
      rec(s + 1);
      slotLines[s].forEach((l, k) => { used[l.idx] -= comp[k]; });
    }
  })(0);

  const out = [];
  for (const needs of found.values()) {
    const weights = needs.flatMap(([i, c]) => new Array(c).fill(lines[i].unitPrice));
    const saving = sum(weights) - rule.effect.bundlePriceMinor;
    if (saving <= 0) continue;
    const split = allocateLargestRemainder(saving, weights);
    let at = 0;
    out.push(itemPattern(rule, lines, needs.map(([i, c]) => [i, split.slice(at, (at += c))])));
  }
  const emptyReason = found.size > 0 && out.length === 0
    ? 'Bundle price is equal to or above the qualifying items gross price, so it produces no discount'
    : null;
  return { made: out, emptyReason };
}
