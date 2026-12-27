import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup0832 Team1 BRAIN: listed restock date never quoted /
 * notify-facet hijack (candidate from integrate-0753).
 * Overlap grep on base 25fa7126: notify facet (Brain67) fires
 * before both restock paths; the named-product restock path
 * (Brain53) and the stock-count/restock path (Brain47) both
 * answer "restock date not listed" unconditionally — neither
 * ever reads a listed restock/back-in-stock date line. So:
 *  - "XL vest kab restock hoga?" beside a listed vest restock
 *    date -> false-honest "listed nahi", date dropped.
 *  - "notify me when back in stock, restock date kya hai?"
 *    -> notify facet hijacks, date half dropped entirely.
 * Class (generic core, every store type): a listed restock /
 * back-in-stock date tied to the asked product (or a store-wide
 * restock line) quotes verbatim; a sibling product's date never
 * binds; compound notify+date answers BOTH halves (each quoted
 * if listed, facet-named honest if not); truly unlisted stays
 * honest; exact stock count stays honest beside a listed date.
 */
const PET_KB = [
  '[DEMO Wag Test Pet Store] DEMO test pet store. Dog and cat supplies, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: XL / Single | Price: AUD 59.95 | Availability: Out of stock\nDetails: Helps dogs stay cool on hot days.',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nDetails: A large cooling mat for pets.',
  '[Stock updates] The Dog Cooling Vest is expected back in stock on 5 January 2027.',
  '[Shipping policy] Shipping is free Australia-wide. Orders are dispatched within 1-3 business days.',
].join('\n\n');
const PET_NO_DATE_KB = [
  '[DEMO Wag Test Pet Store] DEMO test pet store. Dog and cat supplies, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nDetails: Helps dogs stay cool on hot days.',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nDetails: A large cooling mat for pets.',
  '[Shipping policy] Shipping is free Australia-wide. Orders are dispatched within 1-3 business days.',
].join('\n\n');
// Sibling trap: only the MAT has a listed restock date.
const PET_SIBLING_KB = [
  '[DEMO Wag Test Pet Store] DEMO test pet store. Dog and cat supplies, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nDetails: Helps dogs stay cool on hot days.',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nDetails: A large cooling mat for pets.',
  '[Stock updates] The XL Pet Cooling Mat will be restocked on 9 January 2027.',
].join('\n\n');
const ELEC_KB = [
  '[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars.',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 59.99\nDetails: Wi-Fi 6 and Bluetooth 5.3 connectivity.',
  '[Wireless Earbuds] Product: Wireless Earbuds\nPrice: USD 39.99\nDetails: Bluetooth earbuds with charging case.',
  '[Restock notices] Restock date for the Smart Speaker is 12 February 2027. Join the waitlist and we will notify you when an item is back in stock.',
  '[Shipping policy] Shipping costs USD 6.99 flat per order.',
].join('\n\n');
const FASHION_KB = [
  '[DEMO Atelier Test Fashion Store] DEMO test store. Clothing, prices in euros.',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 49.00\nDetails: Breathable linen shirt.',
  '[Stock updates] Out-of-stock items are usually restocked within 10 days.',
].join('\n\n');
const PET: any = { companyName: 'DEMO Wag', businessType: 'pet-store', industry: 'Pet store' };
const ELEC: any = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'Electronics store' };
const FASHION: any = { companyName: 'DEMO Atelier', businessType: 'fashion', industry: 'Fashion store' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|don't have that in the details/i;

describe('sup0832 listed restock date quotes, notify does not hijack', () => {
  it('RU named restock date quotes listed vest date', async () => {
    const out = await ask('XL vest kab restock hoga?', PET_KB, PET);
    console.log('R1 =>', out.responseText);
    expect(out.responseText).toMatch(/5 January 2027/);
    expect(out.responseText).not.toMatch(/restock[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN named restock date quotes listed speaker date', async () => {
    const out = await ask('When will the smart speaker be restocked?', ELEC_KB, ELEC);
    console.log('R2 =>', out.responseText);
    expect(out.responseText).toMatch(/12 February 2027/);
    expect(out.responseText).not.toMatch(/not listed/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN back-in-stock when quotes listed date', async () => {
    const out = await ask('When will the cooling vest be back in stock?', PET_KB, PET);
    console.log('R3 =>', out.responseText);
    expect(out.responseText).toMatch(/5 January 2027/);
    expect(out.responseText).not.toMatch(/notify|waitlist/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('bare chip Restock date quotes listed line (chip+typed parity)', async () => {
    const out = await ask('Restock date', ELEC_KB, ELEC);
    console.log('R4 =>', out.responseText);
    expect(out.responseText).toMatch(/12 February 2027/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('store-wide restock window quotes for named shirt', async () => {
    const out = await ask('Linen shirt kab restock hoga?', FASHION_KB, FASHION);
    console.log('R5 =>', out.responseText);
    expect(out.responseText).toMatch(/within 10 days/i);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
  it('compound RU date+notify: date quoted, notify honest (unlisted)', async () => {
    const out = await ask('vest kab restock hoga, notify bhi kar dein jab aa jaye?', PET_KB, PET);
    console.log('R6 =>', out.responseText);
    expect(out.responseText).toMatch(/5 January 2027/);
    expect(out.responseText).toMatch(/notify[^.]*listed nahi|waitlist[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('compound EN notify+date: both listed halves quoted', async () => {
    const out = await ask('Notify me when the smart speaker is back in stock — what is the restock date?', ELEC_KB, ELEC);
    console.log('R7 =>', out.responseText);
    expect(out.responseText).toMatch(/12 February 2027/);
    expect(out.responseText).toMatch(/waitlist|notify/i);
    expect(out.responseText).not.toMatch(/not listed/i);
  });
  it('notify-only listed waitlist still quotes (no regression)', async () => {
    const out = await ask('Can you notify me when the earbuds are back in stock?', ELEC_KB, ELEC);
    console.log('R8 =>', out.responseText);
    expect(out.responseText).toMatch(/waitlist/i);
    expect(out.responseText).not.toMatch(/12 February/);
  });
  it('notify-only unlisted stays honest, date not invented', async () => {
    const out = await ask('vest back in stock ho to notify kar dein', PET_NO_DATE_KB, PET);
    console.log('R9 =>', out.responseText);
    expect(out.responseText).toMatch(/notify|waitlist/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/January|February/);
  });
  it('restock date truly unlisted stays honest', async () => {
    const out = await ask('XL vest kab restock hoga?', PET_NO_DATE_KB, PET);
    console.log('R10 =>', out.responseText);
    expect(out.responseText).toMatch(/restock[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/January|February/);
  });
  it('sibling mat date never binds to vest ask', async () => {
    const out = await ask('vest kab restock hoga?', PET_SIBLING_KB, PET);
    console.log('R11 =>', out.responseText);
    expect(out.responseText).not.toMatch(/9 January/);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('sibling mat date quotes for mat ask', async () => {
    const out = await ask('cooling mat kab restock hoga?', PET_SIBLING_KB, PET);
    console.log('R12 =>', out.responseText);
    expect(out.responseText).toMatch(/9 January 2027/);
  });
  it('exact count beside listed date: count honest, date quoted', async () => {
    const out = await ask('vest ke kitne piece bache hain aur restock kab hoga?', PET_KB, PET);
    console.log('R13 =>', out.responseText);
    expect(out.responseText).toMatch(/5 January 2027/);
    expect(out.responseText).toMatch(/tadaad|exact|kitne/i);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('compound RU khabar+date: date quoted, notify honest', async () => {
    const out = await ask('vest restock kab hoga, aa jaye to khabar kar dein?', PET_KB, PET);
    console.log('R15 =>', out.responseText);
    expect(out.responseText).toMatch(/5 January 2027/);
    expect(out.responseText).toMatch(/notify[^.]*listed nahi|waitlist[^.]*listed nahi/i);
  });
  it('count-only ask does not dump restock date unasked', async () => {
    const out = await ask('vest ke kitne piece stock mein bache hain?', PET_KB, PET);
    console.log('R14 =>', out.responseText);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/5 January/);
  });
});
