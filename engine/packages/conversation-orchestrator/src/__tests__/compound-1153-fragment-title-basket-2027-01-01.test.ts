import { describe, it, expect } from 'vitest';
import { processConversationBrain, buildTimeoutFallback } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 11:53 PKT 2027-01-01 live defects (backend
 * d5a8034, PR #263 content = local tip 1a5d795d):
 * 1. "2 cooling vest aur 2 cooling mat chahiyein, sab ka
 *    total kitna bane ga aur buy link bhej dein" ->
 *    Total A$249.80 (2 singles priced, 2-pack ignored).
 *    Correct: 2-pack A$99.95 + 2 mats A$129.90 = A$229.85.
 * 2. "3 cooling vest ..." -> "— Wet, Wring & Wear single
 *    ki listed price A$159.90 hai" (number right, label a
 *    truncated fragment, basket total called one form's
 *    listed price). Same 4 vest A$199.90 "2-Pack ki listed
 *    price", 6 vest A$299.85 duplicate-title garble.
 * Root class, reproduced verbatim locally: scanned
 * duplicate records carrying only the title tail
 * ("— Wet, Wring & Wear", "— Wet, Wring & Wear 2-Pack")
 * pool by URL with the full-title record; the fragment
 * won the shortest-display-title race, so the composer
 * labelled segments with the fragment and the verifier
 * (matching keyed on the display title) never bound the
 * vest at all — no pack cover, no mislabel repair.
 * Prices come only from each item's OWN KB records.
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const MAT_LINK = 'https://wagbreeze.store/products/xl-pet-cooling-mat';
const HARNESS_LINK = 'https://wagbreeze.store/products/dog-cooling-vest-harness-reflective-quick-release';
const CAR_LINK = 'https://wagbreeze.store/products/dog-car-hammock';
const FOUNTAIN_LINK = 'https://wagbreeze.store/products/cat-water-fountain';

