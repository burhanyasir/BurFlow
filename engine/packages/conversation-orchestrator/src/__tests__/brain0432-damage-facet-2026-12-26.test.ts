import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0432 (03:53 PKT 2026-12-26 live probe #19, PR #230):
 * FURN damage-on-delivery ask -> garbled geography/shipping
 * answer, damage policy never addressed. Root class: the
 * damage-EVENT facet ("damage ho jaye", "damage during
 * delivery") is not in the faulty/damaged lexeme set, and the
 * word "delivery" routes the turn to shipping/geography, so
 * the policy half is dropped. Typed fix, core-generic every
 * tenant: a damage event in an arrival/delivery/hypothetical
 * context is the faulty/damaged policy facet — answered from
 * the tenant's own listed damaged record, honest not-listed
 * when absent, never a shipping-only answer. A genuine
 * shipping charge/time half beside it stays a compound ask
 * and both halves answer.
 */
const FURN_KB = `[DEMO Havenwood Test Furniture Store] DEMO test store for BurFlow evaluation. Furniture, prices in pounds sterling, shipping within the United Kingdom.

[Oak Dining Table] Product: Oak Dining Table
Price: GBP 349.00
Variant: Default | Price: GBP 349.00 | Availability: In stock

[Walnut Dining Table] Product: Walnut Dining Table
Price: GBP 429.00
Variant: Default | Price: GBP 429.00 | Availability: In stock

[Shipping policy] Shipping within the United Kingdom costs GBP 29 per order. Delivery takes 5-10 business days. We ship to UK addresses only.

[Returns policy] Returns are accepted within 30 days of delivery. If your item arrives damaged, contact us with a photo within 48 hours for a free replacement or refund.`;
const FASHION_KB = `[DEMO Modehaus Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days within the European Union. We ship to EU countries only.

[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.`;
const ELECTRONICS_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Delivery takes 2-4 business days. We ship to US addresses only.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns policy] Wrong-size exchange within 30 days of delivery, customer pays return postage and the replacement is sent free. If your item arrives faulty or damaged, send a photo and we will offer a refund or replacement.',
].join('\n\n');
// KB wording with the bare noun: "damage during delivery".
const DAMAGE_NOUN_KB = `[DEMO Havenwood Test Furniture Store] Furniture, prices in pounds, shipping within the United Kingdom.

[Oak Dining Table] Product: Oak Dining Table
Price: GBP 349.00
Variant: Default | Price: GBP 349.00 | Availability: In stock

[Shipping policy] Shipping within the United Kingdom costs GBP 29 per order. Delivery takes 5-10 business days.

[Damage policy] For damage during delivery, send a photo within 48 hours and we will arrange a replacement or refund.`;
const FURN: any = { companyName: 'DEMO Havenwood Test Furniture Store', businessType: 'furniture', industry: 'Furniture store' };
const FASHION: any = { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion', industry: 'Fashion clothing store' };
const ELECTRONICS: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable/i;

describe('brain0432 #19 damage-event facet is not a shipping ask', () => {
  it('exact-shape RU furniture: damage policy, never shipping/geography only', async () => {
    const out = await ask('agar table delivery mein damage ho kar aaye to kya hoga?', FURN_KB, FURN);
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/replacement|refund/i);
    expect(out.responseText).not.toMatch(/shipping sirf|mere paas listed nahi hai — shipping/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU variant without agar: table delivery ke doran damage', async () => {
    const out = await ask('table delivery ke doran damage ho jaye to kya hoga?', FURN_KB, FURN);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/replacement|refund/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN damage noun: what happens if there is damage during delivery?', async () => {
    const out = await ask('what happens if there is damage during delivery?', FURN_KB, FURN);
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/replacement|refund/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN damaged neighbour still works', async () => {
    const out = await ask('what if the table arrives damaged on delivery?', FURN_KB, FURN);
    console.log('D4 =>', out.responseText);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/replacement|refund/i);
  });
  it('WagBreeze generic: vest delivery par damage ho jaye to?', async () => {
    const out = await ask('vest delivery par damage ho jaye to kya hoga?', WAG_KB, STORE);
    console.log('D5 =>', out.responseText);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/replacement|refund/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('KB bare-noun damage record is quoted, not declined', async () => {
    const out = await ask('agar table delivery par damage ho jaye to kya hoga?', DAMAGE_NOUN_KB, FURN);
    console.log('D6 =>', out.responseText);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/replacement|refund/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('no damaged record listed: honest, exchange scoped, no shipping-only', async () => {
    const out = await ask('jacket delivery par damage ho jaye to kya hoga?', FASHION_KB, FASHION);
    console.log('D7 =>', out.responseText);
    expect(out.responseText).toMatch(/listed nahi|not listed|exchange/i);
    expect(out.responseText).not.toMatch(/postage store ki taraf se hai/i);
    expect(out.responseText).not.toMatch(/^Shipping charge/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('electronics: damage + replacement ask quotes return/warranty, no invented replacement', async () => {
    const out = await ask('headphones delivery par damage ho jayein to replacement milega?', ELECTRONICS_KB, ELECTRONICS);
    console.log('D8 =>', out.responseText);
    expect(out.responseText).toMatch(/30|warranty|2-year|2 saal/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('compound: damage half + delivery-charge half both answer', async () => {
    const out = await ask('table damage ho jaye to kya hoga, aur delivery charge kitna hai?', FURN_KB, FURN);
    console.log('D9 =>', out.responseText);
    expect(out.responseText).toMatch(/replacement|refund/i);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain0432 neighbours unchanged', () => {
  it('plain delivery charge: GBP 29, no damage policy recital', async () => {
    const out = await ask('delivery charge kitna hai?', FURN_KB, FURN);
    console.log('N1 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).not.toMatch(/replacement/i);
  });
  it('plain delivery time: 5-10 days', async () => {
    const out = await ask('delivery kitne din mein hogi?', FURN_KB, FURN);
    console.log('N2 =>', out.responseText);
    expect(out.responseText).toMatch(/5-10|5–10/);
  });
  it('wrong-size exchange neighbour unchanged', async () => {
    const out = await ask('size ghalat ho jaye to exchange ho sakta hai?', WAG_KB, STORE);
    console.log('N3 =>', out.responseText);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/exchange/i);
  });
  it('chew damage neighbour: no faulty-route promise', async () => {
    const out = await ask('kutta vest ko kaat de to replacement milegi?', WAG_KB, STORE);
    console.log('N4 =>', out.responseText);
    expect(out.responseText).toMatch(/listed nahi|not listed|confirm/i);
  });
  it('quantity neighbour: 3 vests cheapest combo A$159.90', async () => {
    const out = await ask('teen vest ka total kitna hoga?', WAG_KB, STORE);
    console.log('N5 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('damage-protection feature ask: no invented replacement promise', async () => {
    const out = await ask('kya oak table par damage protection hai?', FURN_KB, FURN);
    console.log('N6 =>', out.responseText);
    expect(out.responseText).not.toMatch(/replacement mil jata hai|we will offer a replacement/i);
  });
});
