import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const MUSIC=['[Piano lesson] Piano lesson A$40 per lesson.','[Term fee] Music term fee A$320 per term.',
 '[Services] Music lessons for children and adults.','[Hours] Music school open Monday to Saturday 9am to 8pm.'].join('\n');
const MUSIC_LISTED=MUSIC+'\n[Music services] We offer piano lessons for children. Music lessons start from 5 years of age. Guitar and violin lessons also run each week. Singing lessons are available for all ages. Our vocal coach works with adult singers. Term fees are shown on our fees page. Sibling discounts are shown on our fees page. We never guarantee how quickly a student learns piano. AMEB exam preparation is available. Music theory is taught in lessons. Make-up lessons are available for missed lessons. Please give 24 hours notice for a make-up lesson. Instrument hire is available for students. Piano rental is available for home practice. Our music teachers are qualified. Teachers hold a working with children check. Group lessons run on weekends. A free trial lesson is available for new students. Practice rooms can be hired by students. Online music lessons run over Zoom. Private lessons are available by appointment.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,MUSIC,{companyName:'Harmony Music School',businessType:'Music School'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain108 — 2026-12-23 08:53 PKT: fresh class music
 * lessons (music lesson/piano lesson/guitar/violin/
 * singing lesson/vocal coach/AMEB/music theory/
 * instrument hire/practice room/group lesson terms
 * advanced-sales+conversation-brain mein 0 hits tip
 * 9d19a85 par; piano hits sirf removalist piano-move,
 * music hits wedding curfew neighbour; neighbours
 * tutoring, swim/driving/martial-arts lessons, dog
 * vest). Generic core: own-KB line quoted jab listed,
 * warna specific honest + team route; invented price/
 * fee/guarantee/free/timeframe/age kabhi nahi. */
