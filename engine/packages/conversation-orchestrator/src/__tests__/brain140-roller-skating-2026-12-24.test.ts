import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const ROLLER=['[Roller skating] Roller skating A$20 per person.',
 '[Services] Roller skating services.','[Hours] Roller skating open Monday to Sunday 10am to 11pm.'].join('\n');
const ROLLER_LISTED=ROLLER+'\n[Roller skating services] Roller skating is available at our rink. Roller skating prices per person and per session are shown on our price list. Roller skating session duration is explained on our sessions page. Skate hire for roller skating is explained on our sessions page. Protective gear for roller skating is explained on our sessions page. Roller skating lessons and instructor sessions are explained on our lessons page. Food and drinks at roller skating are explained on our menu page. Minimum age for roller skating and skating aids are explained on our sessions page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for roller skating is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our roller skating rink is explained on our accessibility page. Roller skating bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const A=(m:string)=>ask(m,ROLLER,{companyName:'Roller Skating Rink',businessType:'Roller skating'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain140 — 2026-12-24: roller skating rink /
 * roller disco completer, fresh vertical. Roller
 * skating non-test engine par bilkul nahi tip
 * baa2833f par, koi handler nahi (sirf ice-skating
 * gate-out). Ice skating, karaoke, padel, batting
 * cage, dog vest sirf neighbours. Own-KB line
 * quoted jab listed, warna specific honest +
 * team route; invented price/duration/age/group
 * max/deposit/free/guarantee/skate hire/gear
 * kabhi nahi. */
