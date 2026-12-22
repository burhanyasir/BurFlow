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

const T=(pairs:[string,string][])=>pairs.map(([message,response])=>({message,response,polarity:0,frustration:0,urgency:0,timestamp:Date.now()}));
const CLINIC=['[Dental Cleaning] Dental cleaning and checkup is A$95 for a 45 minute appointment.','[Teeth Whitening] Teeth whitening treatment is A$249.','[Hours] Open Monday to Friday, 8am to 6pm. Closed weekends.','[Insurance] We accept Delta Dental and Cigna insurance plans.','[Booking] Book an appointment online or by phone. New patients welcome.'].join('\n');
const REST=['[Menu] Chicken Biryani is A$22. Family Platter is A$58 and serves four people.','[Delivery] Delivery takes 45-60 minutes. Delivery fee is A$4.95 within 5km.','[Booking] Bookings for groups of 8 or more need one day notice.','[Hours] Open Tuesday to Sunday, 11am to 10pm. Closed Mondays.','[Dietary] Vegetarian and gluten-free options are marked on the menu.'].join('\n');
const EDU=['[Web Design Course] Web Design course tuition is A$899 for 8 weeks of classes.','[Data Analytics Course] Data Analytics course tuition is A$1,299 for 12 weeks of classes.','[Counselling] Book a free counselling session before admission to choose a course.','[Timings] Evening classes run Monday to Thursday, 6pm to 9pm on campus.','[Admission] Admission needs a school certificate. Fees can be paid in instalments.'].join('\n');
const askC=(m:string)=>ask(m,{dump:CLINIC,profile:{companyName:'Bright Dental',businessType:'Dental clinic'}});
const askR=(m:string)=>ask(m,{dump:REST,profile:{companyName:'Spice Route',businessType:'Restaurant'}});
const askE=(m:string)=>ask(m,{dump:EDU,profile:{companyName:'SkillBridge Academy',businessType:'Education'}});
const vestTurn=T([['dog cooling vest kitne ka hai','Dog Cooling Vest Australia A$59.95 hai, 2-pack A$99.95.']]);
const twoTurn=T([['vest aur cooling mat dono ke rate batao','Dog Cooling Vest A$59.95 hai aur XL Pet Cooling Mat A$64.95 hai.']]);
const harnessTurn=T([['cooling vest harness hai','Dog Cooling Vest Harness A$59.95 hai, Blue aur Yellow colours mein.']]);
const switchTurn=T([['vest kitne ka hai','Dog Cooling Vest A$59.95 hai.'],['acha fountain ka batao','Cat Water Fountain A$79.95 hai.']]);
const qtyTurn=T([['do vest kitne ke honge','Do vest 2-pack mein A$99.95 ke hain.']]);
const CANNED57=/don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

/** Brain57 — hourly hunt 22:53 PKT: multi-turn pronoun/ordinal/
 * quantity-change follow-ups, clinic/restaurant/education typed
 * hunt on multi-business fixtures, decline matrix spot-check.
 * 70 fresh shapes probed; reproduce-first fails below. */
