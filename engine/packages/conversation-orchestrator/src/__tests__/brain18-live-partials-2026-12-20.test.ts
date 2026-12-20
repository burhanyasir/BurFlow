import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain18 — ship Brain14-17 live retest partials/fail + 13:53
 * fresh fails (2026-12-20): cancel-data RU canned decline, gift
 * relation noun invented (behan for dost), machine-wash care line
 * misbound from a feeding product, competitor heroes paw/toy,
 * 20kg size missing price half, mat price+size RU, payment card
 * RU, Starter vs Pro farq RU, Shopify widget steps RU,
 * leads/dashboard RU; partials exchange RU 30-day, vest 2-pack +
 * Sydney free shipping RU, Christmas delivery estimate RU, Pro
 * features RU fuller; &amp;/duplicate SEO title in rates/two-vests.
 * Live-shaped KB first; generic for every tenant from its own KB,
 * honest not-listed, zero invented facts.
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
  // Rich accessory/novelty records (live competitor heroes led
  // with paw cleaner + toy ahead of the mat).
  simple('Christmas Plush Squeaky Toy 3-Pack', '39.95', 'plush-toy', ['Red', 'Green', 'Blue']),
  simple('Cat Window Hammock', '44.95', 'cat-hammock'),
  simple('Dog Cooling Vest Harness — Reflective Quick-Release', '59.95', 'vest-harness'),
  simple('Cat Water Fountain', '79.95', 'cat-fountain'),
  simple('Cat Litter Trapping Mat', '49.95', 'litter-mat'),
  simple('Snuffle Mat Puzzle Feeder', '54.95', 'snuffle-mat'),
  simple('Pet Hair Remover Roller', '24.95', 'hair-roller'),
  simple('Paw Cleaner Cup', '24.95', 'paw-cleaner', ['Small', 'Large', 'XL']),
  vestRec('Dog Cooling Vest — Wet, Wring & Wear', ['XS', 'S']),
  // SEO duplicate with HTML entity, as crawled live.
  vestRec('Dog Cooling Vest Australia | Wet, Wring &amp; Wear | WagBreeze — WagBreeze Australia',
    ['XS', 'S', 'M', 'L', 'XL']),
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: XL | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
  '[Lick Mat + Slow Feeder Bundle] Lick Mat + Slow Feeder Bundle A$34.95. Wash after each use, especially with wet food. Free shipping — no shipping charge at checkout.',
  '[Checkout] Confirm the size and colour at checkout. Enter your vest size and colour at checkout.',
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

function ask(message: string, opts: { kb?: string; profile?: any } = {}) {
  const kb = opts.kb ?? HOME_KB;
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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? SAAS,
  } as any) as Promise<any>;
}
const wag = (message: string) => ask(message, { kb: WAG_KB, profile: STORE });

describe('brain18-1: cancel-data retention RU (live fail)', () => {
  it('exact live phrasing: cancel + retention/delete/export, no canned decline', async () => {
    const out = await ask('cancel kar dun to mera data aur leads reh jayenge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/cancel anytime/i);
    expect(out.responseText).toMatch(/workspace.*active|active.*workspace/i);
    expect(out.responseText).toMatch(/delete/);
    expect(out.responseText).toMatch(/export/);
  });
  it('generic SaaS same phrasing: honest not-listed, no BurFlow leak', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month. Cancel anytime.';
    const out = await ask('cancel kar dun to mera data aur leads reh jayenge?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/data.*listed nahi|retention.*listed nahi/i);
    expect(out.responseText).not.toMatch(/workspace data is kept|export their leads/i);
  });
});

describe('brain18-2: gift relation noun mirrors visitor', () => {
  it('dost asked: dost ka address, never behan', async () => {
    const out = await wag('Perth mein dost ko gift bhejna hai, direct uske address par deliver ho jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/dost ka Perth/i);
    expect(out.responseText).not.toMatch(/behan/i);
  });
  it('behan asked: behan ka address kept', async () => {
    const out = await wag('vest behan ko gift, Perth address par direct bhej sakte ho?');
    expect(out.responseText).toMatch(/behan ka Perth/i);
  });
  it('no relation named: neutral recipient wording', async () => {
    const out = await wag('Perth mein gift bhejna hai, direct address par deliver ho jayega?');
    expect(out.responseText).not.toMatch(/behan|dost ka/i);
    expect(out.responseText).toMatch(/gift lene wale ka|recipient/i);
  });
});

describe('brain18-3: care lines bind to asked product', () => {
  it('machine wash vest: feeding-product wash line never quoted as vest care', async () => {
    const out = await wag('can I machine wash the cooling vest?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/machine wash.*not listed|not listed.*machine/i);
    expect(out.responseText).not.toMatch(/wet food/i);
  });
  it('generic store: other product care line not bound to asked product', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
      '[Silk Scarf] Silk Scarf. Hand wash cold, do not bleach.',
    ].join('\n\n');
    const out = await ask('kurta ko washing machine mein dho sakta hun? care instructions?',
      { kb, profile: KURTA });
    expect(out.responseText).not.toMatch(/Hand wash cold/);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('own-product care line still quoted', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
      '[Cotton Kurta care] Cotton Kurta: machine wash cold, do not bleach.',
    ].join('\n\n');
    const out = await ask('kurta ko washing machine mein dho sakta hun? care instructions?',
      { kb, profile: KURTA });
    expect(out.responseText).toMatch(/machine wash cold/i);
  });
});

describe('brain18-4: competitor heroes order', () => {
  it('vest first, relevant heroes next, no paw cleaner/toy, no &amp;/SEO title', async () => {
    const out = await wag('dusri websites se aap behtar kyun hain?');
    expect(out.responseText).not.toMatch(CANNED);
    const bullets = out.responseText.split('\n').filter((l: string) => l.startsWith('•'));
    expect(bullets[0]).toMatch(/Cooling Vest/);
    expect(bullets[0]).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/XL Pet Cooling Mat/);
    expect(out.responseText).not.toMatch(/Paw Cleaner|Squeaky Toy/);
    expect(out.responseText).not.toMatch(/&amp;|WagBreeze — WagBreeze Australia/);
  });
});

