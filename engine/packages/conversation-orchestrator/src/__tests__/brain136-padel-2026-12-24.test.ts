import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const PADEL=['[Padel] Padel A$15 per person.',
 '[Services] Padel court services.','[Hours] Padel open Monday to Sunday 7am to 10pm.'].join('\n');
const PADEL_LISTED=PADEL+'\n[Padel services] Padel is available at our courts. Padel prices per person and per court per hour are shown on our price list. Padel session duration is explained on our sessions page. Racket rental for padel is explained on our sessions page. Padel balls are explained on our sessions page. Padel coaching and lessons are explained on our coaching page. Beginners and no experience are explained on our sessions page. Padel membership and pay-as-you-go are explained on our membership page. Indoor and outdoor padel courts with floodlights are explained on our courts page. Padel doubles players are explained on our sessions page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for padel sessions is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our padel courts is explained on our accessibility page. Padel bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const A=(m:string)=>ask(m,PADEL,{companyName:'Padel Courts',businessType:'Padel'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain136 — 2026-12-24 05:53 PKT slot: padel
 * court completer, fresh vertical. Padel
 * non-test engine par bilkul nahi tip a28340c1
 * par, koi handler nahi. Archery, ice skating,
 * axe throwing, indoor skydiving, escape room,
 * paddleboard, dog vest sirf neighbours.
 * Own-KB line quoted jab listed, warna specific
 * honest + team route; invented price/duration/
 * age/group max/deposit/free/guarantee/
 * membership terms kabhi nahi. */
