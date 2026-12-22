import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement. Change of mind: We do not offer change-of-mind refunds, except as required by Australian consumer law.'].join('\n\n');
const HOME=[
 '[Analytics] Analytics dashboard: conversation volume, time on page, entry pages, exit pages and top journeys.',
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const SALON=['[Cuts] Ladies cut and blow-dry is A$85.','[Colour] Full head colour from A$160.','[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const GYM=['[Membership] Gym membership is A$18 per week, no lock-in contract.','[Classes] Group fitness classes included in membership.','[Hours] Open 24 hours for members.'].join('\n');
const REST=['[Menu] Mains from A$24. Kids menu A$12.','[Booking] Bookings recommended on weekends.','[Hours] Open daily 11am to 10pm.'].join('\n');
const CLINIC=['[Fees] Standard GP consult is A$85, Medicare rebate applies.','[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const S=(m:string)=>ask(m,SALON,{companyName:'Glow Hair Salon',businessType:'Hair salon'});
const G=(m:string)=>ask(m,GYM,{companyName:'PulseFit Gym',businessType:'Gym'});
const R=(m:string)=>ask(m,REST,{companyName:'Spice Route Restaurant',businessType:'Restaurant'});
const C=(m:string)=>ask(m,CLINIC,{companyName:'CityCare Medical',businessType:'Medical clinic'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Plans|Services|Courses)/i;
/** Brain66 — live hunt 2026-12-22 05:53 PKT (21 novel typed
 * probes, unavailable/leak/wrong-price 0) + salon/gym/
 * restaurant/clinic fresh shapes. Live fails: price-match
 * options dodge, exchange-to-different-product change-of-mind
 * quote only, mat urine-smell wrong care binding, SaaS custom
 * domain + CSV export canned generic, migration competitor
 * hijack. Local evidence only; live retest is the gate. */
describe('brain66 WagBreeze sub-topics',()=>{
  it('price match: specific honest, not options list',async()=>{
    const o=await W('dusri site par ye vest sasta mil raha hai, price match kar doge kya?');
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/Konsa wala dekhna hai/i);
  });
  it('exchange to different product: exchange addressed specifically',async()=>{
    const o=await W('vest le liya lekin pasand nahi aya, mat se exchange kar sakta hun different product se?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/different product|dusre product|alag product/i);
    expect(o.responseText).toMatch(/listed nahi|not listed|wrong-size/i);
  });
  it('mat urine smell: no wrong wet-food care binding',async()=>{
    const o=await W('mat par dog peshab kar de to smell reh jayegi ya wash ho jata hai?');
    expect(o.responseText).not.toMatch(/wet food/i);
    expect(o.responseText).toMatch(/smell|peshab|urine|wash/i);
  });
  it('guards: gift wrapping + warranty honest',async()=>{
    const g=await W('ye vest gift karna hai dost ke dog ko, gift wrapping ya gift message mil sakta hai?');
    expect(g.responseText).toMatch(/gift/i);
    expect(g.responseText).toMatch(/listed nahi|not listed/i);
    const w=await W('vest ki warranty kitne saal ki hai, warranty period batao');
    expect(w.responseText).toMatch(/warranty/i);
    expect(w.responseText).toMatch(/listed nahi|not listed/i);
  });
});
describe('brain66 SaaS sub-topics',()=>{
  it('custom domain widget specific honest, not canned',async()=>{
    const o=await B('widget apne custom domain par laga sakta hun ya BurFlow domain hi use hoga?');
    expect(o.responseText).toMatch(/custom domain|domain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('CSV export specific honest, not canned',async()=>{
    const o=await B('leads aur chats ka data CSV mein export kar sakta hun kya?');
    expect(o.responseText).toMatch(/CSV|export/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('migration from competitor addressed, not competitor decline only',async()=>{
    const o=await B('main competitor chatbot use kar raha hun, BurFlow par migrate karna asan hai?');
    expect(o.responseText).toMatch(/migrat|switch|move/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guards: cancel anytime listed + chat limits listed',async()=>{
    const c=await B('plan kabhi bhi cancel kar sakta hun, cancel anytime hai ya lock-in hai?');
    expect(c.responseText).toMatch(/cancel anytime/i);
    const l=await B('ek mahine mein kitni chats allowed hain plan mein, limit cross ho to kya hoga?');
    expect(l.responseText).toMatch(/100|3,000|3000/);
  });
});
describe('brain66 salon/gym/restaurant/clinic',()=>{
  it('salon patch test specific honest',async()=>{
    const o=await S('hair colour se pehle patch test lazmi hai kya, allergy test karte hain?');
    expect(o.responseText).toMatch(/patch test|allergy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym freeze membership specific honest',async()=>{
    const o=await G('holiday par ja raha hun, membership freeze ya pause kar sakta hun kuch haftay?');
    expect(o.responseText).toMatch(/freeze|pause/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant BYO specific honest',async()=>{
    const o=await R('restaurant mein apni wine BYO la sakte hain kya, corkage charge hai?');
    expect(o.responseText).toMatch(/BYO|corkage/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic telehealth specific honest',async()=>{
    const o=await C('telehealth par phone consult ho sakta hai kya, ghar baithe doctor se baat?');
    expect(o.responseText).toMatch(/telehealth|phone consult/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guards: salon colour 160, gym 18/week, clinic consult 85',async()=>{
    expect((await S('full head colour ki price kitni se shuru hai?')).responseText).toMatch(/160/);
    expect((await G('gym membership per week kitni hai?')).responseText).toMatch(/18/);
    expect((await C('standard GP consult ki fees kitni hai?')).responseText).toMatch(/85/);
  });
});
