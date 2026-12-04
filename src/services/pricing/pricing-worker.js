// Worker thread: prices carts against rule sets sent once per version.
import { parentPort } from 'node:worker_threads';
import { normalizeResult, priceCart } from './pricing-engine.js';

const MAX_SETS = 3;
const sets = new Map(); // key -> compiled; oldest evicted first

parentPort.on('message', (m) => {
  if (m.compiled) {
    sets.set(m.key, m.compiled);
    if (sets.size > MAX_SETS) sets.delete(sets.keys().next().value);
  }
  const compiled = sets.get(m.key);
  if (!compiled) return parentPort.postMessage({ id: m.id, missing: true });
  try {
    const priced = priceCart({ compiled, cart: m.cart, context: m.context, limits: m.limits, currency: m.currency });
    parentPort.postMessage({ id: m.id, result: normalizeResult(priced), stats: priced.stats });
  } catch (e) {
    parentPort.postMessage({ id: m.id, error: { code: e.code, message: e.message } });
  }
});
