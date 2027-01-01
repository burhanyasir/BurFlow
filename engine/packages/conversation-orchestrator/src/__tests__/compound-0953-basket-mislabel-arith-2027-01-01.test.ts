import { describe, it, expect } from 'vitest';
import { processConversationBrain, buildTimeoutFallback } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 09:53 PKT 2027-01-01 live defects (backend
 * ab76f27). Three basket shapes:
 * A) "4 cooling vest lene hain, total kitna hoga aur buy
 *    link bhej dein" -> "— Wet, Wring & Wear 2-Pack ki
 *    listed price A$199.90 hai. Lekin bhej dein yahan
 *    listed nahi hai, is liye dono ka combined total main
 *    nahi bana sakta …" + vest link + unasked harness
 *    link. A$199.90 is the correct total (2 x 2-pack
 *    A$99.95) mislabelled as one pack's listed price;
 *    "bhej dein" (ask grammar) read as an unlisted item.
 * B) "2 cooling vest aur 2 cooling mat" -> total
 *    A$249.80 (correct A$229.85: vest 2-pack 99.95 +
 *    2 x mat single 129.90; mat has NO 2-pack record
 *    live) + extra harness link.
 * C) "3 cooling vest" -> "3 x A$59.95 = A$179.85.
 *    Total: $0" (correct A$159.90 = 2-pack 99.95 +
 *    single 59.95).
 * Base 68ac4ffe: composer + timeout already bind all
 * three, verifier already repairs B; verifier A kept the
 * mislabel + harness link (cannot-total garble stripped
 * by the 2253 ask-grammar guard) and verifier C bailed
 * untouched (bare arithmetic names no product). Prices
 * come only from each item's OWN KB records.
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const MAT_LINK = 'https://wagbreeze.store/products/xl-pet-cooling-mat';
const HARNESS_LINK = 'https://wagbreeze.store/products/dog-cooling-vest-harness';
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
const ASK_A = '4 cooling vest lene hain, total kitna hoga aur buy link bhej dein';
const ASK_B = '2 cooling vest aur 2 cooling mat lene hain, total kitna hoga aur buy links bhej dein';
const ASK_C = '3 cooling vest lene hain, total kitna hoga aur buy link bhej dein';
const LIVE_A = `— Wet, Wring & Wear 2-Pack ki listed price A$199.90 hai. Lekin bhej dein yahan listed nahi hai, is liye dono ka combined total main nahi bana sakta — bhej dein ki price listed honay par hi total banega. Order yahan se kar sakte hain: ${VEST_LINK}. Buy karne ke liye listed link ye hai: Dog Cooling Vest Harness ${HARNESS_LINK}`;
const LIVE_B = `2 cooling vest aur 2 cooling mat ka total A$249.80 hai. Order yahan se kar sakte hain: ${VEST_LINK}; ${MAT_LINK}. Buy karne ke liye listed link ye hai: Dog Cooling Vest Harness ${HARNESS_LINK}`;
const LIVE_C = '3 x A$59.95 = A$179.85. Total: $0';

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
function expectA(text: string) {
  // 2 x 2-pack 99.95 = total 199.90, never one pack's
  // listed price; vest link only.
  expect(text).toMatch(/2 x 2-pack/i);
  expect(text).toContain('A$199.90');
  expect(text).not.toMatch(/2-Pack ki listed price A\$199\.90/i);
  expect(text).not.toMatch(/listed price is A\$199\.90/i);
  expect(text).toContain(VEST_LINK);
  expect(text).not.toContain(MAT_LINK);
  expectNoLeak(text);
}
function expectB(text: string) {
  expect(text).toContain('A$99.95');
  expect(text).toContain('A$129.90');
  expect(text).toContain('A$229.85');
  expect(text).not.toContain('A$249.80');
  expect(text).toContain(VEST_LINK);
  expect(text).toContain(MAT_LINK);
  expectNoLeak(text);
}
function expectC(text: string) {
  expect(text).toMatch(/2-pack \+ single/i);
  expect(text).toContain('A$159.90');
  expect(text).not.toContain('A$179.85');
  expect(text).not.toMatch(/Total:\s*\$0/);
  expect(text).toContain(VEST_LINK);
  expect(text).not.toContain(MAT_LINK);
  expectNoLeak(text);
}

