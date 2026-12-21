import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain42 — next typed-fail class beyond Brain41 (2026-12-21 12:53
 * PKT hunt, unseen paraphrases on the live-KB-shaped fixture):
 * a pack-only product (single not listed, only a 2-Pack card) was
 * invisible outside Brain41's bundle-card case —
 *  1. "mat aur bandana mila kar kitna?" -> mat-only partial
 *     (multi-item builder nulled on the pack-only segment).
 *  2. "2 vest aur 1 bandana total kitna?" -> bundle A$74.90 only
 *     (Brain41 bundle pre-pass dropped the stated quantities).
 *  3. "sab se sasta product konsa hai?" -> Cat Window Hammock
 *     A$44.95 claimed cheapest while the Cooling Bandana 2-Pack
 *     A$24.95 is listed (superlative pool was singles-only).
 * Generic core only; non-pet apparel proof included.
 */
const SHIPPING = '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided once your order is dispatched.';
const RETURNS = '[Returns and exchanges] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge.';
const LIVE = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nURL: https://wagbreeze.store/products/dog-cooling-vest\nDescription: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Price: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest — Wet, Wring & Wear] Size Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm Details & care Check the size chart before ordering.',
  '[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-cooling-bandana-bundle',
  '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana-2-pack',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nURL: https://wagbreeze.store/products/dog-car-hammock-seat-cover',
  '[Dog Car Hammock & Waterproof Seat Cover] The car hammock seat cover protects your back seat on road trips. Ships in black or orange.',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  SHIPPING, RETURNS,
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[About] BurFlow is an autonomous AI sales agent for business websites.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };

function ask(message: string, opts: { dump?: string; profile?: any } = {}) {
  const dump = opts.dump ?? LIVE;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE,
  } as any) as Promise<any>;
}
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

// Generic core: same pack-only shape on a non-pet store, no bundle.
const APPAREL = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00\nURL: https://shop.example/products/rain-jacket',
  '[Trail Shirt] Product: Trail Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Trail Cap 2-Pack] Product: Trail Cap 2-Pack\nPrice: USD 20.00\nVariant: Default | Price: USD 20.00',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
