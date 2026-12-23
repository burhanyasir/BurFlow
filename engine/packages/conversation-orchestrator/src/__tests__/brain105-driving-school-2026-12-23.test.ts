import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const DRIVE=['[Driving lesson] Driving lesson A$70 per lesson.','[Lesson package] Lesson package A$320 per package.',
 '[Services] Learner driver lessons and driving test preparation.','[Hours] Driving school open Monday to Saturday 7am to 7pm.'].join('\n');
const DRIVE_LISTED=DRIVE+'\n[Driving school services] We offer learner driver lessons for new drivers. Automatic lessons are available. Manual lessons are available. We help with driving test preparation before your test. A test day car can be booked for your driving test. Instructor lesson hours can be recorded in your logbook. Supervised hours requirements depend on your state. Lesson package discounts are shown on our packages page. Pick up and drop off is available in our local service area. Our instructors are patient with nervous learners. Your first lesson covers basic car control. We offer refresher lessons for overseas licence holders. Please give 24 hours notice to cancel a lesson. A cancellation fee may apply for late lesson cancellations. Our driving instructors are accredited. Lessons use a dual control car. We never guarantee you will pass your driving test. Free lessons after a failed test are not guaranteed. We run a school holiday driving program for learners. Keys2drive free lessons are available for eligible learners. Senior driving assessments are available by booking. The Safer Drivers Course is available for eligible learners.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const D=(m:string)=>ask(m,DRIVE,{companyName:'SafeRoad Driving School',businessType:'Driving School'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain105 — 2026-12-23 06:53 PKT: childcare class
 * Brain88 se pehle covered, funeral/removalist/wedding
 * venue bhi covered; fresh class driving school /
 * learner driver instructor (learner driver/driving
 * test/driving instructor/P plate/keys2drive terms
 * advanced-sales mein 0 hits tip cd97256 par; logbook
 * neighbour car logbook-service hai).
 * Generic core: own-KB line quoted jab listed, warna
 * specific honest + team route; invented price/fee/
 * guarantee/free/hours/area kabhi nahi. */
