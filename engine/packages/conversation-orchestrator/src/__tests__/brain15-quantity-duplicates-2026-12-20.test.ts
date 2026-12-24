import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  buildQuantityAnswer, extractProductCards, isMultiItemTotalAsk,
} from '../advanced-sales';

/**
 * Brain15 — Batch A post-ship live regressions (2026-12-20 11:53
 * eval, live 561991f = Brain9-13; Brain14 was not in that merge):
 *  25 "how much for 3 cooling vests in total?" pass -> canned
 *     decline; 40 "do you offer a discount if I buy 5 vests?"
 *     partial -> canned decline; 61 bulk-10 RU and 73 mat+vest
 *     total RU still failing; 70 free-plan limit RU still failing
 *     (Brain14's planLimitReply never shipped).
 * Root causes, each reproduced before the fix:
 *  1. Duplicate same-product records under different base titles
 *     (Shopify SEO title, Whop title, thin SEO record) entered the
 *     pool with Brain9 dump priority. bindForQuantity arbitrated
 *     duplicates by the pack price for the EXACT asked quantity —
 *     no 3/5/10-pack is listed, so every base showed no pack and
 *     the total nulled. Quantity 2 and the 2-vest+mat bundle kept
 *     working only because a 2-pack exists.
 *  2. "do you offer a discount if I buy 5 vests?" named
 *     {you, offer, vest} in the product-name guard; two title hits
 *     were demanded and the bulk ask nulled.
 *  3. "aik cooling mat aur aik cooling vest..." — Roman Urdu
 *     "aik" was missing from the multi-item number words, so the
 *     ask never routed as a total and shipping swallowed it.
 *  4. Free-plan limit: planLimitReply (Brain14, unshipped) plus
 *     the identity-gated BurFlow supplement now carries the
 *     listed conversation limits, so a crawl that misses the
 *     pricing chunk still grounds the answer.
 * Generic / KB-driven, decline last, nothing invented: bulk
 * discount not listed = honest say-so at listed prices.
 */
const vestRec = (title: string) => [
  `[${title}] Product: ${title}`,
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: S / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
].join('\n');
const LIVE_KB = [
  vestRec('Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia'),
  vestRec('Pet Cooling Vest — Wet, Wring & Wear'),
  '[Dog Cooling Vest — WagBreeze Australia] Product: Dog Cooling Vest — WagBreeze Australia\nPrice: AUD 59.95\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Dog Cooling Vest Harness — Reflective] Product: Dog Cooling Vest Harness — Reflective\nPrice: AUD 59.95 - AUD 119.90\nVariant: Yellow / Single | Price: AUD 59.95\nVariant: Yellow / 2-Pack | Price: AUD 119.90',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

const GENERIC_KB = [
  '[Cotton Kurta Pakistan | Summer Collection | KurtaCo] Product: Cotton Kurta Pakistan | Summer Collection | KurtaCo\nPrice: PKR 2999 - PKR 5499\nVariant: M / Single | Price: PKR 2999\nVariant: M / 2-Pack | Price: PKR 5499',
  '[Premium Cotton Kurta — Summer] Product: Premium Cotton Kurta — Summer\nPrice: PKR 2999 - PKR 5499\nVariant: M / Single | Price: PKR 2999\nVariant: M / 2-Pack | Price: PKR 5499',
  '[Chiffon Dupatta] Product: Chiffon Dupatta\nPrice: PKR 1499\nVariant: Default | Price: PKR 1499',
  '[Shipping Policy] Shipping is free Pakistan-wide.',
].join('\n\n');
const GENERIC_PROFILE: any = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };

const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Lead capture\nAnalytics dashboard\nBook a demo\nREST API with API keys',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };

function ask(message: string, opts: { ranked?: string; dump?: string; profile?: any } = {}) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => opts.ranked ?? LIVE_KB,
    getBusinessKnowledge: () => opts.dump ?? LIVE_KB,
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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE,
  } as any) as Promise<any>;
}

