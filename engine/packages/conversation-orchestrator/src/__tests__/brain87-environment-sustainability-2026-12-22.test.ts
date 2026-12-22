import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const LIVE_LISTED=LIVE+'\n[Eco] Our packaging is plastic-free and recyclable.';
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const HOME_LISTED=HOME+'\n[Eco] BurFlow offers paperless billing with invoices sent by email.';
const REST=['[Menu] Margherita pizza A$22. Grilled chicken burger A$19. Garden salad A$14.',
 '[Hours] Open Monday to Sunday 11am to 10pm.'].join('\n');
const REST_LISTED=REST+'\n[Eco] We use compostable takeaway packaging and locally sourced ingredients.';
const HOTEL=['[Rooms] Deluxe king room A$189 per night. Twin room A$159 per night.',
 '[Check-in] Check-in from 2pm, check-out by 10am.'].join('\n');
const HOTEL_LISTED=HOTEL+'\n[Eco] Solar panels power our hot water system.';
const CLINIC=['[Services] GP consultation A$85. Skin check A$120.',
 '[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const SALON=['[Services] Haircut A$55. Colour from A$120.',
 '[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const SALON_LISTED=SALON+'\n[Eco] We use cruelty-free hair products.';
const GYM=['[Membership] Gym membership A$18 per week. Personal training A$60 per session.',
 '[Hours] Open 5am to 10pm daily.'].join('\n');
const CAFE=['[Menu] Flat white A$5. Avocado toast A$16.',
 '[Hours] Open daily 7am to 3pm.'].join('\n');
const CAFE_LISTED=CAFE+'\n[Eco] Bring your own cup and save 50c. Our coffee is certified organic.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const RE=(m:string)=>ask(m,REST,{companyName:'Olive Table',businessType:'Restaurant'});
const HO=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Hotel',businessType:'Hotel'});
const CL=(m:string)=>ask(m,CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
const SA=(m:string)=>ask(m,SALON,{companyName:'Glow Salon',businessType:'Salon'});
const GY=(m:string)=>ask(m,GYM,{companyName:'Power Gym',businessType:'Gym'});
const CA=(m:string)=>ask(m,CAFE,{companyName:'Corner Cafe',businessType:'Cafe'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
/** Brain87 — hourly hunt 19:53 PKT 2026-12-22 fresh class:
 * environment / sustainability / eco-claims typed shapes.
 * Live probe 24 (12 WagBreeze + 12 SaaS): 0 pass / 19
 * partial / 5 fail, unavailable 0, leak 0, wrong-price 0,
 * invented eco/certification facts 0 — failures were
 * generic canned, eco-friendly answered with a material
 * dump, carbon answered with price+shipping, water-use
 * misread as capacity, PUE answered with plans dump,
 * widget carbon answered with install steps. Generic core:
 * own-KB line quoted when listed, else specific honest +
 * team route; never invent eco claims/certifications. */
describe('brain87 restaurant/hotel/clinic',()=>{
  it('restaurant compostable packaging specific honest, no invented claim',async()=>{
    const o=await RE('takeaway packaging compostable ya biodegradable hai kya?');
    expect(o.responseText).toMatch(/compostable|biodegradable|packaging/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/packaging (compostable|biodegradable) hai/i);
  });
  it('restaurant locally sourced compound both halves',async()=>{
    const o=await RE('ingredients locally sourced hain kya aur food waste kam karte hain kya?');
    expect(o.responseText).toMatch(/locally sourced|sourcing/i);
    expect(o.responseText).toMatch(/food waste/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant listed compostable + locally sourced quoted',async()=>{
    const o=await ask('packaging compostable hai kya aur ingredients locally sourced hain?',REST_LISTED,{companyName:'Olive Table',businessType:'Restaurant'});
    expect(o.responseText).toMatch(/compostable takeaway packaging/i);
    expect(o.responseText).toMatch(/locally sourced ingredients/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel solar / renewable specific honest',async()=>{
    const o=await HO('hotel solar ya renewable energy use karta hai kya?');
    expect(o.responseText).toMatch(/solar|renewable/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/solar (hai|use karta hai)/i);
  });
  it('hotel listed solar quoted, not false-honest',async()=>{
    const o=await ask('solar panels hain kya hotel me?',HOTEL_LISTED,{companyName:'Harbour Hotel',businessType:'Hotel'});
    expect(o.responseText).toMatch(/solar panels power/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel carbon neutral stay specific honest',async()=>{
    const o=await HO('carbon neutral stay hai kya, emissions offset karte hain?');
    expect(o.responseText).toMatch(/carbon/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic e-waste / recycling specific honest',async()=>{
    const o=await CL('medical waste aur e-waste recycle karte hain kya clinic me?');
    expect(o.responseText).toMatch(/e-waste|recycle|recycling/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic paperless specific honest',async()=>{
    const o=await CL('paperless records hain kya, forms email par milte hain?');
    expect(o.responseText).toMatch(/paperless/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain87 salon/gym/cafe',()=>{
  it('salon cruelty-free specific honest, no invented claim',async()=>{
    const o=await SA('hair products cruelty-free hain kya, animal testing to nahi?');
    expect(o.responseText).toMatch(/cruelty-free/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/cruelty-free hain/i);
  });
  it('salon listed cruelty-free quoted',async()=>{
    const o=await ask('products cruelty-free hain kya?',SALON_LISTED,{companyName:'Glow Salon',businessType:'Salon'});
    expect(o.responseText).toMatch(/cruelty-free hair products/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('salon chemical / non-toxic compound',async()=>{
    const o=await SA('chemicals safe hain kya, non-toxic aur ammonia-free colour hai?');
    expect(o.responseText).toMatch(/non-toxic|chemical/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym energy / green specific honest',async()=>{
    const o=await GY('gym green energy use karta hai kya, solar hai?');
    expect(o.responseText).toMatch(/green energy|solar|renewable/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym water saving specific honest, no capacity dodge',async()=>{
    const o=await GY('showers me water saving system hai kya, pani kitna lagta hai?');
    expect(o.responseText).toMatch(/water/i);
    expect(o.responseText).not.toMatch(/capacity \(kitna paani/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cafe organic specific honest',async()=>{
    const o=await CA('coffee organic hai kya, certified organic hai?');
    expect(o.responseText).toMatch(/organic/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/certified organic hai/i);
  });
  it('cafe listed organic + own cup quoted',async()=>{
    const o=await ask('coffee certified organic hai kya aur apna cup lane par discount hai?',CAFE_LISTED,{companyName:'Corner Cafe',businessType:'Cafe'});
    expect(o.responseText).toMatch(/certified organic/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cafe plastic-free cups specific honest',async()=>{
    const o=await CA('cups plastic-free hain kya, biodegradable hain?');
    expect(o.responseText).toMatch(/plastic-free|biodegradable/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain87 WagBreeze live shapes',()=>{
  it('eco-friendly recyclable specific, no material dump',async()=>{
    const o=await W('vest eco-friendly hai kya, recyclable material se bana hai?');
    expect(o.responseText).toMatch(/eco-friendly|recyclable/i);
    expect(o.responseText).not.toMatch(/wet it, wring|pop it on/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('packaging plastic-free biodegradable compound',async()=>{
    const o=await W('packaging plastic-free hai kya, biodegradable hai?');
    expect(o.responseText).toMatch(/plastic-free/i);
    expect(o.responseText).toMatch(/biodegradable/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed plastic-free recyclable packaging quoted',async()=>{
    const o=await ask('packaging plastic-free aur recyclable hai kya?',LIVE_LISTED,{companyName:'WagBreeze Australia',businessType:'pet'});
    expect(o.responseText).toMatch(/packaging is plastic-free and recyclable/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cruelty-free animal testing specific',async()=>{
    const o=await W('cruelty-free hai kya product, animals par testing to nahi hui?');
    expect(o.responseText).toMatch(/cruelty-free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('carbon footprint + carbon neutral shipping, no price dodge',async()=>{
    const o=await W('carbon footprint kitna hai vest ka, carbon neutral shipping hai kya?');
    expect(o.responseText).toMatch(/carbon/i);
    expect(o.responseText).not.toMatch(/price A\$59\.95 hai\. Australia mein shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sustainable sourcing ethical specific',async()=>{
    const o=await W('sustainable sourcing hai kya, material kahan se ata hai ethically?');
    expect(o.responseText).toMatch(/sustainable sourcing|ethical/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('recycle trade-in old vest specific',async()=>{
    const o=await W('purana vest recycle ya trade-in kar sakte hain kya?');
    expect(o.responseText).toMatch(/recycle|trade-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('water use washing, no capacity misread',async()=>{
    const o=await W('vest wash karne me kitna pani lagta hai, water saving design hai kya?');
    expect(o.responseText).toMatch(/water|pani/i);
    expect(o.responseText).not.toMatch(/capacity \(kitna paani/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('BPA-free non-toxic chemicals specific',async()=>{
    const o=await W('chemicals safe hain kya, BPA-free aur non-toxic hai kya material?');
    expect(o.responseText).toMatch(/bpa-free|non-toxic|chemical/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('solar renewable manufacturing specific',async()=>{
    const o=await W('solar ya renewable energy se banta hai kya product?');
    expect(o.responseText).toMatch(/solar|renewable/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('tree planting donation program specific',async()=>{
    const o=await W('tree planting ya environment donation program hai kya har order par?');
    expect(o.responseText).toMatch(/tree planting|donation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('microplastic washing specific',async()=>{
    const o=await W('microplastic to nahi nikalta vest wash karne par?');
    expect(o.responseText).toMatch(/microplastic/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('organic certified specific, no invented cert',async()=>{
    const o=await W('organic material hai kya, certified organic hai?');
    expect(o.responseText).toMatch(/organic/i);
    expect(o.responseText).not.toMatch(/certified organic hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain87 SaaS live shapes',()=>{
  it('green hosting renewable servers specific',async()=>{
    const o=await B('BurFlow green hosting use karta hai kya, servers renewable energy par hain?');
    expect(o.responseText).toMatch(/green hosting|renewable/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('carbon neutral SaaS offset specific',async()=>{
    const o=await B('carbon neutral SaaS hai kya aap ka, emissions offset karte hain?');
    expect(o.responseText).toMatch(/carbon/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('e-waste recycle program specific',async()=>{
    const o=await B('e-waste ya purane devices recycle program hai kya aap ka?');
    expect(o.responseText).toMatch(/e-waste|recycle/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('paperless billing invoice email specific',async()=>{
    const o=await B('paperless billing hai kya, invoice email par milta hai environment ke liye?');
    expect(o.responseText).toMatch(/paperless/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed paperless billing quoted',async()=>{
    const o=await ask('paperless billing hai kya?',HOME_LISTED,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
    expect(o.responseText).toMatch(/paperless billing with invoices sent by email/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sustainability report ESG certification specific, no invented cert',async()=>{
    const o=await B('sustainability report ya ESG certification hai kya company ki?');
    expect(o.responseText).toMatch(/sustainability|esg/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('data center energy PUE specific, no plans dump',async()=>{
    const o=await B('data centers ka energy use aur PUE kitna hai?');
    expect(o.responseText).toMatch(/pue|energy use|data cent/i);
    expect(o.responseText).not.toMatch(/Free \$0\/month, Starter/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('remote virtual demo carbon specific',async()=>{
    const o=await B('remote demo se travel carbon bachta hai kya, virtual demo available hai?');
    expect(o.responseText).toMatch(/virtual demo|remote demo|carbon/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('ISO 14001 environmental certification specific, no invented cert',async()=>{
    const o=await B('ISO 14001 environmental certification hai kya aap ke pas?');
    expect(o.responseText).toMatch(/iso 14001|environmental certification/i);
    expect(o.responseText).not.toMatch(/iso 14001 (hai|certified)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('widget carbon lightweight specific, no install dodge',async()=>{
    const o=await B('widget use karne se customer ki website ka carbon footprint barhta hai kya, lightweight hai?');
    expect(o.responseText).toMatch(/carbon|lightweight/i);
    expect(o.responseText).not.toMatch(/install\/setup ke exact steps/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('tree planting subscription specific',async()=>{
    const o=await B('tree planting program hai kya har subscription par?');
    expect(o.responseText).toMatch(/tree planting/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
