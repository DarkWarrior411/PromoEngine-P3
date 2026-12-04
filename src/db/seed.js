import fs from 'node:fs/promises';
import { withTransaction } from './pool.js';
import { validateRuleSet } from '../services/pricing/rule-validator.js';
import { rulesContentHash } from '../utils/canonical-json.js';

export const SEED_LOCK_ID = 727002;
const DEFAULT_RULES = new URL('./seed-rules.json', import.meta.url);

/** Dev seed: if no rule set is active, create and publish the seed rules. Returns true if it seeded. */
export async function seedIfEmpty(pool, { rulesPath = DEFAULT_RULES } = {}) {
  const rules = JSON.parse(await fs.readFile(rulesPath, 'utf8'));
  const checked = validateRuleSet(rules);
  if (!checked.ok) throw new Error(`Seed rules are invalid: ${JSON.stringify(checked.errors)}`);

  return withTransaction(pool, async (client) => {
    // Transaction-level lock: two replicas starting together seed once.
    await client.query('SELECT pg_advisory_xact_lock($1)', [SEED_LOCK_ID]);
    const { rows } = await client.query("SELECT value FROM system_config WHERE key = 'active_rule_set'");
    if (rows[0]?.value) return false;

    const { rows: vr } = await client.query('SELECT COALESCE(MAX(version), 0) + 1 AS next FROM rule_sets');
    const { rows: ins } = await client.query(
      "INSERT INTO rule_sets (name, version, status, content_hash, published_at) VALUES ('seed', $1, 'PUBLISHED', $2, now()) RETURNING id",
      [vr[0].next, rulesContentHash(rules)],
    );
    const ruleSetId = ins[0].id;
    for (const r of rules) {
      await client.query(
        'INSERT INTO promotion_rules (rule_set_id, rule_id, type, priority, rule_json) VALUES ($1, $2, $3, $4, $5)',
        [ruleSetId, r.id, r.type, r.priority, JSON.stringify(r)],
      );
    }
    await client.query("UPDATE system_config SET value = $1, updated_at = now() WHERE key = 'active_rule_set'", [ruleSetId]);
    return true;
  });
}
