import { canonicalize, sha256Hex } from '../../src/utils/canonical-json.js';

describe('canonical-json', () => {
  test('hash does not depend on key order', () => {
    const a = { b: 1, a: { y: [1, 2], x: null } };
    const b = { a: { x: null, y: [1, 2] }, b: 1 };
    expect(canonicalize(a)).toBe(canonicalize(b));
    expect(sha256Hex(canonicalize(a))).toBe(sha256Hex(canonicalize(b)));
  });

  test('array order matters', () => {
    expect(canonicalize([1, 2])).not.toBe(canonicalize([2, 1]));
  });

  test('skips undefined, rejects non-finite', () => {
    expect(canonicalize({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(() => canonicalize({ a: Infinity })).toThrow(TypeError);
  });

  test('sha256 known value', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
