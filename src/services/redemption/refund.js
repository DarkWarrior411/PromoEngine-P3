// Pure refund maths. Reads only the stored per-unit allocation; never reprices.

/**
 * @param orderLine { allocations: [{unitId, grossMinor, itemDiscountMinor, orderDiscountMinor}] } as stored at redemption
 * @param returnedUnitIds unit IDs being returned
 */
export function computeRefund(orderLine, returnedUnitIds) {
  const byId = new Map(orderLine.allocations.map((u) => [u.unitId, u]));
  const seen = new Set();
  const units = [...returnedUnitIds].sort().map((unitId) => {
    const u = byId.get(unitId);
    if (!u) throw new RangeError(`Unknown unit ${unitId}`);
    if (seen.has(unitId)) throw new RangeError(`Duplicate unit ${unitId}`);
    seen.add(unitId);
    return { unitId, refundMinor: u.grossMinor - u.itemDiscountMinor - u.orderDiscountMinor };
  });
  return { refundMinor: units.reduce((s, u) => s + u.refundMinor, 0), units };
}
