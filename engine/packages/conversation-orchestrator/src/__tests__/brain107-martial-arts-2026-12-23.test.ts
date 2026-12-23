import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const DOJO=['[Karate class] Karate class A$20 per class.','[Membership] Martial arts membership A$45 per week.',
 '[Services] Martial arts classes for children and adults.','[Hours] Dojo open Monday to Saturday 9am to 8pm.'].join('\n');
const DOJO_LISTED=DOJO+'\n[Martial arts services] We offer karate classes for children. Kids classes start from 4 years of age. Taekwondo and jiu-jitsu classes also run each week. Beginner classes suit nervous first timers. Adult martial arts classes run in the evenings. Self defence classes are available for adults. Belt grading is held each term. We never guarantee how quickly a student reaches black belt. A grading fee applies at each belt grading. A uniform gi is worn in class. Sparring uses protective gear including a mouthguard. A free trial class is available for new students. Family discounts are shown on our fees page. There is no lock-in contract on membership. Please give 2 weeks notice to cancel membership. Our instructors are black belt qualified. Instructors hold a working with children check. An anti-bullying program runs for school kids. Students can enter martial arts competitions. Women only classes run on weekends. Private lessons are available by appointment. Make-up classes are available for missed classes.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,DOJO,{companyName:'Dragon Martial Arts',businessType:'Martial Arts School'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain107 — 2026-12-23 08:32 PKT: fresh class martial
 * arts / karate dojo (martial arts/karate/taekwondo/
 * judo/jiu-jitsu/muay/kickboxing/self defence/dojo/
 * black belt/sparring terms advanced-sales+
 * conversation-brain mein 0 hits tip a0fc9c2 par;
 * neighbours gym membership, swim/driving lesson,
 * tutoring). Generic core: own-KB line quoted jab
 * listed, warna specific honest + team route; invented
 * price/fee/guarantee/free/timeframe/age kabhi nahi. */
