import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const SKY=['[Indoor Skydiving] Indoor skydiving A$59 per person.',
 '[Services] Indoor skydiving tunnel services.','[Hours] Indoor skydiving open Monday to Sunday 10am to 10pm.'].join('\n');
const SKY_LISTED=SKY+'\n[Sky services] Indoor skydiving is available at our tunnel. Indoor skydiving prices per person are shown on our price list. Indoor skydiving flight duration is explained on our flights page. Instructor for indoor skydiving is explained on our flights page. Minimum age for indoor skydiving is explained on our safety page. Weight limit for indoor skydiving is explained on our safety page. Clothing and gear requirement for indoor skydiving is explained on our safety page. First-time flyers and no experience are explained on our flights page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for indoor skydiving sessions is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our indoor skydiving tunnel is explained on our accessibility page. Indoor skydiving bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,SKY,{companyName:'Sky Tunnel',businessType:'Indoor Skydiving'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain133 — 2026-12-24 03:53 PKT: indoor
 * skydiving completer, fresh vertical. Skydiving
 * non-test engine par bilkul nahi tip 886760db
 * par, koi handler nahi. Ice skating, axe
 * throwing, escape room, outdoor skydiving, dog
 * vest sirf neighbours. Own-KB line quoted jab
 * listed, warna specific honest + team route;
 * invented price/duration/age/weight/group max/
 * deposit/free/guarantee kabhi nahi. */
