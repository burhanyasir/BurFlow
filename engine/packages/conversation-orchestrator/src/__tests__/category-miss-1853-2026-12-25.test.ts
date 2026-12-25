import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * CategoryMiss1853 (live probe 17:53 PKT 2026-12-25, PR #228):
 * ELEC demo typed "mujhe ek laptop chahiye gaming ke liye, konsa
 * recommend karoge?" got a generic decline although the KB lists
 * a Laptop Stand (accessory neighbour) and other electronics.
 * Class: a want/recommend ask naming a product category that is
 * NOT listed (head noun absent from every card; only a modifier
 * neighbour or nothing) must honestly say not listed AND offer
 * the nearest listed items / clarify — never invent a product or
 * price, never the generic canned decline. Core generic for every
 * tenant; service verticals (clinic/consultant/restaurant) must
 * not turn service asks into product clarify.
 */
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
const DENTIST_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. This is a demo clinic, not a real practice. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: In-chair whitening, one session.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time.',
].join('\n\n');
const CONSULTANT_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. This is a demo business, not a real firm. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email.',
].join('\n\n');
const RESTAURANT_KB = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant for BurFlow evaluation. This is a demo restaurant, not a real place. Italian restaurant, prices in euros, located in Berlin, Germany.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Pepperoni Pizza] Dish: Pepperoni Pizza\nPrice: EUR 15.50\nDetails: Tomato, mozzarella and pepperoni.',
  '[Caesar Salad] Dish: Caesar Salad\nPrice: EUR 9.00\nDetails: Romaine lettuce, parmesan and croutons.',
  '[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.',
].join('\n\n');
const FASHION_KB = [
  '[DEMO Modehaus Test Fashion Store] Demo store, not a real shop. Europe shipping EUR 4.95, free over EUR 75. Size exchange within 30 days.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nVariant: Default | Price: EUR 149.95',
  '[Cotton T-Shirt] Product: Cotton T-Shirt\nPrice: EUR 24.95\nVariant: Default | Price: EUR 24.95',
].join('\n\n');
const liveShape = (kb: string, label: string) =>
  `[${label}] ` + kb.split('\n').filter((l) => l.trim()).join('\n');
