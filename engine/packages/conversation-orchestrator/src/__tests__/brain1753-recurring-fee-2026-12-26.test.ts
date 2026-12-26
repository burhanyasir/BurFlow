import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1753 (2026-12-26 17:53 PKT): recurring/periodic fee
 * named-price facet. A lone "How much is the monthly X?" ask
 * (retainer / membership / package / care plan, annual /
 * weekly shapes, EN + RU) canned-declined on a LISTED fee, or
 * quoted the sibling one-off price, because the compound
 * verifier's lone-topic gate only admitted price asks carrying
 * a price/rate/pricing noun — adding the word "price" to the
 * same ask bound the listed line correctly. Class-generic
 * typed facet: period word + price signal is a strong facet;
 * the bound record is the tenant's own recurring-fee line
 * (identity + period evidence), never a sibling amount, never
 * invented; unpublished recurring fees decline facet-named.
 */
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
    tenantId: 'brain1753-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const CONSULT = { companyName: 'NorthPeak Consulting', businessType: 'consulting' };
const CONSULT_KB = '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nMonthly advisory retainer USD 1500 per month. Book a consultation call. Strategy, operations and growth consulting for small businesses.';
const GYM = { companyName: 'Pulse Gym', businessType: 'gym' };
const GYM_KB = '[Services] Product: Personal Training\nPrice: AUD 60 per session\nMonthly membership AUD 49 per month. Join today.';

function answered(text: string, q: string, want: RegExp) {
  expect(text, q).toMatch(want);
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('brain1753 recurring-fee named price', () => {
  it('consultant monthly retainer answered EN + RU, not canned', async () => {
    answered(await ask(CONSULT, CONSULT_KB, 'How much is the monthly retainer?'), 'retainer en', /1500|1,500/);
    answered(await ask(CONSULT, CONSULT_KB, 'monthly retainer kitna hai?'), 'retainer ru', /1500|1,500/);
  }, 60000);

  it('gym monthly membership answered EN + RU, sibling session price never quoted', async () => {
    const en = await ask(GYM, GYM_KB, 'How much is the monthly membership?');
    answered(en, 'membership en', /49/);
    expect(en).not.toMatch(/\b60\b/);
    const ru = await ask(GYM, GYM_KB, 'monthly membership kitni hai?');
    answered(ru, 'membership ru', /49/);
    expect(ru).not.toMatch(/\b60\b/);
  }, 60000);

  it('agency monthly package + dentist monthly care plan answered', async () => {
    answered(await ask(
      { companyName: 'Bright Agency', businessType: 'marketing agency' },
      '[Services] Product: Social Media Management\nPrice: USD 500 setup\nMonthly package USD 800 per month. Book a call.',
      'How much is the monthly package?'), 'package', /800/);
    answered(await ask(
      { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
      '[Services] Product: Dental Cleaning\nPrice: AUD 120\nMonthly care plan AUD 25 per month. Appointments Monday to Saturday.',
      'How much is the monthly care plan?'), 'care plan', /25/);
  }, 60000);

  it('annual retainer + weekly fee shapes bind their own period line', async () => {
    answered(await ask(CONSULT,
      '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nAnnual advisory retainer USD 15000 per year. Book a consultation call.',
      'How much is the annual retainer?'), 'annual', /15000|15,000/);
    const weekly = await ask(
      { companyName: 'Sparkle Clean', businessType: 'cleaning service' },
      '[Services] Product: Deep Clean\nPrice: AUD 180\nWeekly cleaning fee AUD 90 per week. Book a clean.',
      'How much is the weekly cleaning fee?');
    answered(weekly, 'weekly', /90/);
    expect(weekly).not.toMatch(/180/);
  }, 60000);

  it('two recurring fees: named one binds, sibling fee never quoted', async () => {
    const r = await ask(CONSULT,
      '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nMonthly advisory retainer USD 1500 per month. Monthly reporting package USD 300 per month.',
      'How much is the monthly reporting package?');
    answered(r, 'reporting', /300/);
    expect(r).not.toMatch(/1500|1,500/);
  }, 60000);

  it('colon/per-month KB shape still binds the recurring line', async () => {
    answered(await ask(CONSULT,
      '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nAdvisory retainer: USD 1500/month. Book a consultation call.',
      'How much is the monthly retainer?'), 'colon shape', /1500|1,500/);
  }, 60000);

  it('unpublished recurring fee declines facet-named, zero invented', async () => {
    const gym = await ask(GYM,
      '[Services] Product: Personal Training\nPrice: AUD 60 per session. Join today.',
      'How much is the monthly membership?');
    expect(gym).toMatch(/membership/i);
    expect(gym).toMatch(/not listed|listed nahi|not in the listed/i);
    expect(gym).not.toMatch(CANNED);
    expect(gym).not.toMatch(/AUD\s?\d|A\$\s?\d/);
    const consult = await ask(CONSULT,
      '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nBook a consultation call.',
      'How much is the monthly retainer?');
    expect(consult).toMatch(/retainer/i);
    expect(consult).toMatch(/not listed|listed nahi|not in the listed/i);
    expect(consult).not.toMatch(CANNED);
  }, 60000);

  it('compound recurring fee + session price: both halves answered', async () => {
    const r = await ask(CONSULT, CONSULT_KB,
      'monthly retainer kitna hai aur consultation session ki price kya hai?');
    answered(r, 'compound', /1500|1,500/);
    expect(r).toMatch(/200/);
  }, 60000);

  it('controls: session price and SaaS plan pricing unchanged', async () => {
    answered(await ask(CONSULT, CONSULT_KB, 'How much is a consultation session?'), 'session', /200/);
    const saasKb = '[Plans] Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.';
    const pro = await ask({ companyName: 'BurFlow', businessType: 'software' }, saasKb,
      'How much is the monthly Pro plan?');
    answered(pro, 'pro plan', /49/);
    expect(pro).not.toMatch(/Starter/);
    const plans = await ask({ companyName: 'BurFlow', businessType: 'software' }, saasKb,
      'monthly plan kitne ka hai?');
    answered(plans, 'plans list', /29/);
    expect(plans).toMatch(/49/);
  }, 60000);
});
