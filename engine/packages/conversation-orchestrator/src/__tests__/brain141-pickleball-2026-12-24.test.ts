import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const PICKLE=['[Pickleball] Pickleball A$15 per person.',
 '[Services] Pickleball services.','[Hours] Pickleball open Monday to Sunday 6am to 10pm.'].join('\n');
const PICKLE_LISTED=PICKLE+'\n[Pickleball services] Pickleball is available at our courts. Pickleball prices per person and per court are shown on our price list. Pickleball court booking duration is explained on our courts page. Paddle hire for pickleball is explained on our courts page. Pickleball balls provided are explained on our courts page. Indoor and outdoor pickleball courts are explained on our courts page. Pickleball lessons and coaching sessions are explained on our lessons page. Food and drinks at pickleball are explained on our menu page. Minimum age for pickleball and kids sessions are explained on our courts page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for pickleball is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our pickleball courts is explained on our accessibility page. Social play and league sessions are explained on our sessions page. Pickleball bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const A=(m:string)=>ask(m,PICKLE,{companyName:'Pickleball Courts',businessType:'Pickleball'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain141 — 2026-12-24: pickleball court
 * completer, fresh vertical. Pickleball non-test
 * engine par bilkul nahi tip 6ae0fec5 par (grep 0),
 * koi handler nahi. Padel, tennis, roller skating,
 * batting cage, dog vest sirf neighbours. Own-KB
 * line quoted jab listed, warna specific honest +
 * team route; invented price/duration/age/group
 * max/deposit/free/guarantee/paddle hire/balls
 * kabhi nahi. */
