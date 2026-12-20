import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain19 — Brain18+bgjobs ship live retest residuals
 * (2026-12-20 15:44-15:48 PKT, commit 0efa234): "who are you?"
 * canned decline both tenants, install EN decline + RU no steps,
 * wash care misbound live ("wet food... rinse the cup" as vest
 * care — Brain18 binding did not fire on live-shaped headings),
 * &amp; entity in two-vests title, "ok" fresh greeting not ack,
 * vest 2-pack+Sydney garbled echo + shipping half missing,
 * Sydney typo-RU days half missing, restaurant capability not
 * affirmed. Live-shaped KB first; generic for every tenant from
 * its own KB/config, honest not-listed, zero invented facts.
 */
const vestRec = (title: string, sizes: string[]) => [
  `[${title}] Product: ${title}`,
  'Price: AUD 59.95 - AUD 99.95',
  ...sizes.map((s) => `Variant: ${s} / Single | Price: AUD 59.95 | Availability: In stock`),
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
].join('\n');
const simple = (title: string, price: string, slug: string, variants: string[] = ['Default']) =>
  `[${title}] Product: ${title}\nPrice: AUD ${price}\n${variants.map((v) => `Variant: ${v} | Price: AUD ${price}`).join('\n')}\nURL: https://wagbreeze-au.myshopify.com/products/${slug}`;
const WAG_KB = [
  simple('Dog Splash Sprinkler Pad', '49.95', 'splash-pad'),
  simple('Cat Water Fountain', '79.95', 'cat-fountain'),
  simple('Paw Cleaner Cup', '24.95', 'paw-cleaner', ['Small', 'Large', 'XL']),
  vestRec('Dog Cooling Vest — Wet, Wring & Wear', ['XS', 'S']),
  // SEO duplicate with HTML entity, as crawled live.
  vestRec('Dog Cooling Vest Australia | Wet, Wring &amp; Wear | WagBreeze — WagBreeze Australia',
    ['XS', 'S', 'M', 'L', 'XL']),
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: XL | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
  // Live-shaped care chunks: crawled page headings carry the
  // site suffix ("— WagBreeze Australia"), which Brain18's
  // heading binding mistook for the asked product.
  '[Lick Mat + Slow Feeder Bundle — WagBreeze Australia] Lick Mat + Slow Feeder Bundle A$34.95. Wash after each use, especially with wet food. Free shipping — no shipping charge at checkout.',
  '[Paw Cleaner Cup — WagBreeze Australia] Paw Cleaner Cup A$24.95. Empty and rinse the cup after each use.',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Once your order is dispatched, tracking is provided so you can follow its progress.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nLead capture\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const KURTA: any = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, opts: { kb?: string; profile?: any; turns?: any[] } = {}) {
  const kb = opts.kb ?? HOME_KB;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: opts.turns ?? [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? SAAS,
  } as any) as Promise<any>;
}
const wag = (message: string, opts: { turns?: any[] } = {}) =>
  ask(message, { kb: WAG_KB, profile: STORE, turns: opts.turns });

