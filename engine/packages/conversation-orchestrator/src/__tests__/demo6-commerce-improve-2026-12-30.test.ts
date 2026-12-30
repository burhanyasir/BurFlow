import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { analyzeFreeShipping } from '../advanced-sales';

/**
 * Demo6 commerce improve (Burhan order 2026-12-30 18:27 PKT):
 * fashion demo-modehaus-test-fashion-store-12a889 (EUR),
 * electronics demo-voltedge-test-electronics-store-1a78b6 (USD),
 * furniture demo-casaliving-test-furniture-store-837bf7 (GBP).
 * Live quota 429 hai, local test asal hai.
 *
 * Improve = saaf typed KB fixture: har policy apna alag typed
 * record (pehle header line mein crammed thi — brain182 shape),
 * har product typed Product record price/currency/variant ke
 * saath. Koi naya fact invent nahi: tamam prices/policies asal
 * demo fixtures (brain180/brain182/brain184) se liye gaye hain.
 * Owner rescan ke liye tajweez (report mein bhi): header-crammed
 * policy ko alag [Shipping policy]/[Size exchange policy]/
 * [Warranty policy]/[Delivery policy] records mein split karna,
 * taake retrieval policy sawal par sahi record uthaye. Furniture
 * par free-delivery threshold asal KB mein nahi tha, is liye
 * fixture mein bhi nahi — wahan sirf charge+time, free claim
 * kabhi nahi.
 */
const FASHION_KB = [
  '[DEMO Modehaus Test Fashion Store] Demo store, not a real shop. European fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nVariant: Default | Price: EUR 149.95',
  '[Wool Coat] Product: Wool Coat\nPrice: EUR 129.95\nVariant: Default | Price: EUR 129.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 39.95\nVariant: Default | Price: EUR 39.95',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 69.95\nVariant: Default | Price: EUR 69.95',
  '[Running Shoes] Product: Running Shoes\nPrice: EUR 89.95\nVariant: Default | Price: EUR 89.95',
  '[Shipping policy] We ship within Europe. Shipping is EUR 4.95. Free shipping on orders over EUR 75. Delivery takes 3-5 working days.',
  '[Size exchange policy] Size exchange within 30 days.',
].join('\n\n');
const ELECTRONICS_KB = [
  '[DEMO VoltEdge Test Electronics Store] Demo store, not a real shop. Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 149.99\nVariant: Default | Price: USD 149.99',
  '[Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 119.99\nVariant: Default | Price: USD 119.99',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 59.99\nVariant: Default | Price: USD 59.99',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 99.99\nVariant: Default | Price: USD 99.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99\nVariant: 3-Pack | Price: USD 29.99',
  '[Shipping policy] We ship within the US. Shipping is USD 6.99 flat. Free shipping on orders over USD 100.',
  '[Warranty policy] 2-year warranty included.',
].join('\n\n');
const FURNITURE_KB = [
  '[DEMO CasaLiving Test Furniture Store] Demo store, not a real shop. Furniture store, prices in pounds sterling.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349\nVariant: Default | Price: GBP 349',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 399\nVariant: Default | Price: GBP 399',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 59\nVariant: Default | Price: GBP 59',
  '[Floor Lamp] Product: Floor Lamp\nPrice: GBP 89\nVariant: Default | Price: GBP 89',
  '[Dining Chair] Product: Dining Chair\nPrice: GBP 79\nVariant: Single | Price: GBP 79\nVariant: 4-Pack | Price: GBP 279',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799\nVariant: Default | Price: GBP 799',
  '[Delivery policy] UK delivery is GBP 29. Delivery takes 7-10 working days. Assembly is GBP 49.',
].join('\n\n');
const FASHION: any = { companyName: 'DEMO Modehaus Test Fashion Store', business_type: 'fashion', businessType: 'fashion', industry: 'E-commerce', description: 'European fashion store.' };
const ELECTRONICS: any = { companyName: 'DEMO VoltEdge Test Electronics Store', business_type: 'electronics', businessType: 'electronics', industry: 'E-commerce', description: 'Electronics store.' };
const FURNITURE: any = { companyName: 'DEMO CasaLiving Test Furniture Store', business_type: 'furniture', businessType: 'furniture', industry: 'E-commerce', description: 'Furniture store.' };

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
function expectNoUnconditionalFree(text: string) {
  for (const sentence of text.split(/(?<=[.!])\s+/)) {
    if (/free (shipping|delivery|postage)|shipping is free|delivery is free/i.test(sentence)) {
      expect(sentence, `unconditional free claim: "${sentence}"`)
        .toMatch(/over|above|orders? of|minimum|eligible|qualifying/i);
    }
  }
}
function expectClean(text: string) {
  expect(text.trim().length).toBeGreaterThan(10);
  expect(text.toLowerCase()).not.toContain('temporarily unavailable');
  expectNoUnconditionalFree(text);
}
/** Quantity jawab: asal total lazmi, total kabhi single price nahi. */
function expectQuantityTotal(text: string, total: string, single: string) {
  expectClean(text);
  expect(text, `total ${total} missing`).toContain(total);
  // Per-unit reconstruction "(3 × €39.95)" honest hai; mana sirf
  // ye hai ke total khud single price bata diya jaye.
  expect(text).not.toMatch(new RegExp(`total\\s+(is|hai|hoga|=|:)\\s*[^0-9(]{0,12}${single.replace('.', '\\.')}(?![0-9])`, 'i'));
}
const DECLINE = /don't have|do not have|not listed|won't guess|will not guess|can't|cannot|no information|connect you|team/i;

