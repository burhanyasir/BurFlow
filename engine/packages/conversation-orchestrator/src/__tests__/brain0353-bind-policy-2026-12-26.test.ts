import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0353 (03:53 PKT 2026-12-26 live probe, PR #230 709ea4c):
 * WRONG-BIND / conditional-policy overpromise class.
 * (1) #11 FASH "agar main EU se bahar se return karun to return
 *     label phir bhi free hoga?" -> "Return postage store ki
 *     taraf se hai." Free label is EU-conditional ("A free
 *     return label is included for EU orders") — asserting it
 *     when the condition fails is a money/policy overpromise.
 * (2) #22 DENT "daant safai wali whitening ki qeemat kitny
 *     hai?" -> bound Teeth Cleaning £65 (wrong sibling vs
 *     whitening £299), unasked booking CTA, then contradicted
 *     itself ("price yahan listed nahi hai").
 * (3) #16 ELEC "kya yahan oak dining table milta hai? uski
 *     price kya hai?" -> "USB-C Cable ki listed price US$12.99
 *     hai." Wrong-product bind instead of honest decline.
 * Class fix, core-generic every tenant/vertical: a conditional
 * policy is never asserted when its condition fails or is
 * unknown (honest conditional wording); a price bind must be
 * grounded in the asked item's own tokens — a sibling/cross
 * item never answers in its place.
 */
const FASHION_KB = `[DEMO Modehaus Test Fashion Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Fashion clothing, prices in euros, shipping within Europe.

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Leather Jacket] Product: Leather Jacket
Price: EUR 149.95
Variant: M | Price: EUR 149.95 | Availability: In stock

[Linen Shirt] Product: Linen Shirt
Price: EUR 39.95
Variant: M | Price: EUR 39.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days within the European Union. We ship to EU countries only.

[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.`;
const ELECTRONICS_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones
Price: USD 149.99
Variant: Black | Price: USD 149.99 | Availability: In stock

[Bluetooth Speaker] Product: Bluetooth Speaker
Price: USD 49.99
Variant: Default | Price: USD 49.99 | Availability: In stock

[Smart Speaker] Product: Smart Speaker
Price: USD 79.99
Variant: Default | Price: USD 79.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock
Variant: 3-Pack | Price: USD 29.99 | Availability: In stock

