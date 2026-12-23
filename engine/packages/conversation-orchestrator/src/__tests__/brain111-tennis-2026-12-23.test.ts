import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const TEN=['[Tennis lesson] Tennis lesson A$40 per lesson.','[Term fee] Tennis term fee A$320 per term.',
 '[Services] Tennis coaching for children and adults.','[Hours] Tennis academy open Monday to Saturday 7am to 9pm.'].join('\n');
const TEN_LISTED=TEN+'\n[Tennis services] We offer junior tennis lessons for children. Tennis lessons start from 4 years of age. Private tennis lessons are available by appointment. Tennis squad training runs each week. Term fees are shown on our fees page. Sibling discounts are shown on our fees page. We never guarantee how quickly a student learns to serve. Tennis court hire is available. Racquet hire is available at the academy. Hot Shots tennis program runs for young children. Ball machine hire is available. Racquet restringing is available. Make-up lessons are available for missed lessons. Please give 24 hours notice for a make-up lesson. Our tennis coaches are qualified. Coaches hold a working with children check. A trial tennis lesson is available for new students. Cardio tennis classes run each week. Tennis competition fixtures run each season. Group tennis lessons run each week. Beginner adult tennis lessons are available.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,TEN,{companyName:'Ace Tennis Academy',businessType:'Tennis Academy'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain111 — 2026-12-23 11:53 PKT: fresh class tennis
 * coaching/academy (tennis/racquet/court hire/cardio
 * tennis/Hot Shots/ball machine terms 0 hits tip 9f72c1b;
 * squad training sirf swim Brain106 mein tha — tennis
 * squad yahan, swim squad wahan; neighbours swim,
 * martial arts, music, dance, gymnastics, tutoring,
 * dog vest). Generic core: own-KB line quoted jab
 * listed, warna specific honest + team route; invented
 * price/fee/guarantee/free/timeframe/age kabhi nahi. */
