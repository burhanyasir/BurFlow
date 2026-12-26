import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup1632 Team1 (2026-12-26): billing-rate period read as session
 * duration. DURATION_QTY_RE's optional intervening word made
 * "USD 1500 per month" / "AUD 49 per month" / "AUD 25 per week" /
 * "USD 150 per hour" a duration quantity, and "once a month" a
 * duration too — so an unpublished session duration quoted the
 * retainer / care-plan / membership / hourly-rate line as if it
 * were how long the named thing takes (consultant, dentist, gym,
 * fashion), instead of the honest not-listed decline. A rate or
 * frequency period is never a duration; a genuine duration listed
 * beside a rate (45 minutes, 60 minutes, 3 months programme) must
 * still answer.
 */
const HONEST = /not listed|listed nahi/i;
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;

async function ask(profile: any, kb: string, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 'sup1632-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const CONS = { companyName: 'NorthPeak Consulting', businessType: 'consulting' };
const CONS_KB = '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nMonthly advisory retainer USD 1500 per month. Book a consultation call. Strategy, operations and growth consulting for small businesses.';
const DENT = { companyName: 'BrightCare Dental', businessType: 'dental clinic' };
const GYM = { companyName: 'FitZone', businessType: 'gym' };
const FASH = { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' };
const EDU = { companyName: 'CodeSchool', businessType: 'education' };

function expectHonestDuration(text: string, q: string, banned: RegExp) {
  expect(text, q).toMatch(HONEST);
  expect(text, q).not.toMatch(banned);
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('sup1632: rate/frequency period is never a session duration', () => {
  it('consultant retainer per month: EN + RU duration declines honestly', async () => {
    expectHonestDuration(await ask(CONS, CONS_KB, 'How long is each consultation session?'), 'cons en', /retainer/i);
    expectHonestDuration(await ask(CONS, CONS_KB, 'consultation kitni dair ki hoti hai?'), 'cons ru', /retainer/i);
  }, 60000);

  it('dentist care plan per month + frequency once a month decline honestly', async () => {
    const plan = '[Services] Product: Dental Cleaning\nPrice: AUD 120\nCare plan AUD 49 per month. Appointments Monday to Saturday.';
    expectHonestDuration(await ask(DENT, plan, 'How long does dental cleaning take?'), 'dent plan', /care plan/i);
    const freq = '[Services] Product: Dental Cleaning\nPrice: AUD 120\nMost patients visit once a month for a checkup.';
    expectHonestDuration(await ask(DENT, freq, 'How long does dental cleaning take?'), 'dent freq', /once a month/i);
    const amountAMonth = '[Services] Product: Dental Cleaning\nPrice: AUD 120\nCare plan AUD 49 a month. Appointments Monday to Saturday.';
    expectHonestDuration(await ask(DENT, amountAMonth, 'How long does dental cleaning take?'), 'dent a-month', /care plan/i);
  }, 60000);

  it('gym membership per week + consultant hourly rate decline honestly', async () => {
    const gymKb = '[Services] Product: Personal Training\nPrice: AUD 60 per session\nMembership AUD 25 per week. Open daily.';
    expectHonestDuration(await ask(GYM, gymKb, 'How long is a personal training session?'), 'gym', /membership/i);
    const hourlyKb = '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nAdvisory billed USD 150 per hour. Book a consultation call.';
    expectHonestDuration(await ask(CONS, hourlyKb, 'How long is each consultation session?'), 'hourly', /per hour/i);
  }, 60000);

  it('fashion rental per day is not a keep-duration answer', async () => {
    const kb = '[Products] Product: Summer Dress\nPrice: EUR 79.95\nRental option EUR 20 per day. Sizes S, M, L.';
    const text = await ask(FASH, kb, 'How long can I keep the summer dress?');
    expect(text).not.toMatch(/On how long the Summer Dress takes, this is listed: Rental/i);
    expect(text.toLowerCase()).not.toContain('temporarily unavailable');
  }, 60000);

  it('guards: genuine duration beside a rate still answers', async () => {
    const dentKb = '[Services] Product: Dental Cleaning\nPrice: AUD 120\nScale and polish with the hygienist, 45 minutes. Care plan AUD 49 per month.';
    const dent = await ask(DENT, dentKb, 'How long does dental cleaning take?');
    expect(dent).toMatch(/45 minutes/);
    expect(dent).not.toMatch(CANNED);
    const consKb = '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nEach session runs 60 minutes. Monthly advisory retainer USD 1500 per month.';
    expect(await ask(CONS, consKb, 'How long is each consultation session?')).toMatch(/60 minutes/);
    const eduKb = '[Services] Product: Web Development Course\nPrice: USD 900\nA 3 months programme at USD 300 per month.';
    expect(await ask(EDU, eduKb, 'How long is the web development course?')).toMatch(/3 months/);
    const eduKb2 = '[Services] Product: Web Development Course\nPrice: USD 900\nFee USD 300 per month. The course runs 3 months.';
    expect(await ask(EDU, eduKb2, 'How long is the web development course?')).toMatch(/3 months/);
  }, 60000);
});
