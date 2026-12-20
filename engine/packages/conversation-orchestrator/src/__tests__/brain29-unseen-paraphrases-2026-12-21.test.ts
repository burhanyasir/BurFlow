import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain29 — unseen paraphrase fuzz on top of shipstack28 tip 25a738c.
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

describe('brain29 quantity/budget unseen', () => {
  it('half dozen / adha darjan bandana = 6x total', async () => {
    expect((await ask('half dozen bandanas kitne ke?')).responseText).toMatch(/119\.70/);
    const out = await ask('adha darjan bandana chahiye total batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/119\.70/);
  });
  it('ek vest aur ek mat parega = both bound total', async () => {
    const out = await ask('ek vest aur ek mat kitne ka parega');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.90/);
  });
  it('chaar bandana + ek paw cleaner hisaab', async () => {
    const out = await ask('chaar bandana aur ek paw cleaner hisaab do');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/104\.75/);
  });
  it('2-pack ke sath bandana add total (vest ctx)', async () => {
    const out = await ask('2-pack ke sath ek bandana add karun to total?', { turns: ctxTurns });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/119\.90/);
  });
  it('do alag vs 2-pack bachat figure', async () => {
    const out = await ask('do alag vest lun ya 2-pack, kitni bachat hogi?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/bachat/i);
  });
  it('budget 60 vest fit / 100 mein vest ke sath aur kya', async () => {
    const fit = await ask('mera budget 60 dollar hai, vest aa jayega is mein?');
    expect(fit.responseText).not.toMatch(CANNED);
    expect(fit.responseText).toMatch(/59\.95/);
    const rest = await ask('100 dollar mein vest ke sath aur kya aa sakta hai?');
    expect(rest.responseText).not.toMatch(CANNED);
    expect(rest.responseText).toMatch(/40\.05/);
    expect(rest.responseText).toMatch(/19\.95|24\.95|29\.95|34\.95|39\.95/);
  });
  it('aadha paisa abhi aadha delivery: split-payment honest, not shipping', async () => {
    const out = await ask('vest aadha paisa abhi aadha delivery par chalega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/qist|installment|aadha|split/i);
  });
});

describe('brain29 decline matrix unseen', () => {
  it('named code chalega: code honest, never confirmed', async () => {
    const out = await ask('WAGBREEZE10 code chalega checkout par?');
    expect(out.responseText).toMatch(/code[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/chalega|chal jayega|apply ho jayega/i);
  });
  it('ABN number: specific honest, no invented ABN', async () => {
    const out = await ask('ABN number batao apna');
    expect(out.responseText).toMatch(/ABN[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/\b\d{2}\s\d{3}\s\d{3}\s\d{3}\b/);
  });
  it('stock piece / restock: count+date honest', async () => {
    const stock = await ask('vest ke kitne piece stock mein bache hain?');
    expect(stock.responseText).toMatch(/stock[^.]*listed nahi/i);
    const restock = await ask('XL vest kab restock hoga?');
    expect(restock.responseText).toMatch(/restock[^.]*listed nahi/i);
  });
  it('gift wrapping free: wrap honest, not shipping/gift-address', async () => {
    const out = await ask('gift wrapping free hai kya?');
    expect(out.responseText).toMatch(/wrap[^.]*listed nahi/i);
  });
  it('most popular / top rated: ranking honest + options', async () => {
    for (const m of ['most popular item konsa hai?', 'top rated product kya hai yahan?']) {
      const out = await ask(m);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/listed nahi/i);
      expect(out.responseText).toMatch(/59\.95|79\.95|64\.95|19\.95|24\.95/);
    }
  });
  it('sab se mehenga product = priciest listed, not haggle', async () => {
    const out = await ask('sab se mehenga product konsa hai?');
    expect(out.responseText).toMatch(/109\.95/);
    expect(out.responseText).not.toMatch(/bachat/i);
  });
});

describe('brain29 greeting/filler/negation unseen', () => {
  it('assalamualaikum bhai mid-convo: greeting not canned', async () => {
    const out = await ask('assalamualaikum bhai', { turns: ctxTurns });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/walaikum|madad|janna/i);
  });
  it('phir kabhi le lunga: polite defer ack', async () => {
    const out = await ask('phir kabhi le lunga, abhi nahi', { turns: ctxTurns });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/theek|koi baat nahi|jab/i);
  });
  it('vest nahi chahiye, mat price: requested bound (cooling mat)', async () => {
    const out = await ask('vest nahi chahiye, mat ki price batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('nahi vest nahi, bandana / mat nahi vest chahiye / choro vest fountain', async () => {
    expect((await ask('nahi nahi vest nahi, bandana kitne ka hai')).responseText).toMatch(/19\.95/);
    expect((await ask('mat nahi, vest chahiye mujhe, price batao')).responseText).toMatch(/59\.95/);
    const f = await ask('acha choro vest ko, fountain kitne ka hai', { turns: ctxTurns });
    expect(f.responseText).not.toMatch(CANNED);
    expect(f.responseText).toMatch(/79\.95/);
  });
  it("don't want vest, mat price EN", async () => {
    const out = await ask("don't want the vest, show me the mat price");
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('shipping nahi pooch raha, vest price sirf: price not shipping', async () => {
    const out = await ask('shipping nahi pooch raha, vest ki price batao sirf');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/shipping free/i);
  });
});

describe('brain29 SaaS unseen', () => {
  it('nahi Advanced nahi, Starter price = $29 not scope decline', async () => {
    const out = await home('nahi mujhe Advanced nahi chahiye, Starter ki price batao');
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).not.toMatch(/ye cheez yahan listed nahi/i);
  });
  it('sab se mehenga plan = Advanced $99, not haggle', async () => {
    const out = await home('sab se mehenga plan konsa hai?');
    expect(out.responseText).toMatch(/Advanced/);
    expect(out.responseText).toMatch(/\$99/);
  });
  it('agent galat jawab de to: verified-answers quoted', async () => {
    const out = await home('agent galat jawab de de to kya hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/verified|knowledge|listed/i);
  });
  it('2 websites ek plan: multi-tenant quoted, per-website honest', async () => {
    const out = await home('2 websites ke liye ek hi plan chalega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|multi-tenant|workspace/i);
  });
  it('conversations khatam, agent band: limit + overage honest', async () => {
    const out = await home('conversations khatam ho jayen to agent band ho jata hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|limit/i);
  });
  it('API kis plan: feature listed, plan binding honest', async () => {
    const out = await home('API access kis plan mein milta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/API/);
    expect(out.responseText).toMatch(/listed nahi|plan/i);
  });
  it('team unlimited Pro: 20 listed, unlimited denied honestly', async () => {
    const out = await home('team members unlimited hain kya Pro mein?');
    expect(out.responseText).toMatch(/\b20\b/);
    expect(out.responseText).toMatch(/unlimited[^.]*nahi|nahi[^.]*unlimited/i);
  });
  it('neighbours hold: upgrade farq / 500 chats / vest leak', async () => {
    expect((await home('Starter se Pro mein upgrade karun to kitna extra parega mahina?')).responseText).toMatch(/\$20/);
    expect((await home('500 chats ati hain mahina, konsa plan theek rahega?')).responseText).toMatch(/Starter/);
    expect((await home('vest kitne ki hai tumhare paas?')).responseText).not.toMatch(/59\.95/);
    expect((await ask('vest aur bandana dono mila ke kitne ke honge?')).responseText).toMatch(/79\.90/);
    expect((await ask('student discount code de do bhai')).responseText).toMatch(/listed nahi/i);
  });
});
