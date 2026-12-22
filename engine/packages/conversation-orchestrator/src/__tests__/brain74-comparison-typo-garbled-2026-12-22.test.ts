import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nWet it, wring out the excess, and pop it on — as the water evaporates, the fabric feels cool against your dog\'s coat.',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95',
 '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const SALON=['[Services] Haircut A$45. Colour from A$90. Beard trim A$25.','[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26. Garlic bread A$9.','[Hours] Open daily 11am to 10pm.'].join('\n');
const CLINIC=['[Fees] Standard consultation A$85. Follow-up consultation A$65.','[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const RE=['[Listing] 2 bedroom apartment in Richmond, rent A$520 per week. 2 bedroom apartment in Fitzroy, rent A$610 per week.','[Inspection] Open home inspection Saturday 10am to 10:30am.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Prices|Services|Courses|Menu|Listings)/i;
const HONEST=/listed nahi|not listed/i;
/** Brain74 — live hunt 10:53 PKT 2026-12-22 (live 94674d1).
 * Comparison / typo / voice-garbled / Urdu-script class:
 * "vest sasta hai ya mat" answered vest-only, "2-pack vs
 * 2 single" dropped the single-side math, "mat vs vest
 * zyada thanda" and "hammock vs mat car" canned-declined,
 * Urdu-script price+delivery dropped the price half,
 * typo "fountan ... filter bhi milta hai sath" dropped the
 * filter half, "Pro vs Advanced features" dodged into
 * prorate, "demo vs direct free" dumped plans. Generic
 * core: two named priced things in a comparison get both
 * own-KB prices + cheaper/difference verdict; unlisted
 * effectiveness/use comparison named honestly beside both
 * options, never canned; typo/garbled/Urdu-script shapes
 * bind the same topics. Fresh salon/restaurant/clinic/
 * real-estate comparisons. Zero invented/leak/canned. */
describe('brain74 comparison WagBreeze (live fails)',()=>{
  it('vest sasta ya mat -> both prices + cheaper verdict',async()=>{
    const o=await W('vest sasta hai ya mat? dono mein se konsa lun garmi ke liye');
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).toMatch(/sasta|cheaper/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('2-pack vs 2 single -> both totals + saving',async()=>{
    const o=await W('2-pack lena behtar hai ya 2 single vest alag alag?');
    expect(o.responseText).toMatch(/99\.95/); expect(o.responseText).toMatch(/119\.90/);
    expect(o.responseText).toMatch(/19\.95|bachat|saving/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('mat vs vest zyada thanda -> both named, honest, not canned',async()=>{
    const o=await W('mat vest se zyada thanda karta hai ya vest behtar hai?');
    expect(o.responseText).toMatch(/mat/i); expect(o.responseText).toMatch(/vest/i);
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).not.toMatch(CANNED);
  });
  it('Urdu-script vest price + delivery -> both halves',async()=>{
    const o=await W('ویسٹ کی قیمت کیا ہے اور ڈیلیوری کتنے دن میں ہوگی؟');
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).toMatch(/7-17/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hammock vs mat car -> both prices + car context, not canned',async()=>{
    const o=await W('hammock lena chahiye ya mat, car ke liye konsa sahi rahega?');
    expect(o.responseText).toMatch(/hammock/i); expect(o.responseText).toMatch(/mat/i);
    expect(o.responseText).toMatch(/79\.95/); expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).toMatch(/car/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('typo fountan + filter sath -> price and filter both',async()=>{
    const o=await W('fountan wala pani wala kitne ka hai, filter bhi milta hai sath?');
    expect(o.responseText).toMatch(/94\.95/); expect(o.responseText).toMatch(/filter/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain74 comparison SaaS (live fails)',()=>{
  it('Pro vs Advanced features -> price + conversation diff, no prorate dodge',async()=>{
    const o=await B('Pro plan Advanced se sasta hai lekin features kitne kam hain?');
    expect(o.responseText).toMatch(/49/); expect(o.responseText).toMatch(/99/);
    expect(o.responseText).toMatch(/10,000|10000/); expect(o.responseText).toMatch(/25,000|25000/);
    expect(o.responseText).not.toMatch(/prorate/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('demo vs direct free -> recommendation, not plans dump only',async()=>{
    const o=await B('demo lena behtar hai ya direct free plan se shuru karun?');
    expect(o.responseText).toMatch(/demo/i); expect(o.responseText).toMatch(/free/i);
    expect(o.responseText).toMatch(/shuru|start|direct/i);
    expect(o.responseText).not.toMatch(/^Plans ye hain/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain74 fresh vertical comparisons + typo/garbled',()=>{
  it('salon haircut vs colour cheaper; typo colur binds colour price',async()=>{
    const o=await ask('haircut sasta hai ya colour, dono mein farq kitna hai?',SALON,{companyName:'Sharp Salon',businessType:'Salon'});
    expect(o.responseText).toMatch(/45/); expect(o.responseText).toMatch(/90/);
    expect(o.responseText).toMatch(/sasta|cheaper/i); expect(o.responseText).not.toMatch(CANNED);
    const t=await ask('colur kitne ka hai salon mein',SALON,{companyName:'Sharp Salon',businessType:'Salon'});
    expect(t.responseText).toMatch(/90/); expect(t.responseText).not.toMatch(CANNED);
  });
  it('restaurant typo piza vs pasta; garbled pasta wala khana price',async()=>{
    const o=await ask('piza sasta hai ya pasta?',REST,{companyName:'Luigi',businessType:'Restaurant'});
    expect(o.responseText).toMatch(/22/); expect(o.responseText).toMatch(/26/);
    expect(o.responseText).toMatch(/sasta|cheaper/i); expect(o.responseText).not.toMatch(CANNED);
    const g=await ask('pasta wala khana kitne ka hai bhai',REST,{companyName:'Luigi',businessType:'Restaurant'});
    expect(g.responseText).toMatch(/26/); expect(g.responseText).not.toMatch(CANNED);
  });
  it('clinic standard vs follow-up cheaper',async()=>{
    const o=await ask('standard consultation mehnga hai ya follow-up, farq kitna hai?',CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
    expect(o.responseText).toMatch(/85/); expect(o.responseText).toMatch(/65/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('real-estate Richmond vs Fitzroy rent cheaper',async()=>{
    const o=await ask('Richmond wala apartment sasta hai ya Fitzroy wala, rent farq kitna hai?',RE,{companyName:'RentCo',businessType:'Real estate'});
    expect(o.responseText).toMatch(/520/); expect(o.responseText).toMatch(/610/);
    expect(o.responseText).toMatch(/sasta|cheaper|Richmond/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
