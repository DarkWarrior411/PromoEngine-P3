import { createQuoteRequestSchema } from '../../src/schemas/quote-request.schema.js';
import { loadConfig } from '../../src/config/env.js';

const schema = createQuoteRequestSchema(loadConfig({ DATABASE_URL: 'x' }));
const body = (line = {}) => ({
  customerId: 'CUST-100', branchId: 'BRANCH-04', currency: 'INR',
  cart: { lines: [{ lineId: 'L1', productId: 'SHIRT', categoryId: 'APPAREL', quantity: 2, unitPriceMinor: 2000, ...line }] },
});
const firstPath = (b) => {
  const r = schema.safeParse(b);
  return r.success ? null : r.error.issues[0].path.join('.');
};

describe('quote-request schema', () => {
  test('accepts the spec example', () => {
    expect(schema.safeParse({ ...body(), customerContext: { visitsThisMonth: 4, asOf: '2026-12-04T10:00:00.000Z' } }).success).toBe(true);
  });

  test.each(['#', ':', ',', '|'])('rejects %s in IDs', (ch) => {
    expect(firstPath(body({ lineId: `L${ch}1` }))).toBe('cart.lines.0.lineId');
    expect(firstPath(body({ productId: `P${ch}` }))).toBe('cart.lines.0.productId');
  });

  test('rejects quantity 0, fractions, and limit overflow', () => {
    expect(firstPath(body({ quantity: 0 }))).toBe('cart.lines.0.quantity');
    expect(firstPath(body({ quantity: 1.5 }))).toBe('cart.lines.0.quantity');
    expect(firstPath(body({ quantity: 1001 }))).toBe('cart.lines.0.quantity');
  });

  test('rejects unsafe, float, negative and over-limit prices', () => {
    expect(firstPath(body({ unitPriceMinor: 2 ** 53 }))).toBe('cart.lines.0.unitPriceMinor');
    expect(firstPath(body({ unitPriceMinor: 10.5 }))).toBe('cart.lines.0.unitPriceMinor');
    expect(firstPath(body({ unitPriceMinor: -1 }))).toBe('cart.lines.0.unitPriceMinor');
    expect(firstPath(body({ unitPriceMinor: 10_000_000_001 }))).toBe('cart.lines.0.unitPriceMinor');
  });

  test('rejects duplicate line IDs, too many units, empty cart', () => {
    const dup = body();
    dup.cart.lines.push({ ...dup.cart.lines[0] });
    expect(firstPath(dup)).toBe('cart.lines.1.lineId');
    const many = body();
    many.cart.lines = [1, 2, 3].map((n) => ({ ...many.cart.lines[0], lineId: `L${n}`, quantity: 200 }));
    expect(firstPath(many)).toBe('cart.lines');
    expect(firstPath({ ...body(), cart: { lines: [] } })).toBe('cart.lines');
  });
});
