import { describe, it, expect } from 'vitest';
import { processConversationBrain, buildTimeoutFallback } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 10:53 PKT 2027-01-01 live defect (backend
 * ab76f27, pre-0953-fix deploy): "6 cooling vest
 * chahiyein, sab ka total kitna bane ga aur buy link
 * bhej dein" -> "— Wet, Wring & Wear 2-Pack + Dog
 * Cooling Vest — Wet, Wring & Wear 2-Pack ki listed
 * price A$299.85 hai. Lekin bhej dein yahan listed nahi
 * hai, is liye dono ka combined total main nahi bana
 * sakta …" + vest link + unasked harness link.
 * A$299.85 = 3 x 2-pack A$99.95 is the correct cheapest
 * cover, mislabelled as one form's listed price;
 * "bhej dein" (ask grammar) read as an unlisted item.
 * Base 0ab6c72a already carries the 0953 lone-item
 * verifier repair (4-vest shape) — this pins the
 * 6-vest shape (3 packs, "2-Pack + Dog Cooling Vest —"
 * prefix, reflective harness URL) and neighbours.
 * Prices come only from each item's OWN KB records.
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const MAT_LINK = 'https://wagbreeze.store/products/xl-pet-cooling-mat';
const HARNESS_LINK = 'https://wagbreeze.store/products/dog-cooling-vest-harness-reflective-quick-release';
const CAR_LINK = 'https://wagbreeze.store/products/dog-car-hammock';
const CAT_LINK = 'https://wagbreeze.store/products/cat-window-hammock';
const FOUNTAIN_LINK = 'https://wagbreeze.store/products/cat-water-fountain';

const LIVE_KB = [
  `[edit 2-pack value Dog Cooling Vest] Product: edit 2-pack value Dog Cooling Vest\nPrice: AUD 99.95\nURL: ${VEST_LINK}`,
  `[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
  `[Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear] Product: Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
  `[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock\nURL: ${MAT_LINK}`,
  `[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock\nURL: ${HARNESS_LINK}`,
  `[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: ${CAR_LINK}`,
  `[AEDT WagBreeze Australia Cat Window Hammock] Product: AEDT WagBreeze Australia Cat Window Hammock\nPrice: AUD 69.95\nURL: ${CAT_LINK}`,
  `[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Standard | Price: AUD 79.95 | Availability: In stock\nVariant: Premium | Price: AUD 94.95 | Availability: In stock\nURL: ${FOUNTAIN_LINK}`,
  '[Shipping policy] Shipping is free within Australia. Orders are dispatched within 1-3 business days. Delivery estimate 7-17 days after dispatch. Tracking is provided after dispatch.',
  '[Returns and exchanges] If you ordered the wrong size, you can request an exchange within 30 days of delivery.',
].join('\n\n');

function ask(message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => LIVE_KB, getBusinessKnowledge: () => LIVE_KB, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' } } as any) as Promise<any>;
}

