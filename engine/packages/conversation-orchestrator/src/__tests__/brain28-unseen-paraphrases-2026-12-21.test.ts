import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain28 — unseen paraphrase fuzz on top of Brain27+load502 (3796b98).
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


describe('brain28 quantity forms unseen', () => {
  it('pair/jora of vests = 2-pack price, not single', async () => {
    expect((await ask('how much for a pair of cooling vests?')).responseText).toMatch(/99\.95/);
    expect((await ask('vest ka jora kitne ka parega?')).responseText).toMatch(/99\.95/);
  });
  it('teen XL mat + do bandana total bill', async () => {
    const out = await ask('teen XL mat aur do bandana, total bill?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/234\.75/);
  });
  it('x3 / x2 multiplier forms', async () => {
    expect((await ask('paw cleaner x3 kitne ke honge?')).responseText).toMatch(/74\.85/);
    expect((await ask('vest x2 price')).responseText).toMatch(/99\.95/);
  });
  it('paanch adad / 5 bandanas total', async () => {
    expect((await ask('bandana paanch adad chahiye, hisaab batao')).responseText).toMatch(/99\.75/);
    const out = await ask('can I get 5 bandanas, whats the total');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/99\.75/);
  });
  it('neighbours: char vest / buy 3 paw cleaners', async () => {
    expect((await ask('char vest kitne ke?')).responseText).toMatch(/199\.90/);
    expect((await ask('buy 3 paw cleaners total price')).responseText).toMatch(/74\.85/);
  });
});

describe('brain28 size/variant unseen', () => {
  it('XL / medium vest availability confirms listed size', async () => {
    const xl = await ask('XL size vest available hai?');
    expect(xl.responseText).toMatch(/XL/);
    expect(xl.responseText).toMatch(/listed|available|hai/i);
    expect(xl.responseText).not.toMatch(/weight \(kg\) aur chest/);
    const m = await ask('vest medium size mein hai kya, price bhi batao');
    expect(m.responseText).toMatch(/59\.95/);
    expect(m.responseText).toMatch(/\bM\b|medium/i);
    expect(m.responseText).not.toMatch(/weight \(kg\) aur chest/);
  });
  it('sab se chota size = XS listed', async () => {
    const out = await ask('vest ka sab se chota size konsa hai?');
    expect(out.responseText).toMatch(/XS/);
  });
  it('fountain premium vs standard farq with both prices', async () => {
    const out = await ask('fountain premium aur standard mein farq kya hai, price ke sath');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/kis product se compare/i);
  });
});

