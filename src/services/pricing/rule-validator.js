// Pure rule validation and normalization. Never repairs input: every problem is reported.
import { sortBy } from '../../utils/stable-sort.js';

const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const EFFECT_TYPES = ['ITEM_PERCENT', 'ITEM_FIXED', 'BUY_X_GET_Y', 'BUNDLE_PRICE', 'ORDER_THRESHOLD'];
const WRAPPERS = { NTH_VISIT: 'visit', ONCE_PER_30_DAYS: 'customerLimit' };
const BASES = ['POST_ITEM_DISCOUNT_SUBTOTAL', 'ORIGINAL_SUBTOTAL'];
const MAX_BUNDLE_SLOTS = 10;
const MAX_PATTERN_UNITS = 20;
export const MAX_VISIT_NTH = 10_000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {unknown} rawRules
 * @returns {{ok: true, rules: object[]} | {ok: false, errors: {path: string, code: string, message: string}[]}}
 */
export function validateRuleSet(rawRules) {
  const errors = [];
  if (!Array.isArray(rawRules)) {
    return { ok: false, errors: [{ path: 'rules', code: 'INVALID_TYPE', message: 'Rules must be an array' }] };
  }
  const seen = new Set();
  const rules = rawRules.map((raw, i) => validateRule(raw, `rules[${i}]`, errors, seen));
  return errors.length ? { ok: false, errors } : { ok: true, rules };
}

