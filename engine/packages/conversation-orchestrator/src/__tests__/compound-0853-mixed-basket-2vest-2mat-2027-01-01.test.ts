import { describe, it, expect } from 'vitest';
import { processConversationBrain, buildTimeoutFallback } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 08:53 PKT 2027-01-01 live defect (old backend
 * aa53923, 24.49s slow turn): typed "2 cooling vest aur 2
 * cooling mat lene hain, total kitna hoga aur buy links
 * bhej dein" answered ONLY "Do ka total A$99.95 hai — ye
 * XL Pet Cooling Mat 2-pack hai." Vest half dropped, no
 * combined total, no buy links.
 *
 * Equal-quantity shape (qty 2 both sides). Prices come
 * only from each item's OWN KB records:
 * - Live-shaped KB (0653/0753 fixture pattern): vest
 *   single A$59.95 / 2-pack A$99.95, mat single A$64.95
 *   with NO mat 2-pack record => 99.95 + 2x64.95 =
 *   A$229.85, both links, never an invented mat pack.
 * - Pack-record KB: mat's own record also carries a
 *   2-Pack A$99.95 variant => equal-price lines
 *   99.95 + 99.95 = A$199.90; the two identical A$99.95
 *   lines must NOT dedupe-collapse into one.
 * Base 2debfff3 already binds both shapes (composer,
 * verifier, timeout fallback) — this file pins the class
 * so the equal-qty/equal-price shape cannot regress.
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const MAT_LINK = 'https://wagbreeze.store/products/xl-pet-cooling-mat';
const CAR_LINK = 'https://wagbreeze.store/products/dog-car-hammock';
const CAT_LINK = 'https://wagbreeze.store/products/cat-window-hammock';
const FOUNTAIN_LINK = 'https://wagbreeze.store/products/cat-water-fountain';

const LIVE_KB = [
  `[edit 2-pack value Dog Cooling Vest] Product: edit 2-pack value Dog Cooling Vest\nPrice: AUD 99.95\nURL: ${VEST_LINK}`,
  `[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
  `[Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear] Product: Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
  `[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock\nURL: ${MAT_LINK}`,
  `[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: ${CAR_LINK}`,
  `[AEDT WagBreeze Australia Cat Window Hammock] Product: AEDT WagBreeze Australia Cat Window Hammock\nPrice: AUD 69.95\nURL: ${CAT_LINK}`,
  `[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Standard | Price: AUD 79.95 | Availability: In stock\nVariant: Premium | Price: AUD 94.95 | Availability: In stock\nURL: ${FOUNTAIN_LINK}`,
  '[Shipping policy] Shipping is free within Australia. Orders are dispatched within 1-3 business days. Delivery estimate 7-17 days after dispatch. Tracking is provided after dispatch.',
  '[Returns and exchanges] If you ordered the wrong size, you can request an exchange within 30 days of delivery.',
].join('\n\n');

// Same KB but the mat's OWN record carries a real 2-Pack
// variant at the same price as the vest 2-pack.
const PACK_KB = LIVE_KB.replace(
  `[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock\nURL: ${MAT_LINK}`,
  `[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95 - AUD 99.95\nVariant: Single | Price: AUD 64.95 | Availability: In stock\nVariant: 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${MAT_LINK}`,
);

function ask(message: string, kb: string = LIVE_KB) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' } } as any) as Promise<any>;
}

const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const GARBLE = /edit 2-pack value|Shop the Cooling|Shop summer cooling Sale/i;
const OTHER_OPTIONS = /other options|dusre options|aur options/i;
const HANDOFF = /someone from our team reach out|get this right for you/i;
const ASK = '2 cooling vest aur 2 cooling mat lene hain, total kitna hoga aur buy links bhej dein';
const LIVE_REPLY = 'Do ka total A$99.95 hai — ye XL Pet Cooling Mat 2-pack hai.';

function expectLiveBasket(text: string) {
  // Vest 2-pack 99.95 + mat 2 x single 129.90 = 229.85.
  expect(text).toContain('A$99.95');
  expect(text).toContain('A$129.90');
  expect(text).toContain('A$229.85');
  expect(text).toContain(VEST_LINK);
  expect(text).toContain(MAT_LINK);
  expect(text).not.toContain(CAR_LINK);
  expect(text).not.toContain(CAT_LINK);
  expect(text).not.toContain(FOUNTAIN_LINK);
  expect(text).not.toMatch(GARBLE);
  expect(text).not.toMatch(OTHER_OPTIONS);
  expect(text).not.toMatch(HANDOFF);
  expect(text).not.toMatch(CANNED);
}

function expectPackBasket(text: string) {
  // Equal-price lines: vest 2-pack 99.95 + mat 2-pack
  // 99.95 = 199.90; both lines survive, total is the sum.
  expect(text).toContain('A$199.90');
  expect((text.match(/A\$99\.95/g) || []).length).toBeGreaterThanOrEqual(2);
  expect(text).toContain(VEST_LINK);
  expect(text).toContain(MAT_LINK);
  expect(text).not.toContain(CAR_LINK);
  expect(text).not.toContain(CAT_LINK);
  expect(text).not.toContain(FOUNTAIN_LINK);
  expect(text).not.toMatch(GARBLE);
  expect(text).not.toMatch(OTHER_OPTIONS);
  expect(text).not.toMatch(HANDOFF);
  expect(text).not.toMatch(CANNED);
}

