// The only implementation of order-level semantics (plan 2.5). Optimizer and engine both call it.

/**
 * @param pattern an ORDER_THRESHOLD pattern (pattern.order is set)
 * @returns {{eligible: boolean, basisAmountMinor: number, discountMinor: number}} discount is 0 when not eligible
 */
export function evaluateOrder(pattern, lineGross, lineItemDiscount) {
  const o = pattern.order;
  let scopeGross = 0;
  let scopeNet = 0;
  for (const i of o.scopeLineIdx) {
    scopeGross += lineGross[i];
    scopeNet += lineGross[i] - lineItemDiscount[i];
  }
  const basisAmountMinor = o.basis === 'ORIGINAL_SUBTOTAL' ? scopeGross : scopeNet;
  if (basisAmountMinor < o.minimum) return { eligible: false, basisAmountMinor, discountMinor: 0 };
  // BigInt: scopeNet * bp can pass 2^53 for large carts.
  const raw = o.discountType === 'FIXED' ? o.amountMinor : Number(BigInt(scopeNet) * BigInt(o.basisPoints) / 10000n);
  return { eligible: true, basisAmountMinor, discountMinor: Math.min(raw, scopeNet) };
}
