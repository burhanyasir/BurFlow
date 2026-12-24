import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { buildQuantityAnswer, extractProductCards } from '../advanced-sales';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const VR=['[VR arcade] VR arcade A$35 per person.',
 '[Services] VR arcade services.','[Hours] VR arcade open Monday to Sunday 10am to 10pm.'].join('\n');
const VR_LISTED=VR+'\n[VR arcade services] VR arcade is available at our venue. VR arcade prices per person and per session are shown on our price list. VR session duration is explained on our sessions page. Headset hygiene for VR arcade is explained on our sessions page. Birthday party packages are explained on our parties page. Minimum age for VR arcade is explained on our sessions page. Motion sickness guidance for VR arcade is explained on our safety page. Opening hours for VR arcade are explained on our hours page. Corporate events and group packages are explained on our events page. Maximum group size for VR arcade is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our VR arcade is explained on our accessibility page. Safety rules for VR arcade are explained on our safety page. Food and drinks at VR arcade are explained on our menu page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Glasses with VR headset are explained on our sessions page. VR arcade bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const A=(m:string)=>ask(m,VR,{companyName:'VR Arcade',businessType:'VR arcade'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain147 — 2026-12-24.
 * (1) brain15 pre-existing fail asal behaviour:
 * distinct vest products par bare-head ambiguity
 * dono totals deta hai (null nahi) LEKIN cooling
 * vest total 3 x single A$179.85 tha, jabke listed
 * 2-Pack A$99.95 + single A$59.95 = A$159.90 hai
 * — ambiguity total pack-combo ignore karke
 * mehnga/galats total quote karta tha. Fix:
 * har candidate ka cheapest listed-form combo
 * (single + packs), kabhi singles se mehnga nahi.
 * (2) VR arcade fresh vertical: har VR sawal
 * canned decline, SaaS par pricing+setup dump.
 * Own-KB line quoted jab listed, warna specific
 * honest + team route; invented price/duration/
 * age/group max/deposit/free/guarantee/hygiene/
 * hours kabhi nahi. */
