// Trusted visit source (spec 4.2): rows in the visits table.

/** Record a customer visit at a branch. Uses DB clock when visitedAt is omitted. */
export async function recordVisit(db, { customerId, branchId, visitedAt = null }) {
  const { rows } = await db.query(
    `INSERT INTO visits (customer_id, branch_id, visited_at)
     VALUES ($1, $2, COALESCE($3::timestamptz, now()))
     RETURNING id, customer_id, branch_id, visited_at`,
    [customerId, branchId, visitedAt],
  );
  const r = rows[0];
  return {
    id: Number(r.id),
    customerId: r.customer_id,
    branchId: r.branch_id,
    visitedAt: r.visited_at.toISOString(),
  };
}

/** Visits of the customer in the UTC calendar month of asOf. The count includes the current visit if it is recorded. */
export async function countInUtcMonth(db, customerId, asOfIso) {
  const d = new Date(asOfIso);
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
  const { rows } = await db.query(
    'SELECT count(*) AS n FROM visits WHERE customer_id = $1 AND visited_at >= $2 AND visited_at < $3',
    [customerId, start, end],
  );
  return rows[0].n;
}