describe('brain111 tennis core',()=>{
  it('junior tennis lessons + starting age compound, no hammock hijack',async()=>{
    const o=await S('bachon ke liye junior tennis lessons milte hain kya, tennis kis age se shuru hoti hai?');
    expect(o.responseText).toMatch(/tennis/i);
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('private tennis lessons + squad training compound',async()=>{
    const o=await S('private tennis lessons milte hain kya, squad training bhi hoti hai kya tennis mein?');
    expect(o.responseText).toMatch(/private/i);
    expect(o.responseText).toMatch(/squad training/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/competitive swimmers/i);
  });
  it('term fee + sibling discount pakka compound, no invented discount',async()=>{
    const o=await S('tennis ki term fee kitni hai, sibling discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/term fee/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('court hire + racquet hire compound',async()=>{
    const o=await S('tennis court hire kar sakte hain kya, racquet hire bhi milta hai kya?');
    expect(o.responseText).toMatch(/court hire/i);
    expect(o.responseText).toMatch(/racquet hire/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Hot Shots program + ball machine compound',async()=>{
    const o=await S('Hot Shots tennis program hota hai kya bachon ke liye, ball machine bhi hai kya?');
    expect(o.responseText).toMatch(/hot shots/i);
    expect(o.responseText).toMatch(/ball machine/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('racquet restring price/timeframe honest, no invented price',async()=>{
    const o=await S('racquet restring karwana hai, kitne time mein ho jata hai aur price kitni hai?');
    expect(o.responseText).toMatch(/restring/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/A\$59\.95|christmas/i);
  });
  it('competition fixtures compound, no competitor dump',async()=>{
    const o=await S('tennis competition aur fixtures mein hissa le sakte hain kya, team mein jagah milti hai kya?');
    expect(o.responseText).toMatch(/competition/i);
    expect(o.responseText).toMatch(/fixtures/i);
    expect(o.responseText).not.toMatch(/competitors ke naam/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group lessons + beginner adult lessons compound',async()=>{
    const o=await S('tennis academy mein group lessons hote hain kya, beginner adult lessons bhi hain kya?');
    expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).toMatch(/beginner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('serve rally seekhne guarantee honest, no timeframe promise',async()=>{
    const o=await S('bacha kitne time mein serve aur rally seekh jayega guarantee hai kya, pakka hoga kya?');
    expect(o.responseText).toMatch(/serve|rally/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed junior private court Hot Shots quoted',async()=>{
    const o=await ask('junior tennis lessons, private tennis lessons, tennis court hire aur Hot Shots tennis program sab bata dein?',TEN_LISTED,{companyName:'Ace Tennis Academy',businessType:'Tennis Academy'});
    expect(o.responseText).toMatch(/junior tennis/i);
    expect(o.responseText).toMatch(/court hire/i);
    expect(o.responseText).toMatch(/hot shots/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain111 tennis terms',()=>{
  it('make-up lesson + notice compound, no invented notice',async()=>{
    const o=await S('lesson miss ho jaye to make-up tennis lesson milta hai kya, kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b24 hours notice\b/i);
  });
  it('tennis coach qualified + working with children check compound',async()=>{
    const o=await S('tennis coach qualified hai kya, working with children check bhi hai kya coaches ke paas?');
    expect(o.responseText).toMatch(/coach/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trial tennis lesson + cardio tennis compound, no invented free',async()=>{
    const o=await S('trial tennis lesson milta hai kya pehle, adult cardio tennis classes bhi hain kya?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/cardio tennis/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial/i);
  });
  it('listed trial coach racquet restring quoted',async()=>{
    const o=await ask('trial tennis lesson, qualified tennis coaches, racquet hire aur racquet restring sab bata dein?',TEN_LISTED,{companyName:'Ace Tennis Academy',businessType:'Tennis Academy'});
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/racquet/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain111 wagbreeze/saas variants',()=>{
  it('WagBreeze junior tennis age, no hammock hijack',async()=>{
    const o=await W('bachon ke liye junior tennis lessons milte hain kya, tennis kis age se shuru hoti hai?');
    expect(o.responseText).toMatch(/tennis/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + tennis lesson book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur tennis lesson book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/tennis/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS tennis academy capability, no pricing dump',async()=>{
    const o=await B('tennis academy ke liye BurFlow bachon ke junior tennis aur private lessons sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/tennis/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS court hire racquet hire, no pricing/widget dump',async()=>{
    const o=await B('court hire aur racquet hire ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/court hire/i);
    expect(o.responseText).toMatch(/racquet hire/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business tennis academy + pet store alag knowledge',async()=>{
    const o=await B('tennis academy aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS serve rally guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein serve aur rally seekh jayega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS trial tennis + cardio tennis, no SaaS trial-plan dump',async()=>{
    const o=await B('trial tennis lesson aur cardio tennis ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/cardio tennis/i);
    expect(o.responseText).not.toMatch(/there is no trial/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain111 maths',()=>{
  it('visitor-premise per-lesson maths + make-up honest',async()=>{
    const o=await B('agar tennis lesson $40 per lesson ho aur 8 lessons hon to total kitna hoga, aur make-up lesson us me shamil hai kya?');
    expect(o.responseText).toMatch(/320/);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise term fee maths 2 bachon + sibling honest',async()=>{
    const o=await B('agar tennis term fee $320 ho aur 2 bachon ke liye lena ho to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-lesson maths',async()=>{
    const o=await S('tennis lessons 8 lessons ka total kitna hoga?');
    expect(o.responseText).toMatch(/320/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-term maths 2 bachon',async()=>{
    const o=await S('tennis term fee 2 bachon ka total kitna hoga?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar tennis lesson $40 per lesson ho aur 8 lessons hon to total kitna hoga, make-up lesson nahi chahiye?');
    expect(o.responseText).toMatch(/320/);
    expect(o.responseText).not.toMatch(/make-up lesson[^.]*listed nahi/i);
  });
  it('negated sibling guard: maths only, no sibling shape',async()=>{
    const o=await B('agar tennis term fee $320 ho aur 2 bachon ke liye lena ho to total kitna hoga, sibling discount nahi chahiye?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).not.toMatch(/sibling discount[^.]*listed nahi/i);
  });
});
describe('brain111 neighbour guards',()=>{
  it('swim squad neighbour par tennis shape NAHI',async()=>{
    const o=await B('bachon ke liye swimming lessons milte hain kya, squad training kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/tennis|racquet|hot shots/i);
  });
  it('gymnastics neighbour par tennis shape NAHI',async()=>{
    const o=await B('bachon ke liye gymnastics classes milti hain kya, tumbling kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/tennis|racquet|hot shots/i);
  });
  it('dance neighbour par tennis shape NAHI',async()=>{
    const o=await B('bachon ke liye ballet classes milti hain kya, dance classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/tennis|racquet|hot shots/i);
  });
  it('martial arts neighbour par tennis shape NAHI',async()=>{
    const o=await B('bachon ke liye karate classes milti hain kya, martial arts kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/tennis|racquet|hot shots/i);
  });
  it('music neighbour par tennis shape NAHI',async()=>{
    const o=await B('bachon ke liye piano lessons milte hain kya, music lessons kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/tennis|racquet|hot shots/i);
  });
  it('tutoring neighbour par tennis shape NAHI',async()=>{
    const o=await B('bachon ke liye maths tutoring milti hai kya, tutoring kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/tennis|racquet|hot shots/i);
  });
  it('dog vest neighbour par tennis shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/tennis|racquet|hot shots/i);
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
