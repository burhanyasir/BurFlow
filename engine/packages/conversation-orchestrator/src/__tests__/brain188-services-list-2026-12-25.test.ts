import { describe, expect, it } from 'vitest';
import { featuresReply } from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain188 (ship batch 2026-12-25 15:03): consultant chip
 * "What services do you offer?" listed only 2 services although
 * the KB carries strategy / discovery / audit / operations /
 * advisory records. The list answer must come from the tenant's
 * structured (typed) records — ALL distinct records, whatever
 * the chunk/block shape the corpus arrives in, with no duplicate
 * titles and no heading fragments — for every business type.
 * Neighbours: a single-service price ask and a booking ask keep
 * their own flows and must not turn into the full list.
 */
const CONSULTANT_RECORDS = [
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Operations Review] Service: Operations Review\nPrice: USD 899.00\nDetails: Two week review of business operations and processes with recommendations.',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200.00\nDetails: Four consultation hours per month plus email support, billed monthly.',
];
const CONSULTANT_INTRO =
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.';
const CONSULTANT_POLICY =
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule.';
const CONSULTANT_KB = [CONSULTANT_INTRO, ...CONSULTANT_RECORDS, CONSULTANT_POLICY].join('\n\n');
// Same records as one chunk / single-newline corpus (a manual
// knowledge document chunked without blank lines between records).
const CONSULTANT_KB_FLAT = [CONSULTANT_INTRO, ...CONSULTANT_RECORDS, CONSULTANT_POLICY].join('\n');
const CONSULTANT: any = {
  companyName: 'DEMO NorthPeak Test Consulting',
  businessType: 'consultant',
  industry: 'Business consultant',
};
const TITLES = [
  'Strategy Consultation', 'Discovery Call', 'Marketing Audit',
  'Operations Review', 'Monthly Advisory',
];

