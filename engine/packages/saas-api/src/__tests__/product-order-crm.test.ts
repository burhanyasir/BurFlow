import { describe, expect, it } from 'vitest';
import { sanitizeOrderContext } from '../routes/chat';

// Phase 1B batch A: product context preserved into the CRM lead.
describe('sanitizeOrderContext', () => {
  it('keeps a grounded order context', () => {
    expect(sanitizeOrderContext({
      intent: 'order', productTitle: 'Dog Cooling Vest', price: 'A$59.95',
      url: 'https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
      variants: ['S', 'M', 'L'], nextStep: 'product-link',
    })).toMatchObject({
      intent: 'order', productTitle: 'Dog Cooling Vest',
      nextStep: 'product-link',
    });
  });

  it('drops non-http URLs, unknown intents and junk fields', () => {
    expect(sanitizeOrderContext({ intent: 'order', url: 'javascript:alert(1)' })?.url)
      .toBeUndefined();
    expect(sanitizeOrderContext({ intent: 'hack', productTitle: 'X' })).toBeUndefined();
    expect(sanitizeOrderContext(null)).toBeUndefined();
    expect(sanitizeOrderContext('order')).toBeUndefined();
    const capped = sanitizeOrderContext({
      intent: 'product', productTitle: 'x'.repeat(500), nextStep: 'evil',
    })!;
    expect(String(capped.productTitle)).toHaveLength(120);
    expect(capped.nextStep).toBeUndefined();
  });
});