describe('brain28 cheapest/budget/recommend unseen', () => {
  it('sab se sasta RU = cheapest listed', async () => {
    const out = await ask('sab se sasta product konsa hai tumhare paas?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/12\.95/);
  });
  it('under-25 / 50 se kam budget lists only in-budget', async () => {
    const a = await ask('under 25 dollars kya kya hai?');
    expect(a.responseText).not.toMatch(CANNED);
    expect(a.responseText).toMatch(/19\.95|24\.95|12\.95/);
    expect(a.responseText).not.toMatch(/59\.95/);
    const b = await ask('50 dollar se kam wali cheezein batao');
    expect(b.responseText).not.toMatch(CANNED);
    expect(b.responseText).toMatch(/12\.95|19\.95|22\.95/);
    expect(b.responseText).not.toMatch(/59\.95|64\.95|79\.95/);
  });
  it('gift budget recommend: product under budget, not shipping', async () => {
    const out = await ask('gift ke liye kya recommend karoge dog ke liye, 30 dollar tak');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/19\.95|24\.95|29\.95|22\.95|18\.95/);
    expect(out.responseText).not.toMatch(/gift wrap/i);
  });
  it('cat wont drink: fountain suggested with price', async () => {
    const out = await ask('my cat wont drink water, what do you suggest?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Fountain/i);
    expect(out.responseText).toMatch(/79\.95/);
  });
});

describe('brain28 payment/returns/contact unseen', () => {
  it('Afterpay: specific payment honest', async () => {
    const out = await ask('Afterpay hai kya tumhare paas?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Afterpay[^.]*listed nahi/i);
  });
  it('pasand na aye / change of mind: honest + listed routes', async () => {
    const a = await ask('vest pasand na aye to wapis kar sakte hain?');
    expect(a.responseText).not.toMatch(CANNED);
    expect(a.responseText).toMatch(/listed nahi/i);
    const b = await ask('change of mind return hota hai kya?');
    expect(b.responseText).toMatch(/change of mind|pasand/i);
    expect(b.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('refund kab tak account: timing honest', async () => {
    const out = await ask('refund kab tak account mein ajata hai?');
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/refund/i);
  });
  it('vest phat gaya: faulty photo route', async () => {
    const out = await ask('vest phat gaya pehle din hi, kya karun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund ya replacement/i);
  });
  it('pickup/address/email: specific honest not-listed', async () => {
    expect((await ask('store pickup hai kya Melbourne mein?')).responseText).toMatch(/pickup[^.]*listed nahi/i);
    expect((await ask('tumhari dukaan kahan hai, address batao')).responseText).toMatch(/address[^.]*listed nahi/i);
    expect((await ask('email kya hai support ka?')).responseText).toMatch(/email[^.]*listed nahi/i);
  });
  it('ordered nothing arrived: late-order route asks order details', async () => {
    const out = await ask('I ordered last week and nothing arrived');
    expect(out.responseText).toMatch(/order number|order details/i);
  });
});

describe('brain28 product-detail honesty unseen', () => {
  it('vest kitni der thanda RU: duration honest like EN', async () => {
    const out = await ask('vest kitni der thanda rakhta hai?');
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/products\/dog-cooling-vest/);
  });
  it('mat fridge / fountain capacity: specific honest', async () => {
    expect((await ask('mat ko fridge mein rakhna parta hai kya?')).responseText).toMatch(/listed nahi/i);
    const cap = await ask('fountain mein kitna pani ata hai, capacity kya hai?');
    expect(cap.responseText).toMatch(/capacity[^.]*listed nahi|listed nahi/i);
  });
  it('billi ke liye vest: dog product, cat suitability not claimed', async () => {
    const out = await ask('billi ke liye vest hai kya?');
    expect(out.responseText).toMatch(/dog|kutt/i);
    expect(out.responseText).toMatch(/listed nahi|nahi hai/i);
  });
  it('wholesale: honest not-listed + listed retail price', async () => {
    const out = await ask('wholesale price batao vest ki');
    expect(out.responseText).toMatch(/wholesale[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('thoda kam kar lo RU: RU haggle reply, no EN code dump', async () => {
    const out = await ask('thoda kam kar lo price, regular customer ban jaunga');
    expect(out.responseText).not.toMatch(/I don't have a discount code/i);
    expect(out.responseText).toMatch(/listed|bachat|price/i);
  });
});

describe('brain28 greeting/identity/complaint unseen', () => {
  it('hello koi hai store: greeting not canned', async () => {
    const out = await ask('hello, koi hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/madad|help|janna|bata/i);
  });
  it('tumhara naam store+home: identity answer', async () => {
    expect((await ask('tumhara naam kya hai?')).responseText).not.toMatch(CANNED);
    expect((await ask('tumhara naam kya hai?')).responseText).toMatch(/WagBreeze|assistant/i);
    expect((await home('tumhara naam kya hai?')).responseText).toMatch(/BurFlow|assistant/i);
    expect((await home('who made you?')).responseText).not.toMatch(CANNED);
  });
  it('shikayat: complaint ack + handoff route', async () => {
    const out = await ask('shikayat hai meri, order ghalat aya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/team|order number|tafseel/i);
    const h = await home('shikayat karni hai, bohat bura experience tha');
    expect(h.responseText).not.toMatch(CANNED);
    expect(h.responseText).toMatch(/team|email|phone/i);
  });
  it('home demo chahiye / info chahiye / hello', async () => {
    expect((await home('demo chahiye')).responseText).not.toMatch(CANNED);
    expect((await home('demo chahiye')).responseText).toMatch(/demo/i);
    expect((await home('info chahiye')).responseText).not.toMatch(CANNED);
    expect((await home('hello hello, koi hai?')).responseText).not.toMatch(CANNED);
  });
});

describe('brain28 SaaS plan-detail unseen', () => {
  it('team members / knowledge bases RU counts', async () => {
    expect((await home('Starter mein kitne log add kar sakte hain?')).responseText).toMatch(/\b5\b/);
    expect((await home('Pro plan mein knowledge bases kitni hain?')).responseText).toMatch(/\b20\b/);
  });
  it('free expiry / cancel charges / setup fee / setup time / billing period', async () => {
    const exp = await home('free wala plan kab tak chalega, expiry hai?');
    expect(exp.responseText).toMatch(/\$0/);
    expect(exp.responseText).toMatch(/listed nahi/i);
    expect(exp.responseText).not.toMatch(/Advanced \$99/);
    const can = await home('cancel karna ho to kese karun, charges lagenge?');
    expect(can.responseText).toMatch(/cancel/i);
    expect(can.responseText).not.toMatch(/Advanced \$99/);
    const fee = await home('setup fee kitni hai BurFlow ki?');
    expect(fee.responseText).toMatch(/no setup fee|setup fee nahi|setup fee[^.]*nahi/i);
    const time = await home('kitni dair lagti hai setup mein?');
    expect(time.responseText).toMatch(/10 minutes|listed nahi/i);
    expect(time.responseText).not.toMatch(/Advanced \$99/);
    const per = await home('price per month hai ya per year?');
    expect(per.responseText).toMatch(/month|mahina/i);
    expect(per.responseText).not.toMatch(/Advanced \$99/);
  });
  it('Urdu jawab / visitor tracking', async () => {
    const u = await home('Urdu mein jawab deta hai agent?');
    expect(u.responseText).not.toMatch(CANNED);
    expect(u.responseText).toMatch(/Urdu/i);
    const v = await home('visitor tracking hoti hai kya, kon aya page par?');
    expect(v.responseText).not.toMatch(CANNED);
    expect(v.responseText).toMatch(/analytics|tracking|visitor/i);
  });
  it('best plan choti shop: recommendation not dump', async () => {
    const out = await home('sab se best plan konsa hai choti shop ke liye?');
    expect(out.responseText).toMatch(/Free|Starter/);
    expect(out.responseText).not.toMatch(/Advanced \$99/);
  });
  it('home cooling mat order: SaaS-scope honest, no store leak', async () => {
    const out = await home('cooling mat order karna hai');
    expect(out.responseText).not.toMatch(/64\.95|wagbreeze/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('neighbours hold: volume fit / Starter limit / vest leak', async () => {
    expect((await home('mere paas mahina 5000 chats ati hain, konsa plan lun?')).responseText).toMatch(/Pro/);
    expect((await home('3000 conversations khatam ho jayen Starter mein to?')).responseText).toMatch(/3,000/);
    expect((await home('vest kitne ki hai tumhare paas?')).responseText).not.toMatch(/59\.95/);
  });
});
