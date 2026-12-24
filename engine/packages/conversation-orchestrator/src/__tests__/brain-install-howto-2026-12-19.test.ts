import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { installSetupReply } from '../advanced-sales';

/**
 * Live typed probe 2026-12-19 15:53 PKT (fuzz batch 4): homepage
 * tenant "website par lagana kaise hai?" got the canned Roman Urdu
 * decline. Install / setup / how-to-get-started is in-scope for a
 * SaaS homepage tenant and the same intent class for every business
 * type — answer from the tenant's own knowledge where it lists
 * setup steps, otherwise an honest grounded next step (signup /
 * demo / team connect, or the vertical's real next step) in the
 * visitor's language, never the canned decline, never invented
 * install steps. Guards: product how-to-use on a store still
 * answers product usage, negated install/start asks route to the
 * residual question, demo-booking and attribute asks are not
 * swallowed.
 */
const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nSoak in water, wring out, then put it on your dog.',
  'Product: Cat Water Fountain\nPrice: AUD 49.95\nFill with water and keep away from food bowls. Cats drink from the flowing stream.',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days.',
].join('\n');
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nAnalytics dashboard\nBook a demo\nREST API with API keys';
const SAAS_INSTALL_KB = SAAS_KB
  + '\n[Setup] Create your account, scan your website, then paste the widget snippet before the closing body tag.';
const SAAS_NO_FREE_KB = '[Pricing] Starter $29/month\nPro $49/month\n[Features] Lead capture\nBook a demo';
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
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
// Install steps that must never appear unless the tenant KB lists them.
const INVENTED_STEPS = /snippet|paste|embed code|closing body|script tag/i;

