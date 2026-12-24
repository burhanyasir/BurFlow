import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const BATTING=['[Batting cage] Batting cage A$20 per person.',
 '[Services] Batting cage services.','[Hours] Batting cage open Monday to Sunday 10am to 11pm.'].join('\n');
const BATTING_LISTED=BATTING+'\n[Batting cage services] Batting cages are available at our venue. Batting cage prices per person and per cage per hour are shown on our price list. Batting cage session duration is explained on our sessions page. Bats, helmets and balls for batting cages are explained on our sessions page. Baseball and softball pitching machines and speed adjustment are explained on our sessions page. Food and drinks at batting cages are explained on our menu page. Minimum age for batting cages and helmet requirements are explained on our sessions page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for batting cages is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our batting cage venue is explained on our accessibility page. Batting cage bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const A=(m:string)=>ask(m,BATTING,{companyName:'Batting Cages',businessType:'Batting cage'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain139 — 2026-12-24: batting cage venue
 * completer, fresh vertical. Batting non-test
 * engine par bilkul nahi tip ff2f3b34 par, koi
 * handler nahi. Karaoke, padel, archery, escape
 * room, dog vest sirf neighbours. Own-KB line
 * quoted jab listed, warna specific honest +
 * team route; invented price/duration/age/group
 * max/deposit/free/guarantee/ball count/machine
 * speed kabhi nahi. */
