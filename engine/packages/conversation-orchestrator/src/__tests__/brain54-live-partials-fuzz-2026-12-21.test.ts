import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const SHIPPING = '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided once your order is dispatched.';
const RETURNS = '[Returns and exchanges] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.';
// Live-shaped: duplicate/near titles as seen in ship-brain52 live log.
const LIVE = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nDescription: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on.\nSize Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Dog Cooling Vest Harness — Reflective Quick-Release] Available in Blue and Yellow colours with reflective trim.',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nURL: https://wagbreeze.store/products/dog-car-hammock-seat-cover',
  '[Dog Car Hammock Seat Cover] Product: Dog Car Hammock Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Dog Car Hammock & Waterproof Seat Cover] The car hammock seat cover protects your back seat on road trips. Ships in black or orange.',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
  '[Snuffle Mat Puzzle Feeder] Product: Snuffle Mat Puzzle Feeder\nPrice: AUD 54.95\nVariant: Default | Price: AUD 54.95',
  '[Snuffle Mat Puzzle Feeder] Description: Hide treats or kibble in the fabric folds and let your dog sniff them out.',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Paw Cleaner Cup] Product: Paw Cleaner Cup\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  '[Reusable Pet Hair Remover Roller] Product: Reusable Pet Hair Remover Roller\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  '[Portable Dog Water Bottle & Collapsible Bowl] Product: Portable Dog Water Bottle & Collapsible Bowl\nPrice: AUD 29.95\nVariant: Default | Price: AUD 29.95',
  '[Dog Splash Sprinkler Pad] Product: Dog Splash Sprinkler Pad\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
  SHIPPING, RETURNS,
].join('\n\n');
const HOME = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nWebsite scan that learns your offer\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nWhatsApp channel\nFree plan to start\nShopify sites add the widget with the embed snippet. No Wix embed variant is listed',
].join('\n\n');
const APPAREL = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00\nURL: https://shop.example/products/rain-jacket',
  '[Rain Jacket] Available in Black and Red colours.',
  '[Rain Jacket Hooded] Product: Rain Jacket Hooded\nPrice: USD 95.00\nVariant: Default | Price: USD 95.00',
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Trail Cap] Product: Trail Cap\nPrice: USD 20.00\nVariant: Default | Price: USD 20.00',
  '[Trail Cap] Available in Black or Orange.',
  '[Beach Cap] Product: Beach Cap\nPrice: USD 15.00\nVariant: Default | Price: USD 15.00',
  '[Yoga Mat] Product: Yoga Mat\nPrice: USD 30.00\nVariant: Default | Price: USD 30.00',
  '[Door Mat] Product: Door Mat\nPrice: USD 25.00\nVariant: Default | Price: USD 25.00',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
