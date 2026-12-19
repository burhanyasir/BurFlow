import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  bookingHowToReply, installSetupReply, paymentMethodReply, planDetailReply,
} from '../advanced-sales';

/**
 * Brain batch 5 — language-mirror + sales-flow residuals on live
 * main d19dd4f (typed 14/14, these sat outside that set):
 * 1. "demo kaise book karun?" canned decline (booking how-to).
 * 2. "free plan mein kya milta hai?" plans list only, English
 *    reply to Roman Urdu, free-plan features never answered.
 * 3. "cash on delivery available hai?" generic canned English;
 *    English form misrouted to the deals reply ("offer ... on").
 * 4. "well, how much is the cooling vest?" reportedly A$99.95 —
 *    regression-locked here (passes on d19dd4f, PR #160/#161).
 * 5. Roman Urdu pet-heat decline — main shapes pass; "thandak" /
 *    "heatstroke" shapes still declined.
 * 6. Install reply quoted a billing line as a setup step.
 * Generic for every business type; answers only from tenant KB,
 * zero invented free-plan features / COD / payment methods;
 * Roman Urdu in -> Roman Urdu out; chip and typed parity.
 */
const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nSoak in water, wring out, then put it on your dog. Helps keep your dog cool on hot days.',
  'Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nTwo cooling vests.',
  'Product: Cat Water Fountain\nPrice: AUD 49.95\nFill with water and keep away from food bowls.',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days.',
  '[Payment] We accept Visa, Mastercard and PayPal at checkout.',
].join('\n');
const STORE_NOPAY_KB = STORE_KB
  .replace('\n[Payment] We accept Visa, Mastercard and PayPal at checkout.', '');
const STORE_COD_KB = STORE_KB.replace(
  'We accept Visa, Mastercard and PayPal at checkout.',
  'Cash on delivery is available. We also accept Visa and Mastercard.');
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nAnalytics dashboard\nBook a demo\nREST API with API keys';
const SAAS_FREE_KB = SAAS_KB
  + '\n[Free plan] The Free plan includes 1 website, 50 conversations per month and lead capture.';
const SAAS_NO_FREE_KB = '[Pricing] Starter $29/month\nPro $49/month\n[Features] Lead capture\nBook a demo';
const SAAS_BILLING_KB = SAAS_KB
  + '\n[Setup] Create your account and scan your website.\n[Billing] Plans are billed monthly with no setup fee. Cancel anytime.';
const CLINIC_KB = 'Dental cleaning. Teeth whitening. Consultations by appointment.\n[Payment] We accept card and bank transfer.';
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function askBrain(message: string, kb: string, profile: any,
  relevant?: string, history: any[] = []) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => relevant ?? kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: history, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const SAAS = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const CLINIC = { companyName: 'Smile Clinic', businessType: 'Dental clinic' };
const RU = /\b(kar|karein|karun|hai|hain|bata|chahein|dein|listed|nahi)\b/i;

describe('residual 1: booking how-to never canned-declines in the brain', () => {
  it('homepage "demo kaise book karun?" Roman Urdu booking next step', async () => {
    const out = await askBrain('demo kaise book karun?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).toMatch(/naam|name/i);
  });
  it('homepage "how do I book a demo?" booking next step, not a KB dump', async () => {
    const out = await askBrain('how do I book a demo?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toBe('Book a demo');
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/name/i);
  });
  it('clinic "appointment kaise book karun?" appointment next step', async () => {
    const out = await askBrain('appointment kaise book karun?', CLINIC_KB, CLINIC);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/appointment/i);
    expect(out.responseText).toMatch(RU);
  });
  it('store: no demo flow invented', async () => {
    const out = await askBrain('demo kaise book karun?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/naam bata|your name/i);
    expect(bookingHowToReply('demo kaise book karun?',
      { vertical: 'pet', ordering: true }, 'roman-urdu')).toMatch(/store/i);
  });
  it('negated booking + pricing answers pricing, FAQ stays FAQ', async () => {
    const out = await askBrain('demo book nahi karna, pricing batao', SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/\$29|pricing/i);
    expect(bookingHowToReply('demo kya hai?', { vertical: 'saas', trialDemo: true }, 'roman-urdu')).toBeNull();
    expect(bookingHowToReply('how does booking work?', { vertical: 'saas', trialDemo: true }, 'en')).toBeNull();
    expect(bookingHowToReply('how do I cancel my booking?', { vertical: 'saas', trialDemo: true }, 'en')).toBeNull();
  });
});

describe('residual 2: named-plan detail, language mirrored, KB only', () => {
  it('free-plan features quoted from KB, Roman Urdu reply', async () => {
    const out = await askBrain('free plan mein kya milta hai?', SAAS_FREE_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/50 conversations/i);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).not.toMatch(/^Here are the plans/);
  });
  it('no free-plan detail in KB: honest Roman Urdu, no invented features', async () => {
    const out = await askBrain('free plan mein kya milta hai?', SAAS_KB, OTHER_SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$0/);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).toMatch(/listed nahi|tafseel.*nahi/i);
    // General features must not be claimed as free-plan inclusions.
    expect(out.responseText).not.toMatch(/free plan (mein|includes)[^.]*lead capture/i);
  });
  it('English free-plan ask answered in English from KB', async () => {
    const out = await askBrain('what do I get in the free plan?', SAAS_FREE_KB, SAAS);
    expect(out.responseText).toMatch(/50 conversations/i);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
  it('other named plan + other SaaS tenant (generic, not BurFlow-only)', async () => {
    const kb = '[Pricing] Basic $19/month\nGrowth $79/month\n[Basic plan] The Basic plan includes 2 websites and email support.';
    const out = await askBrain('basic plan mein kya milta hai?', kb, OTHER_SAAS);
    expect(out.responseText).toMatch(/2 websites/i);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).not.toMatch(/BurFlow|Starter \$29/);
  });
  it('no free plan listed: honest, plans still shown', async () => {
    const out = await askBrain('free plan mein kya milta hai?', SAAS_NO_FREE_KB, OTHER_SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).not.toMatch(/free plan \(\$0\)/i);
  });
  it('plain pricing ask still gets the plans list (chip parity)', async () => {
    const chip = await askBrain('View Pricing', SAAS_KB, SAAS);
    expect(chip.responseText).toMatch(/Free \$0/);
    expect(chip.responseText).toMatch(/Advanced \$99/);
    expect(planDetailReply('pricing batao', { vertical: 'saas', trialDemo: true }, SAAS_KB, 'roman-urdu')).toBeNull();
    expect(planDetailReply('free plan mein kya milta hai?', { vertical: 'pet', ordering: true }, STORE_KB, 'roman-urdu')).toBeNull();
  });
});

