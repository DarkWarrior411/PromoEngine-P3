// All SQL for rule sets. `db` is a pool or a transaction client.
const COLS = 'id, name, version, status, content_hash AS "contentHash", created_at AS "createdAt", published_at AS "publishedAt"';

export async function createDraft(db, name) {
  const { rows } = await db.query(`INSERT INTO rule_sets (name, status) VALUES ($1, 'DRAFT') RETURNING ${COLS}`, [name]);
  return rows[0];
}

export async function findById(db, id, { lock = false } = {}) {
  const { rows } = await db.query(`SELECT ${COLS} FROM rule_sets WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ?? null;
}

/** Raw stored rules, sorted by rule id. */
export async function listRules(db, ruleSetId) {
  const { rows } = await db.query('SELECT rule_json FROM promotion_rules WHERE rule_set_id = $1 ORDER BY rule_id', [ruleSetId]);
  return rows.map((r) => r.rule_json);
}

/** Replace all rules of a draft. Rules must already be validated. */
export async function replaceRules(db, ruleSetId, rules) {
  await db.query('DELETE FROM promotion_rules WHERE rule_set_id = $1', [ruleSetId]);
  if (!rules.length) return;
  await db.query(
    `INSERT INTO promotion_rules (rule_set_id, rule_id, type, priority, rule_json)
     SELECT $1, u.id, u.type, u.priority, u.json::jsonb FROM unnest($2::text[], $3::text[], $4::int[], $5::text[]) AS u(id, type, priority, json)`,
    [ruleSetId, rules.map((r) => r.id), rules.map((r) => r.type), rules.map((r) => r.priority), rules.map((r) => JSON.stringify(r))],
  );
}

/** Serializes publishers: every publish takes this row lock first. */
export async function lockActivePointer(db) {
  await db.query("SELECT value FROM system_config WHERE key = 'active_rule_set' FOR UPDATE");
}

export async function nextVersion(db) {
  const { rows } = await db.query('SELECT COALESCE(MAX(version), 0) + 1 AS next FROM rule_sets');
  return rows[0].next;
}

export async function markPublished(db, { id, version, contentHash }) {
  const { rows } = await db.query(
    `UPDATE rule_sets SET status = 'PUBLISHED', version = $2, content_hash = $3, published_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [id, version, contentHash],
  );
  return rows[0];
}

export async function setActive(db, id) {
  await db.query("UPDATE system_config SET value = $1, updated_at = now() WHERE key = 'active_rule_set'", [id]);
}

// Sent only on commit; a rollback sends nothing.
export async function notifyPublished(db, id) {
  await db.query("SELECT pg_notify('rule_set_published', $1)", [id]);
}

/** The pointer joined to its rule set, or null when nothing is active. */
export async function getActive(db) {
  const { rows } = await db.query(
    `SELECT r.id, r.version, r.content_hash AS "contentHash" FROM system_config c
     JOIN rule_sets r ON r.id::text = c.value WHERE c.key = 'active_rule_set'`,
  );
  return rows[0] ?? null;
}