const STORE:any={companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'};
const SAAS:any={companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'};
function ask(message:string,opts:any={}){const dump=opts.dump??LIVE;const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:opts.turns??[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:opts.profile??STORE} as any) as Promise<any>;}
const askA=(m:string)=>ask(m,{dump:APPAREL,profile:{companyName:'TrailShop',businessType:'ecommerce',domain:'shop.example'}});
const askH=(m:string)=>ask(m,{dump:HOME,profile:SAAS});


// Colour line under the DUPLICATE car-hammock title only (live
// shape: swap ask bound the Cat Window Hammock).
const LIVE_DUP_COLOUR = LIVE.replace(
  '[Dog Car Hammock & Waterproof Seat Cover] The car hammock seat cover protects your back seat on road trips. Ships in black or orange.',
  '[Dog Car Hammock Seat Cover] The car hammock seat cover protects your back seat on road trips. Ships in black or orange.');
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

/**
 * Brain54 — ship-Brain52 live partials (20:45 PKT) + fresh typed
 * fuzz (~60 unseen shapes): multi-item total vest-vs-harness
 * clarifier on live titles, colour-swap/want binding, bare-head
 * colour clarifier, generic install steps, rating/pronoun/
 * competitor/material-kapra/attribute canned classes.
 */
describe('brain54-1: live partials', () => {
  it('do vest aur ek mat total discount: total, not vest-vs-harness clarifier', async () => {
    const out = await ask('do vest aur ek mat total discount ke sath');
    expect(out.responseText).not.toMatch(/Total se pehle ye confirm/);
    expect(out.responseText).toMatch(/164\.90/);
  });
  it('hammock orange ki jagah black (colour under duplicate title): car hammock bound', async () => {
    const out = await ask('hammock orange ki jagah black milega?', { dump: LIVE_DUP_COLOUR });
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).not.toMatch(/Cat Window/);
    expect(out.responseText).toMatch(/Black, Orange|black, orange/i);
  });
  it('hammock black wala chahiye: colour-listing sibling bound', async () => {
    const out = await ask('hammock black wala chahiye');
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).not.toMatch(/Cat Window Hammock — A\$44/);
  });
  it('mat grey colour: sibling clarifier, not one mat', async () => {
    const out = await ask('mat grey colour mein hai?');
    expect(out.responseText).toMatch(/XL Pet Cooling Mat/);
    expect(out.responseText).toMatch(/Cat Litter Trapping Mat/);
    expect(out.responseText).toMatch(/konsa wala/i);
  });
  it('mat blue: clarifier too', async () => {
    const out = await ask('mat blue mein hai kya?');
    expect(out.responseText).toMatch(/konsa wala/i);
  });
  it('fountain silver: both fountains asked, not one bound', async () => {
    const out = await ask('fountain silver colour mein milega?');
    expect(out.responseText).toMatch(/with Filter/);
    expect(out.responseText).toMatch(/konsa wala/i);
  });
  it('homepage install kese karun: numbered embed steps', async () => {
    const out = await askH('install kese karun apni website par?');
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
    expect(out.responseText).not.toMatch(/steps yahan listed nahi|exact steps.*listed nahi/i);
  });
  it('homepage how do I install it: numbered steps EN', async () => {
    const out = await askH('how do I install it on my website?');
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
  });
  it('generic apparel mat grey clarifier + cap swap bound', async () => {
    const out = await askA('mat grey colour mein hai?');
    expect(out.responseText).toMatch(/Yoga Mat/);
    expect(out.responseText).toMatch(/Door Mat/);
    const cap = await askA('cap orange ki jagah black milega?');
    expect(cap.responseText).toMatch(/Trail Cap/);
    expect(cap.responseText).not.toMatch(/Beach Cap/);
  });
  it('guard: harness green unchanged (single sibling)', async () => {
    const out = await ask('harness green milega kya?');
    expect(out.responseText).toMatch(/blue, yellow/);
    expect(out.responseText).toMatch(/green.*listed nahi/);
  });
  it('guard: car hammock black colour explicit unchanged', async () => {
    const out = await ask('car hammock black colour mein hai?');
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).not.toMatch(/Cat Window/);
  });
});

