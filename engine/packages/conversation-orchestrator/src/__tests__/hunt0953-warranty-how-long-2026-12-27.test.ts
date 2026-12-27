import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt0953 BRAIN: warranty/guarantee "how long" spurious
 * duration half (candidate from integrate-0853). Overlap grep
 * on base e7c4e733: warrantyReply (brain1853b) and the
 * compound warranty facet (1653) exist, RU "warranty kitni
 * hai" is covered, but no suite asks EN "how long is the
 * warranty/guarantee" or RU "kitni der ki hai". Reproduce:
 *  - "How long is the warranty?" beside a listed 2-year
 *    warranty -> quote + spurious "How long the Warranty
 *    policy takes is not listed" (compound duration facet
 *    binds the policy card; its quantity regex knows
 *    minutes/hours/days, never years).
 *  - "How long does the warranty/guarantee last?" -> the
 *    cooling-duration facet (how long + lasts, no cooling
 *    noun required) answers "I don't have a cooling
 *    duration listed" on electronics/furniture tenants.
 *  - Unlisted warranty -> warranty honest + duration-takes
 *    honest + duplicate warranty-period honest (the warranty
 *    facet's covered regex does not recognise "isn't listed").
 *  - Compound price + how-long-warranty -> spurious
 *    "How long the Smart Speaker takes is not listed".
 *  - Compound warranty + delivery how-long -> delivery half
 *    false-honest beside a listed "3-5 business days"
 *    (quoted regex has no room for "business").
 * Class (generic core, every tenant type): a duration ask
 * whose subject is warranty/guarantee/garanti is owned by
 * the warranty facet — listed period quotes verbatim,
 * period-less listed warranty gets a period-named honest,
 * unlisted gets one facet-named honest; the generic duration
 * and cooling facets never spawn beside it. A second real
 * duration subject (delivery) still answers its own half.
 * Genuine cooling/battery duration asks are untouched, and a
 * sibling product's warranty period never binds.
 */
const ELEC_KB = [
  '[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars.',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 59.99\nDetails: Wi-Fi 6 and Bluetooth 5.3 connectivity.',
  '[Wireless Earbuds] Product: Wireless Earbuds\nPrice: USD 39.99\nDetails: Bluetooth earbuds with charging case.',
  '[Warranty policy] Every product includes a 2-year warranty covering manufacturing defects.',
  '[Shipping policy] Shipping costs USD 6.99 flat per order. Delivery takes 3-5 business days.',
].join('\n\n');
const ELEC_NO_WARRANTY_KB = ELEC_KB.replace(
  '[Warranty policy] Every product includes a 2-year warranty covering manufacturing defects.',
  '[Returns policy] Returns are accepted within 30 days.');
const ELEC_PERIODLESS_KB = ELEC_KB.replace(
  'Every product includes a 2-year warranty covering manufacturing defects.',
  'The warranty covers manufacturing defects and faulty parts.');
// Sibling trap: only the earbuds record carries a warranty period.
const ELEC_SIBLING_KB = [
  '[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars.',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 59.99\nDetails: Wi-Fi 6 and Bluetooth 5.3 connectivity.',
  '[Wireless Earbuds] Product: Wireless Earbuds\nPrice: USD 39.99\nDetails: Bluetooth earbuds. The Wireless Earbuds include a 1-year warranty.',
  '[Shipping policy] Shipping costs USD 6.99 flat per order.',
].join('\n\n');
const FURN_KB = [
  '[DEMO Nord Test Furniture Store] DEMO test furniture store, prices in pounds.',
  '[Oak Sofa] Product: Oak Sofa\nPrice: GBP 899.00\nDetails: Solid oak frame sofa.',
  '[Guarantee] All sofas come with a 10-year frame guarantee.',
  '[Delivery] Delivery takes 2-3 weeks.',
].join('\n\n');
const AUTO_KB = [
  '[DEMO City Auto Repairs] DEMO test auto repair workshop.',
  '[Brake service] Service: Brake service\nPrice: AUD 249.00\nDetails: Brake pads and inspection.',
  '[Repair warranty] Repairs carry a 12-month warranty on parts and labour.',
].join('\n\n');
const PET_KB = [
  '[DEMO Wag Test Pet Store] DEMO test pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nDetails: Soak in water, wring and wear.',
  '[Shipping policy] Shipping is free Australia-wide.',
].join('\n\n');
const ELEC: any = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'Electronics store' };
const FURN: any = { companyName: 'DEMO Nord', businessType: 'furniture', industry: 'Furniture store' };
const AUTO: any = { companyName: 'DEMO City Auto', businessType: 'automotive', industry: 'Auto repairs' };
const PET: any = { companyName: 'DEMO Wag', businessType: 'pet-store', industry: 'Pet store' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const SPURIOUS = /how long[^.]*takes is not listed|duration \(kitna time|cooling duration|kitna time lagta hai, ye duration/i;
const CANNED = /tafseel mere paas|temporarily unavailable|don't have that in the details/i;

describe('hunt0953 warranty/guarantee how-long owns its duration', () => {
  it('EN how long is the warranty quotes listed period only', async () => {
    const out = await ask('How long is the warranty?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/2-year warranty/);
    expect(out.responseText).not.toMatch(SPURIOUS);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN how long warranty on named product quotes, no speaker duration', async () => {
    const out = await ask('How long is the warranty on the smart speaker?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/2-year warranty/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('EN how long does the warranty last is not cooling duration', async () => {
    const out = await ask('How long does the warranty last?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/2-year warranty/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('RU warranty kitni der ki hai quotes listed period only', async () => {
    const out = await ask('warranty kitni der ki hai?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/2-year warranty/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('EN how long is the guarantee quotes listed period only', async () => {
    const out = await ask('How long is the guarantee?', FURN_KB, FURN);
    expect(out.responseText).toMatch(/10-year frame guarantee/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('EN how long does the guarantee last is not cooling duration', async () => {
    const out = await ask('How long does the guarantee last?', FURN_KB, FURN);
    expect(out.responseText).toMatch(/10-year frame guarantee/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('RU garanti kitni der ki hai quotes listed period only', async () => {
    const out = await ask('garanti kitni der ki hai?', FURN_KB, FURN);
    expect(out.responseText).toMatch(/10-year frame guarantee/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('service tenant repair warranty how long quotes listed period', async () => {
    const out = await ask('How long is the repair warranty?', AUTO_KB, AUTO);
    expect(out.responseText).toMatch(/12-month warranty/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('unlisted warranty how long is one facet honest, no duplicates', async () => {
    const out = await ask('How long is the warranty?', ELEC_NO_WARRANTY_KB, ELEC);
    expect(out.responseText).toMatch(/warranty isn't listed|warranty period/i);
    expect(out.responseText).not.toMatch(SPURIOUS);
    expect(out.responseText).not.toMatch(/warranty period is not listed/i);
    expect(out.responseText).not.toMatch(/2-year/);
  });
  it('unlisted warranty lasts form is not cooling duration', async () => {
    const out = await ask('How long does the warranty last?', ELEC_NO_WARRANTY_KB, ELEC);
    expect(out.responseText).toMatch(/warranty/i);
    expect(out.responseText).not.toMatch(SPURIOUS);
    expect(out.responseText).not.toMatch(/2-year/);
  });
  it('period-less listed warranty gets period honest, not duration-takes', async () => {
    const out = await ask('How long is the warranty?', ELEC_PERIODLESS_KB, ELEC);
    expect(out.responseText).toMatch(/warranty covers manufacturing defects/i);
    expect(out.responseText).toMatch(/warranty period is not listed/i);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('compound price + how-long warranty answers both, no spurious half', async () => {
    const out = await ask('What is the price of the smart speaker and how long is the warranty?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/59\.99/);
    expect(out.responseText).toMatch(/2-year warranty/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('compound warranty + delivery how-long answers both halves listed', async () => {
    const out = await ask('How long is the warranty and how long does delivery take?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/2-year warranty/);
    expect(out.responseText).toMatch(/3-5 business days/);
    expect(out.responseText).not.toMatch(/delivery takes \(the duration\) is not listed/i);
    expect(out.responseText).not.toMatch(/cooling duration/i);
  });
  it('sibling warranty period never binds named ask', async () => {
    const out = await ask('How long is the warranty on the smart speaker?', ELEC_SIBLING_KB, ELEC);
    expect(out.responseText).not.toMatch(/1-year/);
    expect(out.responseText).toMatch(/warranty/i);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('guard: genuine cooling duration ask still cooling honest', async () => {
    const out = await ask('How long does the cooling vest stay cool?', PET_KB, PET);
    expect(out.responseText).toMatch(/stays cool is not listed|cooling/i);
    expect(out.responseText).not.toMatch(/warranty/i);
  });
  it('guard: battery how-long still battery facet', async () => {
    const out = await ask('How long does the smart speaker battery last?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/battery/i);
    expect(out.responseText).not.toMatch(/cooling duration/i);
    expect(out.responseText).not.toMatch(/2-year warranty/);
  });
  it('guard: RU warranty kitni hai unchanged', async () => {
    const out = await ask('vest ki warranty kitni hai?', PET_KB, PET);
    expect(out.responseText).toMatch(/warranty/i);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
  it('guard: what warranty do you offer unchanged', async () => {
    const out = await ask('What warranty do you offer?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/2-year warranty/);
    expect(out.responseText).not.toMatch(SPURIOUS);
  });
});