describe('residual 3: COD / payment methods, KB only, language mirrored', () => {
  it('COD not listed, listed methods quoted, Roman Urdu reply', async () => {
    const out = await askBrain('cash on delivery available hai?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Visa/);
    expect(out.responseText).toMatch(/PayPal/);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('no payment info in KB: honest Roman Urdu next step, nothing invented', async () => {
    const out = await askBrain('cash on delivery available hai?', STORE_NOPAY_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).not.toMatch(/Visa|Mastercard|PayPal|cash on delivery (available|hai)/i);
    expect(out.responseText).toMatch(/team|checkout/i);
  });
  it('COD listed in KB: yes, quoted', async () => {
    const out = await askBrain('do you offer cash on delivery?', STORE_COD_KB, STORE);
    expect(out.responseText).toMatch(/cash on delivery/i);
    expect(out.responseText).not.toMatch(/sale or discount/i);
  });
  it('English COD ask is not misrouted to deals', async () => {
    const out = await askBrain('do you offer cash on delivery?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/sale or discount/i);
    expect(out.responseText).toMatch(/Visa/);
  });
  it('payment-methods ask on a clinic quotes its KB (generic)', async () => {
    const out = await askBrain('payment kaise karni hai, card chalta hai?', CLINIC_KB, CLINIC);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/bank transfer/i);
    expect(out.responseText).toMatch(RU);
  });
  it('price and deals asks are not swallowed', async () => {
    expect(paymentMethodReply('vest ki price kitni hai?', STORE_KB, 'roman-urdu')).toBeNull();
    expect(paymentMethodReply('any offers available?', STORE_KB, 'en')).toBeNull();
    const out = await askBrain('vest price?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('residual 4: filler-word price binding (regression lock)', () => {
  it.each([
    'well, how much is the cooling vest?',
    'well how much for the vest',
    'so how much is the cooling vest?',
  ])('"%s" binds the single vest A$59.95, never the 2-pack', async (q) => {
    const out = await askBrain(q, STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('pack-only ranked chunks + 2-pack history still bind the single', async () => {
    const packOnly = 'Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nTwo cooling vests.';
    const out = await askBrain('well, how much is the cooling vest?', STORE_KB, STORE, packOnly);
    expect(out.responseText).toMatch(/59\.95/);
    const hist = await askBrain('well, how much is the cooling vest?', STORE_KB, STORE,
      undefined, [{ message: 'how much for 2 vests?', response: 'Two vests are A$99.95.' }]);
    expect(hist.responseText).toMatch(/59\.95/);
    expect(hist.responseText).not.toMatch(/99\.95/);
  });
});

describe('residual 5: Roman Urdu pet-heat shapes', () => {
  it.each([
    'mere dog ko bohat garmi lag rahi hai, kya karun?',
    'dog ko thandak chahiye, kuch hai?',
    'pet ko heatstroke se bachana hai, kya karun?',
    'garmi mein dog ke liye best kya hai?',
  ])('"%s" grounded cooling answer in Roman Urdu', async (q) => {
    const out = await askBrain(q, STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Cooling Vest/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(RU);
  });
  it('heat + explicit price ask still answers price', async () => {
    const out = await askBrain('garmi ke liye cooling vest ki price kitni hai?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('residual 6: install steps never quote billing lines', () => {
  it('billing line is not a setup step', async () => {
    const out = await askBrain('website par lagana kaise hai?', SAAS_BILLING_KB, SAAS);
    expect(out.responseText).toMatch(/scan your website/i);
    expect(out.responseText).not.toMatch(/billed monthly|no setup fee/i);
    const unit = installSetupReply('website par lagana kaise hai?',
      { vertical: 'saas', trialDemo: true }, SAAS_BILLING_KB, 'roman-urdu');
    expect(unit).not.toMatch(/billed monthly|setup fee/i);
  });
});
