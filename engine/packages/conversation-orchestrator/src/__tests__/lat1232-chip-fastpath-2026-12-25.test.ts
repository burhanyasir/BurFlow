import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Lat1232 (Team 3, 2026-12-25 12:32 PKT, from 11:45 live probe):
 * starter chips median 8.80s / max 12.27s vs typed median 1.17s.
 * Local profile (live base 08c7db76): chip wording is NOT missing
 * deterministic composers — it reaches them only after the full
 * chain, which calls getBusinessKnowledge 85-106 times per turn
 * and re-scans the dump in ~100 composers (66KB KB: chips
 * 322-1578ms CPU locally, event-loop lag max 13598ms live).
 * Typed ES/typo price asks take the brain164 early intercept:
 * dumpCalls=1, 1-9ms. Class fix (different-method class 2,
 * chip=typed one intent pipeline): a pure single-intent canonical
 * ask (starter-chip shape, first turn) goes through the SAME
 * early deterministic composers the chain would eventually use,
 * with the dump fetched once. Compound / quantity / currency /
 * negation / ambiguous / mid-conversation turns keep the full
 * chain exactly as before.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nSizes listed are XS, S, M, L, XL. Confirm the size at checkout.',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days, estimated delivery 7-17 days after dispatch. Tracking is provided once dispatched. Wrong-size exchange within 30 days of delivery, return postage paid by customer, replacement free.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nWebsite scan that learns your offer\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nFree plan to start',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
async function ask(message: string, kb = STORE_KB, profile: any = STORE, turns: any[] = []) {
  let dumpCalls = 0;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => { dumpCalls++; return kb; },
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return { out, dumpCalls };
}

describe('lat1232 canonical chip asks take the early deterministic path', () => {
  it('store price chip: A$59.95, dump fetched once-ish', async () => {
    const { out, dumpCalls } = await ask('How much is the cooling vest?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(dumpCalls).toBeLessThanOrEqual(3);
  });
  it('store shipping chip: Australia + free, dump once-ish', async () => {
    const { out, dumpCalls } = await ask('Do you ship to Australia?');
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/free/i);
    expect(dumpCalls).toBeLessThanOrEqual(3);
  });
  it('store size chip: sizes + measure ask, dump once-ish', async () => {
    const { out, dumpCalls } = await ask('What size for my dog?');
    expect(out.responseText).toMatch(/XS/);
    expect(dumpCalls).toBeLessThanOrEqual(3);
  });
  it('saas plans chip: all four prices, dump once-ish', async () => {
    const { out, dumpCalls } = await ask('What are your pricing plans?', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$0/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/\$99/);
    expect(dumpCalls).toBeLessThanOrEqual(3);
  });
  it('saas View Pricing chip: same plans, dump once-ish', async () => {
    const { out, dumpCalls } = await ask('View Pricing', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$49/);
    expect(dumpCalls).toBeLessThanOrEqual(3);
  });
  it('saas See Features chip: evidenced features, dump once-ish', async () => {
    const { out, dumpCalls } = await ask('See Features', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/widget|knowledge/i);
    expect(dumpCalls).toBeLessThanOrEqual(3);
  });
  it('typed same wording = same fast path (parity)', async () => {
    const { out, dumpCalls } = await ask('how much is the cooling vest');
    expect(out.responseText).toMatch(/59\.95/);
    expect(dumpCalls).toBeLessThanOrEqual(3);
  });
});

describe('lat1232 guards: non-canonical turns keep the full chain', () => {
  it('ambiguous hammock price still lists both, never silent single', async () => {
    const { out } = await ask('How much is the hammock?');
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('compound price+shipping still answers both halves', async () => {
    const { out } = await ask('How much is the cooling vest, and do you ship to Australia?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/Australia/);
  });
  it('quantity ask still totals, not single price only', async () => {
    const { out } = await ask('How much is two cooling vests?');
    expect(out.responseText).toMatch(/99\.95|119\.90/);
  });
  it('currency conversion ask keeps honest no-conversion', async () => {
    const { out } = await ask('How much is the cooling vest in US dollars?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/not listed|will not guess|conversion/i);
  });
  it('unlisted shipping country never gets a yes', async () => {
    const { out } = await ask('Do you ship to Pakistan?');
    expect(out.responseText).not.toMatch(/^Yes/i);
    expect(out.responseText).toMatch(/Australia|not listed|only/i);
  });
  it('mid-conversation size ask keeps context path (no early intercept)', async () => {
    const { dumpCalls } = await ask('What size for my dog?', STORE_KB, STORE,
      [{ message: 'Tell me about the XL Pet Cooling Mat', response: 'The XL Pet Cooling Mat is A$64.95.' }]);
    expect(dumpCalls).toBeGreaterThan(3);
  });
});