describe('brain15-1: quantity totals over duplicate records (probes 25/40/61)', () => {
  it('probe 25 exact: how much for 3 cooling vests in total?', async () => {
    const out = await ask('how much for 3 cooling vests in total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/99\.95 \+ A\$59\.95 = A\$159\.90/);
    expect(out.responseText).not.toMatch(/119\.90|Harness/);
  });
  it('probe 40 exact: do you offer a discount if I buy 5 vests?', async () => {
    const out = await ask('do you offer a discount if I buy 5 vests?');
    expect(out.responseText).not.toMatch(CANNED);
    // 2 x 2-Pack + 1 single at listed prices; no bulk discount invented.
    expect(out.responseText).toMatch(/259\.85/);
    expect(out.responseText).toMatch(/no bulk discount is listed/i);
    expect(out.responseText).not.toMatch(/\d+\s*%\s*(bulk\s*)?(discount|off)/i);
  });
  it('probe 61 exact RU: 10 cooling vests bulk discount, total kitna?', async () => {
    const out = await ask('10 cooling vests loon to bulk discount milega? total kitna?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/499\.75/);
    expect(out.responseText).toMatch(/koi bulk discount listed nahi/i);
    expect(out.responseText).not.toMatch(/\d+\s*%\s*(bulk\s*)?(discount|off)/i);
  });
  it('generic tenant duplicates: 3 cotton kurtas total, bulk ask', async () => {
    const out = await ask('do you offer a discount if I buy 3 cotton kurtas?',
      { ranked: GENERIC_KB, dump: GENERIC_KB, profile: GENERIC_PROFILE });
    expect(out.responseText).not.toMatch(CANNED);
    // 2-Pack PKR 5499 + single PKR 2999.
    expect(out.responseText).toMatch(/8,?498/);
    expect(out.responseText).toMatch(/no bulk discount is listed/i);
  });
  it('distinct vest products: dono totals + clarify, pack-combo price (brain147)', () => {
    // Brain147 verified asal behaviour: bare-head ambiguity
    // dono totals + clarifying question deta hai (null nahi),
    // lekin cooling total 3 x single A$179.85 tha — listed
    // 2-Pack + single A$159.90 sahi total hai, galat/mehnga
    // total kabhi nahi.
    const kb = [
      vestRec('Dog Cooling Vest — Wet, Wring & Wear'),
      '[Reflective Dog Vest] Product: Reflective Dog Vest\nPrice: AUD 39.95',
    ].join('\n\n');
    const cards = extractProductCards(kb, 96);
    const out = buildQuantityAnswer('how much for 3 vests in total?', cards, 'en', [],
      { knowledge: kb });
    expect(out).toMatch(/159\.90/);
    expect(out).toMatch(/119\.85/);
    expect(out).not.toMatch(/179\.85/);
    expect(out).toMatch(/Which one did you mean/i);
  });
  it('duplicate bases with disagreeing pack prices stay ambiguous (null)', () => {
    const kb = [
      vestRec('Dog Cooling Vest — Wet, Wring & Wear'),
      '[Pet Cooling Vest — Wet, Wring & Wear] Product: Pet Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 89.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 89.95',
    ].join('\n\n');
    const cards = extractProductCards(kb, 96);
    expect(buildQuantityAnswer('how much for 3 cooling vests in total?', cards, 'en', [],
      { knowledge: kb })).toBeNull();
  });
  it('chip parity: single vest price still A$59.95, never the pack', async () => {
    const out = await ask('How much is the cooling vest?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
});

describe('brain15-2: multi-item total with aik + shipping (probe 73)', () => {
  it('probe 73 exact RU: aik mat aur aik vest, shipping mila ke', async () => {
    expect(isMultiItemTotalAsk(
      'aik cooling mat aur aik cooling vest dono loon to total kitna banega shipping mila ke?'))
      .toBe(true);
    const out = await ask(
      'aik cooling mat aur aik cooling vest dono loon to total kitna banega shipping mila ke?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/shipping free/i);
  });
  it('probe 26 regression: 2 vest aur 1 cooling mat total', async () => {
    const out = await ask('2 vest aur 1 cooling mat ka total kia hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/164\.90/);
  });
  it('English parity: one cooling mat and one cooling vest with shipping?', async () => {
    const out = await ask('one cooling mat and one cooling vest, total with shipping?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).toMatch(/shipping is listed as free/i);
  });
});

describe('brain15-3: free-plan message limit RU (probe 70)', () => {
  const probe = 'free plan mein mahine ke kitne messages milte hain? limit cross ho jaye to kia hota hai?';
  it('probe 70 exact on homepage KB', async () => {
    const out = await ask(probe, { ranked: HOME_KB, dump: HOME_KB, profile: SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/100 conversations/);
    expect(out.responseText).toMatch(/messages ki alag se koi limit listed nahi/i);
    expect(out.responseText).toMatch(/limit cross ho jaye to kya hota hai, ye yahan listed nahi/i);
    // Upgrade path quotes Starter's own limit, never Free's 100.
    expect(out.responseText).toMatch(/Starter plan \(\$29\/month\) mein mahine ki 3,000 conversations/);
  });
  it('crawl misses pricing chunk: supplement still grounds the limit', async () => {
    const thin = '[Features] Lead capture\nAnalytics dashboard\nBook a demo';
    const out = await ask(probe, { ranked: thin, dump: thin, profile: SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/100 conversations/);
    expect(out.responseText).toMatch(/3,000 conversations/);
  });
  it('customer SaaS tenant never hears BurFlow limits', async () => {
    const kb = '[Pricing] Basic $19/month\n50 conversations/mo\nGrowth $79/month\n5,000 conversations/mo';
    const out = await ask('basic plan mein mahine ke kitne messages milte hain?',
      { ranked: kb, dump: kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/50 conversations/);
    expect(out.responseText).not.toMatch(/100 conversations|3,000/);
  });
});
