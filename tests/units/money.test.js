import { assertMinor, addMinor, mulBp } from '../../src/utils/money.js';

describe('money', () => {
  test('assertMinor rejects non-integers and unsafe integers', () => {
    expect(() => assertMinor(1.5)).toThrow(RangeError);
    expect(() => assertMinor('5')).toThrow(RangeError);
    expect(() => assertMinor(NaN)).toThrow(RangeError);
    expect(() => assertMinor(2 ** 53)).toThrow(RangeError);
    expect(assertMinor(-3)).toBe(-3);
  });

  test('addMinor rejects overflow', () => {
    expect(addMinor(2, 3)).toBe(5);
    expect(() => addMinor(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError);
  });

  test('mulBp floors and validates', () => {
    expect(mulBp(2000, 4000)).toBe(800);
    expect(mulBp(999, 3333)).toBe(332);
    expect(mulBp(5, 10000)).toBe(5);
    expect(() => mulBp(100, 10001)).toThrow(RangeError);
    expect(() => mulBp(100, 1.5)).toThrow(RangeError);
    expect(() => mulBp(-1, 100)).toThrow(RangeError);
  });

  test('mulBp rejects products beyond 2^53', () => {
    expect(() => mulBp(Number.MAX_SAFE_INTEGER, 10000)).toThrow(RangeError);
    expect(mulBp(10_000_000_000, 10000)).toBe(10_000_000_000);
  });
});