describe('brain57 multi-turn',()=>{
  it('pehle wala = first mentioned (vest)',async()=>{
    const o=await ask('pehle wala kitne ka tha',{turns:twoTurn});
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('doosra wala = second mentioned (cooling mat)',async()=>{
    const o=await ask('doosra wala kitne ka hai',{turns:twoTurn});
    expect(o.responseText).toMatch(/64\.95/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('second one EN = mat',async()=>{
    const o=await ask('what about the second one, how much is it',{turns:twoTurn});
    expect(o.responseText).toMatch(/64\.95/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('nahi woh nahi doosra = mat',async()=>{
    const o=await ask('nahi woh nahi, doosra wala chahiye',{turns:twoTurn});
    expect(o.responseText).toMatch(/64\.95/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('not that one other EN = mat',async()=>{
    const o=await ask('not that one, the other one please',{turns:twoTurn});
    expect(o.responseText).toMatch(/64\.95/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('topic switch: usi ki price = fountain',async()=>{
    const o=await ask('usi ki price kya hai',{turns:switchTurn});
    expect(o.responseText).toMatch(/79\.95/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('usi ka colour: harness blue/yellow only, no hammock black/orange leak',async()=>{
    const o=await ask('usi ka colour batao',{turns:harnessTurn});
    expect(o.responseText).toMatch(/Blue/); expect(o.responseText).toMatch(/Yellow/);
    expect(o.responseText).not.toMatch(/Black|Orange/);
  });
  it('neela rang follow-up: blue listed for harness',async()=>{
    const o=await ask('us mein neela rang hai kya',{turns:harnessTurn});
    expect(o.responseText).not.toMatch(CANNED57);
    expect(o.responseText).toMatch(/Blue|blue/);
  });
  it('doosre ka colour: mat colours not harness',async()=>{
    const o=await ask('doosre wale ka colour kya hai',{turns:twoTurn});
    expect(o.responseText).not.toMatch(/Harness/);
    expect(o.responseText).not.toMatch(CANNED57);
  });
  it('woh wala bara size: listed sizes, no weight script only',async()=>{
    const o=await ask('woh wala bare size mein milega',{turns:vestTurn});
    expect(o.responseText).toMatch(/XL/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('teen kar do: 3 vest total 159.90 (2-pack+single)',async()=>{
    const o=await ask('teen kar do total kitna hoga',{turns:qtyTurn});
    expect(o.responseText).toMatch(/159\.90/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('2 ki jagah 3: same 159.90 not 2-pack price',async()=>{
    const o=await ask('2 ki jagah 3 kar do',{turns:qtyTurn});
    expect(o.responseText).toMatch(/159\.90/);
  });
  it('ek aur add: 3 vest 159.90',async()=>{
    const o=await ask('ek aur add kar do total batao',{turns:qtyTurn});
    expect(o.responseText).toMatch(/159\.90/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('make it three EN: 159.90',async()=>{
    const o=await ask('make it three instead, what is the total',{turns:qtyTurn});
    expect(o.responseText).toMatch(/159\.90/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('sirf ek hi kar do: single 59.95',async()=>{
    const o=await ask('nahi sirf ek hi kar do',{turns:qtyTurn});
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('usi ke saath bandana total: bundle/separate, no garbled usi item',async()=>{
    const o=await ask('usi ke saath bandana bhi le loon to total',{turns:vestTurn});
    expect(o.responseText).toMatch(/74\.90|84\.90/);
    expect(o.responseText).not.toMatch(/usi shamil|usi alag/);
  });
});
describe('brain57 clinic',()=>{
  it('daanton ki safai = cleaning 95',async()=>{
    const o=await askC('daanton ki safai kitne ki hai');
    expect(o.responseText).toMatch(/95/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('Saturday appointment: closed weekends, no capture',async()=>{
    const o=await askC('Saturday ko appointment mil jayegi');
    expect(o.responseText).toMatch(/closed|band|weekend/i);
    expect(o.responseText).not.toMatch(/note kar li hai/);
  });
  it('pehli dafa patient: new patients welcome route',async()=>{
    const o=await askC('main pehli dafa aa raha hoon appointment kaise loon');
    expect(o.responseText).not.toMatch(CANNED57);
    expect(o.responseText).toMatch(/new patient|appointment/i);
  });
  it('Bupa insurance: not listed, listed insurers named',async()=>{
    const o=await askC('Bupa insurance chalega kya');
    expect(o.responseText).toMatch(/Delta|Cigna/);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('root canal: specific honest decline',async()=>{
    const o=await askC('root canal kitne ka hoga');
    expect(o.responseText).not.toMatch(CANNED57);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/\$\s?\d/);
  });
});
describe('brain57 restaurant',()=>{
  it('platter kitne log: serves four',async()=>{
    const o=await askR('family platter kitne logon ke liye hai');
    expect(o.responseText).toMatch(/four|chaar|4/i);
  });
  it('raat band time: 10pm listed',async()=>{
    const o=await askR('raat ko kitne baje band hota hai');
    expect(o.responseText).toMatch(/10pm/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('mirch kam: specific honest, no invented spice',async()=>{
    const o=await askR('biryani mein mirch kam ho sakti hai');
    expect(o.responseText).not.toMatch(CANNED57);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
});
describe('brain57 education',()=>{
  it('instalment: listed in instalments, amount not invented',async()=>{
    const o=await askE('instalment kitni kitni deni hogi mahine ki');
    expect(o.responseText).toMatch(/instalment/i);
    expect(o.responseText).not.toMatch(/Qistoon mein payment yahan listed nahi/);
  });
  it('teacher naam: honest, not price dump',async()=>{
    const o=await askE('web design kon parhata hai teacher ka naam');
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/899/);
  });
  it('dono course total: 2198',async()=>{
    const o=await askE('dono course loon to total fees kitni');
    expect(o.responseText).toMatch(/2,?198/); expect(o.responseText).not.toMatch(CANNED57);
  });
  it('certificate milega: completion cert not promised from admission cert',async()=>{
    const o=await askE('course ke baad certificate milta hai');
    expect(o.responseText).not.toMatch(/^Ji, certificate/);
    expect(o.responseText).toMatch(/listed nahi|not listed|confirm/i);
  });
  it('admission kya chahiye: school certificate requirement',async()=>{
    const o=await askE('admission ke liye kya chahiye hoga');
    expect(o.responseText).toMatch(/school certificate/i);
  });
  it('online classes: on campus listed, online not promised',async()=>{
    const o=await askE('classes online bhi hoti hain kya');
    expect(o.responseText).toMatch(/campus/i);
    expect(o.responseText).not.toMatch(/^Ji, classes/);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('weekend classes: Mon-Thu evening, weekend not listed',async()=>{
    const o=await askE('weekend par classes hoti hain');
    expect(o.responseText).not.toMatch(CANNED57);
    expect(o.responseText).toMatch(/Monday|6pm|listed nahi/i);
  });
});
describe('brain57 guards (already honest, must stay)',()=>{
  it('decline matrix: code/ABN/guarantee/stock/COD no invention',async()=>{
    expect((await ask('SAVE20 discount code chalega kya')).responseText).toMatch(/listed nahi/);
    expect((await ask('aapka ABN number batao')).responseText).toMatch(/listed nahi/);
    expect((await ask('vest ki guarantee kitne saal ki hai')).responseText).toMatch(/listed nahi/);
    expect((await ask('cash on delivery ho jayega kya')).responseText).toMatch(/listed nahi/);
  });
  it('cross-leak: clinic/restaurant/education no vest price',async()=>{
    expect((await askC('dog cooling vest kitne ka hai')).responseText).not.toMatch(/59\.95/);
    expect((await askR('cooling mat kitne ka hai')).responseText).not.toMatch(/64\.95/);
    expect((await askE('dog vest kitne ka hai')).responseText).not.toMatch(/59\.95/);
  });
  it('rates + do vest still work',async()=>{
    expect((await ask('rates btao')).responseText).toMatch(/59\.95/);
    expect((await ask('do vest kitne ke?')).responseText).toMatch(/99\.95/);
  });
});
