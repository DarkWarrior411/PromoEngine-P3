// Money is an integer in minor units. No floats anywhere.

export function assertMinor(value, label = 'amount') {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} must be a safe integer`);
  return value;
}

export function addMinor(a, b) {
  assertMinor(a, 'a');
  assertMinor(b, 'b');
  return assertMinor(a + b, 'sum');
}

/** floor(amount * bp / 10000) for amount >= 0 and 0 <= bp <= 10000. */
export function mulBp(amount, bp) {
  assertMinor(amount, 'amount');
  if (amount < 0) throw new RangeError('amount must not be negative');
  if (!Number.isInteger(bp) || bp < 0 || bp > 10000) throw new RangeError('basis points must be 0..10000');
  const product = amount * bp;
  // The product must stay exact before we divide.
  if (!Number.isSafeInteger(product)) throw new RangeError('amount * basisPoints overflows');
  return Math.floor(product / 10000);
}
