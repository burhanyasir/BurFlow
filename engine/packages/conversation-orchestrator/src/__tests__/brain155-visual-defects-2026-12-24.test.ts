import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { extractProductCards } from '../advanced-sales';

/**
 * Brain155 — VM visual test defects 2026-12-24 18:14 PKT (live
 * PR #217 a1368a2), reproduce-first:
 *  1. Homepage widget typed confidential+Pro showed unavailable
 *     bubble (API answered fine in ~11-13s; widget paths that set
 *     the unavailable copy without a Try again button are covered
 *     in the widget package test).
 *  2. Arabic "ما سعر خطة برو؟" answered in English.
 *  3. Collect+sell: "how do you sell for me" got no direct
 *     sell-for-me substance (misread as selling personal data;
 *     standalone canned-declined).
 *  4. WagBreeze product card showed stale crawl "Out of stock"
 *     beside a selling answer.
 * Generic core, own-tenant KB only, nothing invented.
 */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
  '[How it sells] The agent answers visitor questions from your own website knowledge, recommends the right listed product or plan, handles price and shipping objections, captures visitor details as a lead when they are ready, and can book a demo or appointment for your team.',
  '[Privacy] What data we collect: we collect account data (name, email address, company name, website URL) provided at registration. How data is used: conversation and lead data are used to deliver replies, show the workspace owner their conversations, leads, and analytics, and operate the service. We do not train models on customer data, and we do not sell personal data.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const ARABIC = /[\u0600-\u06FF]/;

function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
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

describe('brain155-1: confidential+Pro exact visual probe', () => {
  it('no-train/no-sell substance + Pro $49, no unavailable', async () => {
    const out = await ask('Is my data confidential and what does Pro cost?');
    console.log('CONF:', out.responseText);
    expect(out.responseText).toMatch(/do not train/i);
    expect(out.responseText).toMatch(/do not sell personal data/i);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain155-2: Arabic question gets Arabic reply', () => {
  it('exact visual probe: ما سعر خطة برو؟', async () => {
    const out = await ask('ما سعر خطة برو؟');
    console.log('AR-PRO:', out.responseText);
    expect(out.responseText).toMatch(ARABIC);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/Here are the plans/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh Arabic: ما هي خطط الأسعار؟', async () => {
    const out = await ask('ما هي خطط الأسعار؟');
    console.log('AR-PLANS:', out.responseText);
    expect(out.responseText).toMatch(ARABIC);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/Here are the plans/);
  });
  it('guard: English pricing ask stays English', async () => {
    const out = await ask('What are your pricing plans?');
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(ARABIC);
  });
});

describe('brain155-3: sell-for-me substance, not data-sale misread', () => {
  it('standalone: How do you sell for me?', async () => {
    const out = await ask('How do you sell for me?');
    console.log('SELL-ME:', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/answers visitor|recommends|lead|book/i);
    expect(out.responseText).not.toMatch(/do not sell personal data/i);
  });
  it('compound: What data do you collect and how do you sell for me?', async () => {
    const out = await ask('What data do you collect and how do you sell for me?');
    console.log('COLLECT-SELL-ME:', out.responseText);
    expect(out.responseText).toMatch(/collect account data/i);
    expect(out.responseText).toMatch(/answers visitor|recommends|lead|book/i);
    expect(out.responseText).not.toMatch(/Selling or sharing personal data/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard: do you sell my data still gets no-sell line', async () => {
    const out = await ask('What personal data do you collect from me and do you sell it?');
    console.log('SELL-DATA:', out.responseText);
    expect(out.responseText).toMatch(/do not sell personal data/i);
  });
  it('fresh RU: mere liye bechta kaise hai ye agent?', async () => {
    const out = await ask('ye agent mere liye bechta kaise hai?');
    console.log('SELL-RU:', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/visitor|lead|book|recommend/i);
  });
});

describe('brain155-4: stale crawl availability never rides the card', () => {
  it('Availability: Out of stock variant record -> card has no availability', () => {
    const kb = [
      '[Dog Cooling Vest] Product: Dog Cooling Vest Australia | Price: AUD 59.95 | Availability: Out of stock | URL: https://wagbreeze.store/products/dog-cooling-vest',
      '[Dog Cooling Vest] Product: Dog Cooling Vest Australia | Variant: M | Price: AUD 59.95 | Availability: In stock',
    ].join('\n');
    const cards = extractProductCards(kb, 96);
    console.log('CARDS:', JSON.stringify(cards));
    expect(cards.length).toBeGreaterThan(0);
    for (const c of cards) expect(c.availability).toBeUndefined();
  });
});
