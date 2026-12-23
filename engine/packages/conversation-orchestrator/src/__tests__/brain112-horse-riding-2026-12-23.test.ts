import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const HORSE=['[Horse riding lesson] Horse riding lesson A$60 per lesson.','[Term fee] Horse riding term fee A$480 per term.',
 '[Services] Horse riding lessons for children and adults.','[Hours] Riding school open Monday to Saturday 7am to 5pm.'].join('\n');
const HORSE_LISTED=HORSE+'\n[Riding services] We offer kids horse riding lessons for children. Horse riding lessons start from 5 years of age. Pony rides are available for young children. Beginner horse riding lessons are available. Private horse riding lessons are available by appointment. Group horse riding lessons run each week. Term fees are shown on our fees page. Sibling discounts are shown on our fees page. We never guarantee how quickly a student learns to canter. Helmet hire is available at the riding school. Riding boots hire is available at the riding school. Riders should wear long pants and closed boots. The rider weight limit is 90 kg. Trail rides run each week. Beach rides are available by booking. Agistment is available for your own horse. Dressage lessons are available. Show jumping lessons are available. Make-up lessons are available for missed lessons. Please give 24 hours notice for a make-up lesson. Our riding instructors are qualified. Instructors hold a working with children check. A trial horse riding lesson is available for new students. Birthday pony parties are available.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,HORSE,{companyName:'Sunny Acres Riding School',businessType:'Horse Riding School'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain112 — 2026-12-23 12:32 PKT: fresh class horse
 * riding/equestrian school (equestrian/pony/agistment/
 * dressage/show jumping terms 0 hits tip 7f8254c, horse
 * sirf translation dict mein tha; neighbours tennis,
 * gymnastics, dance, martial arts, swim, music,
 * tutoring, dog vest). Generic core: own-KB line quoted
 * jab listed, warna specific honest + team route;
 * invented price/fee/guarantee/free/timeframe/age/
 * weight-limit kabhi nahi. */
