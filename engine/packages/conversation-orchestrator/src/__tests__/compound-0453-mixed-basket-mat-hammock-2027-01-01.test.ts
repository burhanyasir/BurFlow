import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 04:53 PKT 2027-01-01 live defect (class):
 * WagBreeze mixed basket "2 cooling mat aur 1 dog car hammock
 * lena hai, total kitna hoga aur buy links bhej dein" answered
 * "Do XL Pet Cooling Mat ka total A$129.90 hoga (2 × A$64.95).
 * Order se pehle bas ye confirm kar dein: pet ka weight kitna
 * hai..." — hammock dropped entirely, no buy links, a
 * size/weight clarifier replaced basket completion.
 * Class: first item qty>=2 + second distinct item qty 1 must
 * bind BOTH from KB records (never hardcoded), total = sum,
 * both buy links when asked, no clarifier hijacking a
 * buy/total ask. Variant-priced item = honest range (0353);
 * record absent from ranked subset = honest not-found note,
 * never dropped silently, never sibling/fragment bound.
 * Fixtures: XL Pet Cooling Mat A$64.95 (brain25 live shape),
 * Dog Car Hammock & Waterproof Seat Cover A$79.95 (0253/0353),
 * vest single A$59.95 / 2-pack A$99.95, fountain Standard
 * A$79.95 / Premium A$94.95 (brain23/brain25). Main total:
 * 2×64.95 + 79.95 = 209.85.
 */
const MAT_LINK = 'https://wagbreeze.store/products/xl-pet-cooling-mat';
const CAR_LINK = 'https://wagbreeze.store/products/dog-car-hammock';
const CAT_LINK = 'https://wagbreeze.store/products/cat-window-hammock';
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const FOUNTAIN_LINK = 'https://wagbreeze.store/products/cat-water-fountain';

const LIVE_KB = [
  `[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock\nURL: ${MAT_LINK}`,
  `[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: ${CAR_LINK}`,
  `[AEDT WagBreeze Australia Cat Window Hammock] Product: AEDT WagBreeze Australia Cat Window Hammock\nPrice: AUD 69.95\nURL: ${CAT_LINK}`,
  `[Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear] Product: Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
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
const CLARIFIER = /weight kitna|confirm kar dein: pet/i;
const ASK = '2 cooling mat aur 1 dog car hammock lena hai, total kitna hoga aur buy links bhej dein';
const LIVE_REPLY = 'Do XL Pet Cooling Mat ka total A$129.90 hoga (2 × A$64.95). Order se pehle bas ye confirm kar dein: pet ka weight kitna hai, taake size sahi bheja jaye?';

describe('compound0453 mixed basket 2 mat + 1 hammock (live KB)', () => {
  it('composer: exact live ask = 2×64.95 + 79.95 = 209.85, both links, no clarifier', async () => {
    const o = await ask(ASK);
    console.log('0453 exact composer =>', o.responseText);
    expect(o.responseText).toContain('A$64.95');
    expect(o.responseText).toContain('A$79.95');
    expect(o.responseText).toContain('A$209.85');
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toContain(CAT_LINK);
    expect(o.responseText).not.toContain(VEST_LINK);
    expect(o.responseText).not.toMatch(CLARIFIER);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('verifier: exact live reply repaired to full basket + links, clarifier gone', () => {
    const out = completeCompoundAnswer(ASK, LIVE_REPLY, LIVE_KB, 'roman-urdu');
    console.log('0453 exact verifier =>', out.text);
    expect(out.text).toContain('A$209.85');
    expect(out.text).toContain('A$79.95');
    expect(out.text).toContain(MAT_LINK);
    expect(out.text).toContain(CAR_LINK);
    expect(out.text).not.toContain(CAT_LINK);
    expect(out.text).not.toMatch(CLARIFIER);
    expect(out.text).not.toMatch(CANNED);
  });
  it('variant reversed order: 1 hammock aur 2 mat = 209.85 + links', async () => {
    const o = await ask('1 dog car hammock aur 2 cooling mat lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0453 reversed composer =>', o.responseText);
    expect(o.responseText).toContain('A$209.85');
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(CLARIFIER);
  });
  it('variant English: 2 cooling mats and 1 dog car hammock = 209.85 + links', async () => {
    const o = await ask('I want 2 cooling mats and 1 dog car hammock, what is the total and please send the buy links');
    console.log('0453 EN composer =>', o.responseText);
    expect(o.responseText).toContain('A$209.85');
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(CLARIFIER);
  });
  it('variant 1 mat + 1 hammock = 144.90 + links', async () => {
    const o = await ask('1 cooling mat aur 1 dog car hammock lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0453 1+1 composer =>', o.responseText);
    expect(o.responseText).toContain('A$144.90');
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(CLARIFIER);
  });
  it('guard compound0253: 2 vest + 1 hammock still 179.90', async () => {
    const o = await ask('2 cooling vest aur 1 car hammock lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0453 guard 0253 =>', o.responseText);
    expect(o.responseText).toContain('A$179.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(CAR_LINK);
  });
  it('guard compound0353: 1 vest + 1 fountain still 139.90-154.90 range', async () => {
    const o = await ask('1 cooling vest aur 1 cat water fountain lena hai, total kitna hoga aur buy links bhej dein');
    console.log('0453 guard 0353 =>', o.responseText);
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toContain('A$154.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(FOUNTAIN_LINK);
    expect(o.responseText).not.toContain(MAT_LINK);
  });
  it('variant-priced mat (M 49.95 / XL 64.95): honest range total 179.85-209.85', async () => {
    const kb = [
      `[Pet Cooling Mat] Product: Pet Cooling Mat\nPrice: AUD 49.95\nVariant: M | Price: AUD 49.95 | Availability: In stock\nVariant: XL | Price: AUD 64.95 | Availability: In stock\nURL: ${MAT_LINK}`,
      `[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: ${CAR_LINK}`,
    ].join('\n\n');
    const o = await ask(ASK, kb);
    console.log('0453 range composer =>', o.responseText);
    expect(o.responseText).toContain('A$179.85');
    expect(o.responseText).toContain('A$209.85');
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).toContain(CAR_LINK);
    expect(o.responseText).not.toMatch(CLARIFIER);
  });
  it('subset KB (no hammock record): mat bound + honest not-found note, never cat hammock sibling', async () => {
    const subset = LIVE_KB.split('\n\n')
      .filter((b) => !b.includes('Dog Car Hammock')).join('\n\n');
    const o = await ask(ASK, subset);
    console.log('0453 subset composer =>', o.responseText);
    expect(o.responseText).toContain('A$129.90');
    expect(o.responseText).toContain(MAT_LINK);
    expect(o.responseText).not.toContain(CAT_LINK);
    expect(o.responseText).not.toContain('A$69.95');
    expect(o.responseText).not.toMatch(CLARIFIER);
    expect(o.responseText).toMatch(/nahi mili|not listed|cannot|nahi bana/i);
    const out = completeCompoundAnswer(ASK, LIVE_REPLY, subset, 'roman-urdu');
    console.log('0453 subset verifier =>', out.text);
    expect(out.text).toContain('A$129.90');
    expect(out.text).toContain(MAT_LINK);
    expect(out.text).not.toContain(CAT_LINK);
    expect(out.text).not.toMatch(CLARIFIER);
    expect(out.text).toMatch(/nahi mili|not listed|cannot|nahi bana/i);
  });
});
