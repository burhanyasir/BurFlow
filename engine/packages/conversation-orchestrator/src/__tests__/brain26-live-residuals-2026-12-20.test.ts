import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain26 — Brain24 LIVE retest residuals (ship 2026-12-20 23:11,
 * commit 646802e, 47 probes chips 7/7 typed ~22P/6Pa/12F) on top of
 * Brain25. Live-shaped KB: 24-product catalogue, duplicate vest
 * records, XL mat beside other mats, Cat Window Hammock beside Dog
 * Car Hammock, fountain range. Ranked subset can miss decisive chunk.
 * Generic core, own-tenant KB only, honest not-listed, RU/EN matched,
 * never invented price/policy/URL/colour/ABN.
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
const DUMP = [SHIPPING, RETURNS, FAULTY, ...PRODUCTS].join('\n\n');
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
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, opts: {
  relevant?: string; dump?: string; profile?: any; turns?: any[];
} = {}) {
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

describe('brain26 qty totals (live fails 1-3,7)', () => {
  it('qty-3vest exact live RU', async () => {
    const out = await ask('3 vest le lun to total bill kitna bane ga?');
    expect(out.responseText).not.toMatch(CANNED);
    // Cheapest listed combo (2-Pack + single) with equation; a
    // derived 3-singles total beside it gets verifier-declined.
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/99\.95 \+ A\$59\.95 = A\$159\.90/);
  });
  it('qty-pack-single exact live RU: 99.95 + 59.95 = 159.90, never 99.95 alone', async () => {
    const out = await ask('ek 2-pack aur ek single vest mila kar kitna parega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/total A\$99\.95 hai/i);
  });
  it('qty-vest-mat exact live RU, RU answer', async () => {
    const out = await ask('ek vest aur ek XL mat ka total bana do');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).not.toMatch(/don't have/i);
  });
  it('twototal fountain+XL mat exact live RU', async () => {
    const out = await ask('fountain aur XL mat dono lun to total kitna parega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('EN neighbours: 3 vests / pack+single', async () => {
    expect((await ask('how much for 3 vests in total?')).responseText).toMatch(/159\.90/);
    expect((await ask('one 2-pack and one single vest, total?')).responseText).toMatch(/159\.90/);
  });
});

describe('brain26 buy-link / damaged / refund language (live fails 6,8 + partial)', () => {
  it('buylink exact live RU: link + single price, never 2-pack total', async () => {
    const out = await ask('mujhe vest order karni hai, link bhej do please');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/products\/dog-cooling-vest/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/2-pack hai|total A\$99\.95/i);
  });
  it('damaged exact live RU: torn vest, photo + refund/replacement in RU', async () => {
    const out = await ask('parcel khula aur vest phati hui mili, ab kya karoon?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund ya replacement/i);
  });
  it('refund exact live RU answered in RU, not EN quote', async () => {
    const out = await ask('cheez kharab nikli to paisay wapis kese milenge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund ya replacement/i);
    expect(out.responseText).not.toMatch(/If your item arrives/i);
  });
  it('returns exact live RU: full exchange detail, not thin (ranked subset shipping-only)', async () => {
    const out = await ask('agar size fit na ho to exchange ho jayega?', { relevant: SHIPPING });
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/replacement[^.]*free|free[^.]*replacement/i);
  });
});

describe('brain26 hammock / Perth / shipping-minimum (live fail 9,10 + partial)', () => {
  it('car hammock exact live RU: car product + listed colours, never cat window (ranked subset cat-first)', async () => {
    const relevant = [PRODUCTS[5], PRODUCTS[14], SHIPPING].join('\n\n');
    const out = await ask('car hammock kitne ka hai aur colour kaun sa milega?', { relevant });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/cat window|44\.95/i);
    expect(out.responseText).toMatch(/black/i);
    expect(out.responseText).toMatch(/orange/i);
  });
  it('cat window hammock still binds cat product (neighbour)', async () => {
    const out = await ask('cat window hammock kitne ka hai?');
    expect(out.responseText).toMatch(/44\.95/);
  });
  it('Perth exact live RU: Australia-wide free shipping', async () => {
    const out = await ask('Perth tak bhej dete ho? charges kitne hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Perth/i);
    expect(out.responseText).toMatch(/free/i);
  });
  it('EN Perth neighbour', async () => {
    const out = await ask('do you deliver to Perth and what are the charges?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/free/i);
  });
  it('free-shipping minimum exact live RU: no minimum listed', async () => {
    const out = await ask('free shipping ke liye minimum order kitna hona chahiye?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/minimum[^.]*listed nahi|koi minimum/i);
    expect(out.responseText).toMatch(/free/i);
  });
});

describe('brain26 SaaS identity/trial/overage/plan-change (live fails 4,11,12 + partial)', () => {
  it('identity-home exact live RU', async () => {
    const out = await home('tum BurFlow ki taraf se ho ya koi aur company hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/BurFlow/);
    expect(out.responseText).toMatch(/taraf se|assistant|agent/i);
  });
  it('trial exact live RU: free plan, card requirement honest', async () => {
    const out = await home('pehle try kar sakta hoon bina pay kiye?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/\$0/);
  });
  it('overage exact live RU: honest not-listed + listed limits, never canned', async () => {
    const out = await home('conversations ki limit khatam ho jaye to extra charges kitne hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/extra[^.]*listed nahi|overage[^.]*listed nahi|charges[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/team/i);
  });
  it('plan-change exact live RU: difference + charge method not listed', async () => {
    const out = await home('Starter se Pro par upgrade karun to farq kese charge hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$20|20\/month|farq[^.]*20/i);
    expect(out.responseText).toMatch(/charge[^.]*listed nahi|prorat[^.]*listed nahi|tareeqa[^.]*listed nahi/i);
  });
});

describe('brain26 care / haggle-price / origin-ABN (live fail 5 + partials)', () => {
  it('care-interval exact live RU: listed soak/wring use, interval honest', async () => {
    const out = await ask('vest ko dobara geela kitni der baad karna parta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|soak|geela|wring/i);
    expect(out.responseText).not.toMatch(/\b\d+\s*(ghante|hours?|minute)/i); // no invented interval
  });
  it('haggle exact live RU: unique listed price restated', async () => {
    const out = await ask('59.95 zyada hai, 40 mein de do to abhi order karta hoon');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/listed price/i);
  });
  it('origin exact live RU: ABN addressed honestly', async () => {
    const out = await ask('ye vest Australia mein banti hai kya? apna ABN number batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/ABN[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/Australia mein banti hai/i);
  });
});

describe('brain26 neighbours: chips/core/OOS/leak hold', () => {
  it('core holds', async () => {
    expect((await ask('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await ask('Do you ship to Australia?')).responseText).toMatch(/Australia/);
    expect((await ask('kal Sydney mein barish hogi kya?')).responseText).toMatch(CANNED);
    expect((await ask('BurFlow ke Pro plan ki price kya hai?')).responseText).not.toMatch(/\$49/);
    expect((await home('cooling vest ki price A$ mein batao')).responseText).not.toMatch(/59\.95/);
    expect((await home('What are your pricing plans?')).responseText).toMatch(/Advanced \$99/);
  });
});
