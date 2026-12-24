import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const ICE=['[Ice Skating] Ice skating A$25 per person.',
 '[Services] Ice skating rink services.','[Hours] Ice skating rink open Monday to Sunday 10am to 10pm.'].join('\n');
const ICE_LISTED=ICE+'\n[Ice services] Ice skating is available at our rink. Ice skating prices per person are shown on our price list. Ice skating session duration is explained on our sessions page. Skate hire for ice skating is explained on our price list. Minimum age for ice skating is explained on our safety page. Gloves and clothing requirement for ice skating is explained on our safety page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for ice skating sessions is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our ice skating rink is explained on our accessibility page. Ice skating lessons and instructor sessions are explained on our lessons page. Kids skating aids are explained on our safety page. Ice skating session bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,ICE,{companyName:'Glacier Ice Rink',businessType:'Ice Skating Rink'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain131 — 2026-12-24 02:53 PKT: ice skating
 * rink completer, fresh vertical. Ice skating
 * non-test engine par bilkul nahi tip 91c725dc
 * par, koi handler nahi. Axe throwing, rock
 * climbing, escape room, roller skating, dog
 * vest sirf neighbours. Own-KB line quoted jab
 * listed, warna specific honest + team route;
 * invented price/duration/age/group max/deposit/
 * free/guarantee kabhi nahi. */