function timeoutAsk(message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getBusinessKnowledge: () => LIVE_KB };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return buildTimeoutFallback({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' } } as any) as any;
}

const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const GARBLE = /edit 2-pack value|Shop the Cooling|Shop summer cooling Sale/i;
const ASK_GRAMMAR_FACET = /bhej dein yahan listed|bhej dein ki price|combined total main nahi/i;
const ASK_6 = '6 cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein';
const LIVE_6 = `— Wet, Wring & Wear 2-Pack + Dog Cooling Vest — Wet, Wring & Wear 2-Pack ki listed price A$299.85 hai. Lekin bhej dein yahan listed nahi hai, is liye dono ka combined total main nahi bana sakta — bhej dein ki price listed honay par hi total banega. Order yahan se kar sakte hain: Dog Cooling Vest — Wet, Wring & Wear — ${VEST_LINK}. Product page par apna size/option choose kar lein. Buy karne ke liye listed link ye hai: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia: ${HARNESS_LINK}.`;

function expectNoLeak(text: string) {
  expect(text).not.toContain(HARNESS_LINK);
  expect(text).not.toContain(CAR_LINK);
  expect(text).not.toContain(CAT_LINK);
  expect(text).not.toContain(FOUNTAIN_LINK);
  expect(text).not.toMatch(/Harness/i);
  expect(text).not.toMatch(GARBLE);
  expect(text).not.toMatch(ASK_GRAMMAR_FACET);
  expect(text).not.toMatch(CANNED);
}
function expect6(text: string) {
  // 3 x 2-pack 99.95 = total 299.85, never one form's
  // listed price; vest link only.
  expect(text).toMatch(/3 x 2-pack/i);
  expect(text).toContain('A$299.85');
  expect(text).not.toMatch(/2-Pack ki listed price A\$299\.85/i);
  expect(text).not.toMatch(/listed price is A\$299\.85/i);
  expect(text).toContain(VEST_LINK);
  expect(text).not.toContain(MAT_LINK);
  expectNoLeak(text);
}

describe('compound1053 basket 6-vest (live KB)', () => {
  it('composer exact: 6 vest = 3 x 2-pack 299.85 + vest link only', async () => {
    const o = await ask(ASK_6);
    console.log('1053 composer =>', o.responseText);
    expect6(o.responseText);
  });
  it('verifier exact live reply repaired', () => {
    const out = completeCompoundAnswer(ASK_6, LIVE_6, LIVE_KB, 'roman-urdu');
    console.log('1053 verifier =>', out.text);
    expect6(out.text);
  });
  it('timeout fallback exact binds', () => {
    const o = timeoutAsk(ASK_6);
    console.log('1053 timeout =>', o.responseText);
    expect6(o.responseText);
  });
  it('composer neighbours: 5/7/8 vest covers', async () => {
    const five = (await ask('5 cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein')).responseText;
    console.log('1053 5vest =>', five);
    expect(five).toMatch(/2 x 2-pack \+ single/i);
    expect(five).toContain('A$259.85');
    expect(five).toContain(VEST_LINK);
    expectNoLeak(five);
    const seven = (await ask('7 cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein')).responseText;
    console.log('1053 7vest =>', seven);
    expect(seven).toMatch(/3 x 2-pack \+ single/i);
    expect(seven).toContain('A$359.80');
    expect(seven).toContain(VEST_LINK);
    expectNoLeak(seven);
    const eight = (await ask('8 cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein')).responseText;
    console.log('1053 8vest =>', eight);
    expect(eight).toMatch(/4 x 2-pack/i);
    expect(eight).toContain('A$399.80');
    expect(eight).toContain(VEST_LINK);
    expectNoLeak(eight);
  });
  it('composer word-qty + English 6 vest', async () => {
    expect6((await ask('chhe cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein')).responseText);
    expect6((await ask('I want 6 cooling vests, what is the total for all of them and please send the buy link')).responseText);
  });
  it('verifier shapes: mislabel only / harness trail only / EN / word-qty', () => {
    expect6(completeCompoundAnswer(ASK_6,
      `Wet, Wring & Wear 2-Pack ki listed price A$299.85 hai. Order yahan se kar sakte hain: ${VEST_LINK}.`,
      LIVE_KB, 'roman-urdu').text);
    expect6(completeCompoundAnswer(ASK_6,
      `3 x 2-pack Cooling Vest A$299.85 — total A$299.85 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}. Buy karne ke liye listed link ye hai: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia: ${HARNESS_LINK}.`,
      LIVE_KB, 'roman-urdu').text);
    expect6(completeCompoundAnswer(
      'I want 6 cooling vests, what is the total for all of them and please send the buy link',
      `The Wet, Wring & Wear 2-Pack listed price is A$299.85. You can order here: ${VEST_LINK}. Buy link: Dog Cooling Vest Harness ${HARNESS_LINK}`,
      LIVE_KB, 'en').text);
    expect6(completeCompoundAnswer(
      'chhe cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein',
      LIVE_6, LIVE_KB, 'roman-urdu').text);
  });
  it('composer 6 mat: no invented pack, 6 x single 389.70 + mat link only', async () => {
    const o = await ask('6 cooling mat chahiyein, sab ka total kitna bane ga aur buy link bhej dein');
    console.log('1053 6mat =>', o.responseText);
    expect(o.responseText).toContain('A$389.70');
    expect(o.responseText).not.toMatch(/2-pack/i);
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toContain(VEST_LINK);
    expectNoLeak(o.responseText);
  });
  it('composer mixed 3 vest + 3 mat = 159.90 + 194.85 = 354.75, both links', async () => {
    const o = await ask('3 cooling vest aur 3 cooling mat chahiyein, sab ka total kitna bane ga aur buy links bhej dein');
    console.log('1053 3+3 =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$194.85');
    expect(o.responseText).toContain('A$354.75');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(MAT_LINK);
    expectNoLeak(o.responseText);
  });
  it('verifier mislabel with cover-form prefix, no sibling link', () => {
    // The '+' in "2-Pack + Dog Cooling Vest —" is not a
    // combo claim; without a trailing harness link this
    // shipped untouched on base.
    expect6(completeCompoundAnswer(ASK_6, LIVE_6.split('Buy karne')[0], LIVE_KB, 'roman-urdu').text);
    expect6(completeCompoundAnswer(
      'chhe cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein',
      LIVE_6.split('Buy karne')[0], LIVE_KB, 'roman-urdu').text);
  });
  it('composer saat/aath/six word quantities', async () => {
    const seven = (await ask('saat cooling vest lene hain, total kitna hoga aur buy link bhej dein')).responseText;
    expect(seven).toContain('A$359.80');
    expectNoLeak(seven);
    const eight = (await ask('aath cooling vest lene hain, total kitna hoga aur buy link bhej dein')).responseText;
    expect(eight).toContain('A$399.80');
    expectNoLeak(eight);
    expect6((await ask('I want six cooling vests, what is the total and please send the buy link')).responseText);
  });
  it('guard correct 6 equation untouched; true listed prices stay', () => {
    const correct6 = `3 x 2-pack Cooling Vest A$299.85 — total A$299.85 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    expect(completeCompoundAnswer(ASK_6, correct6, LIVE_KB, 'roman-urdu').text)
      .toContain('total A$299.85');
    const pack = `Cooling Vest 2-Pack ki listed price A$99.95 hai, total A$99.95. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    expect(completeCompoundAnswer(
      '2 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      pack, LIVE_KB, 'roman-urdu').text).toContain('listed price A$99.95');
  });
});
