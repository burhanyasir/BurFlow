import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const SF=['[Surf lessons] Surf lesson A$80 per person.',
 '[Services] Surf school services.','[Hours] Surf school open Monday to Sunday 7am to 6pm.'].join('\n');
const SF_LISTED=SF+'\n[Surf services] Surf lessons are available at our surf school. Surf lesson prices per person per lesson are shown on our price list. Beginner, intermediate and advanced surf lessons are explained on our lessons page. Private lessons and group lessons are explained on our lessons page. Kids surf lessons and minimum age are explained on our kids page. Surf lesson duration is explained on our lessons page. Board and wetsuit hire included with surf lessons is explained on our equipment page. What to bring to a surf lesson is explained on our preparation page. Swimming ability requirement for surf lessons is explained on our safety page. Weather and wave cancellation and reschedule for surf lessons is explained on our policy page. Beach location and meeting point for surf lessons is explained on our location page. Instructor qualification and instructor ratio are explained on our instructors page. Stand-up paddleboard lessons and paddleboard hire are explained on our SUP page. Surfboard hire only is explained on our hire page. Multi-lesson packages are explained on our packages page. Surf lesson bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,SF,{companyName:'Bondi Surf School',businessType:'Surf School'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain126 — 2026-12-23 21:53 PKT: surf lessons /
 * surf school completer, fresh vertical. Surf
 * lesson/surfing lesson/surf school/surfboard
 * hire/wetsuit hire/learn to surf/stand-up
 * paddle/paddleboard non-test engine par 0 hits
 * tip be95fd4 par. Swimming lessons, scuba,
 * kayaking, fishing charter, beach hotel, gym
 * sirf neighbours. Own-KB line quoted jab
 * listed, warna specific honest + team route;
 * invented price/duration/minimum age/location/
 * instructor ratio/free/guarantee kabhi nahi. */
