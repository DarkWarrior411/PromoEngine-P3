import { allocateLargestRemainder as alloc } from '../../src/services/pricing/discount-allocator.js';

describe('allocateLargestRemainder', () => {
  test('1000 over three equal weights is 333, 333, 334', () => {
    expect(alloc(1000, [1000, 1000, 1000])).toEqual([333, 333, 334]);
  });
  test('ties go to the last index, one unit at a time', () => {
    expect(alloc(2, [1, 1, 1])).toEqual([0, 1, 1]);
  });
  test('larger remainder wins over position', () => {
    expect(alloc(10, [1, 2, 3, 4])).toEqual([1, 2, 3, 4]);
    expect(alloc(1, [3, 1])).toEqual([1, 0]);
  });
  test('zero total, zero weights, single weight', () => {
    expect(alloc(0, [5, 5])).toEqual([0, 0]);
    expect(alloc(0, [0, 0])).toEqual([0, 0]);
    expect(alloc(7, [7])).toEqual([7]);
  });
  test('rejects total above the weights, negatives and unsafe values', () => {
    expect(() => alloc(11, [5, 5])).toThrow(RangeError);
    expect(() => alloc(1, [0, 0])).toThrow(RangeError);
    expect(() => alloc(-1, [5])).toThrow(RangeError);
    expect(() => alloc(1, [-1, 5])).toThrow(RangeError);
    expect(() => alloc(1.5, [5])).toThrow(RangeError);
  });
  test('huge values use the BigInt path exactly', () => {
    const w = [9_000_000_000_000_000, 3, 1_000_000_007];
    const total = 8_999_999_999_999_999;
    const out = alloc(total, w);
    expect(out.reduce((s, x) => s + x, 0)).toBe(total);
    out.forEach((x, i) => expect(x).toBeLessThanOrEqual(w[i]));
  });
  test('property: exact sum, each within [0, weight] (2000 seeded cases)', () => {
    let s = 12345;
    const rnd = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n; };
    for (let t = 0; t < 2000; t++) {
      const w = Array.from({ length: 1 + rnd(8) }, () => (rnd(4) === 0 ? 0 : rnd(5000)));
      const sum = w.reduce((a, b) => a + b, 0);
      const total = sum === 0 ? 0 : rnd(sum + 1);
      const out = alloc(total, w);
      expect(out.reduce((a, b) => a + b, 0)).toBe(total);
      out.forEach((x, i) => { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(w[i]); });
    }
  });
});