describe('brain141 pickleball core',()=>{
  it('pickleball availability compound',async()=>{
    const o=await A('pickleball available hai kya, court milta hai kya?');
    expect(o.responseText).toMatch(/pickleball/i); expect(o.responseText).toMatch(/available|court/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('price per person + duration compound',async()=>{
    const o=await W('pickleball court milta hai kya, per person price kitna hai aur court booking kitni der ki hoti hai?');
    expect(o.responseText).toMatch(/per person|per court/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).toMatch(/duration|court/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('court duration honest, duration invent NAHI',async()=>{
    const o=await A('pickleball court duration kitna hota hai, kitni der khel sakte hain?');
    expect(o.responseText).toMatch(/duration|court/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('paddle hire + own paddle compound',async()=>{
    const o=await W('pickleball mein paddle hire shamil hai kya ya alag charges hain, aur apna paddle la sakte hain kya?');
    expect(o.responseText).toMatch(/paddle hire|paddle/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('balls provided compound',async()=>{
    const o=await W('pickleball balls milti hain kya court ke sath, balls provided hain kya ya apni laani padti hain?');
    expect(o.responseText).toMatch(/balls/i);
    expect(o.responseText).not.toMatch(/splash sprinkler/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('indoor outdoor courts compound',async()=>{
    const o=await W('pickleball courts indoor hain kya ya outdoor bhi hain, barish mein khel sakte hain kya?');
    expect(o.responseText).toMatch(/indoor/i); expect(o.responseText).toMatch(/outdoor/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lessons coaching compound',async()=>{
    const o=await W('pickleball lessons ya coach ke sath seekh sakte hain kya, beginners ke liye coaching hai kya?');
    expect(o.responseText).toMatch(/lessons|coaching|coach/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('social play league compound',async()=>{
    const o=await W('pickleball social play sessions hote hain kya, league ya tournament mein hissa le sakte hain kya?');
    expect(o.responseText).toMatch(/social play|league/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('food drinks compound',async()=>{
    const o=await W('pickleball mein khana peena milta hai kya, food aur drinks order kar sakte hain kya?');
    expect(o.responseText).toMatch(/food|drinks/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday corporate group max honest, max invent NAHI',async()=>{
    const o=await W('birthday party ya corporate group ke liye pickleball courts book ho sakte hain kya, zyada se zyada kitne log aa sakte hain?');
    expect(o.responseText).toMatch(/birthday party|corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(/within our corporate group/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-in vs booking compound',async()=>{
    const o=await W('walk-in aa kar pickleball khel sakte hain kya ya pehle booking zaroori hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await W('booking cancel karni ho to deposit wapis milta hai kya, cancellation policy kya hai pickleball ki?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await W('pickleball peak aur off-peak time mein price ka farq hai kya, weekend par mehnga hota hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(/seedha comparison/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age kids honest, age invent NAHI',async()=>{
    const o=await W('bachay pickleball khel sakte hain kya, minimum age kitni hai bachon ke liye?');
    expect(o.responseText).toMatch(/age|bachay|kids/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility spectators honest',async()=>{
    const o=await W('wheelchair accessibility hai kya pickleball courts mein, aur spectators baith sakte hain kya jo nahi khelte?');
    expect(o.responseText).toMatch(/accessibility|wheelchair|spectator/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('free trial guarantee honest',async()=>{
    const o=await W('free trial session ya guarantee milti hai kya pickleball mein, pehle try kar sakte hain kya?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('court booking compound',async()=>{
    const o=await A('pickleball booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed paddle balls lessons food quoted',async()=>{
    const o=await ask('pickleball paddle hire, balls, lessons aur food drinks sab bata dein?',PICKLE_LISTED,{companyName:'Pickleball Courts',businessType:'Pickleball'});
    expect(o.responseText).toMatch(/paddle hire|balls/i); expect(o.responseText).toMatch(/food|lessons/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('pickleball birthday party packages, booking deposit aur walk-ins sab bata dein?',PICKLE_LISTED,{companyName:'Pickleball Courts',businessType:'Pickleball'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain141 pickleball terms',()=>{
  it('free trial guarantee honest, no SaaS trial dump',async()=>{
    const o=await B('free trial ya guarantee mangne wale ko widget kya jawab dega pickleball mein?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/there is no trial|human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('pickleball guarantee honest, no pricing dump',async()=>{
    const o=await B('pickleball ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain141 wagbreeze/saas variants',()=>{
  it('WagBreeze vest exchange + pickleball booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur pickleball booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + pickleball booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur pickleball booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pickleball capability, no business-plan/pricing dump',async()=>{
    const o=await B('pickleball business ke liye BurFlow per person price aur court duration ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person|per court/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(/business plan yahan listed/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business pickleball + pet store alag knowledge',async()=>{
    const o=await B('pickleball courts aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS deposit cancellation capability, policy invent NAHI',async()=>{
    const o=await B('deposit aur cancellation policy ka sawal widget jawab de sakta hai kya pickleball mein, policy invent kiye baghair?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS paddle hire balls capability, no widget dump',async()=>{
    const o=await B('paddle hire included hai ya alag charges, aur balls provided ka sawal widget handle karega kya pickleball ke liye?');
    expect(o.responseText).toMatch(/paddle hire|paddle/i); expect(o.responseText).toMatch(/balls/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pickleball birthday corporate, group max invent NAHI',async()=>{
    const o=await B('birthday party aur corporate group booking ka sawal widget handle karega kya pickleball ke liye, group max invent kiye baghair?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/corporate/i);
    expect(o.responseText).not.toMatch(/corporate\/bulk/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (pickleball hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/pickleball|paddle hire/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal pickleball hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/pickleball|paddle hire/i);
  });
  it('SaaS trial sawal pickleball hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/pickleball|paddle hire/i);
  });
  it('SaaS privacy sawal pickleball hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/pickleball|paddle hire/i);
  });
  it('SaaS human handoff sawal pickleball hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/pickleball|paddle hire/i);
  });
  it('WagBreeze hammock shipping sawal pickleball hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/pickleball|paddle hire/i);
  });
});
describe('brain141 maths',()=>{
  it('visitor-premise per-person maths + paddle hire honest',async()=>{
    const o=await B('agar pickleball $15 per person ho aur 4 log hon to total kitna hoga, aur paddle hire us me shamil hai kya?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/paddle hire|paddle/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-court maths + food honest',async()=>{
    const o=await B('agar pickleball court $40 ka ho aur 2 courts book karein to total kitna hoga, aur food us me shamil hai kya?');
    expect(o.responseText).toMatch(/80/); expect(o.responseText).toMatch(/food/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-person maths + balls honest',async()=>{
    const o=await B('agar pickleball $20 per person ho aur 5 log hon to total kitna hoga, aur balls us me shamil hain kya?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).toMatch(/balls/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await A('pickleball 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 6 people',async()=>{
    const o=await A('pickleball 6 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/90/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated paddle hire guard: maths only, no paddle hire shape',async()=>{
    const o=await B('agar pickleball $15 per person ho aur 4 people hon to total kitna hoga, paddle hire nahi chahiye?');
    expect(o.responseText).toMatch(/60/);
    expect(o.responseText).not.toMatch(/paddle hire[^.]*listed nahi/i);
  });
  it('negated food guard: maths only, no food shape',async()=>{
    const o=await B('agar pickleball $15 per person ho aur 4 people hon to total kitna hoga, food nahi chahiye?');
    expect(o.responseText).toMatch(/60/);
    expect(o.responseText).not.toMatch(/food[^.]*listed nahi/i);
  });
});
describe('brain141 neighbour guards',()=>{
  it('padel neighbour par pickleball shape NAHI',async()=>{
    const o=await B('padel court milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/paddle hire|pickleball/i);
  });
  it('tennis neighbour par pickleball shape NAHI',async()=>{
    const o=await B('tennis court milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/paddle hire|pickleball/i);
  });
  it('roller skating neighbour par pickleball shape NAHI',async()=>{
    const o=await B('roller skating milti hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/paddle hire|pickleball/i);
  });
  it('batting cage neighbour par pickleball shape NAHI',async()=>{
    const o=await B('batting cage milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/paddle hire|pickleball/i);
  });
  it('dog vest exchange neighbour par pickleball shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/paddle hire|pickleball/i);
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
