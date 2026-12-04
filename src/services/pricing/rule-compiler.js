// Builds the in-memory rule index for one rule set. Pure and deep-frozen.
import { sortBy } from '../../utils/stable-sort.js';

function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    (v instanceof Map ? [...v.values()] : Object.values(v)).forEach(deepFreeze);
  }
  return v;
}

function selectorsOf(rule) {
  if (rule.selector) return [rule.selector];
  if (rule.effectType === 'BUY_X_GET_Y') return [rule.buy, rule.get];
  if (rule.effectType === 'BUNDLE_PRICE') return rule.items;
  return [];
}

/** @returns the compiled set; Map values are frozen arrays (the Map objects themselves stay mutable by design of JS). */
export function compileRuleSet({ ruleSetId, version, contentHash, rules }) {
  const active = sortBy(structuredClone(rules).filter((r) => r.active), (r) => r.id);
  const rulesById = new Map();
  const byProduct = new Map();
  const byCategory = new Map();
  const orderRuleIds = [];
  const add = (map, key, id) => {
    const list = map.get(key);
    if (!list) map.set(key, [id]);
    else if (list[list.length - 1] !== id) list.push(id); // ids arrive sorted, so duplicates are adjacent
  };
  for (const r of active) {
    rulesById.set(r.id, r);
    if (r.effectType === 'ORDER_THRESHOLD') orderRuleIds.push(r.id);
    for (const s of selectorsOf(r)) {
      s.productIds.forEach((p) => add(byProduct, p, r.id));
      s.categoryIds.forEach((c) => add(byCategory, c, r.id));
    }
  }
  return deepFreeze({
    ruleSetId, version, contentHash, rulesById, byProduct, byCategory, orderRuleIds,
    hasVisitRules: active.some((r) => r.visitNth !== null),
    restrictedRuleIds: active.filter((r) => r.limitDays !== null).map((r) => r.id),
  });
}
