import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CODING=['[Coding lesson] Coding lesson A$45 per lesson.','[Term fee] Coding term fee A$360 per term.',
 '[Services] Coding classes for children and teens.','[Hours] Coding school open Monday to Saturday 9am to 6pm.'].join('\n');
const CODING_LISTED=CODING+'\n[Coding services] We offer kids coding classes for children. Coding classes start from 6 years of age. Scratch classes are available for children. Python classes for kids are available. Robotics classes are available for children. LEGO robotics classes are available. Term fees are shown on our fees page. Sibling discounts are shown on our fees page. Laptops are provided in class. Students can bring their own laptop. We never guarantee how quickly a student learns to build a game. Make-up classes are available for missed classes. Please give 24 hours notice for a make-up class. Our coding teachers are qualified. Teachers hold a working with children check. A trial coding class is available for new students. Group coding classes run each week. Private coding lessons are available by appointment. Kids coding competitions run each term. Kids hackathons run each school holiday. Online coding classes are available. In-person coding classes run at our centre.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,CODING,{companyName:'CodeKids Academy',businessType:'Kids Coding School'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain113 — 2026-12-23 12:53 PKT: fresh class kids
 * coding/robotics classes (robotics/scratch terms 0
 * hits tip cefb706; coding sirf SaaS install
 * no-coding-skill context mein tha — bare coding par
 * ye completer NAHI, install jawab mehfooz; neighbours
 * horse riding, tennis, gymnastics, dance, martial
 * arts, swim, music, tutoring, dog vest). Generic
 * core: own-KB line quoted jab listed, warna specific
 * honest + team route; invented price/fee/guarantee/
 * free/timeframe/age kabhi nahi. */
