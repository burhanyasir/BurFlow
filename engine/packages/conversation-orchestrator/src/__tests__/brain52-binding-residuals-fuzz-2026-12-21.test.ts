import { describe, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const SHIPPING = '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided once your order is dispatched.';
const RETURNS = '[Returns and exchanges] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge.';
// Live-shaped catalogue: harness + three mats + two fountains are
// the binding traps brain51's fixture lacked.
const LIVE = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nURL: https://wagbreeze.store/products/dog-cooling-vest\nDescription: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Price: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest — Wet, Wring & Wear] Size Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm Details & care Check the size chart before ordering.',
  '[Dog Cooling Vest Harness — Reflective Quick-Release] Product: Dog Cooling Vest Harness — Reflective Quick-Release\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Dog Cooling Vest Harness — Reflective Quick-Release] Available in Blue and Yellow colours with reflective trim.',
  '[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-cooling-bandana-bundle',
  '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana-2-pack',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nURL: https://wagbreeze.store/products/dog-car-hammock-seat-cover',
  '[Dog Car Hammock & Waterproof Seat Cover] The car hammock seat cover protects your back seat on road trips. Ships in black or orange.',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
  '[Snuffle Mat Puzzle Feeder] Product: Snuffle Mat Puzzle Feeder\nPrice: AUD 54.95\nVariant: Default | Price: AUD 54.95',
  '[Snuffle Mat Puzzle Feeder] Description: Hide treats or kibble in the fabric folds and let your dog sniff them out.',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Paw Cleaner Cup] Product: Paw Cleaner Cup\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  SHIPPING, RETURNS,
].join('\n\n');
const DUP = [
  LIVE,
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Dog Car Hammock Seat Cover] Product: Dog Car Hammock Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const APPAREL = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00\nURL: https://shop.example/products/rain-jacket',
  '[Rain Jacket] Available in Black and Red colours.',
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Trail Cap 2-Pack] Product: Trail Cap 2-Pack\nPrice: USD 20.00\nVariant: Default | Price: USD 20.00',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
function ask(message: string, opts: { dump?: string; profile?: any } = {}) {
  const dump = opts.dump ?? LIVE;
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => dump, getBusinessKnowledge: () => dump, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE } as any) as Promise<any>;
}
const askApparel = (m: string) => ask(m, { dump: APPAREL, profile: { companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example' } });
const askDup = (m: string) => ask(m, { dump: DUP });

/**
 * Brain52 — live 19:53 PKT partials + residuals + fresh typed
 * fuzz (72 shapes, live-shaped fixture with harness/three mats/
 * two fountains + duplicate listings + apparel proof).
 * Live typed 17 pass / 7 partial / 1 fail, chips 7/7,
 * unavailable/leak/wrong-price 0. Binding class: a shared-head
 * or colour ask silently bound the wrong sibling (mat->litter,
 * hammock colour->harness, car-fit->cat window, material->
 * snuffle fabric line), plus dedupe eating the harness
 * (vest subset of vest-harness at same price).
 */
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

describe('brain52-1: multi-item total binding', () => {
  it('do vest aur ek mat discount: cooling mat by context, 164.90 (live partial)', async () => {
    const out = await ask('do vest aur ek mat total discount ke sath');
    expect(out.responseText).toMatch(/164\.90/);
    expect(out.responseText).toMatch(/XL Pet Cooling Mat/);
    expect(out.responseText).not.toMatch(/Cat Litter/);
    expect(out.responseText).not.toMatch(/149\.90/);
  });
  it('guard: ek vest aur ek mat total 124.90 cooling mat', async () => {
    const out = await ask('ek vest aur ek mat total kitna?');
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).toMatch(/XL Pet Cooling Mat/);
  });
  it('ek vest ek harness ek mat total discount (no aur): 184.85', async () => {
    const out = await ask('ek vest ek harness ek mat total discount ke sath');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/184\.85/);
    expect(out.responseText).toMatch(/Harness/);
    expect(out.responseText).toMatch(/XL Pet Cooling Mat/);
    expect(out.responseText).toMatch(/discount yahan listed nahi|alag discount/i);
  });
  it('vest aur bandana bundle aur mat total: bundle form 139.85', async () => {
    const out = await ask('vest aur bandana bundle aur mat total?');
    expect(out.responseText).toMatch(/139\.85/);
    expect(out.responseText).toMatch(/Bundle/);
    expect(out.responseText).not.toMatch(/149\.85/);
  });
  it('dup fixture: do hammock totals dedupe near-duplicate car hammock', async () => {
    const out = await askDup('do hammock kitne ke?');
    expect(out.responseText).toMatch(/89\.90/);
    expect((out.responseText.match(/159\.90/g) || []).length).toBe(1);
    expect(out.responseText).not.toMatch(/3 products/);
  });
  it('generic apparel: do jacket aur ek shirt total discount 200.00', async () => {
    const out = await askApparel('do jacket aur ek shirt total discount ke sath');
    expect(out.responseText).toMatch(/200\.00/);
    expect(out.responseText).toMatch(/discount yahan listed nahi|alag discount/i);
  });
});

describe('brain52-2: colour binding', () => {
  it('hammock orange jagah black: car hammock colours, not harness (live fail)', async () => {
    const out = await ask('hammock orange ki jagah black milega?');
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).toMatch(/black/i);
    expect(out.responseText).toMatch(/orange/i);
    expect(out.responseText).not.toMatch(/Harness/);
    expect(out.responseText).not.toMatch(/Blue, Yellow/);
  });
  it('car hammock black jagah orange: car hammock, not harness', async () => {
    const out = await ask('car hammock black ki jagah orange milega?');
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).not.toMatch(/Harness/);
  });
  it('guard: harness blue jagah yellow: harness colours', async () => {
    const out = await ask('harness blue ki jagah yellow milega?');
    expect(out.responseText).toMatch(/Harness/);
    expect(out.responseText).toMatch(/Blue, Yellow/);
  });
  it('mat grey colour: not canned, mat ambiguity named', async () => {
    const out = await ask('mat grey colour mein hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|konsa/i);
    expect(out.responseText).toMatch(/Cooling Mat|Litter|Snuffle/);
  });
  it('car hammock black colour milega: listed black/orange quoted', async () => {
    const out = await ask('car hammock black colour mein milega?');
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).toMatch(/black/i);
    expect(out.responseText).not.toMatch(/Colour options yahan listed nahi/);
  });
  it('generic apparel: jacket red jagah black listed colours', async () => {
    const out = await askApparel('jacket red ki jagah black milega?');
    expect(out.responseText).toMatch(/Rain Jacket/);
    expect(out.responseText).toMatch(/black/i);
    expect(out.responseText).toMatch(/red/i);
  });
});