describe('brain133 indoor skydiving core',()=>{
  it('indoor skydiving availability compound',async()=>{
    const o=await S('indoor skydiving available hai kya tunnel par, flight milti hai kya?');
    expect(o.responseText).toMatch(/indoor skydiving/i); expect(o.responseText).toMatch(/available|flight/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('indoor skydiving price per person compound, no hammock hijack',async()=>{
    const o=await S('indoor skydiving booking available hai kya, indoor skydiving price kitni hai per person?');
    expect(o.responseText).toMatch(/indoor skydiving/i); expect(o.responseText).toMatch(/per person|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('flight duration honest, duration invent NAHI',async()=>{
    const o=await S('indoor skydiving flight duration kitna hota hai, kitni der fly kar sakte hain?');
    expect(o.responseText).toMatch(/duration|flight/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('instructor included compound',async()=>{
    const o=await S('indoor skydiving mein instructor shamil hota hai kya ya extra charge alag se hai?');
    expect(o.responseText).toMatch(/instructor/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age honest, age invent NAHI',async()=>{
    const o=await S('indoor skydiving ke liye minimum age kya hai bachon ke liye, pakka batao?');
    expect(o.responseText).toMatch(/minimum age/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('weight limit honest, weight invent NAHI',async()=>{
    const o=await S('indoor skydiving ke liye weight limit kitni hai, pakka batao?');
    expect(o.responseText).toMatch(/weight limit/i);
    expect(o.responseText).not.toMatch(/weight limit pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clothing gear compound',async()=>{
    const o=await S('indoor skydiving ke liye clothing aur gear requirement kya hai, kya pehen kar aana hai?');
    expect(o.responseText).toMatch(/clothing/i); expect(o.responseText).toMatch(/gear/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('first-timer no experience compound',async()=>{
    const o=await S('pehli dafa indoor skydiving karni hai, first-time flyer hun koi experience nahi hai, kar sakte hain kya?');
    expect(o.responseText).toMatch(/first-time|experience/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party packages compound',async()=>{
    const o=await S('indoor skydiving par birthday party packages milte hain kya bachon ke liye?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate group packages compound',async()=>{
    const o=await S('indoor skydiving par corporate events aur group packages ho sakte hain kya?');
    expect(o.responseText).toMatch(/corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('booking deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await S('indoor skydiving booking ke liye deposit kitna hai aur cancellation policy kya hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await S('indoor skydiving peak aur off-peak pricing mein farq hota hai kya, weekend rate alag hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size max honest, max invent NAHI',async()=>{
    const o=await S('indoor skydiving session mein maximum group size kitna hota hai, kitne log ek session mein aa sakte hain?');
    expect(o.responseText).toMatch(/group size/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-ins vs booking compound',async()=>{
    const o=await S('indoor skydiving ke liye walk-ins aa sakte hain kya ya pehle booking karni padti hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility spectator honest',async()=>{
    const o=await S('indoor skydiving tunnel par accessibility hai kya, wheelchair access aur spectators dekh sakte hain kya?');
    expect(o.responseText).toMatch(/accessibility|wheelchair|spectator/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('flight booking compound',async()=>{
    const o=await S('indoor skydiving booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed instructor age gear quoted',async()=>{
    const o=await ask('indoor skydiving instructor shamil, minimum age aur gear sab bata dein?',SKY_LISTED,{companyName:'Sky Tunnel',businessType:'Indoor Skydiving'});
    expect(o.responseText).toMatch(/instructor/i); expect(o.responseText).toMatch(/minimum age|gear/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('indoor skydiving birthday party packages, booking deposit aur walk-ins sab bata dein?',SKY_LISTED,{companyName:'Sky Tunnel',businessType:'Indoor Skydiving'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain133 sky terms',()=>{
  it('free flight guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free indoor skydiving flight ki guarantee mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('skydiving guarantee honest, no pricing dump',async()=>{
    const o=await B('indoor skydiving seekhne ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain133 wagbreeze/saas variants',()=>{
  it('WagBreeze sky price + instructor, no hammock/shipping hijack',async()=>{
    const o=await W('indoor skydiving price kitni hai per person aur instructor shamil hai kya?');
    expect(o.responseText).toMatch(/per person|price/i); expect(o.responseText).toMatch(/instructor/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + sky booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur indoor skydiving booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + sky booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur indoor skydiving booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS sky capability, no pricing/privacy dump',async()=>{
    const o=await B('indoor skydiving ke liye BurFlow per person price aur flight duration ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person/i); expect(o.responseText).toMatch(/duration|flight/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business sky + pet store alag knowledge',async()=>{
    const o=await B('indoor skydiving aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS age weight deposit, no widget dump',async()=>{
    const o=await B('indoor skydiving minimum age, weight limit aur booking deposit ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/minimum age/i); expect(o.responseText).toMatch(/weight limit|deposit/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS sky birthday corporate, no pricing dump',async()=>{
    const o=await B('indoor skydiving birthday party packages aur corporate events ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/corporate/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (sky hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/indoor skydiving|weight limit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal sky hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/indoor skydiving|weight limit|instructor/i);
  });
  it('SaaS trial sawal sky hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/indoor skydiving|weight limit|instructor/i);
  });
  it('SaaS privacy sawal sky hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/indoor skydiving|weight limit/i);
  });
  it('SaaS human handoff sawal sky hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/indoor skydiving|weight limit|instructor/i);
  });
  it('WagBreeze hammock shipping sawal sky hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/indoor skydiving|weight limit|instructor/i);
  });
});
describe('brain133 maths',()=>{
  it('visitor-premise per-person maths + instructor honest',async()=>{
    const o=await B('agar indoor skydiving $59 per person ho aur 4 people hon to total kitna hoga, aur instructor us me shamil hai kya?');
    expect(o.responseText).toMatch(/236/); expect(o.responseText).toMatch(/instructor/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-person maths + gear honest',async()=>{
    const o=await B('agar indoor skydiving $45 per person ho aur 3 people hon to total kitna hoga, aur gear shamil hai kya?');
    expect(o.responseText).toMatch(/135/); expect(o.responseText).toMatch(/gear/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await S('indoor skydiving 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/236/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 2 people',async()=>{
    const o=await S('indoor skydiving 2 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/118/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated instructor guard: maths only, no instructor shape',async()=>{
    const o=await B('agar indoor skydiving $59 per person ho aur 4 people hon to total kitna hoga, instructor nahi chahiye?');
    expect(o.responseText).toMatch(/236/);
    expect(o.responseText).not.toMatch(/instructor[^.]*listed nahi/i);
  });
  it('negated gear guard: maths only, no gear shape',async()=>{
    const o=await B('agar indoor skydiving $59 per person ho aur 4 people hon to total kitna hoga, gear nahi chahiye?');
    expect(o.responseText).toMatch(/236/);
    expect(o.responseText).not.toMatch(/gear[^.]*listed nahi/i);
  });
});
describe('brain133 neighbour guards',()=>{
  it('ice skating neighbour par sky shape NAHI',async()=>{
    const o=await B('ice skating session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/weight limit|indoor skydiving/i);
  });
  it('axe throwing neighbour par sky shape NAHI',async()=>{
    const o=await B('axe throwing session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/weight limit|indoor skydiving/i);
  });
  it('escape room neighbour par sky shape NAHI',async()=>{
    const o=await B('escape room booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/weight limit|indoor skydiving/i);
  });
  it('outdoor skydiving neighbour par sky shape NAHI',async()=>{
    const o=await B('outdoor skydiving booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/weight limit/i);
  });
  it('dog vest exchange neighbour par sky shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/weight limit|indoor skydiving/i);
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
