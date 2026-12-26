import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { grandTotalWithDeliveryCompletion } from '../advanced-sales';

/**
 * Supervisor 08:32 PKT 2026-12-26 Team 1 (brain), base 7494839c.
 * Probe-0753 PARTIAL #16 (live PR #230): FURN "2 walnut dining
 * table lun to delivery samet grand total kitna hoga?" answered
 * subtotal £858.00 + "Shipping charge GBP 29" separately — the
 * delivery-inclusive grand total £887 was never computed.
 * Root class: grandTotalWithDeliveryCompletion (compound-facet
 * 1653) triggers on "delivery ke sath / samait / including /
 * mila kar" but NOT on the equally ordinary Roman-Urdu inclusion
 * spellings "samet", "mila ke", or EN "delivered total", so the
 * money facet silently drops for those phrasings on every
 * ordering tenant. Generic core fix, no tenant phrase patch.
 */
const FURN_KB = [
  '[DEMO CasaLiving Test Furniture Store] DEMO test store. Furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 429.00\nVariant: 6-seater | Price: GBP 429.00 | Availability: In stock',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 4-seater | Price: GBP 349.00 | Availability: In stock',
  '[Delivery policy] Furniture delivery costs GBP 29 per order and takes 7-10 days.',
].join('\n\n');
const REST_KB = `[DEMO OliveTable Test Restaurant] DEMO test restaurant. Italian restaurant, prices in euros, located in Berlin, Germany.

[Margherita Pizza] Dish: Margherita Pizza
Price: EUR 12.50
Details: Tomato, mozzarella and fresh basil.

[Tiramisu] Dish: Tiramisu
Price: EUR 6.50
Details: Classic Italian dessert with coffee and mascarpone.

[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.`;
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.`;
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const FURN: any = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture', industry: 'Furniture store' };
const REST: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const WAG: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable/i;

describe('sup0832 grand total: samet/mila-ke inclusion spellings compute the delivered total', () => {
  it('exact probe-0753 #16 FURN delivery samet grand total = 887', async () => {
    const out = await ask('2 walnut dining table lun to delivery samet grand total kitna hoga?', FURN_KB, FURN);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toContain('858');
    expect(out.responseText).toContain('887');
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant ELEC shipping samet total = 32.97', async () => {
    const out = await ask('2 usb-c cable lun to shipping samet total kitna hoga?', ELEC_KB, ELEC);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toContain('25.98');
    expect(out.responseText).toContain('32.97');
  });
  it('variant REST delivery mila ke total = 27.95', async () => {
    const out = await ask('2 margherita pizza ka total delivery mila ke kitna hoga?', REST_KB, REST);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toContain('27.95');
  });
  it('variant EN delivered total = 27.95', async () => {
    const out = await ask('what is the delivered total for 2 margherita pizza?', REST_KB, REST);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toContain('27.95');
  });
  it('variant FURN shipping charges samet grand total = 887', async () => {
    const out = await ask('2 walnut dining table ka grand total shipping charges samet bata do', FURN_KB, FURN);
    console.log('G5 =>', out.responseText);
    expect(out.responseText).toContain('887');
  });
  it('free-shipping tenant samet: grand total stays subtotal, free named', async () => {
    const out = await ask('2 xl pet cooling mat lun to delivery samet grand total kitna hoga?', WAG_KB, WAG);
    console.log('G6 =>', out.responseText);
    expect(out.responseText).toContain('129.90');
    expect(out.responseText).toMatch(/free/i);
  });
  it('over free threshold samet: no charge added', async () => {
    const out = await ask('3 margherita pizza ka total delivery samet kitna hoga?', REST_KB, REST);
    console.log('G7 =>', out.responseText);
    expect(out.responseText).toContain('37.50');
    expect(out.responseText).not.toContain('40.45');
  });
});

describe('sup0832 grand total guards: plain/negated totals untouched', () => {
  it('plain total without delivery ask: no grand-total append', async () => {
    const out = await ask('2 walnut dining table ka total kitna hoga?', FURN_KB, FURN);
    console.log('G8 =>', out.responseText);
    expect(out.responseText).toContain('858');
    expect(out.responseText).not.toContain('887');
  });
  it('negated inclusion: delivery samet nahi, sirf product total', async () => {
    const out = await ask('2 walnut dining table ka total batao, delivery samet nahi chahiye sirf product ka', FURN_KB, FURN);
    console.log('G9 =>', out.responseText);
    expect(out.responseText).toContain('858');
    expect(out.responseText).not.toContain('887');
  });
  it('unit: dropped subtotal + false price decline replaces, never contradicts', () => {
    const c = grandTotalWithDeliveryCompletion(
      '2 walnut dining table lun to delivery samet grand total kitna hoga?',
      FURN_KB, 'roman-urdu' as any,
      'walnut dining table samet grand total hoga ki price yahan listed nahi hai, is liye main andaza nahi lagaunga.');
    expect(c?.replace).toContain('858');
    expect(c?.replace).toContain('887');
    expect(c?.append).toBeNull();
  });
  it('delivery timing ask is not a grand-total ask', async () => {
    const out = await ask('walnut dining table ki delivery kitne din mein hoti hai?', FURN_KB, FURN);
    console.log('G10 =>', out.responseText);
    expect(out.responseText).toMatch(/7-10|7–10/);
    expect(out.responseText).not.toContain('887');
  });
});
