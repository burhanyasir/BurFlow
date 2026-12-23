import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const GYM=['[Gymnastics class] Gymnastics class A$25 per class.','[Term fee] Gymnastics term fee A$280 per term.',
 '[Services] Gymnastics classes for children and adults.','[Hours] Gymnastics club open Monday to Saturday 9am to 8pm.'].join('\n');
const GYM_LISTED=GYM+'\n[Gymnastics services] We offer gymnastics classes for children. Gymnastics classes start from 4 years of age. Tumbling classes run each week. Trampoline training is available in the gym. Acrobatics classes are available. Cartwheel skills are taught in class. Handstand skills are taught in class. Term fees are shown on our fees page. Sibling discounts are shown on our fees page. We never guarantee how quickly a student learns a backflip. Bars training is available. Beam training is available. Vault training is available. Our competition squad trains each week. Kindergym classes run for young children. Parents participate in kindergym classes. Gymnastics uniform and leotard are required for classes. Grips are required for bars training. Make-up classes are available for missed classes. Please give 24 hours notice for a make-up class. Our gymnastics coaches are qualified. Coaches hold a working with children check. A trial gymnastics class is available for new students. Adult gymnastics classes run each week. Private gymnastics lessons are available by appointment. Ninja gym classes run each week.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,GYM,{companyName:'Flip Gymnastics Club',businessType:'Gymnastics Club'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain110 — 2026-12-23 10:53 PKT: fresh class
 * gymnastics club (gymnastics/tumbling/trampoline/
 * acrobatics/kindergym/ninja gym terms 0 hits tip
 * b6f733b par; neighbours dance Brain109, martial
 * arts, swim, music, tutoring, dog vest). Generic
 * core: own-KB line quoted jab listed, warna specific
 * honest + team route; invented price/fee/guarantee/
 * free/timeframe/age kabhi nahi. */
