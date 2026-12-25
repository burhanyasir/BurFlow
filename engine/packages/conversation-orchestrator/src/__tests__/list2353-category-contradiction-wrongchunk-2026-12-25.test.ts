import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Fix2353-list (live PR #229 94b8158 probe 22:53 PKT 2026-12-25):
// 1. REST vegetarian options+prices: only pasta detail line, no
//    names/prices list. VERIFIED seeded OliveTable KB: only
//    Spaghetti Pomodoro (EUR 14.00) is labelled vegetarian.
// 2. FURN bed frame assembly: "included/extra not listed" then
//    "Optional assembly GBP 49" — self-contradiction. VERIFIED
//    CasaLiving KB: no bed frame at all; assembly optional GBP 49.
// 3. HOME Starter websites limit: not-listed + $29 correct but
//    irrelevant .docx generator chunk in middle (wrong chunk).
// 4. FURN sofa delivery: GBP 29 + 7-10 days correct, unasked
//    sofa price GBP 799 appended.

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

const FURN_ACTUAL = [
  '[DEMO CasaLiving Test Furniture Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 6-seater | Price: GBP 349.00 | Availability: In stock',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 429.00\nVariant: 6-seater | Price: GBP 429.00 | Availability: In stock',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 45.00\nVariant: Default | Price: GBP 45.00 | Availability: In stock',
  '[Floor Lamp] Product: Floor Lamp\nPrice: GBP 89.00\nVariant: Default | Price: GBP 89.00 | Availability: In stock',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Bookshelf] Product: Oak Bookshelf\nPrice: GBP 179.00\nVariant: Default | Price: GBP 179.00 | Availability: In stock',
  '[Dining Chair] Product: Dining Chair\nPrice: GBP 79.00\nVariant: Single | Price: GBP 79.00 | Availability: In stock\nVariant: 4-Pack | Price: GBP 279.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days. We deliver to UK mainland addresses only.',
  '[Assembly and returns policy] Optional assembly service costs GBP 49 per item, booked at checkout. Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');

const HOME_ACTUAL = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites. It answers visitor questions, recommends products and captures leads.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[DOCX to FAQ Generator] Upload a .docx file (user guide, onboarding doc, product brief…) and the generator reads its text locally in your browser and builds the question set — nothing is uploaded.',
  '[Features] Visitor behaviour tracking, lead capture, booking and order flows, dashboard analytics.',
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
  console.log(`L2353 "${message}" =>`, out.responseText);
  return out.responseText as string;
}

