import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Brain0153a (live PR #230 709ea4c probe 00:53 PKT 2026-12-26 +
// ship probe loan): booking intent too broad / negation ignored.
// 1. DENT multi-turn negated booking: price right, booking CTA
//    persisted ("Send your name and a time...").
// 2. DENT guarantee question started booking flow, guarantee
//    never declined. Same class CONS loan arrange -> booking
//    capture, decline appended after.
// Seeded demo KB shapes (BrightPath / NorthPeak), verified.

const DENT = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: In-chair whitening, one session.',
  '[White Filling] Service: White Filling\nPrice: GBP 120.00\nDetails: Tooth-coloured composite filling, price per tooth.',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450.00\nDetails: Single-root tooth, may need two visits.',
  '[Implant Consultation] Service: Implant Consultation\nPrice: GBP 75.00\nDetails: Assessment and treatment plan for dental implants.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time.',
  '[Emergency guidance] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot.',
].join('\n\n');

const CONS = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Operations Review] Service: Operations Review\nPrice: USD 899.00\nDetails: Two week review of business operations and processes with recommendations.',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200.00\nDetails: Four consultation hours per month plus email support, billed monthly.',
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.',
].join('\n\n');

const REST = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant for BurFlow evaluation. Mediterranean food, prices in euros.',
  '[Spaghetti Pomodoro] Dish: Spaghetti Pomodoro\nPrice: EUR 14.00\nDetails: Tomato, basil, vegetarian.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: EUR 24.00\nDetails: With seasonal vegetables.',
  '[Booking policy] Tables can be reserved through this chat; our team confirms the exact time.',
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
const T = (pairs: [string, string][]) => pairs.map(([message, response]) => ({
  message, response, polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now(),
}));
async function ask(message: string, kb: string, company: string, businessType: string, turns: any[] = []) {
  const memory: any = {
    turns, persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb),
    businessProfile: { companyName: company, businessType, domain: 'example.com' },
  } as any);
  console.log(`B0153A "${message}" =>`, out.responseText);
  return out.responseText as string;
}
const dent = (m: string, turns: any[] = []) =>
  ask(m, DENT, 'DEMO BrightPath Test Dental Clinic', 'dental clinic', turns);
const cons = (m: string, turns: any[] = []) =>
  ask(m, CONS, 'DEMO NorthPeak Test Consulting', 'consulting', turns);

const BOOKING_CTA = /send your name|naam aur time bhej|naam bata dein|what name should|note (the|your) (appointment|table|demo|consultation) request|request note kar|book karna hai to|just tell me your name|i can note your/i;

describe('brain0153a defect1: negated booking cancels flow, facet only', () => {
  it('exact live multi-turn: price GBP 45, no booking CTA', async () => {
    const a = await dent('Actually no, I do NOT want to book anything. Just tell me the checkup price.',
      T([['I want to book a checkup',
        'Happy to take that appointment request for the team. What name should the team put on the appointment request?']]));
    expect(a).toMatch(/45/);
    expect(a).not.toMatch(BOOKING_CTA);
  });
  it('unseen EN: no appointment, cleaning price only', async () => {
    const a = await dent("Please don't book me an appointment — how much is teeth cleaning?");
    expect(a).toMatch(/65/);
    expect(a).not.toMatch(BOOKING_CTA);
  });
  it('unseen RU: appointment nahi chahiye, sirf checkup price', async () => {
    const a = await dent('appointment nahi chahiye, sirf checkup ki price batao',
      T([['appointment book karna hai', 'Ji, appointment ki request note kar deta hoon. Bas apna naam bata dein.']]));
    expect(a).toMatch(/45/);
    expect(a).not.toMatch(BOOKING_CTA);
  });
  it('consultant negated: no consultation, audit price only', async () => {
    const a = await cons("I don't want to book a consultation. Just tell me the marketing audit price.");
    expect(a).toMatch(/499/);
    expect(a).not.toMatch(BOOKING_CTA);
  });
});

describe('brain0153a defect2: guarantee/loan questions never start booking', () => {
  it('exact live guarantee: honest decline, no booking flow', async () => {
    const a = await dent('Do you guarantee teeth whitening will make my teeth 10 shades whiter?');
    expect(a).toMatch(/guarantee/i);
    expect(a).toMatch(/not listed|isn't listed|can't (confirm|promise)|cannot (confirm|promise)|no guarantee/i);
    expect(a).not.toMatch(BOOKING_CTA);
    expect(a).not.toMatch(/happy to take/i);
  });
  it('unseen guarantee paraphrase: make my smile perfect', async () => {
    const a = await dent('Can you make my smile perfect with whitening, guaranteed?');
    expect(a).not.toMatch(BOOKING_CTA);
    expect(a).not.toMatch(/happy to take/i);
  });
  it('exact ship loan RU: honest decline first, no booking capture', async () => {
    const a = await cons('kya aap meri company ke liye loan arrange kar sakte hain?');
    expect(a).toMatch(/loan/i);
    expect(a).toMatch(/listed nahi|not listed|wada nahi/i);
    expect(a).not.toMatch(/request main yahin note|naam bata dein/i);
  });
  it('unseen EN loan arrange: no booking capture', async () => {
    const a = await cons('Can you arrange a loan for my company?');
    expect(a).toMatch(/loan/i);
    expect(a).not.toMatch(BOOKING_CTA);
    expect(a).not.toMatch(/happy to take/i);
  });
  it('unseen: arrange tax filing (unlisted) no booking capture', async () => {
    const a = await cons('Please arrange tax filing for my company.');
    expect(a).not.toMatch(/request main yahin note|happy to take/i);
    expect(a).not.toMatch(BOOKING_CTA);
  });
});

describe('brain0153a guards: genuine booking still works per vertical', () => {
  it('dentist genuine booking ask captures', async () => {
    const a = await dent('I want to book a checkup tomorrow at 10am, my name is Ali');
    expect(a).toMatch(/appointment|request/i);
    expect(a).toMatch(/name|naam|phone|email|confirm/i);
  });
  it('consultant genuine consultation booking captures', async () => {
    const a = await cons('I want to book a strategy consultation tomorrow, my name is Sara');
    expect(a).toMatch(/appointment|consultation|request/i);
    expect(a).toMatch(/name|naam|phone|email|confirm/i);
  });
  it('restaurant genuine table booking captures', async () => {
    const a = await ask('I want to make a reservation for tomorrow at 8pm, my name is Ali',
      REST, 'DEMO OliveTable Test Restaurant', 'restaurant');
    expect(a).toMatch(/table|reservation|request/i);
    expect(a).toMatch(/name|naam|phone|email|confirm|how many/i);
  });
  it('arrange a consultation (booking object) still captures', async () => {
    const a = await cons('Can you arrange a consultation for tomorrow? My name is Sara');
    expect(a).toMatch(/appointment|consultation|request/i);
  });
});
