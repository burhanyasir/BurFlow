import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Brain2232 (supervisor round 22:32 PKT 2026-12-25, base integrate/2153
// ca332a7f, live PR #229 94b8158 probe 21:53 PKT):
// 1. ELEC "monitor ka size kya hai aur price kitni hai?" -> blanket
//    decline. VERIFIED against the actual seeded demo KB
//    (demo-stores-create-probe-2026-12-25.py): the VoltEdge demo
//    catalogue has NO monitor at all (headphones/speakers/cable/
//    laptop stand/keyboard). Binding-2153's synthetic 27-inch record
//    does not exist in the demo KB, so quoting a monitor size/price
//    would be invention. Real defect class: an absent named product
//    in a compound facet ask gets a generic blanket decline that
//    never names the product, and in "monitor ki price aur warranty"
//    (18:53 probe) the price facet is silently dropped beside the
//    warranty quote. Fix: facet-named honest not-listed for the
//    absent product, other listed facets still answered.
// 2. WAG vest compound: primary answer mangled the product name to
//    the business name ("WagBreeze Australia ki price A$59.95") when
//    the single vest is only a scraped card unit (live shape).
//    Binding-2153 fixed the completion append; the primary handler
//    name is this round.
// 3. REST minimum order: VERIFIED actual OliveTable demo KB
//    (demo-tenants-create-probe-2026-12-25.py) lists delivery
//    EUR 2.95 / free over EUR 30 and NO minimum-order record.
//    Live "minimum not listed" is honest; pin it with the actual
//    KB shape, and keep the listed-record bind as a guard.

const ELEC_ACTUAL = [
  '[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Consumer electronics, prices in US dollars, shipping within the United States.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Black | Price: USD 89.99 | Availability: In stock',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 149.99\nVariant: Black | Price: USD 149.99 | Availability: In stock',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 49.99\nVariant: Default | Price: USD 49.99 | Availability: In stock',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 79.99\nVariant: Default | Price: USD 79.99 | Availability: In stock',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99 | Availability: In stock\nVariant: 3-Pack | Price: USD 29.99 | Availability: In stock',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99\nVariant: Default | Price: USD 39.99 | Availability: In stock',
  '[Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 119.99\nVariant: Default | Price: USD 119.99 | Availability: In stock',
  '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.',
].join('\n\n');

const REST_ACTUAL = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant for BurFlow evaluation. This is a demo restaurant, not a real place. Italian restaurant, prices in euros, located in Berlin, Germany.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Pepperoni Pizza] Dish: Pepperoni Pizza\nPrice: EUR 15.50\nDetails: Tomato, mozzarella and pepperoni.',
  '[Spaghetti Pomodoro] Dish: Spaghetti Pomodoro\nPrice: EUR 14.00\nDetails: Pasta with tomato and garlic sauce, vegetarian.',
  '[Caesar Salad] Dish: Caesar Salad\nPrice: EUR 9.00\nDetails: Romaine lettuce, parmesan and croutons.',
  '[Tiramisu] Dish: Tiramisu\nPrice: EUR 6.50\nDetails: Classic Italian dessert with coffee and mascarpone.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays. Table reservations can be requested through this chat; our team confirms the reservation. Groups of more than 8 people should book at least one day ahead.',
  '[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.',
].join('\n\n');

// Live WagBreeze shape: single vest only as scraped card unit,
// harness/2-pack as structured headed blocks.
const WAG_LIVE_SHAPE = [
  '[WagBreeze Australia] WagBreeze Australia pet store. Free shipping Australia-wide.',
  'A$59.95 A$77.86 Sale Dog Cooling Vest — Wet, Wring & Wear',
  '[Summer cooling Dog Cooling Vest Harness] Product: Summer cooling Dog Cooling Vest Harness\nPrice: A$79.95\nVariant: Medium | Price: A$79.95 | Availability: In stock',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Medium | Price: A$99.95 | Availability: In stock',
  '[Shipping policy] Free shipping Australia-wide — no shipping charge at checkout. Orders are dispatched within 1-3 business days. Delivery estimate is 7-17 days after dispatch.',
].join('\n\n');

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, company: string, businessType = 'E-commerce') {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb),
    businessProfile: { companyName: company, businessType, domain: 'example.com' },
  } as any);
  console.log(`B2232 "${message}" =>`, out.responseText);
  return out.responseText as string;
}