describe('install / setup / get-started how-to (live fail)', () => {
  it.each([
    'website par lagana kaise hai?',
    'setup kaise hoga?',
    'start kaise karun?',
    'shuru kaise karun?',
    // 'widget kaise lagaoon apni site par?' moved out (brain44):
    // a widget-named install ask on the homepage tenant grounds
    // its embed steps in the identity-gated product knowledge,
    // same class as platform/steps/chat-button asks (brain19/20).
    'websit par lagana kase hai',
    // 'instal kaise karun?' moved out (brain132): an explicit
    // install-verb ask is a steps ask in either language —
    // live PR #213 EN install declined steps while the RU
    // "steps batao" ask got full snippet steps (parity fix).
    'ise apni website pe kaise lagayen?',
    'account kaise banaon?',
  ])('homepage "%s" grounded next step in Roman Urdu, never canned decline', async (q) => {
    const out = await askBrain(q, SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/account|start free|demo|team/i);
    expect(out.responseText).toMatch(/\b(kar|karein|karun|hoga|bata|chahein|dein)\b/i);
    expect(out.responseText).not.toMatch(INVENTED_STEPS);
  });

  // Team4 2026-12-24: plain explicit install verb joins the
  // widget/steps shapes (brain44/54) — homepage supplement is
  // BurFlow's own listed embed setup, so numbered steps are
  // grounded, not invented; it was the live English partial.
  it('homepage plain install verb: grounded embed steps', async () => {
    const out = await askBrain('how do I install this on my website?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/^1\. /m);
    expect(out.responseText).toMatch(/embed snippet/i);
  });

  it.each([
    // 'how do I install this on my website?' moved out
    // (brain132, same parity fix as above).
    'how do I add this to my website?',
    'how do I set this up?',
    'how do I get started?',
    'where do I start?',
    'show me a setup guide',
  ])('homepage "%s" grounded next step in English, never canned decline', async (q) => {
    const out = await askBrain(q, SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/account|start free|demo|team/i);
    expect(out.responseText).not.toMatch(INVENTED_STEPS);
  });

  it.each([
    'instal kaise karun?',
    'how do I install this on my website?',
    'How do I install BurFlow on my website?',
  ])('explicit install-verb homepage "%s": grounded embed steps EN/RU parity (brain132)', async (q) => {
    const out = await askBrain(q, SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
    expect(out.responseText).toMatch(/paste/i);
  });

  it('widget-named install on homepage: grounded embed steps (brain44)', async () => {
    const out = await askBrain('widget kaise lagaoon apni site par?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
  });

  it('KB-listed setup steps are quoted, not replaced by a generic next step', async () => {
    const out = await askBrain('website par lagana kaise hai?', SAAS_INSTALL_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/widget snippet/i);
    expect(out.responseText).toMatch(/scan your website/i);
  });

  it('free-plan claim only when the tenant knowledge lists one', async () => {
    const out = await askBrain('start kaise karun?', SAAS_NO_FREE_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/free plan|\$0/i);
    expect(out.responseText).toMatch(/account|demo|team/i);
  });

  it('how-it-works sibling "ye kaise kaam karta hai?" lists evidenced features', async () => {
    const out = await askBrain('ye kaise kaam karta hai?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Lead capture|Analytics/i);
  });
});

describe('same intent class on other business types (generic core)', () => {
  it('install ask on a store: honest scope, no software steps invented', async () => {
    const out = await askBrain('website par lagana kaise hai?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/store/i);
    expect(out.responseText).not.toMatch(INVENTED_STEPS);
    expect(out.responseText).not.toMatch(/59\.95/);
  });

  it('get-started on a store: shopping next step, never canned decline', async () => {
    const out = await askBrain('start kaise karun?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/product|order|price/i);
  });

  it('get-started on a clinic: booking next step, never canned decline', async () => {
    const out = await askBrain('start kaise karun?', CLINIC_KB, CLINIC);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/appointment|consultation|service/i);
  });

  it('installSetupReply unit: generic tenant, English', () => {
    const r = installSetupReply('how do I get started?', { vertical: 'generic' }, '', 'en');
    expect(r).toMatch(/team|tell me/i);
    expect(r).not.toMatch(INVENTED_STEPS);
  });
});

describe('install how-to false-trigger guards', () => {
  it('product how-to-use (English) still answers usage, not install flow', async () => {
    const out = await askBrain('how do I use the cooling vest?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/soak in water/i);
    expect(out.responseText).not.toMatch(/start free|account banayen|sign ?up/i);
  });

  it('product how-to-use (Roman Urdu) is not an install answer', async () => {
    const out = await askBrain('cooling vest kaise use karna hai?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/start free|account|website par lagan/i);
  });

  it('named-product setup ("fountain setup kaise karna hai?") is not install flow', async () => {
    const out = await askBrain('fountain setup kaise karna hai?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/start free|account|store hai/i);
    expect(installSetupReply('fountain setup kaise karna hai?',
      { vertical: 'pet', ordering: true }, STORE_KB, 'roman-urdu')).toBeNull();
  });

  it('negated install + pricing (Roman Urdu) answers pricing', async () => {
    const out = await askBrain('website par nahi lagana, pricing batao', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$29|pricing/i);
  });

  it('negated install + pricing (English) answers pricing', async () => {
    const out = await askBrain("I don't want to install it, just pricing please", SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/\$29|pricing/i);
  });

  it('negated start + features answers features, not get-started', async () => {
    const out = await askBrain('start nahi karna abhi, features batao', SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/Lead capture|Analytics/i);
  });

  it.each([
    'demo kaise book karun?',
    'how much does setup cost?',
    'what is your current setup?',
    'is the vest waterproof?',
    'pricing batao',
  ])('"%s" is not swallowed by install how-to', (q) => {
    expect(installSetupReply(q, { vertical: 'saas', trialDemo: true }, SAAS_KB, 'en')).toBeNull();
  });

  // Brain16: setup-duration is owned here now (it dumped the
  // pricing chunk live) — answered from listed time/steps only.
  it('"how long does setup take?" answers duration, never pricing dump', () => {
    const out = installSetupReply('how long does setup take?',
      { vertical: 'saas', trialDemo: true }, SAAS_KB, 'en');
    expect(out).not.toBeNull();
    expect(out).not.toMatch(/Starter \$29|Plans ye hain/);
  });
});