describe('brain107 martial arts core',()=>{
  it('kids karate classes + starting age compound, no gym hijack',async()=>{
    const o=await S('bachon ke liye martial arts mein karate classes milti hain kya, kids classes kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/karate/i);
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('taekwondo + jiu-jitsu styles compound',async()=>{
    const o=await S('taekwondo classes hain kya, jiu-jitsu bhi sikhaya jata hai kya?');
    expect(o.responseText).toMatch(/taekwondo/i);
    expect(o.responseText).toMatch(/jiu-jitsu/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('beginner nervous + adult classes compound',async()=>{
    const o=await S('beginner ke liye martial arts class hai kya, darne walon ke liye alag hai kya, adult classes bhi hain kya?');
    expect(o.responseText).toMatch(/beginner/i);
    expect(o.responseText).toMatch(/adult/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('self defence + women only compound',async()=>{
    const o=await S('self defence classes hain kya, women only class alag hoti hai kya?');
    expect(o.responseText).toMatch(/self defence/i);
    expect(o.responseText).toMatch(/women only/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('belt grading + black belt timeframe guarantee honest',async()=>{
    const o=await S('belt grading kab hoti hai, black belt kitne time mein mil jayega guarantee hai kya?');
    expect(o.responseText).toMatch(/grading/i);
    expect(o.responseText).toMatch(/black belt/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/black belt (pakka|zaroor) mil/i);
  });
  it('grading fee + uniform gi cost compound, no invented fee',async()=>{
    const o=await S('grading fee kitni hai, uniform gi alag se lena padta hai kya us ki cost kitni hai?');
    expect(o.responseText).toMatch(/grading fee/i);
    expect(o.responseText).toMatch(/uniform|gi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sparring + protective gear mouthguard compound',async()=>{
    const o=await S('sparring hoti hai kya class mein, protective gear aur mouthguard lazmi hai kya?');
    expect(o.responseText).toMatch(/sparring/i);
    expect(o.responseText).toMatch(/mouthguard|protective gear/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('free trial class + family discount compound, no invented free/discount',async()=>{
    const o=await S('free trial class milti hai kya pehle, family discount bhi hai kya do bachon par pakka?');
    expect(o.responseText).toMatch(/trial class/i);
    expect(o.responseText).toMatch(/family discount/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial class milti hai/i);
  });
  it('listed karate taekwondo grading sparring quoted',async()=>{
    const o=await ask('karate classes, taekwondo, belt grading, sparring aur self defence sab bata dein?',DOJO_LISTED,{companyName:'Dragon Martial Arts',businessType:'Martial Arts School'});
    expect(o.responseText).toMatch(/karate/i);
    expect(o.responseText).toMatch(/taekwondo/i);
    expect(o.responseText).toMatch(/grading/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain107 martial terms',()=>{
  it('lock-in contract + cancellation notice compound, no invented notice',async()=>{
    const o=await S('martial arts membership mein lock-in contract hai kya, cancel karne ke liye kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/lock-in|contract/i);
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b2 weeks notice\b/i);
  });
  it('instructor black belt qualified + working with children check compound',async()=>{
    const o=await S('instructor black belt qualified hai kya, working with children check bhi hai kya teachers ke paas?');
    expect(o.responseText).toMatch(/instructor/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('anti-bullying program + competition compound',async()=>{
    const o=await S('bachon ke liye anti-bullying program hai kya, martial arts competition mein bhi hissa le sakte hain kya?');
    expect(o.responseText).toMatch(/anti-bullying/i);
    expect(o.responseText).toMatch(/competition/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('private lessons + make-up class compound',async()=>{
    const o=await S('private lessons milte hain kya martial arts mein, class miss ho jaye to make-up class milti hai kya?');
    expect(o.responseText).toMatch(/private lesson/i);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed trial family lock-in instructor anti-bullying quoted',async()=>{
    const o=await ask('free trial class, family discounts, lock-in contract, black belt qualified instructors aur anti-bullying program sab bata dein?',DOJO_LISTED,{companyName:'Dragon Martial Arts',businessType:'Martial Arts School'});
    expect(o.responseText).toMatch(/trial class/i);
    expect(o.responseText).toMatch(/anti-bullying/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain107 wagbreeze/saas variants',()=>{
  it('WagBreeze karate classes age, no hammock hijack',async()=>{
    const o=await W('bachon ke liye martial arts mein karate classes milti hain kya, kids classes kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/karate/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + karate class book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur karate class book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/karate/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS martial arts capability, no pricing dump',async()=>{
    const o=await B('martial arts school ke liye BurFlow bachon ki karate classes aur belt grading sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/karate|martial arts/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS sparring self defence, no pricing dump',async()=>{
    const o=await B('sparring aur self defence class ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/sparring/i);
    expect(o.responseText).toMatch(/self defence/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business martial arts + pet store alag knowledge',async()=>{
    const o=await B('martial arts school aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS black belt guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein black belt le lega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain107 maths',()=>{
  it('visitor-premise per-class maths + make-up honest',async()=>{
    const o=await B('agar karate class $20 per class ho aur 10 classes hon to total kitna hoga, aur make-up class us me shamil hai kya?');
    expect(o.responseText).toMatch(/200/);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise membership maths 2 bachon + family honest',async()=>{
    const o=await B('agar martial arts membership $45 per week ho aur 2 bachon ke liye lena ho to total kitna hoga, aur family discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/90/);
    expect(o.responseText).toMatch(/family discount/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-class maths',async()=>{
    const o=await S('karate classes 10 classes ka total kitna hoga?');
    expect(o.responseText).toMatch(/200/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-week membership maths',async()=>{
    const o=await S('martial arts membership 4 weeks ka total kitna hoga?');
    expect(o.responseText).toMatch(/180/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar karate class $20 per class ho aur 10 classes hon to total kitna hoga, make-up class nahi chahiye?');
    expect(o.responseText).toMatch(/200/);
    expect(o.responseText).not.toMatch(/make-up class[^.]*listed nahi/i);
  });
  it('negated family guard: maths only, no family shape',async()=>{
    const o=await B('agar martial arts membership $45 per week ho aur 2 bachon ke liye lena ho to total kitna hoga, family discount nahi chahiye?');
    expect(o.responseText).toMatch(/90/);
    expect(o.responseText).not.toMatch(/family discount[^.]*listed nahi/i);
  });
});
describe('brain107 neighbour guards',()=>{
  it('gym membership neighbour par martial shape NAHI',async()=>{
    const o=await B('gym membership ki price kitni hai, joining fee bhi hai kya?');
    expect(o.responseText).not.toMatch(/karate|martial arts|belt grading|sparring/i);
  });
  it('swim lesson neighbour par martial shape NAHI',async()=>{
    const o=await B('bachon ke liye swimming lessons milte hain kya, learn to swim classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/karate|martial arts|belt grading/i);
  });
  it('driving lesson neighbour par martial shape NAHI',async()=>{
    const o=await B('learner driver ke liye driving lessons milte hain kya, automatic ya manual dono available hain kya?');
    expect(o.responseText).not.toMatch(/karate|martial arts|sparring/i);
  });
  it('school tutoring neighbour par martial shape NAHI',async()=>{
    const o=await B('school tutoring mein maths lesson ki price kitni hai, homework help milti hai kya?');
    expect(o.responseText).not.toMatch(/karate|martial arts|black belt/i);
  });
  it('dog vest neighbour par martial shape NAHI',async()=>{
    const o=await W('dog ko cooling vest pehna kar swimming kara sakta hun kya, vest geela ho jayega kya?');
    expect(o.responseText).not.toMatch(/karate|martial arts|sparring/i);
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
