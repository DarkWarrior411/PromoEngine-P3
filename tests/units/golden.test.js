import fs from 'node:fs';
import { evaluateCase } from '../../harness/invariant-checker.js';

const pack = JSON.parse(fs.readFileSync(new URL('../../harness/golden-carts.json', import.meta.url), 'utf8'));

describe('golden pack', () => {
  test('is locally authored with at least 40 cases and unique IDs', () => {
    expect(pack.note).toMatch(/not Aptos-supplied/);
    expect(pack.cases.length).toBeGreaterThanOrEqual(40);
    expect(new Set(pack.cases.map((c) => c.id)).size).toBe(pack.cases.length);
  });

  test.each(pack.cases.map((c) => [c.id, c]))('%s', (_id, c) => {
    const r = evaluateCase(c);
    expect(r.failures).toEqual([]);
  });

  test('G01-G08: greedy is strictly worse and the oracle confirms the optimizer', () => {
    for (let n = 1; n <= 8; n++) {
      const c = pack.cases.find((x) => x.id === `G0${n}`);
      expect(c.greedyFailure).toBe(true);
      const r = evaluateCase(c);
      expect(r.greedyTotal).toBeGreaterThan(r.total);
      expect(r.oracleTotal).toBe(r.total);
      expect(r.total).toBe(c.expectedTotalMinor);
    }
  });
});
