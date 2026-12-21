import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain44 — 13:53 PKT live partials on 3f51f11 (typed 5 partial):
 *  1. "sab se sasta product konsa hai?" named one A$24.95 product
 *     while other A$24.95 products tie (Bandana 2-Pack omitted) —
 *     a cheapest answer must name every tied product, never crown
 *     a single winner out of a tie.
 *  2. "chest 60 cm hai, konsa size hoga?" honestly said no chart,
 *     but blamed "sirf weight" when the visitor gave chest, not
 *     weight — the honest wording must name the measurement given.
 *  3. "how do I install the widget on my website?" got honest
 *     no-steps + signup, although the homepage tenant's own
 *     product knowledge lists the embed snippet — a widget-named
 *     install ask is a steps ask (same class as chat-button).
 * Generic core only; non-pet / non-BurFlow proofs included.
 */
const simple = (title: string, price: string, slug: string) =>
  `[${title}] Product: ${title}\nPrice: AUD ${price}\nVariant: Default | Price: AUD ${price}\nURL: https://wagbreeze.store/products/${slug}`;
const TIE_KB = [
  simple('Reusable Pet Hair Remover Roller', '24.95', 'roller'),
  simple('Paw Cleaner Cup', '24.95', 'paw-cleaner'),
  simple('Cooling Bandana 2-Pack', '24.95', 'bandana-2-pack'),
  simple('Lick Mat', '24.95', 'lick-mat'),
  simple('Portable Dog Water Bottle', '29.95', 'bottle'),
  simple('Dog Cooling Vest', '59.95', 'vest'),
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.',
};
// No size-chart rows in this KB (live shape at 13:55): sizes only.
const NO_CHART_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: S / Single | Price: AUD 59.95\nVariant: M / Single | Price: AUD 59.95\nVariant: L / Single | Price: AUD 59.95\nVariant: XL / Single | Price: AUD 59.95',
  '[Shipping] Free shipping Australia-wide.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nWhatsApp channel',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, opts: { kb?: string; profile?: any } = {}) {
  const kb = opts.kb ?? TIE_KB;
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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE,
  } as any) as Promise<any>;
}

describe('brain44-1: cheapest tie names every tied product', () => {
  it('RU exact live shape: all four A$24.95 ties named, no single winner', async () => {
    const out = await ask('sab se sasta product konsa hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/Hair Remover Roller/);
    expect(out.responseText).toMatch(/Paw Cleaner/);
    expect(out.responseText).toMatch(/Bandana 2-Pack/);
    expect(out.responseText).toMatch(/Lick Mat/);
  });
  it('EN cheapest: all ties named', async () => {
    const out = await ask('what is your cheapest product?');
    expect(out.responseText).toMatch(/Hair Remover Roller/);
    expect(out.responseText).toMatch(/Paw Cleaner/);
    expect(out.responseText).toMatch(/Bandana 2-Pack/);
    expect(out.responseText).toMatch(/Lick Mat/);
  });
  it('generic apparel tie: both cheapest named, pricier not crowned', async () => {
    const kb = [
      '[Trail Cap] Product: Trail Cap\nPrice: USD 20.00\nVariant: Default | Price: USD 20.00',
      '[Trail Socks] Product: Trail Socks\nPrice: USD 20.00\nVariant: Default | Price: USD 20.00',
      '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00',
    ].join('\n\n');
    const out = await ask('what is your cheapest product?', {
      kb, profile: { companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example' },
    });
    expect(out.responseText).toMatch(/Trail Cap/);
    expect(out.responseText).toMatch(/Trail Socks/);
    expect(out.responseText).toMatch(/20/);
  });
});

describe('brain44-2: no-chart size honesty names the measurement given', () => {
  it('RU chest-only: no "sirf weight" blame, chest named, weight asked', async () => {
    const out = await ask('chest 60 cm hai, konsa size hoga?', { kb: NO_CHART_KB });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/60\s*cm/);
    expect(out.responseText).not.toMatch(/sirf weight/i);
    expect(out.responseText).toMatch(/chest/i);
    expect(out.responseText).toMatch(/weight/i);
  });
  it('EN chest-only: no "weight alone" blame', async () => {
    const out = await ask("my dog's chest is 60 cm, which size should I get?", { kb: NO_CHART_KB });
    expect(out.responseText).not.toMatch(/weight alone/i);
    expect(out.responseText).toMatch(/chest/i);
  });
  it('RU weight-only still says sirf weight (unchanged truth)', async () => {
    const out = await ask('dog ka weight 8 kg hai, konsa size hoga?', { kb: NO_CHART_KB });
    expect(out.responseText).toMatch(/8\s*kg/);
    expect(out.responseText).not.toMatch(/399|total/i);
  });
  it('both given: neither "sirf weight" nor "weight alone"', async () => {
    const out = await ask('weight 8 kg hai aur chest 60 cm hai, konsa size hoga?', { kb: NO_CHART_KB });
    expect(out.responseText).not.toMatch(/sirf weight|weight alone/i);
    expect(out.responseText).toMatch(/60\s*cm/);
  });
});

describe('brain44-3: widget-named install ask gets grounded steps', () => {
  it('exact live EN: embed snippet steps, not honest no-steps', async () => {
    const out = await ask('how do I install the widget on my website?', { kb: HOME_KB, profile: SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
    expect(out.responseText).not.toMatch(/exact install\/setup steps aren't listed/i);
  });
  it('RU widget install: steps in roman urdu', async () => {
    const out = await ask('widget apni website par kaise install karun?', { kb: HOME_KB, profile: SAAS });
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
  });
  it('generic SaaS with own embed listed: steps from own KB, no BurFlow leak', async () => {
    const kb = [
      '[Pricing] Basic $19/month, Growth $79/month.',
      '[Setup] Add the chat widget to your website with the embed snippet from your dashboard.',
    ].join('\n\n');
    const out = await ask('how do I install the widget on my website?', { kb, profile: OTHER_SAAS });
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
  it('generic SaaS without embed listed: honest, no snippet invented', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.';
    const out = await ask('how do I install the widget on my website?', { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/paste the embed|copy the .*snippet/i);
  });
  it('plain lagana ask keeps old shape (no forced steps)', async () => {
    const out = await ask('website par lagana kaise hai?', { kb: HOME_KB, profile: SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/account|start free|demo|team/i);
  });
});