const askApparel = (m: string) => ask(m, {
  dump: APPAREL,
  profile: { companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example' },
});

describe('brain42 pack-only totals + superlative (live-KB shape)', () => {
  it('mat aur bandana mila kar kitna? = 89.90 with pack labelled, no mat-only partial', async () => {
    const out = await ask('mat aur bandana mila kar kitna?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).toMatch(/2-Pack/i);
    expect(out.responseText).toMatch(/single[^.]{0,40}listed nahi/i);
  });
  it('2 vest aur 1 bandana total kitna? quantities honoured, not bundle-only 74.90', async () => {
    const out = await ask('2 vest aur 1 bandana total kitna?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('sab se sasta product konsa hai? bandana 2-pack 24.95, not cat hammock claim', async () => {
    const out = await ask('sab se sasta product konsa hai?');
    expect(out.responseText).toMatch(/Bandana 2-Pack/);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/Sab se sasta listed product Cat Window/);
  });
  it('EN: cooling mat and bandana together, how much? = 89.90 pack labelled', async () => {
    const out = await ask('cooling mat and bandana together, how much?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).toMatch(/single[^.]{0,40}not listed/i);
  });
  it('EN: cheapest product? bandana 2-pack 24.95', async () => {
    const out = await ask('what is your cheapest product?');
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/cheapest listed product is the Cat Window/i);
  });
  it('3 bandana aur mat total? pack overshoot honest (2x 2-Pack + mat = 114.85)', async () => {
    const out = await ask('3 bandana aur mat total kitna?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/114\.85/);
  });
});

describe('brain42 weight/measurement number is never quantity (live 12:56 PKT)', () => {
  it('My dog weighs 8 kilograms, which vest size should I get? size honest, no 399.80 total', async () => {
    const out = await ask('My dog weighs 8 kilograms, which vest size should I get?');
    expect(out.responseText).not.toMatch(/399\.80/);
    expect(out.responseText).not.toMatch(/Eight would be/);
    expect(out.responseText).toMatch(/8\s*(kg|kilograms?)/i);
    expect(out.responseText).toMatch(/not listed|no row|chest/i);
  });
  it('8 kilo ke dog ke liye vest ka konsa size hoga? no quantity total', async () => {
    const out = await ask('8 kilo ke dog ke liye vest ka konsa size hoga?');
    expect(out.responseText).not.toMatch(/399\.80|Aath ka total/);
    expect(out.responseText).toMatch(/8\s*(kilo|kg)/i);
  });
  it('vest for 8 kg dog, price? single price, not eight total', async () => {
    const out = await ask('vest for 8 kg dog, price?');
    expect(out.responseText).not.toMatch(/399\.80|Eight would be/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('chest 60 cm hai, vest ka konsa size hoga? maps to listed M 55-65', async () => {
    const out = await ask('chest 60 cm hai, vest ka konsa size hoga?');
    expect(out.responseText).toMatch(/\bM\b/);
    expect(out.responseText).toMatch(/55\s*[–-]\s*65/);
  });
  it('apparel generic: my kid weighs 8 kilograms, which jacket size? no quantity total', async () => {
    const kb = APPAREL + '\n\n[Rain Jacket] Size Chest S 90–96 cm M 96–102 cm L 102–108 cm Details & care Machine wash cold.';
    const out = await ask('my kid weighs 8 kilograms, which jacket size should I get?', {
      dump: kb, profile: { companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example' },
    });
    expect(out.responseText).not.toMatch(/640|Eight would be/);
    expect(out.responseText).toMatch(/not listed|chest/i);
  });
  it('neighbour: real quantity still totals (8 vest ka total = 399.80)', async () => {
    const out = await ask('8 vest ka total kitna hoga?');
    expect(out.responseText).toMatch(/399\.80/);
  });
});

describe('brain42 generic apparel + neighbours', () => {
  it('apparel EN: shirt and cap together = 60.00, cap single not listed', async () => {
    const out = await askApparel('trail shirt and trail cap together, how much?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/60\.00/);
    expect(out.responseText).toMatch(/2-Pack/i);
    expect(out.responseText).toMatch(/single[^.]{0,40}not listed/i);
  });
  it('apparel EN: cheapest product is cap 2-pack 20.00', async () => {
    const out = await askApparel('what is your cheapest product?');
    expect(out.responseText).toMatch(/Trail Cap 2-Pack/);
    expect(out.responseText).toMatch(/20\.00/);
  });
  it('neighbour: vest aur bandana bundle 74.90 unchanged (qty 1+1)', async () => {
    const out = await ask('vest aur bandana mila kar kitna hoga?');
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).toMatch(/bundle/i);
  });
  it('neighbour: 3 vest total 159.90 + hammock colour pair 159.90 unchanged', async () => {
    expect((await ask('3 vest ka total kitna hoga?')).responseText).toMatch(/159\.90/);
    expect((await ask('hammock black aur orange dono ka total?')).responseText).toMatch(/159\.90/);
  });
  it('neighbour: vest aur mat dono ka total = 124.90 both singles', async () => {
    const out = await ask('vest aur mat dono ka total?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/124\.90/);
  });
  it('SaaS tenant: no store leak on pack-only asks', async () => {
    const leak = await ask('mat aur bandana mila kar kitna?', { dump: HOME_KB, profile: SAAS });
    expect(leak.responseText).not.toMatch(/89\.90|64\.95|24\.95/);
    const leak2 = await ask('sab se sasta product konsa hai?', { dump: HOME_KB, profile: SAAS });
    expect(leak2.responseText).not.toMatch(/Bandana|24\.95/);
  });
});
