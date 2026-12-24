import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const AX=['[Axe Throwing] Axe throwing A$30 per person.',
 '[Services] Axe throwing venue services.','[Hours] Axe throwing venue open Monday to Sunday 10am to 10pm.'].join('\n');
const AX_LISTED=AX+'\n[Axe services] Axe throwing is available at our venue. Axe throwing prices per person are shown on our price list. Axe throwing session duration is explained on our sessions page. Axe throwing instructor and coach included in the session is explained on our sessions page. Minimum age for axe throwing is explained on our safety page. Closed-toe shoes and clothing requirement for axe throwing is explained on our safety page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for axe throwing lanes is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our axe throwing venue is explained on our accessibility page. Axe throwing session bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,AX,{companyName:'Bullseye Axe Venue',businessType:'Axe Throwing Venue'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain130 — 2026-12-24 01:53 PKT: axe throwing
 * venue completer, fresh vertical. Axe-throwing
 * non-test engine par bilkul nahi tip 1f429685
 * par, koi handler nahi. Rock climbing, go-kart,
 * escape room, dog vest sirf neighbours. Own-KB
 * line quoted jab listed, warna specific honest +
 * team route; invented price/duration/age/group
 * max/deposit/free/guarantee kabhi nahi. */
describe('brain130 axe throwing core',()=>{
  it('axe throwing availability compound',async()=>{
    const o=await S('axe throwing available hai kya venue par, session milta hai kya?');
    expect(o.responseText).toMatch(/axe throwing/i); expect(o.responseText).toMatch(/available|session/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('axe throwing price per person compound, no hammock hijack',async()=>{
    const o=await S('axe throwing session booking available hai kya, axe throwing price kitni hai per person?');
    expect(o.responseText).toMatch(/axe throwing/i); expect(o.responseText).toMatch(/per person|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('session duration honest, duration invent NAHI',async()=>{
    const o=await S('axe throwing session duration kitna hota hai, kitni der throw kar sakte hain?');
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('instructor coach included compound',async()=>{
    const o=await S('axe throwing session mein instructor ya coach shamil hota hai kya ya extra charge alag se hai?');
    expect(o.responseText).toMatch(/instructor|coach/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age honest, age invent NAHI',async()=>{
    const o=await S('axe throwing ke liye minimum age kya hai bachon ke liye, pakka batao?');
    expect(o.responseText).toMatch(/minimum age/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('closed-toe shoes clothing compound',async()=>{
    const o=await S('axe throwing ke liye closed-toe shoes aur clothing requirement kya hai, kya pehen kar aana hai?');
    expect(o.responseText).toMatch(/closed-toe|shoes/i); expect(o.responseText).toMatch(/clothing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party packages compound',async()=>{
    const o=await S('axe throwing venue par birthday party packages milte hain kya bachon ke liye?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate group packages compound',async()=>{
    const o=await S('axe throwing venue par corporate events aur group packages ho sakte hain kya?');
    expect(o.responseText).toMatch(/corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('booking deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await S('axe throwing session booking ke liye deposit kitna hai aur cancellation policy kya hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await S('axe throwing peak aur off-peak pricing mein farq hota hai kya, weekend rate alag hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size max honest, max invent NAHI',async()=>{
    const o=await S('axe throwing lane mein maximum group size kitna hota hai, kitne log ek lane mein aa sakte hain?');
    expect(o.responseText).toMatch(/group size/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-ins vs booking compound',async()=>{
    const o=await S('axe throwing ke liye walk-ins aa sakte hain kya ya pehle booking karni padti hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility honest',async()=>{
    const o=await S('axe throwing venue par accessibility hai kya, wheelchair access milta hai kya?');
    expect(o.responseText).toMatch(/accessibility|wheelchair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('session booking compound',async()=>{
    const o=await S('axe throwing session booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/session booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed instructor age shoes quoted',async()=>{
    const o=await ask('axe throwing instructor coach shamil, minimum age aur closed-toe shoes sab bata dein?',AX_LISTED,{companyName:'Bullseye Axe Venue',businessType:'Axe Throwing Venue'});
    expect(o.responseText).toMatch(/instructor|coach/i); expect(o.responseText).toMatch(/minimum age|closed-toe|shoes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('axe throwing birthday party packages, booking deposit aur walk-ins sab bata dein?',AX_LISTED,{companyName:'Bullseye Axe Venue',businessType:'Axe Throwing Venue'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain130 axe terms',()=>{
  it('free session guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free axe throwing session ki guarantee mangne wale venue visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('bullseye guarantee honest, no pricing dump',async()=>{
    const o=await B('axe throwing mein bullseye ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/bullseye|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/bullseye pakka|guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain130 wagbreeze/saas variants',()=>{
  it('WagBreeze axe price + instructor, no hammock/shipping hijack',async()=>{
    const o=await W('axe throwing price kitni hai per person aur instructor shamil hai kya?');
    expect(o.responseText).toMatch(/per person|price/i); expect(o.responseText).toMatch(/instructor|coach/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + axe session booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur axe throwing session booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/session booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + axe booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur axe throwing session booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS axe venue capability, no pricing/privacy dump',async()=>{
    const o=await B('axe throwing venue ke liye BurFlow per person price aur session duration ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person/i); expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business axe venue + pet store alag knowledge',async()=>{
    const o=await B('axe throwing venue aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS age deposit shoes, no widget dump',async()=>{
    const o=await B('axe throwing minimum age, booking deposit aur closed-toe shoes ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/minimum age/i); expect(o.responseText).toMatch(/deposit|shoes/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS axe birthday corporate, no pricing dump',async()=>{
    const o=await B('axe throwing venue birthday party packages aur corporate events ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/corporate/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (axe hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/session booking|axe throwing price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal axe hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/session booking|instructor|closed-toe/i);
  });
  it('SaaS trial sawal axe hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/session booking|instructor|closed-toe/i);
  });
  it('SaaS privacy sawal axe hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/session booking|instructor|axe throwing/i);
  });
  it('SaaS human handoff sawal axe hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/session booking|instructor|closed-toe/i);
  });
  it('WagBreeze hammock shipping sawal axe hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/session booking|instructor|closed-toe/i);
  });
});
describe('brain130 maths',()=>{
  it('visitor-premise per-person maths + instructor honest',async()=>{
    const o=await B('agar axe throwing $30 per person ho aur 4 people hon to total kitna hoga, aur instructor us me shamil hai kya?');
    expect(o.responseText).toMatch(/120/); expect(o.responseText).toMatch(/instructor|coach/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-person maths + shoes honest',async()=>{
    const o=await B('agar axe throwing $22 per person ho aur 3 people hon to total kitna hoga, aur closed-toe shoes shamil hain kya?');
    expect(o.responseText).toMatch(/66/); expect(o.responseText).toMatch(/shoes/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await S('axe throwing 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/120/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 2 people',async()=>{
    const o=await S('axe throwing 2 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated instructor guard: maths only, no instructor shape',async()=>{
    const o=await B('agar axe throwing $30 per person ho aur 4 people hon to total kitna hoga, instructor nahi chahiye?');
    expect(o.responseText).toMatch(/120/);
    expect(o.responseText).not.toMatch(/instructor[^.]*listed nahi/i);
  });
  it('negated shoes guard: maths only, no shoes shape',async()=>{
    const o=await B('agar axe throwing $30 per person ho aur 4 people hon to total kitna hoga, shoes nahi chahiye?');
    expect(o.responseText).toMatch(/120/);
    expect(o.responseText).not.toMatch(/shoes[^.]*listed nahi/i);
  });
});
describe('brain130 neighbour guards',()=>{
  it('rock climbing neighbour par axe shape NAHI',async()=>{
    const o=await B('rock climbing session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/instructor|closed-toe|bullseye/i);
  });
  it('go kart neighbour par axe shape NAHI',async()=>{
    const o=await B('go kart race booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/instructor|closed-toe|bullseye/i);
  });
  it('escape room neighbour par axe shape NAHI',async()=>{
    const o=await B('escape room booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/instructor|closed-toe|bullseye/i);
  });
  it('dog vest exchange neighbour par axe shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/instructor|closed-toe|bullseye/i);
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
