// Runs pricing in a small worker_threads pool so a slow cart does not block the event loop.
// size 0 prices in-process. Both modes return the same `{ result, stats }`.
import { Worker } from 'node:worker_threads';
import { ComplexityError } from '../../utils/errors.js';
import { normalizeResult, priceCart } from './pricing-engine.js';

const COMPLEXITY = 'PRICING_COMPLEXITY_EXCEEDED';

function inProcess() {
  return {
    async price(args) {
      const priced = priceCart(args);
      return { result: normalizeResult(priced), stats: priced.stats };
    },
    async close() {},
  };
}

function pooled(size) {
  const all = new Set();
  const idle = [];
  const queue = [];
  let closing = false;
  let nextId = 1;

  function spawn() {
    const w = { worker: new Worker(new URL('./pricing-worker.js', import.meta.url)), known: new Set(), job: null };
    w.worker.on('message', (m) => {
      const job = w.job;
      if (!job || job.id !== m.id) return;
      if (m.missing) { // worker evicted this version: send it again
        w.known.delete(job.key);
        return send(w, job);
      }
      w.job = null;
      if (m.error) job.reject(m.error.code === COMPLEXITY ? new ComplexityError(m.error.message) : new Error(m.error.message));
      else job.resolve({ result: m.result, stats: m.stats });
      free(w);
    });
    w.worker.on('error', () => {}); // 'exit' follows and handles it
    w.worker.on('exit', () => {
      const job = w.job;
      w.job = null;
      all.delete(w);
      if (idle.includes(w)) idle.splice(idle.indexOf(w), 1);
      job?.reject(new Error('Pricing worker exited'));
      if (!closing) free(spawn());
    });
    all.add(w);
    return w;
  }

  function send(w, job) {
    w.job = job;
    const msg = { id: job.id, key: job.key, cart: job.args.cart, context: job.args.context, limits: job.args.limits, currency: job.args.currency };
    if (!w.known.has(job.key)) {
      msg.compiled = job.args.compiled; // once per worker per version
      w.known.add(job.key);
    }
    w.worker.postMessage(msg);
  }

  function free(w) {
    const job = queue.shift();
    if (job) send(w, job);
    else idle.push(w);
  }

  for (let i = 0; i < size; i++) free(spawn());

  return {
    price(args) {
      const { limits, compiled } = args;
      const job = {
        id: nextId++, key: `${compiled.ruleSetId}:${compiled.contentHash}`,
        args: { ...args, limits: { MAX_CANDIDATES: limits.MAX_CANDIDATES, MAX_SEARCH_NODES: limits.MAX_SEARCH_NODES } },
      };
      return new Promise((resolve, reject) => {
        job.resolve = resolve;
        job.reject = reject;
        const w = idle.pop();
        if (w) send(w, job);
        else queue.push(job);
      });
    },
    async close() {
      closing = true;
      await Promise.all([...all].map((w) => w.worker.terminate()));
    },
  };
}

export function createPricer({ size = 0 } = {}) {
  return size > 0 ? pooled(size) : inProcess();
}
