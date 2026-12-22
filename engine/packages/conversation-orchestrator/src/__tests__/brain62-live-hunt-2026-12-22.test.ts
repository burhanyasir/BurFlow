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
/** Brain62 — hourly live hunt 2026-12-22 02:53 PKT, 20 novel typed probes.
 * Live fails: vest-vs-mat comparison answered with bundle only;
 * widget-colour ask misrouted to install steps; random general
 * questions (capital, percent math) canned/price decline;
 * chew-damage replacement generic canned; rain-use disambiguation
 * dodge; RU word-qty do-vest-do-mat headline bound to litter mat. */
describe('brain62 live hunt', () => {
  it('vest vs mat comparison RU: both prices, no bundle-only', async () => {
    const o = await ask('vest aur mat mein se garmi ke liye zyada behtar konsa hai?');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).toMatch(/mat/i);
  });
  it('widget colour RU: customization answer, not install decline', async () => {
    const o = await askH('widget ka colour meri website jaisa kar sakte hain?');
    expect(o.responseText).toMatch(/colour|color|custom/i);
    expect(o.responseText).not.toMatch(/install\/setup ke exact steps/i);
  });
  it('general capital RU: Canberra, no canned decline', async () => {
    const o = await askH('Australia ka capital konsa sheher hai?');
    expect(o.responseText).toMatch(/Canberra/i);
  });
  it('general percent math RU: 30, not price decline', async () => {
    const o = await askH('200 ka 15 percent kitna hota hai?');
    expect(o.responseText).toMatch(/\b30\b/);
    expect(o.responseText).not.toMatch(/price andaze/i);
  });
  it('chew damage RU: damage/photo specific honest, not generic canned', async () => {
    const o = await ask('kutta vest ko kaat de to replacement milegi?');
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).toMatch(/photo|damaged|faulty|kaat|chew/i);
  });
  it('rain use RU: wet/wring specific, not which-one dodge', async () => {
    const o = await ask('vest barish mein geela ho jaye to kaam karega?');
    expect(o.responseText).not.toMatch(/konsa wala keh rahe hain/i);
    expect(o.responseText).toMatch(/geela|wet|wring|barish/i);
  });
  it('RU word qty do vest do mat: cooling-mat total 229.85 headline', async () => {
    const o = await ask('do vest aur do mat ka total kitna hoga?');
    expect(o.responseText).toMatch(/229\.85/);
    expect(o.responseText).not.toMatch(/Total A\$199\.85/);
  });

  it('EN variants: comparison, percent, capital, chew, widget colour', async () => {
    const cmp = await ask('which is better in the heat, the vest or the mat?');
    expect(cmp.responseText).toMatch(/59\.95/); expect(cmp.responseText).toMatch(/64\.95/);
    const pct = await askH('what is 15% of 200?');
    expect(pct.responseText).toMatch(/\b30\b/);
    const cap = await askH('what is the capital of Australia?');
    expect(cap.responseText).toMatch(/Canberra/i);
    const chew = await ask('if my dog chews the vest, will I get a replacement?');
    expect(chew.responseText).toMatch(/photo|chew/i);
    expect(chew.responseText).not.toMatch(/temporarily unavailable/i);
    const col = await askH('can I change the widget colour to match my website?');
    expect(col.responseText).toMatch(/colour|color|custom/i);
  });
  it('guard digit qty still 229.85', async () => {
    const o = await ask('2 vest 2 mat total');
    expect(o.responseText).toMatch(/229\.85/);
  });
  it('guard plan price still binds', async () => {
    const o = await askH('Pro plan ki price kya hai?');
    expect(o.responseText).toMatch(/49/);
  });
});
