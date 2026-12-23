import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const DANCE=['[Dance class] Dance class A$25 per class.','[Term fee] Dance term fee A$280 per term.',
 '[Services] Dance classes for children and adults.','[Hours] Dance studio open Monday to Saturday 9am to 8pm.'].join('\n');
const DANCE_LISTED=DANCE+'\n[Dance services] We offer ballet classes for children. Dance classes start from 3 years of age. Hip hop and jazz dance classes also run each week. Tap and contemporary dance classes are available. Term fees are shown on our fees page. Sibling discounts are shown on our fees page. We never guarantee how quickly a student learns ballet. RAD ballet exam preparation is available. Dance grading is held each term. Our annual dance concert is held at the end of the year. Costume fees are shown on our fees page. Dance uniform and leotard are required for ballet classes. Dance shoes are required for dance classes. Make-up classes are available for missed classes. Please give 24 hours notice for a make-up class. Our dance teachers are qualified. Teachers hold a working with children check. A trial dance class is available for new students. Adult dance classes run each week. Private dance lessons are available by appointment. Our competition troupe rehearses each week.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,DANCE,{companyName:'Starlight Dance Studio',businessType:'Dance Studio'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain109 — 2026-12-23 09:53 PKT: fresh class dance
 * studio (dance studio/ballet/hip hop/leotard/dance
 * class/dance lesson terms 0 hits tip cd42478 par;
 * neighbours music lessons Brain108, martial arts,
 * swim, gymnastics 0 hits guard only, wedding/first
 * dance, dog vest, tutoring). Generic core: own-KB
 * line quoted jab listed, warna specific honest +
 * team route; invented price/fee/guarantee/free/
 * timeframe/age kabhi nahi. */
