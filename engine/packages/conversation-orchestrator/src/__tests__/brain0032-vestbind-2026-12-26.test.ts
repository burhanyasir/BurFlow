import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Brain0032 (supervisor 00:32 PKT 2026-12-26, live PR #230 709ea4c
// probe 00:23 PKT). Two typed fails stayed live although the 2153
// binding/totals local tests passed, because those tests used
// structured headed blocks. The real WagBreeze tenant KB is
// scanner output: single-line scraped page records whose BODY
// mentions the pack variant, SEO "|" titles, and ranked/dump
// corpora that can each miss a record the other carries.
// 1. "vest price and shipping charge?" -> shipping correct, price
//    bound harness A$79.95 (single vest A$59.95). Classes: a
//    record's form was read from a pack mention in its body
//    (single vest record classed bundle-form, dropped), its
//    "|" descriptor suffix lost the head-score, and the
//    extractive SEO-title skip bound any other priced unit —
//    the harness sibling. Form/identity is the TITLE.
// 2. "2 cooling vest loon to total kitna parega delivery ke
//    sath?" -> A$119.90 singles; listed 2-pack A$99.95 did not
//    bind. Class: quantity pack-from-knowledge scanned only
//    the grounding corpus — pack record sitting in the dump or
//    in the targeted pack retrieval (prose, no parsed card)
//    never reached the scan, so singles totalled silently.

const BIZ = '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.';
const VEST_PROSE = '[Dog Cooling Vest Australia | Wet, Wring & Wear] Summer cooling Dog Cooling Vest Australia. A$59.95 A$77.86 Sale. Wet, wring and wear cooling vest for dogs. Sizes XS S M L XL. 2-Pack A$99.95.';
const HARNESS_PAGE = '[Summer cooling Dog Cooling Vest Harness — Reflective Quick-Release] A$109.95 A$79.95 Sale Summer cooling Dog Cooling Vest Harness — Reflective Quick-Release Reflective trim and quick-release buckles.';
const VEST_SINGLE = '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock';
const SHIPPING = '[Shipping policy] Free shipping Australia-wide — no shipping charge at checkout. Orders are dispatched within 1-3 business days. Delivery estimate is 7-17 days after dispatch. Tracking is provided once your order is dispatched.';
const LIVE_KB = [BIZ, VEST_PROSE, HARNESS_PAGE, SHIPPING].join('\n\n');

const STORE: any = { companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet', industry: 'E-commerce' };
function ask(message: string, relevant: string, dump = relevant, packRetrieval?: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async (q: string) =>
      (packRetrieval && /pack/i.test(q) ? packRetrieval : relevant),
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: STORE } as any) as Promise<any>;
}

describe('brain0032 defect1: compound price+shipping binds single vest on scanner shape', () => {
  it('exact live EN: vest 59.95 + free shipping, no harness 79.95/109.95, no pack', async () => {
    const o = await ask('vest price and shipping charge?', LIVE_KB);
    console.log('B0032 compound =>', o.responseText);
    expect(o.responseText).toContain('59.95');
    expect(o.responseText).toMatch(/free/i);
    expect(o.responseText).not.toContain('79.95');
    expect(o.responseText).not.toContain('109.95');
    expect(o.responseText).not.toContain('99.95');
    expect(o.responseText).not.toMatch(/harness/i);
  });
  it('completer direct, shipping-only primary: appends single vest, not harness', () => {
    const c: any = compoundTwoQuestionCompletion(
      'vest price and shipping charge?', LIVE_KB, 'en',
      'Free shipping is listed in Australia — no shipping charge at checkout. The listed timing estimate is: dispatch is usually within 1-3 business days, estimated delivery is 7-17 days after dispatch. Tracking is provided once your order is dispatched.');
    const t = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    console.log('B0032 completer =>', t);
    expect(t).toContain('59.95');
    expect(t).not.toContain('79.95');
    expect(t).not.toContain('99.95');
  });
  it('RU neighbour: "vest ka price kya hai aur Australia delivery free hai?"', async () => {
    const o = await ask('vest ka price kya hai aur Australia delivery free hai?', LIVE_KB);
    console.log('B0032 ru =>', o.responseText);
    expect(o.responseText).toContain('59.95');
    expect(o.responseText).not.toContain('79.95');
    expect(o.responseText).not.toContain('109.95');
  });
  it('guard harness asked explicitly: harness binds, single not appended', async () => {
    const o = await ask('vest harness price and shipping charge?', LIVE_KB);
    console.log('B0032 harness =>', o.responseText);
    expect(o.responseText).toMatch(/79\.95|109\.95/);
    expect(o.responseText).not.toContain('59.95');
  });
  it('guard pack asked explicitly: 2-pack 99.95 binds', async () => {
    const o = await ask('cooling vest 2-pack price and shipping charge?', LIVE_KB);
    console.log('B0032 pack =>', o.responseText);
    expect(o.responseText).toContain('99.95');
    expect(o.responseText).not.toContain('79.95');
  });
  it('generic other tenant: shirt prose w/2-pack body vs shirt-jacket sibling', async () => {
    const kb = [
      '[Modehaus] Fashion store, prices in euros. Free shipping in Europe.',
      '[Cotton Shirt | Summer Collection] Cotton Shirt for summer. EUR 24.95 EUR 34.95 Sale. Breathable cotton shirt. Sizes S M L. 2-Pack EUR 44.95.',
      '[Cotton Shirt Jacket — Denim Look] EUR 89.95 EUR 69.95 Sale Cotton Shirt Jacket — Denim Look Heavy overshirt.',
      '[Shipping policy] Free shipping in Europe — no shipping charge at checkout. Delivery takes 3-5 days.',
    ].join('\n\n');
    const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const o: any = await processConversationBrain({ message: 'shirt price and shipping charge?', responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'Modehaus', businessType: 'fashion' } } as any);
    console.log('B0032 shirt =>', o.responseText);
    expect(o.responseText).toContain('24.95');
    expect(o.responseText).not.toContain('69.95');
    expect(o.responseText).not.toContain('89.95');
  });
});

