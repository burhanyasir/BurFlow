import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Live typed probe 2026-12-19 14:53 PKT (fuzz batch 3): homepage
 * tenant "insan se baat karni hai" got the canned decline instead of
 * the human-handoff flow English "talk to a human" already gets
 * (lead capture: best email/phone). Roman Urdu handoff is the same
 * intent class for every business type — never homepage-only.
 * Guards: negations, team/agent FAQs, product questions containing
 * agent/banda, and booking/demo asks must not become handoffs.
 */
const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95',
  'Product: Cat Water Fountain\nPrice: AUD 49.95',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days.',
].join('\n');
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nAnalytics dashboard\nBook a demo\nREST API with API keys';
const CLINIC_KB = 'Dental cleaning. Teeth whitening. Consultations by appointment.';

function askBrain(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const SAAS = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CLINIC = { companyName: 'Smile Clinic', businessType: 'Dental clinic' };
const CANNED = /don't have that in the details|temporarily unavailable|tafseel mere paas|andaza nahi lagaunga/i;
// The existing English handoff flow: offer to connect + capture a
// contact. Honest — it never claims a human has joined/notified.
// Lead-capture ask is the flow; the canned decline also *offers* a
// connect ("team se connect kar dunga") without capturing anything.
const HANDOFF = /email (or|ya) phone/i;
const HANDOFF_WORDING = /connect you with our team|team se connect kar sakta/i;
const JOINED_CLAIM = /human (has )?joined|insan (aa gaya|join kar)|team (has been|ko) notified|notified the team/i;

describe('Roman Urdu human handoff (live fail)', () => {
  it.each([
    'insan se baat karni hai',
    'kisi insan se baat karao',
    'team se baat karni hai',
    'agent se baat karni hai',
    'banda se baat karni hai',
    'mujhe kisi bande se baat karni hai',
    'insan se connect kar do',
  ])('homepage "%s" starts handoff lead capture, never canned decline', async (q) => {
    const out = await askBrain(q, SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(HANDOFF);
    expect(out.responseText).not.toMatch(JOINED_CLAIM);
  });

  it('same intent on a store tenant (generic core, not homepage-only)', async () => {
    const out = await askBrain('insan se baat karni hai', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(HANDOFF);
    expect(out.responseText).not.toMatch(/59\.95|Cooling Vest/i);
  });

  it('same intent on a clinic tenant', async () => {
    const out = await askBrain('team se baat karni hai', CLINIC_KB, CLINIC);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(HANDOFF);
  });

  it('English handoff still works exactly as before', async () => {
    const out = await askBrain('talk to a human', SAAS_KB, SAAS);
    expect(out.responseText).toContain('connect you with our team');
    expect(out.responseText).toMatch(/email or phone/i);
  });
});

describe('handoff false-trigger guards', () => {
  it('Roman Urdu negation + pricing answers pricing, not handoff', async () => {
    const out = await askBrain('insan se baat nahi karni, pricing batao', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(HANDOFF);
    expect(out.responseText).toMatch(/\$29|pricing/i);
  });

  it('English negation + pricing answers pricing, not handoff', async () => {
    const out = await askBrain("I don't want to talk to a human, pricing please", SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(/connect you with our team/i);
    expect(out.responseText).toMatch(/\$29|pricing/i);
  });

  it.each([
    'team kitni bari hai?',
    'team se baat karne ka option hai?',
    'sales agent kya karta hai?',
  ])('FAQ "%s" is not a handoff request', async (q) => {
    const out = await askBrain(q, SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(HANDOFF_WORDING);
  });

  it.each([
    'banda cooling vest pehen sakta hai?',
    'ye vest bande ke liye hai ya dog ke liye?',
  ])('product question "%s" is not a handoff request', async (q) => {
    const out = await askBrain(q, STORE_KB, STORE);
    expect(out.responseText).not.toMatch(HANDOFF_WORDING);
  });

  it.each([
    'demo book karna hai',
    'team ke sath demo book karna hai',
    'demo chahiye mujhe',
  ])('booking/demo ask "%s" does not become handoff', async (q) => {
    const out = await askBrain(q, SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(HANDOFF_WORDING);
  });
});
