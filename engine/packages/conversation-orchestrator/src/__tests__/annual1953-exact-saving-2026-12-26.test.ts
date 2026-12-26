import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Annual1953 (2026-12-26 ~19:56 PKT VM visual, live PR #235):
 * homepage widget typed 'annual billing par kitni bachat hogi?'
 * answered rounded 20% approximation ($23/$39/$79 per month,
 * $72/$120/$240 saving) while listed yearly prices are
 * $278/$470/$950 (exact savings $70/$118/$238, monthly
 * equivalents $23.17/$39.17/$79.17). Annual/yearly saving asks
 * must answer from typed plan records: listed yearly price,
 * exact saving (monthly x 12 - yearly), monthly equivalent to
 * 2dp — never a rounded percent approximation. Generic: a
 * different-price tenant proves no hardcoding; no listed yearly
 * price stays an honest decline.
 */
const HOME = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Free features: 100 conversations / mo, 5 documents, 1 knowledge base, 1 team member. Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
  '[Billing] Annual billing (save 20%): Starter $278, Pro $470, Advanced $950 per year.',
].join('\n\n');
// Different names/prices/yearly records — no hardcoding.
const PILOT = [
  '[ChatPilot] ChatPilot — AI support agent for online stores.',
  '[Pricing] ChatPilot pricing: Basic $19/month (2,000 conversations/month), Growth $39/month (8,000 conversations/month), and Scale $79/month (30,000 conversations/month). Billed monthly, cancel anytime.',
  '[Plan features] Basic features: 2,000 conversations / mo, 20 documents, 3 knowledge bases, 2 team members. Growth features: 8,000 conversations / mo, 100 documents, 10 knowledge bases, 10 team members. Scale features: 30,000 conversations / mo, 500 documents, 40 knowledge bases, 40 team members.',
  '[Billing] Annual billing: Basic $190/year, Growth $390/year, Scale $790/year.',
].join('\n\n');
const HOME_PROFILE: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const PILOT_PROFILE: any = { companyName: 'ChatPilot', businessType: 'saas', industry: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const ROUNDED_APPROX = /\$23(?!\.17)\s*\/?\s*(month|mahina)|\$39(?!\.17)\s*\/?\s*(month|mahina)|\$79(?!\.17)\s*\/?\s*(month|mahina)|\$72\b|\$120\b|\$240\b/;

describe('annual1953 exact annual saving from typed plan records', () => {
  it('exact live RU ask: $278/$470/$950, savings $70/$118/$238, equiv $23.17/$39.17/$79.17', async () => {
    const out = await ask('annual billing par kitni bachat hogi?', HOME, HOME_PROFILE);
    console.log('AN1 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$950/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).toMatch(/23\.17/);
    expect(out.responseText).toMatch(/39\.17/);
    expect(out.responseText).toMatch(/79\.17/);
    expect(out.responseText).not.toMatch(ROUNDED_APPROX);
  });
  it('EN annual saving ask: exact figures, no rounded approximation', async () => {
    const out = await ask('How much do I save with annual billing compared to monthly?', HOME, HOME_PROFILE);
    console.log('AN2 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).toMatch(/23\.17/);
    expect(out.responseText).not.toMatch(ROUNDED_APPROX);
  });
  it('single named plan RU: Pro $470/year, $118 saving, $39.17 equiv only', async () => {
    const out = await ask('Pro plan annual billing par kitni bachat hogi?', HOME, HOME_PROFILE);
    console.log('AN3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).toMatch(/39\.17/);
    expect(out.responseText).not.toMatch(/\$278|\$950/);
    expect(out.responseText).not.toMatch(ROUNDED_APPROX);
  });
  it('different-price tenant: exact from its own records ($190/$38/$15.83, $790/$158/$65.83)', async () => {
    const out = await ask('annual billing par kitni bachat hogi?', PILOT, PILOT_PROFILE);
    console.log('AN4 =>', out.responseText);
    expect(out.responseText).toMatch(/\$190/);
    expect(out.responseText).toMatch(/\$38\b/);
    expect(out.responseText).toMatch(/15\.83/);
    expect(out.responseText).toMatch(/\$790/);
    expect(out.responseText).toMatch(/\$158\b/);
    expect(out.responseText).toMatch(/65\.83/);
    expect(out.responseText).not.toMatch(/\$278|\$470|\$950/);
  });
  it('chip-equivalent EN annual price ask: listed yearly prices exact', async () => {
    const out = await ask('What is the annual billing price for each plan?', HOME, HOME_PROFILE);
    console.log('AN5 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$950/);
    expect(out.responseText).not.toMatch(ROUNDED_APPROX);
    expect(out.responseText).not.toMatch(/not listed here, so I will not guess|annual[^.]{0,40}not listed/i);
  });
  it('neighbour monthly pricing ask unchanged: $29/$49/$99 per month', async () => {
    const out = await ask('Starter, Pro aur Advanced plan ki monthly price kya hai?', HOME, HOME_PROFILE);
    console.log('AN6 =>', out.responseText);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/\$99/);
  });
  it('neighbour Pro vs Starter unchanged: both monthly prices, no annual approx', async () => {
    const out = await ask('Pro aur Starter plan mein kya farq hai, price kitni hai dono ki?', HOME, HOME_PROFILE);
    console.log('AN7 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).not.toMatch(ROUNDED_APPROX);
  });
  it('guard no yearly price listed: honest decline, no invented saving', async () => {
    const kb = PILOT.split('\n\n').filter((s) => !s.startsWith('[Billing]')).join('\n\n');
    const out = await ask('annual billing par kitni bachat hogi?', kb, PILOT_PROFILE);
    console.log('AN8 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$190|\$390|\$790|\$38\b|\$158\b/);
  });
  it('billed-annually monthly-equiv records beside yearly list: yearly record wins, exact', async () => {
    const kb = HOME.replace('[Billing] Annual billing (save 20%): Starter $278, Pro $470, Advanced $950 per year.',
      '[Billing] Annual billing (save 20%): Starter $23/month billed annually, Pro $39/month billed annually, Advanced $79/month billed annually. Yearly prices: Starter plan $278/year, Pro plan $470/year, Advanced plan $950/year.');
    const out = await ask('annual billing par kitni bachat hogi?', kb, HOME_PROFILE);
    console.log('AN9 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/23\.17/);
    expect(out.responseText).not.toMatch(ROUNDED_APPROX);
  });
  it('percent-save only record: exact arithmetic, no rounded yearly/saving', async () => {
    const kb = PILOT.replace('[Billing] Annual billing: Basic $190/year, Growth $390/year, Scale $790/year.',
      '[Billing] Annual billing: save 10% when you pay for a year upfront instead of monthly.');
    const out = await ask('annual billing par kitni bachat hogi?', kb, PILOT_PROFILE);
    console.log('AN10 =>', out.responseText);
    // Basic $19/mo: 228 x 0.9 = 205.20 yearly, saving 22.80, equiv 17.10
    expect(out.responseText).toMatch(/205\.20/);
    expect(out.responseText).toMatch(/22\.80/);
    expect(out.responseText).toMatch(/17\.10/);
  });
  it('billed-annually equiv only + save percent: exact percent maths, equiv never yearly price', async () => {
    const kb = PILOT.replace('[Billing] Annual billing: Basic $190/year, Growth $390/year, Scale $790/year.',
      '[Billing] Annual billing (save 10%): Basic $17/month billed annually, Growth $35/month billed annually, Scale $71/month billed annually.');
    const out = await ask('annual billing par kitni bachat hogi?', kb, PILOT_PROFILE);
    console.log('AN11 =>', out.responseText);
    expect(out.responseText).toMatch(/205\.20/);
    expect(out.responseText).toMatch(/22\.80/);
    expect(out.responseText).toMatch(/17\.10/);
    expect(out.responseText).not.toMatch(/\$24\b|\$48\b|\$96\b/);
  });
});
