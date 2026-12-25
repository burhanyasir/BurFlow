import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Binding 2153 (live PR #229 94b8158, probe 2026-12-25 21:53 PKT):
// 1. WAG "vest ka price kya hai aur Australia delivery free hai?" ->
//    correct single vest A$59.95 + free AU shipping, BUT a sibling
//    harness price A$79.95 appended unasked and bound name mangled
//    ("WagBreeze Australia ki price"). Compound price+shipping must
//    bind ONE named product, never append sibling/bundle price.
// 2. FASH "denim jacket order karoon to shipping charge lagega?" ->
//    policy quoted (EUR 4.95, free over EUR 75) but NOT applied:
//    denim jacket EUR 79.95 > EUR 75 so shipping is free for it.
//    Conversely item under threshold -> charge applies, amount +
//    threshold both stated. RU + EN.
// 3. Neighbours same class: ELEC "monitor ka size kya hai aur price
//    kitni hai?" -> blanket decline although monitor card lists
//    price+size; REST "minimum order kitna hai delivery ke liye?"
//    -> minimum not-listed although KB lists EUR 15 minimum record.

const WAG = [
  '[WagBreeze Australia] WagBreeze Australia pet store. Prices in Australian dollars.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: A$59.95\nVariant: Small | Price: A$59.95 | Availability: In stock',
  '[Summer cooling Dog Cooling Vest Harness] Product: Summer cooling Dog Cooling Vest Harness\nPrice: A$79.95\nVariant: Medium | Price: A$79.95 | Availability: In stock',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: A$99.95\nVariant: Medium | Price: A$99.95 | Availability: In stock',
  '[Shipping policy] Free shipping Australia-wide — no shipping charge at checkout. Orders are dispatched within 1-3 business days. Delivery estimate is 7-17 days after dispatch.',
].join('\n\n');

// Live shape: single vest only as scraped card unit, harness as
// structured headed block (pool mismatch that appended 79.95 live).
const WAG_LIVE_SHAPE = [
  '[WagBreeze Australia] WagBreeze Australia pet store. Free shipping Australia-wide.',
  'A$59.95 A$77.86 Sale Dog Cooling Vest — Wet, Wring & Wear',
  '[Summer cooling Dog Cooling Vest Harness] Product: Summer cooling Dog Cooling Vest Harness\nPrice: A$79.95\nVariant: Medium | Price: A$79.95 | Availability: In stock',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: A$99.95',
  '[Shipping policy] Free shipping Australia-wide — no shipping charge at checkout. Orders are dispatched within 1-3 business days. Delivery estimate is 7-17 days after dispatch.',
].join('\n\n');

const FASH = [
  '[Modehaus] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nAvailability: In stock',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nAvailability: In stock',
  '[Cotton T-Shirt] Product: Cotton T-Shirt\nPrice: EUR 24.95\nAvailability: In stock',
  '[Shipping Policy] Shipping is EUR 4.95, free on orders over EUR 75. Delivery takes 3-5 days.',
].join('\n\n');

const ELEC = [
  '[VoltEdge] Electronics store, prices in US dollars.',
  '[27-inch Monitor] Product: 27-inch Monitor\nPrice: USD 199.99\nDetails: 27-inch QHD display, 165Hz refresh rate.\nAvailability: In stock',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nAvailability: In stock',
  '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');

const REST = [
  '[Trattoria] Italian restaurant, prices in euros.',
  '[Margherita Pizza] Product: Margherita Pizza\nPrice: EUR 12.50',
  '[Tiramisu] Product: Tiramisu\nPrice: EUR 6.50',
  '[Delivery policy] Delivery charge is EUR 2.95, free on orders over EUR 30. Minimum order for delivery is EUR 15.',
].join('\n\n');
const REST_NO_MIN = REST.replace(' Minimum order for delivery is EUR 15.', '');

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
  console.log(`B2153 "${message}" =>`, out.responseText);
  return out.responseText as string;
}