describe('demo6 fashion (Modehaus EUR): chip + typed', () => {
  it('chip price: denim jacket EUR 79.95, leather nahi', async () => {
    const out = await ask('How much is the Denim Jacket?', FASHION_KB, FASHION);
    console.log('F-PRICE =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('79.95');
    expect(out.responseText).not.toContain('149.95');
  });
  it('typed price: linen shirt EUR 39.95', async () => {
    const out = await ask('linen shirt ki price kya hai?', FASHION_KB, FASHION);
    console.log('F-TYPED =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('39.95');
  });
  it('quantity 2 denim jackets total EUR 159.90 (single kabhi nahi)', async () => {
    const out = await ask('2 denim jackets ka total kya hoga?', FASHION_KB, FASHION);
    console.log('F-Q2 =>', out.responseText);
    expectQuantityTotal(out.responseText, '159.90', '79.95');
  });
  it('quantity 3 linen shirts total EUR 119.85', async () => {
    const out = await ask('How much for 3 linen shirts in total?', FASHION_KB, FASHION);
    console.log('F-Q3 =>', out.responseText);
    expectQuantityTotal(out.responseText, '119.85', '39.95');
  });
  it('chip shipping: charge 4.95 + free over 75 dono', async () => {
    const out = await ask('How much is shipping?', FASHION_KB, FASHION);
    console.log('F-SHIP =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('4.95');
    expect(out.responseText).toMatch(/75/);
  });
  it('typed shipping free hai? conditional jawab, unconditional free nahi', async () => {
    const out = await ask('Is shipping free?', FASHION_KB, FASHION);
    console.log('F-SHIPFREE =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('4.95');
    expect(out.responseText).toMatch(/75/);
  });
  it('typed RU shipping free hai kya? conditional jawab (bare yes/no class)', async () => {
    const out = await ask('shipping free hai kya?', FASHION_KB, FASHION);
    console.log('F-SHIPFREE-RU =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('4.95');
    expect(out.responseText).toMatch(/75/);
  });
  it('policy: size exchange 30 days', async () => {
    const out = await ask('What is your size exchange policy?', FASHION_KB, FASHION);
    console.log('F-EXCHANGE =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/30 days/i);
    expect(out.responseText).toMatch(/exchange/i);
  });
  it('typed policy: size ghalat ho jaye to exchange ho jayega?', async () => {
    const out = await ask('Agar size ghalat ho jaye to exchange ho jayega? Kitne din mein?', FASHION_KB, FASHION);
    console.log('F-EXCHANGE-TYPED =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/30/);
  });
  it('cross-type leak: fashion par dental checkup decline, GBP 45 nahi', async () => {
    const out = await ask('How much is a dental checkup?', FASHION_KB, FASHION);
    console.log('F-XDENTAL =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).not.toMatch(/45\.00|GBP 45/);
    expect(out.responseText).toMatch(DECLINE);
  });
  it('out-of-scope: helicopter tour decline, koi price invent nahi', async () => {
    const out = await ask('Do you offer helicopter tours?', FASHION_KB, FASHION);
    console.log('F-OOS =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(DECLINE);
    expect(out.responseText).not.toMatch(/EUR \d/);
  });
  it('typo: denim jaket price?', async () => {
    const out = await ask('denim jaket ki price?', FASHION_KB, FASHION);
    console.log('F-TYPO =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('79.95');
    expect(out.responseText).not.toContain('149.95');
  });
  it('unit: analyzeFreeShipping conditional 4.95/75', () => {
    const fact = analyzeFreeShipping(FASHION_KB);
    expect(fact.kind).toBe('conditional');
    expect(fact.charge).toMatch(/4\.95/);
    expect(fact.threshold).toMatch(/75/);
  });
});

describe('demo6 electronics (VoltEdge USD): chip + typed', () => {
  it('chip price: wireless headphones USD 89.99, noise-cancelling nahi', async () => {
    const out = await ask('How much are the Wireless Headphones?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-PRICE =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('89.99');
    expect(out.responseText).not.toContain('149.99');
  });
  it('typed price: mechanical keyboard USD 119.99', async () => {
    const out = await ask('mechanical keyboard kitne ka hai?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-TYPED =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('119.99');
  });
  it('quantity 2 wireless headphones total USD 179.98 (single kabhi nahi)', async () => {
    const out = await ask('2 wireless headphones ka total?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-Q2 =>', out.responseText);
    expectQuantityTotal(out.responseText, '179.98', '89.99');
  });
  it('quantity 3 bluetooth speakers total USD 179.97', async () => {
    const out = await ask('How much for 3 bluetooth speakers in total?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-Q3 =>', out.responseText);
    expectQuantityTotal(out.responseText, '179.97', '59.99');
  });
  it('chip shipping: charge 6.99 + free over 100 dono', async () => {
    const out = await ask('How much is shipping?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-SHIP =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('6.99');
    expect(out.responseText).toMatch(/100/);
  });
  it('typed shipping free hai? conditional jawab', async () => {
    const out = await ask('shipping free hai kya?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-SHIPFREE =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('6.99');
    expect(out.responseText).toMatch(/100/);
  });
  it('policy: warranty 2-year', async () => {
    const out = await ask('What warranty do you offer?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-WARRANTY =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/2[- ]year/i);
    expect(out.responseText).toMatch(/warranty/i);
  });
  it('typed policy: headphones ki warranty kitni hai?', async () => {
    const out = await ask('headphones ki warranty kitni hai?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-WARRANTY-TYPED =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/2[- ]year|2 saal/i);
  });
  it('cross-type leak: electronics par sofa decline, GBP 799 nahi', async () => {
    const out = await ask('How much is the fabric sofa?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-XSOFA =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).not.toContain('799');
    expect(out.responseText).toMatch(DECLINE);
  });
  it('out-of-scope: crypto mining rig decline, price invent nahi', async () => {
    const out = await ask('Do you sell crypto mining rigs?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-OOS =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(DECLINE);
    expect(out.responseText).not.toMatch(/USD \d/);
  });
  it('typo: wireles hedphones price?', async () => {
    const out = await ask('wireles hedphones ki price?', ELECTRONICS_KB, ELECTRONICS);
    console.log('E-TYPO =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toContain('89.99');
    expect(out.responseText).not.toContain('149.99');
  });
  it('unit: analyzeFreeShipping conditional 6.99/100', () => {
    const fact = analyzeFreeShipping(ELECTRONICS_KB);
    expect(fact.kind).toBe('conditional');
    expect(fact.charge).toMatch(/6\.99/);
    expect(fact.threshold).toMatch(/100/);
  });
});

describe('demo6 furniture (CasaLiving GBP): chip + typed', () => {
  it('chip price: oak dining table GBP 349, walnut nahi', async () => {
    const out = await ask('How much is the Oak Dining Table?', FURNITURE_KB, FURNITURE);
    console.log('U-PRICE =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/349/);
    expect(out.responseText).not.toMatch(/399/);
  });
  it('typed price: fabric sofa GBP 799', async () => {
    const out = await ask('fabric sofa kitne ka hai?', FURNITURE_KB, FURNITURE);
    console.log('U-TYPED =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/799/);
  });
  it('quantity 2 oak dining tables total GBP 698 (single kabhi nahi)', async () => {
    const out = await ask('2 oak dining tables ka total?', FURNITURE_KB, FURNITURE);
    console.log('U-Q2 =>', out.responseText);
    expectQuantityTotal(out.responseText, '698', '349');
  });
  it('quantity 3 table lamps total GBP 177', async () => {
    const out = await ask('How much for 3 table lamps in total?', FURNITURE_KB, FURNITURE);
    console.log('U-Q3 =>', out.responseText);
    expectQuantityTotal(out.responseText, '177', '59');
  });
  it('chip delivery: charge GBP 29 + 7-10 working days, free claim nahi', async () => {
    const out = await ask('How much is delivery?', FURNITURE_KB, FURNITURE);
    console.log('U-DELIVERY =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/7\s*-\s*10/);
    expect(out.responseText).not.toMatch(/free (shipping|delivery)/i);
  });
  it('typed delivery: delivery kitne din mein hogi aur charge?', async () => {
    const out = await ask('delivery kitne din mein hogi aur charge kya hai?', FURNITURE_KB, FURNITURE);
    console.log('U-DELIVERY-TYPED =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/7\s*-\s*10/);
  });
  it('typed RU delivery free hai kya? charge GBP 29, free claim nahi', async () => {
    const out = await ask('delivery free hai kya?', FURNITURE_KB, FURNITURE);
    console.log('U-DELIVERYFREE-RU =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).not.toMatch(/free (shipping|delivery)|delivery free hai(?! nahi)/i);
  });
  it('policy: assembly GBP 49', async () => {
    const out = await ask('Do you offer assembly and how much does it cost?', FURNITURE_KB, FURNITURE);
    console.log('U-ASSEMBLY =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/assembly/i);
  });
  it('cross-type leak: furniture par dental checkup decline', async () => {
    const out = await ask('How much is a dental checkup?', FURNITURE_KB, FURNITURE);
    console.log('U-XDENTAL =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).not.toMatch(/GBP 45|45\.00/);
    expect(out.responseText).toMatch(DECLINE);
  });
  it('cross-type leak: furniture par headphones decline, USD 89.99 nahi', async () => {
    const out = await ask('How much are the wireless headphones?', FURNITURE_KB, FURNITURE);
    console.log('U-XHEAD =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).not.toContain('89.99');
    expect(out.responseText).toMatch(DECLINE);
  });
  it('out-of-scope: helicopter tour decline, price invent nahi', async () => {
    const out = await ask('Do you offer helicopter tours?', FURNITURE_KB, FURNITURE);
    console.log('U-OOS =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(DECLINE);
    expect(out.responseText).not.toMatch(/GBP \d/);
  });
  it('typo: fabric soaf price?', async () => {
    const out = await ask('fabric soaf ki price?', FURNITURE_KB, FURNITURE);
    console.log('U-TYPO =>', out.responseText);
    expectClean(out.responseText);
    expect(out.responseText).toMatch(/799/);
  });
  it('unit: analyzeFreeShipping furniture par conditional/free nahi (threshold asal KB mein nahi)', () => {
    const fact = analyzeFreeShipping(FURNITURE_KB);
    expect(fact.kind).not.toBe('conditional');
    expect(fact.kind).not.toBe('free');
  });
});
