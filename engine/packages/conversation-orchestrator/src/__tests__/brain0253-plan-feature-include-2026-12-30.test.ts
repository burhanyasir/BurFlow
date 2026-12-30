import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain0253 (2026-12-30) — plan-includes-feature asks.
 * "does the Pro plan include analytics?", "Is WhatsApp
 * included in the Starter plan?", "Does the Free plan
 * include appointment booking?" and RU "Pro plan mein
 * analytics shamil hai?" bound the plan word itself as the
 * included item ("Whether pro/plan is included in the
 * price/package..."), quoted the pricing line, appended an
 * irrelevant trial line, and never mentioned the tenant's
 * listed feature evidence — even though Analytics, WhatsApp
 * channel and Appointment booking are all listed. A named
 * plan + named feature is a typed binding ask: quote the
 * feature evidence, answer yes/no only when the KB binds
 * the feature to a plan, otherwise say plainly that the
 * per-plan inclusion is not listed. Never invented. */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nVisitor behaviour tracking\nIntegrations and API access\nWhatsApp channel\nAppointment booking and lead capture',
].join('\n\n');
const BOUND_KB = [
  '[Pricing] Acme Tools pricing: Basic $19/month, Growth $39/month, Scale $79/month.',
  '[Features] Automated invoice reminders\nShared team inbox',
  '[Plan features] Analytics is included in the Growth plan. WhatsApp channel is available on the Scale plan only.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const GARBLED = /whether (pro|plan|starter|free|advanced|growth|basic|scale) is included in the price\/package|price\/package mein shamil hai ya extra/i;
const TRIAL_TAIL = /no paid trial period/i;
const CANNED = /don't have that in the details|temporarily unavailable/i;

describe('brain0253 named plan + named feature include ask', () => {
  it('listed feature, no per-plan binding: quotes feature, honest on plan', async () => {
    const analytics = await ask('does the Pro plan include analytics?');
    console.log('analytics =>', analytics.responseText);
    expect(analytics.responseText).toMatch(/analytics/i);
    expect(analytics.responseText).toMatch(/not listed/i);
    expect(analytics.responseText).not.toMatch(GARBLED);
    expect(analytics.responseText).not.toMatch(TRIAL_TAIL);
    expect(analytics.responseText).not.toMatch(CANNED);
    const whatsapp = await ask('Is WhatsApp included in the Starter plan?');
    console.log('whatsapp =>', whatsapp.responseText);
    expect(whatsapp.responseText).toMatch(/whatsapp/i);
    expect(whatsapp.responseText).toMatch(/not listed/i);
    expect(whatsapp.responseText).not.toMatch(GARBLED);
    expect(whatsapp.responseText).not.toMatch(TRIAL_TAIL);
    const booking = await ask('Does the Free plan include appointment booking?');
    console.log('booking =>', booking.responseText);
    expect(booking.responseText).toMatch(/appointment booking/i);
    expect(booking.responseText).toMatch(/not listed/i);
    expect(booking.responseText).not.toMatch(GARBLED);
    expect(booking.responseText).not.toMatch(TRIAL_TAIL);
  });
  it('Roman Urdu plan-feature ask answers in Roman Urdu from listed evidence', async () => {
    const out = await ask('Pro plan mein analytics shamil hai?');
    console.log('RU =>', out.responseText);
    expect(out.responseText).toMatch(/analytics/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(GARBLED);
    expect(out.responseText).not.toMatch(TRIAL_TAIL);
  });
  it('explicit KB plan binding answers yes; other-plan-only answers no', async () => {
    const yes = await ask('Does the Growth plan include analytics?', BOUND_KB, OTHER_SAAS);
    console.log('bound yes =>', yes.responseText);
    expect(yes.responseText).toMatch(/analytics is included in the growth plan/i);
    expect(yes.responseText).not.toMatch(GARBLED);
    const no = await ask('Is WhatsApp included in the Growth plan?', BOUND_KB, OTHER_SAAS);
    console.log('bound no =>', no.responseText);
    expect(no.responseText).toMatch(/scale plan only/i);
    expect(no.responseText).not.toMatch(/yes/i);
    expect(no.responseText).not.toMatch(GARBLED);
  });
  it('unlisted feature: honest not-listed, no invented inclusion, no leak', async () => {
    const out = await ask('Does the Growth plan include appointment booking?', BOUND_KB, OTHER_SAAS);
    console.log('unlisted =>', out.responseText);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).not.toMatch(/appointment booking and lead capture/i);
    expect(out.responseText).not.toMatch(GARBLED);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guards: plan price and feature list asks unchanged', async () => {
    const price = await ask('How much is the Pro plan?');
    console.log('price =>', price.responseText);
    expect(price.responseText).toMatch(/\$49/);
    const features = await ask('What features are included?');
    console.log('features =>', features.responseText);
    expect(features.responseText).toMatch(/analytics|whatsapp|appointment booking/i);
    expect(features.responseText).not.toMatch(GARBLED);
  });
});