const ELECTRONICS_LIVE = liveShape(ELECTRONICS_KB, 'demo-store-catalogue.txt');
const ELECTRONICS: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const DENTIST: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const CONSULTANT: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const RESTAURANT: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
const FASHION: any = { companyName: 'DEMO Modehaus', businessType: 'fashion', industry: 'E-commerce' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const GENERIC_DECLINE = /don't have that in the details|won't guess|will not guess|temporarily unavailable/i;

describe('categorymiss1853: unlisted category want/recommend -> honest not-listed + nearest listed', () => {
  it('live exact: "mujhe ek laptop chahiye gaming ke liye, konsa recommend karoge?"', async () => {
    const out = await ask('mujhe ek laptop chahiye gaming ke liye, konsa recommend karoge?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM laptop gaming =>', out.responseText);
    expect(out.responseText).toMatch(/laptop/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    // nearest listed neighbour offered (stand-only class), clarify
    expect(out.responseText).toMatch(/Laptop Stand/);
    expect(out.responseText).not.toMatch(GENERIC_DECLINE);
    // never invent a laptop product/price: 39.99 only as the stand's
    if (/39\.99/.test(out.responseText)) {
      expect(out.responseText).toMatch(/Laptop Stand[^.]*39\.99|39\.99[^.]*Laptop Stand/i);
    }
  });
  it('EN: "I need a laptop for gaming, which one do you recommend?"', async () => {
    const out = await ask('I need a laptop for gaming, which one do you recommend?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM laptop EN =>', out.responseText);
    expect(out.responseText).toMatch(/laptop/i);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).toMatch(/Laptop Stand/);
    expect(out.responseText).not.toMatch(GENERIC_DECLINE);
  });
  it('phone (no neighbour at all): "mujhe ek phone chahiye, konsa recommend karoge?"', async () => {
    const out = await ask('mujhe ek phone chahiye, konsa recommend karoge?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM phone =>', out.responseText);
    expect(out.responseText).toMatch(/phone/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    // offers listed items instead of a bare decline
    expect(out.responseText).toMatch(/Headphones|Speaker|Keyboard|Stand|Cable/);
    expect(out.responseText).not.toMatch(GENERIC_DECLINE);
  });
  it('EN phone: "Do you sell phones? I want to buy a smartphone"', async () => {
    const out = await ask('Do you sell phones? I want to buy a smartphone', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM phone EN =>', out.responseText);
    expect(out.responseText).toMatch(/phone/i);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).toMatch(/Headphones|Speaker|Keyboard|Stand|Cable/);
    expect(out.responseText).not.toMatch(GENERIC_DECLINE);
  });
  it('generic other tenant: fashion "mujhe shoes chahiye, konsay recommend karoge?"', async () => {
    const out = await ask('mujhe shoes chahiye, konsay recommend karoge?', liveShape(FASHION_KB, 'demo-catalogue.txt'), FASHION);
    console.log('CM shoes fashion =>', out.responseText);
    expect(out.responseText).toMatch(/shoe/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/Jacket|T-Shirt/);
    expect(out.responseText).not.toMatch(GENERIC_DECLINE);
  });
});

describe('categorymiss1853 neighbours: listed category still recommends/binds', () => {
  it('"mujhe headphones chahiye, konsay recommend karoge?" -> listed headphones', async () => {
    const out = await ask('mujhe headphones chahiye, konsay recommend karoge?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM headphones =>', out.responseText);
    expect(out.responseText).toMatch(/Headphones/);
    expect(out.responseText).toMatch(/89\.99|149\.99/);
    expect(out.responseText).not.toMatch(/headphones[^.]*listed nahi/i);
  });
  it('"laptop stand chahiye" -> stand binds, not category-miss', async () => {
    const out = await ask('mujhe laptop stand chahiye', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM stand want =>', out.responseText);
    expect(out.responseText).toMatch(/Laptop Stand/);
    expect(out.responseText).toMatch(/39\.99/);
    expect(out.responseText).not.toMatch(/sirf "laptop"|laptop[^.]*listed nahi hai —/i);
  });
  it('"laptop ki price kya hai?" -> TypedBind clarify preserved, no 39.99 as laptop', async () => {
    const out = await ask('laptop ki price kya hai?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM laptop price =>', out.responseText);
    expect(out.responseText).not.toMatch(/39\.99/);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('categorymiss1853 unseen paraphrases + guards', () => {
  it('"tablet chahiye, koi recommend karo" -> tablet not listed + listed items', async () => {
    const out = await ask('tablet chahiye, koi recommend karo', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM tablet =>', out.responseText);
    expect(out.responseText).toMatch(/tablet/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/Headphones|Speaker|Keyboard|Stand|Cable/);
    expect(out.responseText).not.toMatch(GENERIC_DECLINE);
  });
  it('guard "mujhe phone number chahiye" -> contact ask, no product list', async () => {
    const out = await ask('mujhe phone number chahiye', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM phone number =>', out.responseText);
    expect(out.responseText).not.toMatch(/Wireless Headphones —|listed cheezein ye hain/);
  });
  it('guard "laptop nahi chahiye, headphones chahiye" -> headphones, no laptop miss', async () => {
    const out = await ask('laptop nahi chahiye, headphones chahiye', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('CM negation =>', out.responseText);
    expect(out.responseText).toMatch(/Headphones/);
    expect(out.responseText).not.toMatch(/sirf "laptop"/i);
  });
});

describe('categorymiss1853 per-vertical: service asks never become product clarify', () => {
  it('dentist: "mujhe teeth cleaning chahiye, konsi recommend karoge?" -> service, GBP 65', async () => {
    const out = await ask('mujhe teeth cleaning chahiye, konsi recommend karoge?', liveShape(DENTIST_KB, 'demo-catalogue.txt'), DENTIST);
    console.log('CM dentist cleaning =>', out.responseText);
    expect(out.responseText).toMatch(/65/);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('consultant: "mujhe mashwara chahiye, konsa recommend karoge?" -> consultation 150', async () => {
    const out = await ask('mujhe mashwara chahiye, konsa recommend karoge?', liveShape(CONSULTANT_KB, 'demo-catalogue.txt'), CONSULTANT);
    console.log('CM consultant =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('restaurant: "mujhe pizza chahiye, konsa recommend karoge?" -> listed pizzas', async () => {
    const out = await ask('mujhe pizza chahiye, konsa recommend karoge?', liveShape(RESTAURANT_KB, 'demo-catalogue.txt'), RESTAURANT);
    console.log('CM restaurant pizza =>', out.responseText);
    expect(out.responseText).toMatch(/Pizza/);
    expect(out.responseText).toMatch(/12\.50|15\.50/);
    expect(out.responseText).not.toMatch(/pizza[^.]*listed nahi/i);
  });
});