describe('brain113 kids coding core',()=>{
  it('kids coding classes + starting age compound, no hammock hijack',async()=>{
    const o=await S('bachon ke liye kids coding classes milti hain kya, coding kis age se shuru hoti hai?');
    expect(o.responseText).toMatch(/coding/i);
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('Scratch + Python for kids compound',async()=>{
    const o=await S('bachon ko Scratch sikhate hain kya, Python for kids bhi hota hai kya?');
    expect(o.responseText).toMatch(/scratch/i);
    expect(o.responseText).toMatch(/python/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('robotics + LEGO robotics compound',async()=>{
    const o=await S('robotics classes hain kya bachon ke liye, LEGO robotics bhi hota hai kya?');
    expect(o.responseText).toMatch(/robotics/i);
    expect(o.responseText).toMatch(/lego/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('term fee + sibling discount pakka compound, no neighbour term-fee label',async()=>{
    const o=await S('coding class ki term fee kitni hai, sibling discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/term fee/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(/swimming term fee|tennis ki term fee|horse riding term fee/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('laptop provided vs bring own device compound',async()=>{
    const o=await S('laptop provided hota hai kya coding class mein, ya bacha apna device laya kare?');
    expect(o.responseText).toMatch(/laptop/i);
    expect(o.responseText).toMatch(/device|apna/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('game/app banane guarantee honest, no timeframe promise',async()=>{
    const o=await S('bacha game ya app bana lega is ki guarantee hai kya, kitne time mein seekh jayega?');
    expect(o.responseText).toMatch(/game|app/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('coding competition + hackathon compound, no competitor dump',async()=>{
    const o=await S('bachon ke liye coding competition ya hackathon hota hai kya, team mein jagah milti hai kya?');
    expect(o.responseText).toMatch(/competition/i);
    expect(o.responseText).toMatch(/hackathon/i);
    expect(o.responseText).not.toMatch(/competitors ke naam/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('online + in-person coding classes compound',async()=>{
    const o=await S('online coding classes bhi hain kya bachon ke liye, in-person centre par bhi hoti hain kya?');
    expect(o.responseText).toMatch(/online/i);
    expect(o.responseText).toMatch(/in-person|centre/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed kids scratch robotics laptop quoted',async()=>{
    const o=await ask('kids coding classes, Scratch classes, LEGO robotics aur laptop provided sab bata dein?',CODING_LISTED,{companyName:'CodeKids Academy',businessType:'Kids Coding School'});
    expect(o.responseText).toMatch(/kids coding/i);
    expect(o.responseText).toMatch(/scratch/i);
    expect(o.responseText).toMatch(/lego robotics/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed competition hackathon online age quoted',async()=>{
    const o=await ask('coding competition, kids hackathon, online coding classes aur coding kis age se shuru hoti hai sab bata dein?',CODING_LISTED,{companyName:'CodeKids Academy',businessType:'Kids Coding School'});
    expect(o.responseText).toMatch(/competition/i);
    expect(o.responseText).toMatch(/hackathon/i);
    expect(o.responseText).toMatch(/6 years/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain113 kids coding terms',()=>{
  it('make-up class + notice compound, no invented notice',async()=>{
    const o=await S('coding class miss ho jaye to make-up coding class milti hai kya, kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b24 hours notice\b/i);
  });
  it('coding teacher qualified + working with children check compound',async()=>{
    const o=await S('coding teacher qualified hai kya, working with children check bhi hai kya teachers ke paas?');
    expect(o.responseText).toMatch(/teacher/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trial coding class + group vs private compound, no invented free',async()=>{
    const o=await S('trial coding class milti hai kya pehle, group coding classes bhi hain kya ya sirf private coding lessons?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).toMatch(/private/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial/i);
  });
  it('listed trial teacher python quoted',async()=>{
    const o=await ask('trial coding class, qualified coding teachers, Python for kids aur private coding lessons sab bata dein?',CODING_LISTED,{companyName:'CodeKids Academy',businessType:'Kids Coding School'});
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/teachers are qualified/i);
    expect(o.responseText).toMatch(/python/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain113 wagbreeze/saas variants',()=>{
  it('WagBreeze kids coding age, no hammock hijack',async()=>{
    const o=await W('bachon ke liye kids coding classes milti hain kya, coding kis age se shuru hoti hai?');
    expect(o.responseText).toMatch(/coding/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + coding class book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur coding class book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/coding/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS coding school capability, no pricing dump, no install hijack',async()=>{
    const o=await B('coding school ke liye BurFlow bachon ki coding aur robotics classes ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/coding/i);
    expect(o.responseText).toMatch(/robotics/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(/embed snippet|coding zyada nahi ayegi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business coding school + pet store alag knowledge',async()=>{
    const o=await B('coding school aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS game app guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein game ya app banana seekh jayega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).toMatch(/game|app/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS trial coding + group private, no SaaS trial-plan/install dump',async()=>{
    const o=await B('trial coding class aur group vs private coding class ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/group|private/i);
    expect(o.responseText).not.toMatch(/there is no trial|embed snippet/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS install no-coding-skill jawab mehfooz (bare coding hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/kids coding|robotics|scratch/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain113 maths',()=>{
  it('visitor-premise per-lesson maths + make-up honest',async()=>{
    const o=await B('agar coding lesson $45 per lesson ho aur 8 lessons hon to total kitna hoga, aur make-up class us me shamil hai kya?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise term fee maths 2 bachon + sibling honest',async()=>{
    const o=await B('agar coding term fee $360 ho aur 2 bachon ke liye lena ho to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/720/);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(/swimming term fee|tennis ki term fee|horse riding term fee/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-lesson maths',async()=>{
    const o=await S('coding lessons 8 lessons ka total kitna hoga?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-term maths 2 bachon',async()=>{
    const o=await S('coding term fee 2 bachon ka total kitna hoga?');
    expect(o.responseText).toMatch(/720/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar coding lesson $45 per lesson ho aur 8 lessons hon to total kitna hoga, make-up class nahi chahiye?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(/make-up class[^.]*listed nahi/i);
  });
  it('negated sibling guard: maths only, no sibling shape',async()=>{
    const o=await B('agar coding term fee $360 ho aur 2 bachon ke liye lena ho to total kitna hoga, sibling discount nahi chahiye?');
    expect(o.responseText).toMatch(/720/);
    expect(o.responseText).not.toMatch(/sibling discount[^.]*listed nahi/i);
  });
});
describe('brain113 neighbour guards',()=>{
  it('horse riding neighbour par coding shape NAHI',async()=>{
    const o=await B('bachon ke liye kids horse riding lessons milte hain kya, horse riding kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
  });
  it('tennis neighbour par coding shape NAHI',async()=>{
    const o=await B('bachon ke liye junior tennis lessons milte hain kya, tennis kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
  });
  it('gymnastics neighbour par coding shape NAHI',async()=>{
    const o=await B('bachon ke liye gymnastics classes milti hain kya, tumbling kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
  });
  it('dance neighbour par coding shape NAHI',async()=>{
    const o=await B('bachon ke liye ballet classes milti hain kya, dance classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
  });
  it('martial arts neighbour par coding shape NAHI',async()=>{
    const o=await B('bachon ke liye karate classes milti hain kya, martial arts kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
  });
  it('swim neighbour par coding shape NAHI',async()=>{
    const o=await B('bachon ke liye swimming lessons milte hain kya, squad training kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
  });
  it('music neighbour par coding shape NAHI',async()=>{
    const o=await B('bachon ke liye piano lessons milte hain kya, music lessons kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
  });
  it('tutoring neighbour par coding shape NAHI',async()=>{
    const o=await B('bachon ke liye maths tutoring milti hai kya, tutoring kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
  });
  it('dog vest neighbour par coding shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/robotics|scratch|kids coding/i);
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
