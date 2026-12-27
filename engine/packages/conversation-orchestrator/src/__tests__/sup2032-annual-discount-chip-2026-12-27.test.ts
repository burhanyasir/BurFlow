import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup2032 Team1 BRAIN (2026-12-27 20:32 PKT): brain16
 * annual-discount chip payload defect — chip/typed
 * "Tell me about annual discounts" canned-declines despite
 * listed yearly records (base-proven pre-existing in
 * hunt-1953-annual-ru.md). Class rule: an annual/yearly/
 * salana discount ask (chip payload or typed paraphrase,
 * EN or Roman Urdu) is the annual-saving ask and answers
 * computed savings from typed monthly+annual records;
 * with no annual data the honest decline stays and no
 * saving is ever invented.
 */
const HOME = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Billing] Annual billing (save 20%): Starter $278, Pro $470, Advanced $950 per year.',
].join('\n\n');
const HOME_TYPED = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month. Free plan $0/month.',
  '[Billing] Starter plan $278/year billed annually. Pro plan $470/year billed annually. Advanced plan $950/year billed annually. Annual billing saves 20% against monthly billing.',
].join('\n\n');
// brain16 shape: monthly only in KB, yearly via identity-gated supplement.
const HOME_MONTHLY_ONLY = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nLead capture\nAnalytics and reporting\nEmbeddable chat widget',
].join('\n\n');
const PILOT = [
  '[ChatPilot] ChatPilot — AI support agent for online stores.',
  '[Pricing] ChatPilot pricing: Basic $19/month (2,000 conversations/month), Growth $39/month (8,000 conversations/month), and Scale $79/month (30,000 conversations/month). Billed monthly, cancel anytime.',
  '[Billing] Annual billing: Basic $190/year, Growth $390/year, Scale $790/year.',
].join('\n\n');
const PILOT_NO_ANNUAL = PILOT.split('\n\n').filter((s) => !s.startsWith('[Billing]')).join('\n\n');
const HOME_PROFILE: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const PILOT_PROFILE: any = { companyName: 'ChatPilot', businessType: 'saas', industry: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const CAVEAT = /annual[^.]{0,80}(not listed|listed nahi)|discount[^.]{0,60}(not listed|listed nahi)|andaza nahi lagaunga|will not guess|won't guess/i;

describe('sup2032 annual-discount chip payload + paraphrases', () => {
  it('chip exact on monthly+annual KB: every paid plan saving', async () => {
    const out = await ask('Tell me about annual discounts', HOME, HOME_PROFILE);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).toMatch(/\$950/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('chip exact on typed-lines KB: same figures', async () => {
    const out = await ask('Tell me about annual discounts', HOME_TYPED, HOME_PROFILE);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).toMatch(/\$950/);
  });
  it('chip exact brain16 shape (monthly KB + supplement yearly)', async () => {
    const out = await ask('Tell me about annual discounts', HOME_MONTHLY_ONLY, HOME_PROFILE);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).toMatch(/\$278\/year/);
    expect(out.responseText).toMatch(/\$950\/year/);
  });
  it('EN paraphrase: do you offer any annual discounts?', async () => {
    const out = await ask('Do you offer any annual discounts?', HOME, HOME_PROFILE);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$118\b/);
  });
  it('EN paraphrase annually: what discount if I pay annually?', async () => {
    const out = await ask('What discount do I get if I pay annually?', HOME, HOME_PROFILE);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$118\b/);
  });
  it('RU paraphrase: annual discount kitna milta hai?', async () => {
    const out = await ask('annual discount kitna milta hai?', HOME, HOME_PROFILE);
    console.log('S6 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).not.toMatch(CAVEAT);
  });
  it('RU paraphrase salana: salana plan par discount hai kia?', async () => {
    const out = await ask('salana plan par discount hai kia?', HOME, HOME_PROFILE);
    console.log('S7 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$118\b/);
  });
  it('RU paraphrase yearly: yearly discount bata dein', async () => {
    const out = await ask('yearly discount bata dein', HOME, HOME_PROFILE);
    console.log('S8 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$118\b/);
  });
  it('generic tenant chip exact: own figures, no BurFlow leak', async () => {
    const out = await ask('Tell me about annual discounts', PILOT, PILOT_PROFILE);
    console.log('S9 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$190/);
    expect(out.responseText).toMatch(/\$38\b/);
    expect(out.responseText).not.toMatch(/\$278|\$470|\$950/);
  });
  it('guard no annual data chip exact: honest, no invented saving', async () => {
    const out = await ask('Tell me about annual discounts', PILOT_NO_ANNUAL, PILOT_PROFILE);
    console.log('S10 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$190|\$390|\$790|saving \$\d/i);
  });
  it('guard no annual data RU: honest, no invented saving', async () => {
    const out = await ask('annual discount kitna hai?', PILOT_NO_ANNUAL, PILOT_PROFILE);
    console.log('S11 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$190|\$390|\$790|saving \$\d/i);
  });
  it('generic tenant list-form yearly: chip exact computes', async () => {
    const kb = PILOT.replace('[Billing] Annual billing: Basic $190/year, Growth $390/year, Scale $790/year.',
      '[Billing] Annual billing (save 17%): Basic $190, Growth $390, Scale $790 per year.');
    const out = await ask('Tell me about annual discounts', kb, PILOT_PROFILE);
    console.log('S13 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$190/);
    expect(out.responseText).toMatch(/\$38\b/);
  });
  it('generic tenant percent-only annual terms: chip exact computes from listed percent', async () => {
    const kb = PILOT.replace('[Billing] Annual billing: Basic $190/year, Growth $390/year, Scale $790/year.',
      '[Billing] Annual billing saves 20% against monthly billing.');
    const out = await ask('Tell me about annual discounts', kb, PILOT_PROFILE);
    console.log('S14 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/20%/);
    expect(out.responseText).toMatch(/\$182\.40|\$45\.60/);
    expect(out.responseText).not.toMatch(/\$278|\$470|\$950/);
  });
  it('neighbour: discount code ask gets no annual maths dump', async () => {
    const out = await ask('koi discount code hai?', HOME, HOME_PROFILE);
    console.log('S12 =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$278|\$950/);
  });
});
