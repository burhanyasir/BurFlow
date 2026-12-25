import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain181 (12:12 PKT 2026-12-25, from 12:09 demo-stores live
 * probe on 3 fresh demo tenants): quantity pack binding +
 * chip/typed parity.
 *
 * 1. Furniture "two dining chairs total?" quoted GBP 279 — the
 *    4-Pack price — and invented a "Dining Chair 2-Pack". The
 *    card headline range (Single GBP 79 .. 4-Pack GBP 279) was
 *    read as a 2-pack at the high end. Rule: quantity matching
 *    a listed pack size pays the pack price; any other quantity
 *    pays unit x quantity (or the cheapest listed-form combo);
 *    a pack form is never invented.
 * 2. Exact starter chips declined while typed paraphrases
 *    passed: fashion "Can I exchange a size?" (typed "...if it
 *    does not fit?" gave 30 days) and furniture "Do you offer
 *    assembly?" (typed "...and what does it cost?" gave GBP 49
 *    with awkward "Assembly and returns policy is GBP 49"
 *    wording). Chip wording must answer like typed.
 *
 * Fixtures are the exact demo KBs from the probe script, plus
 * WagBreeze + SaaS guards. Own-KB only, nothing invented.
 */
const FASHION_KB = [
  '[DEMO Modehaus Test Fashion Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Fashion clothing, prices in euros, shipping within Europe.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: M | Price: EUR 79.95 | Availability: In stock',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nVariant: M | Price: EUR 149.95 | Availability: In stock',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 39.95\nVariant: M | Price: EUR 39.95 | Availability: In stock',
  '[Wool Coat] Product: Wool Coat\nPrice: EUR 129.95\nVariant: M | Price: EUR 129.95 | Availability: In stock',
  '[Cotton T-Shirt] Product: Cotton T-Shirt\nPrice: EUR 19.95\nVariant: M / Single | Price: EUR 19.95 | Availability: In stock\nVariant: M / 2-Pack | Price: EUR 34.95 | Availability: In stock',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 59.95\nVariant: M | Price: EUR 59.95 | Availability: In stock',
  '[Running Sneakers] Product: Running Sneakers\nPrice: EUR 89.95\nVariant: EU 42 | Price: EUR 89.95 | Availability: In stock',
  '[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days within the European Union. We ship to EU countries only.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');
