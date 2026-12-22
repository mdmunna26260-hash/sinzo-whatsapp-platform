import { describe, expect, it } from 'vitest';
import { isGroundedRewrite } from '../src/lib/bot/ai-grounding';

describe('grounded Gemini reply validation', () => {
  it('accepts a style rewrite when all grounded figures and links are preserved', () => {
    expect(isGroundedRewrite('Price ৳1,250. Available: 30 / 32. https://sinzo.example/item', 'Ei item-er dam ৳1,250. Size 30 / 32 paben: https://sinzo.example/item')).toBe(true);
  });

  it('rejects a reply that changes or drops a price, size, or URL', () => {
    expect(isGroundedRewrite('Price ৳1,250. Size 30. https://sinzo.example/item', 'Price ৳1,200. Size 30. https://sinzo.example/item')).toBe(false);
    expect(isGroundedRewrite('Size 30 / 32', 'Size 30')).toBe(false);
    expect(isGroundedRewrite('Visit https://sinzo.example/item', 'Visit our website')).toBe(false);
  });

  it('rejects added numeric claims, empty output, and oversized output', () => {
    expect(isGroundedRewrite('Delivery available', 'Delivery in 24 hours')).toBe(false);
    expect(isGroundedRewrite('Hello', '  ')).toBe(false);
    expect(isGroundedRewrite('Hello', 'x'.repeat(1201))).toBe(false);
  });
});