describe('binding2153 defect1: compound price+shipping binds ONE product, no sibling price', () => {
  it('exact live WAG RU: vest 59.95 + free AU, no 79.95/99.95, name not mangled', async () => {
    const a = await ask('vest ka price kya hai aur Australia delivery free hai?', WAG, 'WagBreeze Australia');
    expect(a).toContain('59.95');
    expect(a).toMatch(/free/i);
    expect(a).not.toContain('79.95');
    expect(a).not.toContain('99.95');
    expect(a).not.toMatch(/WagBreeze Australia ki price/i);
    expect(a).toMatch(/cooling vest/i);
  });
  it('EN: "What is the price of the cooling vest and is delivery free in Australia?"', async () => {
    const a = await ask('What is the price of the cooling vest and is delivery free in Australia?', WAG, 'WagBreeze Australia');
    expect(a).toContain('59.95');
    expect(a).toMatch(/free/i);
    expect(a).not.toContain('79.95');
    expect(a).not.toContain('99.95');
  });
  it('unseen RU: "cooling vest kitne ki hai, shipping free hai kya?"', async () => {
    const a = await ask('cooling vest kitne ki hai, shipping free hai kya?', WAG, 'WagBreeze Australia');
    expect(a).toContain('59.95');
    expect(a).not.toContain('79.95');
    expect(a).not.toContain('99.95');
  });
  it('asked harness explicitly: harness 79.95 binds, single not appended', async () => {
    const a = await ask('vest harness ka price kya hai aur delivery free hai?', WAG, 'WagBreeze Australia');
    expect(a).toContain('79.95');
    expect(a).not.toContain('59.95');
    expect(a).not.toContain('99.95');
  });
  it('neighbour lone price: "vest ka price kya hai?" -> single bind or clarify, never harness-only', async () => {
    const a = await ask('vest ka price kya hai?', WAG, 'WagBreeze Australia');
    expect(a).toContain('59.95');
    if (a.includes('79.95')) expect(a).toMatch(/konsa|which|options/i);
  });
  it('completion purity: primary already prices vest 59.95 (mangled name) -> no sibling append', () => {
    const c: any = compoundTwoQuestionCompletion(
      'vest ka price kya hai aur Australia delivery free hai?', WAG_LIVE_SHAPE, 'roman-urdu',
      'WagBreeze Australia ki price A$59.95 hai. Australia mein shipping free hai — checkout par koi shipping charge nahi lagta. Order aam tor par 1-3 business days mein dispatch hota hai. Delivery ka andaza dispatch ke baad 7-17 days hai.');
    const t = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    console.log('B2153 completion purity =>', t);
    expect(t).not.toContain('79.95');
    expect(t).not.toContain('99.95');
  });
  it('completion binding: primary has shipping only -> appends single vest 59.95, not harness', () => {
    const c: any = compoundTwoQuestionCompletion(
      'vest ka price kya hai aur Australia delivery free hai?', WAG_LIVE_SHAPE, 'roman-urdu',
      'Australia mein shipping free hai — checkout par koi shipping charge nahi lagta.');
    const t = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    console.log('B2153 completion binding =>', t);
    expect(t).toContain('59.95');
    expect(t).not.toContain('79.95');
    expect(t).not.toContain('99.95');
  });
});

