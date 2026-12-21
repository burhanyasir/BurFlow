import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain35 — unseen paraphrase fuzz on top of shipstack33 tip e28d516 (83-probe sweep).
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
const VESTCTX=[{message:'vest ki price kya hai?',response:'Dog Cooling Vest ki listed price A$59.95 hai.'}];
const MATCTX=[{message:'cooling mat ki price?',response:'XL Pet Cooling Mat ki listed price A$64.95 hai.'}];
const PROCTX=[{message:'Pro ki price?',response:'Pro $49/month hai.'}];
const STARTERCTX=[{message:'Starter ki price?',response:'Starter $29/month hai.'}];

describe('brain35 store quantity/price-binding unseen', () => {
  it('vest chor do sirf bandana+brush total excludes vest', async () => {
    const out = await ask('vest chor do, sirf bandana aur brush ka total batao');
    expect(out.responseText).toMatch(/42\.90/);
    expect(out.responseText).not.toMatch(/99\.95|142\.85/);
  });
  it('ek vest ek bandana ek brush teeno total', async () => {
    const out = await ask('ek vest, ek bandana aur ek brush, teeno ka total');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/102\.85/);
  });
  it('vest 2-pack aur ek aur vest total 159.90', async () => {
    const out = await ask('vest 2-pack aur ek aur vest lun to total');
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('ek darjan bandana = 12x total', async () => {
    const out = await ask('ek darjan bandana kitne ke hon ge');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/239\.40/);
  });
  it('vest XS aur XL dono: two units total', async () => {
    const out = await ask('vest XS aur XL dono lun to kitna bane ga');
    expect(out.responseText).toMatch(/99\.95|119\.90/);
    expect(out.responseText).not.toMatch(/^Dog Cooling Vest[^.]*A\$59\.95 hai\.$/);
  });
  it('50 se 80 beech range list in-range only', async () => {
    const out = await ask('50 se 80 dollar ke beech koi product hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/A\$(54|59|64|79)\.95/);
    expect(out.responseText).not.toMatch(/A\$12\.95/);
  });
  it('30 se zyada 60 se kam range respects lower bound', async () => {
    const out = await ask('30 dollar se zyada aur 60 se kam wala kuch batao');
    expect(out.responseText).toMatch(/A\$(34|39|44|49|54|59)\.95/);
    expect(out.responseText).not.toMatch(/A\$(12|14|16|18|19|22|24)\.95/);
  });
  it('vest se mehenga product list, not discount composer', async () => {
    const out = await ask('vest se mehenga koi product hai kya');
    expect(out.responseText).toMatch(/A\$(64|79|99|109)\.95/);
    expect(out.responseText).not.toMatch(/bachat available/);
  });
  it('mat se sasta dog product list', async () => {
    const out = await ask('cooling mat se sasta dog product batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Dog|Bandana|Brush/);
    expect(out.responseText).toMatch(/A\$(12|18|19|22|24|29|49|59)\.95/);
  });
  it('billi sab se mehenga is cat product, not dog kit', async () => {
    const out = await ask('billi ke liye sab se mehenga product konsa hai');
    expect(out.responseText).toMatch(/Cat Water Fountain/);
    expect(out.responseText).not.toMatch(/Road Trip Kit/);
  });
  it('sab products price list', async () => {
    const out = await ask('sab products ki price list bhejo');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/19\.95|64\.95|79\.95/);
  });
  it('mat stated price confirm 64.95', async () => {
    const out = await ask('mat 64.95 wala hi hai na, confirm karo');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('context us se mehenga lists pricier than mat', async () => {
    const out = await ask('us se mehenga wala kuch hai kya', { turns: MATCTX });
    expect(out.responseText).toMatch(/A\$(79|99|109)\.95/);
    expect(out.responseText).not.toMatch(/bachat available|Samajh sakta hoon/);
  });
  it('context mat ka bhi bata do binds mat', async () => {
    const out = await ask('acha cooling mat ka bhi bata do', { turns: VESTCTX });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
});

describe('brain35 store honest-specific unseen', () => {
  it('vest ke sath bandana free honest + prices', async () => {
    const out = await ask('vest ke sath bandana free hai kya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/free[^.]*listed nahi|listed nahi[^.]*free/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('59.95 mein kya kya mile ga honest included', async () => {
    const out = await ask('59.95 mein vest ke sath kya kya mile ga');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/listed nahi|shamil/i);
  });
  it('vest geela ya sookha: listed soak how-to quoted', async () => {
    const out = await ask('vest geela kar ke pehnana hai ya sookha pehnana hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/soak|geela|pani|water/i);
  });
  it('mat fold / bandana dhul / vest walk honest + price', async () => {
    const a = await ask('cooling mat fold ho jata hai kya');
    expect(a.responseText).toMatch(/(fold)[^.]*listed nahi/i);
    expect(a.responseText).toMatch(/64\.95/);
    const b = await ask('bandana dhul sakta hai kya');
    expect(b.responseText).toMatch(/(dhul|wash)[^.]*listed nahi/i);
    expect(b.responseText).toMatch(/19\.95/);
    const c = await ask('vest pehna kar walk par le ja sakte hain kya');
    expect(c.responseText).toMatch(/(walk)[^.]*listed nahi/i);
    expect(c.responseText).toMatch(/59\.95/);
  });
  it('vest sookh time honest not bare price', async () => {
    const out = await ask('vest kitni dair mein sookh jata hai');
    expect(out.responseText).toMatch(/(sookh|dry)[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('boodhe dog suitability honest', async () => {
    const out = await ask('boodhe dog ke liye vest theek rahe ga kya');
    expect(out.responseText).toMatch(/(boodh|senior|umar)[^.]*listed nahi|listed nahi[^.]*(boodh|senior)/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('billi aur dog dono options list', async () => {
    const out = await ask('ghar mein billi aur dog dono hain, dono ke liye kuch batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Cat/);
    expect(out.responseText).toMatch(/Dog/);
  });
  it('galat address order route honest', async () => {
    const out = await ask('order mein galat address likh diya hai, kya karun');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/address/i);
    expect(out.responseText).toMatch(/listed nahi|team/i);
  });
  it('order ke baad size change route, not size ask', async () => {
    const out = await ask('order ke baad size M ki jagah XL kar sakte hain kya');
    expect(out.responseText).toMatch(/listed nahi|exchange|team/i);
    expect(out.responseText).not.toMatch(/weight \(kg\) aur chest/);
  });
  it('combine orders / registration / loyalty / referral honest', async () => {
    const a = await ask('do alag order ek sath combine ho sakte hain kya');
    expect(a.responseText).not.toMatch(CANNED);
    expect(a.responseText).toMatch(/(combine|merge)[^.]*listed nahi/i);
    const b = await ask('company ka registration number kya hai');
    expect(b.responseText).not.toMatch(CANNED);
    expect(b.responseText).toMatch(/(registration)[^.]*listed nahi/i);
    const c = await ask('loyalty points milte hain kya har order par');
    expect(c.responseText).not.toMatch(CANNED);
    expect(c.responseText).toMatch(/(loyalty|points)[^.]*listed nahi/i);
    const d = await ask('dost ko refer karun to discount mile ga kya');
    expect(d.responseText).toMatch(/(refer)[^.]*listed nahi/i);
  });
  it('vest vs mat comparison names both prices', async () => {
    const out = await ask('vest aur cooling mat mein se garmi ke liye konsa behtar hai');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
  });
});

describe('brain35 SaaS unseen', () => {
  it('Free plan team members binds own number, not Starter 5', async () => {
    const out = await home('Free plan mein team members kitne hote hain');
    expect(out.responseText).not.toMatch(/Free plan mein 5 team/);
    expect(out.responseText).toMatch(/1 team|listed nahi/i);
  });
  it('Pro support priority listed, no plans dump', async () => {
    const out = await home('Pro plan mein support kesa milta hai');
    expect(out.responseText).toMatch(/priority support/i);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('Starter priority support honest no, email listed', async () => {
    const out = await home('Starter mein priority support hai kya');
    expect(out.responseText).toMatch(/email support/i);
    expect(out.responseText).not.toMatch(/^Ji, support Starter/);
  });
  it('plan pause honest, no plans dump', async () => {
    const out = await home('plan ek mahina pause kar sakte hain kya');
    expect(out.responseText).toMatch(/(pause)[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('voice call honest not-listed', async () => {
    const out = await home('agent voice call par baat kar sakta hai kya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/(voice|call)[^.]*listed nahi/i);
  });
  it('context us se upar wala plan is Advanced 99', async () => {
    const out = await ask('aur us se upar wala plan konsa hai',
      { relevant: HOME_KB, dump: HOME_KB, profile: SAAS, turns: PROCTX });
    expect(out.responseText).toMatch(/Advanced/);
    expect(out.responseText).toMatch(/\$99/);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('context usi plan knowledge bases 5', async () => {
    const out = await ask('usi plan mein knowledge bases kitni hain',
      { relevant: HOME_KB, dump: HOME_KB, profile: SAAS, turns: STARTERCTX });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/\b5\b/);
  });
  it('sab se zyada chats wala plan Advanced 25,000', async () => {
    const out = await home('sab se zyada chats wala plan konsa hai');
    expect(out.responseText).toMatch(/Advanced/);
    expect(out.responseText).toMatch(/25,000/);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('nahi Advanced nahi, Pro chats 10,000', async () => {
    const out = await home('nahi Advanced nahi chahiye, Pro mein kitni chats hain');
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/10,000/);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('pricing chor do features only', async () => {
    const out = await home('pricing chor do, sirf features batao');
    expect(out.responseText).toMatch(/widget|analytics|handoff|knowledge/i);
    expect(out.responseText).not.toMatch(/Plans ye hain: Free/);
  });
  it('neighbours hold: vest, Starter, leaks, do vest, overage', async () => {
    expect((await ask('vest ki price kya hai?')).responseText).toMatch(/59\.95/);
    expect((await home('Starter ki price batao')).responseText).toMatch(/\$29/);
    expect((await home('bandana kitne ka hai')).responseText).not.toMatch(/19\.95/);
    expect((await ask('Starter plan ki price kya hai')).responseText).not.toMatch(/\$29/);
    expect((await ask('do vest kitne ke')).responseText).toMatch(/99\.95/);
    expect((await ask('teen vest kitne ke hon ge')).responseText).toMatch(/159\.90/);
  });
});
