// Deterministic rule set and cart generator. Usage: node harness/generate-carts.js --seed 1 --count 5 --lines 30 --rules 500 [--products 5000]
import { pathToFileURL } from 'node:url';

/** mulberry32: small seeded PRNG. */
export function makeRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  return { next, int, pick: (arr) => arr[int(0, arr.length - 1)] };
}

export const PRODUCTS = 5000; // catalog size; smaller means more rules per product (denser, slower to price)
export const CATEGORIES = 20;
export const productId = (i) => `P${i}`;
export const categoryOf = (i) => `C${i % CATEGORIES}`;

/** `count` valid active rules (a mix of all five effect types) with ID suffix `suffix`. */
export function generateRules({ seed = 1, count = 500, suffix = '', products = PRODUCTS } = {}) {
  const rng = makeRng(seed);
  const rules = [];
  const base = (n, type, extra) => ({
    id: `GEN_${String(n).padStart(4, '0')}${suffix}`, name: `Generated ${n}`, type, priority: rng.int(1, 30), active: true,
    stackable: false, exclusivityGroup: rng.next() < 0.3 ? `G${rng.int(0, 9)}` : null, ...extra,
  });
  const sel = () => ({ productIds: [productId(rng.int(0, products - 1))] });
  for (let n = 0; n < count; n++) {
    const roll = rng.next();
    if (roll < 0.6) rules.push(base(n, 'ITEM_PERCENT', { conditions: sel(), effect: { basisPoints: rng.int(5, 60) * 100 } }));
    else if (roll < 0.7) rules.push(base(n, 'ITEM_FIXED', { conditions: sel(), effect: { amountMinor: rng.int(1, 20) * 50, applyTo: 'UNIT' } }));
    else if (roll < 0.8) {
      rules.push(base(n, 'BUY_X_GET_Y', {
        conditions: { buy: { ...sel(), quantity: rng.int(1, 3) }, get: { ...sel(), quantity: 1, selection: 'CHEAPEST' } },
        effect: { discountBasisPoints: rng.pick([5000, 10000]) },
      }));
    } else if (roll < 0.92) {
      rules.push(base(n, 'BUNDLE_PRICE', { conditions: { items: [{ ...sel(), quantity: 1 }, { ...sel(), quantity: 1 }] }, effect: { bundlePriceMinor: rng.int(300, 2000) } }));
    } else {
      const min = rng.int(5, 40) * 1000;
      rules.push(base(n, 'ORDER_THRESHOLD', {
        stackable: rng.next() < 0.5, exclusivityGroup: null,
        conditions: { minimumSubtotalMinor: min },
        effect: rng.next() < 0.5 ? { discountType: 'FIXED', amountMinor: rng.int(1, 10) * 100 } : { discountType: 'PERCENT', basisPoints: rng.int(1, 10) * 100 },
      }));
    }
  }
  return rules;
}

/** A cart of `lines` distinct products. */
export function generateCart(rng, lines = 30, products = PRODUCTS) {
  const ids = new Set();
  while (ids.size < lines) ids.add(rng.int(0, products - 1));
  return {
    lines: [...ids].map((p, i) => ({
      lineId: `L${i + 1}`, productId: productId(p), categoryId: categoryOf(p), quantity: rng.int(1, 5), unitPriceMinor: rng.int(5, 400) * 50,
    })),
  };
}

export function generateCarts({ seed = 1, count = 100, lines = 30, products = PRODUCTS } = {}) {
  const rng = makeRng(seed * 7919 + 13);
  return Array.from({ length: count }, () => generateCart(rng, lines, products));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, all) => (v.startsWith('--') ? [...acc, [v.slice(2), Number(all[i + 1])]] : acc), []));
  const { seed = 1, count = 5, lines = 30, rules = 500, products = PRODUCTS } = args;
  console.log(JSON.stringify({ seed, rules: generateRules({ seed, count: rules, products }), carts: generateCarts({ seed, count, lines, products }) }));
}
