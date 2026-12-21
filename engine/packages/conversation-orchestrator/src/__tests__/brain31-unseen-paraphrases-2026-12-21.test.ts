import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain31 — unseen paraphrase fuzz on top of shipstack30 tip ccc6760 (75-probe sweep).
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

describe('brain31 quantity/switch/size unseen', () => {
  it('2-pack do dafa total 199.90', async () => {
    const out = await ask('2-pack do dafa lun to kitne ke paren ge');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/199\.90/);
  });
  it('mat aur vest dono 130 se zyada: comparison total', async () => {
    const out = await ask('mat aur vest dono lun to 130 se zyada bane ga kya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).toMatch(/kam/i);
  });
  it('ek vest do doston baantna: share of single, not 2-pack', async () => {
    const out = await ask('ek vest do doston mein baantna hai, har ek kitna de ga');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/29\.9[78]/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('har mahina vest saal kharcha derived', async () => {
    const out = await ask('har mahina ek vest lun to saal ka kharcha kitna');
    expect(out.responseText).toMatch(/719\.40/);
  });
  it('fountain ki jagah mat: switch to mat', async () => {
    const out = await ask('fountain ki jagah cooling mat batao');
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
  it('vest XL stock: XL is listed (variant dedupe truncation)', async () => {
    const out = await ask('vest XL size stock mein hai kya');
    expect(out.responseText).toMatch(/XL/);
    expect(out.responseText).not.toMatch(/XL size[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/XS/);
  });
  it('mat ka nahi vest size: full size list incl XL', async () => {
    const out = await ask('mat ka nahi, vest ka size batao');
    expect(out.responseText).toMatch(/XS/);
    expect(out.responseText).toMatch(/XL/);
  });
  it('hammok typo: both hammocks listed', async () => {
    const out = await ask('hammok ki price batao');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
});

describe('brain31 store specific unseen', () => {
  it('material / swimming specific honest + price', async () => {
    const a = await ask('vest ka material kya hai');
    expect(a.responseText).toMatch(/material[^.]*listed nahi/i);
    expect(a.responseText).toMatch(/59\.95/);
    const b = await ask('dog ko vest pehna kar swimming kara sakta hun');
    expect(b.responseText).not.toMatch(CANNED);
    expect(b.responseText).toMatch(/swimming[^.]*listed nahi/i);
  });
  it('order cancel route, no KB dump', async () => {
    const out = await ask('mera order cancel karna hai');
    expect(out.responseText).not.toMatch(/Shipping policy We ship/);
    expect(out.responseText).toMatch(/cancel/i);
    expect(out.responseText).toMatch(/order number|team/i);
  });
  it('order number given: acknowledged, no re-ask', async () => {
    const out = await ask('mera order number 12345 hai, status batao');
    expect(out.responseText).toMatch(/12345/);
    expect(out.responseText).toMatch(/team|tracking/i);
    expect(out.responseText).not.toMatch(/apna order number aur/i);
  });
  it('name intro greeted by name + price', async () => {
    const out = await ask('mera naam Ali hai, mujhe vest chahiye');
    expect(out.responseText).toMatch(/Ali/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('bestseller colour popularity honest', async () => {
    const out = await ask('vest ka konsa colour sab se zyada bikta hai');
    expect(out.responseText).toMatch(/(bikta|popular|sales)[^.]*listed nahi/i);
  });
  it('dog gift best product recommends dog product', async () => {
    const out = await ask('dog ke gift ke liye best product batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/A\$\d/);
    expect(out.responseText).toMatch(/dog/i);
    expect(out.responseText).not.toMatch(/gift lene wale ka delivery address/i);
  });
  it('cat ke liye kya hai: cat catalogue list', async () => {
    const out = await ask('cat ke liye kya kya hai tumhare paas');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Cat Water Fountain/);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('bandana size: sizes listed-nahi honest + price', async () => {
    const out = await ask('bandana ka size kya hai, dog ke gale mein fit hoga');
    expect(out.responseText).toMatch(/size[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/19\.95/);
  });
  it('apna naam batao identity', async () => {
    const out = await ask('apna naam batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/WagBreeze|assistant/i);
  });
  it('aadhi price discount honest + listed price', async () => {
    const out = await ask('vest aadhi price par mil jayega kya');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/discount|aadhi/i);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('context wahi wala pehle bataya repeats price', async () => {
    const out = await ask('wahi wala jo pehle bataya tha, uski price phir batao', { turns: ctxTurns });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('brain31 SaaS unseen', () => {
  it('Pro saal bhar derived 588 + monthly listed', async () => {
    const out = await home('Pro plan saal bhar ka kitna pare ga');
    expect(out.responseText).toMatch(/\$588/);
    expect(out.responseText).toMatch(/49/);
  });
  it('team 5 Starter exact fit / 3000 chats Starter fit', async () => {
    const a = await home('team ke 5 banday hain, Starter chal jayega kya');
    expect(a.responseText).not.toMatch(CANNED);
    expect(a.responseText).toMatch(/Starter/);
    expect(a.responseText).toMatch(/5/);
    const b = await home('mahina 3000 chats hain, Starter chalega ya Pro lena pare ga');
    expect(b.responseText).not.toMatch(CANNED);
    expect(b.responseText).toMatch(/Starter/);
    expect(b.responseText).toMatch(/3,?000/);
  });
  it('ek website sab se sasta: Free first', async () => {
    const out = await home('meri ek hi website hai, sab se sasta plan konsa pare ga');
    expect(out.responseText).toMatch(/Free/);
    expect(out.responseText).toMatch(/\$0/);
  });
  it('raat ko jawab 24/7 honest', async () => {
    const out = await home('agent raat ko bhi jawab de ga ya sirf din mein');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/raat|24\/7|listed nahi/i);
  });
  it('demo dikhao pehle: demo route not plans dump', async () => {
    const out = await home('pehle demo dikhao, phir plan lun ga');
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/email|phone|book/i);
  });
  it('Pakistan payment: Whop listed, country honest', async () => {
    const out = await home('Pakistan se payment kar sakta hun kya');
    expect(out.responseText).toMatch(/Whop/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Product page ke checkout/);
  });
  it('downgrade specific honest', async () => {
    const out = await home('baad mein plan downgrade kar sakta hun kya');
    expect(out.responseText).toMatch(/downgrade/i);
    expect(out.responseText).toMatch(/listed nahi|cancel/i);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('feature kis plan: binding listed-nahi + feature listed', async () => {
    const a = await home('human handoff kis plan mein milta hai');
    expect(a.responseText).toMatch(/handoff/i);
    expect(a.responseText).toMatch(/plan[^.]*listed nahi|listed nahi[^.]*plan/i);
    const b = await home('analytics kis plan mein milti hai');
    expect(b.responseText).toMatch(/analytics/i);
    expect(b.responseText).toMatch(/plan[^.]*listed nahi|listed nahi[^.]*plan/i);
  });
  it('Strter typo plan price specific', async () => {
    const out = await home('Strter plan ki price batao');
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).not.toMatch(/Advanced \$99\/month\. Bata dein/);
  });
  it('WhatsApp nahi sirf website konsa plan: plan+price', async () => {
    const out = await home('WhatsApp nahi chahiye, sirf website chat chahiye, konsa plan lun');
    expect(out.responseText).toMatch(/widget|website/i);
    expect(out.responseText).toMatch(/Free|Starter/);
    expect(out.responseText).toMatch(/\$0|\$29/);
  });
  it('2 saal contract discount specific honest', async () => {
    const out = await home('2 saal ka contract lun to discount mile ga kya');
    expect(out.responseText).toMatch(/contract|saal/i);
    expect(out.responseText).toMatch(/discount[^.]*listed nahi|listed nahi[^.]*discount/i);
    expect(out.responseText).toMatch(/monthly|cancel/i);
  });
  it('neighbours hold: vest, Starter, leaks', async () => {
    expect((await ask('vest ki price kya hai?')).responseText).toMatch(/59\.95/);
    expect((await home('Starter ki price batao')).responseText).toMatch(/\$29/);
    expect((await home('bandana kitne ka hai')).responseText).not.toMatch(/19\.95/);
    expect((await ask('Starter plan ki price kya hai')).responseText).not.toMatch(/\$29/);
  });
});
