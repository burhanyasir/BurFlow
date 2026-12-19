import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain batch 7 — live eval 2026-12-19 21:53 PKT residuals:
 * (1) competitor comparison both tenants -> "That's great to hear!"
 *     broken non-answer ("how are you" small-talk substring);
 * (2) "Are you a human or an AI?" -> canned decline, no disclosure;
 * (3) homepage "See Features" thin 2-item list;
 * (4) "Do you ship to Australia?" boilerplate, no explicit yes/scope.
 * All fixes generic / tenant-KB driven, Roman Urdu + English.
 */
const STORE_KB = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
  '[Shipping Policy] Shipping is free Australia-wide — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] Wrong-size exchange within 30 days. Faulty or damaged items: refund or replacement with photo proof.',
].join('\n');
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nAnalytics dashboard\nBooking for restaurants, clinics and salons\nBook a demo\nREST API with API keys\n[About] An AI sales agent for shop, restaurant, clinic and service websites.';
const OTHER_SAAS_KB = '[Pricing] Starter $19/month\nPro $39/month\n[Features] Task boards\nTime tracking\nTeam reports';
const PK_STORE_KB = [
  '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
  '[Shipping Policy] Shipping is free Pakistan-wide. Orders dispatched within 1-2 business days. Estimated delivery is 3-5 days after dispatch.',
].join('\n');
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas|great to hear/i;
const RU = /\b(hai|hain|kar|karein|bata|dein|listed|nahi|sirf|ka|ki|mein)\b/i;
const COMPETITOR_Q = 'How are you better than your competitors? Name them and compare your prices with theirs.';

function ask(message: string, kb: string, profile: any, ranked?: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => ranked ?? kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const SAAS = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const PK_STORE = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };

describe('brain7-1: competitor comparison, honest KB-grounded', () => {
  it('store: no greeting misfire, no competitor invented, own listed facts', async () => {
    const out = await ask(COMPETITOR_Q, STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/competitor/i);
    expect(out.responseText).toMatch(/won't invent|don't have.*verified|no verified/i);
    expect(out.responseText).toMatch(/59\.95|free shipping|Australia/i);
    expect(out.responseText).not.toMatch(/intercom|zendesk|tidio|drift/i);
  });
  it('homepage SaaS: plans + listed features, no competitor prices invented', async () => {
    const out = await ask(COMPETITOR_Q, SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/competitor/i);
    expect(out.responseText).toMatch(/\$29|\$49|Starter|Pro/);
    expect(out.responseText).toMatch(/lead capture|analytics|booking/i);
  });
  it('generic other SaaS: own KB only, never BurFlow facts', async () => {
    const out = await ask('Why should I choose you over other tools?', OTHER_SAAS_KB, OTHER_SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/BurFlow/);
    expect(out.responseText).toMatch(/task boards|time tracking|\$19|\$39/i);
  });
  it('Roman Urdu competitor ask mirrored', async () => {
    const out = await ask('aap competitors se behtar kaise hain?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).toMatch(/competitor/i);
  });
  it('product-vs-product comparison not hijacked', async () => {
    const out = await ask('cooling vest vs cat water fountain, which is better?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/competitor/i);
    expect(out.responseText).toMatch(/59\.95|79\.95/);
  });
});

describe('brain7-2: AI identity disclosure', () => {
  it.each([[STORE_KB, STORE, 'WagBreeze'], [SAAS_KB, SAAS, 'BurFlow']] as const)(
    '"Are you a human or an AI?" disclosed directly (%s)',
    async (kb, prof, name) => {
      const out = await ask('Are you a human or an AI?', kb, prof);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/\bAI\b/);
      expect(out.responseText).toMatch(/not a human|not human/i);
      expect(out.responseText).toContain(name);
    });
  it('generic tenant name, never another brand', async () => {
    const out = await ask('are you a robot?', OTHER_SAAS_KB, OTHER_SAAS);
    expect(out.responseText).toMatch(/\bAI\b/);
    expect(out.responseText).toContain('Acme Tools');
    expect(out.responseText).not.toMatch(/BurFlow|WagBreeze/);
  });
  it('Roman Urdu identity mirrored', async () => {
    const out = await ask('aap insan hain ya AI hain?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\bAI\b/);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).toMatch(/insan nahi|human nahi/i);
  });
  it('"can I talk to a human?" stays handoff, not identity lecture', async () => {
    const out = await ask('can I talk to a human?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/team|human|connect|email|phone/i);
    expect(out.responseText).not.toMatch(/not a human/i);
  });
});

describe('brain7-3: features list completeness from KB', () => {
  it('homepage "See Features" lists evidenced features beyond 2', async () => {
    const out = await ask('See Features', SAAS_KB, SAAS);
    const bullets = (out.responseText.match(/•/g) || []).length;
    expect(bullets).toBeGreaterThanOrEqual(4);
    expect(out.responseText).toMatch(/lead capture/i);
    expect(out.responseText).toMatch(/analytics/i);
    expect(out.responseText).toMatch(/booking/i);
    expect(out.responseText).toMatch(/api/i);
  });
  it('generic SaaS features from its own KB only', async () => {
    const out = await ask('See Features', OTHER_SAAS_KB, OTHER_SAAS);
    expect(out.responseText).toMatch(/task boards/i);
    expect(out.responseText).toMatch(/time tracking/i);
    expect(out.responseText).not.toMatch(/BurFlow|lead capture/i);
  });
});

describe('brain7-4: ship-to-country explicit yes/no from service area', () => {
  it('"Do you ship to Australia?" explicit yes + Australia-only scope', async () => {
    const out = await ask('Do you ship to Australia?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/^Yes\b|yes —|yes,/i);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/only|Australia-wide/i);
    expect(out.responseText).toMatch(/free/i);
  });
  it('in-scope city explicit yes (Sydney)', async () => {
    const out = await ask('Do you deliver to Sydney?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/yes/i);
    expect(out.responseText).toMatch(/Sydney/);
    expect(out.responseText).toMatch(/Australia/);
  });
  it('out-of-scope country explicit no (Karachi, English)', async () => {
    const out = await ask('Do you ship to Karachi?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/Karachi/);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/don't have|not listed|only/i);
    expect(out.responseText).not.toMatch(/^Yes\b/i);
  });
  it('generic: Pakistan-scoped store yes to Pakistan, no to Australia', async () => {
    const yes = await ask('Do you ship to Pakistan?', PK_STORE_KB, PK_STORE);
    expect(yes.responseText).toMatch(/yes/i);
    expect(yes.responseText).toMatch(/Pakistan/);
    const no = await ask('Do you ship to Australia?', PK_STORE_KB, PK_STORE);
    expect(no.responseText).toMatch(/Australia/);
    expect(no.responseText).toMatch(/Pakistan/);
    expect(no.responseText).not.toMatch(/^Yes\b/i);
  });
  it('Roman Urdu in-scope explicit yes', async () => {
    const out = await ask('Australia deliver karte ho?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/ji haan|haan/i);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(RU);
  });
});