describe('brain18-5: 20kg size + price both halves', () => {
  it('exact live: honest no-chart + sizes + price', async () => {
    const out = await wag('mera dog 20kg ka hai, konsa size order karun aur price kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/XS, S, M, L, XL/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/chest/i);
  });
});

describe('brain18-6: cooling mat price+size RU', () => {
  it('exact fresh: mat price + own size, no vest chest ask', async () => {
    const out = await wag('cooling mat ka price aur size batao, bare dog ke liye hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/XL/);
    expect(out.responseText).not.toMatch(/chest/i);
  });
  it('generic store product price+size from own record', async () => {
    const kb = '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nVariant: M | Price: PKR 2999\nVariant: L | Price: PKR 2999';
    const out = await ask('kurta ka price aur size batao', { kb, profile: KURTA });
    expect(out.responseText).toMatch(/2999/);
    expect(out.responseText).toMatch(/\bM\b/);
    expect(out.responseText).toMatch(/\bL\b/);
  });
});

describe('brain18-7: payment card RU', () => {
  it('exact fresh: card answered honestly, size/colour chunk never payment', async () => {
    const out = await wag('payment kese karni hai card se ho jayegi kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/card/i);
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).not.toMatch(/size and colour|vest size/i);
  });
  it('generic store with listed card line quotes it', async () => {
    const kb = '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\n[Payments] We accept Visa and Mastercard credit cards at checkout.';
    const out = await ask('payment kese karni hai card se ho jayegi kya?', { kb, profile: KURTA });
    expect(out.responseText).toMatch(/Visa/);
  });
});

describe('brain18-8: Starter vs Pro farq RU', () => {
  it('exact fresh: both prices + listed differences + small-shop steer', async () => {
    const out = await ask('Starter aur Pro mein farq kia hai, konsa lun choti shop ke liye?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter[^.]*\$29/);
    expect(out.responseText).toMatch(/Pro[^.]*\$49/);
    expect(out.responseText).toMatch(/3,000/);
    expect(out.responseText).toMatch(/10,000/);
    expect(out.responseText).toMatch(/choti|small/i);
  });
  it('generic SaaS plan comparison from own KB only', async () => {
    const kb = '[Pricing] Basic $19/month (500 conversations/month), Growth $79/month (5,000 conversations/month).';
    const out = await ask('Basic aur Growth mein farq kia hai?', { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Basic[^.]*\$19/);
    expect(out.responseText).toMatch(/Growth[^.]*\$79/);
    expect(out.responseText).not.toMatch(/Starter|BurFlow/);
  });
});

describe('brain18-9: Shopify widget steps RU', () => {
  it('exact fresh: embed steps/difficulty answered, no canned decline', async () => {
    const out = await ask('meri shop Shopify par hai, widget lagana mushkil to nahi? steps batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Shopify/);
    expect(out.responseText).toMatch(/embed|snippet/i);
  });
});

describe('brain18-10: leads/dashboard RU', () => {
  it('exact fresh: dashboard leads + email honesty', async () => {
    const out = await ask('leads kahan dekh sakta hun dashboard mein ya email ayegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/dashboard/i);
    expect(out.responseText).toMatch(/lead/i);
  });
  it('generic SaaS without leads listed: honest, no BurFlow leak', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.';
    const out = await ask('leads kahan dekh sakta hun dashboard mein ya email ayegi?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).not.toMatch(/BurFlow|agent inbox/i);
  });
});

describe('brain18-11: partials', () => {
  it('exchange RU: yes + 30-day window + postage', async () => {
    const out = await wag('agar size galat aa gaya to exchange ho jayega? kitne din mein batana hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/30 din/);
    expect(out.responseText).toMatch(/exchange/i);
  });
  it('vest 2-pack + Sydney free shipping RU: both halves', async () => {
    const out = await wag('vest 2 pack ka rate kia hai aur shipping free hai kya Sydney tak?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/Sydney/);
    expect(out.responseText).toMatch(/shipping free|free shipping/i);
    expect(out.responseText).not.toMatch(/&amp;/);
  });
  it('Christmas delivery RU: no guarantee + dispatch/delivery estimate', async () => {
    const out = await wag('Christmas tak delivery mil jayegi agar aaj order karun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/guarantee nahi|wada nahi|not guaranteed/i);
    expect(out.responseText).toMatch(/1-3/);
    expect(out.responseText).toMatch(/7-17/);
  });
  it('Pro features RU fuller: price + conversations + team + analytics/support', async () => {
    const out = await ask('Pro plan mein kia kia milta hai aur price kitni hai monthly?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/10,000/);
    expect(out.responseText).toMatch(/20 team|team members/i);
    expect(out.responseText).toMatch(/analytics|priority support/i);
  });
});

describe('brain18-12: &amp;/SEO title stripped', () => {
  it('rates: no entity, no duplicate SEO title', async () => {
    const out = await wag('rates');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/XL Pet Cooling Mat[^;]*64\.95/);
    expect(out.responseText).not.toMatch(/&amp;|WagBreeze — WagBreeze Australia/);
  });
  it('two vests: clean title, pack price', async () => {
    const out = await wag('two vests total?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/&amp;|WagBreeze — WagBreeze Australia/);
  });
});

describe('brain18 chip parity neighbours', () => {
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
