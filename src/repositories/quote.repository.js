// All SQL for quotes. `db` is a pool or a transaction client.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => UUID_RE.test(v);

export async function insert(db, q) {
  const { rows } = await db.query(
    `INSERT INTO quotes (customer_id, branch_id, rule_set_id, rule_version, content_hash, cart_snapshot, result_json, total_minor)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at AS "createdAt"`,
    [q.customerId, q.branchId, q.ruleSetId, q.ruleVersion, q.contentHash, JSON.stringify(q.cartSnapshot), JSON.stringify(q.result), q.result.totalMinor],
  );
  return rows[0];
}

/** `ttlMinutes` adds an `expired` flag computed with the DB clock. */
export async function findById(db, id, { lock = false, ttlMinutes = null } = {}) {
  if (!isUuid(id)) return null;
  const { rows } = await db.query(
    `SELECT id, customer_id AS "customerId", branch_id AS "branchId", rule_set_id AS "ruleSetId", rule_version AS "ruleVersion",
            content_hash AS "contentHash", cart_snapshot AS "cartSnapshot", result_json AS result, total_minor AS "totalMinor",
            created_at AS "createdAt", (created_at < now() - make_interval(mins => $2::int)) AS expired
     FROM quotes WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
    [id, ttlMinutes ?? 0],
  );
  return rows[0] ?? null;
}
