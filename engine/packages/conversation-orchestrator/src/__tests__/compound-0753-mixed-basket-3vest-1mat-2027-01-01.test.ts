import { describe, it, expect } from 'vitest';
import { processConversationBrain, buildTimeoutFallback } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 07:53 PKT 2027-01-01 live defect (old backend
 * aa53923): typed "3 cooling vest aur 1 cooling mat lene
 * hain, total kitna hoga aur buy links bhej dein" answered
 * with a generic English human handoff, no total, no links.
 * Class: qty-3 item (cheapest exact cover from its OWN KB
 * forms: vest 2-pack A$99.95 + single A$59.95 = A$159.90,
 * consistent with lone qty-3 binding) + qty-1 distinct item
 * (mat single A$64.95, no mat pack record in fixture) must
 * bind BOTH, total A$224.85, both buy links, no garble /
 * handoff / dump. Prices only from typed KB records.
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

function ask(message: string, kb: string = LIVE_KB) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' } } as any) as Promise<any>;
}

const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const GARBLE = /edit 2-pack value|Shop the Cooling|Shop summer cooling Sale/i;
const OTHER_OPTIONS = /other options|dusre options|aur options/i;
const HANDOFF = /someone from our team reach out|get this right for you/i;
const ASK = '3 cooling vest aur 1 cooling mat lene hain, total kitna hoga aur buy links bhej dein';
const LIVE_REPLY = 'I want to get this right for you. Would you like me to have someone from our team reach out with the details?';

function expectBasket(text: string) {
  expect(text).toContain('A$159.90');
  expect(text).toContain('A$64.95');
  expect(text).toContain('A$224.85');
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

describe('compound0753 mixed basket 3 vest + 1 mat (live KB)', () => {
  it('composer: exact 0753 ask = (99.95+59.95) + 64.95 = 224.85, both links', async () => {
    const o = await ask(ASK);
    console.log('0753 exact composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('verifier: exact 0753 live handoff repaired to full basket + both links', () => {
    const out = completeCompoundAnswer(ASK, LIVE_REPLY, LIVE_KB, 'roman-urdu');
    console.log('0753 exact verifier =>', out.text);
    expectBasket(out.text);
  });
  it('paraphrase reversed order: 1 mat aur 3 vest = 224.85 + both links', async () => {
    const o = await ask('1 cooling mat aur 3 cooling vest lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0753 reversed composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase word quantities: teen vest aur ek mat = 224.85 + both links', async () => {
    const o = await ask('teen cooling vest aur ek cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0753 teen-ek composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase short names: 3 vest 1 mat = 224.85 + both links', async () => {
    const o = await ask('3 vest 1 mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0753 short composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase short reversed: ek mat teen vest = 224.85 + both links', async () => {
    const o = await ask('ek mat aur teen vest lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0753 short-reversed composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('English neighbour: 3 cooling vests and 1 cooling mat = 224.85 + both links', async () => {
    const o = await ask('I want 3 cooling vests and 1 cooling mat, what is the total and please send the buy links');
    console.log('0753 EN composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('guard lone 3 vest: cheapest cover 2-pack+single 159.90 + vest link, no mat', async () => {
    const o = await ask('3 cooling vest lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0753 lone-3vest composer =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(HANDOFF);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard lone vest: single 59.95 + link, never 2-pack', async () => {
    const o = await ask('1 cooling vest lena hai, total kitna hoga aur buy link bhej dein');
    console.log('0753 lone-vest composer =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard 2 vest + 1 mat: vest 2-pack 99.95 + mat 64.95 = 164.90 + both links', async () => {
    const o = await ask('2 cooling vest aur 1 cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0753 2vest-1mat composer =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$64.95');
    expect(o.responseText).toContain('A$164.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard 1 vest + 2 mat regression: 59.95 + 2x64.95 = 189.85 + both links', async () => {
    const o = await ask('1 cooling vest aur 2 cooling mat lene hain, total kitna hoga aur buy links bhej dein');
    console.log('0753 1vest-2mat composer =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain('A$129.90');
    expect(o.responseText).toContain('A$189.85');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });

  it('timeout fallback: exact 0753 ask binds basket, never handoff-only', () => {
    const provider: any = { hasOwnKnowledge: () => true, getBusinessKnowledge: () => LIVE_KB };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const o: any = buildTimeoutFallback({
      message: ASK, responseText: '', legacyMemory: memory, tenantId: 't',
      knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' },
    } as any);
    console.log('0753 timeout fallback =>', o.responseText);
    expectBasket(o.responseText);
  });
});