describe('brain105 driving school core',()=>{
  it('learner lessons + automatic/manual compound, no manual-guide hijack',async()=>{
    const o=await D('learner driver ke liye driving lessons milte hain kya, automatic ya manual dono available hain kya?');
    expect(o.responseText).toMatch(/learner/i);
    expect(o.responseText).toMatch(/automatic/i);
    expect(o.responseText).toMatch(/manual/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/manual\/guide/i);
  });
  it('driving test preparation + test day car compound, no fabric dump',async()=>{
    const o=await D('driving test ki tayyari karwate hain kya, test day par car bhi milti hai kya?');
    expect(o.responseText).toMatch(/driving test/i);
    expect(o.responseText).toMatch(/test day car/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/fabric|lint/i);
  });
  it('logbook hours + supervised hours compound, no invented hours',async()=>{
    const o=await D('logbook hours instructor ke sath count hote hain kya, kitne supervised hours chahiye hote hain?');
    expect(o.responseText).toMatch(/logbook/i);
    expect(o.responseText).toMatch(/supervised hours/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b(100|120|50)\s*(hours|ghant)/i);
  });
  it('lesson price + package discount pakka compound, no invented discount',async()=>{
    const o=await D('driving lesson ki price kitni hai, lesson package par discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/lesson/i);
    expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/discount (pakka|zaroor) milega/i);
  });
  it('pick up drop off + area compound, no store pickup hijack',async()=>{
    const o=await D('ghar se pick up aur drop off hota hai kya lesson ke liye, kis area mein aate hain?');
    expect(o.responseText).toMatch(/pick up/i);
    expect(o.responseText).toMatch(/area/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/store pickup/i);
  });
  it('nervous learner + pehli lesson compound',async()=>{
    const o=await D('nervous learner ke liye instructor patient hai kya, pehli lesson mein kya hota hai?');
    expect(o.responseText).toMatch(/nervous/i);
    expect(o.responseText).toMatch(/pehli lesson|first lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('overseas licence refresher + driving test tayyari compound',async()=>{
    const o=await D('overseas licence walon ke liye refresher lessons hain kya, Australian driving test ki tayyari bhi hoti hai kya?');
    expect(o.responseText).toMatch(/overseas licence/i);
    expect(o.responseText).toMatch(/refresher/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lesson cancellation notice + fee compound, no invented notice/fee',async()=>{
    const o=await D('lesson cancel ya reschedule karna ho to kitni notice chahiye, cancellation fee lagti hai kya?');
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).toMatch(/notice|fee/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b24 hours notice\b/i);
  });
  it('listed learner automatic manual test logbook quoted',async()=>{
    const o=await ask('learner driver lessons, automatic lessons, manual lessons, driving test preparation, test day car, logbook hours aur supervised hours sab bata dein?',DRIVE_LISTED,{companyName:'SafeRoad Driving School',businessType:'Driving School'});
    expect(o.responseText).toMatch(/learner driver lessons/i);
    expect(o.responseText).toMatch(/automatic/i);
    expect(o.responseText).toMatch(/logbook/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain105 driving terms',()=>{
  it('accredited instructor + dual control compound',async()=>{
    const o=await D('driving instructor accredited hai kya, dual control car hai kya lessons ke liye?');
    expect(o.responseText).toMatch(/accredited/i);
    expect(o.responseText).toMatch(/dual control/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('P plate pass guarantee + fail free lesson honest compound',async()=>{
    const o=await D('P plate test pass karne ki guarantee milti hai kya, fail ho jayein to free lesson milta hai kya?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).toMatch(/free lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/pass (pakka|zaroor) ho/i);
  });
  it('school holiday driving program + keys2drive free lesson compound, no invented free',async()=>{
    const o=await D('bachon ke liye school holiday driving program hai kya, keys2drive free lesson milta hai kya?');
    expect(o.responseText).toMatch(/school holiday/i);
    expect(o.responseText).toMatch(/keys2drive/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/keys2drive[^.]{0,40}\bfree lesson milta hai\b/i);
  });
  it('senior assessment + Safer Drivers Course compound',async()=>{
    const o=await D('senior driving assessment hota hai kya, Safer Drivers Course bhi karwate hain kya?');
    expect(o.responseText).toMatch(/senior/i);
    expect(o.responseText).toMatch(/safer drivers/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed pickup nervous overseas cancel accredited dual guarantee quoted',async()=>{
    const o=await ask('pick up and drop off, nervous learner, overseas licence refresher, lesson cancellation, accredited instructor, dual control car aur pass guarantee sab bata dein?',DRIVE_LISTED,{companyName:'SafeRoad Driving School',businessType:'Driving School'});
    expect(o.responseText).toMatch(/pick up/i);
    expect(o.responseText).toMatch(/dual control/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain105 wagbreeze/saas variants',()=>{
  it('WagBreeze learner automatic manual, no manual-guide hijack',async()=>{
    const o=await W('learner driver ke liye driving lessons milte hain kya, automatic ya manual dono available hain kya?');
    expect(o.responseText).toMatch(/learner|driving lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/manual\/guide/i);
  });
  it('WagBreeze vest exchange + driving lesson book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur driving lesson book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/driving lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS driving school capability, no pricing dump',async()=>{
    const o=await B('driving school ke liye BurFlow learner driver lessons aur automatic manual sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/learner|driving/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS logbook supervised hours, no logbook-service hijack, no pricing dump',async()=>{
    const o=await B('logbook hours aur supervised hours ka sawal BurFlow handle karega kya, hours invent kiye baghair?');
    expect(o.responseText).toMatch(/logbook/i);
    expect(o.responseText).toMatch(/supervised/i);
    expect(o.responseText).not.toMatch(/logbook service/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business driving school + pet store alag knowledge',async()=>{
    const o=await B('driving school aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pass guarantee free lesson honest, no pricing dump',async()=>{
    const o=await B('P plate pass guarantee aur fail par free lesson mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).toMatch(/free lesson/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain105 maths',()=>{
  it('visitor-premise per-lesson maths + test day car honest',async()=>{
    const o=await B('agar driving lesson $70 per lesson ho aur 5 lessons hon to total kitna hoga, aur test day car us me shamil hai kya?');
    expect(o.responseText).toMatch(/350/);
    expect(o.responseText).toMatch(/test day car/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise package maths 2 bachon + pick up honest',async()=>{
    const o=await B('agar lesson package $320 ka ho aur 2 bachon ke liye lena ho to total kitna hoga, aur pick up us me shamil hai kya?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).toMatch(/pick up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-lesson maths',async()=>{
    const o=await D('driving lessons 5 lessons ka total kitna hoga?');
    expect(o.responseText).toMatch(/350/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-package maths',async()=>{
    const o=await D('lesson package 2 packages ka total kitna hoga?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated test day car guard: maths only, no test-day shape',async()=>{
    const o=await B('agar driving lesson $70 per lesson ho aur 5 lessons hon to total kitna hoga, test day car nahi chahiye?');
    expect(o.responseText).toMatch(/350/);
    expect(o.responseText).not.toMatch(/test day car[^.]*listed nahi/i);
  });
  it('negated pick up guard: maths only, no pick-up shape',async()=>{
    const o=await B('agar lesson package $320 ka ho aur 2 bachon ke liye lena ho to total kitna hoga, pick up nahi chahiye?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).not.toMatch(/pick up[^.]*listed nahi/i);
  });
});
describe('brain105 neighbour guards',()=>{
  it('pet boarding/daycare par driving shape NAHI',async()=>{
    const o=await W('dog boarding aur doggy daycare mein khana shamil hai kya, vaccination record chahiye kya?');
    expect(o.responseText).not.toMatch(/driving lesson|learner driver|dual control/i);
  });
  it('school tutoring maths lesson par driving shape NAHI',async()=>{
    const o=await B('school tutoring mein maths lesson ki price kitni hai, homework help milti hai kya?');
    expect(o.responseText).not.toMatch(/driving lesson|learner driver|dual control|test day car/i);
  });
  it('car logbook service mechanic neighbour par learner shape NAHI',async()=>{
    const o=await D('car ki logbook service kitne ki hai, roadworthy bhi karte hain kya?');
    expect(o.responseText).not.toMatch(/learner driver|supervised hours|dual control/i);
  });
  it('childcare waitlist neighbour par driving shape NAHI',async()=>{
    const o=await B('childcare waitlist aur enrolment ka sawal BurFlow handle karega kya?');
    expect(o.responseText).not.toMatch(/driving lesson|learner driver|dual control/i);
  });
});