describe('brain110 gymnastics core',()=>{
  it('kids gymnastics classes + starting age compound, no hammock hijack',async()=>{
    const o=await S('bachon ke liye gymnastics classes milti hain kya, gymnastics kis age se shuru hoti hai?');
    expect(o.responseText).toMatch(/gymnastics/i);
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('tumbling + trampoline compound',async()=>{
    const o=await S('tumbling classes hain kya, trampoline bhi hai kya gym mein?');
    expect(o.responseText).toMatch(/tumbling/i);
    expect(o.responseText).toMatch(/trampoline/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('acrobatics + cartwheel handstand compound',async()=>{
    const o=await S('acrobatics classes hain kya, cartwheel aur handstand sikhaya jata hai kya?');
    expect(o.responseText).toMatch(/acrobatics/i);
    expect(o.responseText).toMatch(/cartwheel/i);
    expect(o.responseText).toMatch(/handstand/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('term fee + sibling discount pakka compound, no invented discount',async()=>{
    const o=await S('gymnastics ki term fee kitni hai, sibling discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/term fee/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('bars beam vault + competition squad compound',async()=>{
    const o=await S('bars beam aur vault ki training hoti hai kya, competition squad bhi hai kya?');
    expect(o.responseText).toMatch(/bars/i);
    expect(o.responseText).toMatch(/beam/i);
    expect(o.responseText).toMatch(/vault/i);
    expect(o.responseText).toMatch(/competition squad/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('kindergym + parent participation compound',async()=>{
    const o=await S('kindergym classes hain kya chote bachon ke liye, parent ko sath rehna padta hai kya?');
    expect(o.responseText).toMatch(/kindergym/i);
    expect(o.responseText).toMatch(/parent/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gymnastics leotard uniform + grips compound',async()=>{
    const o=await S('gymnastics leotard aur uniform lena padta hai kya, grips bhi chahiye hote hain kya?');
    expect(o.responseText).toMatch(/leotard/i);
    expect(o.responseText).toMatch(/grips/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('backflip seekhne guarantee honest, no timeframe promise',async()=>{
    const o=await S('bacha kitne time mein backflip seekh jayega guarantee hai kya, pakka hoga kya?');
    expect(o.responseText).toMatch(/backflip/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed gymnastics tumbling bars kindergym quoted',async()=>{
    const o=await ask('gymnastics classes, tumbling classes, bars beam vault training aur kindergym classes sab bata dein?',GYM_LISTED,{companyName:'Flip Gymnastics Club',businessType:'Gymnastics Club'});
    expect(o.responseText).toMatch(/gymnastics/i);
    expect(o.responseText).toMatch(/tumbling/i);
    expect(o.responseText).toMatch(/kindergym/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain110 gymnastics terms',()=>{
  it('make-up class + notice compound, no invented notice',async()=>{
    const o=await S('class miss ho jaye to make-up gymnastics class milti hai kya, kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b24 hours notice\b/i);
  });
  it('gymnastics coach qualified + working with children check compound',async()=>{
    const o=await S('gymnastics coach qualified hai kya, working with children check bhi hai kya coaches ke paas?');
    expect(o.responseText).toMatch(/coach/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trial gymnastics class + adult gymnastics classes compound, no invented free',async()=>{
    const o=await S('trial gymnastics class milti hai kya pehle, adult gymnastics classes bhi hain kya?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/adult/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial/i);
  });
  it('private gymnastics lessons + ninja gym compound',async()=>{
    const o=await S('private gymnastics lessons milte hain kya, ninja gym classes bhi hain kya?');
    expect(o.responseText).toMatch(/private/i);
    expect(o.responseText).toMatch(/ninja/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed trial private coach uniform quoted',async()=>{
    const o=await ask('trial gymnastics class, private gymnastics lessons, qualified gymnastics coaches aur gymnastics uniform leotard sab bata dein?',GYM_LISTED,{companyName:'Flip Gymnastics Club',businessType:'Gymnastics Club'});
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/leotard/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain110 wagbreeze/saas variants',()=>{
  it('WagBreeze gymnastics age, no hammock hijack',async()=>{
    const o=await W('bachon ke liye gymnastics classes milti hain kya, gymnastics kis age se shuru hoti hai?');
    expect(o.responseText).toMatch(/gymnastics/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + gymnastics class book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur gymnastics class book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/gymnastics/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS gymnastics club capability, no pricing dump',async()=>{
    const o=await B('gymnastics club ke liye BurFlow bachon ki gymnastics aur tumbling classes sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/gymnastics|tumbling/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS bars beam vault competition squad, no pricing dump',async()=>{
    const o=await B('bars beam vault aur competition squad ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/bars/i);
    expect(o.responseText).toMatch(/competition squad/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business gymnastics club + pet store alag knowledge',async()=>{
    const o=await B('gymnastics club aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS backflip seekhne guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein backflip seekh jayega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain110 maths',()=>{
  it('visitor-premise per-class maths + make-up honest',async()=>{
    const o=await B('agar gymnastics class $25 per class ho aur 10 classes hon to total kitna hoga, aur make-up class us me shamil hai kya?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise term fee maths 2 bachon + sibling honest',async()=>{
    const o=await B('agar gymnastics term fee $280 ho aur 2 bachon ke liye lena ho to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/560/);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-class maths',async()=>{
    const o=await S('gymnastics classes 10 classes ka total kitna hoga?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-term maths 2 bachon',async()=>{
    const o=await S('gymnastics term fee 2 bachon ka total kitna hoga?');
    expect(o.responseText).toMatch(/560/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar gymnastics class $25 per class ho aur 10 classes hon to total kitna hoga, make-up class nahi chahiye?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).not.toMatch(/make-up class[^.]*listed nahi/i);
  });
  it('negated sibling guard: maths only, no sibling shape',async()=>{
    const o=await B('agar gymnastics term fee $280 ho aur 2 bachon ke liye lena ho to total kitna hoga, sibling discount nahi chahiye?');
    expect(o.responseText).toMatch(/560/);
    expect(o.responseText).not.toMatch(/sibling discount[^.]*listed nahi/i);
  });
});
describe('brain110 neighbour guards',()=>{
  it('dance ballet neighbour par gymnastics shape NAHI',async()=>{
    const o=await B('bachon ke liye ballet classes milti hain kya, dance classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/gymnastics|tumbling|kindergym/i);
  });
  it('dance leotard query dance route, gymnastics NAHI',async()=>{
    const o=await W('dance uniform aur leotard lena padta hai kya, dance shoes bhi chahiye hote hain kya?');
    expect(o.responseText).toMatch(/leotard/i);
    expect(o.responseText).not.toMatch(/gymnastics|tumbling|kindergym/i);
  });
  it('martial arts neighbour par gymnastics shape NAHI',async()=>{
    const o=await B('bachon ke liye karate classes milti hain kya, martial arts kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/gymnastics|tumbling|kindergym/i);
  });
  it('swim neighbour par gymnastics shape NAHI',async()=>{
    const o=await B('bachon ke liye swimming lessons milte hain kya, learn to swim classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/gymnastics|tumbling|kindergym/i);
  });
  it('music neighbour par gymnastics shape NAHI',async()=>{
    const o=await B('bachon ke liye piano lessons milte hain kya, music lessons kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/gymnastics|tumbling|kindergym/i);
  });
  it('tutoring neighbour par gymnastics shape NAHI',async()=>{
    const o=await B('bachon ke liye maths tutoring milti hai kya, tutoring kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/gymnastics|tumbling|kindergym/i);
  });
  it('dog vest neighbour par gymnastics shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/gymnastics|tumbling|kindergym/i);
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