function validateRule(raw, p, errors, seen) {
  const err = (path, code, message) => errors.push({ path, code, message });
  if (!isObj(raw)) {
    err(p, 'INVALID_TYPE', 'Rule must be an object');
    return null;
  }
  const at = (key, base) => `${base}.${key}`;

  // Readers push an error and return undefined when the field is bad.
  const str = (obj, key, base, { id = false, required = true } = {}) => {
    const v = obj[key];
    if (v === undefined || v === null) {
      if (required) err(at(key, base), 'REQUIRED', `${key} is required`);
      return undefined;
    }
    if (typeof v !== 'string' || v === '') {
      err(at(key, base), 'INVALID_TYPE', `${key} must be a non-empty string`);
      return undefined;
    }
    if (id && !ID_RE.test(v)) {
      err(at(key, base), 'INVALID_ID', `${key} must match ${ID_RE}`);
      return undefined;
    }
    return v;
  };
  const bool = (obj, key, base) => {
    if (obj[key] === undefined) err(at(key, base), 'REQUIRED', `${key} is required`);
    else if (typeof obj[key] !== 'boolean') err(at(key, base), 'INVALID_TYPE', `${key} must be a boolean`);
    else return obj[key];
    return undefined;
  };
  const int = (obj, key, base, min, max = Number.MAX_SAFE_INTEGER, required = true) => {
    const v = obj[key];
    if (v === undefined || v === null) {
      if (required) err(at(key, base), 'REQUIRED', `${key} is required`);
      return undefined;
    }
    if (!Number.isSafeInteger(v)) {
      err(at(key, base), 'INVALID_TYPE', `${key} must be a safe integer`);
      return undefined;
    }
    if (v < min || v > max) {
      err(at(key, base), 'OUT_OF_RANGE', `${key} must be between ${min} and ${max}`);
      return undefined;
    }
    return v;
  };
  const obj = (parent, key, base) => {
    if (parent[key] === undefined || parent[key] === null) err(at(key, base), 'REQUIRED', `${key} is required`);
    else if (!isObj(parent[key])) err(at(key, base), 'INVALID_TYPE', `${key} must be an object`);
    else return parent[key];
    return undefined;
  };
  const idList = (o, key, base) => {
    if (o[key] === undefined) return [];
    if (!Array.isArray(o[key])) {
      err(at(key, base), 'INVALID_TYPE', `${key} must be an array`);
      return [];
    }
    const out = [];
    o[key].forEach((v, k) => {
      if (typeof v === 'string' && ID_RE.test(v)) out.push(v);
      else err(`${base}.${key}[${k}]`, 'INVALID_ID', `must match ${ID_RE}`);
    });
    return [...new Set(sortBy(out, (x) => x))];
  };
  // Selector = productIds + categoryIds, at least one non-empty.
  const selector = (o, base) => {
    const sel = { productIds: idList(o, 'productIds', base), categoryIds: idList(o, 'categoryIds', base) };
    if (!sel.productIds.length && !sel.categoryIds.length) {
      err(base, 'SELECTOR_EMPTY', 'Provide at least one productId or categoryId');
    }
    return sel;
  };
  const slot = (o, base, qtyMax) => ({ ...selector(o, base), quantity: int(o, 'quantity', base, 1, qtyMax) });

  // Common fields
  const id = str(raw, 'id', p, { id: true });
  if (id !== undefined) {
    if (seen.has(id)) err(`${p}.id`, 'DUPLICATE_ID', `Duplicate rule id ${id}`);
    seen.add(id);
  }
  const name = str(raw, 'name', p);
  const priority = int(raw, 'priority', p, -1_000_000, 1_000_000);
  const active = bool(raw, 'active', p);
  const stackable = bool(raw, 'stackable', p);
  const exclusivityGroup = str(raw, 'exclusivityGroup', p, { id: true, required: false }) ?? null;

  // Resolve the effect type: direct type, or wrapper + effectType.
  let effectType;
  const type = str(raw, 'type', p);
  if (type !== undefined) {
    if (EFFECT_TYPES.includes(type)) {
      effectType = type;
      if (raw.effectType !== undefined && raw.effectType !== type) {
        err(`${p}.effectType`, 'INVALID_VALUE', 'effectType must be omitted or equal to type');
      }
    } else if (WRAPPERS[type]) {
      effectType = str(raw, 'effectType', p);
      if (effectType !== undefined && !EFFECT_TYPES.includes(effectType)) {
        err(`${p}.effectType`, 'INVALID_ENUM', `effectType must be one of ${EFFECT_TYPES.join(', ')}`);
        effectType = undefined;
      }
    } else {
      err(`${p}.type`, 'UNKNOWN_TYPE', `Unknown rule type ${type}`);
    }
  }

  if (stackable === true && effectType !== undefined && effectType !== 'ORDER_THRESHOLD') {
    err(`${p}.stackable`, 'STACKING_NOT_SUPPORTED_FOR_TYPE', 'stackable is allowed only for ORDER_THRESHOLD');
  }

  const out = {
    id, name, type, effectType, priority, active, stackable, exclusivityGroup,
    selector: null, buy: null, get: null, items: null,
    minimumSubtotalMinor: null, basis: null, scope: null, effect: null,
    visitNth: null, limitDays: null, validFrom: null, validTo: null,
  };

  const cond = obj(raw, 'conditions', p);
  const eff = obj(raw, 'effect', p);
  if (!cond || !eff || effectType === undefined) return out;
  const cp = `${p}.conditions`;
  const ep = `${p}.effect`;

  // Visit, customer limit and date window: shared by all types.
  if (cond.visit !== undefined || WRAPPERS[type] === 'visit') {
    const v = obj(cond, 'visit', cp);
    if (v) out.visitNth = int(v, 'nth', `${cp}.visit`, 1, MAX_VISIT_NTH);
  }
  if (cond.customerLimit !== undefined || WRAPPERS[type] === 'customerLimit') {
    const v = obj(cond, 'customerLimit', cp);
    if (v) out.limitDays = int(v, 'periodDays', `${cp}.customerLimit`, 30, 30);
  }
  for (const key of ['validFrom', 'validTo']) {
    const v = str(cond, key, cp, { required: false });
    if (v === undefined) continue;
    if (!ISO_UTC_RE.test(v) || Number.isNaN(Date.parse(v))) err(`${cp}.${key}`, 'INVALID_DATE', `${key} must be an ISO UTC time`);
    else out[key] = new Date(v).toISOString();
  }
  if (out.validFrom && out.validTo && out.validFrom >= out.validTo) {
    err(`${cp}.validTo`, 'INVALID_DATE_WINDOW', 'validTo must be after validFrom');
  }

  if (effectType === 'ITEM_PERCENT') {
    out.selector = selector(cond, cp);
    out.effect = { basisPoints: int(eff, 'basisPoints', ep, 0, 10000) };
  } else if (effectType === 'ITEM_FIXED') {
    out.selector = selector(cond, cp);
    const applyTo = eff.applyTo ?? 'UNIT';
    if (applyTo !== 'UNIT' && applyTo !== 'LINE') err(`${ep}.applyTo`, 'INVALID_ENUM', 'applyTo must be UNIT or LINE');
    out.effect = { amountMinor: int(eff, 'amountMinor', ep, 0), applyTo };
  } else if (effectType === 'BUY_X_GET_Y') {
    const b = obj(cond, 'buy', cp);
    const g = obj(cond, 'get', cp);
    if (b) out.buy = slot(b, `${cp}.buy`, MAX_PATTERN_UNITS);
    if (g) {
      out.get = slot(g, `${cp}.get`, MAX_PATTERN_UNITS);
      if (g.selection !== 'CHEAPEST') err(`${cp}.get.selection`, 'INVALID_ENUM', 'selection must be CHEAPEST');
      else out.get.selection = 'CHEAPEST';
    }
    if (out.buy?.quantity && out.get?.quantity && out.buy.quantity + out.get.quantity > MAX_PATTERN_UNITS) {
      err(`${cp}.buy.quantity`, 'OUT_OF_RANGE', `buy + get quantity must be at most ${MAX_PATTERN_UNITS}`);
    }
    out.effect = { discountBasisPoints: int(eff, 'discountBasisPoints', ep, 0, 10000) };
  } else if (effectType === 'BUNDLE_PRICE') {
    if (!Array.isArray(cond.items) || cond.items.length < 1 || cond.items.length > MAX_BUNDLE_SLOTS) {
      err(`${cp}.items`, 'OUT_OF_RANGE', `items must be an array of 1..${MAX_BUNDLE_SLOTS} slots`);
    } else {
      out.items = cond.items.map((s, k) => (isObj(s) ? slot(s, `${cp}.items[${k}]`, MAX_PATTERN_UNITS)
        : (err(`${cp}.items[${k}]`, 'INVALID_TYPE', 'Slot must be an object'), null)));
      const units = out.items.reduce((n, s) => n + (s?.quantity ?? 0), 0);
      if (units > MAX_PATTERN_UNITS) err(`${cp}.items`, 'OUT_OF_RANGE', `Bundle must have at most ${MAX_PATTERN_UNITS} units`);
    }
    out.effect = { bundlePriceMinor: int(eff, 'bundlePriceMinor', ep, 0) };
  } else {
    // ORDER_THRESHOLD
    out.minimumSubtotalMinor = int(cond, 'minimumSubtotalMinor', cp, 0) ?? null;
    const basis = cond.basis ?? 'POST_ITEM_DISCOUNT_SUBTOTAL';
    if (!BASES.includes(basis)) err(`${cp}.basis`, 'INVALID_ENUM', `basis must be one of ${BASES.join(', ')}`);
    out.basis = basis;
    if (cond.scope !== undefined) {
      const s = obj(cond, 'scope', cp);
      if (s) out.scope = selector(s, `${cp}.scope`);
    }
    if (eff.discountType === 'FIXED') {
      const amountMinor = int(eff, 'amountMinor', ep, 0);
      if (amountMinor !== undefined && out.minimumSubtotalMinor !== null && amountMinor > out.minimumSubtotalMinor) {
        err(`${ep}.amountMinor`, 'AMOUNT_EXCEEDS_MINIMUM', 'Fixed discount must not exceed minimumSubtotalMinor');
      }
      out.effect = { discountType: 'FIXED', amountMinor };
    } else if (eff.discountType === 'PERCENT') {
      out.effect = { discountType: 'PERCENT', basisPoints: int(eff, 'basisPoints', ep, 0, 10000) };
    } else {
      err(`${ep}.discountType`, eff.discountType === undefined ? 'REQUIRED' : 'INVALID_ENUM', 'discountType must be FIXED or PERCENT');
    }
  }
  return out;
}
