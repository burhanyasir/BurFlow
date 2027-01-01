import { describe, it, expect } from 'vitest';
import { processConversationBrain, buildTimeoutFallback } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 12:53 PKT 2027-01-01 live FAIL1 (backend 73c7b6d):
 * "mujhe teen cooling bandana aur do splash pad chahiyein, sab
 * ka total kitna bane ga aur buy link bhej dein" ->
 * "2 x single Dog Splash Sprinkler Pad A$99.90 — total A$99.90
 * bane ga... Alag single listed nahi hai, is liye Cooling
 * Bandana 2-Pack wala price liya hai (3 ke liye 4 ho jayenge).
 * Order...: Dog Splash Sprinkler Pad — <splash link>."
 * Bandana line kabhi priced nahi hui, total sirf splash ka,
 * sirf ek buy link — pack-cover note tha lekin line/total/link
 * ghayab. Live-shaped KB: bandana sirf 2-Pack A$24.95 listed
 * hai (single nahi), splash pad single A$49.95.
 * Correct: teen bandana = 2 x 2-pack A$49.90 (4 ho jayenge) +
 * do splash = A$99.90, total A$149.80, dono links.
 * Basket class: har line priced ya honestly stated, total =
 * lines ka sum, har line ka link, pack-cover note sahi.
 *
 * Reproduced locally (base c6821904): clean Price:-line KB
 * already answers correctly; the live shape is the bandana
 * price living only in the record Description (no Price:
 * line, no variant lines). The composer binds it from the
 * knowledge text (correct total + pack note + both links),
 * but the compound verifier's record parser reads no price,
 * matches only the splash pad, reads the composer's
 * "2 x Cooling Bandana 2-Pack" as pack-count garble against
 * its lone matched form, and replaces the whole equation
 * with the splash-only partial total — note and one link
 * kept. Two class gaps: (a) a description-only listed price
 * never binds in the verifier; (b) no partial-match
 * protection — an asked qty segment the verifier could not
 * bind ("mujhe teen …" never counted as an asked segment,
 * qty not at segment start) lets a partial equation replace
 * a body total that priced more, instead of leaving the
 * body or honestly stating the missing line.
 */
const BANDANA_LINK = 'https://wagbreeze.store/products/cooling-bandana';
const SPLASH_LINK = 'https://wagbreeze.store/products/dog-splash-sprinkler-pad';
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const MAT_LINK = 'https://wagbreeze.store/products/xl-pet-cooling-mat';
const BUNDLE_LINK = 'https://wagbreeze.store/products/cooling-vest-cooling-bandana-bundle';
const SPLASH_BUNDLE_LINK = 'https://wagbreeze.store/products/dog-splash-sprinkler-pad-frozen-paw-treat-mould-bundle';
const CAR_LINK = 'https://wagbreeze.store/products/dog-car-hammock';
const FOUNTAIN_LINK = 'https://wagbreeze.store/products/cat-water-fountain';

