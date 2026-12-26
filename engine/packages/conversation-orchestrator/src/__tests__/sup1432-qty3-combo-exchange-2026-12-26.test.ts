import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup1432 Team1 — live PR #231 probe 2026-12-26 13:53 PKT fails:
 * #6 "agar mein 3 cooling vests lun to total kitna parega?" totalled
 *    3 x A$59.95 = A$179.85, ignoring listed 2-pack A$99.95 + 1 single
 *    A$59.95 = A$159.90 cheapest listed combination.
 * #8 wrong-size exchange ask led with sibling "Dog Cooling Vest
 *    Harness — Reflective Quick-Release" bound at the vest price
 *    A$59.95 (sibling name/price bind, unasked) and dropped the
 *    postage-who-pays facet.
 * Class: cheapest listed combination for ANY quantity (pack+singles,
 * multiple packs), any vertical/currency; exchange/policy answers
 * never lead with an unasked sibling product name/price.
 * Own-KB only, nothing invented. Stacked on sup1232 6d48bb59.
 */
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 109.95\nVariant: Yellow / Single | Price: AUD 109.95 | Availability: In stock\nVariant: Yellow / 2-Pack | Price: AUD 199.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest-harness',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia. Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Refund policy — WagBreeze Australia] Refund policy Wrong-size exchange If you ordered the wrong size, you can request an exchange within 30 days of delivery. The customer pays the return postage and the replacement is sent free of charge. Faulty or damaged items are refunded or replaced with photo proof.',
].join('\n\n');

// Separate pack product record (fashion EUR): pack is its own card.
const FASH_KB = [
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 79.95\nVariant: M | Price: EUR 79.95 | Availability: In stock',
  '[Linen Shirt 3-Pack] Product: Linen Shirt 3-Pack\nPrice: EUR 199.95\nVariant: M | Price: EUR 199.95 | Availability: In stock',
  '[Wool Coat] Product: Wool Coat\nPrice: EUR 249.95',
  '[Shipping] Shipping charge EUR 4.95. Free shipping over EUR 150.',
].join('\n\n');

// Pack MORE expensive per unit than singles at qty 3 too.
const PRICEY_PACK_KB = [
  '[Ceramic Mug] Product: Ceramic Mug\nPrice: USD 12.00\nVariant: Single | Price: USD 12.00\nVariant: 2-Pack | Price: USD 30.00',
  '[Shipping] Shipping is free.',
].join('\n\n');

// Two pack sizes listed: cheapest combo must pick across both.
const MULTI_PACK_KB = [
  '[Trail Sock] Product: Trail Sock\nPrice: GBP 10.00\nVariant: Single | Price: GBP 10.00\nVariant: 2-Pack | Price: GBP 18.00\nVariant: 3-Pack | Price: GBP 24.00',
  '[Shipping] Shipping is free.',
].join('\n\n');

const STORE: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const FASH: any = { companyName: 'Fashion Demo', businessType: 'fashion', industry: 'E-commerce' };