function ask(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

function expectAllTitlesOnce(text: string) {
  for (const title of TITLES) {
    const hits = text.split(title).length - 1;
    expect(hits, `"${title}" should appear exactly once in:\n${text}`).toBe(1);
  }
  expect(text).toMatch(/150/);
  expect(text).toMatch(/499/);
  expect(text).toMatch(/899/);
  expect(text).toMatch(/1200/);
  expect(text).not.toMatch(/Service:/);
  expect(text).not.toMatch(/24 hours notice|reschedule/i);
}

describe('brain188 services list: all distinct typed records', () => {
  it('chip wording, blank-line blocks: all 5 services once', async () => {
    const out = await ask('What services do you offer?', CONSULTANT_KB, CONSULTANT);
    console.log('B188 blocks =>', out.responseText);
    expectAllTitlesOnce(out.responseText);
  });

  it('chip wording, flat single-newline corpus: all 5 services once', async () => {
    const out = await ask('What services do you offer?', CONSULTANT_KB_FLAT, CONSULTANT);
    console.log('B188 flat =>', out.responseText);
    expectAllTitlesOnce(out.responseText);
  });

  it('grounding+dump duplication (same records twice, price format drift): no duplicate titles', () => {
    // kbAll merges the ranked subset with the dump, so the same
    // record can arrive twice; a price written "USD 150" in one
    // copy and "USD 150.00" in the other is still one service.
    const drifted = CONSULTANT_KB.replace('USD 150.00', 'USD 150')
      .replace('USD 499.00', 'USD 499');
    const reply = featuresReply(
      'What services do you offer?', { vertical: 'services' },
      `${CONSULTANT_KB}\n${drifted}`,
    ) || '';
    console.log('B188 dup =>', reply);
    expectAllTitlesOnce(reply);
  });

  it('heading fragments are not services; same-line price stays out of the title', () => {
    const kb = [
      '[Our Services] Service: Our Services\nDetails: Everything we offer is listed below.',
      '[Services] Service: Services',
      '[Tax Filing] Service: Tax Filing Price: USD 200.00\nDetails: Annual return prepared and filed.',
      '[Bookkeeping] Service: Bookkeeping\nPrice: USD 300.00\nDetails: Monthly books reconciled.',
      '[Payroll] Service: Payroll\nPrice: USD 250.00\nDetails: Staff paid on schedule.',
    ].join('\n\n');
    const reply = featuresReply(
      'What services do you offer?', { vertical: 'services' }, kb,
    ) || '';
    console.log('B188 heading =>', reply);
    expect(reply).toMatch(/Tax Filing — USD 200/);
    expect(reply).toMatch(/Bookkeeping/);
    expect(reply).toMatch(/Payroll/);
    expect(reply).not.toMatch(/•\s*(Our )?Services\b/);
    expect(reply).not.toMatch(/Tax Filing Price/);
  });

  it('unseen variants: clinic treatments, restaurant dishes, courses, generic items', () => {
    const clinic = [
      '[Checkup] Treatment: Dental Checkup\nPrice: GBP 45.00\nDetails: Examination.',
      '[Cleaning] Treatment: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish.',
      '[Whitening] Treatment: Teeth Whitening\nPrice: GBP 299.00\nDetails: One session.',
      '[Filling] Treatment: White Filling\nPrice: GBP 120.00\nDetails: Per tooth.',
    ].join('\n');
    const clinicReply = featuresReply(
      'What services do you offer?', { vertical: 'clinic' }, clinic,
    ) || '';
    console.log('B188 clinic =>', clinicReply);
    for (const t of ['Dental Checkup', 'Teeth Cleaning', 'Teeth Whitening', 'White Filling']) {
      expect(clinicReply.split(t).length - 1, t).toBe(1);
    }

    const menu = [
      '[Margherita] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato and mozzarella.',
      '[Pepperoni] Dish: Pepperoni Pizza\nPrice: EUR 15.50\nDetails: Pepperoni.',
      '[Pasta] Dish: Spaghetti Pomodoro\nPrice: EUR 14.00\nDetails: Vegetarian.',
      '[Salad] Dish: Caesar Salad\nPrice: EUR 9.00\nDetails: Romaine and parmesan.',
    ].join('\n');
    const menuReply = featuresReply(
      'What do you offer?', { vertical: 'restaurant' }, menu,
    ) || '';
    console.log('B188 menu =>', menuReply);
    for (const t of ['Margherita Pizza', 'Pepperoni Pizza', 'Spaghetti Pomodoro', 'Caesar Salad']) {
      expect(menuReply.split(t).length - 1, t).toBe(1);
    }

    const courses = [
      '[Piano] Course: Piano Basics\nPrice: USD 80.00\nDetails: Weekly lessons.',
      '[Guitar] Course: Guitar Basics\nPrice: USD 75.00\nDetails: Weekly lessons.',
      '[Violin] Course: Violin Basics\nPrice: USD 90.00\nDetails: Weekly lessons.',
    ].join('\n');
    const courseReply = featuresReply(
      'What services do you offer?', { vertical: 'education' }, courses,
    ) || '';
    console.log('B188 courses =>', courseReply);
    for (const t of ['Piano Basics', 'Guitar Basics', 'Violin Basics']) {
      expect(courseReply.split(t).length - 1, t).toBe(1);
    }

    const items = [
      '[Cut] Item: Haircut\nPrice: USD 30.00\nDetails: Wash included.',
      '[Colour] Item: Hair Colour\nPrice: USD 70.00\nDetails: Full head.',
      '[Shave] Item: Hot Towel Shave\nPrice: USD 25.00\nDetails: Traditional.',
    ].join('\n');
    const itemReply = featuresReply(
      'What services do you offer?', { vertical: 'services' }, items,
    ) || '';
    console.log('B188 items =>', itemReply);
    for (const t of ['Haircut', 'Hair Colour', 'Hot Towel Shave']) {
      expect(itemReply.split(t).length - 1, t).toBe(1);
    }
  });
});

describe('brain188 neighbours: single price / booking keep their flows', () => {
  it('single-service price ask: that price only, no list', async () => {
    const out = await ask('How much is the Marketing Audit?', CONSULTANT_KB, CONSULTANT);
    console.log('B188 price =>', out.responseText);
    expect(out.responseText).toMatch(/499/);
    expect(out.responseText).not.toMatch(/150|899|1200/);
  });

  it('booking ask: booking guidance, not the priced list', async () => {
    const out = await ask('How do I book a strategy consultation?', CONSULTANT_KB, CONSULTANT);
    console.log('B188 booking =>', out.responseText);
    expect(out.responseText).toMatch(/book|requested through this chat|confirm/i);
    expect(out.responseText).not.toMatch(/499|899|1200/);
  });

  it('featuresReply stays null for single price and booking asks', () => {
    expect(featuresReply(
      'How much is the Marketing Audit?', { vertical: 'services' }, CONSULTANT_KB,
    )).toBeNull();
    expect(featuresReply(
      'How do I book a strategy consultation?', { vertical: 'services' }, CONSULTANT_KB,
    )).toBeNull();
  });
});