const LIVE_KB = [
  `[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack\nDescription: Summer Sale: A$24.95. Keep your dog cool on hot days.\nURL: ${BANDANA_LINK}`,
  `[Dog Splash Sprinkler Pad] Product: Dog Splash Sprinkler Pad\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95 | Availability: In stock\nURL: ${SPLASH_LINK}`,
  `[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
  `[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock\nURL: ${MAT_LINK}`,
  `[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nDescription: What is included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.\nPrice: AUD 74.90\nURL: ${BUNDLE_LINK}`,
  `[Dog Splash Sprinkler Pad + Frozen Paw Treat Mould Bundle] Product: Dog Splash Sprinkler Pad + Frozen Paw Treat Mould Bundle\nPrice: AUD 69.95\nURL: ${SPLASH_BUNDLE_LINK}`,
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

function expectClean(text: string) {
  expect(text).not.toContain(VEST_LINK);
  expect(text).not.toContain(MAT_LINK);
  expect(text).not.toContain(BUNDLE_LINK);
  expect(text).not.toContain(SPLASH_BUNDLE_LINK);
  expect(text).not.toContain(CAR_LINK);
  expect(text).not.toContain(FOUNTAIN_LINK);
  expect(text).not.toMatch(/temporarily unavailable|ye tafseel mere paas/i);
}
function expectTeenDo(text: string) {
  // Bandana line priced with pack cover, splash line priced,
  // total = sum of lines, both links present.
  expect(text).toMatch(/bandana/i);
  expect(text).toContain('A$49.90');
  expect(text).toMatch(/2-pack/i);
  expect(text).toMatch(/4 ho jayenge|4 bandana|four/i);
  expect(text).toMatch(/splash/i);
  expect(text).toContain('A$99.90');
  expect(text).toContain('A$149.80');
  expect(text).not.toMatch(/total A\$99\.90/i);
  expect(text).toContain(BANDANA_LINK);
  expect(text).toContain(SPLASH_LINK);
  expectClean(text);
}

const ASK = 'mujhe teen cooling bandana aur do splash pad chahiyein, sab ka total kitna bane ga aur buy link bhej dein';
const LIVE_REPLY = `2 x single Dog Splash Sprinkler Pad A$99.90 — total A$99.90 bane ga, listed prices ke hisaab se. Alag single listed nahi hai, is liye Cooling Bandana 2-Pack wala price liya hai (3 ke liye 4 ho jayenge). Order yahan se kar sakte hain: Dog Splash Sprinkler Pad — ${SPLASH_LINK}. Product page par apna size/option choose kar lein.`;

describe('compound1253 word-qty bandana+splash basket (live KB)', () => {
  it('composer: teen bandana + do splash pad, har line priced, total sum, dono links', async () => {
    const text = (await ask(ASK)).responseText;
    console.log('1253 composer teen/do =>', text);
    expectTeenDo(text);
  });
  it('verifier: exact live reply repaired (bandana line + total + link)', () => {
    const text = completeCompoundAnswer(ASK, LIVE_REPLY, LIVE_KB, 'roman-urdu').text;
    console.log('1253 verifier live =>', text);
    expectTeenDo(text);
  });
  it('digit quantities bind the same basket', async () => {
    const text = (await ask('3 cooling bandana aur 2 splash pad chahiyein, sab ka total kitna bane ga aur buy links bhej dein')).responseText;
    console.log('1253 composer 3/2 =>', text);
    expectTeenDo(text);
  });
  it('English word quantities bind the same basket', async () => {
    const text = (await ask('I want three cooling bandanas and two splash pads, what is the total and please send the buy links')).responseText;
    console.log('1253 composer EN =>', text);
    expect(text).toContain('A$49.90');
    expect(text).toContain('A$99.90');
    expect(text).toContain('A$149.80');
    expect(text).toContain(BANDANA_LINK);
    expect(text).toContain(SPLASH_LINK);
    expectClean(text);
  });
  it('timeout fallback binds teen/do basket', () => {
    const text = timeoutAsk(ASK).responseText;
    console.log('1253 timeout teen/do =>', text);
    expectTeenDo(text);
  });
  it('neighbours: exact-pack qty and other mixes stay correct', async () => {
    // 2 bandana = one 2-pack exactly; 3 splash singles.
    const a = (await ask('do cooling bandana aur teen splash pad chahiyein, sab ka total kitna bane ga aur buy link bhej dein')).responseText;
    console.log('1253 composer do/teen =>', a);
    expect(a).toContain('A$24.95');
    expect(a).toContain('A$149.85');
    expect(a).toContain('A$174.80');
    expect(a).toContain(BANDANA_LINK);
    expect(a).toContain(SPLASH_LINK);
    expectClean(a);
    // 4 bandana = 2 x 2-pack exact, 1 splash.
    const b = (await ask('4 cooling bandana aur 1 splash pad chahiyein, sab ka total kitna bane ga aur buy links bhej dein')).responseText;
    console.log('1253 composer 4/1 =>', b);
    expect(b).toContain('A$49.90');
    expect(b).toContain('A$49.95');
    expect(b).toContain('A$99.85');
    expect(b).toContain(BANDANA_LINK);
    expect(b).toContain(SPLASH_LINK);
    expectClean(b);
    // Single-product pack-only ask still priced + linked.
    const c = (await ask('teen cooling bandana chahiyein, total kitna bane ga aur buy link bhej dein')).responseText;
    console.log('1253 composer teen bandana only =>', c);
    expect(c).toContain('A$49.90');
    expect(c).toContain(BANDANA_LINK);
    expect(c).not.toContain(SPLASH_LINK);
    expectClean(c);
  });
  it('partial-match protection: unbindable bandana never replaces a fuller body total', () => {
    // Bandana price nowhere in this KB: verifier binds only
    // splash. A body that already priced both lines (total
    // above the bound sum) stands untouched; a body pricing
    // only the bound item gets the honest not-found line,
    // never a partial total claimed as the basket total.
    const noPriceKb = LIVE_KB.replace('Description: Summer Sale: A$24.95. Keep your dog cool on hot days.', 'Description: Keep your dog cool on hot days.');
    const fullBody = `Total A$149.80 hoga — 2 x Cooling Bandana 2-Pack (A$49.90) + 2 × Dog Splash Sprinkler Pad (A$99.90): A$24.95 + A$24.95 + A$49.95 + A$49.95 = A$149.80. Alag single listed nahi hai, is liye Cooling Bandana 2-Pack wala price liya hai (3 ke liye 4 ho jayenge). Order yahan se kar sakte hain: Cooling Bandana 2-Pack — ${BANDANA_LINK}; Dog Splash Sprinkler Pad — ${SPLASH_LINK}. Product page par apna size/option choose kar lein.`;
    const kept = completeCompoundAnswer(ASK, fullBody, noPriceKb, 'roman-urdu').text;
    console.log('1253 protection full body =>', kept);
    expect(kept).toContain('A$149.80');
    expect(kept).toContain(BANDANA_LINK);
    expect(kept).toContain(SPLASH_LINK);
    const partial = completeCompoundAnswer(ASK, LIVE_REPLY, noPriceKb, 'roman-urdu').text;
    console.log('1253 protection partial body =>', partial);
    expect(partial).not.toMatch(/total A\$99\.90 bane ga/i);
    expect(partial).toMatch(/nahi mili|combined total main nahi/i);
    expect(partial).not.toContain('wala price liya hai');
    expect(partial).toContain(SPLASH_LINK);
  });
  it('clean Price-line KB neighbour binds the same basket', async () => {
    const cleanKb = LIVE_KB.replace(
      'Description: Summer Sale: A$24.95. Keep your dog cool on hot days.',
      'Price: AUD 24.95\nVariant: Default | Price: AUD 24.95 | Availability: In stock');
    const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => cleanKb, getBusinessKnowledge: () => cleanKb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const text = (await processConversationBrain({ message: ASK, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' } } as any) as Promise<any>).responseText;
    console.log('1253 clean KB =>', text);
    expectTeenDo(text);
  });
  it('guard: correct basket reply untouched in substance', () => {
    const correct = `2 x 2-pack Cooling Bandana 2-Pack A$49.90 (3 ke liye 4 ho jayenge) + 2 x single Dog Splash Sprinkler Pad A$99.90 — total A$149.80 bane ga, listed prices ke hisaab se. Order yahan se kar sakte hain: Cooling Bandana 2-Pack — ${BANDANA_LINK}; Dog Splash Sprinkler Pad — ${SPLASH_LINK}. Product page par apna size/option choose kar lein.`;
    const text = completeCompoundAnswer(ASK, correct, LIVE_KB, 'roman-urdu').text;
    expect(text).toContain('A$149.80');
    expect(text).toContain(BANDANA_LINK);
    expect(text).toContain(SPLASH_LINK);
  });
});
