import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain41 — live typed fails 2026-12-21 12:07 PKT (PR #201 live,
 * chips 7/7, typed 1 pass/2 partial/1 fail, byte-identical x3 runs).
 * Exact live wording + live-KB-shaped fixture (brain33 24-product
 * dump + live chest size-chart chunk S-XL). Generic core only.
 */
const rec = (title: string, price: string, variants: string[], slug: string, extra = '') =>
  `[${title}] Product: ${title}\nPrice: AUD ${price}\n`
  + variants.map((v) => `Variant: ${v}`).join('\n')
  + (extra ? `\n${extra}` : '')
  + `\nURL: https://wagbreeze.store/products/${slug}`;

const PRODUCTS = [
  rec('Paw Cleaner Cup', '24.95', ['Default | Price: AUD 24.95'], 'paw-cleaner-cup'),
  rec('Dog Cooling Vest Australia', '59.95', [
    'XS / Single | Price: AUD 59.95', 'XS / 2-Pack | Price: AUD 99.95',
    'M / Single | Price: AUD 59.95', 'M / 2-Pack | Price: AUD 99.95',
    'XL / Single | Price: AUD 59.95', 'XL / 2-Pack | Price: AUD 99.95',
  ], 'dog-cooling-vest-australia'),
  rec('Cat Water Fountain', '79.95', [
    'Standard | Price: AUD 79.95', 'Premium | Price: AUD 94.95',
  ], 'cat-water-fountain'),
  rec('Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia', '59.95',
    ['Default | Price: AUD 59.95'], 'dog-cooling-vest-harness'),
  rec('Dog Splash Sprinkler Pad', '49.95', ['Default | Price: AUD 49.95'], 'dog-splash-sprinkler-pad'),
  rec('Cat Window Hammock', '44.95', ['Default | Price: AUD 44.95'], 'cat-window-hammock'),
  rec('XL Pet Cooling Mat', '64.95', ['XL | Price: AUD 64.95'], 'xl-pet-cooling-mat'),
  rec('Snuffle Mat Puzzle Feeder', '54.95', ['Default | Price: AUD 54.95'], 'snuffle-mat-puzzle-feeder'),
  rec('Dog Car Hammock Seat Cover', '79.95', [
    'Black | Price: AUD 79.95', 'Orange | Price: AUD 79.95',
  ], 'dog-car-hammock-seat-cover'),
  rec('Cat Litter Trapping Mat', '49.95', ['Default | Price: AUD 49.95'], 'cat-litter-trapping-mat'),
  rec('Reusable Pet Hair Remover Roller', '24.95', ['Default | Price: AUD 24.95'], 'pet-hair-remover-roller'),
  rec('Portable Dog Water Bottle & Collapsible Bowl', '29.95',
    ['Default | Price: AUD 29.95'], 'portable-dog-water-bottle'),
  rec('Dog Cooling Vest — Wet, Wring & Wear', '59.95', [
    'XS / Single | Price: AUD 59.95', 'XS / 2-Pack | Price: AUD 99.95',
    'M / Single | Price: AUD 59.95', 'M / 2-Pack | Price: AUD 99.95',
  ], 'dog-cooling-vest', 'How to use: soak the vest in water, wring it out and put it on your dog.'),
  rec('Dog Cooling Vest Australia 2-Pack', '99.95', ['Default | Price: AUD 99.95'],
    'dog-cooling-vest-australia-2-pack'),
  rec('Road Trip Kit: Dog Car Hammock + Paw Cleaner Cup + Portable Water Bottle — WagBreeze Australia',
    '109.95', ['Default | Price: AUD 109.95'], 'road-trip-kit'),
  rec('Frozen Paw Treat Mould 2-Pack | WagBreeze Australia', '29.95',
    ['Default | Price: AUD 29.95'], 'frozen-paw-treat-mould'),
  rec('Cooling Bandana', '19.95', ['Default | Price: AUD 19.95'], 'cooling-bandana'),
  rec('Pet Grooming Brush', '22.95', ['Default | Price: AUD 22.95'], 'pet-grooming-brush'),
  rec('Dog Treat Pouch', '18.95', ['Default | Price: AUD 18.95'], 'dog-treat-pouch'),
  rec('Cat Scratcher Board', '34.95', ['Default | Price: AUD 34.95'], 'cat-scratcher-board'),
  rec('Pet Nail Clipper', '16.95', ['Default | Price: AUD 16.95'], 'pet-nail-clipper'),
  rec('Dog Waste Bag Dispenser', '12.95', ['Default | Price: AUD 12.95'], 'dog-waste-bag-dispenser'),
  rec('Interactive Feather Wand', '14.95', ['Default | Price: AUD 14.95'], 'interactive-feather-wand'),
  rec('Pet Food Storage Container', '39.95', ['Default | Price: AUD 39.95'], 'pet-food-storage-container'),
];
const SHIPPING = '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided once your order is dispatched.';
const RETURNS = '[Returns and exchanges] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge.';
const FAULTY = '[Faulty or damaged items] If your item arrives faulty or damaged, please contact us with photo proof for a full refund or a replacement.';
const SIZECHART = '[Dog Cooling Vest — Wet, Wring & Wear] Size Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm Details & care Check the size chart before ordering.';
const DUMP = [SHIPPING, RETURNS, FAULTY, SIZECHART, ...PRODUCTS].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month, 5 team members, 5 knowledge bases, email support), Pro $49/month (10,000 conversations/month, 20 team members, 20 knowledge bases, priority support, advanced analytics), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nMulti-tenant workspaces\nWhatsApp channel\nFree plan to start',
  '[About] BurFlow is an autonomous AI sales agent for business websites.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };

function ask(message: string, opts: { relevant?: string; dump?: string; profile?: any; turns?: any[] } = {}) {
  const dump = opts.dump ?? DUMP;
  const relevant = opts.relevant ?? dump;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => relevant,
    getBusinessKnowledge: () => dump,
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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE,
  } as any) as Promise<any>;
}
const home = (m: string) => ask(m, { relevant: HOME_KB, dump: HOME_KB, profile: SAAS });
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const ctxTurns = [
  { message: 'vest ki price kya hai?', response: 'Dog Cooling Vest ki listed price A$59.95 hai.' },
];
const VESTCTX = [{ message: 'vest ki price kya hai?', response: 'Dog Cooling Vest ki listed price A$59.95 hai.' }];
const MATCTX = [{ message: 'cooling mat ki price?', response: 'XL Pet Cooling Mat ki listed price A$64.95 hai.' }];
const PLANCTX = [{ message: 'Starter ki price?', response: 'Starter $29/month hai.' }];

describe('brain41 live typed fails 2026-12-21 12:07 PKT exact wording', () => {
  it('hammock black aur orange dono ka total? = 159.90, no canned decline', async () => {
    const out = await ask('hammock black aur orange dono ka total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
  it('vest aur bandana mila kar kitna hoga? = 79.90 both prices', async () => {
    const out = await ask('vest aur bandana mila kar kitna hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/79\.90/);
  });
  it('mera dog 8 kilo ka hai, konsa size hoga? honest weight-not-listed, no chart dump', async () => {
    const out = await ask('mera dog 8 kilo ka hai, konsa size hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/8\s*(kilo|kg)/i);
    expect(out.responseText).toMatch(/weight[^.]{0,60}(listed nahi|not listed)|wazan[^.]{0,60}listed nahi/i);
    expect(out.responseText).toMatch(/chest/i);
    expect(out.responseText).not.toMatch(/Details & care/);
  });
  it('ranked subset: relevant missing bandana/hammock-variant still totals from dump', async () => {
    const vestOnly = PRODUCTS.filter((p) => /Cooling Vest — Wet/.test(p)).join('\n\n');
    const out = await ask('vest aur bandana mila kar kitna hoga?', { relevant: vestOnly });
    expect(out.responseText).toMatch(/79\.90/);
    const catOnly = PRODUCTS.filter((p) => /Cat Window Hammock/.test(p)).join('\n\n');
    const out2 = await ask('hammock black aur orange dono ka total?', { relevant: catOnly });
    expect(out2.responseText).toMatch(/159\.90/);
    const out3 = await ask('mera dog 8 kilo ka hai, konsa size hoga?', { relevant: SIZECHART });
    expect(out3.responseText).toMatch(/weight[^.]{0,60}(listed nahi|not listed)|wazan[^.]{0,60}listed nahi/i);
    expect(out3.responseText).not.toMatch(/Details & care/);
  });
});

// --- Live-KB-shaped v2: records as evidenced live (brain9/batch3 +
// wagbreeze memory): hammock Default variant only (colours in prose),
// bandana only as 2-Pack + vest/bandana Bundle (no standalone single),
// vest split head/variant chunks, chest size-chart chunk S-XL.
const LIVE = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nURL: https://wagbreeze.store/products/dog-cooling-vest\nDescription: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Price: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest — Wet, Wring & Wear] Size Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm Details & care Check the size chart before ordering.',
  '[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-cooling-bandana-bundle',
  '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana-2-pack',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nURL: https://wagbreeze.store/products/dog-car-hammock-seat-cover',
  '[Dog Car Hammock & Waterproof Seat Cover] The car hammock seat cover protects your back seat on road trips. Ships in black or orange.',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  SHIPPING, RETURNS,
].join('\n\n');
const askLive = (m: string, relevant = LIVE) => ask(m, { relevant, dump: LIVE });

describe('brain41 live-KB-shaped v2 (Default variants, bandana pack/bundle only)', () => {
  it('hammock black aur orange dono ka total? = 159.90 (2 units, colours prose-listed)', async () => {
    const out = await askLive('hammock black aur orange dono ka total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
  it('vest aur bandana mila kar kitna hoga? bundle 74.90 named, no vest-only', async () => {
    const out = await askLive('vest aur bandana mila kar kitna hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).toMatch(/bundle/i);
  });
  it('mera dog 8 kilo ka hai, konsa size hoga? weight honest, no dump', async () => {
    const out = await askLive('mera dog 8 kilo ka hai, konsa size hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/8\s*(kilo|kg)/i);
    expect(out.responseText).toMatch(/weight[^.]{0,60}(listed nahi|not listed)|wazan[^.]{0,60}listed nahi/i);
    expect(out.responseText).not.toMatch(/Details & care/);
  });
});

// Generic core: same three shapes on a non-pet store, EN + RU.
const APPAREL = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00\nURL: https://shop.example/products/rain-jacket',
  '[Rain Jacket] Our rain jacket keeps you dry on wet commutes. Available in red or blue.',
  '[Trail Shirt + Trail Cap Bundle] Product: Trail Shirt + Trail Cap Bundle\nPrice: USD 55.00\nVariant: Default | Price: USD 55.00',
  '[Trail Cap 2-Pack] Product: Trail Cap 2-Pack\nPrice: USD 20.00\nVariant: Default | Price: USD 20.00',
  '[Trail Shirt] Product: Trail Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Rain Jacket] Size Chest S 90–96 cm M 96–102 cm L 102–108 cm Details & care Machine wash cold.',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
const askApparel = (m: string) => ask(m, {
  relevant: APPAREL, dump: APPAREL,
  profile: { companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example' },
});

describe('brain41 generic + neighbours', () => {
  it('apparel EN: jacket red and blue total = 160, prose colours', async () => {
    const out = await askApparel('rain jacket red and blue, total for both?');
    expect(out.responseText).toMatch(/160\.00/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('apparel EN: shirt and cap together = bundle 55, cap single not listed', async () => {
    const out = await askApparel('trail shirt and trail cap together, how much?');
    expect(out.responseText).toMatch(/55\.00/);
    expect(out.responseText).toMatch(/bundle/i);
  });
  it('apparel EN: my kid is 8 kg, which size? honest, cleaned chart', async () => {
    const out = await askApparel('my kid weighs 8 kg, which size should I get?');
    expect(out.responseText).toMatch(/8 kg/);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).not.toMatch(/Machine wash/);
  });
  it('neighbour: colours nowhere listed -> grounded totals + caveat, no invented availability (brain42)', async () => {
    // Brain42 supersedes the brain41 no-fire expectation: live KB
    // lists no hammock colours at all, so unlisted colours now
    // quote each candidate's 2-unit total with an honest
    // colour-not-listed caveat instead of canned-declining.
    const out = await askLive('hammock purple aur green dono ka total?');
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).toMatch(/colour[^.]{0,80}listed nahi/i);
    expect(out.responseText).not.toMatch(/available hain|mil jayega|ships in/i);
  });
  it('neighbour: two products with colours is not a colour pair', async () => {
    const out = await askLive('vest black aur bandana orange dono ka total?');
    expect(out.responseText).not.toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/\(Black\).*\(Orange\)/);
  });
  it('neighbour: kg chart maps groundedly', async () => {
    const kb = LIVE.replace('Size Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm',
      'Size chart by weight: S 3–6 kg M 6–10 kg L 10–16 kg chest cm');
    const out = await ask('mera dog 8 kilo ka hai, konsa size hoga?', { relevant: kb, dump: kb });
    expect(out.responseText).toMatch(/\bM\b/);
    expect(out.responseText).toMatch(/6–10 kg/);
  });
  it('ranked subset v2: relevant cat-only, dump live -> still totals', async () => {
    const catOnly = '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95';
    const out = await ask('hammock black aur orange dono ka total?', { relevant: catOnly, dump: LIVE });
    expect(out.responseText).toMatch(/159\.90/);
    const vestOnly = LIVE.split('\n\n').slice(0, 3).join('\n\n');
    const out2 = await ask('vest aur bandana mila kar kitna hoga?', { relevant: vestOnly, dump: LIVE });
    expect(out2.responseText).toMatch(/74\.90/);
  });
  it('chips unchanged + SaaS tenant no store leak', async () => {
    expect((await askLive('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    const leak = await home('hammock black aur orange dono ka total?');
    expect(leak.responseText).not.toMatch(/159\.90|79\.95/);
    const leak2 = await home('vest aur bandana mila kar kitna hoga?');
    expect(leak2.responseText).not.toMatch(/74\.90|59\.95/);
  });
});