const ELECTRONICS_KB = [
  '[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Consumer electronics, prices in US dollars, shipping within the United States.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Black | Price: USD 89.99 | Availability: In stock',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 149.99\nVariant: Black | Price: USD 149.99 | Availability: In stock',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 49.99\nVariant: Default | Price: USD 49.99 | Availability: In stock',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 79.99\nVariant: Default | Price: USD 79.99 | Availability: In stock',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99 | Availability: In stock\nVariant: 3-Pack | Price: USD 29.99 | Availability: In stock',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99\nVariant: Default | Price: USD 39.99 | Availability: In stock',
  '[Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 119.99\nVariant: Default | Price: USD 119.99 | Availability: In stock',
  '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.',
].join('\n\n');
const FURNITURE_KB = [
  '[DEMO CasaLiving Test Furniture Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 6-seater | Price: GBP 349.00 | Availability: In stock',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 429.00\nVariant: 6-seater | Price: GBP 429.00 | Availability: In stock',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 45.00\nVariant: Default | Price: GBP 45.00 | Availability: In stock',
  '[Floor Lamp] Product: Floor Lamp\nPrice: GBP 89.00\nVariant: Default | Price: GBP 89.00 | Availability: In stock',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Bookshelf] Product: Oak Bookshelf\nPrice: GBP 179.00\nVariant: Default | Price: GBP 179.00 | Availability: In stock',
  '[Dining Chair] Product: Dining Chair\nPrice: GBP 79.00\nVariant: Single | Price: GBP 79.00 | Availability: In stock\nVariant: 4-Pack | Price: GBP 279.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days. We deliver to UK mainland addresses only.',
  '[Assembly and returns policy] Optional assembly service costs GBP 49 per item, booked at checkout. Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nEmbeddable chat widget\nVisitor behaviour tracking',
].join('\n\n');
const FASHION: any = { companyName: 'DEMO Modehaus Test Fashion Store', industry: 'Fashion clothing store', businessType: 'ecommerce' };
const ELECTRONICS: any = { companyName: 'DEMO VoltEdge Test Electronics Store', industry: 'Electronics store', businessType: 'ecommerce' };
const FURNITURE: any = { companyName: 'DEMO CasaLiving Test Furniture Store', industry: 'Furniture home store', businessType: 'home' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|not listed here|don't have .* listed here|tafseel mere paas/i;

describe('brain181 quantity pack binding (furniture)', () => {
  it('two dining chairs = 2 x GBP 79 = GBP 158, no invented 2-Pack', async () => {
    const out = await ask('two dining chairs total?', FURNITURE_KB, FURNITURE);
    console.log('CHAIR2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/158/);
    expect(out.responseText).not.toMatch(/2-Pack/i);
    expect(out.responseText).not.toMatch(/279[^\n]*in total|total[^\n]*279/i);
  });
  it('three dining chairs = 3 x GBP 79 = GBP 237, no invented 3-Pack', async () => {
    const out = await ask('three dining chairs total?', FURNITURE_KB, FURNITURE);
    console.log('CHAIR3 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/237/);
    expect(out.responseText).not.toMatch(/3-Pack/i);
  });
  it('four dining chairs = listed 4-Pack GBP 279', async () => {
    const out = await ask('four dining chairs total?', FURNITURE_KB, FURNITURE);
    console.log('CHAIR4 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/279/);
    expect(out.responseText).toMatch(/4-Pack/i);
    expect(out.responseText).not.toMatch(/316/);
  });
  it('single dining chair price still GBP 79', async () => {
    const out = await ask('how much is the dining chair?', FURNITURE_KB, FURNITURE);
    console.log('CHAIR1 =>', out.responseText);
    expect(out.responseText).toMatch(/79/);
  });
});

describe('brain181 quantity pack binding (fashion + electronics)', () => {
  it('two t-shirts = listed 2-Pack EUR 34.95 (pack match)', async () => {
    const out = await ask('two cotton t-shirts total?', FASHION_KB, FASHION);
    console.log('TSHIRT2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/34\.95/);
    expect(out.responseText).not.toMatch(/39\.90/);
  });
  it('three t-shirts = 2-Pack + single EUR 54.90, no invented 3-Pack', async () => {
    const out = await ask('three cotton t-shirts total?', FASHION_KB, FASHION);
    console.log('TSHIRT3 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/54\.90/);
    expect(out.responseText).not.toMatch(/3-Pack/i);
  });
  it('three USB-C cables = listed 3-Pack USD 29.99 (pack match)', async () => {
    const out = await ask('three USB-C cables total?', ELECTRONICS_KB, ELECTRONICS);
    console.log('CABLE3 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/29\.99/);
    expect(out.responseText).not.toMatch(/38\.97/);
  });
  it('five USB-C cables = 3-Pack + 2 singles USD 55.97, no invented 5-Pack', async () => {
    const out = await ask('five USB-C cables total?', ELECTRONICS_KB, ELECTRONICS);
    console.log('CABLE5 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/55\.97/);
    expect(out.responseText).not.toMatch(/5-Pack/i);
  });
  it('two USB-C cables = 2 x USD 12.99 = USD 25.98, no invented 2-Pack', async () => {
    const out = await ask('two USB-C cables total?', ELECTRONICS_KB, ELECTRONICS);
    console.log('CABLE2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/25\.98/);
    expect(out.responseText).not.toMatch(/2-Pack/i);
  });
});

describe('brain181 chip/typed parity (exchange + assembly)', () => {
  it('fashion chip exact: "Can I exchange a size?" gives 30 days', async () => {
    const out = await ask('Can I exchange a size?', FASHION_KB, FASHION);
    console.log('EXCH-CHIP =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/30 days/);
    expect(out.responseText).toMatch(/exchange/i);
  });
  it('fashion typed paraphrase still gives 30 days', async () => {
    const out = await ask('can I exchange a size if it does not fit?', FASHION_KB, FASHION);
    console.log('EXCH-TYPED =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/30 days/);
  });
  it('fashion returns policy ask gives 30 days (same free-label class)', async () => {
    const out = await ask('What is your returns and exchange policy?', FASHION_KB, FASHION);
    console.log('RET-POLICY =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/30 days/);
    expect(out.responseText).not.toMatch(/postage is free/i);
  });
  it('furniture explicit 4-pack ask gives GBP 279', async () => {
    const out = await ask('how much is the dining chair 4-pack?', FURNITURE_KB, FURNITURE);
    console.log('CHAIR-PACK4 =>', out.responseText);
    expect(out.responseText).toMatch(/279/);
  });
  it('furniture chip exact: "Do you offer assembly?" gives GBP 49', async () => {
    const out = await ask('Do you offer assembly?', FURNITURE_KB, FURNITURE);
    console.log('ASM-CHIP =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/assembly/i);
    expect(out.responseText).not.toMatch(/policy is/i);
  });
  it('furniture typed assembly cost gives GBP 49, clean wording', async () => {
    const out = await ask('do you offer assembly and what does it cost?', FURNITURE_KB, FURNITURE);
    console.log('ASM-TYPED =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/assembly/i);
    expect(out.responseText).not.toMatch(/policy is/i);
  });
});

describe('brain181 guards (WagBreeze + SaaS)', () => {
  it('wagbreeze: two vests still listed 2-Pack A$99.95', async () => {
    const out = await ask('two vests, whats the total?', STORE_KB, STORE);
    console.log('VEST2 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
  });
  it('wagbreeze: three hammocks still A$239.85', async () => {
    const out = await ask('three hammocks at once, whats the total?', STORE_KB, STORE);
    console.log('HAM3 =>', out.responseText);
    expect(out.responseText).toMatch(/239\.85/);
  });
  it('saas: total for 2 Pro plans still $98', async () => {
    const out = await ask('whats the total for 2 Pro plans?', HOME_KB, SAAS);
    console.log('SAAS2PRO =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$?98/);
  });
  it('saas: assembly ask never invents the furniture GBP 49', async () => {
    const out = await ask('Do you offer assembly?', HOME_KB, SAAS);
    console.log('SAAS-ASM =>', out.responseText);
    expect(out.responseText).not.toMatch(/49\.00|£49|GBP 49/);
  });
  it('fashion: assembly ask never invents a price (not in fashion KB)', async () => {
    const out = await ask('Do you offer assembly?', FASHION_KB, FASHION);
    console.log('FASHION-ASM =>', out.responseText);
    expect(out.responseText).not.toMatch(/£49|GBP 49|€49/);
  });
});
