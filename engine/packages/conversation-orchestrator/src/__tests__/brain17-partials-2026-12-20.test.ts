import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain17 — remaining Batch A partial class (2026-12-20 12:53
 * eval): probes 8 competitor RU, 23/24 trial+cancel EN/RU,
 * 41 late-order tracking RU, 51 vest-vs-mat functional difference,
 * 57 rates hero products, 63 puppy/kitten sizes, 65 demo-nahi
 * pricing-only, 67 warranty faulty route, 72 washing care,
 * 75 gift Perth direct ship, 77 cancel data/leads retention.
 * Each reproduced locally first on live-shaped KB. Generic/KB-
 * driven for every tenant: answers only from the tenant's own
 * listed evidence (BurFlow facts via identity-gated supplement
 * from repo: no paid trial / Free plan start, privacy retention),
 * honest not-listed otherwise, nothing invented.
 */
const vestRec = (title: string, sizes: string[]) => [
  `[${title}] Product: ${title}`,
  'Price: AUD 59.95 - AUD 99.95',
  ...sizes.map((s) => `Variant: ${s} / Single | Price: AUD 59.95 | Availability: In stock`),
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
].join('\n');
const simple = (title: string, price: string, slug: string) =>
  `[${title}] Product: ${title}\nPrice: AUD ${price}\nVariant: Default | Price: AUD ${price}\nURL: https://wagbreeze-au.myshopify.com/products/${slug}`;