describe('brain147 brain15 ambiguity pack-combo totals',()=>{
  const vestRec=(title:string)=>[
    `[${title}] Product: ${title}`,
    'Price: AUD 59.95 - AUD 99.95',
    'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
    'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  ].join('\n');
  const kb=[vestRec('Dog Cooling Vest — Wet, Wring & Wear'),
    '[Reflective Dog Vest] Product: Reflective Dog Vest\nPrice: AUD 39.95'].join('\n\n');
  it('distinct vests qty3: dono totals, cooling pack+single 159.90, 179.85 NAHI',()=>{
    const out=buildQuantityAnswer('how much for 3 vests in total?',
      extractProductCards(kb,96),'en',[],{knowledge:kb});
    expect(out).not.toBeNull();
    expect(out).toMatch(/159\.90/);
    expect(out).toMatch(/119\.85/);
    expect(out).not.toMatch(/179\.85/);
    expect(out).toMatch(/Which one did you mean/i);
  });
  it('distinct vests qty5: 2x2-pack+single 259.85, singles 299.75 NAHI',()=>{
    const out=buildQuantityAnswer('how much for 5 vests in total?',
      extractProductCards(kb,96),'en',[],{knowledge:kb});
    expect(out).toMatch(/259\.85/);
    expect(out).toMatch(/199\.75/);
    expect(out).not.toMatch(/299\.75/);
  });
  it('distinct vests qty2 exact pack 99.95 guard',()=>{
    const out=buildQuantityAnswer('how much for 2 vests in total?',
      extractProductCards(kb,96),'en',[],{knowledge:kb});
    expect(out).toMatch(/99\.95/);
    expect(out).toMatch(/79\.90/);
    expect(out).not.toMatch(/119\.90/);
  });
  it('generic distinct kurtas qty3 pack+single, mehnga singles total NAHI',()=>{
    const gkb=[
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999 - PKR 5499\nVariant: M / Single | Price: PKR 2999\nVariant: M / 2-Pack | Price: PKR 5499',
      '[Chiffon Kurta] Product: Chiffon Kurta\nPrice: PKR 1999',
    ].join('\n\n');
    const out=buildQuantityAnswer('how much for 3 kurtas in total?',
      extractProductCards(gkb,96),'en',[],{knowledge:gkb});
    expect(out).toMatch(/8,?498/);
    expect(out).toMatch(/5,?997/);
    expect(out).not.toMatch(/8,?997/);
  });
  it('pack mehnga ho to singles hi total (pack kabhi mehnga nahi)',()=>{
    const ekb=[
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999 - PKR 6499\nVariant: M / Single | Price: PKR 2999\nVariant: M / 2-Pack | Price: PKR 6499',
      '[Chiffon Kurta] Product: Chiffon Kurta\nPrice: PKR 1999',
    ].join('\n\n');
    const out=buildQuantityAnswer('how much for 3 kurtas in total?',
      extractProductCards(ekb,96),'en',[],{knowledge:ekb});
    expect(out).toMatch(/8,?997/);
    expect(out).not.toMatch(/9,?498/);
  });
});
describe('brain147 VR arcade core',()=>{
  it('availability compound',async()=>{
    const o=await A('VR arcade available hai kya, virtual reality games milte hain kya?');
    expect(o.responseText).toMatch(/VR arcade|virtual reality/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('price per person + session duration compound (WagBreeze tenant, honest)',async()=>{
    const o=await W('VR arcade mein per person price kitna hai aur session kitni der ka hota hai?');
    expect(o.responseText).toMatch(/per person|per session/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/59\.95|hammock/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('headset hygiene honest, hygiene invent NAHI',async()=>{
    const o=await W('VR headset hygiene kaise hoti hai, headset saaf karte hain kya har player ke baad?');
    expect(o.responseText).toMatch(/headset/i); expect(o.responseText).toMatch(/hygiene|saaf/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age kids honest, age invent NAHI',async()=>{
    const o=await W('bachon ke liye VR arcade mein minimum age hai kya, chhote bachay khel sakte hain kya?');
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('motion sickness + refund honest',async()=>{
    const o=await W('VR arcade mein motion sickness ya chakkar aaye to kya hota hai, refund milta hai kya?');
    expect(o.responseText).toMatch(/motion sickness|chakkar/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party package compound',async()=>{
    const o=await W('VR arcade birthday party booking ho sakti hai kya, party package mein kya shamil hai?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('opening hours compound',async()=>{
    const o=await W('VR arcade ke opening hours kya hain, weekend par kab khulta hai?');
    expect(o.responseText).toMatch(/opening hours|hours/i);
    expect(o.responseText).not.toMatch(/dispatch/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-in vs booking compound',async()=>{
    const o=await W('walk-in aa kar VR khel sakte hain kya ya pehle booking zaroori hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('glasses with headset honest',async()=>{
    const o=await W('glasses pehne hue VR headset use kar sakte hain kya, chashma chalega kya?');
    expect(o.responseText).toMatch(/glasses|chashma/i); expect(o.responseText).toMatch(/headset/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate group max honest, max invent NAHI',async()=>{
    const o=await W('corporate group ke liye VR arcade booking ho sakti hai kya, zyada se zyada kitne log ek saath khel sakte hain?');
    expect(o.responseText).toMatch(/corporate|group/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('safety rules compound',async()=>{
    const o=await W('VR arcade mein safety rules kya hain, play area mein rehna zaroori hai kya?');
    expect(o.responseText).toMatch(/safety/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cancellation refund reschedule honest',async()=>{
    const o=await W('VR session cancel karna ho to refund ya reschedule ho sakta hai kya, cancellation policy kya hai?');
    expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await W('peak aur off-peak time mein VR price ka farq hai kya, weekday par sasta hota hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('food drinks compound',async()=>{
    const o=await W('VR arcade mein khana peena milta hai kya, food aur drinks order kar sakte hain kya?');
    expect(o.responseText).toMatch(/food|drinks/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility spectators honest',async()=>{
    const o=await W('wheelchair accessibility hai kya VR arcade mein, aur spectators baith sakte hain kya jo nahi khelte?');
    expect(o.responseText).toMatch(/accessibility|wheelchair|spectator/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('free trial guarantee honest',async()=>{
    const o=await W('free trial session ya guarantee milti hai kya VR arcade mein, pehle try kar sakte hain kya?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('booking compound',async()=>{
    const o=await A('VR arcade booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed hygiene age safety food quoted',async()=>{
    const o=await ask('VR arcade headset hygiene, minimum age, safety rules aur food drinks sab bata dein?',VR_LISTED,{companyName:'VR Arcade',businessType:'VR arcade'});
    expect(o.responseText).toMatch(/hygiene|minimum age/i); expect(o.responseText).toMatch(/safety|food/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday hours walk-ins quoted',async()=>{
    const o=await ask('VR arcade birthday party packages, opening hours aur walk-ins sab bata dein?',VR_LISTED,{companyName:'VR Arcade',businessType:'VR arcade'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/opening hours|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain147 VR terms/saas/wagbreeze',()=>{
  it('SaaS capability price+duration, no pricing/setup dump',async()=>{
    const o=await B('VR arcade business ke liye BurFlow per person price aur session duration ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person|per session/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(/business plan yahan listed|setup time/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business VR + pet store alag knowledge',async()=>{
    const o=await B('VR arcade aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS hygiene age capability, policy invent NAHI',async()=>{
    const o=await B('headset hygiene aur minimum age ka sawal widget jawab de sakta hai kya VR arcade mein, policy invent kiye baghair?');
    expect(o.responseText).toMatch(/hygiene/i); expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (VR hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/VR arcade|headset hygiene/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal VR hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/VR arcade|headset hygiene/i);
  });
  it('SaaS privacy sawal VR hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/VR arcade|headset hygiene/i);
  });
  it('WagBreeze vest exchange + VR booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur VR arcade booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze sick dog + VR booking vet line mehfooz',async()=>{
    const o=await W('mera dog bimar hai khana nahi kha raha, aur VR arcade booking bhi karni hai?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze hammock shipping sawal VR hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/VR arcade|headset hygiene/i);
  });
});
describe('brain147 VR maths',()=>{
  it('visitor-premise per-person maths + hygiene honest',async()=>{
    const o=await B('agar VR session $30 per person ho aur 4 log hon to total kitna hoga, aur headset hygiene us me shamil hai kya?');
    expect(o.responseText).toMatch(/120/); expect(o.responseText).toMatch(/hygiene/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await A('VR arcade 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/140/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 6 people',async()=>{
    const o=await A('VR arcade 6 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/210/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated food guard: maths only, no food shape',async()=>{
    const o=await B('agar VR arcade $30 per person ho aur 4 people hon to total kitna hoga, food nahi chahiye?');
    expect(o.responseText).toMatch(/120/);
    expect(o.responseText).not.toMatch(/food[^.]*listed nahi/i);
  });
});
describe('brain147 neighbour guards',()=>{
  it('trampoline neighbour par VR shape NAHI',async()=>{
    const o=await B('trampoline park milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/VR arcade|headset hygiene/i);
  });
  it('squash neighbour par VR shape NAHI',async()=>{
    const o=await B('squash court milta hai kya, per person price kitna hai?');
    expect(o.responseText).not.toMatch(/VR arcade|headset hygiene/i);
  });
  it('VR headset khareedna product sawal, arcade shape NAHI',async()=>{
    const o=await W('VR headset khareedna hai, headset ki price kitni hai aur warranty milti hai kya?');
    expect(o.responseText).not.toMatch(/VR arcade booking|headset hygiene/i);
  });
  it('Brain104 dual-maths mehfooz',async()=>{
    const o=await W('support worker $50 per hour hai 4 hours ka total kitna hoga, aur bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/200/); expect(o.responseText).toMatch(/510/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