describe('brain136 padel core',()=>{
  it('padel availability compound',async()=>{
    const o=await A('padel court available hai kya, session milta hai kya?');
    expect(o.responseText).toMatch(/padel/i); expect(o.responseText).toMatch(/available|session|court/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('padel price per person per court hour compound, no hammock hijack',async()=>{
    const o=await A('padel booking available hai kya, padel price kitni hai per person ya per court per hour?');
    expect(o.responseText).toMatch(/padel/i); expect(o.responseText).toMatch(/per person|per court|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('session duration honest, duration invent NAHI',async()=>{
    const o=await A('padel session duration kitna hota hai, kitni der khel sakte hain?');
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('racket rental compound',async()=>{
    const o=await A('padel mein racket rental shamil hota hai kya ya extra charge alag se hai?');
    expect(o.responseText).toMatch(/racket/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('balls compound',async()=>{
    const o=await A('padel mein balls shamil hoti hain kya ya alag se charges hain?');
    expect(o.responseText).toMatch(/balls/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('coaching lesson compound',async()=>{
    const o=await A('padel coaching ya lesson milta hai kya beginner ke liye?');
    expect(o.responseText).toMatch(/coaching|lesson/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('beginner no experience compound',async()=>{
    const o=await A('pehli dafa padel khelna hai, beginner hun koi experience nahi hai, khel sakte hain kya?');
    expect(o.responseText).toMatch(/beginner|experience/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('membership vs pay-as-you-go honest, terms invent NAHI',async()=>{
    const o=await A('padel membership leni parti hai kya ya pay-as-you-go bhi khel sakte hain?');
    expect(o.responseText).toMatch(/membership/i); expect(o.responseText).toMatch(/pay-as-you-go/i);
    expect(o.responseText).not.toMatch(/membership pakka \$\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await A('padel peak aur off-peak pricing mein farq hota hai kya, weekend rate alag hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('indoor outdoor floodlights compound',async()=>{
    const o=await A('padel court indoor hai ya outdoor, floodlights hain kya raat ko?');
    expect(o.responseText).toMatch(/indoor|outdoor/i); expect(o.responseText).toMatch(/floodlight/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('doubles players compound',async()=>{
    const o=await A('padel doubles mein kitne players khelte hain ek court par?');
    expect(o.responseText).toMatch(/doubles|players/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party packages compound',async()=>{
    const o=await A('padel par birthday party packages milte hain kya?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate group packages compound',async()=>{
    const o=await A('padel par corporate events aur group packages ho sakte hain kya?');
    expect(o.responseText).toMatch(/corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('booking deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await A('padel booking ke liye deposit kitna hai aur cancellation policy kya hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size max honest, max invent NAHI',async()=>{
    const o=await A('padel session mein maximum group size kitna hota hai, kitne log aa sakte hain?');
    expect(o.responseText).toMatch(/group size/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-ins vs booking compound',async()=>{
    const o=await A('padel ke liye walk-ins aa sakte hain kya ya pehle booking karni padti hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility spectator honest',async()=>{
    const o=await A('padel court par accessibility hai kya, wheelchair access aur spectators dekh sakte hain kya?');
    expect(o.responseText).toMatch(/accessibility|wheelchair|spectator/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('court booking compound',async()=>{
    const o=await A('padel booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('paddle spelling court context mein padel shape',async()=>{
    const o=await A('paddle court booking kar sakte hain kya, racket rental bhi milta hai kya?');
    expect(o.responseText).toMatch(/booking/i); expect(o.responseText).toMatch(/racket/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed racket balls coaching quoted',async()=>{
    const o=await ask('padel racket rental, balls aur coaching sab bata dein?',PADEL_LISTED,{companyName:'Padel Courts',businessType:'Padel'});
    expect(o.responseText).toMatch(/racket/i); expect(o.responseText).toMatch(/balls|coaching/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('padel birthday party packages, booking deposit aur walk-ins sab bata dein?',PADEL_LISTED,{companyName:'Padel Courts',businessType:'Padel'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain136 padel terms',()=>{
  it('free trial guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free trial ya padel seekhne ki guarantee mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff|canter|gallop/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('padel guarantee honest, no pricing dump',async()=>{
    const o=await B('padel seekhne ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain136 wagbreeze/saas variants',()=>{
  it('WagBreeze padel price + racket, no hammock/shipping hijack',async()=>{
    const o=await W('padel price kitni hai per person aur racket rental shamil hai kya?');
    expect(o.responseText).toMatch(/per person|price/i); expect(o.responseText).toMatch(/racket/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + padel booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur padel court booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + padel booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur padel court booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS padel capability, no pricing/privacy dump',async()=>{
    const o=await B('padel ke liye BurFlow per person aur per court per hour price ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person|per court/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business padel + pet store alag knowledge',async()=>{
    const o=await B('padel court aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS racket balls deposit, no widget dump',async()=>{
    const o=await B('padel racket rental, balls aur booking deposit ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/racket/i); expect(o.responseText).toMatch(/balls|deposit/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS padel birthday corporate, no pricing dump',async()=>{
    const o=await B('padel birthday party packages aur corporate events ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/corporate/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (padel hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/padel|racket rental/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal padel hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/padel|racket rental/i);
  });
  it('SaaS trial sawal padel hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/padel|racket rental/i);
  });
  it('SaaS privacy sawal padel hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/padel|racket rental/i);
  });
  it('SaaS human handoff sawal padel hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/padel|racket rental/i);
  });
  it('WagBreeze hammock shipping sawal padel hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/padel|racket rental/i);
  });
});
describe('brain136 maths',()=>{
  it('visitor-premise per-person maths + racket honest',async()=>{
    const o=await B('agar padel $15 per person ho aur 4 log hon to total kitna hoga, aur racket rental us me shamil hai kya?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/racket/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-person maths + balls honest',async()=>{
    const o=await B('agar padel $20 per person ho aur 6 log hon to total kitna hoga, aur balls shamil hain kya?');
    expect(o.responseText).toMatch(/120/); expect(o.responseText).toMatch(/balls/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-court-hour maths + balls honest',async()=>{
    const o=await B('agar padel court $40 per court per hour ho aur 2 hours hon to total kitna hoga, aur balls shamil hain kya?');
    expect(o.responseText).toMatch(/80/); expect(o.responseText).toMatch(/balls/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await A('padel 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 2 people',async()=>{
    const o=await A('padel 2 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/30/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated racket guard: maths only, no racket shape',async()=>{
    const o=await B('agar padel $15 per person ho aur 4 people hon to total kitna hoga, racket nahi chahiye?');
    expect(o.responseText).toMatch(/60/);
    expect(o.responseText).not.toMatch(/racket[^.]*listed nahi/i);
  });
  it('negated balls guard: maths only, no balls shape',async()=>{
    const o=await B('agar padel $15 per person ho aur 4 people hon to total kitna hoga, balls nahi chahiye?');
    expect(o.responseText).toMatch(/60/);
    expect(o.responseText).not.toMatch(/balls[^.]*listed nahi/i);
  });
});
describe('brain136 neighbour guards',()=>{
  it('archery neighbour par padel shape NAHI',async()=>{
    const o=await B('archery session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/racket rental|padel/i);
  });
  it('ice skating neighbour par padel shape NAHI',async()=>{
    const o=await B('ice skating session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/racket rental|padel/i);
  });
  it('axe throwing neighbour par padel shape NAHI',async()=>{
    const o=await B('axe throwing session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/racket rental|padel/i);
  });
  it('indoor skydiving neighbour par padel shape NAHI',async()=>{
    const o=await B('indoor skydiving session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/racket rental|padel/i);
  });
  it('escape room neighbour par padel shape NAHI',async()=>{
    const o=await B('escape room booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/racket rental|padel/i);
  });
  it('paddleboard neighbour par padel shape NAHI',async()=>{
    const o=await B('paddleboard booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/racket rental|padel/i);
  });
  it('dog vest exchange neighbour par padel shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/racket rental|padel/i);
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
