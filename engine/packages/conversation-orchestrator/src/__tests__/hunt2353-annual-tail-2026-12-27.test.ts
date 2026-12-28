import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt2353 (2026-12-27): exact annual answer carried a
 * contradictory not-listed caveat tail in the widget-shaped
 * compound ask, and named-plan annual saving bound the
 * yearly list amount as the monthly price.
 *
 * Widget source appends no caveat text (chat-ui/stream-client
 * render the server answer); the tail is composed server-side:
 * 1. "annual saving + team members" — the word Team in the
 *    limit facet bound as a plan name, so the annual facet
 *    looked for a Team yearly record, found none, and replaced
 *    the answer with "yearly/annual plan ... not listed ...
 *    confirm with the team" beside listed $278/$470/$950.
 * 2. "annual saving on Starter/Pro" — list-form yearly
 *    amounts ("Starter $278, Pro $470, Advanced $950 per
 *    year") voted as monthly prices in parsePlanPricing
 *    (only the last amount carries the per-year tail), so
 *    saving printed $3,058 / $5,170 against "$278/month".
 * Class rule: an exact annual answer has no contradictory
 * tail and exact monthly maths; no annual data stays honest.
 */
const HOME = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Free features: 100 conversations / mo, 5 documents, 1 knowledge base, 1 team member. Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
  '[Billing] Annual billing (save 20%): Starter $278, Pro $470, Advanced $950 per year.',
].join('\n\n');
// Different names/prices, incl. a real Team plan — no hardcoding.
const PILOT = [
  '[ChatPilot] ChatPilot — AI support agent for online stores.',
  '[Pricing] ChatPilot pricing: Basic $19/month (2,000 conversations/month), Growth $39/month (8,000 conversations/month), and Team $59/month (30,000 conversations/month). Billed monthly, cancel anytime.',
  '[Plan features] Basic features: 2,000 conversations / mo, 2 team members. Growth features: 8,000 conversations / mo, 10 team members. Team features: 30,000 conversations / mo, 25 team members.',
  '[Billing] Annual billing: Basic $190, Growth $390, Team $590 per year.',
].join('\n\n');
const HOME_PROFILE: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const PILOT_PROFILE: any = { companyName: 'ChatPilot', businessType: 'saas', industry: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CAVEAT = /yearly\/annual plan[^.]{0,80}(not listed|listed nahi)|annual[^.]{0,80}(not listed|listed nahi)|bachat[^.]{0,60}(listed nahi|not listed)|saving[^.]{0,60}(not listed|listed nahi)|andaza nahi lagaunga|will not guess|confirm (with the team|kar dein)/i;

describe('hunt2353 annual exact: no contradictory caveat tail', () => {
  it('chip payload EN: exact $278/$470/$950, no caveat', async () => {
    const out = await ask('Tell me about annual discounts', HOME, HOME_PROFILE);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$950/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('typed RU exact wording: exact savings, no caveat', async () => {
    const out = await ask('annual billing mein kitni bachat hogi?', HOME, HOME_PROFILE);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('compound RU annual + team members: annual exact AND team facet, no caveat', async () => {
    const out = await ask('annual billing mein kitni bachat hogi? team members kitne hain?', HOME, HOME_PROFILE);
    console.log('C-RU =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/\b(5|20|50)\b/);
    expect(out.responseText).not.toMatch(/Team plan (mein|lists) 1\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('compound EN annual + team members: annual exact AND team facet, no caveat', async () => {
    const out = await ask('How much do I save with annual billing and how many team members are included?', HOME, HOME_PROFILE);
    console.log('C-EN =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('named on Starter: saving $70 against $29/month, never $278/month', async () => {
    const out = await ask('How much is the annual saving on Starter?', HOME, HOME_PROFILE);
    console.log('N-Starter =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).not.toMatch(/\$278\/month|\$3,?058/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('named on Pro: saving $118 against $49/month, never $470/month', async () => {
    const out = await ask('How much is the annual saving on Pro?', HOME, HOME_PROFILE);
    console.log('N-Pro =>', out.responseText);
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).not.toMatch(/\$470\/month|\$5,?170/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('generic tenant compound annual + team members: own figures, no caveat, no leak', async () => {
    const out = await ask('How much do I save with annual billing and how many team members are included?', PILOT, PILOT_PROFILE);
    console.log('G-compound =>', out.responseText);
    expect(out.responseText).toMatch(/\$190/);
    expect(out.responseText).toMatch(/\$38\b/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/\b(2|10|25)\b[^.]{0,20}team|team[^.]{0,40}\b(2|10|25)\b/i);
    expect(out.responseText).not.toMatch(/\$278|\$470|\$950/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('generic tenant named on Basic: saving $38, never $190/month', async () => {
    const out = await ask('How much is the annual saving on Basic?', PILOT, PILOT_PROFILE);
    console.log('G-Basic =>', out.responseText);
    expect(out.responseText).toMatch(/\$190/);
    expect(out.responseText).toMatch(/\$38\b/);
    expect(out.responseText).not.toMatch(/\$190\/month/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('guard real Team plan: named Team plan annual saving binds its own record', async () => {
    const out = await ask('How much is the annual saving on the Team plan?', PILOT, PILOT_PROFILE);
    console.log('G-Team =>', out.responseText);
    expect(out.responseText).toMatch(/\$590/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).not.toMatch(/\$590\/month/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('guard no annual data compound: honest caveat stays, no invented saving', async () => {
    const kb = PILOT.split('\n\n').filter((s) => !s.startsWith('[Billing]')).join('\n\n');
    const out = await ask('How much do I save with annual billing and how many team members are included?', kb, PILOT_PROFILE);
    console.log('G-noannual =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$190|\$390|\$590/);
  });
  it('other exact price: Pro monthly price exact, no caveat tail', async () => {
    const out = await ask('How much is the Pro plan per month?', HOME, HOME_PROFILE);
    console.log('P-Pro =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/\$470\/month/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('other exact price RU: Starter monthly exact, no caveat tail', async () => {
    const out = await ask('Starter plan ki monthly price kya hai?', HOME, HOME_PROFILE);
    console.log('P-StarterRU =>', out.responseText);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).not.toMatch(/\$278\/month/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
});
