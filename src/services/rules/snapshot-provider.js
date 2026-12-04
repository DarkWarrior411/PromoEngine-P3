// Per-replica compiled rule snapshot (spec 3.6, plan 2.8). The quote path calls only current().
import pg from 'pg';
import { rulesContentHash } from '../../utils/canonical-json.js';
import { NotFoundError } from '../../utils/errors.js';
import { compileRuleSet } from '../pricing/rule-compiler.js';
import { validateRuleSet } from '../pricing/rule-validator.js';

const CHANNEL = 'rule_set_published';

export function createSnapshotProvider({
  pool, databaseUrl, pollMs = 1000, ruleSetRepo, logger, replicaId = 'local', listen = true, cacheSize = 20,
}) {
  let snap = null;
  let lastRefreshAt = null;
  let lastError = null;
  let chain = Promise.resolve(); // loads run one at a time
  let pollTimer = null;
  let retryTimer = null;
  let listener = null;
  let backoffMs = 100;
  let stopped = false;
  const cache = new Map(); // ruleSetId -> compiled, LRU by insertion order

  /** Load, verify and compile one published rule set. Used by refresh, replay and redemption. `db` lets a transaction reuse its own client. */
  async function loadCompiledById(ruleSetId, db = pool) {
    const hit = cache.get(ruleSetId);
    if (hit) {
      cache.delete(ruleSetId);
      cache.set(ruleSetId, hit);
      return hit;
    }
    const row = await ruleSetRepo.findById(db, ruleSetId);
    if (!row || row.status !== 'PUBLISHED') throw new NotFoundError(`Published rule set ${ruleSetId} not found`, 'RULE_SET_NOT_FOUND');
    const raw = await ruleSetRepo.listRules(db, ruleSetId);
    if (rulesContentHash(raw) !== row.contentHash) throw new Error(`Content hash mismatch for rule set ${ruleSetId}`);
    const checked = validateRuleSet(raw);
    if (!checked.ok) throw new Error(`Rule set ${ruleSetId} no longer validates`);
    const compiled = compileRuleSet({ ruleSetId, version: row.version, contentHash: row.contentHash, rules: checked.rules });
    cache.set(ruleSetId, compiled);
    if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    return compiled;
  }

  async function doRefresh() {
    try {
      const active = await ruleSetRepo.getActive(pool);
      if (active && (!snap || active.version > snap.version)) {
        const compiled = await loadCompiledById(active.id);
        snap = Object.freeze({ ruleSetId: active.id, version: compiled.version, contentHash: compiled.contentHash, compiled });
        logger?.info('rule snapshot refreshed', { version: snap.version });
      }
      lastRefreshAt = new Date().toISOString();
      lastError = null;
      return true;
    } catch (err) {
      // Keep the last good snapshot; the next poll retries.
      lastError = err.message;
      logger?.error('rule snapshot refresh failed', { error: err.message });
      return false;
    }
  }

  const refresh = () => {
    chain = chain.then(doRefresh);
    return chain;
  };

  function dropListener(c) {
    if (listener !== c) return;
    listener = null;
    c.removeAllListeners();
    c.on('error', () => {});
    c.end().catch(() => {});
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connectListener();
    }, backoffMs);
    retryTimer.unref();
    backoffMs = Math.min(backoffMs * 2, 5000);
  }

  async function connectListener() {
    if (stopped) return;
    const c = new pg.Client({ connectionString: databaseUrl });
    listener = c;
    c.on('error', () => dropListener(c));
    c.on('end', () => dropListener(c));
    c.on('notification', () => { refresh(); });
    try {
      await c.connect();
      await c.query(`LISTEN ${CHANNEL}`);
      backoffMs = 100;
      await refresh(); // anything published while we were disconnected
    } catch {
      dropListener(c);
    }
  }

  return {
    async start() {
      stopped = false;
      await refresh();
      if (listen) await connectListener();
      pollTimer = setInterval(refresh, pollMs);
      pollTimer.unref();
    },
    async stop() {
      stopped = true;
      clearInterval(pollTimer);
      clearTimeout(retryTimer);
      const c = listener;
      listener = null;
      if (c) {
        c.removeAllListeners();
        c.on('error', () => {});
        await c.end().catch(() => {});
      }
      await chain;
    },
    /** Frozen { ruleSetId, version, contentHash, compiled } or null before the first publish. */
    current: () => snap,
    refresh,
    status: () => ({ replicaId, version: snap?.version ?? null, lastRefreshAt, lastError }),
    loadCompiledById,
  };
}
