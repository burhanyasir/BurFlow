import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const EDU=['[Tutoring] Maths tutoring A$80 per week. English tutoring A$70 per week.',
 '[Hours] Open Monday to Saturday 9am to 7pm.'].join('\n');
const EDU_LISTED=EDU+'\n[Classes] A free trial class and free assessment is available for new students. Sibling discount is 10% off the second child. Make-up classes are available when a class is missed with notice. Online classes and in-person classes are both offered.';
const GYM=['[Membership] Gym membership A$25 per week. Personal training session A$60.',
 '[Hours] Open daily 5am to 10pm.'].join('\n');
const GYM_LISTED=GYM+'\n[Gym] A casual day pass is A$15. Membership freeze is available for up to 4 weeks. The minimum age is 14 years with a parent present. Class waitlist is available when a class is full.';
const SALON=['[Services] Haircut A$45. Hair colour A$120. Kids haircut A$30.',
 '[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const SALON_LISTED=SALON+'\n[Salon] Walk-ins are welcome when a chair is free. A patch test is required 48 hours before hair colour. Bridal package deposit is A$100. The no-show fee is A$30 for missed appointments.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const ED=(m:string)=>ask(m,EDU,{companyName:'Bright Tutors',businessType:'Tutoring education'});
const GY=(m:string)=>ask(m,GYM,{companyName:'Pulse Gym',businessType:'Gym fitness'});
const SA=(m:string)=>ask(m,SALON,{companyName:'Glow Salon',businessType:'Salon beauty barber'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain91 — 2026-12-22 21:53 PKT fresh class: education/
 * tutoring + gym/fitness + salon/beauty/barber. Generic
 * core: own-KB line quoted jab listed, warna specific
 * honest + team route; fees/guarantee/availability/
 * licence kabhi invent nahi; compound dono hisse;
 * maths sahi; SaaS pricing-dump nahi. */
describe('brain91 education tutoring',()=>{
  it('trial class free assessment specific, no invented free claim',async()=>{
    const o=await ED('trial class ya free assessment mil sakta hai kya naye student ke liye?');
    expect(o.responseText).toMatch(/trial class|free assessment/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/trial class (bilkul )?free hai|free assessment confirm hai/i);
  });
  it('exam prep guarantee, no invented pass guarantee',async()=>{
    const o=await ED('exam prep mein pass ki guarantee milti hai kya, results guarantee hai?');
    expect(o.responseText).toMatch(/exam|guarantee/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/pass ki guarantee (hai|milti hai)|100% pass/i);
  });
  it('online vs in-person + sibling discount compound',async()=>{
    const o=await ED('online class hai ya in-person class, aur sibling discount milta hai kya dusre bachay par?');
    expect(o.responseText).toMatch(/online/i);
    expect(o.responseText).toMatch(/in-person/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/sibling discount \d+%/i);
  });
  it('missed makeup class specific',async()=>{
    const o=await ED('class miss ho jaye to makeup class milti hai kya?');
    expect(o.responseText).toMatch(/make-?up class/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('one-on-one vs group + progress report compound',async()=>{
    const o=await ED('one-on-one tutoring hai ya group class, aur parents ko progress report milti hai kya?');
    expect(o.responseText).toMatch(/one-on-one|group class/i);
    expect(o.responseText).toMatch(/progress report/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor maths 2 bachay 80 each = 160 + trial compound',async()=>{
    const o=await ED('2 bachon ki fees agar ek ki $80 per week ho to sibling discount ke baghair total kitna hoga, aur trial class bhi book ho sakti hai kya?');
    expect(o.responseText).toMatch(/160/);
    expect(o.responseText).toMatch(/trial class/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed trial sibling makeup quoted, not false-honest',async()=>{
    const o=await ask('trial class hai kya, sibling discount kitna hai aur makeup class milti hai kya?',EDU_LISTED,{companyName:'Bright Tutors',businessType:'Tutoring education'});
    expect(o.responseText).toMatch(/free trial class/i);
    expect(o.responseText).toMatch(/sibling discount is 10%/i);
    expect(o.responseText).toMatch(/make-up classes are available/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed sibling discount maths 80 + 72 = 152',async()=>{
    const o=await ask('maths tutoring ke 2 bachon ka sibling discount ke sath total kitna hoga per week?',EDU_LISTED,{companyName:'Bright Tutors',businessType:'Tutoring education'});
    expect(o.responseText).toMatch(/152/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain91 gym fitness',()=>{
  it('trial day pass specific, no invented price',async()=>{
    const o=await GY('gym ka trial day pass milta hai kya, price kya hai?');
    expect(o.responseText).toMatch(/day pass/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/day pass (a\$|\$)\d/i);
  });
  it('freeze membership + personal trainer price compound',async()=>{
    const o=await GY('gym membership freeze kar sakte hain kya holidays par, personal trainer ki price kya hai?');
    expect(o.responseText).toMatch(/freeze/i);
    expect(o.responseText).toMatch(/personal trainer|personal training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('class full waitlist specific',async()=>{
    const o=await GY('gym class booking full ho jaye to waitlist hai kya?');
    expect(o.responseText).toMatch(/waitlist/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('age limit kids fitness, no invented age',async()=>{
    const o=await GY('gym age limit kya hai, kids fitness class bhi hai kya bachon ke liye?');
    expect(o.responseText).toMatch(/age limit|kids fitness/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/age limit \d+|minimum age \d+/i);
  });
  it('joining fee lock-in contract, no invented fee',async()=>{
    const o=await GY('gym joining fee kitni hai aur lock-in contract hai kya membership par?');
    expect(o.responseText).toMatch(/joining fee|lock-in/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/joining fee (a\$|\$)\d/i);
  });
  it('listed day pass freeze age waitlist quoted',async()=>{
    const o=await ask('day pass kitne ka hai, membership freeze ho sakta hai kya aur gym age limit kya hai?',GYM_LISTED,{companyName:'Pulse Gym',businessType:'Gym fitness'});
    expect(o.responseText).toMatch(/day pass is a\$15/i);
    expect(o.responseText).toMatch(/membership freeze is available/i);
    expect(o.responseText).toMatch(/minimum age is 14/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('membership maths 4 weeks at 25 = 100',async()=>{
    const o=await GY('gym membership ka 4 haftay ka total kitna bane ga?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain91 salon beauty barber',()=>{
  it('walk-in appointment specific',async()=>{
    const o=await SA('salon appointment walk-in ho sakta hai kya ya pehle booking lazmi hai?');
    expect(o.responseText).toMatch(/walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hair colour patch test allergy compound',async()=>{
    const o=await SA('hair colour se pehle patch test ya allergy check hota hai kya?');
    expect(o.responseText).toMatch(/patch test/i);
    expect(o.responseText).toMatch(/allergy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('bridal package deposit + no-show fee compound, no invented amounts',async()=>{
    const o=await SA('bridal package book karna hai, deposit kitna lagega aur cancellation par no-show fee hai kya?');
    expect(o.responseText).toMatch(/bridal/i);
    expect(o.responseText).toMatch(/no-show/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/deposit (a\$|\$)\d|no-show fee (a\$|\$)\d/i);
  });
  it('barber queue + kids haircut compound, no invented wait',async()=>{
    const o=await SA('barber ke paas queue kitni lambi hai abhi, kids haircut bhi hota hai kya?');
    expect(o.responseText).toMatch(/queue/i);
    expect(o.responseText).toMatch(/kids haircut/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/queue (mein )?\d+ (log|people|minute)/i);
  });
  it('listed walk-in patch bridal no-show quoted',async()=>{
    const o=await ask('walk-in aa sakte hain kya, hair colour patch test lazmi hai kya aur bridal package deposit kitna hai?',SALON_LISTED,{companyName:'Glow Salon',businessType:'Salon beauty barber'});
    expect(o.responseText).toMatch(/walk-ins are welcome/i);
    expect(o.responseText).toMatch(/patch test is required 48 hours/i);
    expect(o.responseText).toMatch(/bridal package deposit is a\$100/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('salon package maths haircut 45 + colour 120 = 165',async()=>{
    const o=await SA('haircut aur hair colour dono ka total kitna bane ga?');
    expect(o.responseText).toMatch(/165/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain91 WagBreeze + SaaS variants',()=>{
  it('W dog training trial class, no product dump',async()=>{
    const o=await W('dog training ki trial class ya free assessment mil sakta hai kya WagBreeze se?');
    expect(o.responseText).toMatch(/trial class|free assessment/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('W maths tutor trial honest specific',async()=>{
    const o=await W('mere bachay ke liye maths tutor ki trial class book kar sakte hain kya yahan se?');
    expect(o.responseText).toMatch(/trial class/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W grooming salon walk-in compound',async()=>{
    const o=await W('dog grooming salon appointment walk-in ho sakta hai kya, ya pehle booking lazmi hai?');
    expect(o.responseText).toMatch(/grooming|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W puppy makeup sibling compound, no shipping dump',async()=>{
    const o=await W('puppy class miss ho jaye to makeup class milti hai kya, aur sibling dog ka discount hai kya?');
    expect(o.responseText).toMatch(/make-?up class/i);
    expect(o.responseText).toMatch(/sibling/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W vest training class age limit compound',async()=>{
    const o=await W('cooling vest pehna kar dog ko gym ya training class le ja sakte hain kya, age limit hai kya dog ki?');
    expect(o.responseText).toMatch(/training class|age limit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W exchange + grooming appointment compound keeps exchange',async()=>{
    const o=await W('vest ka size exchange aur grooming appointment dono ek sath book ho sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/grooming/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('H tutoring trial assessment capability, no pricing dump',async()=>{
    const o=await B('tutoring business ke liye BurFlow trial class aur free assessment booking handle karega kya?');
    expect(o.responseText).toMatch(/trial class|free assessment/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H gym day pass freeze capability compound',async()=>{
    const o=await B('gym ke liye trial day pass aur membership freeze ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/day pass/i);
    expect(o.responseText).toMatch(/freeze/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H salon walk-in patch test capability compound',async()=>{
    const o=await B('salon appointment walk-in aur hair colour patch test allergy sawal beauty salon ke liye handle honge kya?');
    expect(o.responseText).toMatch(/walk-in/i);
    expect(o.responseText).toMatch(/patch test/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H bridal deposit no-show capability, no pricing dump',async()=>{
    const o=await B('bridal package deposit aur cancellation no-show fee salon ke liye widget bata sakta hai kya?');
    expect(o.responseText).toMatch(/bridal/i);
    expect(o.responseText).toMatch(/no-show/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H salon booking + gym freeze multi-business compound',async()=>{
    const o=await B('salon ke liye appointment booking aur gym ke liye membership freeze, dono ek hi BurFlow account se alag alag business par chal sakte hain kya?');
    expect(o.responseText).toMatch(/appointment/i);
    expect(o.responseText).toMatch(/freeze/i);
    expect(o.responseText).toMatch(/alag alag business|multiple business/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H visitor maths 160 + trial, no pricing dump',async()=>{
    const o=await B('tutoring centre ke liye 2 bachon ki fees agar ek ki $80 per week ho to sibling discount ke baghair total kitna hoga, aur trial class bhi book ho sakti hai kya?');
    expect(o.responseText).toMatch(/160/);
    expect(o.responseText).toMatch(/trial class/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
