// Largest-remainder allocation in integer minor units (spec 6.2).
import { assertMinor } from '../../utils/money.js';

/** Split `total` over `weights`; the sum is exact and no share exceeds its weight. Ties go to the last index. */
export function allocateLargestRemainder(total, weights) {
  assertMinor(total, 'total');
  weights.forEach((w) => {
    if (!Number.isSafeInteger(w) || w < 0) throw new RangeError('weights must be non-negative safe integers');
  });
  if (total < 0) throw new RangeError('total must not be negative');
  const sum = weights.reduce((s, w) => s + BigInt(w), 0n);
  if (BigInt(total) > sum) throw new RangeError('total exceeds the sum of weights');
  if (total === 0) return weights.map(() => 0);

  const T = BigInt(total);
  const shares = weights.map((w) => (T * BigInt(w)) / sum);
  const rems = weights.map((w) => (T * BigInt(w)) % sum);
  let left = Number(T - shares.reduce((s, x) => s + x, 0n));
  const order = weights.map((_, i) => i).sort((a, b) => (rems[a] === rems[b] ? b - a : rems[a] > rems[b] ? -1 : 1));
  const out = shares.map(Number);
  for (const i of order) {
    if (left === 0) break;
    out[i] += 1;
    left -= 1;
  }
  return out;
}
