import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt1953 (2026-12-27 19:53 PKT, live PR #239 VM visual):
 * typed Roman Urdu 'annual billing mein kitni bachat hogi?'
 * answered exact Starter $278 saving $70, Pro $470 saving
 * $118, Advanced $950 saving $238 — but ended with a
 * contradictory caveat that annual savings details are not
 * listed / will not guess. EN annual probe was clean; the
 * RU path keeps the tail. Class rule: once a saving is
 * computed from typed monthly+annual records, no
 * not-listed caveat may ride along; with no annual data
 * the honest caveat stays.
 */
const HOME = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Free features: 100 conversations / mo, 5 documents, 1 knowledge base, 1 team member. Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
  '[Billing] Annual billing (save 20%): Starter $278, Pro $470, Advanced $950 per year.',
].join('\n\n');
// Live-shaped variant: annual as its own typed line per plan.
const HOME_TYPED = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month. Free plan $0/month.',
  '[Plan features] Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members.',
  '[Billing] Starter plan $278/year billed annually. Pro plan $470/year billed annually. Advanced plan $950/year billed annually. Annual billing saves 20% against monthly billing.',
].join('\n\n');
// Different names/prices — no hardcoding.
const PILOT = [
  '[ChatPilot] ChatPilot — AI support agent for online stores.',
  '[Pricing] ChatPilot pricing: Basic $19/month (2,000 conversations/month), Growth $39/month (8,000 conversations/month), and Scale $79/month (30,000 conversations/month). Billed monthly, cancel anytime.',
  '[Billing] Annual billing: Basic $190/year, Growth $390/year, Scale $790/year.',
].join('\n\n');
const HOME_PROFILE: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const PILOT_PROFILE: any = { companyName: 'ChatPilot', businessType: 'saas', industry: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
// Any not-listed / will-not-guess caveat about annual saving.
const CAVEAT = /annual[^.]{0,80}(not listed|listed nahi)|bachat[^.]{0,60}(listed nahi|not listed)|saving[^.]{0,60}(not listed|listed nahi)|tafseel[^.]{0,40}listed nahi|details[^.]{0,40}not listed|andaza nahi lagaunga|will not guess|won't guess/i;

describe('hunt1953 RU annual saving: computed saving, no contradictory caveat', () => {
  it('exact live RU wording: $278/$70, $470/$118, $950/$238, no caveat tail', async () => {
    const out = await ask('annual billing mein kitni bachat hogi?', HOME, HOME_PROFILE);
    console.log('H1 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$950/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('exact RU wording on typed-lines KB: same figures, no caveat', async () => {
    const out = await ask('annual billing mein kitni bachat hogi?', HOME_TYPED, HOME_PROFILE);
    console.log('H2 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('unseen RU paraphrase salana: computed, no caveat', async () => {
    const out = await ask('salana plan lene se kitne paisay bach jayenge?', HOME, HOME_PROFILE);
    console.log('H3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278|\$70\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('unseen RU paraphrase yearly: computed, no caveat', async () => {
    const out = await ask('yearly billing par total kitni saving banti hai har plan mein?', HOME, HOME_PROFILE);
    console.log('H4 =>', out.responseText);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('unseen EN paraphrase: computed, no caveat', async () => {
    const out = await ask('If I pay yearly instead of monthly, how much cheaper is each plan?', HOME, HOME_PROFILE);
    console.log('H5 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('single named plan RU mein wording: Pro $470/$118 only, no caveat', async () => {
    const out = await ask('Pro plan annual billing mein kitni bachat hogi?', HOME, HOME_PROFILE);
    console.log('H6 =>', out.responseText);
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('different-price tenant RU mein wording: own figures, no caveat, no leak', async () => {
    const out = await ask('annual billing mein kitni bachat hogi?', PILOT, PILOT_PROFILE);
    console.log('H7 =>', out.responseText);
    expect(out.responseText).toMatch(/\$190/);
    expect(out.responseText).toMatch(/\$38\b/);
    expect(out.responseText).toMatch(/\$158\b/);
    expect(out.responseText).not.toMatch(/\$278|\$470|\$950/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('guard no annual data: honest caveat stays, no invented saving', async () => {
    const kb = PILOT.split('\n\n').filter((s) => !s.startsWith('[Billing]')).join('\n\n');
    const out = await ask('annual billing mein kitni bachat hogi?', kb, PILOT_PROFILE);
    console.log('H8 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$190|\$390|\$790|\$38\b|\$158\b/);
  });
  it('guard no annual data EN: honest caveat stays', async () => {
    const kb = PILOT.split('\n\n').filter((s) => !s.startsWith('[Billing]')).join('\n\n');
    const out = await ask('How much do I save with annual billing?', kb, PILOT_PROFILE);
    console.log('H9 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$190|\$390|\$790|\$38\b|\$158\b/);
  });
});
