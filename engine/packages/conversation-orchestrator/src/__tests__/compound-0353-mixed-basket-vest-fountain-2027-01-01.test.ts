import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 03:53 PKT 2027-01-01 live defect (class):
 * WagBreeze mixed basket "1 cooling vest aur 1 cat water
 * fountain lena hai, total kitna hoga aur buy links bhej dein"
 * answered "Edit 2-pack value Dog Cooling Vest A$99.95 + water,
 * offered easily on the go A$29.95 — total A$129.90", no links.
 * Qty-1 vest must bind the Single form (A$59.95), never the
 * 2-pack; "cat water fountain" must bind the fountain record
 * by its title tokens, never the portable water bottle / a
 * garbled description-fragment record sharing only "water".
 * Fountain record (brain23/brain25 fixtures): Standard
 * A$79.95 / Premium A$94.95 — variant unspecified, so the
 * total is the honest range 59.95+79.95=139.90 to
 * 59.95+94.95=154.90, with both buy links, no garble.
 * Real-store fountain price is unresolved — nothing here
 * hardcodes it; prices bind from the KB record only.
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const FOUNTAIN_LINK = 'https://wagbreeze.store/products/cat-water-fountain';
const BOTTLE_LINK = 'https://wagbreeze.store/products/portable-dog-water-bottle';
const CAR_LINK = 'https://wagbreeze.store/products/dog-car-hammock';
const CAT_LINK = 'https://wagbreeze.store/products/cat-window-hammock';

// Live-shaped: garble vest records, fountain range record,
// portable bottle + garbled description-fragment record at
// A$29.95, hammock siblings, shipping policy.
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

describe('compound0353 mixed basket vest+fountain (live KB)', () => {
  it('composer: exact live ask = single 59.95 + fountain 79.95-94.95 = 139.90-154.90, both links, no garble/bottle', async () => {
    const o = await ask(ASK);
    console.log('0353 exact composer =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain('A$79.95');
    expect(o.responseText).toContain('A$94.95');
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toContain('A$154.90');
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toContain('A$29.95');
    expect(o.responseText).not.toContain('A$129.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(FOUNTAIN_LINK);
    expect(o.responseText).not.toContain(BOTTLE_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('verifier: exact live reply repaired to equation+links, garble stripped', () => {
    const out = completeCompoundAnswer(ASK,
      'Edit 2-pack value Dog Cooling Vest A$99.95 + water, offered easily on the go A$29.95 — total A$129.90 bane ga, listed prices ke hisaab se.',
      LIVE_KB, 'roman-urdu');
    console.log('0353 exact verifier =>', out.text);
    expect(out.text).toContain('A$139.90');
    expect(out.text).toContain('A$154.90');
    expect(out.text).toContain(VEST_LINK);
    expect(out.text).toContain(FOUNTAIN_LINK);
    expect(out.text).not.toContain(BOTTLE_LINK);
    expect(out.text).not.toContain('A$99.95');
    expect(out.text).not.toContain('A$29.95');
    expect(out.text).not.toMatch(GARBLE);
    expect(out.text).not.toMatch(CANNED);
  });
  it('variant 2 vest + 1 fountain = 2-pack 99.95 + 79.95-94.95 = 179.90-194.90 + links', async () => {
    const o = await ask('2 cooling vest aur 1 cat water fountain lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0353 2+1 composer =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$179.90');
    expect(o.responseText).toContain('A$194.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(FOUNTAIN_LINK);
    expect(o.responseText).not.toContain(BOTTLE_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it('variant reversed order: 1 fountain aur 1 vest = 139.90-154.90', async () => {
    const o = await ask('1 cat water fountain aur 1 cooling vest lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0353 reversed composer =>', o.responseText);
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toContain('A$154.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(FOUNTAIN_LINK);
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it('variant English: 1 cooling vest and 1 cat water fountain total + links', async () => {
    const o = await ask('I want 1 cooling vest and 1 cat water fountain, what is the total and please send the buy links');
    console.log('0353 EN composer =>', o.responseText);
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toContain('A$154.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(FOUNTAIN_LINK);
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it('guard compound0253: 2 vest + 1 car hammock still 179.90', async () => {
    const o = await ask('2 cooling vest aur 1 car hammock lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0353 guard 0253 =>', o.responseText);
    expect(o.responseText).toContain('A$179.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it('guard compound0153: 3 vest + 2 cat hammock still 299.80', async () => {
    const o = await ask('3 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0353 guard 0153 =>', o.responseText);
    expect(o.responseText).toMatch(/total A\$299\.80/i);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAT_LINK);
  });
  it('subset KB (no fountain record): never binds bottle fragment, honest unbound note', async () => {
    const subset = LIVE_KB.split('\n\n')
      .filter((b) => !b.includes('Cat Water Fountain')).join('\n\n');
    const o = await ask(ASK, subset);
    console.log('0353 subset composer =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toContain('A$29.95');
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toContain(BOTTLE_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).toMatch(/nahi mili|not listed|cannot|nahi bana/i);
    const out = completeCompoundAnswer(ASK,
      'Edit 2-pack value Dog Cooling Vest A$99.95 + water, offered easily on the go A$29.95 — total A$129.90 bane ga, listed prices ke hisaab se.',
      subset, 'roman-urdu');
    console.log('0353 subset verifier =>', out.text);
    expect(out.text).toContain('A$59.95');
    expect(out.text).toContain(VEST_LINK);
    expect(out.text).not.toContain('A$29.95');
    expect(out.text).not.toContain('A$129.90');
    expect(out.text).not.toMatch(GARBLE);
  });
  it('variant named: premium fountain binds 94.95 definite, total 154.90', async () => {
    const o = await ask('1 cooling vest aur 1 premium cat water fountain lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0353 premium composer =>', o.responseText);
    expect(o.responseText).toContain('A$154.90');
    expect(o.responseText).not.toContain('A$139.90');
    expect(o.responseText).toContain(FOUNTAIN_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it('range-headline fountain record (no variants): total range kept', async () => {
    const kb = [
      `[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
      `[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95 - AUD 94.95\nURL: ${FOUNTAIN_LINK}`,
      `[water, offered easily on the go] Product: water, offered easily on the go\nPrice: AUD 29.95\nURL: ${BOTTLE_LINK}`,
    ].join('\n\n');
    const o = await ask(ASK, kb);
    console.log('0353 range-headline composer =>', o.responseText);
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toContain('A$154.90');
    expect(o.responseText).toContain(FOUNTAIN_LINK);
    expect(o.responseText).not.toContain('A$29.95');
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it('guard lone fountain price ask: fountain range, never bottle 29.95', async () => {
    const o = await ask('cat water fountain ki price kya hai?');
    console.log('0353 lone fountain =>', o.responseText);
    expect(o.responseText).toMatch(/79\.95/);
    expect(o.responseText).not.toContain('A$29.95');
    expect(o.responseText).not.toContain(BOTTLE_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
