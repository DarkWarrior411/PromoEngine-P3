// Spawns real `node src/server.js` processes (two replicas) against the test database.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const PORTS = [25331, 25332];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch + JSON. Returns { status, body }. */
export async function http(url, method, path, body, headers = {}) {
  const res = await fetch(`${url}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function waitHealthy(url, child, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error(`replica at ${url} exited with ${child.exitCode}`);
    try {
      if ((await fetch(`${url}/api/v1/health`)).ok) return;
    } catch { /* not listening yet */ }
    await sleep(100);
  }
  throw new Error(`replica at ${url} not healthy in ${timeoutMs} ms`);
}

/** Start one process per port. Call after the database is reset. stop() kills them all. */
export async function startReplicas(ports = PORTS) {
  const children = ports.map((port, i) => spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), REPLICA_ID: `replica-${i + 1}`, LOG_LEVEL: 'silent', POLL_MS: '200', PG_POOL_MAX: '10' },
  }));
  const urls = ports.map((p) => `http://localhost:${p}`);
  const stop = async () => {
    await Promise.all(children.map((c) => (c.exitCode !== null ? null : new Promise((res) => { c.once('exit', res); c.kill(); }))));
  };
  try {
    await Promise.all(urls.map((u, i) => waitHealthy(u, children[i])));
  } catch (err) {
    await stop();
    throw err;
  }
  return { urls, stop, pids: children.map((c) => c.pid) };
}

/** Wait until every replica reports `version` in /health. */
export async function waitForVersion(urls, version, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  for (const url of urls) {
    for (;;) {
      if ((await http(url, 'GET', '/health')).body.snapshot?.version === version) break;
      if (Date.now() > end) throw new Error(`${url} did not reach version ${version}`);
      await sleep(25);
    }
  }
}

let pubSeq = 0;

/** Create a draft, put rules, publish through `url`. Returns the publish body. */
export async function publish(url, rules) {
  const draft = await http(url, 'POST', '/admin/rule-sets', { name: 'functional' });
  const put = await http(url, 'PUT', `/admin/rule-sets/${draft.body.id}/rules`, { rules });
  if (put.status !== 200) throw new Error(`PUT rules: ${JSON.stringify(put.body)}`);
  const pub = await http(url, 'POST', `/admin/rule-sets/${draft.body.id}/publish`, undefined, { 'idempotency-key': `func-pub-${++pubSeq}` });
  if (pub.status !== 200) throw new Error(`publish: ${JSON.stringify(pub.body)}`);
  return pub.body;
}
