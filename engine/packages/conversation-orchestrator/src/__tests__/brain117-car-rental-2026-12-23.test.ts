import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CAR=['[Hire car] Hire car A$70 per day.','[Additional driver] Additional driver A$15 per driver.',
 '[Services] Car rental vehicles for hire.','[Hours] Rental desk open Monday to Friday 8am to 6pm.'].join('\n');
const CAR_LISTED=CAR+'\n[Car rental services] Car rental vehicles are available to hire. Hire car per day rates are shown on our rates page. A security bond deposit hold is explained on our rental terms page. A credit card is required for the security bond. Rental insurance excess is shown on our rental terms page. Excess reduction options are shown on our rental terms page. A full licence is required to hire a car. Provisional licence eligibility is explained on our rental terms page. International licence eligibility is explained on our rental terms page. A young driver surcharge may apply and is shown on our rental terms page. Additional drivers can be added and are shown on our rental terms page. Unlimited kilometres are shown on our rental terms page. Kilometre limits are shown on our rental terms page. Our fuel policy requires the car returned with a full tank. Airport pickup is available for hire cars. One-way drop options are shown on our rental terms page. Child seats can be hired with a rental car. GPS hire is available with a rental car. Toll passes are available with a rental car. Late return charges are shown on our rental terms page. Breakdown roadside cover is explained in our rental terms. Car rental bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,CAR,{companyName:'OzDrive Rentals',businessType:'Car Rental'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain117 — 2026-12-23 15:53 PKT: fresh class car
 * rental / hire car (car rental/hire car/rent a car/
 * vehicle hire 0, unlimited kilometres/kilometre limit
 * 0, young/additional driver 0, one-way/airport pickup
 * 0, security bond/deposit hold 0, full/provisional/
 * international licence 0, child seat/GPS/toll pass 0
 * non-test tip a04609f; neighbours insurance excess
 * (car insurance claim), mechanic/logbook, dog car
 * hammock/seat cover, store pickup, returns/exchange
 * par rental shape NAHI). Generic core: own-KB line
 * quoted jab listed, warna specific honest + team
 * route; invented rate/bond/excess/guarantee/free/
 * timeframe/eligibility/age/km limit kabhi nahi. */
