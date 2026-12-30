import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { efficacyAskOf } from '../advanced-sales';

/** Brain0153 (2026-12-30) — gerund-purpose residual from
 * brain2253. "does it work for booking appointments?",
 * "will it work for answering customer questions?" and
 * "does it work for taking orders?" answered with the
 * efficacy proof decline alone on fb8f5a6d, even when the
 * tenant KB lists appointment booking / verified answers.
 * A for+gerund complement is a PURPOSE (the task the
 * visitor wants done), not an efficacy claim; only a
 * condition complement ("for cooling my dog", "for
 * heatstroke") or a with+gerund manner ("with wetting it
 * first") keeps the proof facet. The purpose ask answers
 * from the tenant's own listed feature evidence, or says
 * plainly that use is not listed — never invented. */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nVisitor behaviour tracking\nIntegrations and API access\nWhatsApp channel\nAppointment booking and lead capture',
].join('\n\n');
const OTHER_SAAS_KB = [
  '[Plans] Acme Tools pricing: Basic $19/month, Growth $39/month.',
  '[Features] Automated invoice reminders\nShared team inbox\nEmbeddable chat widget',
].join('\n\n');
const STORE_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nHelps keep dogs cool in summer heat. Wet, wring and wear.',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce' };
function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const PROOF_DECLINE = /proof or a percentage|how effective it is is not listed/i;
const CANNED = /don't have that in the details|temporarily unavailable/i;

describe('brain0153 work for <gerund purpose> is capability, not efficacy proof', () => {
  it('typed facet: purpose gerunds are not efficacy; condition/manner stay proof', () => {
    for (const q of [
      'does it work for booking appointments?',
      'will it work for answering customer questions?',
      'does it work for taking orders?',
      'does it work for sending invoice reminders?',
      'will it work for scheduling meetings?',
    ]) expect(efficacyAskOf(q), q).toBeNull();
    for (const q of [
      'does it work for cooling my dog?',
      'will it work for keeping my dog cool on a walk?',
      'does it work for heatstroke?',
      'does it work with wetting it first?',
      'does it actually work, and does it work for booking appointments?',
    ]) expect(efficacyAskOf(q), q).toBe('proof');
  });
  it('listed purpose: quotes the tenant feature evidence, no proof decline', async () => {
    const booking = await ask('does it work for booking appointments?');
    console.log('booking =>', booking.responseText);
    expect(booking.responseText).toMatch(/appointment booking/i);
    expect(booking.responseText).not.toMatch(PROOF_DECLINE);
    expect(booking.responseText).not.toMatch(CANNED);
    const answers = await ask('will it work for answering customer questions?');
    console.log('answers =>', answers.responseText);
    expect(answers.responseText).toMatch(/verified answers|own website knowledge/i);
    expect(answers.responseText).not.toMatch(PROOF_DECLINE);
  });
  it('unlisted purpose: honest not-listed, never invented, no proof decline', async () => {
    const orders = await ask('does it work for taking orders?');
    console.log('orders =>', orders.responseText);
    expect(orders.responseText).toMatch(/not listed/i);
    expect(orders.responseText).not.toMatch(PROOF_DECLINE);
    expect(orders.responseText).not.toMatch(CANNED);
  });
  it('other SaaS tenant: own KB only, no BurFlow feature leak', async () => {
    const reminders = await ask('does it work for sending invoice reminders?', OTHER_SAAS_KB, OTHER_SAAS);
    console.log('reminders =>', reminders.responseText);
    expect(reminders.responseText).toMatch(/invoice reminders/i);
    expect(reminders.responseText).not.toMatch(PROOF_DECLINE);
    const booking = await ask('does it work for booking appointments?', OTHER_SAAS_KB, OTHER_SAAS);
    console.log('other booking =>', booking.responseText);
    expect(booking.responseText).toMatch(/not listed/i);
    expect(booking.responseText).not.toMatch(/appointment booking and lead capture/i);
    expect(booking.responseText).not.toMatch(PROOF_DECLINE);
  });
  it('Roman Urdu purpose ask answers from listed evidence', async () => {
    const out = await ask('ye appointments book karne ke liye kaam karega?');
    console.log('RU =>', out.responseText);
    expect(out.responseText).toMatch(/appointment booking/i);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('store condition gerund keeps the efficacy answer', async () => {
    const out = await ask('does it work for cooling my dog?', STORE_KB, STORE);
    console.log('store =>', out.responseText);
    expect(out.responseText).toMatch(/keep dogs cool/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