describe('compound0953 basket mislabel/arithmetic/harness-link (live KB)', () => {
  it('composer exact A: 4 vest = 2 x 2-pack 199.90 + vest link only', async () => {
    const o = await ask(ASK_A);
    console.log('0953 A composer =>', o.responseText);
    expectA(o.responseText);
  });
  it('composer exact B: 2 vest + 2 mat = 229.85 + both links', async () => {
    const o = await ask(ASK_B);
    console.log('0953 B composer =>', o.responseText);
    expectB(o.responseText);
  });
  it('composer exact C: 3 vest = 2-pack + single 159.90 + vest link', async () => {
    const o = await ask(ASK_C);
    console.log('0953 C composer =>', o.responseText);
    expectC(o.responseText);
  });
  it('composer reversed B: 2 mat aur 2 vest = 229.85 + both links', async () => {
    const o = await ask('2 cooling mat aur 2 cooling vest lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0953 B reversed composer =>', o.responseText);
    expectB(o.responseText);
  });
  it('composer word quantities: char vest / teen vest / do vest do mat', async () => {
    expectA((await ask('char cooling vest lene hain, total kitna hoga aur buy link bhej dein')).responseText);
    expectC((await ask('teen cooling vest lene hain, total kitna hoga aur buy link bhej dein')).responseText);
    expectB((await ask('do cooling vest aur do cooling mat lene hain, total kitna hoga aur buy links bhej dein')).responseText);
  });
  it('composer English A/B/C', async () => {
    expectA((await ask('I want 4 cooling vests, what is the total and please send the buy link')).responseText);
    expectB((await ask('I want 2 cooling vests and 2 cooling mats, what is the total and please send the buy links')).responseText);
    expectC((await ask('I want 3 cooling vests, what is the total and please send the buy link')).responseText);
  });
  it('verifier exact live A repaired: no mislabel, no bhej-dein facet, no harness', () => {
    const out = completeCompoundAnswer(ASK_A, LIVE_A, LIVE_KB, 'roman-urdu');
    console.log('0953 A verifier =>', out.text);
    expectA(out.text);
  });
  it('verifier exact live B repaired: 229.85, no harness link', () => {
    const out = completeCompoundAnswer(ASK_B, LIVE_B, LIVE_KB, 'roman-urdu');
    console.log('0953 B verifier =>', out.text);
    expectB(out.text);
  });
  it('verifier exact live C repaired: 159.90, no $0 total, vest link', () => {
    const out = completeCompoundAnswer(ASK_C, LIVE_C, LIVE_KB, 'roman-urdu');
    console.log('0953 C verifier =>', out.text);
    expectC(out.text);
  });
  it('verifier A shapes: mislabel only / extra harness link only / EN mislabel', () => {
    expectA(completeCompoundAnswer(ASK_A,
      `Wet, Wring & Wear 2-Pack ki listed price A$199.90 hai. Order yahan se kar sakte hain: ${VEST_LINK}.`,
      LIVE_KB, 'roman-urdu').text);
    expectA(completeCompoundAnswer(ASK_A,
      `2 x 2-pack Cooling Vest A$199.90 — total A$199.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}. Buy karne ke liye listed link ye hai: Dog Cooling Vest Harness ${HARNESS_LINK}`,
      LIVE_KB, 'roman-urdu').text);
    expectA(completeCompoundAnswer(
      'I want 4 cooling vests, what is the total and please send the buy link',
      `The Wet, Wring & Wear 2-Pack listed price is A$199.90. You can order here: ${VEST_LINK}. Buy link: Dog Cooling Vest Harness ${HARNESS_LINK}`,
      LIVE_KB, 'en').text);
    // Word-qty ask, same mislabel reply.
    expectA(completeCompoundAnswer(
      'char cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      LIVE_A, LIVE_KB, 'roman-urdu').text);
  });
  it('verifier C shapes: arithmetic only / arithmetic + link / EN / word-qty', () => {
    expectC(completeCompoundAnswer(ASK_C, '3 x A$59.95 = A$179.85.', LIVE_KB, 'roman-urdu').text);
    expectC(completeCompoundAnswer(ASK_C,
      `3 x A$59.95 = A$179.85. Order yahan se kar sakte hain: ${VEST_LINK}.`,
      LIVE_KB, 'roman-urdu').text);
    expectC(completeCompoundAnswer(
      'I want 3 cooling vests, what is the total and please send the buy link',
      LIVE_C, LIVE_KB, 'en').text);
    expectC(completeCompoundAnswer(
      'teen cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      LIVE_C, LIVE_KB, 'roman-urdu').text);
    // Named wrong total was already repaired on base; pin.
    expectC(completeCompoundAnswer(ASK_C,
      `3 cooling vest ka total A$179.85 hai. Order yahan se kar sakte hain: ${VEST_LINK}.`,
      LIVE_KB, 'roman-urdu').text);
  });
  it('verifier B reversed wrong total + harness repaired', () => {
    const out = completeCompoundAnswer(
      '2 cooling mat aur 2 cooling vest lene hain, total kitna hoga aur buy links bhej dein',
      LIVE_B, LIVE_KB, 'roman-urdu');
    console.log('0953 B reversed verifier =>', out.text);
    expectB(out.text);
  });
  it('timeout fallback A/B/C bind, no harness leakage', () => {
    expectA(timeoutAsk(ASK_A).responseText);
    expectB(timeoutAsk(ASK_B).responseText);
    expectC(timeoutAsk(ASK_C).responseText);
  });
  it('guard lone 2 vest: 2-pack 99.95 + vest link; harness trail stripped', async () => {
    const o = await ask('2 cooling vest lene hain, total kitna hoga aur buy link bhej dein');
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toContain(MAT_LINK);
    expectNoLeak(o.responseText);
    const out = completeCompoundAnswer(
      '2 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      `2-pack Cooling Vest A$99.95 — total A$99.95 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}. Buy karne ke liye listed link ye hai: Dog Cooling Vest Harness ${HARNESS_LINK}`,
      LIVE_KB, 'roman-urdu');
    expect(out.text).toContain('A$99.95');
    expect(out.text).toContain(VEST_LINK);
    expectNoLeak(out.text);
  });
  it('guard lone 1 vest: single 59.95 + vest link; harness trail stripped', async () => {
    const o = await ask('1 cooling vest lena hai, total kitna hoga aur buy link bhej dein');
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).toContain(VEST_LINK);
    expectNoLeak(o.responseText);
    const out = completeCompoundAnswer(
      '1 cooling vest lena hai, total kitna hoga aur buy link bhej dein',
      `Cooling Vest A$59.95 — total A$59.95 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}. Buy karne ke liye listed link ye hai: Dog Cooling Vest Harness ${HARNESS_LINK}`,
      LIVE_KB, 'roman-urdu');
    expect(out.text).toContain('A$59.95');
    expect(out.text).toContain(VEST_LINK);
    expectNoLeak(out.text);
  });
  it('guard correct equations untouched; true listed prices stay', () => {
    const correct4 = `2 x 2-pack Cooling Vest A$199.90 — total A$199.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    expect(completeCompoundAnswer(ASK_A, correct4, LIVE_KB, 'roman-urdu').text)
      .toContain('total A$199.90');
    const single = `Cooling Vest ki listed price A$59.95 hai. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    expect(completeCompoundAnswer(
      '1 cooling vest lena hai, total kitna hoga aur buy link bhej dein',
      single, LIVE_KB, 'roman-urdu').text).toContain('listed price A$59.95');
    const pack = `Cooling Vest 2-Pack ki listed price A$99.95 hai, total A$99.95. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    expect(completeCompoundAnswer(
      '2 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      pack, LIVE_KB, 'roman-urdu').text).toContain('listed price A$99.95');
    const combo = `2-pack + single Cooling Vest ki listed price A$159.90 hai, total A$159.90. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    const comboOut = completeCompoundAnswer(ASK_C, combo, LIVE_KB, 'roman-urdu').text;
    expect(comboOut).toContain('A$159.90');
    expect(comboOut).toContain(VEST_LINK);
    expectNoLeak(comboOut);
  });
});
