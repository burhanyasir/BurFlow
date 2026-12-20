import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain25 — Brain23's 5 LIVE fails (ship retest 2026-12-20 22:17,
 * commit 8dfe40f) reproduced against a live-shaped KB inferred from
 * live-probe-ship-brain22-23-2026-12-20.log:
 *  - 24-product catalogue (rates answer listed 12 + "12 more"),
 *    duplicate vest records ("Dog Cooling Vest — Wet, Wring & Wear",
 *    "Dog Cooling Vest Australia", its 2-Pack, "Dog Cooling Vest
 *    Harness — Reflective Quick-Release — WagBreeze Australia"),
 *    "XL Pet Cooling Mat" as its own product beside Snuffle/Litter
 *    mats, fountain range A$79.95–A$94.95, combo Road Trip Kit with
 *    a truncated suffix title, Frozen Paw Treat Mould 2-Pack.
 *  - Ranked retrieval (getRelevantKnowledge, top-6) returns a subset
 *    that can miss the decisive chunk — the buy-link live answer
 *    listed fountain/road-trip/mould only, damaged answered from the
 *    shipping chunk — while getBusinessKnowledge (36k dump, policy
 *    chunks prioritised) carries the full corpus.
 * Generic core, own-tenant KB only, honest not-listed, RU/EN matched,
 * never an invented price/policy/URL.
 */
const rec = (title: string, price: string, variants: string[], slug: string) =>
  `[${title}] Product: ${title}\nPrice: AUD ${price}\n`
  + variants.map((v) => `Variant: ${v}`).join('\n')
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
  rec('Dog Car Hammock Seat Cover', '79.95', ['Default | Price: AUD 79.95'], 'dog-car-hammock-seat-cover'),
  rec('Cat Litter Trapping Mat', '49.95', ['Default | Price: AUD 49.95'], 'cat-litter-trapping-mat'),
  rec('Reusable Pet Hair Remover Roller', '24.95', ['Default | Price: AUD 24.95'], 'pet-hair-remover-roller'),
  rec('Portable Dog Water Bottle & Collapsible Bowl', '29.95',
    ['Default | Price: AUD 29.95'], 'portable-dog-water-bottle'),
  rec('Dog Cooling Vest — Wet, Wring & Wear', '59.95', [
    'XS / Single | Price: AUD 59.95', 'XS / 2-Pack | Price: AUD 99.95',
    'M / Single | Price: AUD 59.95', 'M / 2-Pack | Price: AUD 99.95',
  ], 'dog-cooling-vest'),
  rec('Dog Cooling Vest Australia 2-Pack', '99.95', ['Default | Price: AUD 99.95'],
    'dog-cooling-vest-australia-2-pack'),
  rec('Road Trip Kit: Dog Car Hammock + Paw Cleaner Cup + Portable Water Bottle — WagBreeze Australia',
    '109.95', ['Default | Price: AUD 109.95'], 'road-trip-kit'),
  rec('Frozen Paw Treat Mould 2-Pack | WagBreeze Australia', '29.95',
    ['Default | Price: AUD 29.95'], 'frozen-paw-treat-mould'),
  // Remaining catalogue filler so rarity/binding see a real-size pool.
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
const FAULTY = '[Faulty or damaged items] If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.';
const PRIVACY_DISCLAIMER = '[Privacy policy] If you follow links to sites not affiliated or controlled by us, you should review their privacy and security policies and other terms and conditions. We do not guarantee and are not responsible for the privacy or security of such sites, including the accuracy of their content.';
const DUMP = [SHIPPING, RETURNS, FAULTY, ...PRODUCTS, PRIVACY_DISCLAIMER].join('\n\n');

const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

/** Provider whose ranked retrieval returns `relevant` (top-6 subset)
 *  while the dump carries the full corpus — the live divergence. */
function ask(message: string, opts: {
  relevant?: string; dump?: string; profile?: any; turns?: any[];
  relevantFn?: (query: string) => string;
} = {}) {
  const dump = opts.dump ?? DUMP;
  const relevant = opts.relevant ?? dump;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async (query: string) =>
      (opts.relevantFn ? opts.relevantFn(query) : relevant),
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
const byTitle = (frag: string) => PRODUCTS.filter((p) => p.includes(frag)).join('\n\n');

describe('brain25-1: buy-link named vest, duplicate vest records live', () => {
  it('exact live RU, full corpus ranked', async () => {
    const out = await ask('order karna hai, vest ka direct link de do');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vest/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/wagbreeze\.store\/products\/dog-cooling-vest/);
    expect(out.responseText).not.toMatch(/konsa product|which product/i);
    expect(out.responseText).not.toMatch(/harness/i);
  });
  it('exact live RU, ranked subset misses vest (live list shape)', async () => {
    const relevant = [byTitle('Cat Water Fountain'), byTitle('Road Trip Kit'),
      byTitle('Frozen Paw Treat Mould'), SHIPPING].join('\n\n');
    const out = await ask('order karna hai, vest ka direct link de do', { relevant });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/products\/dog-cooling-vest/);
    expect(out.responseText).not.toMatch(/konsa product|which product/i);
  });
  it('EN variant: send me the direct link to buy the vest', async () => {
    const out = await ask('send me the direct link to buy the vest please');
    expect(out.responseText).toMatch(/products\/dog-cooling-vest/);
    expect(out.responseText).not.toMatch(/which product/i);
    expect(out.responseText).not.toMatch(/harness/i);
  });
  it('unnamed order still asks which product (neighbour)', async () => {
    const out = await ask('order karna hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/konsa product|which product|naam bata/i);
  });
});

describe('brain25-2: refund-faulty RU + damaged EN, policy outside ranked subset', () => {
  it('exact live RU, ranked subset has no policy chunk', async () => {
    const relevant = [SHIPPING, byTitle('Dog Cooling Vest Australia')].join('\n\n');
    const out = await ask('agar product faulty nikle to refund kitne din mein mil jata hai?',
      { relevant });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund ya replacement/i);
    expect(out.responseText).toMatch(/muddat listed nahi|din[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/I want to get this right|Would you like me/i);
  });
  it('exact live EN damaged, ranked subset is shipping only', async () => {
    const out = await ask('what happens if it arrives damaged?', { relevant: SHIPPING });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund or replacement/i);
    expect(out.responseText).not.toMatch(/dispatch/i);
  });
  it('policy facts absent from ranked AND dump: RU honest not-listed, never EN handoff', async () => {
    const dump = [SHIPPING, ...PRODUCTS].join('\n\n');
    const out = await ask('agar product faulty nikle to refund kitne din mein mil jata hai?',
      { relevant: SHIPPING, dump });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).not.toMatch(/I want to get this right|Would you like me/i);
    expect(out.responseText).not.toMatch(/\bphoto\b/i); // not listed, never invented
  });
  it('policy facts absent: damaged EN honest not-listed, never shipping answer', async () => {
    const dump = [SHIPPING, ...PRODUCTS].join('\n\n');
    const out = await ask('what happens if it arrives damaged?',
      { relevant: SHIPPING, dump });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).not.toMatch(/dispatch|free shipping/i);
  });
  it('targeted policy retrieval rescues faulty route outside ranked+dump', async () => {
    const dump = [SHIPPING, ...PRODUCTS].join('\n\n');
    const out = await ask('what happens if it arrives damaged?', {
      dump,
      relevantFn: (q) => (/faulty|damaged|refund/i.test(q) && /photo|replacement/i.test(q)
        ? FAULTY : SHIPPING),
    });
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund or replacement/i);
  });
  it('plain return window quoted with its condition (generic neighbour)', async () => {
    const dump = '[Returns] Unopened items can be returned within 14 days.';
    const out = await ask('Can I return an opened serum?',
      { relevant: dump, dump });
    expect(out.responseText).toMatch(/unopened/i);
    expect(out.responseText).toMatch(/14 days/i);
    expect(out.responseText).not.toMatch(/not listed/i);
  });
  it('wrong-size RU still complete (neighbour, live pass)', async () => {
    const out = await ask('size ghalat ho jaye to return process kya hai?',
      { relevant: SHIPPING });
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/replacement[^.]*free|free[^.]*replacement/i);
  });
});

