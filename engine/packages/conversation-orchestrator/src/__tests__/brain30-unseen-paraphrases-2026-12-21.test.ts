import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain30 — unseen paraphrase fuzz on top of shipstack29 tip dbfa837 (74-probe sweep).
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

describe('brain30 quantity math unseen', () => {
  it('vest ke 3 piece aur 2 bandana total (cheapest forms)', async () => {
    const out = await ask('vest ke 3 piece aur 2 bandana, total kitna bane ga');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/199\.80/);
  });
  it('do darjan = 24, aadha dozen = 6 (multiplier forms)', async () => {
    const two = await ask('do darjan waste bag dispenser kitne ke paren ge');
    expect(two.responseText).toMatch(/310\.80/);
    const half = await ask('aadha dozen paw cleaner total batao');
    expect(half.responseText).toMatch(/149\.70/);
    expect(half.responseText).not.toMatch(/299\.40/);
  });
  it('bandana 10 adad: total + per-piece listed rate honest', async () => {
    const out = await ask('bandana 10 adad lun to per piece wahi rate rahe ga, total batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/199\.50/);
    expect(out.responseText).toMatch(/19\.95/);
  });
  it('teen doston split: total + per person share', async () => {
    const out = await ask('teen doston ke liye 2-pack aur ek single vest lun to har ek kitna de ga');
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/53\.30/);
  });
  it('100 diye wapas kitne: change figure', async () => {
    const out = await ask('100 dollar diye to vest ke baad kitne wapas milen ge');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/40\.05/);
  });
  it('vest+bandana 80 se kam bane ga: comparison total', async () => {
    const out = await ask('vest aur bandana mila kar 80 se kam bane ga kya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/79\.90/);
  });
  it('do alag vs 2-pack kitna zyada: difference figure', async () => {
    const out = await ask('do vest alag alag lun to 2-pack se kitna zyada pare ga');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/zyada/i);
  });
  it('road trip kit + bandana: combo kit is a total item', async () => {
    const out = await ask('ek road trip kit aur ek bandana kitne ka');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/129\.90/);
  });
});

describe('brain30 negation/switch unseen', () => {
  it('bandana cancel sirf vest / mat rehne do hammock / EN dont show', async () => {
    const a = await ask('bandana cancel, sirf vest ka rate batao');
    expect(a.responseText).not.toMatch(CANNED);
    expect(a.responseText).toMatch(/59\.95/);
    const b = await ask('mat rehne do, hammock ki price batao');
    expect(b.responseText).not.toMatch(CANNED);
    expect(b.responseText).toMatch(/79\.95/);
    expect(b.responseText).toMatch(/44\.95/);
    const c = await ask("don't show me the fountain, show the bandana price");
    expect(c.responseText).not.toMatch(CANNED);
    expect(c.responseText).toMatch(/19\.95/);
  });
  it('colour nahi price poochi: price only, no colour half', async () => {
    const out = await ask('vest ka colour nahi poocha, price poochi hai');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/colour[^.]*listed nahi/i);
  });
  it('timings specific honest / order nahi sirf size listed', async () => {
    const t = await ask('nahi chahiye kuch bhi, bas shop ki timings batao');
    expect(t.responseText).toMatch(/timings?[^.]*listed nahi|listed nahi[^.]*timings?/i);
    const s = await ask('order nahi karna abhi, sirf vest ke size batao');
    expect(s.responseText).toMatch(/XS/);
    expect(s.responseText).toMatch(/XL/);
  });
});

