import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 06:53 PKT 2027-01-01 live defect (old backend
 * aa53923): WagBreeze typed "1 cooling vest aur 2 cooling
 * mat lene hain, total kitna hoga aur buy links bhej dein"
 * answered "Do ka total A$99.95 hai — ye XL Pet Cooling Mat
 * 2-pack hai." Vest dropped entirely, no buy links, and a
 * mat "2-pack A$99.95" claimed although the KB fixtures used
 * by prior basket slices (0453) carry NO mat 2-pack record —
 * mat is a single A$64.95 record, vest single A$59.95 /
 * 2-pack A$99.95. Class: qty-1 item + qty-2 distinct item
 * must bind BOTH from KB records only, cheapest bound price
 * per quantity (pack record only when one actually exists
 * for THAT item, never a sibling's pack price), total =
 * sum, both buy links when asked, no garble/dump/other-
 * options note. Main fixture total: 59.95 + 2x64.95 =
 * 189.85. Pack-record variant: mat Single 64.95 / 2-Pack
 * 99.95 variants in its own record => 59.95 + 99.95 =
 * 159.90 (generic pack binding, not vest-specific).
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
// variant cheaper than two singles.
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
const ASK = '1 cooling vest aur 2 cooling mat lene hain, total kitna hoga aur buy links bhej dein';
const LIVE_REPLY = 'Do ka total A$99.95 hai — ye XL Pet Cooling Mat 2-pack hai.';

function expectBasket(text: string) {
  expect(text).toContain('A$59.95');
  // Mat line binds as "2 x single … A$129.90" (2x64.95).
  expect(text).toContain('A$129.90');
  expect(text).toContain('A$189.85');
  expect(text).not.toContain('A$99.95');
  expect(text).toContain(VEST_LINK);
  expect(text).toContain(MAT_LINK);
  expect(text).not.toContain(CAR_LINK);
  expect(text).not.toContain(CAT_LINK);
  expect(text).not.toContain(FOUNTAIN_LINK);
  expect(text).not.toMatch(GARBLE);
  expect(text).not.toMatch(OTHER_OPTIONS);
  expect(text).not.toMatch(CANNED);
}

describe('compound0653 mixed basket 1 vest + 2 mat (live KB)', () => {
  it('composer: exact 0653 ask = 59.95 + 2x64.95 = 189.85, both links', async () => {
    const o = await ask(ASK);
    console.log('0653 exact composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('verifier: exact 0653 live reply repaired to full basket + both links', () => {
    const out = completeCompoundAnswer(ASK, LIVE_REPLY, LIVE_KB, 'roman-urdu');
    console.log('0653 exact verifier =>', out.text);
    expectBasket(out.text);
  });
  it('paraphrase reversed order: 2 mat aur 1 vest = 189.85 + both links', async () => {
    const o = await ask('2 cooling mat aur 1 cooling vest lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0653 reversed composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase word quantities: ek cooling vest aur do cooling mat = 189.85 + both links', async () => {
    const o = await ask('ek cooling vest aur do cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0653 ek-do composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase short names: ek vest 2 mat = 189.85 + both links', async () => {
    const o = await ask('ek vest 2 mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0653 short composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase short reversed: 2 mat aur ek vest = 189.85 + both links', async () => {
    const o = await ask('2 mat aur ek vest lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0653 short-reversed composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('English neighbour: 1 cooling vest and 2 cooling mats = 189.85 + both links', async () => {
    const o = await ask('I want 1 cooling vest and 2 cooling mats, what is the total and please send the buy links');
    console.log('0653 EN composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('pack-record KB: mat own 2-Pack 99.95 binds, total 159.90 + both links', async () => {
    const o = await ask(ASK, PACK_KB);
    console.log('0653 pack composer =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).not.toContain('A$189.85');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
    const out = completeCompoundAnswer(ASK, LIVE_REPLY, PACK_KB, 'roman-urdu');
    console.log('0653 pack verifier =>', out.text);
    expect(out.text).toContain('A$159.90');
    expect(out.text).toContain(VEST_LINK);
    expect(out.text).toContain(MAT_LINK);
  });
  it('guard lone vest: 1 vest total + link = single 59.95, never 2-pack', async () => {
    const o = await ask('1 cooling vest lena hai, total kitna hoga aur buy link bhej dein');
    console.log('0653 lone-vest composer =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard lone 2 mat: total 129.90 + mat link, no invented mat 2-pack', async () => {
    const o = await ask('2 cooling mat lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0653 lone-2mat composer =>', o.responseText);
    expect(o.responseText).toContain('A$129.90');
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toContain(VEST_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard 2 vest + 1 mat: vest 2-pack 99.95 + mat 64.95 = 164.90 + both links', async () => {
    const o = await ask('2 cooling vest aur 1 cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0653 2vest-1mat composer =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$64.95');
    expect(o.responseText).toContain('A$164.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
