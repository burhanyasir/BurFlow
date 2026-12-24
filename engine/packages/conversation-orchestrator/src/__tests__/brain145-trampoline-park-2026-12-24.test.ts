import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const TRAMP=['[Trampoline park] Trampoline park A$18 per person.',
 '[Services] Trampoline park services.','[Hours] Trampoline park open Monday to Sunday 9am to 9pm.'].join('\n');
const TRAMP_LISTED=TRAMP+'\n[Trampoline park services] Trampoline park is available at our venue. Trampoline park prices per person and per session are shown on our price list. Jump session duration is explained on our sessions page. Grip socks for trampoline park are explained on our sessions page. Birthday party packages are explained on our parties page. Minimum age and height limit for trampoline park are explained on our sessions page. Waiver and parent signature are explained on our waiver page. Opening hours for trampoline park are explained on our hours page. Corporate events and group packages are explained on our events page. Maximum group size for trampoline park is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our trampoline park is explained on our accessibility page. Safety rules for trampoline park are explained on our safety page. Food and drinks at trampoline park are explained on our menu page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Trampoline park bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const A=(m:string)=>ask(m,TRAMP,{companyName:'Trampoline Park',businessType:'Trampoline park'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain145 — 2026-12-24: trampoline park
 * completer, fresh vertical. Live probe par har
 * trampoline park sawal gymnastics ke "Trampoline
 * training" facet par hijack hua, asal facet
 * (grip socks/waiver/party/age/hours/safety)
 * naam hi nahi aya. Squash, pickleball,
 * gymnastics, dog vest sirf neighbours. Own-KB
 * line quoted jab listed, warna specific honest +
 * team route; invented price/duration/age/height/
 * group max/deposit/free/guarantee/grip socks/
 * waiver/hours kabhi nahi. */
