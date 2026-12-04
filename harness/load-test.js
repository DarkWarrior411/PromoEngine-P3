// Load test: publishes a generated rule set, then drives POST /quotes at a fixed rate.
// Usage: node harness/load-test.js [--urls http://localhost:3001,http://localhost:3002] [--rate 200] [--duration 30]
//   [--seed 1] [--rules 500] [--products 5000] [--lines 30] [--carts 300] [--connections 20]
import os from 'node:os';
import fs from 'node:fs';
import autocannon from 'autocannon';
import { generateCarts, generateRules, PRODUCTS } from './generate-carts.js';

const opt = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const urls = opt('urls', 'http://localhost:3001').split(',');
const rate = Number(opt('rate', 200));
const duration = Number(opt('duration', 30));
const seed = Number(opt('seed', 1));
const ruleCount = Number(opt('rules', 500));
const lines = Number(opt('lines', 30));
const products = Number(opt('products', PRODUCTS));
const cartCount = Number(opt('carts', 300));
const connections = Number(opt('connections', 20));
const api = (url, path) => `${url}/api/v1${path}`;

async function call(url, method, path, body, headers = {}) {
  const res = await fetch(api(url, path), { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function publish(rules) {
  const draft = await call(urls[0], 'POST', '/admin/rule-sets', { name: `load-seed-${seed}` });
  await call(urls[0], 'PUT', `/admin/rule-sets/${draft.id}/rules`, { rules });
  return call(urls[0], 'POST', `/admin/rule-sets/${draft.id}/publish`, undefined, { 'Idempotency-Key': `load-pub-${seed}-${Date.now()}` });
}

async function waitForVersion(version) {
  for (const url of urls) {
    for (let i = 0; ; i++) {
      const h = await (await fetch(api(url, '/health'))).json();
      if (h.snapshot?.version === version) break;
      if (i > 100) throw new Error(`${url} did not reach version ${version}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN);

function runOne(url, perUrlRate, carts, stats) {
  const times = [];
  const requests = carts.map((cart, i) => ({
    method: 'POST', path: '/api/v1/quotes', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ customerId: `LOAD-${i}`, branchId: 'B1', cart }),
    // A 2xx with a missing total is incomplete data and counts as a failure.
    onResponse: (status, body) => {
      if (status < 300) { try { if (!Number.isSafeInteger(JSON.parse(body).totalMinor)) stats.badBody++; } catch { stats.badBody++; } }
    },
  }));
  const instance = autocannon({ url, connections: Math.max(1, Math.round(connections / urls.length)), duration, overallRate: perUrlRate, requests });
  instance.on('response', (_c, _status, _bytes, ms) => times.push(ms));
  return new Promise((resolve, reject) => instance.on('done', (r) => resolve({ r, times })).on('error', reject));
}

const rules = generateRules({ seed, count: ruleCount, products });
const pub = await publish(rules);
await waitForVersion(pub.version);
const carts = generateCarts({ seed, count: cartCount, lines, products });
console.log(`published ${ruleCount} rules (version ${pub.version}); ${cartCount} carts of ${lines} lines; ${rate} rps for ${duration}s over ${urls.length} replica(s)`);

const stats = { badBody: 0 };
const runs = await Promise.all(urls.map((u) => runOne(u, Math.round(rate / urls.length), carts, stats)));
const times = runs.flatMap((x) => x.times).sort((a, b) => a - b);
const sum = (k) => runs.reduce((s, x) => s + x.r[k], 0);
const non2xx = sum('non2xx') + sum('errors') + sum('timeouts') + stats.badBody;
const cpus = os.cpus();
const out = {
  profile: { lines, rules: ruleCount, products, seed, targetRps: rate, durationS: duration, replicas: urls.length, connections },
  machine: `${cpus[0].model.trim()} x${cpus.length}, ${(os.totalmem() / 2 ** 30).toFixed(1)} GiB, ${os.platform()} ${os.release()}, node ${process.version}`,
  responses: times.length, throughputRps: Number((times.length / duration).toFixed(1)),
  latencyMs: { p50: pct(times, 50), p95: pct(times, 95), p99: pct(times, 99), max: times[times.length - 1] },
  non2xx: sum('non2xx'), errors: sum('errors'), timeouts: sum('timeouts'), badBodies: stats.badBody,
};
out.result = non2xx === 0 && times.length > 0 ? 'PASS' : 'FAIL';
out.p95Target50ms = out.latencyMs.p95 <= 50 ? 'met' : 'MISSED';
console.log(JSON.stringify(out, null, 2));
const reportText = `${new Date().toISOString()}\n${JSON.stringify(out, null, 2)}\n`;
fs.writeFileSync(new URL('../docs/load-results.txt', import.meta.url), reportText);
fs.mkdirSync(new URL('../temp/promoengine/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../temp/promoengine/load-results.txt', import.meta.url), reportText);
process.exit(out.result === 'PASS' ? 0 : 1);