describe('brain19-1: who are you identity, both tenants', () => {
  it('store exact live: identity from tenant config, no canned decline', async () => {
    const out = await wag('who are you?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/WagBreeze/);
    expect(out.responseText).toMatch(/AI sales (assistant|agent)/i);
    expect(out.responseText).not.toMatch(/\bgg\b/i);
  });
  it('homepage exact live: BurFlow identity', async () => {
    const out = await ask('who are you?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/BurFlow/);
    expect(out.responseText).toMatch(/AI sales (assistant|agent)/i);
  });
  it('roman urdu + typo variants', async () => {
    const ru = await wag('aap kon hain?');
    expect(ru.responseText).not.toMatch(CANNED);
    expect(ru.responseText).toMatch(/WagBreeze/);
    expect(ru.responseText).toMatch(/AI sales assistant hoon|insan nahi/i);
    const typo = await ask('who r u?');
    expect(typo.responseText).not.toMatch(CANNED);
    expect(typo.responseText).toMatch(/BurFlow/);
    const ruHome = await ask('tum kon ho?');
    expect(ruHome.responseText).toMatch(/BurFlow/);
    expect(ruHome.responseText).not.toMatch(CANNED);
  });
  it('generic store identity from own config, no leak', async () => {
    const kb = '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999';
    const out = await ask('who are you?', { kb, profile: KURTA });
    expect(out.responseText).toMatch(/Kurta Co/);
    expect(out.responseText).not.toMatch(/WagBreeze|BurFlow/);
  });
  it('competitor how-are-you-better stays competitor, not identity', async () => {
    const out = await wag('how are you better than other stores?');
    expect(out.responseText).not.toMatch(/I'm an AI sales assistant for/i);
  });
});

describe('brain19-2: install steps EN+RU parity', () => {
  it('exact live EN: real steps, Shopify embed, no decline', async () => {
    const out = await ask('how do i add this widget to my shopify store step by step?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Shopify/);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
    expect(out.responseText).toMatch(/2[.)]/);
    expect(out.responseText).toMatch(/workspace|dashboard|account/i);
    expect(out.responseText).toMatch(/native Shopify app|no native/i);
  });
  it('exact live RU: steps in roman urdu too', async () => {
    const out = await ask('meri shop Shopify par hai, widget lagana mushkil to nahi? steps batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Shopify/);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
    expect(out.responseText).toMatch(/2[.)]/);
    expect(out.responseText).toMatch(/mushkil nahi|asaan|easy/i);
  });
  it('generic SaaS with listed embed: steps from own KB, no BurFlow leak', async () => {
    const kb = [
      '[Pricing] Basic $19/month, Growth $79/month.',
      '[Setup] Add the chat widget to your website with the embed snippet from your dashboard. Embed variants are provided for HTML and Shopify.',
    ].join('\n\n');
    const out = await ask('how do i add this widget to my shopify store step by step?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
  it('generic SaaS without embed listed: honest, no invented snippet steps', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.';
    const out = await ask('how do i add this widget to my shopify store step by step?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed|aren't listed|isn't listed/i);
    expect(out.responseText).not.toMatch(/paste the embed|copy the snippet/i);
  });
});

describe('brain19-3: wash care binding on live-shaped headings', () => {
  it('exact live: feeding/cup care never quoted as vest care', async () => {
    const out = await wag('can I machine wash the cooling vest?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/machine wash.*not listed|not listed.*machine/i);
    expect(out.responseText).not.toMatch(/wet food/i);
    expect(out.responseText).not.toMatch(/rinse the cup/i);
  });
  it('own-product care under site-suffix heading still quoted', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
      '[Cotton Kurta — Kurta Co Pakistan] Cotton Kurta care: machine wash cold, do not bleach.',
      '[Silk Scarf — Kurta Co Pakistan] Silk Scarf. Hand wash cold, do not bleach.',
    ].join('\n\n');
    const out = await ask('kurta ko washing machine mein dho sakta hun? care instructions?',
      { kb, profile: KURTA });
    expect(out.responseText).toMatch(/machine wash cold/i);
    expect(out.responseText).not.toMatch(/Hand wash cold/);
  });
});

describe('brain19-4: HTML entity decoded in titles everywhere', () => {
  it('two vests exact live: clean title, no &amp;, no SEO suffix', async () => {
    const out = await wag('two vests total?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/&amp;|&quot;|&#39;/);
    expect(out.responseText).not.toMatch(/WagBreeze — WagBreeze Australia/);
  });
  it('rates: no entity anywhere', async () => {
    const out = await wag('rates');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/&amp;|&quot;|&#39;/);
  });
});

describe('brain19-5: ok is acknowledgement, not fresh greeting', () => {
  it('ok after an answer continues the thread', async () => {
    const out = await ask('ok', {
      turns: [{ message: 'services?', response: 'Here are the key features.' }],
    });
    expect(out.responseText).not.toMatch(/Great to meet you/i);
    expect(out.responseText).toMatch(/what else|of course|got it/i);
  });
  it('bare ok opener is still an ack, widget greeting already shown', async () => {
    const out = await ask('ok');
    expect(out.responseText).not.toMatch(/Great to meet you/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('hello opener still greets', async () => {
    const out = await ask('hello');
    expect(out.responseText).toMatch(/Hi|help you/i);
  });
});

describe('brain19-6: vest 2-pack + Sydney both halves, no garble', () => {
  it('exact live RU: pack price bound + Sydney free shipping + windows', async () => {
    const out = await wag('vest 2 pack ka rate kia hai aur shipping free hai kya Sydney tak?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/Sydney/);
    expect(out.responseText).toMatch(/shipping free|free shipping/i);
    expect(out.responseText).toMatch(/Australia/);
    // Garbled visitor-word echo from the live reply must never ship.
    expect(out.responseText).not.toMatch(/rate kia|shipping free kya/i);
    expect(out.responseText).not.toMatch(/&amp;/);
  });
  it('Sydney typo-RU days: free shipping + dispatch/delivery days in RU', async () => {
    const out = await wag('Sydney tak pohchny mein kitny din lagengy or shiping charges?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Sydney/);
    expect(out.responseText).toMatch(/shipping free|free shipping/i);
    expect(out.responseText).toMatch(/1-3/);
    expect(out.responseText).toMatch(/7-17/);
    expect(out.responseText).toMatch(/din/i);
  });
  it('EN combined: 2-pack price + Sydney shipping both halves', async () => {
    const out = await wag('how much is the vest 2-pack and is shipping free to Sydney?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/Sydney/);
    expect(out.responseText).toMatch(/free shipping|shipping is free/i);
  });
});

describe('brain19-7: restaurant capability affirmed honestly', () => {
  it('exact live RU: can take reservation requests if configured, not listed here', async () => {
    const out = await ask('restaurant ke liye table reservation bhi chat se ho sakti hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/reservation/i);
    expect(out.responseText).toMatch(/request/i);
    expect(out.responseText).toMatch(/configure|setup|listed nahi|not listed/i);
    // Never invent that this tenant already offers reservations.
    expect(out.responseText).not.toMatch(/reservation (yahan )?listed features mein hai/i);
  });
  it('EN restaurant capability same honesty', async () => {
    const out = await ask('can it take table reservations for my restaurant?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/reservation/i);
    expect(out.responseText).toMatch(/request/i);
    expect(out.responseText).toMatch(/configured|not listed/i);
  });
  it('generic SaaS: conditional capability, no BurFlow leak', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.';
    const out = await ask('restaurant ke liye table reservation bhi chat se ho sakti hai?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/reservation/i);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
});

describe('brain19 chip parity neighbours', () => {
  it('chips unchanged', async () => {
    expect((await wag('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await wag('Do you ship to Australia?')).responseText).toMatch(/Australia/);
    const size = await wag('What size for my dog?');
    expect(size.responseText).toMatch(/XS/);
    expect(size.responseText).toMatch(/XL/);
    expect((await ask('What are your pricing plans?')).responseText).toMatch(/Pro \$49\/month/);
    expect((await ask('See Features')).responseText).toMatch(/Lead capture/);
  });
});