describe('brain140 roller skating core',()=>{
  it('roller skating availability compound',async()=>{
    const o=await A('roller skating available hai kya, session milta hai kya?');
    expect(o.responseText).toMatch(/roller skating/i); expect(o.responseText).toMatch(/available|session|rink/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('price per person + duration compound, no pet hair roller hijack',async()=>{
    const o=await W('roller skating rink milta hai kya, per person price kitna hai aur session kitni der ka hota hai?');
    expect(o.responseText).toMatch(/per person|per session/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/pet hair remover/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('session duration honest, duration invent NAHI',async()=>{
    const o=await A('roller skating session duration kitna hota hai, kitni der skating kar sakte hain?');
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('skate hire + own skates compound',async()=>{
    const o=await W('roller skating mein skate hire shamil hai kya ya alag charges hain, aur apne skates la sakte hain kya?');
    expect(o.responseText).toMatch(/skate hire|skates/i);
    expect(o.responseText).not.toMatch(/pet hair remover/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('protective gear helmet knee pads wrist guards compound',async()=>{
    const o=await W('roller skating mein helmet, knee pads aur wrist guards milte hain kya, protective gear shamil hai kya?');
    expect(o.responseText).toMatch(/helmet|protective gear/i);
    expect(o.responseText).toMatch(/knee pads|wrist guards|protective/i);
    expect(o.responseText).not.toMatch(/splash sprinkler/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lessons instructor compound',async()=>{
    const o=await W('roller skating lessons ya instructor ke sath seekh sakte hain kya, beginners ke liye class hai kya?');
    expect(o.responseText).toMatch(/lessons|instructor/i);
    expect(o.responseText).not.toMatch(/pet hair remover/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('food drinks compound',async()=>{
    const o=await W('roller skating mein khana peena milta hai kya, food aur drinks order kar sakte hain kya?');
    expect(o.responseText).toMatch(/food|drinks/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday corporate group max honest, no corporate-group dump, max invent NAHI',async()=>{
    const o=await W('birthday party ya corporate group ke liye roller disco book ho sakta hai kya, zyada se zyada kitne log aa sakte hain?');
    expect(o.responseText).toMatch(/birthday party|corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(/within our corporate group|pet hair remover/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-in vs booking compound',async()=>{
    const o=await W('walk-in aa kar roller skating kar sakte hain kya ya pehle booking zaroori hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(/pet hair remover/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await W('booking cancel karni ho to deposit wapis milta hai kya, cancellation policy kya hai roller skating ki?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest, no comparison price dump',async()=>{
    const o=await W('roller skating peak aur off-peak time mein price ka farq hai kya, weekend par mehnga hota hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(/seedha comparison|pet hair remover/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age kids skating aids honest, age invent NAHI',async()=>{
    const o=await W('bachay roller skating kar sakte hain kya, minimum age kitni hai aur skating aids milte hain kya bachon ke liye?');
    expect(o.responseText).toMatch(/age|bachay|kids/i); expect(o.responseText).toMatch(/skating aids|aids/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d|pet hair remover/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility spectators honest',async()=>{
    const o=await W('wheelchair accessibility hai kya roller skating rink mein, aur spectators baith sakte hain kya jo skating nahi karte?');
    expect(o.responseText).toMatch(/accessibility|wheelchair|spectator/i);
    expect(o.responseText).not.toMatch(/pet hair remover/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('free trial guarantee honest',async()=>{
    const o=await W('free trial session ya guarantee milti hai kya roller skating mein, pehle try kar sakte hain kya?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/pet hair remover/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rink booking compound',async()=>{
    const o=await A('roller skating booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed skate hire gear lessons food quoted',async()=>{
    const o=await ask('roller skating skate hire, protective gear, lessons aur food drinks sab bata dein?',ROLLER_LISTED,{companyName:'Roller Skating Rink',businessType:'Roller skating'});
    expect(o.responseText).toMatch(/skate hire|protective gear/i); expect(o.responseText).toMatch(/food|lessons/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('roller skating birthday party packages, booking deposit aur walk-ins sab bata dein?',ROLLER_LISTED,{companyName:'Roller Skating Rink',businessType:'Roller skating'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain140 roller skating terms',()=>{
  it('free trial guarantee honest, no SaaS trial dump',async()=>{
    const o=await B('free trial ya guarantee mangne wale ko widget kya jawab dega roller skating mein?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/there is no trial|human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('roller skating guarantee honest, no pricing dump',async()=>{
    const o=await B('roller skating ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain140 wagbreeze/saas variants',()=>{
  it('WagBreeze vest exchange + roller skating booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur roller skating booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + roller skating booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur roller skating booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS roller skating capability, no business-plan/pricing dump',async()=>{
    const o=await B('roller skating business ke liye BurFlow per person price aur session duration ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person|per session/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(/business plan yahan listed/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business roller skating + pet store alag knowledge',async()=>{
    const o=await B('roller skating rink aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS deposit cancellation capability, policy invent NAHI',async()=>{
    const o=await B('deposit aur cancellation policy ka sawal widget jawab de sakta hai kya roller skating mein, policy invent kiye baghair?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS skate hire gear capability, no widget dump',async()=>{
    const o=await B('skate hire included hai ya alag charges, aur protective gear ka sawal widget handle karega kya roller skating ke liye?');
    expect(o.responseText).toMatch(/skate hire|skates/i); expect(o.responseText).toMatch(/protective gear|helmet/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS roller disco birthday corporate, group max invent NAHI',async()=>{
    const o=await B('birthday party aur corporate group booking ka sawal widget handle karega kya roller disco ke liye, group max invent kiye baghair?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/corporate/i);
    expect(o.responseText).not.toMatch(/corporate\/bulk/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (roller skating hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/roller skating|skate hire/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal roller skating hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/roller skating|skate hire/i);
  });
  it('SaaS trial sawal roller skating hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/roller skating|skate hire/i);
  });
  it('SaaS privacy sawal roller skating hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/roller skating|skate hire/i);
  });
  it('SaaS human handoff sawal roller skating hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/roller skating|skate hire/i);
  });
  it('WagBreeze hammock shipping sawal roller skating hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/roller skating|skate hire/i);
  });
});
describe('brain140 maths',()=>{
  it('visitor-premise per-person maths + skate hire honest',async()=>{
    const o=await B('agar roller skating $20 per person ho aur 5 log hon to total kitna hoga, aur skate hire us me shamil hai kya?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).toMatch(/skate hire|skates/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-session maths + food honest',async()=>{
    const o=await B('agar roller skating session $30 ka ho aur 2 sessions book karein to total kitna hoga, aur food us me shamil hai kya?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/food/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-person maths + protective gear honest',async()=>{
    const o=await B('agar roller skating $25 per person ho aur 4 log hon to total kitna hoga, aur protective gear us me shamil hai kya?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).toMatch(/protective gear|helmet/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 5 people',async()=>{
    const o=await A('roller skating 5 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 3 people',async()=>{
    const o=await A('roller skating 3 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated skate hire guard: maths only, no skate hire shape',async()=>{
    const o=await B('agar roller skating $20 per person ho aur 5 people hon to total kitna hoga, skate hire nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/skate hire[^.]*listed nahi/i);
  });
  it('negated helmet guard: maths only, no gear shape',async()=>{
    const o=await B('agar roller skating $20 per person ho aur 5 people hon to total kitna hoga, helmet nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/protective gear[^.]*listed nahi/i);
  });
  it('negated food guard: maths only, no food shape',async()=>{
    const o=await B('agar roller skating $20 per person ho aur 5 people hon to total kitna hoga, food nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/food[^.]*listed nahi/i);
  });
});
describe('brain140 neighbour guards',()=>{
  it('ice skating neighbour par roller skating shape NAHI',async()=>{
    const o=await B('ice skating milti hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/skate hire|roller skating/i);
  });
  it('karaoke neighbour par roller skating shape NAHI',async()=>{
    const o=await B('karaoke room milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/skate hire|roller skating/i);
  });
  it('padel neighbour par roller skating shape NAHI',async()=>{
    const o=await B('padel court milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/skate hire|roller skating/i);
  });
  it('batting cage neighbour par roller skating shape NAHI',async()=>{
    const o=await B('batting cage milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/skate hire|roller skating/i);
  });
  it('dog vest exchange neighbour par roller skating shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/skate hire|roller skating/i);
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