describe('brain117 car rental core',()=>{
  it('car rental availability + per day rate compound, no hammock hijack',async()=>{
    const o=await S('car rental par gaari hire kar sakte hain kya, per day rate kitna hai?');
    expect(o.responseText).toMatch(/car rental|hire car/i); expect(o.responseText).toMatch(/per day rate|rate/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('security bond deposit hold + credit card compound',async()=>{
    const o=await S('hire car ke liye security bond ya deposit hold kitna hota hai, credit card lazmi hai kya?');
    expect(o.responseText).toMatch(/security bond|deposit hold/i); expect(o.responseText).toMatch(/credit card/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rental insurance excess + excess reduction compound, no hammock hijack',async()=>{
    const o=await S('rental car ka insurance excess kitna hai, excess reduction le sakte hain kya?');
    expect(o.responseText).toMatch(/insurance excess|excess/i); expect(o.responseText).toMatch(/excess reduction/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('full licence + provisional licence compound honest',async()=>{
    const o=await S('car hire ke liye full licence chahiye kya, provisional licence par gaari mil sakti hai kya?');
    expect(o.responseText).toMatch(/full licence/i); expect(o.responseText).toMatch(/provisional licence/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('international licence + young driver surcharge compound',async()=>{
    const o=await S('international licence par hire car mil sakti hai kya, young driver surcharge lagta hai kya?');
    expect(o.responseText).toMatch(/international licence/i); expect(o.responseText).toMatch(/young driver/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('young driver + additional driver compound',async()=>{
    const o=await S('young driver surcharge lagta hai kya, additional driver add kar sakte hain kya?');
    expect(o.responseText).toMatch(/young driver/i); expect(o.responseText).toMatch(/additional driver/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unlimited kilometres vs kilometre limit compound honest',async()=>{
    const o=await S('unlimited kilometres milte hain kya rental mein, ya kilometre limit hoti hai?');
    expect(o.responseText).toMatch(/unlimited kilometres/i); expect(o.responseText).toMatch(/kilometre limit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fuel policy full tank compound, no refund policy hijack',async()=>{
    const o=await S('fuel policy kya hai, gaari full tank wapis karni padti hai kya?');
    expect(o.responseText).toMatch(/fuel policy/i); expect(o.responseText).toMatch(/full tank/i);
    expect(o.responseText).not.toMatch(/refund policy/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('airport pickup + one-way drop compound, no store pickup hijack',async()=>{
    const o=await S('airport pickup milta hai kya hire car ka, one-way drop doosre sheher kar sakte hain kya?');
    expect(o.responseText).toMatch(/airport pickup/i); expect(o.responseText).toMatch(/one-way/i);
    expect(o.responseText).not.toMatch(/store pickup/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('child seat + GPS hire + toll pass compound, no seat cover hijack',async()=>{
    const o=await S('child seat aur GPS hire kar sakte hain kya, toll pass bhi milta hai kya?');
    expect(o.responseText).toMatch(/child seat/i); expect(o.responseText).toMatch(/GPS/i);
    expect(o.responseText).toMatch(/toll pass/i);
    expect(o.responseText).not.toMatch(/seat cover/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('late return charge + breakdown roadside cover compound, no exchange hijack',async()=>{
    const o=await S('late return par extra charge lagta hai kya, breakdown ho jaye to roadside cover milta hai kya?');
    expect(o.responseText).toMatch(/late return/i); expect(o.responseText).toMatch(/breakdown|roadside/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed bond excess licence quoted',async()=>{
    const o=await ask('security bond, rental insurance excess, full licence aur provisional licence sab bata dein?',CAR_LISTED,{companyName:'OzDrive Rentals',businessType:'Car Rental'});
    expect(o.responseText).toMatch(/security bond/i); expect(o.responseText).toMatch(/full licence is required/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain117 car rental terms',()=>{
  it('listed unlimited kilometres fuel airport child seat quoted',async()=>{
    const o=await ask('unlimited kilometres, fuel policy full tank, airport pickup aur child seat sab bata dein?',CAR_LISTED,{companyName:'OzDrive Rentals',businessType:'Car Rental'});
    expect(o.responseText).toMatch(/unlimited kilometres/i); expect(o.responseText).toMatch(/full tank/i);
    expect(o.responseText).toMatch(/airport pickup is available/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed young additional driver one-way late return quoted',async()=>{
    const o=await ask('young driver surcharge, additional driver, one-way drop aur late return charge sab bata dein?',CAR_LISTED,{companyName:'OzDrive Rentals',businessType:'Car Rental'});
    expect(o.responseText).toMatch(/young driver/i); expect(o.responseText).toMatch(/one-way/i);
    expect(o.responseText).toMatch(/late return/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('insurance excess pakka honest, no human handoff hijack',async()=>{
    const o=await B('insurance excess pakka mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/excess/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('unlimited kilometres guarantee honest, no generic garanti dump',async()=>{
    const o=await B('unlimited kilometres ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/unlimited kilometres/i); expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain117 wagbreeze/saas variants',()=>{
  it('WagBreeze car rental rate + bond, no hammock hijack',async()=>{
    const o=await W('car rental par gaari hire kar sakte hain kya, per day rate kitna hai aur security bond kitna hota hai?');
    expect(o.responseText).toMatch(/per day rate|rate/i); expect(o.responseText).toMatch(/security bond/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + car rental booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur car rental booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/car rental booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS car rental capability, no pricing dump',async()=>{
    const o=await B('car rental business ke liye BurFlow hire car rate aur security bond ke sawal handle karega kya, rate invent kiye baghair?');
    expect(o.responseText).toMatch(/hire car rate|rate/i); expect(o.responseText).toMatch(/security bond/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business car rental + pet store alag knowledge',async()=>{
    const o=await B('car rental aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS young additional driver surcharge, no generic surcharge dump',async()=>{
    const o=await B('young driver aur additional driver surcharge ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/young driver/i); expect(o.responseText).toMatch(/additional driver/i);
    expect(o.responseText).not.toMatch(/emergency surcharge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS full provisional licence, no widget dump',async()=>{
    const o=await B('full licence aur provisional licence ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/full licence/i); expect(o.responseText).toMatch(/provisional licence/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS airport one-way child seat, no seats dump',async()=>{
    const o=await B('airport pickup, one-way drop aur child seat ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/airport pickup/i); expect(o.responseText).toMatch(/child seat/i);
    expect(o.responseText).not.toMatch(/seats ya team/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS late return breakdown + fuel policy, no pricing dump',async()=>{
    const o=await B('late return charge aur breakdown cover ka sawal widget handle karega kya, fuel policy full tank wali baat bhi?');
    expect(o.responseText).toMatch(/late return/i); expect(o.responseText).toMatch(/fuel policy/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (rental hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/security bond|unlimited kilometres|young driver/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain117 maths',()=>{
  it('visitor-premise per-day maths + security bond honest',async()=>{
    const o=await B('agar hire car $70 per day ho aur 4 din hire ho to total kitna hoga, aur security bond us me shamil hai kya?');
    expect(o.responseText).toMatch(/280/); expect(o.responseText).toMatch(/security bond/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-driver maths + excess reduction honest',async()=>{
    const o=await B('agar additional driver $15 per driver ho aur 2 additional drivers hon to total kitna hoga, aur excess reduction us me shamil hai kya?');
    expect(o.responseText).toMatch(/\b30\b/); expect(o.responseText).toMatch(/excess reduction/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-day maths',async()=>{
    const o=await S('hire car 4 days ka total kitna hoga?');
    expect(o.responseText).toMatch(/280/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-driver maths',async()=>{
    const o=await S('additional driver 2 drivers ka total kitna hoga?');
    expect(o.responseText).toMatch(/\b30\b/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated security bond guard: maths only, no bond shape',async()=>{
    const o=await B('agar hire car $70 per day ho aur 4 din hire ho to total kitna hoga, security bond nahi chahiye?');
    expect(o.responseText).toMatch(/280/);
    expect(o.responseText).not.toMatch(/security bond[^.]*listed nahi/i);
  });
  it('negated excess reduction guard: maths only, no excess reduction shape',async()=>{
    const o=await B('agar additional driver $15 per driver ho aur 2 additional drivers hon to total kitna hoga, excess reduction nahi chahiye?');
    expect(o.responseText).toMatch(/\b30\b/);
    expect(o.responseText).not.toMatch(/excess reduction[^.]*listed nahi/i);
  });
});
describe('brain117 neighbour guards',()=>{
  it('mechanic logbook service neighbour par rental shape NAHI',async()=>{
    const o=await W('meri gaari ka logbook service karwana hai, mechanic workshop mein kab time milega?');
    expect(o.responseText).not.toMatch(/security bond|unlimited kilometres|young driver|child seat/i);
  });
  it('car insurance claim excess neighbour par rental shape NAHI',async()=>{
    const o=await B('car insurance claim mein excess kitna payable hota hai, insurer approval chahiye kya?');
    expect(o.responseText).not.toMatch(/rental insurance excess|security bond|unlimited kilometres/i);
  });
  it('dog car hammock seat cover purchase neighbour par rental shape NAHI',async()=>{
    const o=await W('dog car hammock seat cover kitne ka hai, seat cover waterproof hai kya?');
    expect(o.responseText).not.toMatch(/security bond|child seat|unlimited kilometres/i);
  });
  it('store pickup neighbour par rental shape NAHI',async()=>{
    const o=await W('store pickup kar sakte hain kya, order pickup kahan se hoga?');
    expect(o.responseText).not.toMatch(/airport pickup|security bond|one-way drop/i);
  });
  it('migration neighbour par rental shape NAHI',async()=>{
    const o=await B('student visa ke liye apply kar sakte hain kya, partner visa bhi handle karte hain kya aap?');
    expect(o.responseText).not.toMatch(/security bond|unlimited kilometres|young driver/i);
  });
  it('art classes neighbour par rental shape NAHI',async()=>{
    const o=await B('bachon ke liye kids art classes milti hain kya, pottery classes bhi hoti hain kya?');
    expect(o.responseText).not.toMatch(/security bond|unlimited kilometres|young driver/i);
  });
  it('childcare neighbour par rental shape NAHI',async()=>{
    const o=await B('childcare enrolment kis age se shuru hoti hai, babies aur toddlers rooms hain kya?');
    expect(o.responseText).not.toMatch(/security bond|unlimited kilometres|young driver/i);
  });
  it('dog vest neighbour par rental shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/security bond|car rental booking|unlimited kilometres/i);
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
