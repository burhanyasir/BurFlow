import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const SWIM=['[Swimming lesson] Swimming lesson A$25 per lesson.','[Term fee] Term fee A$240 per term.',
 '[Services] Learn to swim lessons for children and adults.','[Hours] Swim school open Monday to Saturday 7am to 7pm.'].join('\n');
const SWIM_LISTED=SWIM+'\n[Swim school services] We offer learn to swim lessons for children. Lessons start from 6 months of age. Baby swim classes run every morning. A parent joins the baby in the pool for baby classes. Stroke correction coaching is available for squad swimmers. Squad training runs for competitive swimmers. Sibling discounts are shown on our fees page. Our pool is a heated indoor pool. The pool water temperature is kept warm for lessons. Make-up lessons are available for missed classes. Please give 4 hours notice for a missed lesson. Adult swimming lessons run in the evenings. Beginner classes suit nervous adult swimmers. Our swim instructors are AUSTSWIM qualified. Water safety skills are taught in every level. We never guarantee how quickly a child will learn to swim. A school holiday intensive swim program runs each holidays. A free trial lesson is available for new swimmers. Aqua aerobics classes run for seniors. A water exercise program is available for older adults.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,SWIM,{companyName:'AquaKids Swim School',businessType:'Swim School'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
const EMERGENCY=/medical emergency|emergency services|nearest emergency/i;
/** Brain106 — 2026-12-23 07:53 PKT: fresh class swim
 * school / learn-to-swim (swim school/swim lesson/
 * learn to swim/water safety/stroke correction/baby
 * swim/aqua aerobics/heated pool/austswim/squad
 * training/holiday intensive/term fee terms
 * advanced-sales+conversation-brain mein 0 hits tip
 * b3a9324 par; swim neighbour vest-swimming hai,
 * make-up lesson neighbour tutoring hai, stroke
 * neighbour medical emergency hai).
 * Generic core: own-KB line quoted jab listed, warna
 * specific honest + team route; invented price/fee/
 * guarantee/free/timeframe/age/temperature kabhi nahi. */