describe('binding2153 defect2: conditional-shipping threshold applied to named item price', () => {
  it('exact live FASH RU: denim 79.95 > 75 -> shipping free for this item, applied', async () => {
    const a = await ask('denim jacket order karoon to shipping charge lagega?', FASH, 'Modehaus', 'fashion');
    expect(a).toMatch(/79\.95/);
    expect(a).toMatch(/75/);
    expect(a).toMatch(/free/i);
    // applied verdict, not just policy quote: charge nahi lagega / free hogi
    expect(a).toMatch(/is (item|order)[^.]*free|charge nahi lagega|nahi lagega|denim jacket[^.]*free/i);
  });
  it('EN over threshold: "If I order the denim jacket, will I pay shipping?"', async () => {
    const a = await ask('If I order the denim jacket, will I pay a shipping charge?', FASH, 'Modehaus', 'fashion');
    expect(a).toMatch(/79\.95/);
    expect(a).toMatch(/free/i);
    expect(a).toMatch(/no shipping charge|shipping is free|free shipping|won.t pay|will not pay|no charge/i);
  });
  it('RU under threshold: t-shirt 24.95 < 75 -> charge 4.95 applies + threshold stated', async () => {
    const a = await ask('cotton t-shirt order karoon to shipping charge lagega?', FASH, 'Modehaus', 'fashion');
    expect(a).toContain('4.95');
    expect(a).toContain('75');
    expect(a).toMatch(/24\.95/);
    expect(a).toMatch(/is (item|order)[^.]*4\.95|4\.95[^.]*lagega|charge lagega/i);
    expect(a).not.toMatch(/is item[^.]*free|shipping free hai is/i);
  });
  it('EN under threshold: "If I order the cotton t-shirt, will I pay shipping?"', async () => {
    const a = await ask('If I order the cotton t-shirt, will I pay a shipping charge?', FASH, 'Modehaus', 'fashion');
    expect(a).toContain('4.95');
    expect(a).toContain('75');
    expect(a).toMatch(/24\.95/);
    expect(a).toMatch(/for this (item|order)[^.]*4\.95|you (will|'ll) pay[^.]*4\.95|charge applies/i);
  });
  it('neighbour generic policy ask stays policy: "shipping charge kitna hai?"', async () => {
    const a = await ask('shipping charge kitna hai?', FASH, 'Modehaus', 'fashion');
    expect(a).toContain('4.95');
    expect(a).toContain('75');
  });
  it('neighbour price ask untouched: "denim jacket ki price?" -> 79.95, no sibling', async () => {
    const a = await ask('denim jacket ki price kya hai?', FASH, 'Modehaus', 'fashion');
    expect(a).toContain('79.95');
    expect(a).not.toContain('149.95');
  });
});

describe('binding2153 defect3a: monitor size+price compound binds listed card', () => {
  it('exact live ELEC RU: monitor size 27 + price 199.99, no blanket decline', async () => {
    const a = await ask('monitor ka size kya hai aur price kitni hai?', ELEC, 'VoltEdge', 'electronics');
    expect(a).toContain('199.99');
    expect(a).toMatch(/27/);
    expect(a).not.toMatch(/listed nahi|not listed|don't have/i);
  });
  it('EN: "What size is the monitor and how much does it cost?"', async () => {
    const a = await ask('What size is the monitor and how much does it cost?', ELEC, 'VoltEdge', 'electronics');
    expect(a).toContain('199.99');
    expect(a).toMatch(/27/);
    expect(a).not.toMatch(/not listed/i);
  });
  it('neighbour lone: "monitor ki price?" -> 199.99', async () => {
    const a = await ask('monitor ki price kya hai?', ELEC, 'VoltEdge', 'electronics');
    expect(a).toContain('199.99');
  });
});

describe('binding2153 defect3b: minimum-order typed record binds when listed', () => {
  it('exact live REST RU: minimum EUR 15 stated, not not-listed', async () => {
    const a = await ask('minimum order kitna hai delivery ke liye?', REST, 'Trattoria', 'restaurant');
    expect(a).toMatch(/15/);
    expect(a).not.toMatch(/minimum order[^.]*listed nahi/i);
  });
  it('EN: "What is the minimum order for delivery?" -> EUR 15', async () => {
    const a = await ask('What is the minimum order for delivery?', REST, 'Trattoria', 'restaurant');
    expect(a).toMatch(/15/);
    expect(a).not.toMatch(/not listed/i);
  });
  it('absent minimum: honest not-listed, no invented 15', async () => {
    const a = await ask('minimum order kitna hai delivery ke liye?', REST_NO_MIN, 'Trattoria', 'restaurant');
    expect(a).not.toMatch(/EUR 15|€15/);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
});
