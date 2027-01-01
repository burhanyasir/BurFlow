import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 02:53 PKT 2027-01-01 live defect (class):
 * WagBreeze mixed basket "2 cooling vest aur 1 car hammock
 * lena hai, total kitna hoga aur buy links bhej dein"
 * shipped a shipping/dispatch/tracking dump + garble
 * "edit 2-pack value Dog Cooling Vest A$99.95", NO total,
 * NO links. Mixed basket (qty of A + qty of B) must parse
 * per-product quantities, cheapest-cover each product
 * (2 vests = 2-pack A$99.95), equation-total across
 * products (99.95 + car hammock A$79.95 = A$179.90),
 * bound buy link per item/form, and never dump
 * shipping/dispatch/tracking facets that were not asked.
 * Car hammock price A$79.95 is the catalogue record used
 * by prior basket tests (brain0553/brain1153 fixtures).
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const CAR_LINK = 'https://wagbreeze.store/products/dog-car-hammock';
const CAT_LINK = 'https://wagbreeze.store/products/cat-window-hammock';

// Live-shaped: garble vest records, car + cat hammock
// siblings, shipping/dispatch/tracking policy records.
const LIVE_KB = [
  `[edit 2-pack value Dog Cooling Vest] Product: edit 2-pack value Dog Cooling Vest\nPrice: AUD 99.95\nURL: ${VEST_LINK}`,
  `[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
  `[Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear] Product: Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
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
const GARBLE = /edit 2-pack value|Shop the Cooling|Shop summer cooling Sale/i;
const SHIP_DUMP = /tracking|dispatch|7-17|shipping free|shipping charge/i;
const ASK = '2 cooling vest aur 1 car hammock lena hai, total kitna hoga aur buy links bhej dein';

describe('compound0253 mixed basket vest+hammock (live KB)', () => {
  it('composer: exact live ask = 99.95 + 79.95 = 179.90, both links, no dump/garble', async () => {
    const o = await ask(ASK);
    console.log('0253 exact composer =>', o.responseText);
    expect(o.responseText).toContain('A$179.90');
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$79.95');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toContain(CAT_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(SHIP_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('verifier: exact live reply repaired to equation+links, dump stripped', () => {
    const out = completeCompoundAnswer(ASK,
      'Australia mein shipping free hai — checkout par koi shipping charge nahi lagta. Dinon ka listed andaza ye hai: dispatch aam tor par 1-3 business days mein hota hai, dispatch ke baad delivery ka andaza 7-17 din hai. Tracking bhi listed hai — dispatch ke baad tracking milti hai. edit 2-pack value Dog Cooling Vest ki listed price A$99.95 hai.',
      LIVE_KB, 'roman-urdu');
    console.log('0253 exact verifier =>', out.text);
    expect(out.text).toContain('A$179.90');
    expect(out.text).toContain(VEST_LINK);
    expect(out.text).toContain(CAR_LINK);
    expect(out.text).not.toMatch(GARBLE);
    expect(out.text).not.toMatch(SHIP_DUMP);
    expect(out.text).not.toMatch(CANNED);
  });
  it('variant 1 vest + 2 car hammock = 59.95 + 159.90 = 219.85 + links', async () => {
    const o = await ask('1 cooling vest aur 2 car hammock lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0253 1+2 composer =>', o.responseText);
    expect(o.responseText).toContain('A$219.85');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(SHIP_DUMP);
  });
  it('variant 3 vest + 1 car hammock = 159.90 + 79.95 = 239.85 + links', async () => {
    const o = await ask('3 cooling vest aur 1 car hammock lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0253 3+1 composer =>', o.responseText);
    expect(o.responseText).toContain('A$239.85');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(SHIP_DUMP);
  });
  it('variant reversed order: 1 car hammock aur 2 cooling vest = 179.90', async () => {
    const o = await ask('1 car hammock aur 2 cooling vest lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0253 reversed composer =>', o.responseText);
    expect(o.responseText).toContain('A$179.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(SHIP_DUMP);
  });
  it('variant English: 2 cooling vests and 1 car hammock total + links', async () => {
    const o = await ask('I want 2 cooling vests and 1 car hammock, what is the total and please send the buy links');
    console.log('0253 EN composer =>', o.responseText);
    expect(o.responseText).toContain('A$179.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(SHIP_DUMP);
  });
  it('guard: shipping explicitly asked beside basket keeps shipping fact', async () => {
    const o = await ask('2 cooling vest aur 1 car hammock lena hai, total kitna hoga, buy links bhej dein aur shipping free hai kya?');
    console.log('0253 shipping-asked guard =>', o.responseText);
    expect(o.responseText).toContain('A$179.90');
    expect(o.responseText).toMatch(/shipping/i);
  });
  it('guard compound0153: 3 vest + 2 cat hammock still 299.80', async () => {
    const o = await ask('3 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0253 guard cat =>', o.responseText);
    expect(o.responseText).toMatch(/total A\$299\.80/i);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAT_LINK);
  });
});
