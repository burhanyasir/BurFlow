import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Fasttrack basket/catalogue dec30 — UNSEEN shapes (not the
 * live probe wordings): mixed baskets per vertical and
 * single form-noun price asks (consultant class) across
 * dentist / restaurant / consultant. Generic core proof:
 * no product or business name is special-cased.
 */
function ask(message: string, dump: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

const FASHION_KB = [
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95',
  '[Wool Scarf] Product: Wool Scarf\nPrice: EUR 24.95\nVariant: Default | Price: EUR 24.95',
  '[Leather Boots] Product: Leather Boots\nPrice: EUR 129.95\nVariant: Default | Price: EUR 129.95',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
const FASHION: any = { companyName: 'TrailShop', businessType: 'ecommerce' };

const ELECTRONICS_KB = [
  '[Wireless Speaker] Product: Wireless Speaker\nPrice: USD 149.97\nVariant: Default | Price: USD 149.97',
  '[Braided USB Cable] Product: Braided USB Cable\nPrice: USD 12.99\nVariant: Default | Price: USD 12.99',
  '[Wireless Earbuds] Product: Wireless Earbuds\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99',
].join('\n\n');
const ELECTRONICS: any = { companyName: 'VoltStore', businessType: 'ecommerce' };

const RESTAURANT_KB = [
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: GBP 12.50\nVariant: Default | Price: GBP 12.50',
  '[Garlic Bread] Dish: Garlic Bread\nPrice: GBP 4.50\nVariant: Default | Price: GBP 4.50',
  '[Tiramisu] Dish: Tiramisu\nPrice: GBP 6.95\nVariant: Default | Price: GBP 6.95',
].join('\n\n');
const RESTAURANT: any = { companyName: 'Bella', businessType: 'restaurant' };

const CONSULTANT_KB = [
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nVariant: Default | Price: USD 150.00',
  '[Operations Audit] Service: Operations Audit\nPrice: USD 400.00\nVariant: Default | Price: USD 400.00',
].join('\n\n');
const CONSULTANT: any = { companyName: 'NorthPeak', businessType: 'consultant' };

const DENTIST_KB = [
  '[Implant Consultation] Service: Implant Consultation\nPrice: GBP 80.00\nVariant: Default | Price: GBP 80.00',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nVariant: Default | Price: GBP 299.00',
].join('\n\n');
const DENTIST: any = { companyName: 'BrightSmile', businessType: 'dentist' };

describe('unseen mixed baskets per vertical', () => {
  it('fashion: 2 jackets + 3 scarves exact combined total', async () => {
    const out = await ask(
      '2 denim jacket aur 3 wool scarf ka total kitna hoga?',
      FASHION_KB, FASHION);
    // 2 x 79.95 + 3 x 24.95 = 159.90 + 74.85 = 234.75
    expect(out.responseText).toMatch(/234\.75/);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });

  it('electronics: 1 speaker + 2 cables exact combined total', async () => {
    const out = await ask(
      '1 wireless speaker aur 2 braided usb cable ka total kitna hoga?',
      ELECTRONICS_KB, ELECTRONICS);
    // 149.97 + 2 x 12.99 = 175.95
    expect(out.responseText).toMatch(/175\.95/);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });

  it('restaurant: 2 pizzas + 1 garlic bread exact combined total', async () => {
    const out = await ask(
      '2 margherita pizza aur 1 garlic bread ka total kitna hoga?',
      RESTAURANT_KB, RESTAURANT);
    // 2 x 12.50 + 4.50 = 29.50
    expect(out.responseText).toMatch(/29\.50/);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });

  it('three-item basket: jacket + scarf + boots', async () => {
    const out = await ask(
      '1 denim jacket, 1 wool scarf aur 1 leather boots ka total kitna hoga?',
      FASHION_KB, FASHION);
    // 79.95 + 24.95 + 129.95 = 234.85
    expect(out.responseText).toMatch(/234\.85/);
  });
});

describe('unseen single form-noun price asks (consultant class)', () => {
  it('consultant: single strategy session price, not a decline', async () => {
    const out = await ask(
      'strategy session ki price kitni hai?', CONSULTANT_KB, CONSULTANT);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(
      /not listed|listed nahi|don.t have|nahi hai/i);
  });

  it('consultant: 2 strategy sessions still total 300', async () => {
    const out = await ask(
      '2 strategy session ka total kitna hoga?', CONSULTANT_KB, CONSULTANT);
    expect(out.responseText).toMatch(/300/);
  });

  it('dentist: single implant session price', async () => {
    const out = await ask(
      'implant session ki price kitni hai?', DENTIST_KB, DENTIST);
    expect(out.responseText).toMatch(/80/);
    expect(out.responseText).not.toMatch(/not listed|listed nahi/i);
  });

  it('restaurant: single margherita serving price', async () => {
    const out = await ask(
      'margherita serving ki price kitni hai?', RESTAURANT_KB, RESTAURANT);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).not.toMatch(/not listed|listed nahi/i);
  });
});
