import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const SHIPPING = '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided once your order is dispatched.';
const RETURNS = '[Returns and exchanges] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge.';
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
const APPAREL = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00\nURL: https://shop.example/products/rain-jacket',
  '[Rain Jacket] Available in Black and Red colours.',
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Trail Cap 2-Pack] Product: Trail Cap 2-Pack\nPrice: USD 20.00\nVariant: Default | Price: USD 20.00',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
const STORE:any={companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'};
function ask(message:string,opts:any={}){const dump=opts.dump??LIVE;const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:opts.profile??STORE} as any) as Promise<any>;}
const askA=(m:string)=>ask(m,{dump:APPAREL,profile:{companyName:'TrailShop',businessType:'ecommerce',domain:'shop.example'}});

/**
 * Brain53 — supervisor 20:32 PKT fresh typed paraphrase hunt on
 * Brain52 (63e96af): 66 shapes (negation/exclusion, comparison
 * tie, same-head dono, bare budget, two-in-budget, payment
 * method, bulk, wrong-item, power, usage, restock, colour,
 * dimensions, species) + apparel non-pet proof. ~15 fail/partial
 * classes reproduced before the fix.
 */
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

describe('brain53-1: negation / exclusion', () => {
  it('hammock nahi, mat rates: all three mats, not one litter mat', async () => {
    const out = await ask('hammock nahi chahiye, mat ke rates batao');
    expect(out.responseText).toMatch(/XL Pet Cooling Mat/);
    expect(out.responseText).toMatch(/Cat Litter Trapping Mat/);
    expect(out.responseText).toMatch(/Snuffle Mat/);
  });
  it('billi nahi, kutte ke liye: dog options only', async () => {
    const out = await ask('billi ke liye nahi, kutte ke liye kya hai?');
    expect(out.responseText).toMatch(/Dog Cooling Vest/);
    expect(out.responseText).not.toMatch(/Cat Window|Cat Litter|Cat Water/);
  });
  it('bandana chor kar baqi sab ke daam: rest listed, not canned', async () => {
    const out = await ask('bandana chor kar baqi sab ke daam');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Paw Cleaner Cup/);
    expect(out.responseText).toMatch(/94\.95/);
  });
  it('guard: vest ke ilawa sab se sasta unchanged', async () => {
    const out = await ask('vest ke ilawa sab se sasta konsa hai?');
    expect(out.responseText).toMatch(/24\.95/);
  });
});

describe('brain53-2: comparison tie + same-head dono', () => {
  it('vest aur harness farq: equal price stated, no cheaper claim', async () => {
    const out = await ask('vest aur harness mein farq kya hai?');
    expect(out.responseText).toMatch(/barabar hai/);
    expect(out.responseText).not.toMatch(/Kam price Dog Cooling Vest/);
  });
  it('fountain dono farq: both fountains + 15.00 gap', async () => {
    const out = await ask('fountain dono mein farq batao');
    expect(out.responseText).toMatch(/Cat Water Fountain — A\$79\.95/);
    expect(out.responseText).toMatch(/with Filter/);
    expect(out.responseText).toMatch(/15\.00/);
    expect(out.responseText).not.toMatch(/kis product se compare/);
  });
  it('guard: car vs window hammock farq cheaper still named', async () => {
    const out = await ask('car hammock aur window hammock mein kya farq hai?');
    expect(out.responseText).toMatch(/Kam price Cat Window Hammock/);
  });
});

describe('brain53-3: budget shapes', () => {
  it('mere paas sirf 50: budget list, not canned', async () => {
    const out = await ask('mere paas sirf 50 hain, kya le sakta hoon?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Cat Window Hammock/);
    expect(out.responseText).not.toMatch(/94\.95/);
  });
  it('80 se kam: in-budget list not truncated at 6', async () => {
    const out = await ask('80 dollar se kam mein kya kya milega?');
    expect(out.responseText).toMatch(/Harness/);
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).toMatch(/Cat Water Fountain/);
  });
  it('100 ke andar do cheezein: pair totals', async () => {
    const out = await ask('100 ke andar do cheezein chahiye');
    expect(out.responseText).toMatch(/69\.90/);
    expect(out.responseText).toMatch(/\+/);
  });
  it('generic apparel: mere paas sirf 50', async () => {
    const out = await askA('mere paas sirf 50 hain, kya le sakta hoon?');
    expect(out.responseText).toMatch(/Cotton Shirt/);
    expect(out.responseText).not.toMatch(/Rain Jacket/);
  });
});

describe('brain53-4: payment / bulk / wrong item', () => {
  it('bank transfer chalega: honest listed-nahi, not canned', async () => {
    const out = await ask('bank transfer chalega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Bank Transfer.*listed nahi/);
  });
  it('bulk 20 vest rate kam: bulk honest + single price', async () => {
    const out = await ask('bulk order 20 vest par rate kam hoga?');
    expect(out.responseText).toMatch(/Bulk.*listed nahi/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('galat cheez aa jaye: honest + listed exchange route', async () => {
    const out = await ask('galat cheez aa jaye to kya hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).toMatch(/30 din/);
  });
  it('generic apparel bank transfer', async () => {
    const out = await askA('bank transfer chalega?');
    expect(out.responseText).toMatch(/listed nahi/);
  });
});

describe('brain53-5: binding residuals', () => {
  it('car hammock stock khatam kab ayega: car hammock bound', async () => {
    const out = await ask('car hammock stock khatam to kab ayega?');
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).not.toMatch(/Cat Window/);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('harness green milega: listed blue/yellow, green honest', async () => {
    const out = await ask('harness green milega kya?');
    expect(out.responseText).toMatch(/blue, yellow/);
    expect(out.responseText).toMatch(/green.*listed nahi/);
    expect(out.responseText).not.toMatch(/Options:/);
  });
  it('fountain bijli: power honest, not price-only', async () => {
    const out = await ask('fountain ki bijli kitni lagti hai?');
    expect(out.responseText).toMatch(/bijli\/power.*listed nahi/);
  });
  it('hammock lambai chorai: both siblings named', async () => {
    const out = await ask('hammock ki lambai chorai batao');
    expect(out.responseText).toMatch(/Cat Window Hammock/);
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('paw cleaner billi ke liye: suitability honest, product bound', async () => {
    const out = await ask('paw cleaner billi ke panje ke liye hai?');
    expect(out.responseText).toMatch(/Paw Cleaner Cup/);
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).not.toMatch(/Cat Window/);
  });
  it('vest raat ko: usage honest, no order dump', async () => {
    const out = await ask('vest raat ko pehnana theek hai?');
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).not.toMatch(/Options:/);
  });
  it('fountain garam paani: both fountains, honest, not canned', async () => {
    const out = await ask('fountain mein garam paani dal sakte?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/with Filter/);
  });
  it('hammock barish: both siblings, no faulty dump', async () => {
    const out = await ask('hammock barish mein kharab hoga?');
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('ye wala chahiye agla step: asks which, lists options', async () => {
    const out = await ask('mujhe ye wala chahiye, agla step kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/konsa wala/);
  });
  it('generic apparel jacket green: listed black/red honest', async () => {
    const out = await askA('jacket green milega kya?');
    expect(out.responseText).toMatch(/black, red/);
    expect(out.responseText).toMatch(/green.*listed nahi/);
  });
  it('guard: kutte ke liye mat options unchanged', async () => {
    const out = await ask('kutte ke liye mat konsa sahi hai?');
    expect(out.responseText).toMatch(/XL Pet Cooling Mat/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
