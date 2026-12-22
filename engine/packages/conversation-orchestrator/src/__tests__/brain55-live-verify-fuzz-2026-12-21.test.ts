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

const CANNED55 = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
/** Brain55 — ship-Brain53/54 live verify + fresh fuzz 57 shapes. */
describe('brain55', () => {
  it('3-item total ek vest ek bandana ek mat = 149.85 RU', async () => {
    const out = await ask('ek vest ek bandana aur ek mat total');
    expect(out.responseText).toMatch(/149\.85/);
    expect(out.responseText).toMatch(/Total ye banta hai/);
    expect(out.responseText).not.toMatch(CANNED55);
  });
  it('digit qty 2 vest 2 mat = 229.85 with 2-pack', async () => {
    const out = await ask('2 vest 2 mat kitne ke honge');
    expect(out.responseText).toMatch(/229\.85/);
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('vest ke baghair sirf bandana: bandana not bundle', async () => {
    const out = await ask('vest ke baghair sirf bandana milega?');
    expect(out.responseText).toMatch(/Cooling Bandana 2-Pack/);
    expect(out.responseText).not.toMatch(/Bundle/);
  });
  it('kharabi: faulty policy not order link', async () => {
    const out = await ask('vest mein kharabi hai kya karun');
    expect(out.responseText).toMatch(/photo proof/);
    expect(out.responseText).not.toMatch(/wagbreeze\.store/);
  });
  it('billii ke liye vest: species honest + cat options', async () => {
    const out = await ask('billii ke liye vest hai');
    expect(out.responseText).toMatch(/dog ke liye listed/);
    expect(out.responseText).toMatch(/Cat Window Hammock/);
  });
  it('vest geela: wet/wring listed line quoted', async () => {
    const out = await ask('vest geela karna lazmi hai kya');
    expect(out.responseText).toMatch(/Wet it, wring/);
  });
  it('filter alag se: separate price honest', async () => {
    const out = await ask('fountain ka filter kitne ka hai alag se');
    expect(out.responseText).toMatch(/alag se listed nahi/);
    expect(out.responseText).toMatch(/94\.95/);
  });
  it('100 dollar combo: budget list', async () => {
    const out = await ask('100 dollar mein kya kya milega combo');
    expect(out.responseText).toMatch(/budget mein/);
    expect(out.responseText).not.toMatch(/rupee/);
  });
  it('pehle wala: pronoun honest options', async () => {
    const out = await ask('pehle wala product phir se batao');
    expect(out.responseText).not.toMatch(CANNED55);
    expect(out.responseText).toMatch(/Listed options/);
  });
  it('XL size hai: listed size confirmed', async () => {
    const out = await ask('XL size hai vest mein');
    expect(out.responseText).toMatch(/XL size listed hai/);
  });
  it('bandana ek wala: single not listed note', async () => {
    const out = await ask('bandana kitne ka hai ek wala');
    expect(out.responseText).toMatch(/Alag single/);
  });
  it('saas websites/team count honest', async () => {
    const out = await askH('kitni websites par use kar sakta hoon');
    expect(out.responseText).not.toMatch(CANNED55);
    expect(out.responseText).toMatch(/listed nahi/);
    const out2 = await askH('team ke kitne log use kar sakte hain');
    expect(out2.responseText).not.toMatch(CANNED55);
  });
  it('apparel cap adjustable clarifier, shirt+cap total guard', async () => {
    const out = await askA('cap ka size adjustable hai');
    expect(out.responseText).not.toMatch(CANNED55);
    expect(out.responseText).toMatch(/Trail Cap/);
    expect(out.responseText).toMatch(/Beach Cap/);
    const total = await askA('shirt aur cap total kitna');
    expect(total.responseText).toMatch(/55\.00/);
  });
  it('guards: do vest, rates, hammock colour unchanged', async () => {
    expect((await ask('do vest kitne ke?')).responseText).toMatch(/99\.95/);
    expect((await ask('rates btao')).responseText).toMatch(/59\.95/);
    expect((await ask('hammock black wala chahiye')).responseText).toMatch(/Dog Car Hammock/);
  });
});
