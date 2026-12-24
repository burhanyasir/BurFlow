import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const BW=['[Bowling] Bowling A$25 per person.',
 '[Services] Family entertainment venue services.','[Hours] Entertainment venue open Monday to Sunday 9am to 11pm.'].join('\n');
const BW_LISTED=BW+'\n[Entertainment services] Bowling, laser tag and mini golf are available at our family entertainment venue. Bowling lane booking prices per person and per game are shown on our price list. Shoe hire included or extra with bowling is explained on our bowling page. Laser tag session price and session duration are explained on our laser tag page. Mini golf price per person and number of rounds are explained on our mini golf page. Birthday party packages are explained on our parties page. Corporate events and group events are explained on our events page. Kids minimum age and height limits are explained on our kids page. Bumpers for kids bowling are explained on our bowling page. Food and drinks and party food options are explained on our food page. Socks requirement for bowling shoes is explained on our bowling page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size per lane is explained on our bowling page. Walk-ins and advance booking are explained on our booking page. Accessibility at our venue is explained on our accessibility page. Bowling lane bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,BW,{companyName:'Strike Family Entertainment',businessType:'Family Entertainment Venue'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain127 — 2026-12-23 22:53 PKT: bowling /
 * laser tag / mini golf family entertainment
 * venue completer, fresh vertical. Bowling/
 * laser tag/mini golf non-test engine par sirf
 * Brain121 escape-room neighbour guards/comments
 * tip b2c29aea par, koi handler nahi. Escape
 * room, surf lessons, gym, cinema/movie, dog
 * vest sirf neighbours. Own-KB line quoted jab
 * listed, warna specific honest + team route;
 * invented price/duration/age/height/group max/
 * deposit/free/guarantee kabhi nahi. */
