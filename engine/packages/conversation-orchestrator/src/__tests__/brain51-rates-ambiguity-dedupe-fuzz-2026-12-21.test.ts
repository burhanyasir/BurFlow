import { describe, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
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
// Live-shaped duplicate listings (same product scraped under near-duplicate titles)
const DUP = [
  LIVE,
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Dog Car Hammock Seat Cover] Product: Dog Car Hammock Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Dog Splash Sprinkler Pad] Product: Dog Splash Sprinkler Pad\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
  '[Dog Splash Sprinkler Pad] Product: Dog Splash Sprinkler Pad\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
  '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
  '[Snuffle Mat Puzzle Feeder] Product: Snuffle Mat Puzzle Feeder\nPrice: AUD 54.95\nVariant: Default | Price: AUD 54.95',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const APPAREL = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00\nURL: https://shop.example/products/rain-jacket',
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Rain Jacket + Trail Shirt Bundle] Product: Rain Jacket + Trail Shirt Bundle\nPrice: USD 100.00\nVariant: Default | Price: USD 100.00',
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
 * Brain51 — live 18:55 PKT fails + fresh typed fuzz 2026-12-21
 * 18:53 PKT (~75 probes, WagBreeze-shaped fixture + duplicate-
 * listing fixture + apparel non-pet proof). Real fails
 * reproduced before fix:
 *  1. "rates btao" canned EN decline live; "sab ke rates batao"
 *     canned RU (rates batao worked).
 *  2. Bare-head price ambiguity: "hammock kitne ka hai" quoted
 *     only Cat Window A$44.95; "cooling wala kitne ka" vest only.
 *  3. Near-duplicate listings in category/budget lists (vest
 *     Australia + vest Wet/Wring both A$59.95; car hammock
 *     Seat Cover + & Waterproof Seat Cover both A$79.95).
 *  4. "vest mehnga hai kuch sasta batao" / loyal-discount got
 *     shipping/exchange objection boilerplate, no cheaper list.
 *  5. "do vest aur ek mat total discount ke sath" canned.
 *  6. Colour swap, parso delivery, vest dho/machine wash,
 *     smell, return-postage who-pays, address badalna, order
 *     size change, kitni-dair duration, bandana gila, sleep
 *     wear, free-with-purchase, qistoon, exchange extra cost,
 *     har-car fit, chipak durability, tasveer/video, email
 *     order, pack mixed size/colour, cat-ke-liye-vest species
 *     mismatch, pet heatstroke/haanp sales pitch.
 * Generic core only; honest listed-nahi where KB silent.
 */

const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

