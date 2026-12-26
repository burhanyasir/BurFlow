import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup1232 Team1 — live PR #231 probe fail 2026-12-26 12:03 PKT:
 * "2 cooling vest loon to total kitna parega delivery ke sath?"
 * answered A$119.90 (2 x A$59.95 singles) ignoring the listed
 * 2-pack A$99.95. Class: a quantity ask where a listed multi-pack
 * of the SAME product is cheaper than qty x single must bind the
 * pack price — any vertical/currency, with or without a delivery
 * clause. Own-KB only, nothing invented.
 */
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 109.95\nVariant: Yellow / Single | Price: AUD 109.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest-harness',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia. Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');

// Separate pack product record (fashion EUR): pack is its own card.
const FASH_KB = [
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 79.95\nVariant: M | Price: EUR 79.95 | Availability: In stock',
  '[Linen Shirt 3-Pack] Product: Linen Shirt 3-Pack\nPrice: EUR 199.95\nVariant: M | Price: EUR 199.95 | Availability: In stock',
  '[Wool Coat] Product: Wool Coat\nPrice: EUR 249.95',
  '[Shipping] Shipping charge EUR 4.95. Free shipping over EUR 150.',
].join('\n\n');

// Pack MORE expensive than singles: singles maths must stand.
const PRICEY_PACK_KB = [
  '[Ceramic Mug] Product: Ceramic Mug\nPrice: USD 12.00\nVariant: Single | Price: USD 12.00\nVariant: 2-Pack | Price: USD 30.00',
  '[Shipping] Shipping is free.',
].join('\n\n');

const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const FASH: any = { companyName: 'Fashion Demo', businessType: 'fashion', industry: 'E-commerce' };