describe('brain25-3: greet + named product info, duplicate records', () => {
  it('exact live RU, full corpus ranked', async () => {
    const out = await ask('assalam o alaikum, vest ke baray mein info chahiye');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vest/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/harness/i);
  });
  it('exact live RU, ranked subset misses vest', async () => {
    const relevant = [SHIPPING, byTitle('Cat Water Fountain'), PRIVACY_DISCLAIMER].join('\n\n');
    const out = await ask('assalam o alaikum, vest ke baray mein info chahiye', { relevant });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vest/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('plain greeting still greets (neighbour)', async () => {
    const out = await ask('assalam o alaikum');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/walaikum|main yahan|kya janna/i);
  });
});

describe('brain25-4: two-product total, live short names', () => {
  it('exact live RU short form: XL mat aur fountain dono ka total?', async () => {
    const out = await ask('XL mat aur fountain dono ka total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/don't have that/i);
    expect(out.responseText).toMatch(/hoga/i); // RU matched, not EN decline
  });
  it('exact live RU, ranked subset misses XL mat record', async () => {
    const relevant = [byTitle('Snuffle Mat'), byTitle('Cat Litter'),
      byTitle('Cat Water Fountain'), SHIPPING].join('\n\n');
    const out = await ask('XL mat aur fountain dono ka total?', { relevant });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('EN short form: total for the XL mat and fountain?', async () => {
    const out = await ask('what is the total for the XL mat and the fountain?');
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/159\.90/);
  });
});

describe('brain25 partials: privacy chunk, haggle restate, Pro price', () => {
  it('privacy WagBreeze: external-links disclaimer is not quoted as data policy', async () => {
    const out = await ask('mera data kahan store hota hai?',
      { relevant: PRIVACY_DISCLAIMER });
    expect(out.responseText).not.toMatch(/follow links to sites not affiliated/i);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|team/i);
  });
  it('privacy: genuine storage line wins over disclaimer', async () => {
    const genuine = '[Privacy policy] We store your order information securely and never sell your personal information.';
    const dump = `${DUMP}\n\n${genuine}`;
    const out = await ask('mera data kahan store hota hai?',
      { relevant: `${PRIVACY_DISCLAIMER}\n\n${genuine}`, dump });
    expect(out.responseText).toMatch(/never sell|store your order/i);
    expect(out.responseText).not.toMatch(/follow links to sites not affiliated/i);
  });
  it('haggle Temu no product named: polite no + ask which / confirm listed price', async () => {
    const out = await ask('Temu par sasta hai, wahi price doge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/nahi de sakta|listed price/i);
    // No product was named: never restate a guessed product price;
    // ask which product so its listed price can be confirmed.
    expect(out.responseText).toMatch(/konsa product|kis product|naam bata/i);
    expect(out.responseText).not.toMatch(/59\.95|79\.95|64\.95/);
  });
  it('haggle with named vest restates its listed price', async () => {
    const out = await ask('Temu par vest sasta hai, wahi price doge?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/harness/i);
  });
  it('Pro price direct single plan (Brain24 neighbour)', async () => {
    const out = await ask('Pro plan price?',
      { relevant: HOME_KB, dump: HOME_KB, profile: SAAS });
    expect(out.responseText).toMatch(/Pro \$49/);
    expect(out.responseText).not.toMatch(/Starter \$29/);
  });
});

describe('brain25 chip/core neighbours on live-shaped KB', () => {
  it('chips + core holds', async () => {
    expect((await ask('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await ask('Do you ship to Australia?')).responseText).toMatch(/Australia/);
    expect((await ask('two vests total?')).responseText).toMatch(/99\.95/);
    expect((await ask('shukriya bhai, boht help ho gayi')).responseText).not.toMatch(CANNED);
  });
});