describe('brain0032 defect2: quantity pack binds from dump / targeted retrieval prose', () => {
  it('exact live RU, pack prose only in dump, ranked single+shipping: 99.95 not 119.90', async () => {
    const ranked = [VEST_SINGLE, SHIPPING].join('\n\n');
    const dump = [BIZ, VEST_SINGLE, VEST_PROSE, HARNESS_PAGE, SHIPPING].join('\n\n');
    const o = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', ranked, dump);
    console.log('B0032 qty dump =>', o.responseText);
    expect(o.responseText).toContain('99.95');
    expect(o.responseText).not.toMatch(/total[^.]*119\.90/i);
    expect(o.responseText).toMatch(/free/i);
  });
  it('exact live RU, pack prose only in targeted pack retrieval (dump dropped it): 99.95', async () => {
    const ranked = [VEST_SINGLE, SHIPPING].join('\n\n');
    const dump = [BIZ, VEST_SINGLE, HARNESS_PAGE, SHIPPING].join('\n\n');
    const o = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', ranked, dump, VEST_PROSE);
    console.log('B0032 qty retrieval =>', o.responseText);
    expect(o.responseText).toContain('99.95');
    expect(o.responseText).not.toMatch(/total[^.]*119\.90/i);
  });
  it('EN neighbour: "how much for 2 cooling vests including delivery?" pack in retrieval', async () => {
    const ranked = [VEST_SINGLE, SHIPPING].join('\n\n');
    const dump = [BIZ, VEST_SINGLE, HARNESS_PAGE, SHIPPING].join('\n\n');
    const o = await ask('how much for 2 cooling vests including delivery?', ranked, dump, VEST_PROSE);
    console.log('B0032 qty en =>', o.responseText);
    expect(o.responseText).toContain('99.95');
    expect(o.responseText).not.toMatch(/total[^.]*119\.90/i);
  });
  it('guard no pack anywhere: singles total 119.90 honest, no invented pack', async () => {
    const kb = [BIZ, VEST_SINGLE, HARNESS_PAGE, SHIPPING].join('\n\n');
    const o = await ask('2 cooling vest loon to total kitna parega delivery ke sath?', kb, kb, [VEST_SINGLE, SHIPPING].join('\n\n'));
    console.log('B0032 qty guard =>', o.responseText);
    expect(o.responseText).toContain('119.90');
    expect(o.responseText).not.toContain('99.95');
  });
  it('guard harness quantity: harness pack/single maths, vest pack never binds', async () => {
    const kb = [BIZ, VEST_PROSE, HARNESS_PAGE, SHIPPING].join('\n\n');
    const o = await ask('2 vest harness loon to total kitna hoga?', kb);
    console.log('B0032 qty harness =>', o.responseText);
    expect(o.responseText).not.toMatch(/total[^.]*99\.95/i);
  });
});