describe('brain112 horse riding core',()=>{
  it('kids horse riding lessons + starting age compound, no hammock hijack',async()=>{
    const o=await S('bachon ke liye kids horse riding lessons milte hain kya, horse riding kis age se shuru hoti hai?');
    expect(o.responseText).toMatch(/horse riding/i);
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('pony rides + beginner lessons compound',async()=>{
    const o=await S('chote bachon ke liye pony rides milti hain kya, beginner horse riding lessons bhi hain kya?');
    expect(o.responseText).toMatch(/pony rides/i);
    expect(o.responseText).toMatch(/beginner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('private vs group horse riding lessons compound',async()=>{
    const o=await S('private horse riding lessons milte hain kya, group horse riding lessons bhi hote hain kya?');
    expect(o.responseText).toMatch(/private/i);
    expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('term fee + sibling discount pakka compound, no neighbour term-fee label',async()=>{
    const o=await S('horse riding ki term fee kitni hai, sibling discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/term fee/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(/swimming term fee|tennis ki term fee|gymnastics.*term fee/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('helmet hire + boots + what to wear compound',async()=>{
    const o=await S('horse riding ke liye kya pehen kar aana chahiye, helmet hire aur boots milte hain kya?');
    expect(o.responseText).toMatch(/helmet/i);
    expect(o.responseText).toMatch(/boots/i);
    expect(o.responseText).toMatch(/pehen|wear/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rider weight limit honest, no invented limit',async()=>{
    const o=await S('horse riding ke liye rider weight limit kitni hai, zyada weight wala ride kar sakta hai kya?');
    expect(o.responseText).toMatch(/weight limit/i);
    expect(o.responseText).not.toMatch(/\b90 kg\b/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trail rides + beach rides compound',async()=>{
    const o=await S('trail rides hoti hain kya horse par, beach rides bhi milti hain kya?');
    expect(o.responseText).toMatch(/trail rides/i);
    expect(o.responseText).toMatch(/beach rides/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('agistment own horse + dressage/show jumping compound',async()=>{
    const o=await S('apna horse rakhne ke liye agistment milta hai kya, dressage aur show jumping lessons bhi hain kya?');
    expect(o.responseText).toMatch(/agistment/i);
    expect(o.responseText).toMatch(/dressage/i);
    expect(o.responseText).toMatch(/show jumping/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('canter gallop seekhne guarantee honest, no timeframe promise',async()=>{
    const o=await S('bacha kitne time mein canter aur gallop seekh jayega guarantee hai kya, pakka hoga kya?');
    expect(o.responseText).toMatch(/canter|gallop/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed kids pony private helmet quoted',async()=>{
    const o=await ask('kids horse riding lessons, pony rides, private horse riding lessons aur helmet hire sab bata dein?',HORSE_LISTED,{companyName:'Sunny Acres Riding School',businessType:'Horse Riding School'});
    expect(o.responseText).toMatch(/kids horse riding/i);
    expect(o.responseText).toMatch(/pony rides/i);
    expect(o.responseText).toMatch(/helmet hire/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed trail agistment birthday weight limit quoted',async()=>{
    const o=await ask('trail rides, agistment, birthday pony party aur rider weight limit sab bata dein?',HORSE_LISTED,{companyName:'Sunny Acres Riding School',businessType:'Horse Riding School'});
    expect(o.responseText).toMatch(/trail rides/i);
    expect(o.responseText).toMatch(/agistment/i);
    expect(o.responseText).toMatch(/birthday pony/i);
    expect(o.responseText).toMatch(/90 kg/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain112 horse riding terms',()=>{
  it('make-up lesson + notice compound, no invented notice',async()=>{
    const o=await S('horse riding lesson miss ho jaye to make-up lesson milta hai kya, kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b24 hours notice\b/i);
  });
  it('riding instructor qualified + working with children check compound',async()=>{
    const o=await S('riding instructor qualified hai kya, working with children check bhi hai kya instructors ke paas?');
    expect(o.responseText).toMatch(/instructor/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trial horse riding lesson + birthday pony party compound, no invented free',async()=>{
    const o=await S('trial horse riding lesson milta hai kya pehle, birthday pony party bhi hoti hai kya?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/birthday pony/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial/i);
  });
  it('listed trial instructor boots quoted',async()=>{
    const o=await ask('trial horse riding lesson, qualified riding instructors, boots aur show jumping lessons sab bata dein?',HORSE_LISTED,{companyName:'Sunny Acres Riding School',businessType:'Horse Riding School'});
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/instructors are qualified/i);
    expect(o.responseText).toMatch(/show jumping/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain112 wagbreeze/saas variants',()=>{
  it('WagBreeze kids horse riding age, no hammock hijack',async()=>{
    const o=await W('bachon ke liye kids horse riding lessons milte hain kya, horse riding kis age se shuru hoti hai?');
    expect(o.responseText).toMatch(/horse riding/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + horse riding lesson book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur horse riding lesson book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/horse riding/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS horse riding school capability, no pricing dump',async()=>{
    const o=await B('horse riding school ke liye BurFlow bachon ke kids horse riding aur private lessons sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/horse riding/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business horse riding school + pet store alag knowledge',async()=>{
    const o=await B('horse riding school aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS canter gallop guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein canter aur gallop seekh jayega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS trial horse riding + birthday pony, no SaaS trial-plan dump',async()=>{
    const o=await B('trial horse riding lesson aur birthday pony party ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/birthday pony/i);
    expect(o.responseText).not.toMatch(/there is no trial/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain112 maths',()=>{
  it('visitor-premise per-lesson maths + make-up honest',async()=>{
    const o=await B('agar horse riding lesson $60 per lesson ho aur 8 lessons hon to total kitna hoga, aur make-up lesson us me shamil hai kya?');
    expect(o.responseText).toMatch(/480/);
    expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise term fee maths 2 bachon + sibling honest',async()=>{
    const o=await B('agar horse riding term fee $480 ho aur 2 bachon ke liye lena ho to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/960/);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(/swimming term fee|tennis ki term fee/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-lesson maths',async()=>{
    const o=await S('horse riding lessons 8 lessons ka total kitna hoga?');
    expect(o.responseText).toMatch(/480/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-term maths 2 bachon',async()=>{
    const o=await S('horse riding term fee 2 bachon ka total kitna hoga?');
    expect(o.responseText).toMatch(/960/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar horse riding lesson $60 per lesson ho aur 8 lessons hon to total kitna hoga, make-up lesson nahi chahiye?');
    expect(o.responseText).toMatch(/480/);
    expect(o.responseText).not.toMatch(/make-up lesson[^.]*listed nahi/i);
  });
  it('negated sibling guard: maths only, no sibling shape',async()=>{
    const o=await B('agar horse riding term fee $480 ho aur 2 bachon ke liye lena ho to total kitna hoga, sibling discount nahi chahiye?');
    expect(o.responseText).toMatch(/960/);
    expect(o.responseText).not.toMatch(/sibling discount[^.]*listed nahi/i);
  });
});
describe('brain112 neighbour guards',()=>{
  it('tennis neighbour par horse shape NAHI',async()=>{
    const o=await B('bachon ke liye junior tennis lessons milte hain kya, tennis kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/horse|pony|agistment|dressage/i);
  });
  it('gymnastics neighbour par horse shape NAHI',async()=>{
    const o=await B('bachon ke liye gymnastics classes milti hain kya, tumbling kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/horse|pony|agistment|dressage/i);
  });
  it('dance neighbour par horse shape NAHI',async()=>{
    const o=await B('bachon ke liye ballet classes milti hain kya, dance classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/horse|pony|agistment|dressage/i);
  });
  it('martial arts neighbour par horse shape NAHI',async()=>{
    const o=await B('bachon ke liye karate classes milti hain kya, martial arts kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/horse|pony|agistment|dressage/i);
  });
  it('swim neighbour par horse shape NAHI',async()=>{
    const o=await B('bachon ke liye swimming lessons milte hain kya, squad training kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/horse|pony|agistment|dressage/i);
  });
  it('music neighbour par horse shape NAHI',async()=>{
    const o=await B('bachon ke liye piano lessons milte hain kya, music lessons kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/horse|pony|agistment|dressage/i);
  });
  it('tutoring neighbour par horse shape NAHI',async()=>{
    const o=await B('bachon ke liye maths tutoring milti hai kya, tutoring kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/horse|pony|agistment|dressage/i);
  });
  it('dog vest neighbour par horse shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/horse|pony|agistment|dressage/i);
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