describe('brain139 batting cage core',()=>{
  it('batting cage availability compound',async()=>{
    const o=await A('batting cage available hai kya, session milta hai kya?');
    expect(o.responseText).toMatch(/batting cage/i); expect(o.responseText).toMatch(/available|session|cage/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('price per person per cage hour + duration compound, no paw cleaner hijack',async()=>{
    const o=await W('batting cage milta hai kya, per person ya per cage per hour price kitna hai aur session kitni der ka hota hai?');
    expect(o.responseText).toMatch(/per person|per cage/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/paw cleaner/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('session duration honest, duration invent NAHI',async()=>{
    const o=await A('batting cage session duration kitna hota hai, kitni der batting kar sakte hain?');
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('bat helmet balls included compound, ball count invent NAHI',async()=>{
    const o=await W('batting cage mein bat aur helmet shamil hote hain kya ya alag se charges hain, aur balls kitni milti hain?');
    expect(o.responseText).toMatch(/bat/i); expect(o.responseText).toMatch(/helmet/i);
    expect(o.responseText).not.toMatch(/pakka \d+ balls/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('baseball softball pitching machine speed honest, speed invent NAHI',async()=>{
    const o=await W('batting cage mein baseball aur softball dono ki pitching machine hai kya, speed adjust ho sakti hai kya?');
    expect(o.responseText).toMatch(/pitching machine|baseball|softball/i);
    expect(o.responseText).not.toMatch(/speed pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('food drinks compound',async()=>{
    const o=await W('batting cage mein khana peena milta hai kya, food aur drinks order kar sakte hain kya?');
    expect(o.responseText).toMatch(/food|drinks/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday corporate group max honest, no corporate-group dump, max invent NAHI',async()=>{
    const o=await W('birthday party ya corporate group ke liye batting cage book ho sakta hai kya, zyada se zyada kitne log aa sakte hain?');
    expect(o.responseText).toMatch(/birthday party|corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(/within our corporate group/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-in vs booking compound',async()=>{
    const o=await W('walk-in aa kar batting cage le sakte hain kya ya pehle booking zaroori hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await W('booking cancel karni ho to deposit wapis milta hai kya, cancellation policy kya hai batting cage ki?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest, no comparison price dump',async()=>{
    const o=await W('batting cage peak aur off-peak time mein price ka farq hai kya, weekend par mehnga hota hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(/seedha comparison|paw cleaner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age kids helmet lazmi honest, age invent NAHI',async()=>{
    const o=await W('bachay batting cage mein aa sakte hain kya, minimum age kitni hai aur helmet lazmi hai kya?');
    expect(o.responseText).toMatch(/age|bachay|kids/i); expect(o.responseText).toMatch(/helmet/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility spectators honest',async()=>{
    const o=await W('wheelchair accessibility hai kya batting cage venue mein, aur spectators baith sakte hain kya jo batting nahi karte?');
    expect(o.responseText).toMatch(/accessibility|wheelchair|spectator/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('free trial guarantee honest',async()=>{
    const o=await W('free trial session ya guarantee milti hai kya batting cage mein, pehle try kar sakte hain kya?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cage booking compound',async()=>{
    const o=await A('batting cage booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed bat helmet machine food quoted',async()=>{
    const o=await ask('batting cage bat helmet, pitching machine aur food drinks sab bata dein?',BATTING_LISTED,{companyName:'Batting Cages',businessType:'Batting cage'});
    expect(o.responseText).toMatch(/bat|helmet/i); expect(o.responseText).toMatch(/food|pitching machine/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('batting cage birthday party packages, booking deposit aur walk-ins sab bata dein?',BATTING_LISTED,{companyName:'Batting Cages',businessType:'Batting cage'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain139 batting cage terms',()=>{
  it('free trial guarantee honest, no SaaS trial dump',async()=>{
    const o=await B('free trial ya guarantee mangne wale ko widget kya jawab dega batting cage mein?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/there is no trial|human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('batting cage guarantee honest, no pricing dump',async()=>{
    const o=await B('batting cage ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain139 wagbreeze/saas variants',()=>{
  it('WagBreeze vest exchange + batting cage booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur batting cage booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + batting cage booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur batting cage booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS batting cage capability, no business-plan/pricing dump',async()=>{
    const o=await B('batting cage business ke liye BurFlow per person aur per cage per hour price ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person|per cage/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(/business plan yahan listed/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business batting cage + pet store alag knowledge',async()=>{
    const o=await B('batting cage venue aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS deposit cancellation capability, policy invent NAHI',async()=>{
    const o=await B('deposit aur cancellation policy ka sawal widget jawab de sakta hai kya batting cage mein, policy invent kiye baghair?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS bat helmet food drinks capability, no widget dump',async()=>{
    const o=await B('bat helmet included hain ya alag charges, aur food drinks ka sawal widget handle karega kya batting cage ke liye?');
    expect(o.responseText).toMatch(/bat|helmet/i); expect(o.responseText).toMatch(/food/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS batting cage birthday corporate, group max invent NAHI',async()=>{
    const o=await B('birthday party aur corporate group booking ka sawal widget handle karega kya batting cage ke liye, group max invent kiye baghair?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/corporate/i);
    expect(o.responseText).not.toMatch(/corporate\/bulk/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (batting cage hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/batting cage|bat, helmet/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal batting cage hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/batting cage|bat, helmet/i);
  });
  it('SaaS trial sawal batting cage hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/batting cage|bat, helmet/i);
  });
  it('SaaS privacy sawal batting cage hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/batting cage|bat, helmet/i);
  });
  it('SaaS human handoff sawal batting cage hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/batting cage|bat, helmet/i);
  });
  it('WagBreeze hammock shipping sawal batting cage hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/batting cage|bat, helmet/i);
  });
});
describe('brain139 maths',()=>{
  it('visitor-premise per-person maths + bat helmet honest',async()=>{
    const o=await B('agar batting cage $20 per person ho aur 5 log hon to total kitna hoga, aur bat helmet us me shamil hain kya?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).toMatch(/bat|helmet/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-cage-hour maths + food honest',async()=>{
    const o=await B('agar batting cage $30 per cage per hour ho aur 2 hours ke liye book karein to total kitna hoga, aur food us me shamil hai kya?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/food/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-person maths + balls honest',async()=>{
    const o=await B('agar batting cage $25 per person ho aur 4 log hon to total kitna hoga, aur balls us me shamil hain kya?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).toMatch(/balls/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 5 people',async()=>{
    const o=await A('batting cage 5 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 3 people',async()=>{
    const o=await A('batting cage 3 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated bat guard: maths only, no bat shape',async()=>{
    const o=await B('agar batting cage $20 per person ho aur 5 people hon to total kitna hoga, bat nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/bat, helmet[^.]*listed nahi/i);
  });
  it('negated helmet guard: maths only, no helmet shape',async()=>{
    const o=await B('agar batting cage $20 per person ho aur 5 people hon to total kitna hoga, helmet nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/bat, helmet[^.]*listed nahi/i);
  });
  it('negated food guard: maths only, no food shape',async()=>{
    const o=await B('agar batting cage $20 per person ho aur 5 people hon to total kitna hoga, food nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/food[^.]*listed nahi/i);
  });
});
describe('brain139 neighbour guards',()=>{
  it('karaoke neighbour par batting cage shape NAHI',async()=>{
    const o=await B('karaoke room milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/bat, helmet|batting cage/i);
  });
  it('padel neighbour par batting cage shape NAHI',async()=>{
    const o=await B('padel court milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/bat, helmet|batting cage/i);
  });
  it('archery neighbour par batting cage shape NAHI',async()=>{
    const o=await B('archery session booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/bat, helmet|batting cage/i);
  });
  it('escape room neighbour par batting cage shape NAHI',async()=>{
    const o=await B('escape room booking milti hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/bat, helmet|batting cage/i);
  });
  it('dog vest exchange neighbour par batting cage shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/bat, helmet|batting cage/i);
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