function ask(message: string, kb = WAG_KB, profile: any = STORE, relevant?: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => relevant ?? kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('sup1432 cheapest listed combination any qty + exchange sibling guard', () => {
  it('exact live #6: 3 cooling vests = 2-pack + single A$159.90, not 179.85', async () => {
    const out = await ask('agar mein 3 cooling vests lun to total kitna parega?');
    console.log('Q1 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
  it('EN parity + delivery: total for 3 cooling vests including delivery', async () => {
    const out = await ask('What is the total for 3 cooling vests including delivery?');
    console.log('Q2 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
  it('qty 4 = two 2-packs A$199.90, not 239.80', async () => {
    const out = await ask('agar mein 4 cooling vests lun to total kitna parega?');
    console.log('Q3 =>', out.responseText);
    expect(out.responseText).toMatch(/199\.90/);
    expect(out.responseText).not.toMatch(/239\.80/);
  });
  it('qty 5 = two 2-packs + single A$259.85, not 299.75', async () => {
    const out = await ask('How much for 5 cooling vests in total?');
    console.log('Q4 =>', out.responseText);
    expect(out.responseText).toMatch(/259\.85/);
    expect(out.responseText).not.toMatch(/299\.75/);
  });
  it('qty 1 stays single A$59.95, no pack headline', async () => {
    const out = await ask('1 cooling vest ka total kitna parega?');
    console.log('Q5 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('ranked retrieval misses vest card: qty 3 dump pack still composes', async () => {
    const relevant = WAG_KB.split('\n\n').filter((b) => /Harness|Bundle|Shipping/.test(b)).join('\n\n');
    const out = await ask('agar mein 3 cooling vests lun to total kitna parega?', WAG_KB, STORE, relevant);
    console.log('Q6 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85|329\.85/);
  });
  it('no bracket heads: qty 3 pack record after bundle still composes', async () => {
    const kb = [
      'Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nBundle includes 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.',
      'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS | Price: AUD 59.95\nVariant: M | Price: AUD 59.95',
      'Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nTwo Dog Cooling Vests, save A$19.95 versus two singles.',
      'Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
    ].join('\n\n');
    const out = await ask('agar mein 3 cooling vests lun to total kitna parega?', kb);
    console.log('Q7 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
  it('big catalogue: qty 3 pack beyond card cap still composes', async () => {
    const fillers = Array.from({ length: 130 }, (_, i) =>
      `[Pet Toy Number ${i}] Product: Pet Toy Number ${i}\nPrice: AUD ${10 + i}.95\nVariant: Default | Price: AUD ${10 + i}.95`).join('\n\n');
    const single = '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS | Price: AUD 59.95\nVariant: M | Price: AUD 59.95';
    const harness = '[Dog Cooling Vest Harness — Reflective Quick-Release] Product: Dog Cooling Vest Harness — Reflective Quick-Release\nPrice: AUD 109.95\nVariant: Yellow / Single | Price: AUD 109.95\nVariant: Yellow / 2-Pack | Price: AUD 199.95';
    const ship = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.';
    const kb = [fillers, single,
      '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95',
      harness, ship].join('\n\n');
    const relevant = [single, harness, ship].join('\n\n');
    const out = await ask('agar mein 3 cooling vests lun to total kitna parega?', kb, STORE, relevant);
    console.log('Q8 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85|259\.90/);
  });
  it('other vertical/currency: 4 linen shirts = 3-pack + single EUR 279.90', async () => {
    const out = await ask('How much for 4 linen shirts in total?', FASH_KB, FASH);
    console.log('Q9 =>', out.responseText);
    expect(out.responseText).toMatch(/279\.90/);
    expect(out.responseText).not.toMatch(/319\.80/);
  });
  it('other vertical: 7 linen shirts = two 3-packs + single EUR 479.85', async () => {
    const out = await ask('How much for 7 linen shirts in total?', FASH_KB, FASH);
    console.log('Q10 =>', out.responseText);
    expect(out.responseText).toMatch(/479\.85/);
    expect(out.responseText).not.toMatch(/559\.65/);
  });
  it('two pack sizes: 5 trail socks = 3-pack + 2-pack GBP 42, not 50/44', async () => {
    const out = await ask('How much for 5 trail socks in total?', MULTI_PACK_KB, FASH);
    console.log('Q11 =>', out.responseText);
    expect(out.responseText).toMatch(/42\.00|£42\b/);
    expect(out.responseText).not.toMatch(/50\.00|44\.00/);
  });
  it('guard: pricier pack at qty 3 -> singles stand (3 mugs USD 36)', async () => {
    const out = await ask('How much for 3 ceramic mugs in total?', PRICEY_PACK_KB, FASH);
    console.log('Q12 =>', out.responseText);
    expect(out.responseText).toMatch(/36\.00|36\b/);
    expect(out.responseText).not.toMatch(/42\.00|30\.00/);
  });
  it('guard: sibling harness qty 3 binds harness combo, never vest pack', async () => {
    const out = await ask('agar mein 3 cooling vest harness lun to total kitna parega?');
    console.log('Q13 =>', out.responseText);
    // harness: 2-pack 199.95 + single 109.95 = 309.90 (or 3 singles 329.85 if pack unbound — never vest 159.90)
    expect(out.responseText).toMatch(/309\.90|329\.85/);
    expect(out.responseText).not.toMatch(/159\.90|(?<!\d)99\.95/);
  });
  it('guard: no pack listed qty 3 -> singles (3 cooling mats 194.85)', async () => {
    const out = await ask('agar mein 3 cooling mats lun to total kitna parega?');
    console.log('Q14 =>', out.responseText);
    expect(out.responseText).toMatch(/194\.85/);
  });
  it('exact live #8: wrong-size exchange — no sibling harness bind, postage facet lands', async () => {
    const out = await ask('agar vest ka size ghalat aa jaye to exchange ka process kya hai, kitne din mein kar sakta hun aur postage kon dega?');
    console.log('Q15 =>', out.responseText);
    expect(out.responseText).not.toMatch(/Harness/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/customer|aap ko|khud|buyer/i);
  });
  it('exchange ranked-miss (live shape): vest card absent, harness ranked — no sibling bind', async () => {
    const relevant = WAG_KB.split('\n\n').filter((b) => /Harness|Refund|Shipping/.test(b)).join('\n\n');
    const out = await ask('agar vest ka size ghalat aa jaye to exchange ka process kya hai, kitne din mein kar sakta hun aur postage kon dega?', WAG_KB, STORE, relevant);
    console.log('Q15b =>', out.responseText);
    expect(out.responseText).not.toMatch(/Harness/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
  });
  it('other vertical: shoe store seller-pays postage lands beside window', async () => {
    const kb = [
      '[Trail Runner Shoe] Product: Trail Runner Shoe\nPrice: GBP 89.00\nVariant: UK 9 | Price: GBP 89.00',
      '[Trail Runner Shoe Pro] Product: Trail Runner Shoe Pro\nPrice: GBP 129.00\nVariant: UK 9 | Price: GBP 129.00',
      '[Returns policy] Returns policy Wrong-size exchange within 14 days of delivery. We pay the return postage for wrong-size exchanges and send the replacement free.',
      '[Shipping] Shipping is free.',
    ].join('\n\n');
    const out = await ask('agar shoe ka size ghalat aa jaye to exchange ka process kya hai, kitne din mein kar sakta hun aur postage kon dega?', kb, FASH);
    console.log('Q15c =>', out.responseText);
    expect(out.responseText).toMatch(/14/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).not.toMatch(/Shoe Pro/i);
  });
  it('guard: postage not listed -> honest, never invented payer', async () => {
    const kb = [
      '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS | Price: AUD 59.95',
      '[Refund policy] Refund policy Wrong-size exchange If you ordered the wrong size, you can request an exchange within 30 days of delivery.',
      '[Shipping policy] Shipping is free Australia-wide.',
    ].join('\n\n');
    const out = await ask('agar vest ka size ghalat aa jaye to exchange ka process kya hai, kitne din mein kar sakta hun aur postage kon dega?', kb);
    console.log('Q15d =>', out.responseText);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/customer pays|we pay/i);
  });
  it('EN exchange parity: no sibling lead, window + postage + replacement', async () => {
    const out = await ask('If the vest size is wrong, what is the exchange process, how many days do I have and who pays the postage?');
    console.log('Q16 =>', out.responseText);
    expect(out.responseText).not.toMatch(/Harness/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
  });
});