function ask(message: string, kb = WAG_KB, profile: any = STORE, relevant?: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => relevant ?? kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('sup1232 quantity ask binds cheaper listed pack', () => {
  it('exact live probe: 2 cooling vest + delivery = 2-pack A$99.95 grand total', async () => {
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?');
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
  });
  it('EN parity: total for 2 cooling vests including delivery?', async () => {
    const out = await ask('What is the total for 2 cooling vests including delivery?');
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
  });
  it('no delivery clause: 2 cooling vest total kitna parega?', async () => {
    const out = await ask('2 cooling vest loon to total kitna parega?');
    console.log('P3 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
  });
  it('ranked retrieval misses vest card (live shape): dump pack still binds', async () => {
    const relevant = WAG_KB.split('\n\n').filter((b) => /Harness|Bundle|Shipping/.test(b)).join('\n\n');
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', WAG_KB, STORE, relevant);
    console.log('P4 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90|219\.90/);
  });
  it('other vertical/currency: 3 linen shirts = 3-pack EUR 199.95, not 239.85', async () => {
    const out = await ask('How much for 3 linen shirts in total?', FASH_KB, FASH);
    console.log('P5 =>', out.responseText);
    expect(out.responseText).toMatch(/199\.95/);
    expect(out.responseText).not.toMatch(/239\.85/);
  });
  it('guard: pack pricier than singles -> singles total stands (2 mugs USD 24)', async () => {
    const out = await ask('How much for 2 ceramic mugs in total?', PRICEY_PACK_KB, FASH);
    console.log('P6 =>', out.responseText);
    expect(out.responseText).toMatch(/24\.00|24\b/);
    expect(out.responseText).not.toMatch(/30\.00/);
  });
  it('guard: no pack listed -> qty x single (2 cooling mat = 129.90)', async () => {
    const out = await ask('2 cooling mat loon to total kitna parega delivery ke sath?');
    console.log('P7 =>', out.responseText);
    expect(out.responseText).toMatch(/129\.90/);
  });
  it('guard: sibling harness quantity still binds harness (2 x 109.95)', async () => {
    const out = await ask('2 cooling vest harness loon to total kitna parega?');
    console.log('P8 =>', out.responseText);
    expect(out.responseText).toMatch(/219\.90/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  // Reproduced exact live answer string on base: records without
  // bracket heads — the knowledge pack scan treated the whole
  // corpus as one record headed by the bundle chunk and skipped it.
  it('no bracket heads: pack record after bundle chunk still binds', async () => {
    const kb = [
      'Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nBundle includes 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.',
      'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS | Price: AUD 59.95\nVariant: M | Price: AUD 59.95',
      'Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nTwo Dog Cooling Vests, save A$19.95 versus two singles.',
      'Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
    ].join('\n\n');
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', kb);
    console.log('P9 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90/);
  });
  // Reproduced exact live answer string on base: pack record sits
  // beyond the 96-card extraction cap and its Price: sits on the
  // line AFTER the 2-Pack title, which the same-line money scan
  // in the knowledge fallback never crossed.
  it('big catalogue: pack beyond card cap, Price on next line, still binds', async () => {
    const fillers = Array.from({ length: 130 }, (_, i) =>
      `[Pet Toy Number ${i}] Product: Pet Toy Number ${i}\nPrice: AUD ${10 + i}.95\nVariant: Default | Price: AUD ${10 + i}.95`).join('\n\n');
    const single = '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS | Price: AUD 59.95\nVariant: M | Price: AUD 59.95';
    const harness = '[Dog Cooling Vest Harness — Reflective Quick-Release] Product: Dog Cooling Vest Harness — Reflective Quick-Release\nPrice: AUD 109.95\nVariant: Yellow / Single | Price: AUD 109.95\nVariant: Yellow / 2-Pack | Price: AUD 199.95';
    const ship = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.';
    const kb = [fillers, single,
      '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95',
      harness, ship].join('\n\n');
    const relevant = [single, harness, ship].join('\n\n');
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', kb, STORE, relevant);
    console.log('P10 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/119\.90|199\.95/);
  });
  it('big catalogue other vertical: 3-pack beyond cap binds EUR 199.95', async () => {
    const fillers = Array.from({ length: 130 }, (_, i) =>
      `[Scarf Style ${i}] Product: Scarf Style ${i}\nPrice: EUR ${20 + i}.95`).join('\n\n');
    const kb = [fillers,
      '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 79.95\nVariant: M | Price: EUR 79.95',
      '[Linen Shirt 3-Pack] Product: Linen Shirt 3-Pack\nPrice: EUR 199.95',
      '[Shipping] Shipping charge EUR 4.95.'].join('\n\n');
    const relevant = '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 79.95\nVariant: M | Price: EUR 79.95\n\n[Shipping] Shipping charge EUR 4.95.';
    const out = await ask('How much for 3 linen shirts in total?', kb, FASH, relevant);
    console.log('P11 =>', out.responseText);
    expect(out.responseText).toMatch(/199\.95/);
    expect(out.responseText).not.toMatch(/239\.85/);
  });
  it('guard: sibling packs in KB never price this product (no vest pack -> singles)', async () => {
    const kb = [
      '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS | Price: AUD 59.95\nVariant: M | Price: AUD 59.95',
      '[Dog Cooling Vest Harness — Reflective Quick-Release] Product: Dog Cooling Vest Harness — Reflective Quick-Release\nPrice: AUD 109.95\nVariant: Yellow / Single | Price: AUD 109.95\nVariant: Yellow / 2-Pack | Price: AUD 199.95',
      '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95',
      '[Shipping policy] Shipping is free Australia-wide.',
    ].join('\n\n');
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', kb);
    console.log('P12 =>', out.responseText);
    expect(out.responseText).toMatch(/119\.90/);
    expect(out.responseText).not.toMatch(/199\.95|24\.95/);
  });
  it('guard: saving clause single price is this product, never harness', async () => {
    const kb = [
      '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS | Price: AUD 59.95\nVariant: M | Price: AUD 59.95',
      '[Cooling Vest 2-Pack] Product: Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: XS | Price: AUD 99.95',
      '[Dog Cooling Vest Harness — Reflective Quick-Release] Product: Dog Cooling Vest Harness — Reflective Quick-Release\nPrice: AUD 109.95\nVariant: Yellow / Single | Price: AUD 109.95\nVariant: Yellow / 2-Pack | Price: AUD 199.95',
      '[Shipping policy] Shipping is free Australia-wide.',
    ].join('\n\n');
    const out = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', kb);
    console.log('P13 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/109\.95|119\.95/);
  });
});