describe('compound0853 mixed basket 2 vest + 2 mat (live KB)', () => {
  it('composer: exact 0853 ask = vest 2-pack 99.95 + 2x mat single 129.90 = 229.85, both links', async () => {
    const o = await ask(ASK);
    console.log('0853 exact composer =>', o.responseText);
    expectLiveBasket(o.responseText);
  });
  it('verifier: exact 0853 live reply repaired to full basket + both links', () => {
    const out = completeCompoundAnswer(ASK, LIVE_REPLY, LIVE_KB, 'roman-urdu');
    console.log('0853 exact verifier =>', out.text);
    expectLiveBasket(out.text);
  });
  it('paraphrase reversed order: 2 mat aur 2 vest = 229.85 + both links', async () => {
    const o = await ask('2 cooling mat aur 2 cooling vest lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0853 reversed composer =>', o.responseText);
    expectLiveBasket(o.responseText);
  });
  it('paraphrase word quantities: do vest aur do mat = 229.85 + both links', async () => {
    const o = await ask('do cooling vest aur do cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0853 do-do composer =>', o.responseText);
    expectLiveBasket(o.responseText);
  });
  it('paraphrase short names: 2 vest 2 mat = 229.85 + both links', async () => {
    const o = await ask('2 vest 2 mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0853 short composer =>', o.responseText);
    expectLiveBasket(o.responseText);
  });
  it('paraphrase short reversed words: do mat aur do vest = 229.85 + both links', async () => {
    const o = await ask('do mat aur do vest lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0853 short-reversed composer =>', o.responseText);
    expectLiveBasket(o.responseText);
  });
  it('English neighbour: 2 cooling vests and 2 cooling mats = 229.85 + both links', async () => {
    const o = await ask('I want 2 cooling vests and 2 cooling mats, what is the total and please send the buy links');
    console.log('0853 EN composer =>', o.responseText);
    expectLiveBasket(o.responseText);
  });
  it('pack-record KB: equal-price 99.95 + 99.95 = 199.90, both lines + both links', async () => {
    const o = await ask(ASK, PACK_KB);
    console.log('0853 pack composer =>', o.responseText);
    expectPackBasket(o.responseText);
    const out = completeCompoundAnswer(ASK, LIVE_REPLY, PACK_KB, 'roman-urdu');
    console.log('0853 pack verifier =>', out.text);
    expectPackBasket(out.text);
  });
  it('pack-record KB reversed: 2 mat aur 2 vest = 199.90 + both links', async () => {
    const o = await ask('2 cooling mat aur 2 cooling vest lene hain, total kitna hoga aur buy links bhej dein', PACK_KB);
    console.log('0853 pack reversed composer =>', o.responseText);
    expectPackBasket(o.responseText);
  });
  it('timeout fallback (slow turn): exact 0853 ask binds basket, never mat-only', () => {
    const provider: any = { hasOwnKnowledge: () => true, getBusinessKnowledge: () => LIVE_KB };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const o: any = buildTimeoutFallback({
      message: ASK, responseText: '', legacyMemory: memory, tenantId: 't',
      knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' },
    } as any);
    console.log('0853 timeout fallback =>', o.responseText);
    expectLiveBasket(o.responseText);
  });
  it('timeout fallback pack KB: equal-price lines bind, total 199.90', () => {
    const provider: any = { hasOwnKnowledge: () => true, getBusinessKnowledge: () => PACK_KB };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const o: any = buildTimeoutFallback({
      message: ASK, responseText: '', legacyMemory: memory, tenantId: 't',
      knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' },
    } as any);
    console.log('0853 timeout pack fallback =>', o.responseText);
    expectPackBasket(o.responseText);
  });
  it('verifier: generic handoff reply repaired to full 2+2 basket + both links', () => {
    const out = completeCompoundAnswer(ASK, 'I want to get this right for you. Would you like me to have someone from our team reach out with the details?', LIVE_KB, 'roman-urdu');
    console.log('0853 handoff verifier =>', out.text);
    expectLiveBasket(out.text);
  });
  it('guard lone 2 vest: 2-pack 99.95 + vest link, no mat', async () => {
    const o = await ask('2 cooling vest lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0853 lone-2vest composer =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toContain(MAT_LINK);
    expect(o.responseText).not.toContain('A$229.85');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard lone 2 mat: 2x single 129.90 + mat link, no invented mat 2-pack, no vest', async () => {
    const o = await ask('2 cooling mat lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0853 lone-2mat composer =>', o.responseText);
    expect(o.responseText).toContain('A$129.90');
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toContain(VEST_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard 3 vest + 1 mat regression: 159.90 + 64.95 = 224.85 + both links', async () => {
    const o = await ask('3 cooling vest aur 1 cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0853 3vest-1mat composer =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$64.95');
    expect(o.responseText).toContain('A$224.85');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard 1 vest + 2 mat regression: 59.95 + 129.90 = 189.85 + both links', async () => {
    const o = await ask('1 cooling vest aur 2 cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0853 1vest-2mat composer =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain('A$129.90');
    expect(o.responseText).toContain('A$189.85');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard 2 vest + 1 mat regression: 99.95 + 64.95 = 164.90 + both links', async () => {
    const o = await ask('2 cooling vest aur 1 cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0853 2vest-1mat composer =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$64.95');
    expect(o.responseText).toContain('A$164.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
