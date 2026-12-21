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
const VESTCTX = [{ message: 'vest ki price kya hai?', response: 'Dog Cooling Vest ki listed price A$59.95 hai.' }];
const MATCTX = [{ message: 'cooling mat ki price?', response: 'XL Pet Cooling Mat ki listed price A$64.95 hai.' }];
const PLANCTX = [{ message: 'Starter ki price?', response: 'Starter $29/month hai.' }];

describe('brain32 store quantity/price-binding unseen', () => {
  it('teen vest: cheapest combo total, not canned', async () => {
    const out = await ask('teen vest kitne ke hon ge');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('2-pack per vest derived', async () => {
    const out = await ask('vest 2-pack mein per vest kitna parta hai');
    expect(out.responseText).toMatch(/49\.9[78]/);
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('single aur 2-pack farq is difference not sum', async () => {
    const out = await ask('single vest aur 2-pack mein kitna farq hai');
    expect(out.responseText).toMatch(/40\.00/);
    expect(out.responseText).not.toMatch(/159\.90/);
  });
  it('sab se mehnga product is the kit', async () => {
    const out = await ask('sab se mehnga product konsa hai');
    expect(out.responseText).toMatch(/Road Trip Kit/);
    expect(out.responseText).toMatch(/109\.95/);
  });
  it('do fountain premium binds premium variant price', async () => {
    const out = await ask('do fountain premium kitne ke');
    expect(out.responseText).toMatch(/189\.90/);
    expect(out.responseText).not.toMatch(/159\.90/);
  });
  it('currency: Australian dollar, not rupee', async () => {
    const out = await ask('vest ki price dollar mein hai ya rupee mein');
    expect(out.responseText).toMatch(/Australian dollar|AUD/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('doosra wala vest lists other vest options', async () => {
    const out = await ask('doosra wala vest dikhao, pehla wala nahi');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('brain32 store decline/context unseen', () => {
  it('GST honest listed-nahi + price', async () => {
    const out = await ask('kya vest par GST included hai');
    expect(out.responseText).toMatch(/GST[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('kitne ghante thanda honest + price', async () => {
    const out = await ask('vest kitne ghante thanda rakhta hai');
    expect(out.responseText).toMatch(/(ghante|duration|thanda)[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('country bana honest, no origin claim', async () => {
    const out = await ask('vest kis country mein bana hai');
    expect(out.responseText).toMatch(/(country|origin|bana)[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/China|made in Australia/i);
  });
  it('kal mil jayega: listed estimate, no tomorrow promise', async () => {
    const out = await ask('order aaj karun to kal mil jayega kya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/7-17|1-3/);
    expect(out.responseText).toMatch(/kal[^.]*listed nahi|listed nahi[^.]*kal/i);
  });
  it('retun typo returns policy', async () => {
    const out = await ask('retun policy kya hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/30|exchange/i);
  });
  it('doosri cheez jo batayi thi switches back in context', async () => {
    const out = await ask('nahi wo nahi, doosri cheez jo batayi thi',
      { turns: [...VESTCTX, ...MATCTX] });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('us se sasta in context lists cheaper listed options', async () => {
    const out = await ask('us se sasta kuch hai kya', { turns: MATCTX });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/A\$(12|14|16|18|19|22|24|29|34|39|44|49|54|59)\.95/);
  });
  it('shukriya baad mein order: polite close, no order push', async () => {
    const out = await ask('shukriya, baad mein order karun ga');
    expect(out.responseText).not.toMatch(/konsa product order|Paw Cleaner Cup —/i);
    expect(out.responseText).toMatch(/shukriya|khushi|jab|koi baat nahi/i);
  });
});

describe('brain32 SaaS unseen', () => {
  it('Starter saal ka total derived 348', async () => {
    const out = await home('Starter saal ka total kitna bane ga');
    expect(out.responseText).toMatch(/\$348/);
    expect(out.responseText).toMatch(/\$29/);
  });
  it('6 mahine Pro derived 294', async () => {
    const out = await home('6 mahine Pro lun to kitna');
    expect(out.responseText).toMatch(/\$294/);
    expect(out.responseText).toMatch(/\$49/);
  });
  it('plan nahi sirf demo: demo route, no plans dump', async () => {
    const out = await home('plan nahi chahiye, sirf demo chahiye');
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/email|phone/i);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('sab se mehnga plan Advanced 99', async () => {
    const out = await home('sab se mehnga plan konsa hai');
    expect(out.responseText).toMatch(/Advanced/);
    expect(out.responseText).toMatch(/\$99/);
  });
  it('20 dollar budget: Free fits, Starter over budget', async () => {
    const out = await home('20 dollar mahina budget hai konsa plan aa jayega');
    expect(out.responseText).toMatch(/Free/);
    expect(out.responseText).toMatch(/\$0/);
    expect(out.responseText).toMatch(/Starter[^.]*(\$29|budget)/i);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('us se agla plan in context is Pro 49', async () => {
    const out = await ask('us se agla plan kitne ka hai',
      { relevant: HOME_KB, dump: HOME_KB, profile: SAAS, turns: PLANCTX });
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('usi plan team count in context is 5', async () => {
    const out = await ask('usi plan mein team kitne banday aa sakte hain',
      { relevant: HOME_KB, dump: HOME_KB, profile: SAAS, turns: PLANCTX });
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(out.responseText).not.toMatch(/Team plan yahan listed nahi/);
  });
  it('website data kese seekhta: scan/knowledge listed', async () => {
    const out = await home('meri website ka data agent kese seekhta hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/scan|website knowledge|knowledge base/i);
  });
  it('office kahan specific honest', async () => {
    const out = await home('aap ki company kahan hai, office kahan hai');
    expect(out.responseText).toMatch(/(office|company|address)[^.]*listed nahi/i);
  });
  it('neighbours hold: vest, Starter, leaks', async () => {
    expect((await ask('vest ki price kya hai?')).responseText).toMatch(/59\.95/);
    expect((await home('Starter ki price batao')).responseText).toMatch(/\$29/);
    expect((await home('bandana kitne ka hai')).responseText).not.toMatch(/19\.95/);
    expect((await ask('Starter plan ki price kya hai')).responseText).not.toMatch(/\$29/);
    expect((await ask('teen bandana kitne ke')).responseText).toMatch(/59\.85/);
  });
});