const LIVE_KB = [
  `[— Wet, Wring & Wear] Product: — Wet, Wring & Wear\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
  `[— Wet, Wring & Wear 2-Pack] Product: — Wet, Wring & Wear 2-Pack\nPrice: AUD 99.95\nURL: ${VEST_LINK}`,
  `[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
  `[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock\nURL: ${MAT_LINK}`,
  `[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock\nURL: ${HARNESS_LINK}`,
  `[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: ${CAR_LINK}`,
  `[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Standard | Price: AUD 79.95 | Availability: In stock\nVariant: Premium | Price: AUD 94.95 | Availability: In stock\nURL: ${FOUNTAIN_LINK}`,
  '[Shipping policy] Shipping is free within Australia. Orders are dispatched within 1-3 business days.',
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

const FULL_TITLE = 'Dog Cooling Vest — Wet, Wring & Wear';
function expectClean(text: string) {
  expect(text).not.toMatch(/^\s*[—–-]/);
  expect(text).not.toMatch(/(^|\.\s)— Wet, Wring & Wear (single|2-Pack) ki listed price/i);
  expect(text).not.toMatch(/is listed at A\$(159\.90|199\.90|299\.85)/i);
  expect(text).not.toContain(HARNESS_LINK);
  expect(text).not.toContain(CAR_LINK);
  expect(text).not.toContain(FOUNTAIN_LINK);
  expect(text).not.toMatch(/temporarily unavailable|ye tafseel mere paas/i);
}
function expectVest(text: string, total: string, formRe: RegExp) {
  expect(text).toContain(FULL_TITLE);
  expect(text).toMatch(formRe);
  expect(text).toContain(total);
  expect(text).toContain(VEST_LINK);
  expectClean(text);
}

const ASK_2_2 = '2 cooling vest aur 2 cooling mat chahiyein, sab ka total kitna bane ga aur buy link bhej dein';
const LIVE_2_2 = `Total A$249.80 hoga — 2 × Dog Cooling Vest — Wet, Wring & Wear (A$119.90) + 2 × XL Pet Cooling Mat (A$129.90): A$59.95 + A$59.95 + A$64.95 + A$64.95 = A$249.80. Order yahan se kar sakte hain: Dog Cooling Vest — Wet, Wring & Wear — ${VEST_LINK}; XL Pet Cooling Mat — ${MAT_LINK}. Product page par apna size/option choose kar lein.`;
const LIVE_3 = `— Wet, Wring & Wear single ki listed price A$159.90 hai. Order yahan se kar sakte hain: Dog Cooling Vest — Wet, Wring & Wear — ${VEST_LINK}. Product page par apna size/option choose kar lein.`;
const LIVE_4 = `— Wet, Wring & Wear 2-Pack ki listed price A$199.90 hai. Order yahan se kar sakte hain: Dog Cooling Vest — Wet, Wring & Wear — ${VEST_LINK}. Product page par apna size/option choose kar lein.`;
const LIVE_6 = `— Wet, Wring & Wear 2-Pack + Dog Cooling Vest — Wet, Wring & Wear 2-Pack ki listed price A$299.85 hai. Order yahan se kar sakte hain: Dog Cooling Vest — Wet, Wring & Wear — ${VEST_LINK}. Product page par apna size/option choose kar lein.`;

describe('compound1153 fragment-title basket (live KB)', () => {
  it('verifier exact live replies repaired: 2+2 pack pricing, 3/4/6 clean breakdown', () => {
    const mixed = completeCompoundAnswer(ASK_2_2, LIVE_2_2, LIVE_KB, 'roman-urdu').text;
    console.log('1153 verifier 2+2 =>', mixed);
    expect(mixed).toContain('A$99.95');
    expect(mixed).toContain('A$129.90');
    expect(mixed).toContain('A$229.85');
    expect(mixed).not.toContain('A$249.80');
    expect(mixed).toContain(VEST_LINK);
    expect(mixed).toContain(MAT_LINK);
    expectClean(mixed);
    expectVest(completeCompoundAnswer(
      '3 cooling vest chahiyein, total kitna bane ga aur buy link bhej dein',
      LIVE_3, LIVE_KB, 'roman-urdu').text, 'A$159.90', /2-pack \+ single/i);
    expectVest(completeCompoundAnswer(
      '4 cooling vest chahiyein, total kitna bane ga aur buy link bhej dein',
      LIVE_4, LIVE_KB, 'roman-urdu').text, 'A$199.90', /2 x 2-pack/i);
    expectVest(completeCompoundAnswer(
      '6 cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein',
      LIVE_6, LIVE_KB, 'roman-urdu').text, 'A$299.85', /3 x 2-pack/i);
  });
  it('composer quantities 1-8 vest: cheapest pack cover, full title', async () => {
    const cases: Array<[number, string, RegExp]> = [
      [1, 'A$59.95', /single|Dog Cooling Vest/i],
      [2, 'A$99.95', /2-pack/i],
      [3, 'A$159.90', /2-pack \+ single/i],
      [4, 'A$199.90', /2 x 2-pack/i],
      [5, 'A$259.85', /2 x 2-pack \+ single/i],
      [6, 'A$299.85', /3 x 2-pack/i],
      [7, 'A$359.80', /3 x 2-pack \+ single/i],
      [8, 'A$399.80', /4 x 2-pack/i],
    ];
    for (const [qty, total, formRe] of cases) {
      const text = (await ask(`${qty} cooling vest chahiyein, total kitna bane ga aur buy link bhej dein`)).responseText;
      console.log(`1153 composer ${qty}vest =>`, text);
      expectVest(text, total, formRe);
      expect(text).not.toContain(MAT_LINK);
    }
  });
  it('composer mixed baskets apply pack pricing per line', async () => {
    const two2 = (await ask(ASK_2_2)).responseText;
    console.log('1153 composer 2+2 =>', two2);
    expect(two2).toContain('A$229.85');
    expect(two2).not.toContain('A$249.80');
    expect(two2).toContain(VEST_LINK);
    expect(two2).toContain(MAT_LINK);
    expectClean(two2);
    const three1 = (await ask('3 cooling vest aur 1 cooling mat chahiyein, sab ka total kitna bane ga aur buy links bhej dein')).responseText;
    console.log('1153 composer 3+1 =>', three1);
    expect(three1).toContain('A$159.90');
    expect(three1).toContain('A$64.95');
    expect(three1).toContain('A$224.85');
    expect(three1).toContain(VEST_LINK);
    expect(three1).toContain(MAT_LINK);
    expectClean(three1);
    const one2 = (await ask('1 cooling vest aur 2 cooling mat chahiyein, sab ka total kitna bane ga aur buy links bhej dein')).responseText;
    console.log('1153 composer 1+2 =>', one2);
    expect(one2).toContain('A$59.95');
    expect(one2).toContain('A$129.90');
    expect(one2).toContain('A$189.85');
    expect(one2).toContain(VEST_LINK);
    expect(one2).toContain(MAT_LINK);
    expectClean(one2);
  });
  it('word quantities + English bind the same cover', async () => {
    expectVest((await ask('teen cooling vest chahiyein, total kitna bane ga aur buy link bhej dein')).responseText,
      'A$159.90', /2-pack \+ single/i);
    expectVest((await ask('chhe cooling vest chahiyein, sab ka total kitna bane ga aur buy link bhej dein')).responseText,
      'A$299.85', /3 x 2-pack/i);
    expectVest((await ask('I want 4 cooling vests, what is the total and please send the buy link')).responseText,
      'A$199.90', /2 x 2-pack/i);
    const mixed = (await ask('do cooling vest aur do cooling mat chahiyein, sab ka total kitna bane ga aur buy link bhej dein')).responseText;
    expect(mixed).toContain('A$229.85');
    expect(mixed).toContain(VEST_LINK);
    expect(mixed).toContain(MAT_LINK);
    expectClean(mixed);
  });
  it('timeout fallback binds 2+2 and 3 vest', () => {
    const mixed = timeoutAsk(ASK_2_2).responseText;
    expect(mixed).toContain('A$229.85');
    expect(mixed).toContain(VEST_LINK);
    expect(mixed).toContain(MAT_LINK);
    expectClean(mixed);
    expectVest(timeoutAsk('3 cooling vest chahiyein, total kitna bane ga aur buy link bhej dein').responseText,
      'A$159.90', /2-pack \+ single/i);
  });
  it('guards: true listed prices and correct equation untouched', () => {
    const pack = `Cooling Vest 2-Pack ki listed price A$99.95 hai, total A$99.95. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    expect(completeCompoundAnswer(
      '2 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      pack, LIVE_KB, 'roman-urdu').text).toContain('listed price A$99.95');
    const correct3 = `2-pack + single Dog Cooling Vest — Wet, Wring & Wear A$159.90 — total A$159.90 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    expect(completeCompoundAnswer(
      '3 cooling vest chahiyein, total kitna bane ga aur buy link bhej dein',
      correct3, LIVE_KB, 'roman-urdu').text).toContain('total A$159.90');
    const single = `${FULL_TITLE} ki listed price A$59.95 hai. Order yahan se kar sakte hain: ${VEST_LINK}.`;
    expect(completeCompoundAnswer(
      '1 cooling vest lena hai, total kitna hoga aur buy link bhej dein',
      single, LIVE_KB, 'roman-urdu').text).toContain('listed price A$59.95');
  });
});
