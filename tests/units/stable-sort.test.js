import { cmpStr, cmpArrays, sortBy } from '../../src/utils/stable-sort.js';

describe('stable-sort', () => {
  test('cmpStr uses code-unit order', () => {
    expect(cmpStr('B', 'a')).toBe(-1);
    expect(cmpStr('a', 'a')).toBe(0);
    expect(cmpStr('L10', 'L2')).toBe(-1);
  });

  test('cmpArrays: element order, shorter prefix first', () => {
    expect(cmpArrays(['a'], ['a', 'b'])).toBeLessThan(0);
    expect(cmpArrays(['a', 'c'], ['a', 'b'])).toBeGreaterThan(0);
    expect(cmpArrays(['a'], ['a'])).toBe(0);
  });

  test('sortBy is stable and does not mutate', () => {
    const input = [{ k: 'b', i: 1 }, { k: 'a', i: 2 }, { k: 'b', i: 3 }, { k: 'a', i: 4 }];
    const out = sortBy(input, (x) => x.k);
    expect(out.map((x) => x.i)).toEqual([2, 4, 1, 3]);
    expect(input[0].i).toBe(1);
  });
});
