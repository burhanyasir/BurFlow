import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain27 — unseen paraphrase fuzz on top of Brain26 (bf8add2).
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

describe('brain27 qty/combo unseen', () => {
  it('do vest + ek XL mat: mat not dropped, cheapest combo total', async () => {
    const out = await ask('do vest aur ek XL mat, sab mila ke kitna hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/164\.90/);
    expect(out.responseText).not.toMatch(/^Do ka total A\$99\.95/);
  });
  it('teen bandana: 3 x 19.95', async () => {
    const out = await ask('teen bandana kitne ke parenge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.85/);
  });
  it('fountain premium + paw cleaner total', async () => {
    const out = await ask('ek fountain premium wala aur ek paw cleaner, total batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/119\.90/);
  });
  it('vest 2-pack ke do set: 2 x 99.95', async () => {
    const out = await ask('vest 2-pack ke do set lun to kitna parega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/199\.90/);
  });
  it('neighbours: 4 vest / EN two XL mats + bandana', async () => {
    expect((await ask('4 vest chahiye, total kitna hoga?')).responseText).toMatch(/199\.90/);
    expect((await ask('two XL cooling mats and a bandana together, total?')).responseText).toMatch(/149\.85/);
  });
});

describe('brain27 buy-link/order unseen', () => {
  it('bandana lena hai kese order: named product link, no which-product list', async () => {
    const out = await ask('bandana lena hai, kese order karoon?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/cooling-bandana/);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).not.toMatch(/konsa product order/i);
  });
  it('checkout kahan se vest: vest link + price', async () => {
    const out = await ask('checkout kahan se hoga vest ke liye?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/products\/dog-cooling-vest/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('neighbours: XL mat link dedo / EN fountain link', async () => {
    expect((await ask('XL mat mangwana hai, order wala link dedo')).responseText).toMatch(/xl-pet-cooling-mat/);
    expect((await ask('where do I buy the cat fountain? send the link')).responseText).toMatch(/cat-water-fountain/);
  });
});

describe('brain27 damaged/refund unseen', () => {
  it('EN cracked fountain money back: faulty route, never shipping', async () => {
    const out = await ask('the fountain arrived cracked, can I get my money back?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund or a replacement|refund or replacement/i);
    expect(out.responseText).not.toMatch(/free shipping is listed/i);
  });
  it('refund timing RU: timing honest not-listed + faulty route in RU', async () => {
    const out = await ask('faulty cheez ka refund kitne din mein milta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/photo|refund ya replacement/i);
    expect(out.responseText).not.toMatch(/someone from our team reach out/i);
  });
  it('neighbours: mat phata / galat size badal', async () => {
    expect((await ask('mat phata hua aya hai, paisay wapis chahiye')).responseText).toMatch(/refund ya replacement/i);
    expect((await ask('galat size agaya hai, badal doge kya?')).responseText).toMatch(/30 din/);
  });
});

describe('brain27 shipping city/minimum unseen', () => {
  it('New Zealand: only-Australia listed, NZ not promised', async () => {
    const out = await ask('New Zealand bhej dete ho kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/listed nahi|nahi bhej|only/i);
    expect(out.responseText).not.toMatch(/New Zealand (mein|tak) (bhi )?bhej dete hain/i);
  });
  it('EN minimum spend: minimum half answered', async () => {
    const out = await ask('is there a minimum spend for free delivery?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/no minimum|minimum[^.]*not listed/i);
    expect(out.responseText).toMatch(/free/i);
  });
  it('neighbours: Hobart / charges shamil', async () => {
    expect((await ask('Hobart mein delivery ho jati hai? kitne din lagenge?')).responseText).toMatch(/Hobart/);
    expect((await ask('delivery charges alag se hain ya price mein shamil hain?')).responseText).toMatch(/free/i);
  });
});

describe('brain27 identity unseen', () => {
  it('EN real person or bot: AI identity, no lead capture', async () => {
    const out = await ask('are you a real person or a bot?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/AI|assistant/i);
    expect(out.responseText).not.toMatch(/best email or phone/i);
  });
  it('ye website kis ki hai: profile name in RU', async () => {
    const out = await ask('ye website kis ki hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/WagBreeze/);
  });
  it('neighbour: tum insaan ya machine', async () => {
    expect((await ask('tum insaan ho ya machine?')).responseText).toMatch(/AI sales assistant/);
  });
});

describe('brain27 trial/overage/plan-change unseen', () => {
  it('free plan 100 khatam: limit-crossed honest, not trial duration', async () => {
    const out = await home('free plan mein 100 conversations khatam ho jayen to kya hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/trial period|kitne din wala trial/i);
  });
  it('neighbours: EN try free / Pro-Advanced diff / downgrade / yearly own-listed', async () => {
    expect((await home('can I try it free before paying?')).responseText).toMatch(/\$0/);
    expect((await home('Pro se Advanced par jaun to mahina kitna zyada parega?')).responseText).toMatch(/\$50/);
    expect((await home('Pro se Starter par downgrade karun to paisay wapis milenge?')).responseText).toMatch(/listed nahi/i);
    expect((await home('salana plan hai koi? yearly par discount milta hai?')).responseText).toMatch(/278/);
  });
});

describe('brain27 care unseen', () => {
  it('vest wash machine: wash honest + listed soak use, no machine-safe claim', async () => {
    const out = await ask('vest ko wash kese karoon, machine mein dal sakte hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/soak|geela|wring/i);
    expect(out.responseText).not.toMatch(/machine mein dal sakte hain(?!.*listed nahi)/i);
  });
  it('EN clean cooling mat: never vest soak chunk as mat answer', async () => {
    const out = await ask('how do I clean the cooling mat?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/soak the vest/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
  });
});

describe('brain27 haggle/origin/colour unseen', () => {
  it('bandana stated-price haggle restates listed price', async () => {
    const out = await ask('bandana 19.95 ka hai, 15 mein mil jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/listed price/i);
  });
  it('EN vest for 45 dollars: named haggle restates 59.95', async () => {
    const out = await ask('can you do the vest for 45 dollars?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('EN where made: origin honest, not dispatch-only', async () => {
    const out = await ask('where is this vest made?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/origin|made/i);
    expect(out.responseText).toMatch(/not listed/i);
  });
  it('ACN ask addressed as ACN honest', async () => {
    const out = await ask('company Australia mein registered hai? ACN batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/ACN[^.]*listed nahi/i);
  });
  it('vest rang: colour honest not-listed, no invented colour', async () => {
    const out = await ask('vest kaun kaun se rang mein ata hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/rang[^.]*listed nahi|colour[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/\b(black|orange|blue|red)\b/i);
  });
  it('neighbour: EN car hammock colours listed', async () => {
    const out = await ask('what colours does the car hammock come in?');
    expect(out.responseText).toMatch(/Black/);
    expect(out.responseText).toMatch(/Orange/);
  });
});

describe('brain27 greet+filler in context', () => {
  it('acha theek hai after price: RU ack, never handoff/canned', async () => {
    const out = await ask('acha theek hai', { turns: ctxTurns });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/connect you with our team|someone from our team/i);
    expect(out.responseText).toMatch(/theek|acha|bata|madad|order/i);
  });
  it('ok thanks after price: EN ack, never handoff/canned', async () => {
    const out = await ask('ok thanks', { turns: ctxTurns });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/connect you with our team|someone from our team/i);
    expect(out.responseText).toMatch(/welcome|glad|help|anything/i);
  });
  it('neighbour: salam bhai vest price', async () => {
    expect((await ask('salam bhai, vest ki price batao')).responseText).toMatch(/59\.95/);
  });
});

describe('brain27 OOS decline matrix + leak neighbours', () => {
  it('student discount: honest not-listed, no invented discount', async () => {
    const out = await ask('student discount milta hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/student[^.]*listed nahi/i);
  });
  it('home XL mat: no store price, honest not plans dump', async () => {
    const out = await home('XL mat kitne ka hai?');
    expect(out.responseText).not.toMatch(/64\.95/);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Advanced \$99/);
  });
  it('home free shipping: honest, not pricing dump', async () => {
    const out = await home('free shipping hai kya?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Advanced \$99/);
  });
  it('OOS neighbours hold: code/guarantee/GST/price-match/weather', async () => {
    // Brain149: answer is "Discount code yahan listed nahi
    // hai" — already honest; the old regex demanded the words
    // adjacent without "yahan", a stale expectation.
    expect((await ask('koi discount code batao')).responseText).toMatch(/discount code (yahan )?listed nahi/i);
    expect((await ask('vest par kitne saal ki guarantee hai?')).responseText).toMatch(/listed nahi/i);
    expect((await ask('tumhara GST number kya hai?')).responseText).toMatch(/listed nahi/i);
    expect((await ask('do you offer price matching with Amazon?')).responseText).toMatch(CANNED);
    expect((await ask('kal Sydney mein barish hogi kya?')).responseText).toMatch(CANNED);
  });
  it('leak neighbours hold', async () => {
    expect((await ask('Starter plan mein kitni conversations milti hain?')).responseText).not.toMatch(/3,000/);
    expect((await ask('WhatsApp channel milta hai plan mein?')).responseText).not.toMatch(/operator-configured/i);
    expect((await ask('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
  });
});
