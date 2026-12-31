import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

/**
 * Hunt 05:53 PKT 2026-12-31 remaining PARTIALs (live aa53923):
 * (1) REST glutenfree-second-half: "Olive Table gluten-free khana
 *     milta hai kya, aur kitchen alag se certified hai kya is ke
 *     liye?" -> dietary decline + IRRELEVANT feeding-charge facet
 *     ("Khana/feeding price/package mein shamil hai ya extra/alag
 *     charge hai..."); certification half never named.
 * (2) DENT insurance-second-half: "BrightPath dental insurance
 *     accept karta hai kya, aur konsi insurance companies cover
 *     hain?" -> one generic decline; the which-companies half not
 *     named separately.
 * (3) FURN misspelled-sofa: "soffa ki prise kitni hai aur delivry
 *     charges kitne hain?" -> delivery GBP 29 + 7-10 din correct,
 *     "soffa prise ki price yahan listed nahi hai" although a sofa
 *     record is listed.
 */
const REST = [
  '[DEMO Olive Table Test Restaurant] Restaurant, prices in pounds sterling, located in London.',
  '[Menu] Product: Margherita Pizza\nPrice: GBP 14.00',
  '[Menu] Product: Grilled Salmon\nPrice: GBP 24.00',
  '[Menu] Product: Garden Salad\nPrice: GBP 9.00',
  '[Booking] Book a table for dining, open Mon-Sun 11am-11pm.',
].join('\n\n');
const REST_LISTED = [
  REST,
  '[Dietary] Gluten-free options are available on request. Our kitchen is separately certified for gluten-free preparation.',
].join('\n\n');
const DENT = [
  '[DEMO BrightPath Test Dental Clinic] Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 350.00',
  '[Hours] Open Mon-Sat 9am-6pm. Book an appointment by phone or chat.',
].join('\n\n');
const DENT_LISTED = [
  DENT,
  '[Insurance] We accept Bupa and AXA health insurance. HICAPS claiming is available at reception.',
].join('\n\n');
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 6-seater | Price: GBP 349.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const REST_P = { companyName: 'DEMO Olive Table Test Restaurant', businessType: 'restaurant' };
const DENT_P = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental clinic' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain0632 gluten-free: certification half named, no feeding-charge facet', () => {
  it('exact live shape, unlisted: both halves declined by name', async () => {
    const o = await ask('Olive Table gluten-free khana milta hai kya, aur kitchen alag se certified hai kya is ke liye?', REST, REST_P);
    console.log('GLUTEN =>', o.responseText);
    expect(o.responseText).toMatch(/gluten|dietary/i);
    expect(o.responseText).toMatch(/certified|certification/i);
    expect(o.responseText).not.toMatch(/feeding|shamil hai ya extra/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed variant: quotes listed gluten-free + certified kitchen', async () => {
    const o = await ask('Olive Table gluten-free khana milta hai kya, aur kitchen alag se certified hai kya is ke liye?', REST_LISTED, REST_P);
    console.log('GLUTEN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).toMatch(/certified/i);
    expect(o.responseText).not.toMatch(/feeding|shamil hai ya extra/i);
  });
  it('guard: real feeding-charge ask still binds its facet', async () => {
    const o = await ask('khana price mein shamil hai ya alag se charge lagega?', REST, REST_P);
    console.log('FEEDING GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/khana|feeding/i);
    expect(o.responseText).toMatch(/shamil|extra|alag/i);
  });
  it('EN neighbour: gluten-free + certified kitchen', async () => {
    const o = await ask('Do you have gluten-free food, and is the kitchen separately certified for it?', REST, REST_P);
    console.log('GLUTEN EN =>', o.responseText);
    expect(o.responseText).toMatch(/certified|certification/i);
    expect(o.responseText).not.toMatch(/feeding/i);
  });
});

describe('brain0632 insurance: acceptance + which-companies named separately', () => {
  it('exact live shape, unlisted: both halves named', async () => {
    const o = await ask('BrightPath dental insurance accept karta hai kya, aur konsi insurance companies cover hain?', DENT, DENT_P);
    console.log('INSURANCE =>', o.responseText);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/companies|company/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/Bupa|AXA/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed variant: quotes listed insurers, no invented ones', async () => {
    const o = await ask('BrightPath dental insurance accept karta hai kya, aur konsi insurance companies cover hain?', DENT_LISTED, DENT_P);
    console.log('INSURANCE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/Bupa/);
    expect(o.responseText).toMatch(/AXA/);
  });
  it('guard: single acceptance ask unchanged shape', async () => {
    const o = await ask('dental insurance accept karte hain kya?', DENT, DENT_P);
    console.log('INSURANCE SINGLE =>', o.responseText);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/listed nahi/i);
  });
  it('EN neighbour: which insurance companies do you accept', async () => {
    const o = await ask('Do you accept dental insurance, and which insurance companies are covered?', DENT, DENT_P);
    console.log('INSURANCE EN =>', o.responseText);
    expect(o.responseText).toMatch(/companies/i);
    expect(o.responseText).toMatch(/not listed/i);
  });
});

describe('brain0632 misspelled sofa: typo binding in compound price+delivery', () => {
  it('exact live shape: sofa price + delivery charge both answered', async () => {
    const o = await ask('soffa ki prise kitni hai aur delivry charges kitne hain?', FURN, FURN_P);
    console.log('SOFA =>', o.responseText);
    expect(o.responseText).toContain('799');
    expect(o.responseText).toContain('29');
    expect(o.responseText).not.toMatch(/soffa prise ki price yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: unlisted misspelled product still declines honestly', async () => {
    const o = await ask('wardrobe ki prise kitni hai aur delivry charges kitne hain?', FURN, FURN_P);
    console.log('WARDROBE GUARD =>', o.responseText);
    expect(o.responseText).not.toContain('799');
    expect(o.responseText).toMatch(/listed nahi/i);
  });
  it('two sofas listed: options named, never a garbled decline', async () => {
    const twoSofas = FURN + '\n\n[Leather Sofa] Product: Leather Sofa\nPrice: GBP 1299.00\nVariant: 2-seater | Price: GBP 1299.00 | Availability: In stock';
    const o = await ask('soffa ki prise kitni hai aur delivry charges kitne hain?', twoSofas, FURN_P);
    console.log('SOFA TWO =>', o.responseText);
    expect(o.responseText).toMatch(/799/);
    expect(o.responseText).toMatch(/1299|1,299/);
    expect(o.responseText).toContain('29');
    expect(o.responseText).not.toMatch(/soffa prise ki price yahan listed nahi/i);
  });
  it('completer level: shipping-only primary gets sofa price appended, not a decline', () => {
    // Live primary answered shipping only; the completer then
    // appended the garbled decline. Same inputs, direct.
    const out = compoundTwoQuestionCompletion(
      'soffa ki prise kitni hai aur delivry charges kitne hain?',
      FURN, 'roman-urdu',
      'Shipping charge GBP 29 hai. Dinon ka listed andaza ye hai: delivery ka listed andaza 7-10 din hai.');
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    console.log('SOFA COMPLETER =>', text);
    expect(text).toContain('799');
    expect(text).not.toMatch(/listed nahi/i);
  });
  it('completer guard: unlisted thing declines by its own name only', () => {
    const out = compoundTwoQuestionCompletion(
      'wardrobe ki prise kitni hai aur delivry charges kitne hain?',
      FURN, 'roman-urdu',
      'Shipping charge GBP 29 hai. Dinon ka listed andaza ye hai: delivery ka listed andaza 7-10 din hai.');
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    console.log('WARDROBE COMPLETER =>', text);
    expect(text).toMatch(/wardrobe ki price yahan listed nahi/i);
    expect(text).not.toMatch(/wardrobe prise/i);
    expect(text).not.toContain('799');
  });
  it('EN neighbour: misspelled table price + delivery', async () => {
    const o = await ask('what is the prise of the oak tabel and what are the delivry charges?', FURN, FURN_P);
    console.log('TABLE EN =>', o.responseText);
    expect(o.responseText).toContain('349');
    expect(o.responseText).toContain('29');
  });
});
