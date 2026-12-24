import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const GK=['[Go Karting] Go karting A$30 per person.',
 '[Services] Adventure venue services.','[Hours] Adventure venue open Monday to Sunday 9am to 10pm.'].join('\n');
const GK_LISTED=GK+'\n[Adventure services] Go karting and paintball are available at our adventure venue. Go kart race prices per person and per race are shown on our price list. Go kart race laps and race duration are explained on our karting page. Paintball session price per person is shown on our price list. Paintballs included or extra paintballs charge is explained on our paintball page. Minimum age and height limits for go karting and paintball are explained on our safety page. Safety gear, helmet and overalls included with go karting and paintball are explained on our safety page. Licence requirement for go kart driving is explained on our karting page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for go kart races and paintball sessions is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our adventure venue is explained on our accessibility page. Wet weather policy for go karting and paintball is explained on our booking page. Clothing and closed shoes requirement is explained on our safety page. Go kart race bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,GK,{companyName:'Apex Adventure Venue',businessType:'Adventure Venue'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain128 — 2026-12-23 23:53 PKT: go-karting /
 * paintball adventure venue completer, fresh
 * vertical. Go-kart/paintball non-test engine par
 * bilkul nahi tip 28ad8b8d par, koi handler nahi;
 * trampoline sirf gymnastics training hai, include
 * NAHI. Bowling/laser tag/mini golf, escape room,
 * surf lessons, car rental/driving licence, dog
 * vest sirf neighbours. Own-KB line quoted jab
 * listed, warna specific honest + team route;
 * invented price/laps/duration/age/height/group
 * max/deposit/free/guarantee/licence kabhi nahi. */
