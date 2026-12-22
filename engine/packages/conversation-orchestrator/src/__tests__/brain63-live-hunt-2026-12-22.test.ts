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
  '[Frozen Treat Mold] Product: Frozen Treat Mold\nPrice: AUD 19.95\nVariant: Default | Price: AUD 19.95\nDescription: Fill the mold, place it flat in the freezer until frozen solid, then pop the treats out to serve.',
  SHIPPING, RETURNS,
].join('\n\n');
const HOME = [
  '[Analytics] Analytics dashboard: conversation volume, average confidence, qualification rate, handoff rate, conversation stage distribution, top objections, traffic sources, time on page, entry pages, exit pages and top journeys.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Widget customization] Customize the widget to match your brand: widget colour, greeting and position can be changed from Settings.\n\n[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nWebsite scan that learns your offer\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nWhatsApp channel\nFree plan to start\nShopify sites add the widget with the embed snippet. No Wix embed variant is listed',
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


const CANNED = /temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. Prices/i;
/** Brain63 — hourly live hunt 2026-12-22 03:53 PKT.
 * Live fails: cooling-mat freezer ask bound to treat-mold record;
 * PO Box ignored by generic shipping; reflective vest disambiguation
 * dodge though a Reflective variant is named; compound capital+guna
 * math price-declined; mat-lick toxicity generic canned; hammock
 * seat-belt generic fitment dodge; team roles/permissions generic
 * canned; visitor-tracking answer omitted listed signals. */
describe('brain63 live hunt', () => {
  it('1 cooling mat freezer RU: binds mat, never treat-mold text', async () => {
    const o = await ask('cooling mat ko freezer mein rakhna padta hai ya khud thanda hota hai?');
    expect(o.responseText).toMatch(/mat/i);
    expect(o.responseText).not.toMatch(/treat|pop the treats/i);
    expect(o.responseText).toMatch(/freezer|fridge|khud|listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/temporarily unavailable/i);
  });
  it('1 EN: does the cooling mat need the freezer or does it cool itself?', async () => {
    const o = await ask('does the cooling mat need to go in the freezer or does it cool itself?');
    expect(o.responseText).toMatch(/mat/i);
    expect(o.responseText).not.toMatch(/treat|pop the treats/i);
    expect(o.responseText).not.toMatch(/temporarily unavailable/i);
  });
  it('2 PO Box RU: specifically addressed, honest, keeps shipping facts', async () => {
    const o = await ask('PO Box par delivery ho jati hai kya?');
    expect(o.responseText).toMatch(/PO Box/i);
    expect(o.responseText).toMatch(/listed nahi|not listed|confirm/i);
    expect(o.responseText).toMatch(/free|dispatch/i);
  });
  it('3 reflective vest RU: reflective variant named, price, no dodge', async () => {
    const o = await ask('vest raat ko chamakta hai, reflective strip hai is mein?');
    expect(o.responseText).toMatch(/reflective/i);
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(/konsa wala keh rahe hain/i);
  });
  it('4 compound capital+guna RU: Islamabad and 540', async () => {
    const o = await askH('Pakistan ka capital konsa hai aur 45 guna 12 kitna hota hai?');
    expect(o.responseText).toMatch(/Islamabad/);
    expect(o.responseText).toMatch(/\b540\b/);
    expect(o.responseText).not.toMatch(/price andaze/i);
  });
  it('4 EN compound + guna alone + broader capital', async () => {
    const o = await askH('what is the capital of France and what is 45 times 12?');
    expect(o.responseText).toMatch(/Paris/);
    expect(o.responseText).toMatch(/\b540\b/);
    const g = await askH('45 guna 12 kitna hota hai?');
    expect(g.responseText).toMatch(/\b540\b/);
    const c = await askH('South Africa ka capital konsa hai?');
    expect(c.responseText).toMatch(/Pretoria/);
  });
  it('5 mat lick toxicity RU: specific honest, vet/team, no guarantee', async () => {
    const o = await ask('mat ko kutta chaat le to zehreela to nahi hai?');
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).toMatch(/zehreela|toxic|chaat|lick/i);
    expect(o.responseText).toMatch(/vet|team|listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/bilkul safe|100% safe|guarantee hai/i);
  });
  it('5 EN: is the mat toxic if my dog licks it?', async () => {
    const o = await ask('is the cooling mat toxic if my dog licks it?');
    expect(o.responseText).toMatch(/toxic|lick/i);
    expect(o.responseText).toMatch(/vet|team|not listed/i);
    expect(o.responseText).not.toMatch(/temporarily unavailable/i);
  });
  it('6 hammock seat belt RU: specifically addressed, price kept', async () => {
    const o = await ask('car hammock seat belt ke sath lag jata hai kya?');
    expect(o.responseText).toMatch(/seat ?belt/i);
    expect(o.responseText).toMatch(/listed nahi|not listed|confirm/i);
    expect(o.responseText).toMatch(/79\.95/);
  });
  it('7 team roles/permissions RU: specific honest, not generic canned', async () => {
    const o = await askH('team mein alag alag roles aur permissions milti hain?');
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).toMatch(/role|permission/i);
    expect(o.responseText).toMatch(/listed nahi|not listed|confirm/i);
  });
  it('7b team seats surfaced when grounded in KB', async () => {
    const dump = HOME + '\n\n[Team] Invite team members to your workspace. Starter includes 3 team seats.';
    const o = await ask('team mein alag alag roles aur permissions milti hain?', { dump, profile: SAAS });
    expect(o.responseText).toMatch(/role|permission/i);
    expect(o.responseText).toMatch(/seat/i);
  });
  it('8 visitor tracking RU: listed signals surfaced, cart/bought honest', async () => {
    const o = await askH('visitor tracking mein kya kya dikhta hai dashboard par?');
    expect(o.responseText).toMatch(/time on page|kitni der|time/i);
    expect(o.responseText).toMatch(/entry|exit|journey|journeys/i);
    // add-to-cart / bought are NOT in the fixture: must not claim shown
    expect(o.responseText).not.toMatch(/add-to-cart[^.]*dikhta|bought[^.]*dikhta|cart[^.]*shown/i);
    expect(o.responseText).toMatch(/add-to-cart|cart|bought|khareed/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('guards: vest price, plan price, plain shipping still work', async () => {
    const v = await ask('vest ki price kya hai?');
    expect(v.responseText).toMatch(/59\.95/);
    const p = await askH('Pro plan ki price kya hai?');
    expect(p.responseText).toMatch(/49/);
    const s = await ask('shipping kitne din mein hoti hai?');
    expect(s.responseText).toMatch(/dispatch|din|days/i);
    expect(s.responseText).not.toMatch(/PO Box/i);
  });
});
