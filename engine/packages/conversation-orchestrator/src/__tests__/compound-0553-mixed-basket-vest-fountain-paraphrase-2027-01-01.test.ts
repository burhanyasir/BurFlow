import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 05:53 PKT 2027-01-01 live re-probe (old backend
 * aa53923): typed "1 cooling vest aur 1 cat water fountain
 * lena hai, total kitna hoga aur buy links bhej dein" again
 * answered "Edit 2-pack value Dog Cooling Vest A$99.95 +
 * water, offered easily on the go A$29.95 — total A$129.90"
 * with no buy links. The compound0353 fix for this exact
 * shape is already in the integrated base (c343d355) but is
 * not live yet; this suite pins the exact 0553 wording plus
 * paraphrase neighbours (reversed order, Roman-Urdu word
 * quantities "ek vest ek fountain") against that base.
 * Exact/reversed/ek-full already passed (0353 covered
 * them); the short-name shapes were a residual defect:
 * "ek vest ek fountain" shipped a shipping dump + only
 * the fountain link, "1 vest aur 1 fountain" a definite
 * A$139.90 (Premium dropped) + garble + 2-pack options
 * note + one link. Head-noun-only quantity segments
 * ("ek vest", "1 fountain") never bound, and a moneyless
 * basket body never reached the verifier.
 *
 * Correct binding: qty-1 vest = Single A$59.95 (never the
 * 2-pack A$99.95), fountain = its own record, variant
 * unnamed so honest Standard/Premium range
 * A$79.95-A$94.95, total A$139.90-A$154.90, both buy links,
 * never the A$29.95 bottle fragment. Prices/links bind from
 * the KB records below only — nothing hardcoded in product
 * code; real-store fountain price stays unresolved.
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const FOUNTAIN_LINK = 'https://wagbreeze.store/products/cat-water-fountain';
const BOTTLE_LINK = 'https://wagbreeze.store/products/portable-dog-water-bottle';
const CAR_LINK = 'https://wagbreeze.store/products/dog-car-hammock';
const CAT_LINK = 'https://wagbreeze.store/products/cat-window-hammock';

// Live-shaped KB, same records as compound0353: garble vest
// records, fountain Standard/Premium record, portable bottle
// + garbled description-fragment record at A$29.95, hammock
// siblings, shipping policy.
const LIVE_KB = [
  `[edit 2-pack value Dog Cooling Vest] Product: edit 2-pack value Dog Cooling Vest\nPrice: AUD 99.95\nURL: ${VEST_LINK}`,
  `[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
  `[Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear] Product: Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
  `[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Standard | Price: AUD 79.95 | Availability: In stock\nVariant: Premium | Price: AUD 94.95 | Availability: In stock\nURL: ${FOUNTAIN_LINK}`,
  `[Portable Dog Water Bottle & Collapsible Bowl] Product: Portable Dog Water Bottle & Collapsible Bowl\nPrice: AUD 29.95\nVariant: Default | Price: AUD 29.95 | Availability: In stock\nURL: ${BOTTLE_LINK}`,
  `[water, offered easily on the go] Product: water, offered easily on the go\nPrice: AUD 29.95\nURL: ${BOTTLE_LINK}`,
  `[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: ${CAR_LINK}`,
  `[AEDT WagBreeze Australia Cat Window Hammock] Product: AEDT WagBreeze Australia Cat Window Hammock\nPrice: AUD 69.95\nURL: ${CAT_LINK}`,
  '[Shipping policy] Shipping is free within Australia. Orders are dispatched within 1-3 business days. Delivery estimate 7-17 days after dispatch. Tracking is provided after dispatch.',
  '[Returns and exchanges] If you ordered the wrong size, you can request an exchange within 30 days of delivery.',
].join('\n\n');

function ask(message: string, kb: string = LIVE_KB) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' } } as any) as Promise<any>;
}
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const GARBLE = /edit 2-pack value|Shop the Cooling|Shop summer cooling Sale|offered easily on the go/i;
const ASK = '1 cooling vest aur 1 cat water fountain lena hai, total kitna hoga aur buy links bhej dein';
const LIVE_REPLY = 'Edit 2-pack value Dog Cooling Vest A$99.95 + water, offered easily on the go A$29.95 — total A$129.90 bane ga, listed prices ke hisaab se.';

function expectBasket(text: string) {
  expect(text).toContain('A$59.95');
  expect(text).toContain('A$79.95');
  expect(text).toContain('A$94.95');
  expect(text).toContain('A$139.90');
  expect(text).toContain('A$154.90');
  expect(text).not.toContain('A$99.95');
  expect(text).not.toContain('A$29.95');
  expect(text).not.toContain('A$129.90');
  expect(text).toContain(VEST_LINK);
  expect(text).toContain(FOUNTAIN_LINK);
  expect(text).not.toContain(BOTTLE_LINK);
  expect(text).not.toMatch(GARBLE);
  expect(text).not.toMatch(CANNED);
}

describe('compound0553 vest+fountain exact shape + paraphrases (live KB)', () => {
  it('composer: exact 0553 ask = single 59.95 + fountain 79.95-94.95 = 139.90-154.90, both links', async () => {
    const o = await ask(ASK);
    console.log('0553 exact composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('verifier: exact 0553 live reply repaired to range total + both links, garble stripped', () => {
    const out = completeCompoundAnswer(ASK, LIVE_REPLY, LIVE_KB, 'roman-urdu');
    console.log('0553 exact verifier =>', out.text);
    expectBasket(out.text);
  });
  it('paraphrase reversed order: 1 fountain aur 1 vest = 139.90-154.90 + both links', async () => {
    const o = await ask('1 cat water fountain aur 1 cooling vest lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0553 reversed composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase word quantities: ek cooling vest aur ek cat water fountain = 139.90-154.90 + both links', async () => {
    const o = await ask('ek cooling vest aur ek cat water fountain lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0553 ek-full composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase short names: ek vest ek fountain = 139.90-154.90 + both links', async () => {
    const o = await ask('ek vest ek fountain lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0553 ek-short composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase short reversed: ek fountain aur ek vest = 139.90-154.90 + both links', async () => {
    const o = await ask('ek fountain aur ek vest lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0553 ek-short-reversed composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('paraphrase digit short names: 1 vest aur 1 fountain = 139.90-154.90 + both links', async () => {
    const o = await ask('1 vest aur 1 fountain lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0553 digit-short composer =>', o.responseText);
    expectBasket(o.responseText);
  });
  it('guard qty-2 short name: 2 vest aur 1 fountain = 2-pack 99.95 + range = 179.90-194.90 + both links', async () => {
    const o = await ask('2 vest aur 1 fountain lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0553 qty2-short composer =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$179.90');
    expect(o.responseText).toContain('A$194.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(FOUNTAIN_LINK);
    expect(o.responseText).not.toContain(BOTTLE_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard lone short name: 1 vest total + link = single 59.95, never 2-pack', async () => {
    const o = await ask('1 vest lena hai, total kitna hoga aur buy link bhej dein');
    console.log('0553 lone-vest composer =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