describe('brain51-1: bare rates asks', () => {
  it('rates btao lists prices in Roman Urdu (live fail)', async () => {
    const out = await ask('rates btao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/listed prices hain/i);
  });
  it('sab ke rates batao lists prices', async () => {
    const out = await ask('sab ke rates batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('generic apparel rates btao lists prices', async () => {
    const out = await askApparel('rates btao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/80\.00/);
    expect(out.responseText).toMatch(/40\.00/);
  });
});

describe('brain51-2: bare-head price ambiguity', () => {
  it('hammock kitne ka hai names both hammocks', async () => {
    const out = await ask('hammock kitne ka hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/konsa/i);
  });
  it('hammock ka rate batao names both', async () => {
    const out = await ask('hammock ka rate batao');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
  it('cooling wala kitne ka names vest and mat', async () => {
    const out = await ask('cooling wala kitne ka hai?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/konsa/i);
  });
  it('guard: car hammock kitne ka single price', async () => {
    const out = await ask('car hammock kitne ka hai?');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
  it('dup fixture: hammock ambiguity dedupes near-duplicate', async () => {
    const out = await askDup('hammock kitne ka hai?');
    expect(out.responseText).toMatch(/2 products/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
});

describe('brain51-3: near-duplicate dedupe in lists', () => {
  it('garmi mein dog ke liye kya hai: no duplicate vest/hammock', async () => {
    const out = await askDup('garmi mein dog ke liye kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/Dog Cooling Vest Australia/);
    expect(out.responseText).not.toMatch(/Dog Car Hammock Seat Cover —/);
    expect((out.responseText.match(/Sprinkler Pad/g) || []).length).toBe(1);
  });
  it('budget-fit 4 items: car hammock combo once', async () => {
    const out = await askDup('vest aur mat aur bandana aur hammock 200 ke andar aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/179\.80/);
    expect(out.responseText).toMatch(/214\.80/);
    expect((out.responseText.match(/214\.80/g) || []).length).toBe(1);
  });
});

describe('brain51-4: cheaper alternative + loyal discount', () => {
  it('vest mehnga kuch sasta: cheaper listed incl pack-only bandana', async () => {
    const out = await ask('vest mehnga hai kuch sasta batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
  it('generic apparel jacket mehngi kuch sasta: shirt listed', async () => {
    const out = await askApparel('jacket mehngi hai kuch sasta batao');
    expect(out.responseText).toMatch(/40\.00/);
  });
  it('loyal customer discount honest not listed', async () => {
    const out = await ask('pehle bhi order kiya tha loyal customer discount milega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
});

describe('brain51-5: quantity+discount total, colour swap, parso', () => {
  it('do vest aur ek mat total discount: 164.90 pack form', async () => {
    const out = await ask('do vest aur ek mat total discount ke sath');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/164\.90/);
    expect(out.responseText).toMatch(/discount yahan listed nahi|alag discount/i);
  });
  it('hammock orange ki jagah black: listed colours, swap not listed', async () => {
    const out = await ask('hammock orange ki jagah black mil jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/black/i);
    expect(out.responseText).toMatch(/orange/i);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('parso tak delivery: no promise, listed estimate', async () => {
    const out = await ask('parso tak delivery ho jayegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/7-17/);
  });
});

describe('brain51-6: wash, smell, return postage, order changes', () => {
  it('vest dho sakte machine mein: honest, not card dump', async () => {
    const out = await ask('vest dho sakte hain machine mein?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Options: XS/);
  });
  it('vest mein smell: honest, not card dump', async () => {
    const out = await ask('vest mein smell to nahi aati?');
    expect(out.responseText).toMatch(/smell/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Options: XS/);
  });
  it('return kharcha kon dega: you pay postage, replacement free', async () => {
    const out = await ask('return bhejne ka kharcha kon dega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/postage aap ko/i);
    expect(out.responseText).toMatch(/replacement bilkul free/i);
  });
  it('wapis postage kitni: who-pays + amount not listed', async () => {
    const out = await ask('wapis bhejne ki postage kitni lagegi?');
    expect(out.responseText).toMatch(/postage aap ko/i);
    expect(out.responseText).toMatch(/exact raqam yahan listed nahi/i);
  });
  it('order place address badalna: honest + order number route', async () => {
    const out = await ask('order place kar diya address badalna hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/order number/i);
  });
  it('order size change: pre-dispatch not listed + exchange route', async () => {
    const out = await ask('order kar diya hai size change karna hai');
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/30 din/);
  });
  it('size na aye extra paisay: replacement free, only postage', async () => {
    const out = await ask('size na aye to dusra bhej doge paisay extra lagenge?');
    expect(out.responseText).toMatch(/replacement bilkul free/i);
    expect(out.responseText).toMatch(/return postage/i);
    expect(out.responseText).not.toMatch(/weight \(kg\)/);
  });
});

describe('brain51-7: duration, wetting, sleep, free, qistoon, fit, chipak', () => {
  it('vest kitni dair thanda: duration honest', async () => {
    const out = await ask('vest kitni dair thanda rakhta hai?');
    expect(out.responseText).toMatch(/duration yahan listed nahi/i);
  });
  it('bandana gila karna parta: honest, not card dump', async () => {
    const out = await ask('bandana gila karna parta hai kya?');
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('dog vest pehen kar so sakta: honest', async () => {
    const out = await ask('dog vest pehen kar so sakta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('vest ke sath bandana free: not listed + bundle named', async () => {
    const out = await ask('vest ke sath bandana free milega?');
    expect(out.responseText).toMatch(/free.*listed nahi|listed nahi/i);
    expect(out.responseText).toMatch(/74\.90/);
  });
  it('200 se zyada order par free: not listed', async () => {
    const out = await ask('200 dollar se zyada order par kuch free milega?');
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('qistoon mein payment: honest not listed', async () => {
    const out = await ask('qistoon mein payment ho jayegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/qistoon mein payment yahan listed nahi/i);
  });
  it('car hammock har car fit: fitment honest, no pet size script', async () => {
    const out = await ask('car hammock har car mein fit ho jayega?');
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/weight \(kg\)/);
  });
  it('window hammock chipak mazbooti: durability honest', async () => {
    const out = await ask('window hammock sheeshe par mazbooti se chipak jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
});

describe('brain51-8: media, email order, pack composition, species, distress', () => {
  it('vest ki tasveer bhej do: media honest + product link', async () => {
    const out = await ask('vest ki tasveer bhej do');
    expect(out.responseText).toMatch(/tasveer\/video main yahan se nahi bhej sakta/i);
    expect(out.responseText).toMatch(/wagbreeze\.store\/products\/dog-cooling-vest/);
  });
  it('video hai vest ki: media honest', async () => {
    const out = await ask('video hai vest ki use karte hue?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed tafseel mein nahi/i);
  });
  it('email par order: channel honest', async () => {
    const out = await ask('email par order bhej dun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/email par order lena yahan listed nahi/i);
  });
  it('vest 2 pack dono size alag: mixed pack honest, not total', async () => {
    const out = await ask('vest 2 pack mein dono size alag alag le sakte hain?');
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Do ka total/);
  });
  it('ek pack mein M aur L dono: mixed pack honest', async () => {
    const out = await ask('ek pack mein M aur L dono milenge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('bandana 2 pack colour alag: mixed pack honest + pack price', async () => {
    const out = await ask('bandana 2 pack mein colour alag alag honge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/24\.95/);
  });
  it('cat ke liye vest: species mismatch named + cat options', async () => {
    const out = await ask('cat ke liye vest hai kya?');
    expect(out.responseText).toMatch(/dog \(kutte\) ke liye listed/i);
    expect(out.responseText).toMatch(/Cat Window Hammock/);
  });
  it('dog heatstroke: vet urgent, no sales pitch', async () => {
    const out = await ask('dog ko heatstroke ho gaya hai vest pehna dun?');
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).toMatch(/urgent/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('dog haanp raha: vet urgent', async () => {
    const out = await ask('garmi zyada hai dog haanp raha hai kya karun?');
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('generic apparel shirt wash: honest care', async () => {
    const out = await askApparel('shirt wash kese karni hai?');
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('guard: vest kitne ka single price unchanged', async () => {
    const out = await ask('vest kitne ka hai?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/konsa wala keh rahe/);
  });
});