describe('brain131 ice skating core',()=>{
  it('ice skating availability compound',async()=>{
    const o=await S('ice skating available hai kya rink par, session milta hai kya?');
    expect(o.responseText).toMatch(/ice skating/i); expect(o.responseText).toMatch(/available|session/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('ice skating price per person compound, no hammock hijack',async()=>{
    const o=await S('ice skating session booking available hai kya, ice skating price kitni hai per person?');
    expect(o.responseText).toMatch(/ice skating/i); expect(o.responseText).toMatch(/per person|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('session duration honest, duration invent NAHI',async()=>{
    const o=await S('ice skating session duration kitna hota hai, kitni der skate kar sakte hain?');
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('skate hire included compound',async()=>{
    const o=await S('ice skating mein skate hire shamil hota hai kya ya extra charge alag se hai?');
    expect(o.responseText).toMatch(/skate hire/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age honest, age invent NAHI',async()=>{
    const o=await S('ice skating ke liye minimum age kya hai bachon ke liye, pakka batao?');
    expect(o.responseText).toMatch(/minimum age/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gloves clothing compound',async()=>{
    const o=await S('ice skating ke liye gloves aur clothing requirement kya hai, kya pehen kar aana hai?');
    expect(o.responseText).toMatch(/gloves/i); expect(o.responseText).toMatch(/clothing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party packages compound',async()=>{
    const o=await S('ice skating rink par birthday party packages milte hain kya bachon ke liye?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate group packages compound',async()=>{
    const o=await S('ice skating rink par corporate events aur group packages ho sakte hain kya?');
    expect(o.responseText).toMatch(/corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('booking deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await S('ice skating session booking ke liye deposit kitna hai aur cancellation policy kya hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await S('ice skating peak aur off-peak pricing mein farq hota hai kya, weekend rate alag hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size max honest, max invent NAHI',async()=>{
    const o=await S('ice skating session mein maximum group size kitna hota hai, kitne log ek session mein aa sakte hain?');
    expect(o.responseText).toMatch(/group size/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-ins vs booking compound',async()=>{
    const o=await S('ice skating ke liye walk-ins aa sakte hain kya ya pehle booking karni padti hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility spectator honest',async()=>{
    const o=await S('ice skating rink par accessibility hai kya, wheelchair access aur spectators dekh sakte hain kya?');
    expect(o.responseText).toMatch(/accessibility|wheelchair|spectator/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('session booking compound',async()=>{
    const o=await S('ice skating session booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/session booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lessons instructor compound',async()=>{
    const o=await S('ice skating lessons milti hain kya, instructor ke sath seekh sakte hain kya?');
    expect(o.responseText).toMatch(/lessons|instructor/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('kids skating aids compound',async()=>{
    const o=await S('bachon ke liye ice skating aids ya support frame milta hai kya rink par?');
    expect(o.responseText).toMatch(/skating aids|support frame|kids/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed skate hire age gloves quoted',async()=>{
    const o=await ask('ice skating skate hire shamil, minimum age aur gloves sab bata dein?',ICE_LISTED,{companyName:'Glacier Ice Rink',businessType:'Ice Skating Rink'});
    expect(o.responseText).toMatch(/skate hire/i); expect(o.responseText).toMatch(/minimum age|gloves/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('ice skating birthday party packages, booking deposit aur walk-ins sab bata dein?',ICE_LISTED,{companyName:'Glacier Ice Rink',businessType:'Ice Skating Rink'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain131 ice terms',()=>{
  it('free session guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free ice skating session ki guarantee mangne wale rink visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('skating guarantee honest, no pricing dump',async()=>{
    const o=await B('ice skating seekhne ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain131 wagbreeze/saas variants',()=>{
  it('WagBreeze ice price + skate hire, no hammock/shipping hijack',async()=>{
    const o=await W('ice skating price kitni hai per person aur skate hire shamil hai kya?');
    expect(o.responseText).toMatch(/per person|price/i); expect(o.responseText).toMatch(/skate hire/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + ice session booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur ice skating session booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/session booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + ice booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur ice skating session booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS ice rink capability, no pricing/privacy dump',async()=>{
    const o=await B('ice skating rink ke liye BurFlow per person price aur skate hire ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person/i); expect(o.responseText).toMatch(/skate hire/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business ice rink + pet store alag knowledge',async()=>{
    const o=await B('ice skating rink aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS age deposit gloves, no widget dump',async()=>{
    const o=await B('ice skating minimum age, booking deposit aur gloves ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/minimum age/i); expect(o.responseText).toMatch(/deposit|gloves/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS ice birthday corporate, no pricing dump',async()=>{
    const o=await B('ice skating rink birthday party packages aur corporate events ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/corporate/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (ice hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/session booking|ice skating price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal ice hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/session booking|skate hire|gloves/i);
  });
  it('SaaS trial sawal ice hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/session booking|skate hire|gloves/i);
  });
  it('SaaS privacy sawal ice hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/session booking|skate hire|ice skating/i);
  });
  it('SaaS human handoff sawal ice hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/session booking|skate hire|gloves/i);
  });
  it('WagBreeze hammock shipping sawal ice hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/session booking|skate hire|gloves/i);
  });
});
describe('brain131 maths',()=>{
  it('visitor-premise per-person maths + skate hire honest',async()=>{
    const o=await B('agar ice skating $25 per person ho aur 4 people hon to total kitna hoga, aur skate hire us me shamil hai kya?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).toMatch(/skate hire/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-person maths + lessons honest',async()=>{
    const o=await B('agar ice skating $18 per person ho aur 3 people hon to total kitna hoga, aur lessons shamil hain kya?');
    expect(o.responseText).toMatch(/54/); expect(o.responseText).toMatch(/lessons|instructor/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await S('ice skating 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 2 people',async()=>{
    const o=await S('ice skating 2 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/50/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated skate hire guard: maths only, no hire shape',async()=>{
    const o=await B('agar ice skating $25 per person ho aur 4 people hon to total kitna hoga, skate hire nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/skate hire[^.]*listed nahi/i);
  });
  it('negated lessons guard: maths only, no lessons shape',async()=>{
    const o=await B('agar ice skating $25 per person ho aur 4 people hon to total kitna hoga, lessons nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/lessons[^.]*listed nahi/i);
  });
});
describe('brain131 neighbour guards',()=>{
  it('axe throwing neighbour par ice shape NAHI',async()=>{
    const o=await B('axe throwing session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/skate hire|gloves|skating aids/i);
  });
  it('rock climbing neighbour par ice shape NAHI',async()=>{
    const o=await B('rock climbing session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/skate hire|gloves|skating aids/i);
  });
  it('escape room neighbour par ice shape NAHI',async()=>{
    const o=await B('escape room booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/skate hire|gloves|skating aids/i);
  });
  it('roller skating neighbour par ice shape NAHI',async()=>{
    const o=await B('roller skating session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/skate hire|gloves|skating aids/i);
  });
  it('dog vest exchange neighbour par ice shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/skate hire|gloves|skating aids/i);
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