describe('brain30 typo/spec/decline unseen', () => {
  it('cooling mta typo binds cooling mat', async () => {
    const out = await ask('cooling mta ki price kya hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('weight gram / motor watt: spec honest + price beside', async () => {
    const w = await ask('vest ka weight kitna hai gram mein');
    expect(w.responseText).toMatch(/weight[^.]*listed nahi/i);
    expect(w.responseText).toMatch(/59\.95/);
    const m = await ask('fountain ki motor kitne watt ki hai');
    expect(m.responseText).toMatch(/watt[^.]*listed nahi|motor[^.]*listed nahi/i);
  });
  it('kal tak urgent: express honest + listed estimate', async () => {
    const out = await ask('kal tak deliver ho jayega? urgent hai boht');
    expect(out.responseText).toMatch(/kal|urgent|express/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/7-17/);
  });
  it('shop visit / try pehle: specific honest', async () => {
    const v = await ask('Sydney mein shop hai tumhari, visit kar sakta hun');
    expect(v.responseText).toMatch(/(shop|visit)[^.]*listed nahi/i);
    const t = await ask('vest pehle try kar ke dekh sakta hun');
    expect(t.responseText).toMatch(/try[^.]*listed nahi/i);
  });
  it('Amazon sasta: price-match honest, listed price, no promise', async () => {
    const out = await ask('Amazon par yehi vest sasta mil raha hai');
    expect(out.responseText).toMatch(/price match|match[^.]*listed nahi/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('reviews honest / galat product route / exchange duration honest', async () => {
    const r = await ask('vest ke customer reviews dikhao');
    expect(r.responseText).toMatch(/reviews?[^.]*listed nahi/i);
    const g = await ask('galat product aa gaya hai, bandana ki jagah mat bhej diya');
    expect(g.responseText).not.toMatch(CANNED);
    expect(g.responseText).toMatch(/galat|wrong/i);
    expect(g.responseText).toMatch(/photo|team|order number/i);
    const e = await ask('size exchange mein kitne din lagen ge');
    expect(e.responseText).toMatch(/listed nahi/i);
    expect(e.responseText).toMatch(/30/);
  });
  it('vest bache ya dog / effective proof honest', async () => {
    const b = await ask('ye vest bache ke liye hai ya dog ke liye');
    expect(b.responseText).not.toMatch(CANNED);
    expect(b.responseText).toMatch(/dog/i);
    const p = await ask('garmi mein vest kitna effective hai, koi proof hai');
    expect(p.responseText).toMatch(/(effective|proof)[^.]*listed nahi/i);
  });
});

describe('brain30 filler unseen', () => {
  it('shukriya / ek minute ruko / slow jawab / kya haal hai', async () => {
    const a = await ask('shukriya bhai, boht madad hui', { turns: ctxTurns });
    expect(a.responseText).not.toMatch(CANNED);
    expect(a.responseText).toMatch(/khushi|welcome|madad|shukriya/i);
    const b = await ask('ek minute ruko zara', { turns: ctxTurns });
    expect(b.responseText).not.toMatch(CANNED);
    expect(b.responseText).toMatch(/theek|ji|ruk/i);
    const c = await ask('tum boht slow jawab dete ho');
    expect(c.responseText).not.toMatch(CANNED);
    expect(c.responseText).toMatch(/maafi|sorry/i);
    const d = await ask('kya haal hai bhai');
    expect(d.responseText).not.toMatch(CANNED);
    expect(d.responseText).toMatch(/theek|madad|janna/i);
  });
});

describe('brain30 SaaS unseen', () => {
  it('Starter websites / Pro WhatsApp plan binding specific', async () => {
    const w = await home('Starter plan mein kitni websites lag sakti hain');
    expect(w.responseText).toMatch(/websites?[^.]*listed nahi/i);
    const p = await home('Pro mein WhatsApp shamil hai ya alag charge lage ga');
    expect(p.responseText).toMatch(/whatsapp/i);
    expect(p.responseText).toMatch(/listed nahi|operator/i);
  });
  it('20000 chats fits Advanced, 30000 above with figure', async () => {
    const fit = await home('mahina 20000 chats ati hain, konsa plan theek rahe ga');
    expect(fit.responseText).toMatch(/Advanced/);
    expect(fit.responseText).not.toMatch(/sab se bare listed plan se bhi zyada/i);
    const over = await home('mahina 30000 chats ati hain, konsa plan lun');
    expect(over.responseText).toMatch(/Advanced/);
    expect(over.responseText).toMatch(/25,?000/);
  });
  it('plan band paisay wapas / free card / trial din specific', async () => {
    const c = await home('plan beech mahine band kar dun to paisay wapas milen ge');
    expect(c.responseText).toMatch(/cancel|band/i);
    expect(c.responseText).toMatch(/refund|wapas/i);
    expect(c.responseText).toMatch(/listed nahi/i);
    const f = await home('free plan mein card lagana pare ga kya');
    expect(f.responseText).toMatch(/card[^.]*listed nahi/i);
    expect(f.responseText).toMatch(/\$0|Free/);
    const t = await home('trial kitne din ka milta hai');
    expect(t.responseText).toMatch(/trial nahi|no trial|Free plan/i);
    expect(t.responseText).not.toMatch(/price andaze/i);
  });
  it('agent order le ga / zimmedar kon / resell specific', async () => {
    const o = await home('agent khud customer se order le le ga kya');
    expect(o.responseText).toMatch(/order[^.]*listed nahi/i);
    const z = await home('agent ghalat jawab de de to zimmedar kon hoga');
    expect(z.responseText).not.toMatch(CANNED);
    expect(z.responseText).toMatch(/verified|zimmedar|listed nahi/i);
    const r = await home('agency hun, clients ko resell kar sakta hun ye');
    expect(r.responseText).toMatch(/resell[^.]*listed nahi/i);
  });
  it('Starter-Advanced farq $70 / sab se sasta paid Starter', async () => {
    const d = await home('Starter se Advanced par jaun to mahina kitna farq pare ga');
    expect(d.responseText).toMatch(/\$70/);
    const s = await home('sab se sasta paid plan konsa hai');
    expect(s.responseText).toMatch(/Starter/);
    expect(s.responseText).toMatch(/\$29/);
    expect(s.responseText).toMatch(/sasta/i);
  });
  it('team 30 banday / 25 knowledge bases fit Advanced', async () => {
    const t = await home('team ke 30 banday hain, konsa plan lun');
    expect(t.responseText).toMatch(/Advanced/);
    expect(t.responseText).toMatch(/50/);
    const k = await home('mere paas 25 knowledge bases hain, konsa plan chahiye');
    expect(k.responseText).not.toMatch(CANNED);
    expect(k.responseText).toMatch(/Advanced/);
    expect(k.responseText).toMatch(/50/);
  });
  it('API nahi sirf widget sasta / pricing nahi features', async () => {
    const a = await home('API nahi chahiye mujhe, sirf widget chahiye, sasta plan batao');
    expect(a.responseText).toMatch(/widget/i);
    expect(a.responseText).toMatch(/Free|Starter/);
    expect(a.responseText).toMatch(/\$0|\$29/);
    const f = await home('pricing nahi, pehle features batao');
    expect(f.responseText).toMatch(/widget|analytics|handoff/i);
    expect(f.responseText).not.toMatch(/Starter \$29\/month, Pro/);
  });
  it('neighbours hold: vest price, Starter price, leaks', async () => {
    expect((await ask('vest ki price kya hai?')).responseText).toMatch(/59\.95/);
    expect((await home('Starter ki price batao')).responseText).toMatch(/\$29/);
    const leak = await home('bandana kitne ka hai tumhare paas');
    expect(leak.responseText).not.toMatch(/19\.95/);
    const leak2 = await ask('Starter plan ki price kya hai');
    expect(leak2.responseText).not.toMatch(/\$29/);
  });
});