describe('brain128 go kart paintball core',()=>{
  it('go karting availability compound',async()=>{
    const o=await S('go karting available hai kya venue par, paintball bhi hai kya?');
    expect(o.responseText).toMatch(/go kart/i); expect(o.responseText).toMatch(/paintball|available/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('go kart race price per person compound, no hammock hijack',async()=>{
    const o=await S('go kart race booking available hai kya, go kart race price kitni hai per person?');
    expect(o.responseText).toMatch(/go kart/i); expect(o.responseText).toMatch(/per person|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('go kart price per race compound',async()=>{
    const o=await S('go kart price per race kitni hai, ek race ka rate kya hai?');
    expect(o.responseText).toMatch(/per race|price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('go kart laps duration honest, laps/duration invent NAHI',async()=>{
    const o=await S('go kart race mein kitne laps hote hain aur race duration kitna hota hai?');
    expect(o.responseText).toMatch(/laps/i); expect(o.responseText).toMatch(/duration/i);
    expect(o.responseText).not.toMatch(/laps pakka \d|duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('paintball session price compound',async()=>{
    const o=await S('paintball session price kitni hai per person?');
    expect(o.responseText).toMatch(/paintball/i); expect(o.responseText).toMatch(/session|price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('paintballs included ya extra compound',async()=>{
    const o=await S('paintball session mein paintballs shamil hain kya ya extra paintballs ka charge alag se hai?');
    expect(o.responseText).toMatch(/paintballs/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age height limits honest, age/height invent NAHI',async()=>{
    const o=await S('go karting ke liye minimum age aur height limit kya hai bachon ke liye?');
    expect(o.responseText).toMatch(/minimum age|height/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d|height pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('safety gear helmet overalls included compound',async()=>{
    const o=await S('go karting mein safety gear, helmet aur overalls shamil hote hain kya?');
    expect(o.responseText).toMatch(/helmet|safety gear/i); expect(o.responseText).toMatch(/overalls|gear/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('licence requirement honest, licence invent NAHI',async()=>{
    const o=await S('go kart chalane ke liye licence requirement kya hai, driving licence zaroori hai kya?');
    expect(o.responseText).toMatch(/licence|license/i);
    expect(o.responseText).not.toMatch(/licence pakka zaroori hai|licence pakka nahi chahiye/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party packages compound',async()=>{
    const o=await S('go karting venue par birthday party packages milte hain kya bachon ke liye?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate group packages compound',async()=>{
    const o=await S('paintball venue par corporate events aur group packages ho sakte hain kya?');
    expect(o.responseText).toMatch(/corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('booking deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await S('go kart race booking ke liye deposit kitna hai aur cancellation policy kya hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await S('go karting peak aur off-peak pricing mein farq hota hai kya, weekend rate alag hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size max honest, max invent NAHI',async()=>{
    const o=await S('go kart race mein maximum group size kitna hota hai, kitne log ek race mein ja sakte hain?');
    expect(o.responseText).toMatch(/group size/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-ins vs booking compound',async()=>{
    const o=await S('go karting ke liye walk-ins aa sakte hain kya ya pehle booking karni padti hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility honest',async()=>{
    const o=await S('go karting venue par accessibility hai kya, wheelchair access milta hai kya?');
    expect(o.responseText).toMatch(/accessibility|wheelchair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wet weather policy honest',async()=>{
    const o=await S('go karting wet weather policy kya hai, barish mein race hoti hai kya?');
    expect(o.responseText).toMatch(/wet weather/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clothing shoes requirement compound',async()=>{
    const o=await S('paintball ke liye clothing aur closed shoes requirement kya hai, kya pehen kar aana hai?');
    expect(o.responseText).toMatch(/clothing|shoes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('race booking compound',async()=>{
    const o=await S('go kart race booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/race booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed helmet paintballs licence quoted',async()=>{
    const o=await ask('go karting helmet overalls shamil, paintballs shamil aur licence requirement sab bata dein?',GK_LISTED,{companyName:'Apex Adventure Venue',businessType:'Adventure Venue'});
    expect(o.responseText).toMatch(/helmet/i); expect(o.responseText).toMatch(/paintballs|licence/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('go karting birthday party packages, booking deposit aur walk-ins sab bata dein?',GK_LISTED,{companyName:'Apex Adventure Venue',businessType:'Adventure Venue'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain128 adventure terms',()=>{
  it('free race guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free go kart race ya free paintball session ki guarantee mangne wale adventure venue visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('win guarantee honest, no pricing dump',async()=>{
    const o=await B('go kart race mein har race win ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/win|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/win pakka ho jayega|guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain128 wagbreeze/saas variants',()=>{
  it('WagBreeze go kart price + helmet, no hammock/shipping hijack',async()=>{
    const o=await W('go kart race price kitni hai per person aur helmet shamil hai kya?');
    expect(o.responseText).toMatch(/per person|price/i); expect(o.responseText).toMatch(/helmet/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + go kart race booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur go kart race booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/race booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS adventure venue capability, no pricing/privacy dump',async()=>{
    const o=await B('go karting venue ke liye BurFlow per person price aur helmet ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person/i); expect(o.responseText).toMatch(/helmet/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business go kart venue + pet store alag knowledge',async()=>{
    const o=await B('go karting venue aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS age deposit wet weather, no widget dump',async()=>{
    const o=await B('go karting minimum age, booking deposit aur wet weather policy ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/minimum age/i); expect(o.responseText).toMatch(/deposit|wet weather/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS paintball laps birthday, no pricing dump',async()=>{
    const o=await B('adventure venue paintball session, go kart laps aur birthday party packages ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/paintball/i); expect(o.responseText).toMatch(/laps|birthday party/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (go kart hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/race booking|go kart race price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal go kart hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintball session/i);
  });
  it('SaaS trial sawal go kart hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintballs/i);
  });
  it('SaaS privacy sawal go kart hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintball/i);
  });
  it('SaaS human handoff sawal go kart hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintballs/i);
  });
  it('WagBreeze hammock shipping sawal go kart hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintball/i);
  });
});
describe('brain128 maths',()=>{
  it('visitor-premise per-person maths + helmet honest',async()=>{
    const o=await B('agar go karting $30 per person ho aur 4 people hon to total kitna hoga, aur helmet us me shamil hai kya?');
    expect(o.responseText).toMatch(/120/); expect(o.responseText).toMatch(/helmet/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-race maths + paintballs honest',async()=>{
    const o=await B('agar go kart $20 per race ho aur 3 races hon to total kitna hoga, aur paintballs shamil hain kya?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/paintballs/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await S('go karting 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/120/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 2 people',async()=>{
    const o=await S('go karting 2 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated helmet guard: maths only, no helmet shape',async()=>{
    const o=await B('agar go karting $30 per person ho aur 4 people hon to total kitna hoga, helmet nahi chahiye?');
    expect(o.responseText).toMatch(/120/);
    expect(o.responseText).not.toMatch(/helmet[^.]*listed nahi/i);
  });
  it('negated paintballs guard: maths only, no paintballs shape',async()=>{
    const o=await B('agar go karting $30 per person ho aur 4 people hon to total kitna hoga, paintballs nahi chahiye?');
    expect(o.responseText).toMatch(/120/);
    expect(o.responseText).not.toMatch(/paintballs[^.]*listed nahi/i);
  });
});
describe('brain128 neighbour guards',()=>{
  it('bowling neighbour par go kart shape NAHI',async()=>{
    const o=await B('bowling lane booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintball session/i);
  });
  it('escape room neighbour par go kart shape NAHI',async()=>{
    const o=await B('escape room booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintballs/i);
  });
  it('surf lessons neighbour par go kart shape NAHI',async()=>{
    const o=await B('surf lessons booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintball/i);
  });
  it('car rental driving licence neighbour par go kart shape NAHI',async()=>{
    const o=await B('car rental booking karni hai, driving licence requirement kya hai?');
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintballs/i);
  });
  it('dog vest exchange neighbour par go kart shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/race booking|helmet shamil|paintball/i);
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
