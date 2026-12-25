import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Totals/comparison class — live probe 2026-12-25 21:53 PKT
 * (live PR #229 squash 94b8158):
 * 1. FASH "leather jacket aur denim jacket ki price mein kitna
 *    farq hai?" -> canned decline. KB 149.95 / 79.95, diff 70.00.
 * 2. FURN "oak table ke sath assembly bhi chahiye, total kitna
 *    hoga?" -> assembly GBP 49 only; table 349 + total 398 dropped.
 * 3. REST "do margherita aur ek tiramisu ka total delivery charge
 *    ke sath kitna hoga?" -> EN decline + RU shipping line, basket
 *    dropped. 2x12.50+6.50=31.50 > 30 so delivery free, total 31.50.
 * 4. WAG "do cooling vest loon to total kitna hoga?" -> A$119.90
 *    (2 singles) although 2-pack A$99.95 listed. Cheapest combo binds.
 * Class: arithmetic over bound priced cards — two-item price
 * comparison, item+add-on total, multi-item basket with delivery
 * threshold, quantity cheapest-pack. Unlisted/ambiguous -> honest,
 * no invented total. Whole answer in visitor language.
 */
const FASHION_KB = [
  '[DEMO Modehaus Test Fashion Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Fashion clothing, prices in euros, shipping within Europe.',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nVariant: Default | Price: EUR 149.95 | Availability: In stock',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95 | Availability: In stock',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 49.95\nVariant: Default | Price: EUR 49.95 | Availability: In stock',
  '[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days.',
].join('\n\n');
const FURNITURE_KB = [
  '[DEMO CasaLiving Test Furniture Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 6-seater | Price: GBP 349.00 | Availability: In stock',
  '[Dining Chair] Product: Dining Chair\nPrice: GBP 79.00\nVariant: Single | Price: GBP 79.00 | Availability: In stock\nVariant: 4-Pack | Price: GBP 279.00 | Availability: In stock',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
  '[Assembly and returns policy] Optional assembly service costs GBP 49 per item, booked at checkout. Returns are accepted within 14 days of delivery.',
].join('\n\n');
const RESTAURANT_KB = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant for BurFlow evaluation. This is a demo restaurant, not a real place. Italian restaurant, prices in euros, located in Berlin, Germany.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Pepperoni Pizza] Dish: Pepperoni Pizza\nPrice: EUR 15.50\nDetails: Tomato, mozzarella and pepperoni.',
  '[Tiramisu] Dish: Tiramisu\nPrice: EUR 6.50\nDetails: Classic Italian dessert with coffee and mascarpone.',
  '[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.',
].join('\n\n');
// Vest 2-pack as variant on the single card (live store shape).
const WAG_VARIANT_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');
// Vest 2-pack as its own product card.
const WAG_CARD_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');
const FASHION: any = { companyName: 'DEMO Modehaus Test Fashion Store', industry: 'Fashion clothing store', businessType: 'ecommerce' };
const FURNITURE: any = { companyName: 'DEMO CasaLiving Test Furniture Store', industry: 'Furniture home store', businessType: 'home' };
const RESTAURANT: any = { companyName: 'DEMO OliveTable Test Restaurant', industry: 'Restaurant', businessType: 'restaurant' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|tafseel mere paas yahan listed nahi|listed nahi hai, is liye main andaza/i;

describe('totals2153 defect1: two-named-item price comparison', () => {
  it('exact live RU: both prices + EUR 70 difference, no decline', async () => {
    const out = await ask('leather jacket aur denim jacket ki price mein kitna farq hai?', FASHION_KB, FASHION);
    console.log('T1 exact =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/149\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/70(\.00)?\b/);
  });
  it('EN neighbour: price difference leather vs denim', async () => {
    const out = await ask('what is the price difference between the leather jacket and the denim jacket?', FASHION_KB, FASHION);
    console.log('T1 en =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/149\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/70(\.00)?\b/);
  });
  it('RU neighbour reversed order: denim aur leather mein kitna farq', async () => {
    const out = await ask('denim jacket aur leather jacket mein price ka kitna farq hai?', FASHION_KB, FASHION);
    console.log('T1 ru2 =>', out.responseText);
    expect(out.responseText).toMatch(/149\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/70(\.00)?\b/);
  });
  it('other pair: linen shirt aur denim jacket farq = 30', async () => {
    const out = await ask('linen shirt aur denim jacket ki price mein kitna farq hai?', FASHION_KB, FASHION);
    console.log('T1 pair2 =>', out.responseText);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/\b30(\.00)?\b/);
  });
  it('guard: unlisted second item -> honest, no invented difference', async () => {
    const out = await ask('leather jacket aur silk scarf ki price mein kitna farq hai?', FASHION_KB, FASHION);
    console.log('T1 guard =>', out.responseText);
    expect(out.responseText).not.toMatch(/farq[^.]*\d|difference[^.]*\d/i);
  });
});

describe('totals2153 defect2: item + add-on service total', () => {
  it('exact live RU: oak table 349 + assembly 49 = 398', async () => {
    const out = await ask('oak table ke sath assembly bhi chahiye, total kitna hoga?', FURNITURE_KB, FURNITURE);
    console.log('T2 exact =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/349/);
    expect(out.responseText).toMatch(/\b49\b/);
    expect(out.responseText).toMatch(/398/);
  });
  it('EN neighbour: oak dining table with assembly, total?', async () => {
    const out = await ask('how much is the oak dining table with assembly in total?', FURNITURE_KB, FURNITURE);
    console.log('T2 en =>', out.responseText);
    expect(out.responseText).toMatch(/349/);
    expect(out.responseText).toMatch(/398/);
  });
  it('other item: fabric sofa + assembly = 848', async () => {
    const out = await ask('fabric sofa ke sath assembly bhi chahiye, total kitna hoga?', FURNITURE_KB, FURNITURE);
    console.log('T2 sofa =>', out.responseText);
    expect(out.responseText).toMatch(/799/);
    expect(out.responseText).toMatch(/848/);
  });
  it('guard: assembly alone still just GBP 49, no invented item', async () => {
    const out = await ask('assembly service ki price kya hai?', FURNITURE_KB, FURNITURE);
    console.log('T2 guard =>', out.responseText);
    expect(out.responseText).toMatch(/\b49\b/);
    expect(out.responseText).not.toMatch(/398|848/);
  });
});

describe('totals2153 defect3: multi-item basket total with delivery threshold', () => {
  it('exact live RU: 2 margherita + 1 tiramisu = 31.50, delivery free over 30, whole answer RU', async () => {
    const out = await ask('do margherita aur ek tiramisu ka total delivery charge ke sath kitna hoga?', RESTAURANT_KB, RESTAURANT);
    console.log('T3 exact =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/31\.50/);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/I don't have|won't guess|Ask me about/i);
  });
  it('EN neighbour: two margherita and one tiramisu with delivery', async () => {
    const out = await ask('how much for two margherita pizzas and one tiramisu including delivery?', RESTAURANT_KB, RESTAURANT);
    console.log('T3 en =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/31\.50/);
    expect(out.responseText).toMatch(/free/i);
  });
  it('below threshold: 1 margherita + 1 tiramisu = 19.00 + 2.95 delivery = 21.95', async () => {
    const out = await ask('ek margherita aur ek tiramisu ka total delivery charge ke sath kitna hoga?', RESTAURANT_KB, RESTAURANT);
    console.log('T3 below =>', out.responseText);
    expect(out.responseText).toMatch(/21\.95/);
    expect(out.responseText).toMatch(/2\.95/);
  });
  it('basket without delivery ask: do pepperoni aur ek tiramisu = 37.50', async () => {
    const out = await ask('do pepperoni aur ek tiramisu ka total kitna hoga?', RESTAURANT_KB, RESTAURANT);
    console.log('T3 nodlv =>', out.responseText);
    expect(out.responseText).toMatch(/37\.50/);
  });
  it('guard: unlisted item in basket -> no invented total', async () => {
    const out = await ask('do margherita aur ek sushi ka total kitna hoga?', RESTAURANT_KB, RESTAURANT);
    console.log('T3 guard =>', out.responseText);
    expect(out.responseText).not.toMatch(/total[^.]*\d+\.\d{2}/i);
  });
});

describe('totals2153 defect4: quantity cheapest-pack binding', () => {
  it('exact live RU (variant shape): do cooling vest = 2-pack A$99.95, not 119.90 total', async () => {
    const out = await ask('do cooling vest loon to total kitna hoga?', WAG_VARIANT_KB, STORE);
    console.log('T4 variant =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/total[^.]*119\.90|119\.90[^.]*total/i);
  });
  it('exact live RU (separate pack card): do cooling vest = A$99.95', async () => {
    const out = await ask('do cooling vest loon to total kitna hoga?', WAG_CARD_KB, STORE);
    console.log('T4 card =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/total[^.]*119\.90|119\.90[^.]*total/i);
  });
  it('EN neighbour: how much for two cooling vests?', async () => {
    const out = await ask('how much for two cooling vests in total?', WAG_VARIANT_KB, STORE);
    console.log('T4 en =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/total[^.]*119\.90|119\.90[^.]*total/i);
  });
  it('three vests = 2-pack + single = 159.90', async () => {
    const out = await ask('teen cooling vest loon to total kitna hoga?', WAG_VARIANT_KB, STORE);
    console.log('T4 three =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('four vests = two 2-packs = 199.90', async () => {
    const out = await ask('chaar cooling vest loon to total kitna hoga?', WAG_VARIANT_KB, STORE);
    console.log('T4 four =>', out.responseText);
    expect(out.responseText).toMatch(/199\.90/);
  });
  it('live shape: ranked single-only, pack price only in dump text -> 99.95', async () => {
    const ranked = [
      '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
      '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
    ].join('\n\n');
    const dump = `${ranked}\n\n[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95`;
    const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => ranked, getBusinessKnowledge: () => dump, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const out: any = await processConversationBrain({ message: 'do cooling vest loon to total kitna hoga?', responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: STORE } as any);
    console.log('T4 liveshape =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/total[^.]*119\.90|119\.90[^.]*total/i);
  });
  it('guard: single vest price still 59.95, pack not forced', async () => {
    const out = await ask('cooling vest ka price kya hai?', WAG_VARIANT_KB, STORE);
    console.log('T4 guard =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
  });
});