describe('brain145 trampoline park core',()=>{
  it('availability compound',async()=>{
    const o=await A('trampoline park available hai kya, jump session milta hai kya?');
    expect(o.responseText).toMatch(/trampoline/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('price per person + session duration compound',async()=>{
    const o=await W('trampoline park mein jump session milta hai kya, per person price kitna hai aur session kitni der ka hota hai?');
    expect(o.responseText).toMatch(/per person|per session/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/trampoline training|paw cleaner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('session duration honest, duration invent NAHI',async()=>{
    const o=await A('trampoline park session duration kitna hota hai, kitni der jump kar sakte hain?');
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('grip socks included/separate + own socks compound',async()=>{
    const o=await W('trampoline park mein grip socks shamil hain kya ya alag se khareedne parte hain, apne socks la sakte hain kya?');
    expect(o.responseText).toMatch(/grip socks/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party package compound',async()=>{
    const o=await W('trampoline park mein birthday party booking ho sakti hai kya, party package mein kya kya shamil hai?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age height limit kids honest, limit invent NAHI',async()=>{
    const o=await W('bachon ke liye trampoline park mein minimum age ya height limit hai kya, chhote bachay jump kar sakte hain kya?');
    expect(o.responseText).toMatch(/age/i); expect(o.responseText).toMatch(/height/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d|height limit pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('waiver parent sign compound',async()=>{
    const o=await W('trampoline park mein waiver sign karna parta hai kya, parent ko sign karna hota hai kya bachon ke liye?');
    expect(o.responseText).toMatch(/waiver/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('opening hours compound',async()=>{
    const o=await W('trampoline park ke opening hours kya hain, weekend par kab khulta hai?');
    expect(o.responseText).toMatch(/opening hours|hours/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate school group max honest, max invent NAHI',async()=>{
    const o=await W('corporate group ya school group ke liye trampoline park booking ho sakti hai kya, zyada se zyada kitne log aa sakte hain?');
    expect(o.responseText).toMatch(/corporate|group/i);
    expect(o.responseText).not.toMatch(/within our corporate group|trampoline training/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('safety rules flips double bounce compound',async()=>{
    const o=await W('trampoline park mein safety rules kya hain, double bounce ya flips allowed hain kya?');
    expect(o.responseText).toMatch(/safety/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-in vs booking compound',async()=>{
    const o=await W('walk-in aa kar trampoline jump kar sakte hain kya ya pehle online booking zaroori hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cancellation refund reschedule honest',async()=>{
    const o=await W('trampoline session cancel karna ho to refund ya reschedule ho sakta hai kya, cancellation policy kya hai?');
    expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await W('peak aur off-peak time mein trampoline price ka farq hai kya, weekday par sasta hota hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(/seedha comparison|trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('food drinks compound',async()=>{
    const o=await W('trampoline park mein khana peena milta hai kya, food aur drinks order kar sakte hain kya?');
    expect(o.responseText).toMatch(/food|drinks/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility spectators honest',async()=>{
    const o=await W('wheelchair accessibility hai kya trampoline park mein, aur spectators baith sakte hain kya jo jump nahi karte?');
    expect(o.responseText).toMatch(/accessibility|wheelchair|spectator/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('free trial guarantee honest',async()=>{
    const o=await W('free trial session ya guarantee milti hai kya trampoline park mein, pehle try kar sakte hain kya?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('park booking compound',async()=>{
    const o=await A('trampoline park booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed grip socks waiver safety food quoted',async()=>{
    const o=await ask('trampoline park grip socks, waiver, safety rules aur food drinks sab bata dein?',TRAMP_LISTED,{companyName:'Trampoline Park',businessType:'Trampoline park'});
    expect(o.responseText).toMatch(/grip socks|waiver/i); expect(o.responseText).toMatch(/safety|food/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday hours walk-ins quoted',async()=>{
    const o=await ask('trampoline park birthday party packages, opening hours aur walk-ins sab bata dein?',TRAMP_LISTED,{companyName:'Trampoline Park',businessType:'Trampoline park'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/opening hours|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain145 trampoline park terms',()=>{
  it('free trial guarantee honest, no SaaS trial dump',async()=>{
    const o=await B('free trial ya guarantee mangne wale ko widget kya jawab dega trampoline park mein?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/there is no trial|human handoff|backflip/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('guarantee honest, no pricing dump',async()=>{
    const o=await B('trampoline park ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain145 wagbreeze/saas variants',()=>{
  it('WagBreeze vest exchange + trampoline booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur trampoline park booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(/trampoline training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + trampoline booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur trampoline park booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS trampoline capability, no business-plan/pricing dump',async()=>{
    const o=await B('trampoline park business ke liye BurFlow per person price aur session duration ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person|per session/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(/business plan yahan listed|trampoline training/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business trampoline + pet store alag knowledge',async()=>{
    const o=await B('trampoline park aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(/gymnastics club/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS waiver safety capability, policy invent NAHI',async()=>{
    const o=await B('waiver aur safety rules ka sawal widget jawab de sakta hai kya trampoline park mein, policy invent kiye baghair?');
    expect(o.responseText).toMatch(/waiver/i); expect(o.responseText).toMatch(/safety/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS grip socks birthday capability, no widget dump',async()=>{
    const o=await B('grip socks included hain ya alag charges, aur birthday party package ka sawal widget handle karega kya trampoline park ke liye?');
    expect(o.responseText).toMatch(/grip socks/i); expect(o.responseText).toMatch(/birthday party/i);
    expect(o.responseText).not.toMatch(/self-serve|trampoline training/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (trampoline hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/trampoline|grip socks/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal trampoline hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/trampoline|grip socks/i);
  });
  it('SaaS trial sawal trampoline hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/trampoline|grip socks/i);
  });
  it('SaaS privacy sawal trampoline hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/trampoline|grip socks/i);
  });
  it('WagBreeze hammock shipping sawal trampoline hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/trampoline|grip socks/i);
  });
});
describe('brain145 maths',()=>{
  it('visitor-premise per-person maths + grip socks honest',async()=>{
    const o=await B('agar trampoline session $20 per person ho aur 4 log hon to total kitna hoga, aur grip socks us me shamil hain kya?');
    expect(o.responseText).toMatch(/80/); expect(o.responseText).toMatch(/grip socks/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise party maths + food honest',async()=>{
    const o=await B('agar trampoline party package $250 ka ho aur 2 parties book karein to total kitna hoga, aur khana us me shamil hai kya?');
    expect(o.responseText).toMatch(/500/); expect(o.responseText).toMatch(/food|khana/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-person maths + waiver honest',async()=>{
    const o=await B('agar trampoline park $15 per person ho aur 6 log hon to total kitna hoga, aur waiver us me shamil hai kya?');
    expect(o.responseText).toMatch(/90/); expect(o.responseText).toMatch(/waiver/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await A('trampoline park 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/72/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 6 people',async()=>{
    const o=await A('trampoline park 6 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/108/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated grip socks guard: maths only, no grip socks shape',async()=>{
    const o=await B('agar trampoline park $20 per person ho aur 4 people hon to total kitna hoga, grip socks nahi chahiye?');
    expect(o.responseText).toMatch(/80/);
    expect(o.responseText).not.toMatch(/grip socks[^.]*listed nahi/i);
  });
  it('negated food guard: maths only, no food shape',async()=>{
    const o=await B('agar trampoline park $20 per person ho aur 4 people hon to total kitna hoga, food nahi chahiye?');
    expect(o.responseText).toMatch(/80/);
    expect(o.responseText).not.toMatch(/food[^.]*listed nahi/i);
  });
});
describe('brain145 neighbour guards',()=>{
  it('squash neighbour par trampoline shape NAHI',async()=>{
    const o=await B('squash court milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/grip socks|trampoline park/i);
  });
  it('pickleball neighbour par trampoline shape NAHI',async()=>{
    const o=await B('pickleball court milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/grip socks|trampoline park/i);
  });
  it('gymnastics trampoline training neighbour mehfooz, park shape NAHI',async()=>{
    const o=await B('gymnastics classes milti hain kya, trampoline training bhi hai kya wahan?');
    expect(o.responseText).toMatch(/gymnastics|trampoline training/i);
    expect(o.responseText).not.toMatch(/grip socks|waiver/i);
  });
  it('roller skating neighbour par trampoline shape NAHI',async()=>{
    const o=await B('roller skating milti hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/grip socks|trampoline park/i);
  });
  it('dog vest exchange neighbour par trampoline shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/grip socks|trampoline park/i);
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