describe('brain106 swim school core',()=>{
  it('learn to swim lessons + starting age compound, no vest-swimming hijack',async()=>{
    const o=await S('bachon ke liye swim school mein swimming lessons milte hain kya, learn to swim classes kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/learn to swim|swimming lesson/i);
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('baby swim + parent in pool compound',async()=>{
    const o=await S('baby swim classes hain kya, parent ko pool mein sath utarna padta hai kya?');
    expect(o.responseText).toMatch(/baby swim/i);
    expect(o.responseText).toMatch(/parent/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('stroke correction + squad training compound, NO medical emergency hijack',async()=>{
    const o=await S('stroke correction aur squad training bhi hoti hai kya, competitive swimmers ke liye?');
    expect(o.responseText).toMatch(/stroke correction/i);
    expect(o.responseText).toMatch(/squad/i);
    expect(o.responseText).not.toMatch(EMERGENCY);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('term fee + sibling discount pakka compound, no invented discount',async()=>{
    const o=await S('swimming lesson ki term fee kitni hai, sibling discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/term fee/i);
    expect(o.responseText).toMatch(/sibling/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/discount (pakka|zaroor) milega/i);
  });
  it('heated pool + indoor/outdoor + water temperature compound, no invented temperature',async()=>{
    const o=await S('pool heated hai kya, indoor pool hai ya outdoor, pani ka temperature kitna rehta hai?');
    expect(o.responseText).toMatch(/heated/i);
    expect(o.responseText).toMatch(/temperature/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b(28|29|30|31|32)\s*(degrees|°)/i);
  });
  it('make-up lesson + notice compound, no invented notice',async()=>{
    const o=await S('lesson miss ho jaye to make-up lesson milta hai kya, kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b4 hours notice\b/i);
  });
  it('adult lessons + beginner darne walon class compound',async()=>{
    const o=await S('adult swimming lessons hain kya, darne walon ke liye beginner class alag hai kya?');
    expect(o.responseText).toMatch(/adult/i);
    expect(o.responseText).toMatch(/beginner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('instructor qualified + AUSTSWIM compound',async()=>{
    const o=await S('swim instructor qualified hai kya, AUSTSWIM certified teachers hain kya?');
    expect(o.responseText).toMatch(/instructor/i);
    expect(o.responseText).toMatch(/austswim|qualified/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed learn-to-swim baby stroke squad quoted',async()=>{
    const o=await ask('learn to swim lessons, baby swim classes, stroke correction, squad training aur water safety sab bata dein?',SWIM_LISTED,{companyName:'AquaKids Swim School',businessType:'Swim School'});
    expect(o.responseText).toMatch(/learn to swim/i);
    expect(o.responseText).toMatch(/baby swim/i);
    expect(o.responseText).toMatch(/stroke correction/i);
    expect(o.responseText).not.toMatch(EMERGENCY);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain106 swim terms',()=>{
  it('water safety + tairna seekhne guarantee honest compound',async()=>{
    const o=await S('water safety program sikhaya jata hai kya, bachon ko tairna kitne time mein aa jayega guarantee hai kya?');
    expect(o.responseText).toMatch(/water safety/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/tairna (pakka|zaroor) aa jayega/i);
  });
  it('holiday intensive + free trial lesson compound, no invented free',async()=>{
    const o=await S('school holiday intensive swim program hai kya, free trial lesson milta hai kya pehle?');
    expect(o.responseText).toMatch(/holiday intensive/i);
    expect(o.responseText).toMatch(/trial lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial lesson milta hai/i);
  });
  it('aqua aerobics + seniors water exercise compound',async()=>{
    const o=await S('aqua aerobics classes hain kya, seniors ke liye water exercise program hai kya?');
    expect(o.responseText).toMatch(/aqua aerobics/i);
    expect(o.responseText).toMatch(/water exercise|seniors/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed heated makeup adult austswim trial quoted',async()=>{
    const o=await ask('heated indoor pool, make-up lessons, adult swimming lessons, AUSTSWIM qualified instructors aur free trial lesson sab bata dein?',SWIM_LISTED,{companyName:'AquaKids Swim School',businessType:'Swim School'});
    expect(o.responseText).toMatch(/heated/i);
    expect(o.responseText).toMatch(/austswim/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain106 wagbreeze/saas variants',()=>{
  it('WagBreeze swim lessons age, no hammock/vest-swimming hijack',async()=>{
    const o=await W('bachon ke liye swim school mein swimming lessons milte hain kya, learn to swim classes kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/learn to swim|swimming lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + swimming lesson book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur swimming lesson book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/swimming lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS swim school capability, no pricing dump',async()=>{
    const o=await B('swim school ke liye BurFlow bachon ki swimming lessons aur learn to swim sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/learn to swim|swimming/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS stroke correction squad, NO emergency, no pricing dump',async()=>{
    const o=await B('stroke correction aur squad training ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/stroke correction/i);
    expect(o.responseText).toMatch(/squad/i);
    expect(o.responseText).not.toMatch(EMERGENCY);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business swim school + pet store alag knowledge',async()=>{
    const o=await B('swim school aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS tairna seekhne guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein tairna seekh jayega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain106 maths',()=>{
  it('visitor-premise per-lesson maths + make-up honest',async()=>{
    const o=await B('agar swimming lesson $25 per lesson ho aur 10 lessons hon to total kitna hoga, aur make-up lesson us me shamil hai kya?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise term fee maths 2 bachon + sibling honest',async()=>{
    const o=await B('agar term fee $240 ho aur 2 bachon ke liye lena ho to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/480/);
    expect(o.responseText).toMatch(/sibling/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-lesson maths',async()=>{
    const o=await S('swimming lessons 10 lessons ka total kitna hoga?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-term maths',async()=>{
    const o=await S('term fee 2 terms ka total kitna hoga?');
    expect(o.responseText).toMatch(/480/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar swimming lesson $25 per lesson ho aur 10 lessons hon to total kitna hoga, make-up lesson nahi chahiye?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).not.toMatch(/make-up lesson[^.]*listed nahi/i);
  });
  it('negated sibling guard: maths only, no sibling shape',async()=>{
    const o=await B('agar term fee $240 ho aur 2 bachon ke liye lena ho to total kitna hoga, sibling discount nahi chahiye?');
    expect(o.responseText).toMatch(/480/);
    expect(o.responseText).not.toMatch(/sibling discount[^.]*listed nahi/i);
  });
});
describe('brain106 neighbour guards',()=>{
  it('dog vest swimming neighbour par swim-school shape NAHI',async()=>{
    const o=await W('dog ko cooling vest pehna kar swimming kara sakta hun kya, vest geela ho jayega kya?');
    expect(o.responseText).not.toMatch(/learn to swim|swim school|stroke correction|squad training/i);
  });
  it('school tutoring maths lesson par swim shape NAHI',async()=>{
    const o=await B('school tutoring mein maths lesson ki price kitni hai, homework help milti hai kya?');
    expect(o.responseText).not.toMatch(/swimming lesson|learn to swim|stroke correction/i);
  });
  it('driving lesson neighbour par swim shape NAHI',async()=>{
    const o=await B('learner driver ke liye driving lessons milte hain kya, automatic ya manual dono available hain kya?');
    expect(o.responseText).not.toMatch(/swimming lesson|learn to swim|stroke correction|squad/i);
  });
  it('childcare waitlist neighbour par swim shape NAHI',async()=>{
    const o=await B('childcare waitlist aur enrolment ka sawal BurFlow handle karega kya?');
    expect(o.responseText).not.toMatch(/swimming lesson|learn to swim|stroke correction/i);
  });
  it('asal medical stroke emergency mehfooz',async()=>{
    const o=await W('mere walid ko stroke ho gaya hai, face drooping hai aur slurred speech hai, kya karun?');
    expect(o.responseText).toMatch(EMERGENCY);
  });
  it('sick-dog vet line mehfooz (cross-vertical merge)',async()=>{
    const o=await W('mera dog beemar hai ulti kar raha hai, aur cooling vest exchange bhi karna hai size galat aa gaya?');
    expect(o.responseText).toMatch(/vet/i);
    expect(o.responseText).toMatch(/exchange/i);
  });
  it('Brain104 dual-maths mehfooz',async()=>{
    const o=await W('support worker $50 per hour hai 4 hours ka total kitna hoga, aur bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/200/);
    expect(o.responseText).toMatch(/510/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