describe('brain2232 defect1: absent named product -> facet-named honest, no blanket decline', () => {
  it('exact live ELEC RU: monitor size+price, monitor absent from KB -> named not-listed, no invented size/price', async () => {
    const a = await ask('monitor ka size kya hai aur price kitni hai?', ELEC_ACTUAL, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toMatch(/monitor/i);
    expect(a).toMatch(/listed nahi|nahi hai|not listed|nahi milta|nahi bechte/i);
    expect(a).not.toMatch(/199|27|inch/i);
    expect(a).not.toMatch(/^Ye tafseel mere paas yahan listed nahi hai/);
  });
  it('EN: "What size is the monitor and how much does it cost?" -> named not-listed', async () => {
    const a = await ask('What size is the monitor and how much does it cost?', ELEC_ACTUAL, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toMatch(/monitor/i);
    expect(a).toMatch(/not listed|don't (sell|stock|carry)|isn't listed|no monitor/i);
    expect(a).not.toMatch(/199|27|inch/i);
  });
  it('compound absent+listed: "monitor ki price aur warranty dono bata dein" -> warranty quoted AND monitor price facet named honest', async () => {
    const a = await ask('monitor ki price aur warranty dono bata dein', ELEC_ACTUAL, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toMatch(/2-year|2 saal|warranty/i);
    expect(a).toMatch(/monitor/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('neighbour absent other noun: "sofa ka size kya hai aur price kitni hai?" on electronics -> named honest', async () => {
    const a = await ask('sofa ka size kya hai aur price kitni hai?', ELEC_ACTUAL, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toMatch(/sofa/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).not.toMatch(/^Ye tafseel mere paas yahan listed nahi hai/);
  });
  it('guard listed product untouched: "wireless headphones ki price aur warranty?" -> 89.99 + warranty', async () => {
    const a = await ask('wireless headphones ki price kya hai aur warranty kitni hai?', ELEC_ACTUAL, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toContain('89.99');
    expect(a).toMatch(/warranty/i);
    expect(a).not.toMatch(/headphones[^.]*listed nahi/i);
  });
});

describe('brain2232 guard: listed product size+price still binds both facets', () => {
  const ELEC_WITH_MONITOR = ELEC_ACTUAL + '\n\n[27-inch Monitor] Product: 27-inch Monitor\nPrice: USD 199.99\nDetails: 27-inch QHD display, 165Hz refresh rate.\nAvailability: In stock';
  it('listed monitor RU: size 27 + price 199.99, no not-listed', async () => {
    const a = await ask('monitor ka size kya hai aur price kitni hai?', ELEC_WITH_MONITOR, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toContain('199.99');
    expect(a).toMatch(/27/);
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  // NOTE (remaining, pre-existing on ca332a7f, verified identical
  // with this round stashed): "vest ka size kya hai aur price
  // kitni hai?" on the live shape still binds the 2-Pack
  // A$99.95 in the primary size handler; the compound completer
  // computes a 59.95 replace but the pipeline does not keep it.
  // Separate slice, not pinned here.
});

describe('brain2232 defect2: WAG live-shape primary answer names the product, not the business', () => {
  it('exact live RU compound: vest named, 59.95, free AU, no 79.95/99.95, no business-name price', async () => {
    const a = await ask('vest ka price kya hai aur Australia delivery free hai?', WAG_LIVE_SHAPE, 'WagBreeze Australia');
    expect(a).toContain('59.95');
    expect(a).toMatch(/cooling vest/i);
    expect(a).not.toMatch(/WagBreeze Australia ki price/i);
    expect(a).not.toContain('79.95');
    expect(a).not.toContain('99.95');
  });
  it('lone price live shape: "vest ka price kya hai?" -> product named, not business', async () => {
    const a = await ask('vest ka price kya hai?', WAG_LIVE_SHAPE, 'WagBreeze Australia');
    expect(a).toContain('59.95');
    expect(a).not.toMatch(/WagBreeze Australia ki price/i);
  });
});

describe('brain2232 defect3: REST minimum-order against actual demo KB (no minimum record)', () => {
  it('pin honest: exact live RU -> minimum not listed, no invented EUR 15, delivery facts stated', async () => {
    const a = await ask('minimum order kitna hai delivery ke liye?', REST_ACTUAL, 'DEMO OliveTable Test Restaurant', 'restaurant');
    expect(a).toMatch(/minimum order[^.]*listed nahi/i);
    expect(a).not.toMatch(/EUR 15|€15/);
    expect(a).toContain('2.95');
    expect(a).toContain('30');
  });
  it('pin honest EN: "What is the minimum order for delivery?" -> not listed, no 15', async () => {
    const a = await ask('What is the minimum order for delivery?', REST_ACTUAL, 'DEMO OliveTable Test Restaurant', 'restaurant');
    expect(a).toMatch(/not listed/i);
    expect(a).not.toMatch(/EUR 15|€15/);
  });
});