describe('brain126 surf lessons core',()=>{
  it('surf lesson availability + price per person compound, no hammock hijack',async()=>{
    const o=await S('surf lessons available hain kya, surf lesson price kitni hai per person?');
    expect(o.responseText).toMatch(/surf lesson/i); expect(o.responseText).toMatch(/per person|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('beginner vs intermediate advanced compound',async()=>{
    const o=await S('surf school mein beginner, intermediate aur advanced surf lessons hote hain kya?');
    expect(o.responseText).toMatch(/beginner/i); expect(o.responseText).toMatch(/intermediate|advanced/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('private vs group lesson compound',async()=>{
    const o=await S('surf lesson private lesson bhi hota hai kya aur group lesson bhi?');
    expect(o.responseText).toMatch(/private/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('kids lessons + minimum age honest, age invent NAHI',async()=>{
    const o=await S('kids surf lessons hote hain kya, minimum age kitni hai bachon ke liye?');
    expect(o.responseText).toMatch(/kids|minimum age/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d|bachon ki umar pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lesson duration honest, duration invent NAHI',async()=>{
    const o=await S('surf lesson duration kitna hota hai, kitni dair ka lesson hai?');
    expect(o.responseText).toMatch(/duration/i);
    expect(o.responseText).not.toMatch(/duration pakka \d|\d+ hours? ka lesson pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('board + wetsuit included hire compound',async()=>{
    const o=await S('surf lesson mein board aur wetsuit shamil hai kya, ya board hire alag se hai?');
    expect(o.responseText).toMatch(/board/i); expect(o.responseText).toMatch(/wetsuit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('what to bring compound',async()=>{
    const o=await S('surf lesson ke liye kya bring karna hai, saath kya lana padta hai?');
    expect(o.responseText).toMatch(/bring|lana/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('swimming ability requirement honest',async()=>{
    const o=await S('surf lesson ke liye swimming aana zaroori hai kya, swimming ability requirement kya hai?');
    expect(o.responseText).toMatch(/swimming/i);
    expect(o.responseText).not.toMatch(/swimming pakka zaroori nahi hai|tairna bilkul nahi aana chahiye pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('weather wave cancellation + reschedule honest',async()=>{
    const o=await S('surf lesson weather ya waves ki wajah se cancellation ho jaye to reschedule ho sakta hai kya?');
    expect(o.responseText).toMatch(/weather|wave|cancellation/i); expect(o.responseText).toMatch(/reschedule|cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('beach location meeting point honest, location invent NAHI',async()=>{
    const o=await S('surf lesson kis beach location par hota hai, meeting point kahan hai?');
    expect(o.responseText).toMatch(/beach|meeting point|location/i);
    expect(o.responseText).not.toMatch(/meeting point pakka .* beach par hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('instructor qualification ratio honest, ratio invent NAHI',async()=>{
    const o=await S('surf school instructor qualification kya hai aur instructor ratio kitna hota hai?');
    expect(o.responseText).toMatch(/instructor/i);
    expect(o.responseText).not.toMatch(/ratio pakka \d|1 instructor pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('stand-up paddleboard SUP lessons hire compound',async()=>{
    const o=await S('stand-up paddleboard lessons hote hain kya, paddleboard hire bhi milta hai kya?');
    expect(o.responseText).toMatch(/paddleboard/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('surfboard hire only compound',async()=>{
    const o=await S('sirf surfboard hire kar sakte hain kya, surf lesson liye baghair?');
    expect(o.responseText).toMatch(/surfboard hire/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('multi-lesson package compound',async()=>{
    const o=await S('surf lessons ka multi-lesson package milta hai kya, package price kitni hai?');
    expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('surf lesson booking compound',async()=>{
    const o=await S('surf lesson booking kar sakte hain kya kal ke liye?');
    expect(o.responseText).toMatch(/surf lesson booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed board wetsuit weather quoted',async()=>{
    const o=await ask('surf lesson board, wetsuit aur weather cancellation sab bata dein?',SF_LISTED,{companyName:'Bondi Surf School',businessType:'Surf School'});
    expect(o.responseText).toMatch(/board/i); expect(o.responseText).toMatch(/weather|wetsuit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed kids location instructor quoted',async()=>{
    const o=await ask('surf lesson kids minimum age, meeting point aur instructor ratio sab bata dein?',SF_LISTED,{companyName:'Bondi Surf School',businessType:'Surf School'});
    expect(o.responseText).toMatch(/kids|minimum age/i); expect(o.responseText).toMatch(/meeting point|instructor/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain126 surf terms',()=>{
  it('free lesson guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free surf lesson ya free wetsuit ki guarantee mangne wale surf school visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('standing up guarantee honest, no pricing dump',async()=>{
    const o=await B('surf lesson mein pehli baar standing up ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/standing|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/standing up pakka ho jayega|guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain126 wagbreeze/saas variants',()=>{
  it('WagBreeze surf lesson price + board, no hammock/shipping hijack',async()=>{
    const o=await W('surf lesson price kitni hai per person aur board shamil hai kya?');
    expect(o.responseText).toMatch(/per person|price/i); expect(o.responseText).toMatch(/board/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + surf lesson booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur surf lesson booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/surf lesson booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS surf school capability, no pricing/privacy dump',async()=>{
    const o=await B('surf school ke liye BurFlow per person price aur board hire ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person/i); expect(o.responseText).toMatch(/board/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business surf school + pet store alag knowledge',async()=>{
    const o=await B('surf school aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS kids weather instructor, no widget dump',async()=>{
    const o=await B('surf lesson kids minimum age, weather cancellation aur instructor ratio ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/kids|minimum age/i); expect(o.responseText).toMatch(/weather|instructor/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS SUP package swimming, no pricing dump',async()=>{
    const o=await B('surf school stand-up paddleboard, multi-lesson package aur swimming requirement ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/paddleboard/i); expect(o.responseText).toMatch(/package|swimming/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (surf hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/surf lesson booking|surf lesson price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain126 maths',()=>{
  it('visitor-premise per-person maths + board hire honest',async()=>{
    const o=await B('agar surf lesson $80 per person ho aur 3 people hon to total kitna hoga, aur board hire us me shamil hai kya?');
    expect(o.responseText).toMatch(/240/); expect(o.responseText).toMatch(/board/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-lesson maths + wetsuit honest',async()=>{
    const o=await B('agar surf lesson $60 per lesson ho aur 5 lessons hon to total kitna hoga, aur wetsuit us me shamil hai kya?');
    expect(o.responseText).toMatch(/300/); expect(o.responseText).toMatch(/wetsuit/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 3 people',async()=>{
    const o=await S('surf lesson 3 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/240/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 2 people',async()=>{
    const o=await S('surf lesson 2 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/160/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated board hire guard: maths only, no board shape',async()=>{
    const o=await B('agar surf lesson $80 per person ho aur 3 people hon to total kitna hoga, board hire nahi chahiye?');
    expect(o.responseText).toMatch(/240/);
    expect(o.responseText).not.toMatch(/board[^.]*listed nahi/i);
  });
  it('negated wetsuit guard: maths only, no wetsuit shape',async()=>{
    const o=await B('agar surf lesson $80 per person ho aur 3 people hon to total kitna hoga, wetsuit nahi chahiye?');
    expect(o.responseText).toMatch(/240/);
    expect(o.responseText).not.toMatch(/wetsuit[^.]*listed nahi/i);
  });
});
describe('brain126 neighbour guards',()=>{
  it('swimming lessons neighbour par surf shape NAHI',async()=>{
    const o=await B('swimming lessons booking karni hai, price kitni hai per lesson?');
    expect(o.responseText).not.toMatch(/surf lesson booking|surf lesson price|surfboard hire/i);
  });
  it('scuba diving neighbour par surf shape NAHI',async()=>{
    const o=await B('scuba diving course booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/surf lesson booking|surf lesson price|surfboard hire/i);
  });
  it('kayaking neighbour par surf shape NAHI',async()=>{
    const o=await B('kayaking tour booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/surf lesson booking|surf lesson price|surfboard hire/i);
  });
  it('fishing charter neighbour par surf shape NAHI',async()=>{
    const o=await B('fishing charter booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/surf lesson booking|surf lesson price|surfboard hire/i);
  });
  it('beach hotel neighbour par surf shape NAHI',async()=>{
    const o=await B('beach hotel room booking karni hai, price kitni hai per night?');
    expect(o.responseText).not.toMatch(/surf lesson booking|surf lesson price|surfboard hire/i);
  });
  it('gym neighbour par surf shape NAHI',async()=>{
    const o=await B('gym membership price kitni hai per month?');
    expect(o.responseText).not.toMatch(/surf lesson booking|surf lesson price|surfboard hire/i);
  });
  it('dog vest exchange neighbour par surf shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/surf lesson booking|surf lesson price|surfboard hire/i);
  });
  it('sick-dog vet line mehfooz (cross-vertical merge)',async()=>{
    const o=await W('mera dog beemar hai ulti kar raha hai, aur cooling vest exchange bhi karna hai size galat aa gaya?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/exchange/i);
  });
  it('Brain104 dual-maths mehfooz',async()=>{
    const o=await W('support worker $50 per hour hai 4 hours ka total kitna hoga, aur bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/200/); expect(o.responseText).toMatch(/510/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