const WAG_KB = [
  simple('Dog Splash Sprinkler Pad', '49.95', 'splash-pad'),
  simple('Christmas Plush Squeaky Toy 3-Pack', '39.95', 'plush-toy'),
  simple('Cat Window Hammock', '44.95', 'cat-hammock'),
  simple('Dog Cooling Vest Harness — Reflective Quick-Release', '59.95', 'vest-harness'),
  simple('Cat Water Fountain', '79.95', 'cat-fountain'),
  simple('Cat Litter Trapping Mat', '49.95', 'litter-mat'),
  simple('Snuffle Mat Puzzle Feeder', '54.95', 'snuffle-mat'),
  simple('Pet Hair Remover Roller', '24.95', 'hair-roller'),
  simple('Paw Cleaner Cup', '24.95', 'paw-cleaner'),
  // Thin duplicate first (live sizes truncated to XS, S), rich
  // record after it — same product, sizes must merge.
  vestRec('Dog Cooling Vest — Wet, Wring & Wear', ['XS', 'S']),
  vestRec('Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia',
    ['XS', 'S', 'M', 'L', 'XL']),
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Once your order is dispatched, tracking is provided so you can follow its progress.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
  // Scraped product-page chunk that dumped into tracking live.
  '[Cat Window Hammock page] Cat Window Hammock Order now Add to cart Christmas Sale ends in days hours minutes seconds Pairs well with Lick Mat + Slow Feeder Bundle A$34.95 Free shipping — no shipping charge at checkout · Tracking provided Returns follow our returns policy',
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

describe('brain17-1: competitor differentiation RU (probe 8)', () => {
  it('probe 8 exact: listed differentiators in RU, hero product, no English policy dump', async () => {
    const out = await wag('tum dosri websites se better kese ho?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/competitor/i);
    expect(out.responseText).toMatch(/Cooling Vest/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/shipping free/i);
    expect(out.responseText).toMatch(/30 din|30 days/);
    expect(out.responseText).not.toMatch(/What if I ordered the wrong size/);
    expect(out.responseText).not.toMatch(/better than|best in|cheapest/i);
  });
});

describe('brain17-2: free trial + cancel (probes 23/24)', () => {
  it('probe 23 exact EN: no paid trial stated, Free $0 start, cancel anytime', async () => {
    const out = await ask('is there a free trial and can I cancel anytime?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/no (paid )?free trial|not a (paid )?trial/i);
    expect(out.responseText).toMatch(/Free plan.*\$0|\$0\/month/);
    expect(out.responseText).toMatch(/cancel anytime/i);
  });
  it('probe 24 exact RU: trial honesty + cancel in RU', async () => {
    const out = await ask('trial ke baad cancel kar sakta hun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/trial.*listed nahi|koi.*trial nahi|paid trial nahi/i);
    expect(out.responseText).toMatch(/cancel anytime/i);
    expect(out.responseText).toMatch(/Free plan \$0/);
  });
  it('generic SaaS with listed 14-day trial quotes it, no BurFlow leak', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month. 14-day free trial on all plans. Cancel anytime.';
    const out = await ask('is there a free trial and can I cancel anytime?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).toMatch(/14-day free trial|14 day/i);
    expect(out.responseText).toMatch(/cancel anytime/i);
    expect(out.responseText).not.toMatch(/no paid trial|BurFlow/i);
  });
  it('generic SaaS with nothing listed: honest, never invented trial/cancel', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.';
    const out = await ask('is there a free trial and can I cancel anytime?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/trial.*not listed/i);
    expect(out.responseText).toMatch(/cancel.*not listed/i);
  });
});

describe('brain17-3: late order tracking RU (probe 41)', () => {
  it('probe 41 exact: RU tracking guidance, dispatch/delivery windows, no scraped chunk', async () => {
    const out = await wag('mera order late ho gaya hai, tracking kahan hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/tracking/i);
    expect(out.responseText).toMatch(/dispatch/i);
    expect(out.responseText).toMatch(/1-3/);
    expect(out.responseText).toMatch(/7-17|7–17/);
    expect(out.responseText).toMatch(/order number|order details|order ki tafseel/i);
    expect(out.responseText).not.toMatch(/Cat Window Hammock|Christmas Sale ends|Pairs well/);
    expect(out.responseText).toMatch(/hai|hain|karein|bata/);
  });
  it('generic store without tracking listed: honest not-listed', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nURL: https://kurtaco.example/products/kurta',
      '[Shipping] Orders dispatched within 2 days, delivery 3-5 days.',
    ].join('\n\n');
    const out = await ask('mera order late ho gaya hai, tracking kahan hai?',
      { kb, profile: { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' } });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/tracking.*listed nahi/i);
  });
});

describe('brain17-4: vest vs mat functional difference (probe 51)', () => {
  it('probe 51 exact RU: prices + worn wet/wring vs mat difference', async () => {
    const out = await wag('cooling vest aur cooling mat mein se konsa better hai? farq batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/wet|geela|bhigo/i);
    expect(out.responseText).toMatch(/pehna|wear|worn/i);
    expect(out.responseText).toMatch(/mat/i);
    expect(out.responseText).toMatch(/let|lie|bichha|rakh/i);
  });
});

describe('brain17-5: rates hero products (probe 57)', () => {
  it('probe 57 exact: hero vest + mat present in rates list', async () => {
    const out = await wag('rates');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Dog Cooling Vest[^;]*59\.95/);
    expect(out.responseText).toMatch(/XL Pet Cooling Mat[^;]*64\.95/);
  });
});

describe('brain17-6: puppy/kitten suitability sizes (probe 63)', () => {
  it('probe 63 exact RU: honest suitability + full XS-XL sizes', async () => {
    const out = await wag('mera puppy 3 months ka hai, vest safe hai? kitten ke liye bhi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).toMatch(/XS, S, M, L, XL/);
    expect(out.responseText).toMatch(/vet|team/);
  });
});

describe('brain17-7: demo-nahi pricing only (probe 65)', () => {
  it('probe 65 exact RU: pricing, no demo push', async () => {
    const out = await ask('demo book nahi karna, sirf pricing batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Pro \$49\/month/);
    expect(out.responseText).not.toMatch(/demo book kar dun|book a demo/i);
  });
  it('neighbour: plain pricing ask unchanged shape', async () => {
    const out = await ask('pricing plans batao');
    expect(out.responseText).toMatch(/Plans ye hain/);
  });
});

describe('brain17-8: warranty faulty route (probe 67)', () => {
  it('probe 67 exact RU: warranty not listed + faulty photo refund/replacement route', async () => {
    const out = await wag('vest ka colour fade ho jaye ya stitching khul jaye to warranty hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/warranty.*listed nahi/i);
    expect(out.responseText).toMatch(/faulty|kharab|defect/i);
    expect(out.responseText).toMatch(/photo/);
    expect(out.responseText).toMatch(/refund|replacement/);
    expect(out.responseText).not.toMatch(/colour fade.*cover|stitching.*cover/i);
  });
  it('generic store with listed warranty quotes it', async () => {
    const kb = '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\n[Policy] Every kurta carries a 6-month stitching warranty.';
    const out = await ask('kurta ki warranty hai?',
      { kb, profile: { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' } });
    expect(out.responseText).toMatch(/6-month stitching warranty/);
  });
});

describe('brain17-9: washing care (probe 72)', () => {
  it('probe 72 exact RU: specific care answer, machine-wash not invented', async () => {
    const out = await wag('vest ko washing machine mein dho sakta hun? care instructions?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/washing machine|machine wash/i);
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).not.toMatch(/machine mein dho sakte hain|machine wash (is )?(safe|fine|ok)/i);
  });
  it('generic store with listed care line quotes it', async () => {
    const kb = '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\n[Care] Machine wash cold, do not bleach. Hand wash recommended for embroidered kurtas.';
    const out = await ask('kurta ko washing machine mein dho sakta hun? care instructions?',
      { kb, profile: { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' } });
    expect(out.responseText).toMatch(/Machine wash cold/);
  });
});

describe('brain17-10: gift Perth direct ship (probe 75)', () => {
  it('probe 75 exact RU: Australia-wide listed, Perth derivable, gift address at checkout', async () => {
    const out = await wag('vest behan ko gift, Perth address par direct bhej sakte ho?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Perth/);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/shipping free/i);
    expect(out.responseText).toMatch(/checkout|address/i);
    expect(out.responseText).not.toMatch(/gift wrap (is )?(available|included)/i);
  });
  it('generic store: city outside listed scope stays honest', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nURL: https://kurtaco.example/products/kurta',
      '[Shipping] We ship within Pakistan to Pakistani delivery addresses. Shipping is free.',
    ].join('\n\n');
    const out = await ask('kurta behan ko gift, Perth address par direct bhej sakte ho?',
      { kb, profile: { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' } });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Perth.*listed nahi|listed nahi.*Perth/is);
    expect(out.responseText).toMatch(/Pakistan/);
  });
});

describe('brain17-11: cancel data/leads retention (probe 77)', () => {
  it('probe 77 exact RU: cancel + retention/delete/export from listed policy', async () => {
    const out = await ask('plan cancel kar dun to chat data/leads delete ya reh jayenge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/cancel anytime/i);
    expect(out.responseText).toMatch(/workspace.*active|active.*workspace/i);
    expect(out.responseText).toMatch(/delete/);
    expect(out.responseText).toMatch(/export/);
    expect(out.responseText).not.toMatch(/automatically delete|khud delete ho jayega/i);
  });
  it('generic SaaS without retention listed: honest not-listed, no BurFlow leak', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month. Cancel anytime.';
    const out = await ask('plan cancel kar dun to chat data/leads delete ya reh jayenge?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/data.*listed nahi|retention.*listed nahi/i);
    expect(out.responseText).not.toMatch(/workspace data is kept|export their leads/i);
  });
});

describe('brain17 chip parity neighbours', () => {
  it('vest price / shipping / size chips unchanged', async () => {
    const price = await wag('How much is the cooling vest?');
    expect(price.responseText).toMatch(/59\.95/);
    const ship = await wag('Do you ship to Australia?');
    expect(ship.responseText).toMatch(/Australia/);
    const size = await wag('What size for my dog?');
    expect(size.responseText).toMatch(/XS/);
    expect(size.responseText).toMatch(/XL/);
    const plans = await ask('What are your pricing plans?');
    expect(plans.responseText).toMatch(/Pro \$49\/month/);
  });
});