describe('list2353 defect1: category list ask lists bound items+prices', () => {
  it('exact live RU vegetarian options+prices -> Spaghetti Pomodoro EUR 14 listed', async () => {
    const a = await ask('vegetarian options kya kya hain aur unki prices kya hain?', REST_ACTUAL, 'DEMO OliveTable Test Restaurant', 'restaurant');
    expect(a).toMatch(/Spaghetti Pomodoro/i);
    expect(a).toContain('14');
    expect(a).not.toMatch(/Pepperoni/i);
  });
  it('EN unseen: "Which vegetarian dishes do you have and what do they cost?"', async () => {
    const a = await ask('Which vegetarian dishes do you have and what do they cost?', REST_ACTUAL, 'DEMO OliveTable Test Restaurant', 'restaurant');
    expect(a).toMatch(/Spaghetti Pomodoro/i);
    expect(a).toContain('14');
  });
  it('RU unseen paraphrase: "sabzi walay khane konse hain price ke sath bata dein"', async () => {
    const a = await ask('vegetarian khane konse konse hain, prices bhi bata dein', REST_ACTUAL, 'DEMO OliveTable Test Restaurant', 'restaurant');
    expect(a).toMatch(/Spaghetti Pomodoro/i);
    expect(a).toContain('14');
  });
  it('neighbour category: lamps list+prices on furniture -> Table Lamp 45 + Floor Lamp 89', async () => {
    const a = await ask('lamp options kya kya hain aur unki prices kya hain?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toMatch(/Table Lamp/i);
    expect(a).toMatch(/Floor Lamp/i);
    expect(a).toContain('45');
    expect(a).toContain('89');
  });
  it('neighbour EN category: "What dining tables do you have and their prices?"', async () => {
    const a = await ask('What dining tables do you have and what are their prices?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toMatch(/Oak Dining Table/i);
    expect(a).toMatch(/Walnut Dining Table/i);
    expect(a).toContain('349');
    expect(a).toContain('429');
  });
  it('guard single item price ask untouched: margherita price', async () => {
    const a = await ask('margherita pizza ki price kya hai?', REST_ACTUAL, 'DEMO OliveTable Test Restaurant', 'restaurant');
    expect(a).toContain('12.50');
  });
});

describe('list2353 defect2: no self-contradiction, listed fact wins', () => {
  it('exact live RU bed frame assembly -> GBP 49 optional, no not-listed contradiction', async () => {
    const a = await ask('bed frame ke sath assembly included hai ya alag charge hai?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toContain('49');
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('EN unseen: "Is assembly included with the sofa or charged separately?"', async () => {
    const a = await ask('Is assembly included with the sofa or charged separately?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toContain('49');
    expect(a).not.toMatch(/not listed|listed nahi/i);
  });
  it('RU unseen: "assembly ka alag se charge lagega ya price mein shamil hai?"', async () => {
    const a = await ask('assembly ka alag se charge lagega ya price mein shamil hai?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toContain('49');
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
});

describe('list2353 defect3: wrong-chunk suppression on plan-limit ask', () => {
  it('exact live RU Starter websites limit+price -> $29, websites honest, no docx chunk', async () => {
    const a = await ask('Starter plan mein kitni websites connect kar sakta hoon aur price kya hai?', HOME_ACTUAL, 'BurFlow', 'SaaS');
    expect(a).toContain('29');
    expect(a).toMatch(/website/i);
    expect(a).not.toMatch(/docx|generator/i);
  });
  it('EN unseen: "How many websites can I connect on the Starter plan and what does it cost?"', async () => {
    const a = await ask('How many websites can I connect on the Starter plan and what does it cost?', HOME_ACTUAL, 'BurFlow', 'SaaS');
    expect(a).toContain('29');
    expect(a).not.toMatch(/docx|generator/i);
  });
  it('guard pricing ask clean: "Starter ki price kya hai?" -> 29, no docx', async () => {
    const a = await ask('Starter ki price kya hai?', HOME_ACTUAL, 'BurFlow', 'SaaS');
    expect(a).toContain('29');
    expect(a).not.toMatch(/docx|generator/i);
  });
});

describe('list2353 defect4: no unasked price append on delivery facet ask', () => {
  it('exact live RU sofa delivery days+charge -> GBP 29 + 7-10, no 799', async () => {
    const a = await ask('sofa ki delivery kitne din mein hogi aur charge kitna hai?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toContain('29');
    expect(a).toMatch(/7-10|7–10/);
    expect(a).not.toContain('799');
  });
  it('EN unseen: "How long does sofa delivery take and what is the delivery charge?"', async () => {
    const a = await ask('How long does sofa delivery take and what is the delivery charge?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toContain('29');
    expect(a).not.toContain('799');
  });
  it('RU unseen neighbour: "bookshelf ki delivery kitne din aur charge?" no 179', async () => {
    const a = await ask('bookshelf ki delivery kitne din mein hogi aur charge kitna hai?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toContain('29');
    expect(a).not.toContain('179');
  });
  it('guard price+delivery compound still gives both: sofa price aur delivery charge', async () => {
    const a = await ask('sofa ki price kya hai aur delivery charge kitna hai?', FURN_ACTUAL, 'DEMO CasaLiving Test Furniture Store', 'furniture');
    expect(a).toContain('799');
    expect(a).toContain('29');
  });
});
