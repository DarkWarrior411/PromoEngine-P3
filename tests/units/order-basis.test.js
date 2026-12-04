import { evaluateOrder } from '../../src/services/pricing/order-basis.js';

const p = (o) => ({ order: { basis: 'POST_ITEM_DISCOUNT_SUBTOTAL', minimum: 1000, discountType: 'FIXED', amountMinor: 200, basisPoints: 0, scopeLineIdx: [0, 1], ...o } });

describe('evaluateOrder', () => {
  test('threshold edge: basis equal to the minimum is eligible', () => {
    expect(evaluateOrder(p(), [600, 400], [0, 0])).toEqual({ eligible: true, basisAmountMinor: 1000, discountMinor: 200 });
    expect(evaluateOrder(p(), [600, 399], [0, 0]).eligible).toBe(false);
    expect(evaluateOrder(p(), [600, 399], [0, 0]).discountMinor).toBe(0);
  });
  test('POST basis uses net, ORIGINAL basis uses gross', () => {
    expect(evaluateOrder(p(), [600, 400], [100, 0]).eligible).toBe(false);
    const orig = p({ basis: 'ORIGINAL_SUBTOTAL' });
    expect(evaluateOrder(orig, [600, 400], [100, 0])).toEqual({ eligible: true, basisAmountMinor: 1000, discountMinor: 200 });
  });
  test('percent is floored on the net; fixed is capped at the net', () => {
    expect(evaluateOrder(p({ discountType: 'PERCENT', basisPoints: 1250 }), [600, 401], [0, 0]).discountMinor).toBe(125);
    expect(evaluateOrder(p({ basis: 'ORIGINAL_SUBTOTAL', minimum: 0, amountMinor: 900 }), [600, 400], [600, 100]).discountMinor).toBe(300);
  });
  test('scope limits the lines counted; percent math stays exact above 2^53', () => {
    expect(evaluateOrder(p({ scopeLineIdx: [1] }), [600, 400], [0, 0]).eligible).toBe(false);
    const big = p({ discountType: 'PERCENT', basisPoints: 9999, minimum: 0, scopeLineIdx: [0] });
    expect(evaluateOrder(big, [5_000_000_000_000], [0]).discountMinor).toBe(4_999_500_000_000);
  });
});
