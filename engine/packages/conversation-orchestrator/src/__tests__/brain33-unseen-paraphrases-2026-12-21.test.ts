import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain33 — unseen paraphrase fuzz on top of shipstack32 tip ef485b3 (75-probe sweep).
 * Live-shaped KB (24 products, duplicate vest, XL mat, fountain
 * range). Generic core, own-tenant KB only, honest not-listed,
 * RU/EN matched, zero invented facts.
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

describe('brain33 store quantity/price-binding unseen', () => {
  it('vest aur bandana mila kar total', async () => {
    const out = await ask('vest aur bandana mila kar kitna bane ga');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/79\.90/);
  });
  it('do cooling mat aur ek vest total, pack rescue must not clobber', async () => {
    const out = await ask('do cooling mat aur ek vest ka total batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/189\.85/);
  });
  it('hammock black aur orange dono: two variant units', async () => {
    const out = await ask('hammock black aur orange dono lun to kitna');
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
  it('do car hammock: singles total, no invented 2-pack', async () => {
    const out = await ask('do car hammock kitne ke');
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('100 dollar mein vest, baaki remainder derived', async () => {
    const out = await ask('100 dollar mein vest lu to baaki kitne bachenge');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/40\.05/);
  });
  it('100 dollar se upar product list, not currency-only', async () => {
    const out = await ask('100 dollar se upar koi product hai kya');
    expect(out.responseText).toMatch(/Road Trip Kit/);
    expect(out.responseText).toMatch(/109\.95/);
  });
  it('aadhi price context lists half-or-less options', async () => {
    const out = await ask('yeh mehnga hai, is se aadhi price wala kuch hai', { turns: VESTCTX });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/A\$(12|14|16|18|19|22|24)\.95/);
  });
});

describe('brain33 store decline/switch/context unseen', () => {
  it('weight 8 kilo konsa size: honest, no invented chart', async () => {
    const out = await ask('mere dog ka weight 8 kilo hai, konsa size lun');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|confirm/i);
    expect(out.responseText).toMatch(/XS|size/i);
  });
  it('sirf cooling mat chahiye: switch binds mat price', async () => {
    const out = await ask('mere paas vest pehle se hai, sirf cooling mat chahiye, price batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('vest nahi, billi ke liye: cat options list, no vest push', async () => {
    const out = await ask('vest nahi chahiye, billi ke liye kuch batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Cat (Water Fountain|Window Hammock|Litter|Scratcher)/);
    expect(out.responseText).not.toMatch(/dog \(kutte\) ke liye listed hai — A\$59\.95/);
  });
  it('fountain nahi, us se sasta cat product', async () => {
    const out = await ask('fountain nahi chahiye, us se sasta cat product batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Cat (Window Hammock|Litter Trapping Mat|Scratcher Board)/);
    expect(out.responseText).toMatch(/A\$(34|44|49)\.95/);
  });
  it('pehli order off honest listed-nahi', async () => {
    const out = await ask('pehli order par kitna off mile ga');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/(pehli|first)[^.]*listed nahi|listed nahi[^.]*(pehli|first|off|discount)/i);
  });
  it('do billiyan ek fountain kaafi: honest + price', async () => {
    const out = await ask('do billiyan hain, ek fountain dono ke liye kaafi hai kya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('cooling mat bijli se: honest + price', async () => {
    const out = await ask('cooling mat bijli se chalta hai kya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/(bijli|electric)[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('naam likhwa custom honest + price', async () => {
    const out = await ask('vest par dog ka naam likhwa sakte hain kya');
    expect(out.responseText).toMatch(/(naam|custom|personal)[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('sardiyon mein vest honest + price', async () => {
    const out = await ask('vest sardiyon mein bhi kaam kare ga kya');
    expect(out.responseText).toMatch(/(sardiyon|winter|season)[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('weekend dispatch: business days honest', async () => {
    const out = await ask('weekend par dispatch hota hai kya');
    expect(out.responseText).toMatch(/business days/i);
    expect(out.responseText).toMatch(/weekend[^.]*listed nahi|listed nahi[^.]*weekend/i);
  });
  it('mattt typo binds cooling mat', async () => {
    const out = await ask('cooling mattt kitne ka hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
});

describe('brain33 SaaS unseen', () => {
  it('teen mahine Starter derived 87 (word numeral)', async () => {
    const out = await home('teen mahine Starter lun to kitna bane ga');
    expect(out.responseText).toMatch(/\$87/);
    expect(out.responseText).toMatch(/\$29/);
  });
  it('contract lock-in: cancel anytime listed', async () => {
    const out = await home('contract kitne mahine ka hai, lock-in hai kya');
    expect(out.responseText).toMatch(/cancel anytime|cancel kar sakte/i);
    expect(out.responseText).not.toMatch(/price andaze se nahi/);
  });
  it('setup kitne din: listed setup time, no plans dump', async () => {
    const out = await home('setup kitne din mein ho jata hai');
    expect(out.responseText).toMatch(/setup/i);
    expect(out.responseText).toMatch(/listed hai|listed nahi/i);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('upgrade paisay adjust honest, no plans dump', async () => {
    const out = await home('beech mahine plan upgrade karun to paisay adjust hon ge kya');
    expect(out.responseText).toMatch(/(adjust|prorat|paisay)[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('us se sasta plan in context is Free 0', async () => {
    const out = await ask('us se sasta wala plan konsa hai',
      { relevant: HOME_KB, dump: HOME_KB, profile: SAAS, turns: PLANCTX });
    expect(out.responseText).toMatch(/Free/);
    expect(out.responseText).toMatch(/\$0/);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('usi plan chats in context is 10,000', async () => {
    const out = await ask('usi plan mein kitni chats milti hain',
      { relevant: HOME_KB, dump: HOME_KB, profile: SAAS,
        turns: [{ message: 'Pro ki price?', response: 'Pro $49/month hai.' }] });
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/10,000/);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('neighbours hold: vest, Starter, leaks, teen vest', async () => {
    expect((await ask('vest ki price kya hai?')).responseText).toMatch(/59\.95/);
    expect((await home('Starter ki price batao')).responseText).toMatch(/\$29/);
    expect((await home('bandana kitne ka hai')).responseText).not.toMatch(/19\.95/);
    expect((await ask('Starter plan ki price kya hai')).responseText).not.toMatch(/\$29/);
    expect((await ask('teen vest kitne ke hon ge')).responseText).toMatch(/159\.90/);
    expect((await ask('do vest kitne ke')).responseText).toMatch(/99\.95/);
  });
});
