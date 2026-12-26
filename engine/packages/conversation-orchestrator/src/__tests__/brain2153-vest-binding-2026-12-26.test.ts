import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain2153 (live PR #236, probe 2026-12-26 21:01 PKT):
 * "3 cooling vest lun to total kitna hoga?" on the WagBreeze
 * tenant answered "3 x cooling vest ka total A$329.85 banta
 * hai — listed hai: Dog Cooling Vest Australia — listed
 * A$109.95 + A$109.95 + A$109.95." Correct cheapest listed
 * total is A$159.90 (2-pack A$99.95 + single A$59.95). The
 * wording is the brain163 maths completer's template, so the
 * completer bound a same-name scanned record carrying
 * A$109.95 (compare-at / cross-sell / premium-shaped) as the
 * single unit and found no pack form, while the typed
 * single/pack records price in currency CODE (AUD 59.95)
 * which the completer's single scan never read. Class:
 * quantity maths binds the cheapest credible base single and
 * the explicit pack form across same-base records; a
 * compare-at/was amount or a higher-priced same-name record
 * never binds as the single when a base single exists; no
 * price is ever invented.
 */
const WAG: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const GEN: any = { companyName: 'Test General Store', businessType: 'retail', industry: 'Retail store' };
function ask(message: string, kb: string, profile: any = WAG, providerOverride?: any) {
  const provider: any = providerOverride || { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const SHIP = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.';
const TYPED_SINGLE = '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock';
const TYPED_PACK = '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: M | Price: AUD 99.95 | Availability: In stock';
// Scanned product-page chunk: compare-at amount FIRST, sale
// price second (Shopify regular/sale order), pack form in copy.
const SCANNED_WAS_FIRST = '[Dog Cooling Vest Australia] Dog Cooling Vest Australia. Regular price A$109.95. Sale price A$59.95. Wet, wring and wear cooling vest for dogs. Save with the 2-Pack for A$99.95. Free shipping Australia-wide.';
// Scanned chunk whose first amount is a cross-sell neighbour.
const SCANNED_CROSS_SELL = '[Dog Cooling Vest Australia] Dog Cooling Vest Australia. Complete the set with the Road Trip Kit for A$109.95. The cooling vest is A$59.95, or grab the 2-Pack for A$99.95. Free shipping Australia-wide.';
// Separate higher-priced same-name record (premium/bundle-shaped
// page chunk) beside the typed base single + pack records.
const SCANNED_PREMIUM = '[Dog Cooling Vest Australia] Dog Cooling Vest Australia. Premium summer bundle with vest, bandana and travel bowl listed at A$109.95. Free shipping Australia-wide.';

describe('brain2153 vest binding: live-shaped KB records', () => {
  it('compare-at-first scanned chunk + typed single/pack = 159.90, never 329.85', async () => {
    const kb = [SCANNED_WAS_FIRST, TYPED_SINGLE, TYPED_PACK, SHIP].join('\n\n');
    const out = await ask('3 cooling vest lun to total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/329\.85/);
    expect(out.responseText).not.toMatch(/109\.95 \+ A\$109\.95/);
  });
  it('cross-sell-first scanned chunk + typed single/pack = 159.90, never 329.85', async () => {
    const kb = [SCANNED_CROSS_SELL, TYPED_SINGLE, TYPED_PACK, SHIP].join('\n\n');
    const out = await ask('3 cooling vest lun to total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/329\.85/);
  });
  it('higher-priced same-name record + typed base single/pack = 159.90, never 329.85', async () => {
    const kb = [SCANNED_PREMIUM, TYPED_SINGLE, TYPED_PACK, SHIP].join('\n\n');
    const out = await ask('3 cooling vest lun to total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/329\.85/);
  });
  it('scanned compare-at chunk alone (pack in copy) = 159.90, never 329.85/209.90', async () => {
    const kb = [SCANNED_WAS_FIRST, SHIP].join('\n\n');
    const out = await ask('3 cooling vest lun to total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/329\.85/);
    expect(out.responseText).not.toMatch(/209\.90/);
  });
  it('exact live shape: compare-at-first chunk, no pack copy, typed pack only via targeted retrieval = 159.90', async () => {
    const scannedNoPack = '[Dog Cooling Vest Australia] Dog Cooling Vest Australia. Regular price A$109.95. Sale price A$59.95. Wet, wring and wear cooling vest for dogs. Free shipping Australia-wide.';
    const pool = [scannedNoPack, SHIP].join('\n\n');
    const provider: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async (q: string) => /pack/i.test(q)
        ? [TYPED_SINGLE, TYPED_PACK, scannedNoPack, SHIP].join('\n\n') : pool,
      getBusinessKnowledge: () => pool,
      getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
    };
    const out = await ask('3 cooling vest lun to total kitna hoga?', pool, WAG, provider);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/329\.85/);
  });
  it('compare-at chunk with no pack listed anywhere = 3 x sale price 179.85, never 329.85', async () => {
    const scannedNoPack = '[Dog Cooling Vest Australia] Dog Cooling Vest Australia. Regular price A$109.95. Sale price A$59.95. Wet, wring and wear cooling vest for dogs. Free shipping Australia-wide.';
    const kb = [scannedNoPack, SHIP].join('\n\n');
    const out = await ask('3 cooling vest lun to total kitna hoga?', kb);
    expect(out.responseText).toMatch(/179\.85/);
    expect(out.responseText).not.toMatch(/329\.85/);
    expect(out.responseText).not.toMatch(/159\.90/);
  });
  it('cross-sell-first chunk alone = 159.90 from its own listed forms, never 329.85', async () => {
    const kb = [SCANNED_CROSS_SELL, SHIP].join('\n\n');
    const out = await ask('3 cooling vest lun to total kitna hoga?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/329\.85/);
  });
  it('English phrasing, premium record present = 159.90', async () => {
    const kb = [SCANNED_PREMIUM, TYPED_SINGLE, TYPED_PACK, SHIP].join('\n\n');
    const out = await ask('how much for 3 cooling vests in total?', kb);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/329\.85/);
  });
});

describe('brain2153 vest binding: generic tenant, same class', () => {
  it('EUR was-price-first chunk + typed single/pack = cheapest combo', async () => {
    const kb = [
      '[Trail Running Shoes] Trail Running Shoes. Was €120.00, now €80.00. Two pairs: 2-Pack €140.00.',
      '[Trail Running Shoes] Product: Trail Running Shoes\nPrice: EUR 80.00\nVariant: Single | Price: EUR 80.00 | Availability: In stock',
      '[Trail Running Shoes 2-Pack] Product: Trail Running Shoes 2-Pack\nPrice: EUR 140.00\nVariant: Default | Price: EUR 140.00 | Availability: In stock',
      '[Shipping policy] Shipping is free. Delivery takes 3-5 business days.',
    ].join('\n\n');
    const out = await ask('how much for 3 trail running shoes in total?', kb, GEN);
    expect(out.responseText).toMatch(/220/);
    expect(out.responseText).not.toMatch(/360/);
  });
  it('no base single anywhere: lone listed price still totals honestly (no invention)', async () => {
    const kb = [
      '[Ceramic Mug] Product: Ceramic Mug\nPrice: USD 15.00\nVariant: Default | Price: USD 15.00 | Availability: In stock',
      '[Shipping policy] Shipping is free.',
    ].join('\n\n');
    const out = await ask('how much for 3 ceramic mugs in total?', kb, GEN);
    expect(out.responseText).toMatch(/45/);
  });
  it('distinct same-head products at distinct prices stay ambiguous (no single bound)', async () => {
    const kb = [
      '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
      '[Snuffle Mat] Product: Snuffle Mat\nPrice: AUD 34.95\nVariant: Default | Price: AUD 34.95 | Availability: In stock',
      SHIP,
    ].join('\n\n');
    const out = await ask('3 mat lun to total kitna hoga?', kb);
    // Both options listed with their own totals + which-one ask;
    // never one silently bound as THE total.
    expect(out.responseText).toMatch(/194\.85/);
    expect(out.responseText).toMatch(/104\.85/);
    expect(out.responseText).toMatch(/konsa|which/i);
  });
});
