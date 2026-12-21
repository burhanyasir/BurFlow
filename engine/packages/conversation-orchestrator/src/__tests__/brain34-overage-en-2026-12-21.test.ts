import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain34 — overage EN residual from live Brain31/32 retest
 * (01271a3): "what happens if I go over my chat limit?" got the
 * generic decline while the RU twin answered with listed limits +
 * honest no-overage-rule. Core fix in planLimitReply's unnamed-plan
 * branch: a limit-crossing consequence ask (EN or RU, any
 * plan-selling tenant) quotes a listed overage/crossing rule when
 * the tenant KB states one, else lists that tenant's own plan
 * limits and says the overage rule is not listed — never invented
 * stop/charge, never another tenant's numbers.
 */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month, 5 team members, 5 knowledge bases, email support), Pro $49/month (10,000 conversations/month, 20 team members, 20 knowledge bases, priority support, advanced analytics), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nMulti-tenant workspaces\nWhatsApp channel\nFree plan to start',
  '[About] BurFlow is an autonomous AI sales agent for business websites.',
  '[Demo] Book a demo to see BurFlow on your own website.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };

// A different plan-selling tenant: own names/limits, listed overage.
const OTHER_KB = [
  '[Pricing] Basic $10/month (500 conversations/month), Growth $40/month (5,000 conversations/month). Extra conversations beyond the limit are charged at $0.20 per conversation.',
  '[Features] Helpdesk automation\nAnalytics and reporting',
].join('\n\n');
const OTHER: any = { companyName: 'HelpDeskly', domain: 'helpdeskly.example', businessType: 'SaaS' };

// Same shape, no overage rule listed.
const OTHER_NO_OVERAGE_KB = OTHER_KB.replace(
  ' Extra conversations beyond the limit are charged at $0.20 per conversation.', '');

// Store tenant (ordering vertical): must never answer SaaS overage.
const STORE_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95',
  '[Shipping policy] We ship within Australia. Shipping is free.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce', description: 'Pet summer essentials.',
};

function ask(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}
const home = (m: string) => ask(m, HOME_KB, SAAS);
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

describe('brain34 overage EN (live residual) + RU parity', () => {
  it('exact live EN: go over my chat limit', async () => {
    const out = await home('what happens if I go over my chat limit?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).toMatch(/100|3,000|10,000|25,000/);
    expect(out.responseText).not.toMatch(/will stop|pauses|extra charge of \$/i);
  });
  it('exact live RU twin still answers', async () => {
    const out = await home('agar conversations limit se zyada ho jayein to kya hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/100|3,000|10,000|25,000/);
  });
  it.each([
    'What if I exceed my monthly conversation allowance?',
    'do chats stop when I hit the limit?',
    'will I be charged extra if I use more than my plan messages?',
    'what happens when my conversations run out?',
    'if I cross the limit, does the agent pause?',
  ])('EN paraphrase: %s', async (q) => {
    const out = await home(q);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed/i);
  });
});

describe('brain34 overage generic per-tenant (no BurFlow hack)', () => {
  it('listed overage rate is quoted from that tenant KB only', async () => {
    const out = await ask('what happens if I go over my chat limit?', OTHER_KB, OTHER);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/0\.20/);
    expect(out.responseText).not.toMatch(/3,000|10,000|Starter|Advanced/);
  });
  it('no listed overage: that tenant limits + honest not-listed', async () => {
    const out = await ask('what happens if I go over my chat limit?', OTHER_NO_OVERAGE_KB, OTHER);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).toMatch(/500|5,000/);
    expect(out.responseText).not.toMatch(/0\.20|3,000|Starter/);
  });
  it('store vertical does not leak SaaS plan/overage wording', async () => {
    const out = await ask('what happens if I go over my chat limit?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/listed limits|Starter|conversations\/month|overage rate/i);
  });
});

describe('brain34 chip/typed parity (local, both tenants)', () => {
  it('home chips', async () => {
    expect((await home('What are your pricing plans?')).responseText).toMatch(/Advanced \$99/);
    expect((await home('View Pricing')).responseText).toMatch(/Starter \$29/);
    expect((await home('See Features')).responseText).toMatch(/Verified answers|Analytics/);
    // 'Watch Demo' chip is served by the chat-route booking form
    // live (chip6 in the 01271a3 probe), not the brain unit; typed
    // demo ask is the brain-level parity check here.
    expect((await home('how do I book a demo?')).responseText).toMatch(/demo/i);
  });
  it('store chips + typed neighbours', async () => {
    expect((await ask('How much is the cooling vest?', STORE_KB, STORE)).responseText).toMatch(/59\.95/);
    expect((await ask('Do you ship to Australia?', STORE_KB, STORE)).responseText).toMatch(/Australia/);
    expect((await home('pricing kya hai?')).responseText).toMatch(/Advanced \$99/);
    expect((await home('kal Sydney mein barish hogi kya?')).responseText).toMatch(CANNED);
  });
});
