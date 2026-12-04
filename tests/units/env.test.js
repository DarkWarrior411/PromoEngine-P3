import { loadConfig } from '../../src/config/env.js';

describe('env', () => {
  test('missing DATABASE_URL gives a clear error', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  test('applies defaults and freezes', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://x' });
    expect(c.MAX_UNITS).toBe(500);
    expect(c.CURRENCY).toBe('INR');
    expect(c.TRUST_CLIENT_CONTEXT).toBe(false);
    expect(Object.isFrozen(c)).toBe(true);
  });

  test('lists every bad key', () => {
    expect(() => loadConfig({ DATABASE_URL: 'x', PORT: 'abc', MAX_LINES: '-1' })).toThrow(/PORT.*MAX_LINES/);
  });
});