describe('brain54-2: pronoun / rating / competitor / material', () => {
  it('doosra wala dikhao: asks which + options, not canned', async () => {
    const out = await ask('doosra wala dikhao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/konsa wala/i);
  });
  it('ye kitne ka hai (no context): asks which', async () => {
    const out = await ask('ye kitne ka hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/konsa wala/i);
  });
  it('uski price kya hai: asks which', async () => {
    const out = await ask('uski price kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/konsa wala/i);
  });
  it('photo mein wala colour: honest + which product', async () => {
    const out = await ask('photo mein wala colour milega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/listed nahi|konsa/i);
  });
  it('vest rating stars: rating honest, not price-only', async () => {
    const out = await ask('vest ki rating kitne stars hai?');
    expect(out.responseText).toMatch(/rating|stars/i);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('Petbarn se sasta ya mehenga: no invented competitor comparison', async () => {
    const out = await ask('Petbarn se sasta hai ya mehenga?');
    expect(out.responseText).not.toMatch(/Us se kam price wali/);
    expect(out.responseText).toMatch(/listed nahi|confirm nahi|dawa nahi/i);
  });
  it('vest ka kapra: no snuffle fabric leak', async () => {
    const out = await ask('vest ka kapra konsa hai?');
    expect(out.responseText).not.toMatch(/sniff|kibble|treats/i);
    expect(out.responseText).toMatch(/listed nahi|material/i);
  });
  it('sab se zyada bikne wala: no priciest-as-popular, ranking honest', async () => {
    const out = await ask('sab se zyada bikne wala product konsa hai?');
    expect(out.responseText).toMatch(/ranking.*listed nahi|listed nahi.*ranking/i);
    expect(out.responseText).not.toMatch(/94\.95/);
  });
  it('generic apparel bikne wala: no dog/cat prompt', async () => {
    const out = await askA('sab se zyada bikne wala konsa hai?');
    expect(out.responseText).not.toMatch(/dog ya cat/);
  });
});

describe('brain54-3: attribute honest classes', () => {
  it('vest expiry: honest, not product dump', async () => {
    const out = await ask('vest ki expiry date kya hai?');
    expect(out.responseText).toMatch(/expiry/i);
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).not.toMatch(/Options:/);
  });
  it('bandana kitne din chalega: lifespan honest', async () => {
    const out = await ask('bandana kitne din chalega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('mat par dog so sakta raat bhar: usage honest + which mat', async () => {
    const out = await ask('mat par dog so sakta hai raat bhar?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('fountain paani badalna: interval honest', async () => {
    const out = await ask('fountain ka paani kitne din baad badalna chahiye?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('vest manual guide: honest', async () => {
    const out = await ask('vest ke sath manual ya guide aati hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/manual|guide/i);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('pin location: honest route, not canned', async () => {
    const out = await ask('address par pin location bhej dun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/pin|location/i);
  });
  it('driver call: honest listed-nahi beside shipping facts', async () => {
    const out = await ask('delivery wala driver call karega kya?');
    expect(out.responseText).toMatch(/driver|call/i);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('mat phisalta: slip honest + which mat', async () => {
    const out = await ask('mat phisalta to nahi hai floor par?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('fountain awaaz: noise honest', async () => {
    const out = await ask('fountain awaaz karta hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('bandana tight: fit honest', async () => {
    const out = await ask('bandana gale mein tight to nahi hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('vest ke neeche harness: layering honest', async () => {
    const out = await ask('vest ke neeche harness pehna sakte hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('original ya copy: authenticity honest, not origin dump', async () => {
    const out = await ask('kya ye original hai ya copy?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/original|copy|asli/i);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('hammock weight bardasht: both siblings, honest', async () => {
    const out = await ask('hammock kitna weight bardasht kar sakta hai?');
    expect(out.responseText).toMatch(/Cat Window Hammock/);
    expect(out.responseText).toMatch(/Dog Car Hammock/);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('mat haftay dhona: frequency honest + which mat', async () => {
    const out = await ask('mat haftay mein kitni baar dhona chahiye?');
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).toMatch(/konsa|XL Pet Cooling Mat/);
  });
  it('harness buckle toot: Roman Urdu mirror', async () => {
    const out = await ask('harness ka buckle toot jaye to?');
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).not.toMatch(/Whether the/);
  });
  it('size chart inch: cm converted to inches', async () => {
    const out = await ask('size chart inch mein batao, cm samajh nahi aata');
    expect(out.responseText).toMatch(/inch/i);
    expect(out.responseText).toMatch(/17\.7|21\.7|25\.6|29\.5|33\.5/);
  });
  it('teen mat: totals wording not dono for three', async () => {
    const out = await ask('teen mat kitne ke?');
    expect(out.responseText).toMatch(/149\.85/);
    expect(out.responseText).not.toMatch(/dono totals/);
  });
  it('generic apparel jacket warranty guard + rating', async () => {
    const out = await askA('jacket ki rating kitne stars hai?');
    expect(out.responseText).toMatch(/listed nahi/);
    expect(out.responseText).not.toMatch(/Dog|Cat/);
  });
});
