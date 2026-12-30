import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { efficacyAskOf } from '../advanced-sales';

/** Brain2253 — residual from brain2153 (work-in-language):
 * "work on/for/with <platform|audience|device|accessory>" is
 * compatibility, never efficacy proof. On 33e22c80 the shared
 * typed facet efficacyAskOf claimed every does/will/would-it-
 * work shape, so "does it work on WordPress?" appended "Proof
 * or a percentage for how effective it is is not listed…"
 * after the correct embed answer, and "does it work with
 * Google Calendar/Stripe/Zapier?", "does it work for
 * dentists/restaurants?", "does it work on mobile?" and the
 * Roman Urdu shapes ("WordPress par kaam karega?", "dentists
 * ke liye kaam karega?", "WhatsApp ke saath kaam karega?")
 * answered with the proof decline alone. Condition/gerund
 * complements ("work in extreme heat", "work for cooling my
 * dog", "work for heatstroke", "garmi ke liye kaam karega")
 * and a genuine efficacy half beside a compatibility half
 * keep the proof facet. */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nVisitor behaviour tracking\nIntegrations and API access\nWhatsApp channel',
].join('\n\n');
const STORE_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nHelps keep dogs cool in summer heat. Wet, wring and wear.',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'pet summer essentials' };
function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const PROOF_DECLINE = /proof or a percentage|how effective it is is not listed|efficacy/i;
const CANNED = /don't have that in the details|temporarily unavailable/i;

describe('brain2253 work on/for/with is compatibility, not efficacy', () => {
  it('typed facet: compatibility shapes are not efficacy', () => {
    for (const q of [
      'does it work on WordPress?',
      'will it work on Shopify?',
      'does it work with WhatsApp?',
      'does it work with Google Calendar?',
      'does it work with Stripe?',
      'does it work for dentists?',
      'does it work for restaurants?',
      'will it work for my small business?',
      'does it work on mobile?',
      'does it work on iPhone?',
      'would it work for a team of five?',
      'does it work for a French bulldog?',
      'will it work on a cat?',
      'does it work with a harness?',
      'ye WordPress par kaam karega?',
      'ye dentists ke liye kaam karega?',
      'WhatsApp ke saath kaam karega?',
      'mere dog ke liye kaam karega?',
    ]) expect(efficacyAskOf(q), q).toBeNull();
  });
  it('WordPress/Shopify: embed answer, no proof decline appended', async () => {
    for (const q of ['does it work on WordPress?', 'will it work on Shopify?']) {
      const out = await ask(q);
      console.log(q, '=>', out.responseText);
      expect(out.responseText).toMatch(/embed/i);
      expect(out.responseText).not.toMatch(PROOF_DECLINE);
    }
  });
  it('WhatsApp: channel answer, no proof decline', async () => {
    const out = await ask('does it work with WhatsApp?');
    console.log('WA =>', out.responseText);
    expect(out.responseText).toMatch(/WhatsApp/);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
  });
  it('named tools: honest native-integration answer, not proof-only', async () => {
    for (const name of ['Google Calendar', 'Stripe', 'Zapier']) {
      const out = await ask(`does it work with ${name}?`);
      console.log(name, '=>', out.responseText);
      expect(out.responseText).toMatch(new RegExp(name));
      expect(out.responseText).toMatch(/not listed/i);
      expect(out.responseText).not.toMatch(PROOF_DECLINE);
    }
  });
  it('audience/device: no proof decline, no canned decline', async () => {
    for (const q of [
      'does it work for dentists?',
      'does it work for restaurants?',
      'will it work for my small business?',
      'does it work on mobile?',
    ]) {
      const out = await ask(q);
      console.log(q, '=>', out.responseText);
      expect(out.responseText).not.toMatch(PROOF_DECLINE);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText.length).toBeGreaterThan(20);
    }
  });
  it('RU compatibility: WordPress par / dentists ke liye / WhatsApp ke saath', async () => {
    const wp = await ask('ye WordPress par kaam karega?');
    console.log('RU-WP =>', wp.responseText);
    expect(wp.responseText).toMatch(/WordPress/);
    expect(wp.responseText).not.toMatch(PROOF_DECLINE);
    for (const q of ['ye dentists ke liye kaam karega?', 'WhatsApp ke saath kaam karega?']) {
      const out = await ask(q);
      console.log(q, '=>', out.responseText);
      expect(out.responseText).not.toMatch(PROOF_DECLINE);
      expect(out.responseText).not.toMatch(CANNED);
    }
  });
  it('store tenant suitability: no efficacy proof decline, no price leak forced', async () => {
    for (const q of [
      'does it work for a French bulldog?',
      'will it work on a cat?',
      'does it work with a harness?',
    ]) {
      const out = await ask(q, STORE_KB, STORE);
      console.log(q, '=>', out.responseText);
      expect(out.responseText).not.toMatch(PROOF_DECLINE);
      expect(out.responseText).not.toMatch(CANNED);
    }
  });
  it('generic SaaS tenant: own KB only, no BurFlow leak, no proof decline', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.\n[Setup] Embed the widget on your website with a snippet.';
    const out = await ask('does it work on WordPress?', kb, OTHER_SAAS);
    console.log('OTHER =>', out.responseText);
    expect(out.responseText).toMatch(/WordPress/);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
    expect(out.responseText).not.toMatch(/Webflow|BurFlow|\$49/);
  });
});

describe('brain2253 listed compatibility evidence is quoted', () => {
  it('SaaS tenant listing dentists: quoted, no not-listed honest', async () => {
    const kb = `${HOME_KB}\n\n[Industries] Dentists use it to answer patient questions and capture appointment requests from their website.`;
    const out = await ask('does it work for dentists?', kb);
    console.log('EV1 =>', out.responseText);
    expect(out.responseText).toMatch(/answer patient questions/i);
    expect(out.responseText).not.toMatch(/dedicated setup.*not listed/i);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
  });
  it('store listing harness use: quoted, no suitability honest', async () => {
    const kb = `${STORE_KB}\n\n[Fit] The vest can be worn with a harness over the top.`;
    const out = await ask('does it work with a harness?', kb, STORE);
    console.log('EV2 =>', out.responseText);
    expect(out.responseText).toMatch(/harness over the top/i);
    expect(out.responseText).not.toMatch(/suitability.*not listed/i);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
  });
});

describe('brain2253 genuine efficacy guards keep proof facet', () => {
  it('typed facet: condition/gerund/medical complements stay proof', () => {
    for (const q of [
      'does it work?',
      'does it actually work?',
      'will it work in extreme heat?',
      'does it work for cooling my dog?',
      'does it work for heatstroke?',
      'does it work with wetting it first?',
      'will it work for my dog in summer?',
      'garmi ke liye kaam karega?',
      'vest garmi mein kaam karega?',
      'does it actually work, and does it work on WordPress?',
      'how effective is it, any proof?',
    ]) expect(efficacyAskOf(q), q).toBe('proof');
  });
  it('store: does it actually work? keeps honest proof answer', async () => {
    const out = await ask('does it actually work?', STORE_KB, STORE);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|will not guess|helps/i);
  });
  it('store: will it work in extreme heat? keeps efficacy answer', async () => {
    const out = await ask('will it work in extreme heat?', STORE_KB, STORE);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/effective|efficacy|not listed|will not guess|helps/i);
  });
});