describe('brain109 dance core',()=>{
  it('ballet classes + starting age compound, no hammock hijack',async()=>{
    const o=await S('bachon ke liye ballet classes milti hain kya, dance classes kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/ballet/i);
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('hip hop + jazz dance compound',async()=>{
    const o=await S('hip hop classes hain kya, jazz dance bhi sikhaya jata hai kya?');
    expect(o.responseText).toMatch(/hip hop/i);
    expect(o.responseText).toMatch(/jazz/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('tap + contemporary dance compound',async()=>{
    const o=await S('tap dance classes hain kya, contemporary dance bhi hai kya?');
    expect(o.responseText).toMatch(/tap/i);
    expect(o.responseText).toMatch(/contemporary/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('term fee + sibling discount pakka compound, no invented discount',async()=>{
    const o=await S('dance class ki term fee kitni hai, sibling discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/term fee/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('RAD ballet exam + grading compound',async()=>{
    const o=await S('RAD ballet exam ki tayyari karwate hain kya, grading bhi hoti hai kya dance mein?');
    expect(o.responseText).toMatch(/RAD/i);
    expect(o.responseText).toMatch(/grading/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('dance concert + costume fee compound, no invented fee',async()=>{
    const o=await S('dance concert hota hai kya saal mein, costume fee kitni hai pakki?');
    expect(o.responseText).toMatch(/concert/i);
    expect(o.responseText).toMatch(/costume/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('uniform leotard + dance shoes compound',async()=>{
    const o=await S('dance uniform aur leotard lena padta hai kya, dance shoes bhi chahiye hote hain kya?');
    expect(o.responseText).toMatch(/leotard/i);
    expect(o.responseText).toMatch(/dance shoes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('ballet seekhne guarantee honest, no timeframe promise',async()=>{
    const o=await S('bacha kitne time mein ballet seekh jayega guarantee hai kya, grade pass pakka hoga kya?');
    expect(o.responseText).toMatch(/ballet/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed ballet hip hop RAD tap quoted',async()=>{
    const o=await ask('ballet classes, hip hop classes, RAD ballet exam, tap dance aur contemporary dance sab bata dein?',DANCE_LISTED,{companyName:'Starlight Dance Studio',businessType:'Dance Studio'});
    expect(o.responseText).toMatch(/ballet/i);
    expect(o.responseText).toMatch(/hip hop/i);
    expect(o.responseText).toMatch(/RAD/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain109 dance terms',()=>{
  it('make-up class + notice compound, no invented notice',async()=>{
    const o=await S('dance class miss ho jaye to make-up class milti hai kya, kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b24 hours notice\b/i);
  });
  it('dance teacher qualified + working with children check compound',async()=>{
    const o=await S('dance teacher qualified hai kya, working with children check bhi hai kya teachers ke paas?');
    expect(o.responseText).toMatch(/teacher/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trial dance class + adult dance classes compound, no invented free',async()=>{
    const o=await S('trial dance class milti hai kya pehle, adult dance classes bhi hain kya?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/adult/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial/i);
  });
  it('private dance lessons + competition troupe compound',async()=>{
    const o=await S('private dance lessons milte hain kya, competition troupe bhi hai kya studio mein?');
    expect(o.responseText).toMatch(/private/i);
    expect(o.responseText).toMatch(/troupe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed trial private teacher uniform quoted',async()=>{
    const o=await ask('trial dance class, private dance lessons, qualified dance teachers aur dance uniform leotard sab bata dein?',DANCE_LISTED,{companyName:'Starlight Dance Studio',businessType:'Dance Studio'});
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/leotard/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain109 wagbreeze/saas variants',()=>{
  it('WagBreeze ballet age, no hammock hijack',async()=>{
    const o=await W('bachon ke liye ballet classes milti hain kya, dance classes kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/ballet/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + dance class book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur dance class book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/dance/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS dance studio capability, no pricing dump',async()=>{
    const o=await B('dance studio ke liye BurFlow bachon ki ballet aur hip hop classes sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/ballet|dance/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS RAD grading, no pricing dump',async()=>{
    const o=await B('RAD ballet exam aur grading ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/RAD/i);
    expect(o.responseText).toMatch(/grading/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business dance studio + pet store alag knowledge',async()=>{
    const o=await B('dance studio aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS ballet seekhne guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein ballet seekh jayega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain109 maths',()=>{
  it('visitor-premise per-class maths + make-up honest',async()=>{
    const o=await B('agar dance class $25 per class ho aur 10 classes hon to total kitna hoga, aur make-up class us me shamil hai kya?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise term fee maths 2 bachon + sibling honest',async()=>{
    const o=await B('agar dance term fee $280 ho aur 2 bachon ke liye lena ho to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/560/);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-class maths',async()=>{
    const o=await S('dance classes 10 classes ka total kitna hoga?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-term maths 2 bachon',async()=>{
    const o=await S('dance term fee 2 bachon ka total kitna hoga?');
    expect(o.responseText).toMatch(/560/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar dance class $25 per class ho aur 10 classes hon to total kitna hoga, make-up class nahi chahiye?');
    expect(o.responseText).toMatch(/250/);
    expect(o.responseText).not.toMatch(/make-up class[^.]*listed nahi/i);
  });
  it('negated sibling guard: maths only, no sibling shape',async()=>{
    const o=await B('agar dance term fee $280 ho aur 2 bachon ke liye lena ho to total kitna hoga, sibling discount nahi chahiye?');
    expect(o.responseText).toMatch(/560/);
    expect(o.responseText).not.toMatch(/sibling discount[^.]*listed nahi/i);
  });
});
describe('brain109 neighbour guards',()=>{
  it('music lessons neighbour par dance shape NAHI',async()=>{
    const o=await B('bachon ke liye piano lessons milte hain kya, music lessons kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/ballet|hip hop|leotard|dance studio/i);
  });
  it('swim neighbour par dance shape NAHI',async()=>{
    const o=await B('bachon ke liye swimming lessons milte hain kya, learn to swim classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/ballet|hip hop|leotard|dance/i);
  });
  it('martial arts neighbour par dance shape NAHI',async()=>{
    const o=await B('bachon ke liye karate classes milti hain kya, martial arts kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/ballet|hip hop|leotard|dance/i);
  });
  it('gymnastics neighbour par dance shape NAHI (guard only)',async()=>{
    const o=await B('bachon ke liye gymnastics classes milti hain kya, gymnastics kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/ballet|hip hop|leotard|dance/i);
  });
  it('wedding first dance neighbour par dance-studio shape NAHI',async()=>{
    const o=await B('wedding ke liye first dance seekhna hai, couple dance lesson milta hai kya?');
    expect(o.responseText).not.toMatch(/ballet|leotard|RAD|competition troupe/i);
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