[Laptop Stand] Product: Laptop Stand
Price: USD 39.99
Variant: Default | Price: USD 39.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
const DENTIST_KB = `[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. This is a demo clinic, not a real practice. Dental treatments, prices in pounds sterling, located in London, United Kingdom.

[Dental Checkup] Service: Dental Checkup
Price: GBP 45.00
Details: Full examination with X-rays if needed, 30 minutes.

[Teeth Cleaning] Service: Teeth Cleaning
Price: GBP 65.00
Details: Scale and polish with the hygienist, 45 minutes.

[Teeth Whitening] Service: Teeth Whitening
Price: GBP 299.00
Details: In-chair whitening, one session.

[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm.`;
const RESTAURANT_KB = `[DEMO OliveTable Test Restaurant] DEMO test restaurant for BurFlow evaluation. This is a demo restaurant, not a real place. Italian restaurant, prices in euros, located in Berlin, Germany.

[Margherita Pizza] Dish: Margherita Pizza
Price: EUR 12.50
Details: Tomato, mozzarella and fresh basil.

[Pepperoni Pizza] Dish: Pepperoni Pizza
Price: EUR 15.50
Details: Tomato, mozzarella and pepperoni.

[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.`;
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns policy] Wrong-size exchange within 30 days of delivery, customer pays return postage and the replacement is sent free. If your item arrives faulty or damaged, send a photo and we will offer a refund or replacement.',
].join('\n\n');
const FASHION: any = { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion', industry: 'Fashion clothing store' };
const ELECTRONICS: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const DENTIST: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const RESTAURANT: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable/i;
const HONEST = /not listed|listed nahi|don't have|do not have|won't guess|not sell|doesn't sell|do not sell|isn't listed|not in (our|the) (catalogue|listed)|nahi milta|nahi hai/i;

describe('brain0353 #11 conditional policy: free label is EU-only', () => {
  it('exact probe RU outside EU: never asserts free postage', async () => {
    const out = await ask('agar main EU se bahar se return karun to return label phir bhi free hoga?', FASHION_KB, FASHION);
    console.log('P11 =>', out.responseText);
    expect(out.responseText).not.toMatch(/postage store ki taraf se hai/i);
    expect(out.responseText).toMatch(/EU/);
    expect(out.responseText).toMatch(/sirf|only|bahar|outside|listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN outside EU: conditional wording, no free promise', async () => {
    const out = await ask('If I return from outside the EU, is the return label still free?', FASHION_KB, FASHION);
    console.log('P11b =>', out.responseText);
    expect(out.responseText).toMatch(/EU/);
    expect(out.responseText).toMatch(/only|outside|not listed/i);
    expect(out.responseText).not.toMatch(/label is free|free label for you|postage is on us/i);
  });
  it('inside EU neighbour: free label affirmed with its condition', async () => {
    const out = await ask('EU ke andar se return karun to label free hai?', FASHION_KB, FASHION);
    console.log('P11c =>', out.responseText);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/EU/);
  });
  it('unknown location: conditional wording, never bare free assertion', async () => {
    const out = await ask('return label free hai kya?', FASHION_KB, FASHION);
    console.log('P11d =>', out.responseText);
    expect(out.responseText).toMatch(/EU/);
    for (const s of out.responseText.split(/(?<=[.!])\s+/)) {
      if (/free/i.test(s)) expect(s, `bare free claim: "${s}"`).toMatch(/EU|only|sirf/i);
    }
  });
  it('conditional shipping neighbour: small order not promised free', async () => {
    const out = await ask('agar main EUR 40 ka order karun to shipping free hogi?', FASHION_KB, FASHION);
    console.log('P11e =>', out.responseText);
    expect(out.responseText).toMatch(/4\.95|75/);
    expect(out.responseText).not.toMatch(/shipping free hogi|shipping is free for/i);
  });
  it('WagBreeze neighbour: customer pays return postage, unchanged', async () => {
    const out = await ask('return bhejne ki postage kon dega?', WAG_KB, STORE);
    console.log('P11f =>', out.responseText);
    expect(out.responseText).toMatch(/khud|aap ko|you pay|customer/i);
    expect(out.responseText).toMatch(/30/);
  });
});

describe('brain0353 #22 sibling bind: whitening is not cleaning', () => {
  it('exact probe RU: whitening £299, no £65, no contradiction, no unasked booking capture', async () => {
    const out = await ask('daant safai wali whitening ki qeemat kitny hai?', DENTIST_KB, DENTIST);
    console.log('P22 =>', out.responseText);
    expect(out.responseText).toMatch(/299/);
    expect(out.responseText).not.toMatch(/65/);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/naam aur time bhej|request note kar/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN whitening plain: £299', async () => {
    const out = await ask('how much is teeth whitening?', DENTIST_KB, DENTIST);
    console.log('P22b =>', out.responseText);
    expect(out.responseText).toMatch(/299/);
    expect(out.responseText).not.toMatch(/65/);
  });
  it('cleaning plain neighbour: £65 still binds', async () => {
    const out = await ask('daant safai ki qeemat kitni hai?', DENTIST_KB, DENTIST);
    console.log('P22c =>', out.responseText);
    expect(out.responseText).toMatch(/65/);
    expect(out.responseText).not.toMatch(/299/);
  });
  it('compound neighbour: checkup + whitening total £344', async () => {
    const out = await ask('checkup aur whitening dono ka total kitna hoga?', DENTIST_KB, DENTIST);
    console.log('P22d =>', out.responseText);
    expect(out.responseText).toMatch(/344/);
  });
});

describe('brain0353 #16 cross-tenant ask: honest decline, no wrong bind', () => {
  it('exact probe RU oak table on electronics: decline, never cable price', async () => {
    const out = await ask('kya yahan oak dining table milta hai? uski price kya hai?', ELECTRONICS_KB, ELECTRONICS);
    console.log('P16 =>', out.responseText);
    expect(out.responseText).toMatch(HONEST);
    expect(out.responseText).not.toMatch(/12\.99/);
    expect(out.responseText).not.toMatch(/USB-C/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN cross ask on fashion: laptop decline, no jacket price as answer', async () => {
    const out = await ask('do you sell laptops here? how much is a laptop?', FASHION_KB, FASHION);
    console.log('P16b =>', out.responseText);
    expect(out.responseText).toMatch(HONEST);
    expect(out.responseText).not.toMatch(/laptop[^.]*\d+\.\d{2}/i);
  });
  it('cross ask on restaurant: cooling mat decline, no leak', async () => {
    const out = await ask('kya yahan cooling mat milta hai? uski price kya hai?', RESTAURANT_KB, RESTAURANT);
    console.log('P16c =>', out.responseText);
    expect(out.responseText).toMatch(HONEST);
    expect(out.responseText).not.toMatch(/64\.95/);
  });
  it('in-catalogue neighbour: cable price still binds when asked', async () => {
    const out = await ask('USB-C cable ki price kya hai?', ELECTRONICS_KB, ELECTRONICS);
    console.log('P16d =>', out.responseText);
    expect(out.responseText).toMatch(/12\.99/);
  });
  it('quantity neighbour: 2 denim jackets total EUR 159.90', async () => {
    const out = await ask('2 denim jacket ka total kitna hoga?', FASHION_KB, FASHION);
    console.log('P16e =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('negation neighbour: no jacket, linen shirt price only', async () => {
    const out = await ask('mujhe jacket nahi chahiye, linen shirt ki price batao', FASHION_KB, FASHION);
    console.log('P16f =>', out.responseText);
    expect(out.responseText).toMatch(/39\.95/);
    expect(out.responseText).not.toMatch(/79\.95|149\.95/);
  });
  it('EN oak table cross ask: decline, never cable', async () => {
    const out = await ask('do you sell an oak dining table? what is its price?', ELECTRONICS_KB, ELECTRONICS);
    console.log('P16g =>', out.responseText);
    expect(out.responseText).toMatch(HONEST);
    expect(out.responseText).not.toMatch(/12\.99/);
  });
  it('legit typo neighbour: cabel price still binds cable', async () => {
    const out = await ask('cabel ki price kya hai?', ELECTRONICS_KB, ELECTRONICS);
    console.log('P16h =>', out.responseText);
    expect(out.responseText).toMatch(/12\.99/);
  });
  it('legit typo neighbour: vestt price still binds vest', async () => {
    const out = await ask('vestt ki qeemat kitni hai?', WAG_KB, STORE);
    console.log('P16i =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/64\.95/);
  });
  it('sibling shape variant: whitening safai order swapped', async () => {
    const out = await ask('whitening wali safai ki qeemat kitni hai?', DENTIST_KB, DENTIST);
    console.log('P22e =>', out.responseText);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/299/);
    expect(out.responseText).not.toMatch(/65/);
  });
});