describe('brain52-3: vehicle fit binding', () => {
  it('har car fit hammock: car hammock, not cat window (live partial)', async () => {
    const out = await ask('har car mein fit ho jayega hammock?');
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).not.toMatch(/Cat Window/);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('hammock SUV fit: fitment honest, no pet size script', async () => {
    const out = await ask('hammock SUV mein fit hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/weight \(kg\)/);
  });
  it('window hammock car mein lag sakta: named, honest, not canned', async () => {
    const out = await ask('window hammock car mein lag sakta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Cat Window Hammock/);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
});

describe('brain52-4: residuals stock / gift packing / material', () => {
  it('M size stock: product named, size named, live stock honest', async () => {
    const out = await ask('M size stock mein hai kya');
    expect(out.responseText).toMatch(/Dog Cooling Vest/);
    expect(out.responseText).toMatch(/\bM\b/);
    expect(out.responseText).toMatch(/live stock.*listed nahi/i);
    expect(out.responseText).toMatch(/^[A-Z]/);
  });
  it('vest gift packing special: packing answered listed-nahi + gift route', async () => {
    const out = await ask('vest gift karna hai packing special hogi');
    expect(out.responseText).toMatch(/packing.*listed nahi/i);
    expect(out.responseText).toMatch(/gift lene wale ka delivery address|Australia/);
  });
  it('gift packing alag se: packing listed-nahi', async () => {
    const out = await ask('gift packing alag se hogi kya?');
    expect(out.responseText).toMatch(/packing.*listed nahi/i);
  });
  it('material skin safe unnamed: no snuffle line, honest + konsa product', async () => {
    const out = await ask('material dog ki skin ke liye safe hai?');
    expect(out.responseText).not.toMatch(/fabric folds|sniff/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/konsa|konsi|product ka naam/i);
  });
  it('guard: vest material skin safe named + price + honest', async () => {
    const out = await ask('vest ka material skin safe hai?');
    expect(out.responseText).toMatch(/Dog Cooling Vest/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('generic apparel gift packing: packing listed-nahi', async () => {
    const out = await askApparel('jacket gift karna hai packing special hogi');
    expect(out.responseText).toMatch(/packing.*listed nahi/i);
  });
  it('generic apparel material skin safe unnamed: honest + konsa', async () => {
    const out = await askApparel('material skin ke liye safe hai?');
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/konsa|konsi|product ka naam/i);
  });
});

describe('brain52-5: dedupe / cheapest tie / species', () => {
  it('dog ke liye sab products: harness not deduped away', async () => {
    const out = await ask('dog ke liye sab products batao');
    expect(out.responseText).toMatch(/Harness/);
    expect(out.responseText).toMatch(/Dog Cooling Vest/);
  });
  it('sab se sasta: tie list only, no higher price inside', async () => {
    const out = await ask('sab se sasta product konsa hai?');
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/44\.95/);
    expect(out.responseText).not.toMatch(/Cat Window/);
  });
  it('kutte ke liye mat konsa sahi: mat options named', async () => {
    const out = await ask('kutte ke liye mat konsa sahi hai?');
    expect(out.responseText).toMatch(/XL Pet Cooling Mat/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('vest chhote dog ke liye: XS/small size route, vest named', async () => {
    const out = await ask('vest chhote dog ke liye hai?');
    expect(out.responseText).toMatch(/Dog Cooling Vest/);
    expect(out.responseText).toMatch(/XS|chest|size chart/i);
  });
});

describe('brain52-6: attribute binding fresh fuzz', () => {
  it('mat ka size kitna bada: dimensions honest, no pet script/vest price', async () => {
    const out = await ask('mat ka size kitna bada hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|konsa/i);
    expect(out.responseText).not.toMatch(/weight \(kg\)/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('fountain paani kitna aata: capacity honest, not price-only', async () => {
    const out = await ask('fountain mein paani kitna aata hai?');
    expect(out.responseText).toMatch(/Fountain/);
    expect(out.responseText).toMatch(/listed nahi|capacity|litre|liter/i);
  });
  it('harness leash ke sath: included-item honest, no order dump', async () => {
    const out = await ask('harness leash ke sath hai?');
    expect(out.responseText).toMatch(/Harness/);
    expect(out.responseText).toMatch(/leash.*listed nahi|listed nahi.*leash/i);
    expect(out.responseText).not.toMatch(/Options:/);
  });
  it('bandana dhone se rang utrega: RU wash/colour honest', async () => {
    const out = await ask('bandana dhone se rang utrega?');
    expect(out.responseText).toMatch(/Bandana/);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Colour options are not listed/);
  });
  it('guard: hammock kitne ka ambiguity unchanged', async () => {
    const out = await ask('hammock kitne ka hai');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/konsa/i);
  });
  it('guard: vest kitne ka single price unchanged', async () => {
    const out = await ask('vest kitne ka hai?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/konsa wala keh rahe/);
  });
});
