import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1253 (12:53 PKT 2026-12-26, live PR #231 1ba1560, ship
 * probe 12:03): "2 cooling vest loon to total kitna parega
 * delivery ke sath?" answered A$119.90 (2 x A$59.95) ignoring
 * listed Dog Cooling Vest 2-Pack A$99.95. Class: any product
 * with a listed N-pack cheaper than N singles must price the
 * quantity total via the cheapest listed pack combination
 * (3 = 2-pack+single, 4 = 2x2-pack), never invent a pack,
 * never quote a pack that is not cheaper.
 */
// Typed-record shape: pack is a variant of the single card.
const WAG_VARIANT_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
// Live-scraped shape: pack is its own product card.
const WAG_CARD_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M | Price: AUD 59.95 | Availability: In stock',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: M | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
// Generic non-WagBreeze tenant: socks with a 3-pack, mug no pack,
// candle pack NOT cheaper than singles.
const GEN_KB = [
  '[Test General Store] Test General Store. Free shipping.',
  '[Cotton Socks] Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock',
  '[Cotton Socks 3-Pack] Product: Cotton Socks 3-Pack\nPrice: USD 24.00\nVariant: Default | Price: USD 24.00 | Availability: In stock',
  '[Ceramic Mug] Product: Ceramic Mug\nPrice: USD 15.00\nVariant: Default | Price: USD 15.00 | Availability: In stock',
  '[Scented Candle] Product: Scented Candle\nPrice: USD 20.00\nVariant: Single | Price: USD 20.00 | Availability: In stock',
  '[Scented Candle 2-Pack] Product: Scented Candle 2-Pack\nPrice: USD 45.00\nVariant: Default | Price: USD 45.00 | Availability: In stock',
  '[Shipping policy] Shipping is free. Delivery takes 3-5 business days.',
].join('\n\n');
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const GEN: any = { companyName: 'Test General Store', businessType: 'retail', industry: 'Retail store' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain1253 pack quantity total (variant-pack KB)', () => {
  it('exact live ask: 2 vests delivery ke sath = 99.95 2-pack, not 119.90', async () => {
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', WAG_VARIANT_KB, WAG);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
    expect(out.responseText).toMatch(/free/i);
  });
  it('3 vests = 2-pack + single = 159.90', async () => {
    const out = await ask('3 cooling vest loon to total kitna parega delivery ke sath?', WAG_VARIANT_KB, WAG);
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
  it('4 vests = 2 x 2-pack = 199.90', async () => {
    const out = await ask('4 cooling vest loon to total kitna parega delivery ke sath?', WAG_VARIANT_KB, WAG);
    console.log('P3 =>', out.responseText);
    expect(out.responseText).toMatch(/199\.90/);
    expect(out.responseText).not.toMatch(/239\.80/);
  });
  it('English: how much for two cooling vests including delivery = 99.95', async () => {
    const out = await ask('How much for two cooling vests including delivery?', WAG_VARIANT_KB, WAG);
    console.log('P4 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
  });
  it('basket: 2 vests + 1 hammock delivery samet = 99.95 + 79.95 = 179.90', async () => {
    const out = await ask('2 cooling vest aur 1 dog car hammock lun to delivery samet total kitna hoga?', WAG_VARIANT_KB, WAG);
    console.log('P5 =>', out.responseText);
    expect(out.responseText).toMatch(/179\.90/);
    expect(out.responseText).not.toMatch(/199\.85/);
  });
});

describe('brain1253 pack quantity total (separate pack-card KB, live shape)', () => {
  it('exact live ask on card KB = 99.95, not 119.90, harness not bound', async () => {
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', WAG_CARD_KB, WAG);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
    expect(out.responseText).not.toMatch(/159\.90/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
  it('3 vests card KB = 159.90', async () => {
    const out = await ask('3 cooling vest loon to total kitna parega delivery ke sath?', WAG_CARD_KB, WAG);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
  it('4 vests card KB = 199.90', async () => {
    const out = await ask('4 cooling vest loon to total kitna parega delivery ke sath?', WAG_CARD_KB, WAG);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/199\.90/);
    expect(out.responseText).not.toMatch(/239\.80/);
  });
  it('English two vests card KB = 99.95', async () => {
    const out = await ask('How much for two cooling vests including delivery?', WAG_CARD_KB, WAG);
    console.log('C4 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
  });
  it('basket 2 vests + hammock card KB = 179.90', async () => {
    const out = await ask('2 cooling vest aur 1 dog car hammock lun to delivery samet total kitna hoga?', WAG_CARD_KB, WAG);
    console.log('C5 =>', out.responseText);
    expect(out.responseText).toMatch(/179\.90/);
    expect(out.responseText).not.toMatch(/199\.85/);
  });
});

// Live-like shape: size variants, harness with own 2-pack variant,
// bandana pack, duplicate SEO/Whop prose records.
const WAG_LIVE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95 - AUD 119.90\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 119.90 | Availability: In stock',
  '[Cooling Bandana] Product: Cooling Bandana\nPrice: AUD 14.95 - AUD 24.95\nVariant: Single | Price: AUD 14.95 | Availability: In stock\nVariant: 2-Pack | Price: AUD 24.95 | Availability: In stock',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Cooling vest guide] The dog cooling vest is wet, wring and wear. Sizes XS to XL. Christmas sale ends 31 Dec.',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');

describe('brain1253 live-like KB', () => {
  it('exact live ask live-like = 99.95 not 119.90', async () => {
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', WAG_LIVE_KB, WAG);
    console.log('L1 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
  });
  it('basket 2 vests + hammock live-like = 179.90', async () => {
    const out = await ask('2 cooling vest aur 1 dog car hammock lun to delivery samet total kitna hoga?', WAG_LIVE_KB, WAG);
    console.log('L2 =>', out.responseText);
    expect(out.responseText).toMatch(/179\.90/);
    expect(out.responseText).not.toMatch(/199\.85/);
  });
});

describe('brain1253 guards', () => {
  it('single vest still 59.95, no pack forced', async () => {
    const out = await ask('1 cooling vest loon to total kitna parega delivery ke sath?', WAG_CARD_KB, WAG);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/total[^.]*99\.95/i);
  });
  it('no-pack product: 2 mugs = 30.00, no invented pack', async () => {
    const out = await ask('How much for two ceramic mugs including delivery?', GEN_KB, GEN);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/30\.00|30\b/);
    expect(out.responseText).not.toMatch(/pack/i);
  });
  it('pack not cheaper: 2 candles = 40.00 singles, not 45.00 pack total', async () => {
    const out = await ask('How much for two scented candles including delivery?', GEN_KB, GEN);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/40\.00|40\b/);
    expect(out.responseText).not.toMatch(/total[^.]*45/i);
  });
  it('generic 3-pack: 3 socks = 24.00 pack; 6 socks = 48.00', async () => {
    const out = await ask('How much for three cotton socks including delivery?', GEN_KB, GEN);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/24\.00|24\b/);
    expect(out.responseText).not.toMatch(/30\.00/);
    const out6 = await ask('How much for six cotton socks including delivery?', GEN_KB, GEN);
    console.log('G5 =>', out6.responseText);
    expect(out6.responseText).toMatch(/48\.00|48\b/);
    expect(out6.responseText).not.toMatch(/60\.00/);
  });
  it('generic 4 socks = 3-pack + single = 34.00', async () => {
    const out = await ask('How much for four cotton socks including delivery?', GEN_KB, GEN);
    console.log('G6 =>', out.responseText);
    expect(out.responseText).toMatch(/34\.00|34\b/);
    expect(out.responseText).not.toMatch(/40\.00/);
  });
});