describe('brain127 bowling entertainment core',()=>{
  it('bowling lane booking availability + price per person compound, no hammock hijack',async()=>{
    const o=await S('bowling lane booking available hai kya, bowling price kitni hai per person?');
    expect(o.responseText).toMatch(/bowling/i); expect(o.responseText).toMatch(/per person|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('bowling price per game compound',async()=>{
    const o=await S('bowling price per game kitni hai, ek game ka rate kya hai?');
    expect(o.responseText).toMatch(/per game|price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('shoe hire included ya extra compound',async()=>{
    const o=await S('bowling mein shoe hire shamil hai kya ya shoes ka charge alag se hai?');
    expect(o.responseText).toMatch(/shoe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('laser tag session price + duration honest, duration invent NAHI',async()=>{
    const o=await S('laser tag session price kitni hai aur session duration kitna hota hai?');
    expect(o.responseText).toMatch(/laser tag/i); expect(o.responseText).toMatch(/duration|price/i);
    expect(o.responseText).not.toMatch(/duration pakka \d|session pakka \d+ minutes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('mini golf price per person + rounds compound',async()=>{
    const o=await S('mini golf price per person kitni hai aur kitne rounds hote hain?');
    expect(o.responseText).toMatch(/mini golf/i); expect(o.responseText).toMatch(/rounds|per person/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party packages compound',async()=>{
    const o=await S('bowling venue par birthday party packages milte hain kya bachon ke liye?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate group events compound',async()=>{
    const o=await S('bowling venue par corporate events aur group events ho sakte hain kya?');
    expect(o.responseText).toMatch(/corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('kids age height limits honest, age/height invent NAHI',async()=>{
    const o=await S('laser tag ke liye kids minimum age aur height limit kya hai bachon ke liye?');
    expect(o.responseText).toMatch(/kids|minimum age|height/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d|height pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('bumpers for kids compound',async()=>{
    const o=await S('bowling mein bachon ke liye bumpers milte hain kya lane par?');
    expect(o.responseText).toMatch(/bumper/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('food drinks party food compound',async()=>{
    const o=await S('bowling venue par food aur drinks milte hain kya, party food bhi hota hai kya?');
    expect(o.responseText).toMatch(/food/i); expect(o.responseText).toMatch(/drink|party food/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('socks requirement compound',async()=>{
    const o=await S('bowling shoes ke liye socks pehenna zaroori hai kya, socks requirement kya hai?');
    expect(o.responseText).toMatch(/socks/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('booking deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await S('bowling lane booking ke liye deposit kitna hai aur cancellation policy kya hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await S('bowling peak aur off-peak pricing mein farq hota hai kya, weekend rate alag hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size max per lane honest, max invent NAHI',async()=>{
    const o=await S('bowling ek lane par maximum group size kitna hota hai, kitne log ek lane par khel sakte hain?');
    expect(o.responseText).toMatch(/group size|per lane/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|per lane pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-ins vs booking compound',async()=>{
    const o=await S('bowling ke liye walk-ins aa sakte hain kya ya pehle booking karni padti hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility honest',async()=>{
    const o=await S('bowling venue par accessibility hai kya, wheelchair access milta hai kya?');
    expect(o.responseText).toMatch(/accessibility|wheelchair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lane booking compound',async()=>{
    const o=await S('bowling lane booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/lane booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed shoe laser mini-golf quoted',async()=>{
    const o=await ask('bowling shoe hire, laser tag session aur mini golf rounds sab bata dein?',BW_LISTED,{companyName:'Strike Family Entertainment',businessType:'Family Entertainment Venue'});
    expect(o.responseText).toMatch(/shoe/i); expect(o.responseText).toMatch(/laser tag|mini golf/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('bowling birthday party packages, booking deposit aur walk-ins sab bata dein?',BW_LISTED,{companyName:'Strike Family Entertainment',businessType:'Family Entertainment Venue'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain127 entertainment terms',()=>{
  it('free game guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free bowling game ya free laser tag ki guarantee mangne wale entertainment venue visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('strike guarantee honest, no pricing dump',async()=>{
    const o=await B('bowling mein har game strike ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/strike|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/strike pakka ho jayega|guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain127 wagbreeze/saas variants',()=>{
  it('WagBreeze bowling price + shoe hire, no hammock/shipping hijack',async()=>{
    const o=await W('bowling price kitni hai per person aur shoe hire shamil hai kya?');
    expect(o.responseText).toMatch(/per person|price/i); expect(o.responseText).toMatch(/shoe/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + bowling lane booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur bowling lane booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/lane booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS entertainment venue capability, no pricing/privacy dump',async()=>{
    const o=await B('bowling venue ke liye BurFlow per person price aur shoe hire ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person/i); expect(o.responseText).toMatch(/shoe/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business bowling venue + pet store alag knowledge',async()=>{
    const o=await B('bowling venue aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS kids deposit bumpers, no widget dump',async()=>{
    const o=await B('laser tag kids minimum age, bowling booking deposit aur bumpers ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/kids|minimum age/i); expect(o.responseText).toMatch(/deposit|bumper/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS laser mini-golf party, no pricing dump',async()=>{
    const o=await B('entertainment venue laser tag session, mini golf rounds aur birthday party packages ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/laser tag/i); expect(o.responseText).toMatch(/mini golf|birthday party/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (bowling hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/lane booking|bowling price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal bowling hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|laser tag session/i);
  });
  it('SaaS trial sawal bowling hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|mini golf/i);
  });
  it('SaaS privacy sawal bowling hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|laser tag/i);
  });
  it('SaaS human handoff sawal bowling hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|mini golf/i);
  });
  it('WagBreeze hammock shipping sawal bowling hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|laser tag/i);
  });
});
describe('brain127 maths',()=>{
  it('visitor-premise per-person maths + shoe hire honest',async()=>{
    const o=await B('agar bowling $25 per person ho aur 4 people hon to total kitna hoga, aur shoe hire us me shamil hai kya?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).toMatch(/shoe/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-game maths + socks honest',async()=>{
    const o=await B('agar bowling $15 per game ho aur 3 games hon to total kitna hoga, aur socks pehenna zaroori hai kya?');
    expect(o.responseText).toMatch(/45/); expect(o.responseText).toMatch(/socks/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await S('bowling 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 2 people',async()=>{
    const o=await S('bowling 2 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/50/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated shoe hire guard: maths only, no shoe shape',async()=>{
    const o=await B('agar bowling $25 per person ho aur 4 people hon to total kitna hoga, shoe hire nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/shoe[^.]*listed nahi/i);
  });
  it('negated socks guard: maths only, no socks shape',async()=>{
    const o=await B('agar bowling $25 per person ho aur 4 people hon to total kitna hoga, socks nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/socks[^.]*listed nahi/i);
  });
});
describe('brain127 neighbour guards',()=>{
  it('escape room neighbour par bowling shape NAHI',async()=>{
    const o=await B('escape room booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|laser tag session/i);
  });
  it('surf lessons neighbour par bowling shape NAHI',async()=>{
    const o=await B('surf lessons booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|mini golf/i);
  });
  it('gym neighbour par bowling shape NAHI',async()=>{
    const o=await B('gym membership price kitni hai per month?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|laser tag/i);
  });
  it('cinema movie neighbour par bowling shape NAHI',async()=>{
    const o=await B('cinema movie ticket booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|mini golf/i);
  });
  it('dog vest exchange neighbour par bowling shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/lane booking|shoe hire|laser tag/i);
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
