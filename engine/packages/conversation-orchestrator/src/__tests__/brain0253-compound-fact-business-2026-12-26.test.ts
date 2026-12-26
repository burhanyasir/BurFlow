import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0253 (02:53 PKT 2026-12-26 hunt, flagged in
 * integrate-0153b): compound general-fact + business ask answered
 * only the business half, fact half dropped ("capital of France
 * kya hai aur vest ki price kya hai?" -> vest price only).
 * Burhan standing rule (brain62): general knowledge gets a
 * proper answer, core-wide. Maths+business already appends via
 * the residual completion (brain165), fact+maths answers both
 * halves in the intercept (0153b) — fact+business fell between:
 * brain164 topic gate yields, residual called generalFactReply
 * on the WHOLE message whose capital/author patterns are
 * end-anchored, so the compound never matched.
 * Class fix, core-generic every tenant/vertical. Guards: pure
 * fact / pure business unchanged, fact+out-of-scope keeps the
 * honest decline, unknown fact half declines honestly (never
 * invented, never silently dropped), no cross-tenant leakage.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Harness] Product: Dog Harness\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
// Scanner single-line scraped page records (real tenant shape).
const STORE_SCAN_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear] Summer cooling Dog Cooling Vest Australia. A$59.95 A$77.86 Sale. Wet, wring and wear cooling vest for dogs. Sizes XS S M L XL. 2-Pack A$99.95.',
  '[Summer cooling Dog Cooling Vest Harness — Reflective Quick-Release] A$109.95 A$79.95 Sale Summer cooling Dog Cooling Vest Harness — Reflective Quick-Release Reflective trim and quick-release buckles.',
  '[Shipping policy] Free shipping Australia-wide — no shipping charge at checkout. Orders are dispatched within 1-3 business days. Delivery estimate is 7-17 days after dispatch.',
].join('\n\n');
const REST_SCAN_KB = [
  '[OliveTable Restaurant] Italian restaurant in Berlin, Germany. Prices in EUR. Delivery within Berlin.',
  '[Margherita Pizza] Margherita Pizza with tomato, mozzarella and basil. EUR 12.50. Wood-fired.',
  '[Spaghetti Pomodoro] Spaghetti Pomodoro with tomato sauce. EUR 14.00.',
  '[Delivery] Delivery charge EUR 2.90 within Berlin, free delivery on orders over EUR 30.',
].join('\n\n');
const FASHION_KB = [
  '[Atelier Mode] Fashion store in Amsterdam. Prices in EUR.',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 39.95\nVariant: M | Price: EUR 39.95 | Availability: In stock',
  '[Wool Coat] Product: Wool Coat\nPrice: EUR 149.00\nVariant: Default | Price: EUR 149.00',
  '[Shipping] Shipping EUR 4.95, free over EUR 75.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const REST: any = { companyName: 'OliveTable Restaurant', businessType: 'restaurant', industry: 'Food' };
const FASHION: any = { companyName: 'Atelier Mode', business_type: 'fashion', businessType: 'fashion', industry: 'E-commerce' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|don't have that in the details|temporarily unavailable/i;
const HONEST = /not listed|don't have|do not have|nahi hai|won't guess|not sell|doesn't sell|do not sell|isn't listed|not in (our|the) catalogue/i;

describe('brain0253 compound fact+business: both halves (pet, structured KB)', () => {
  it('EN fact first: Paris + vest 59.95', async () => {
    const out = await ask('what is the capital of France and how much is the cooling vest?');
    console.log('F1 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('exact flagged RU: capital of France kya hai aur vest ki price', async () => {
    const out = await ask('capital of France kya hai aur vest ki price kya hai?');
    console.log('F2 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
  it('RU capital form: France ka capital + vest price', async () => {
    const out = await ask('France ka capital kya hai aur vest ki price kya hai?');
    console.log('F3 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('business first: vest price + capital of Japan Tokyo', async () => {
    const out = await ask('how much is the cooling vest and what is the capital of Japan?');
    console.log('F4 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/Tokyo/);
  });
  it('author fact + shipping: Shakespeare + free', async () => {
    const out = await ask('who wrote Hamlet and is shipping free?');
    console.log('F5 =>', out.responseText);
    expect(out.responseText).toMatch(/Shakespeare/);
    expect(out.responseText).toMatch(/free/i);
  });
  it('formula fact + mat price: H2O + 64.95', async () => {
    const out = await ask('what is the chemical formula for water and how much is the cooling mat?');
    console.log('F6 =>', out.responseText);
    expect(out.responseText).toMatch(/H2O/);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('two questions, no conjunction: Paris + vest 59.95', async () => {
    const out = await ask('What is the capital of France? How much is the cooling vest?');
    console.log('F7 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('brain0253 compound fact+business: scanner KB + other verticals', () => {
  it('pet scanner single-line: Paris + vest 59.95, never harness 79.95', async () => {
    const out = await ask('what is the capital of France and what is the vest price?', STORE_SCAN_KB, STORE);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/79\.95|109\.95/);
  });
  it('restaurant scanner EN: Rome + margherita 12.50', async () => {
    const out = await ask('what is the capital of Italy and how much is the margherita pizza?', REST_SCAN_KB, REST);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/Rome/);
    expect(out.responseText).toMatch(/12\.50/);
  });
  it('restaurant RU: Italy ka capital + pizza price', async () => {
    const out = await ask('Italy ka capital kya hai aur margherita pizza ki price kya hai?', REST_SCAN_KB, REST);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/Rome/);
    expect(out.responseText).toMatch(/12\.50/);
  });
  it('fashion structured: Austen + linen shirt 39.95', async () => {
    const out = await ask('who wrote Pride and Prejudice and how much is the linen shirt?', FASHION_KB, FASHION);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/Austen/);
    expect(out.responseText).toMatch(/39\.95/);
  });
  it('SaaS homepage: Paris + Pro $49', async () => {
    const out = await ask('what is the capital of France and what is the Pro plan price?', HOME_KB, SAAS);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/\$49/);
  });
});

describe('brain0253 guards', () => {
  it('pure fact unchanged: Paris, no price', async () => {
    const out = await ask('what is the capital of France?');
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('pure RU fact unchanged: Islamabad', async () => {
    const out = await ask('Pakistan ka capital konsa hai?', HOME_KB, SAAS);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/Islamabad/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('pure business unchanged: vest 59.95, no fact appended', async () => {
    const out = await ask('how much is the cooling vest?');
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/Paris|capital/i);
  });
  it('fact + out-of-scope: Paris + honest decline, no invented product', async () => {
    const out = await ask('what is the capital of France and do you sell bicycles?');
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(HONEST);
    // Existing honest decline lists the catalogue; no bicycle
    // price may be invented for the out-of-scope half.
    expect(out.responseText).not.toMatch(/bicycle[^.]*\d+\.\d{2}/i);
  });
  it('unknown fact + business: vest answered, fact half honest, never invented', async () => {
    const out = await ask('what is the capital of Atlantis and how much is the cooling vest?');
    console.log('G5 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/capital of Atlantis is/i);
    expect(out.responseText).toMatch(/Atlantis/);
    expect(out.responseText).toMatch(/won't guess|don't have|do not have|not sure|nahi/i);
  });
  it('business + maths existing behaviour: 42 + vest 59.95', async () => {
    const out = await ask('what is 6 times 7, and how much is the cooling vest?');
    console.log('G6 =>', out.responseText);
    expect(out.responseText).toMatch(/\b42\b/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('fact + maths existing behaviour: Paris + 540', async () => {
    const out = await ask('what is the capital of France and what is 45 times 12?', HOME_KB, SAAS);
    console.log('G7 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/\b540\b/);
  });
  it('no cross-tenant leakage: restaurant vest ask + Paris, never 59.95', async () => {
    const out = await ask('what is the capital of France and how much is the cooling vest?', REST_SCAN_KB, REST);
    console.log('G8 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).not.toMatch(/59\.95/);
    expect(out.responseText).toMatch(HONEST);
  });
  it('SaaS physical ask + fact: honest not-sold + Paris, no vest price', async () => {
    const out = await ask('what is the capital of France and how much is the cooling vest?', HOME_KB, SAAS);
    console.log('G10 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/doesn't sell|not sold/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('fact + business + maths triple: Paris + vest + 42', async () => {
    const out = await ask('what is the capital of France, how much is the cooling vest, and what is 6 times 7?');
    console.log('G9 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/\b42\b/);
  });
});