describe('brain108 music core',()=>{
  it('piano lessons + starting age compound, no hammock hijack',async()=>{
    const o=await S('bachon ke liye piano lessons milte hain kya, music lessons kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/piano/i);
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('guitar + violin lessons compound',async()=>{
    const o=await S('guitar lessons hain kya, violin bhi sikhaya jata hai kya?');
    expect(o.responseText).toMatch(/guitar/i);
    expect(o.responseText).toMatch(/violin/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('singing lessons + vocal coach compound',async()=>{
    const o=await S('singing lessons hain kya, vocal coach bhi hai kya adults ke liye?');
    expect(o.responseText).toMatch(/singing/i);
    expect(o.responseText).toMatch(/vocal coach/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('term fee + sibling discount pakka compound, no invented discount',async()=>{
    const o=await S('music lesson ki term fee kitni hai, sibling discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/term fee/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('AMEB exam + music theory compound',async()=>{
    const o=await S('AMEB exam ki tayyari karwate hain kya, music theory bhi sikhayi jati hai kya?');
    expect(o.responseText).toMatch(/AMEB/i);
    expect(o.responseText).toMatch(/music theory/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('piano seekhne guarantee + grade pass honest',async()=>{
    const o=await S('bacha kitne time mein piano bajana seekh jayega guarantee hai kya, grade pass pakka hoga kya?');
    expect(o.responseText).toMatch(/piano/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/grade pass pakka hoga(?!.*nahi)/i);
  });
  it('instrument hire + piano rental compound, no invented price',async()=>{
    const o=await S('instrument hire milta hai kya, piano rental ghar ke liye available hai kya?');
    expect(o.responseText).toMatch(/instrument hire/i);
    expect(o.responseText).toMatch(/piano rental/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group lessons + free trial lesson compound, no invented free',async()=>{
    const o=await S('group lessons hain kya, free trial lesson milta hai kya pehle?');
    expect(o.responseText).toMatch(/group lesson/i);
    expect(o.responseText).toMatch(/trial lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial lesson milta hai/i);
  });
  it('listed piano guitar AMEB singing quoted',async()=>{
    const o=await ask('piano lessons, guitar lessons, AMEB exam, singing lessons aur music theory sab bata dein?',MUSIC_LISTED,{companyName:'Harmony Music School',businessType:'Music School'});
    expect(o.responseText).toMatch(/piano/i);
    expect(o.responseText).toMatch(/guitar/i);
    expect(o.responseText).toMatch(/AMEB/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain108 music terms',()=>{
  it('make-up lesson + notice compound, no invented notice',async()=>{
    const o=await S('music lesson miss ho jaye to make-up lesson milta hai kya, kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b24 hours notice\b/i);
  });
  it('music teacher qualified + working with children check compound',async()=>{
    const o=await S('music teacher qualified hai kya, working with children check bhi hai kya teachers ke paas?');
    expect(o.responseText).toMatch(/teacher/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('practice room hire + online music lessons compound',async()=>{
    const o=await S('practice room hire kar sakte hain kya, online music lessons bhi hain kya Zoom par?');
    expect(o.responseText).toMatch(/practice room/i);
    expect(o.responseText).toMatch(/online/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('private lessons + make-up lesson compound',async()=>{
    const o=await S('private lessons milte hain kya music mein, lesson miss ho jaye to make-up lesson milta hai kya?');
    expect(o.responseText).toMatch(/private lesson/i);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed trial group hire teacher practice quoted',async()=>{
    const o=await ask('free trial lesson, group lessons, instrument hire, qualified music teachers aur practice rooms sab bata dein?',MUSIC_LISTED,{companyName:'Harmony Music School',businessType:'Music School'});
    expect(o.responseText).toMatch(/trial lesson/i);
    expect(o.responseText).toMatch(/practice room/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain108 wagbreeze/saas variants',()=>{
  it('WagBreeze piano lessons age, no hammock hijack',async()=>{
    const o=await W('bachon ke liye piano lessons milte hain kya, music lessons kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/piano/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + piano lesson book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur piano lesson book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/piano/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS music school capability, no pricing dump',async()=>{
    const o=await B('music school ke liye BurFlow bachon ki piano lessons aur guitar lessons sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/piano|music/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS AMEB music theory, no pricing dump',async()=>{
    const o=await B('AMEB exam aur music theory ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/AMEB/i);
    expect(o.responseText).toMatch(/music theory/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business music school + pet store alag knowledge',async()=>{
    const o=await B('music school aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS piano seekhne guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein piano seekh jayega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain108 maths',()=>{
  it('visitor-premise per-lesson maths + make-up honest',async()=>{
    const o=await B('agar piano lesson $40 per lesson ho aur 10 lessons hon to total kitna hoga, aur make-up lesson us me shamil hai kya?');
    expect(o.responseText).toMatch(/400/);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise term fee maths 2 bachon + sibling honest',async()=>{
    const o=await B('agar music term fee $320 ho aur 2 bachon ke liye lena ho to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-lesson maths',async()=>{
    const o=await S('piano lessons 10 lessons ka total kitna hoga?');
    expect(o.responseText).toMatch(/400/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-term maths 2 bachon',async()=>{
    const o=await S('music term fee 2 bachon ka total kitna hoga?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar piano lesson $40 per lesson ho aur 10 lessons hon to total kitna hoga, make-up lesson nahi chahiye?');
    expect(o.responseText).toMatch(/400/);
    expect(o.responseText).not.toMatch(/make-up lesson[^.]*listed nahi/i);
  });
  it('negated sibling guard: maths only, no sibling shape',async()=>{
    const o=await B('agar music term fee $320 ho aur 2 bachon ke liye lena ho to total kitna hoga, sibling discount nahi chahiye?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).not.toMatch(/sibling discount[^.]*listed nahi/i);
  });
});
describe('brain108 neighbour guards',()=>{
  it('school tutoring neighbour par music shape NAHI',async()=>{
    const o=await B('school tutoring mein maths lesson ki price kitni hai, homework help milti hai kya?');
    expect(o.responseText).not.toMatch(/piano lesson|music lesson|AMEB|vocal coach/i);
  });
  it('swim lesson neighbour par music shape NAHI',async()=>{
    const o=await B('bachon ke liye swimming lessons milte hain kya, learn to swim classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/piano|music lesson|AMEB/i);
  });
  it('driving + martial arts neighbours par music shape NAHI',async()=>{
    const o=await B('learner driver ke liye driving lessons milte hain kya, aur karate classes bhi hain kya?');
    expect(o.responseText).not.toMatch(/piano lesson|music lesson|AMEB|vocal coach/i);
  });
  it('piano move removalist neighbour par music shape NAHI',async()=>{
    const o=await B('piano move karna hai removalist heavy items bhi le jayega kya?');
    expect(o.responseText).not.toMatch(/piano lessons|music lessons|AMEB/i);
  });
  it('dog vest neighbour par music shape NAHI',async()=>{
    const o=await W('dog ko cooling vest pehna kar swimming kara sakta hun kya, vest geela ho jayega kya?');
    expect(o.responseText).not.toMatch(/piano|music lesson|AMEB/i);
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
