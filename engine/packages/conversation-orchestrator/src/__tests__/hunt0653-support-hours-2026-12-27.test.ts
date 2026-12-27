import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt0653 Team1 BRAIN: support-hours / 24-7 availability class.
 * Probe-verified candidate from sup0632, reproduced on base:
 *  - EN "Is your support available 24/7?" -> live-stock canned
 *    ("can't confirm live stock — product page...") even when
 *    support hours / 24/7 support are listed (SaaS + electronics).
 *  - RU "support kis time available hai?" -> false-honest
 *    "Support kis time yahan listed nahi hai — catalogue mein
 *    nahi hai" beside a listed Mon-Fri 9am-5pm line.
 *  - EN "What are your support hours?" + bare chip -> SaaS
 *    capability branch always honest-declines, never reads the
 *    tenant's listed support-hours line.
 *  - RU unlisted "kya aap ki support 24/7 hai?" -> generic canned
 *    decline instead of a support-named honest.
 *  - Compound price + support hours -> price + false
 *    "Timing/hours yahan listed nahi hai" beside listed hours.
 * Class: support availability/hours is a typed facet for every
 * business type — bind the tenant's own listed support line
 * (days/times/24-7), facet-named honest when unlisted, never
 * live-stock, never opening hours dressed as support hours,
 * never an invented 24/7.
 */
const SAAS_KB = [
  '[CloudDesk] CloudDesk — helpdesk software for small teams. Shared inbox, automations, reports.',
  '[Pricing] CloudDesk pricing: Starter $19/month, Pro $39/month. Billed monthly, cancel anytime.',
  '[Support] Customer support hours: Monday to Friday, 9am to 5pm PKT. Email support replies within one business day.',
  '[Handoff] Human takeover: a team member can take over a conversation from the agent inbox.',
].join('\n\n');
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, cancel anytime.',
].join('\n\n');
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Delivery takes 2-4 business days.

[Customer support] Our support team is available 24/7 by live chat and email for order help.`;
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination, 30 minutes.',
  '[Opening hours] The clinic is open Monday to Saturday, 9am to 6pm. Closed on Sundays.',
].join('\n\n');
const CONS_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant.',
  '[Support hours] Client support is available Monday to Thursday, 10am to 4pm GMT.',
].join('\n\n');
const REST_KB = [
  '[DEMO Bella Test Restaurant] DEMO test restaurant. Italian food, prices in euros, located in Amsterdam, Netherlands.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and basil.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays.',
].join('\n\n');
const SAAS: any = { companyName: 'CloudDesk', businessType: 'saas', industry: 'SaaS' };
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const DENT: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const CONS: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const REST: any = { companyName: 'DEMO Bella', businessType: 'restaurant', industry: 'Restaurant' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|live stock|real-time stock|catalogue mein nahi/i;

describe('hunt0653 support-hours 24/7 typed facet', () => {
  it('SaaS EN 24/7 ask quotes listed Mon-Fri hours, no stock canned, no invented 24/7', async () => {
    const out = await ask('Is your support available 24/7?', SAAS_KB, SAAS);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/9\s?am/i);
    expect(out.responseText).toMatch(/5\s?pm/i);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/yes[^.]*24\/7/i);
  });
  it('SaaS RU support kis time quotes listed hours', async () => {
    const out = await ask('support kis time available hai?', SAAS_KB, SAAS);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/9\s?am/i);
    expect(out.responseText).toMatch(/monday/i);
    expect(out.responseText).not.toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('SaaS EN what are your support hours quotes listed line', async () => {
    const out = await ask('What are your support hours?', SAAS_KB, SAAS);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/9\s?am/i);
    expect(out.responseText).toMatch(/5\s?pm/i);
    expect(out.responseText).not.toMatch(/don't have support hours listed/i);
  });
  it('bare chip Support hours quotes listed line', async () => {
    const out = await ask('Support hours', SAAS_KB, SAAS);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/9\s?am/i);
    expect(out.responseText).not.toMatch(/don't have support hours listed/i);
  });
  it('electronics EN support 24/7 quotes listed 24/7, no stock canned', async () => {
    const out = await ask('Is customer support available 24/7?', ELEC_KB, ELEC);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/24\/7/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('electronics RU support 24/7 quotes listed 24/7', async () => {
    const out = await ask('customer support 24/7 available hai kya?', ELEC_KB, ELEC);
    console.log('S6 =>', out.responseText);
    expect(out.responseText).toMatch(/24\/7/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('dental RU support 24/7 unlisted: support-named honest, opening hours not dressed as support', async () => {
    const out = await ask('kya aap ki support 24/7 hai?', DENT_KB, DENT);
    console.log('S7 =>', out.responseText);
    expect(out.responseText).toMatch(/support/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/monday to saturday/i);
  });
  it('dental EN support hours unlisted stays honest', async () => {
    const out = await ask('What are your support hours?', DENT_KB, DENT);
    console.log('S8 =>', out.responseText);
    expect(out.responseText).toMatch(/support hours/i);
    expect(out.responseText).toMatch(/not listed|don't have/i);
    expect(out.responseText).not.toMatch(/monday to saturday/i);
  });
  it('consultant compound price + support hours keeps both halves', async () => {
    const out = await ask('Strategy Consultation ki price kya hai aur support hours kya hain?', CONS_KB, CONS);
    console.log('S9 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).toMatch(/10\s?am/i);
    expect(out.responseText).toMatch(/4\s?pm/i);
    expect(out.responseText).not.toMatch(/timing\/hours yahan listed nahi/i);
  });
  it('consultant RU support kab milti quotes listed line', async () => {
    const out = await ask('support kab milti hai, timings kya hain?', CONS_KB, CONS);
    console.log('S10 =>', out.responseText);
    expect(out.responseText).toMatch(/10\s?am/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('takeover + support hours compound keeps both halves', async () => {
    const out = await ask('Can a human take over the chat, and what are your support hours?', SAAS_KB, SAAS);
    console.log('S11 =>', out.responseText);
    expect(out.responseText).toMatch(/take over/i);
    expect(out.responseText).toMatch(/9\s?am/i);
    expect(out.responseText).not.toMatch(/don't have support hours listed/i);
  });
  it('guard opening hours still answered from opening record', async () => {
    const out = await ask('What are your opening hours?', DENT_KB, DENT);
    console.log('S12 =>', out.responseText);
    expect(out.responseText).toMatch(/monday to saturday/i);
    expect(out.responseText).toMatch(/6\s?pm/i);
  });
  it('guard product availability not hijacked by support facet', async () => {
    const out = await ask('are the wireless headphones available?', ELEC_KB, ELEC);
    console.log('S13 =>', out.responseText);
    expect(out.responseText).toMatch(/headphones/i);
    expect(out.responseText).not.toMatch(/support team is available 24\/7/i);
  });
  it('guard BurFlow homepage support hours unlisted stays honest with tiers', async () => {
    const out = await ask('What are your support hours?', HOME_KB, HOME);
    console.log('S14 =>', out.responseText);
    expect(out.responseText).toMatch(/don't have support hours listed/i);
    expect(out.responseText).toMatch(/community support/i);
  });
  it('guard restaurant support-hours ask not answered with shop hours', async () => {
    const out = await ask('What are your support hours?', REST_KB, REST);
    console.log('S15 =>', out.responseText);
    expect(out.responseText).toMatch(/support/i);
    expect(out.responseText).not.toMatch(/tuesday to sunday/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
