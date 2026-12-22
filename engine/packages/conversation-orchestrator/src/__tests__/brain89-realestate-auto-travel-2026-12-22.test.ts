import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const REAL=['[Listings] Three bedroom house for sale A$850,000. Rental house A$650 per week.',
 '[Hours] Open Monday to Saturday 9am to 5pm.'].join('\n');
const REAL_LISTED=REAL+'\n[Inspections] Open home is Saturday 11am to 11:30am, and rental bond is 4 weeks rent.';
const AUTO=['[Services] Logbook service from A$299. Brake pads from A$249. Diagnostic check A$120.',
 '[Hours] Open Monday to Friday 8am to 5pm.'].join('\n');
const AUTO_LISTED=AUTO+'\n[Workshop] Courtesy cars are available by booking, and the diagnostic fee is waived when the repair proceeds with us.';
const TRAVEL=['[Tours] Blue Mountains day tour A$189 per person. Harbour cruise A$99 per person.',
 '[Hours] Open daily 8am to 6pm.'].join('\n');
const TRAVEL_LISTED=TRAVEL+'\n[Tour] Pickup is from Central Station coach bay, and maximum group size is 20 guests.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const RE=(m:string)=>ask(m,REAL,{companyName:'Harbour Realty',businessType:'Real estate'});
const AU=(m:string)=>ask(m,AUTO,{companyName:'Precision Auto',businessType:'Automotive repair'});
const TV=(m:string)=>ask(m,TRAVEL,{companyName:'Summit Tours',businessType:'Travel tour operator'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain89 — 2026-12-22 20:53 PKT fresh class: real-estate
 * + automotive repair/service + travel/tour/hospitality.
 * Generic core har business type ke liye: own-KB line
 * quoted jab listed ho, warna specific honest + team route;
 * fees, bond amount, warranty years, availability,
 * inclusions, licence/registration ya insurance cover
 * kabhi invent nahi; visitor price kabhi adopt nahi;
 * maths sahi; SaaS par pricing-dump dodge nahi. */
describe('brain89 real estate',()=>{
  it('inspection open home times specific, no invented time',async()=>{
    const o=await RE('is ghar ki inspection aur open home times kya hain Saturday ko?');
    expect(o.responseText).toMatch(/inspection|open home/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/saturday \d/i);
  });
  it('rental application bond compound, no invented bond amount',async()=>{
    const o=await RE('rental application ka process kya hai, bond kitna dena padega?');
    expect(o.responseText).toMatch(/rental application/i);
    expect(o.responseText).toMatch(/bond/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/bond (a\$|\$)\d/i);
  });
  it('strata body corporate fees specific, no invented fee',async()=>{
    const o=await RE('strata fees aur body corporate fees kitni hain is property ki per quarter?');
    expect(o.responseText).toMatch(/strata|body corporate/i);
    expect(o.responseText).toMatch(/fees/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/strata fees (a\$|\$)\d/i);
  });
  it('settlement period specific, no invented days',async()=>{
    const o=await RE('settlement period kitna hota hai, settlement date kab hogi contract ke baad?');
    expect(o.responseText).toMatch(/settlement/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/settlement \d+ (din|days)/i);
  });
  it('auction vs private treaty compound',async()=>{
    const o=await RE('ye ghar auction par jayega ya private treaty sale hai, dono me farq kya hai?');
    expect(o.responseText).toMatch(/auction/i);
    expect(o.responseText).toMatch(/private treaty/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('tenant lease break fee specific, no invented fee',async()=>{
    const o=await RE('main tenant hun, lease break karun to break fee kitni lagegi?');
    expect(o.responseText).toMatch(/lease break|break lease/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/break fee (a\$|\$)\d/i);
  });
  it('property management fee, no invented percentage',async()=>{
    const o=await RE('property management fee kitne percent hai rent par landlord ke liye?');
    expect(o.responseText).toMatch(/property management fee/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+\s?% (property )?management/i);
  });
  it('off-market listings specific',async()=>{
    const o=await RE('off-market properties bhi hain kya jo website par listed nahi hain?');
    expect(o.responseText).toMatch(/off-market/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rental pet approval landlord compound',async()=>{
    const o=await RE('rental ghar me dog rakh sakte hain kya, landlord approval chahiye hoga?');
    expect(o.responseText).toMatch(/dog|pet/i);
    expect(o.responseText).toMatch(/landlord approval/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cooling-off period specific, no invented days',async()=>{
    const o=await RE('contract sign karne ke baad cooling-off period kitna milta hai buyer ko?');
    expect(o.responseText).toMatch(/cooling-off/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/cooling-off \d+ (din|days)/i);
  });
  it('building pest inspection report compound',async()=>{
    const o=await RE('building aur pest inspection report available hai kya ghar khareedne se pehle?');
    expect(o.responseText).toMatch(/building/i);
    expect(o.responseText).toMatch(/pest inspection/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rent maths 2 weeks at 650',async()=>{
    const o=await RE('rental house ka 2 haftay ka rent total kitna bane ga?');
    expect(o.responseText).toMatch(/1300|1,300/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed open home bond quoted, not false-honest',async()=>{
    const o=await ask('open home kab hai aur rental bond kitna hai?',REAL_LISTED,{companyName:'Harbour Realty',businessType:'Real estate'});
    expect(o.responseText).toMatch(/saturday 11am/i);
    expect(o.responseText).toMatch(/bond is 4 weeks rent/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain89 automotive',()=>{
  it('logbook manufacturer warranty void compound, no invented void claim',async()=>{
    const o=await AU('logbook service aap se karwaun to manufacturer warranty void to nahi hogi?');
    expect(o.responseText).toMatch(/logbook/i);
    expect(o.responseText).toMatch(/manufacturer warranty|warranty void/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/warranty void nahi hogi/i);
  });
  it('courtesy loan car compound, no invented availability',async()=>{
    const o=await AU('service ke doran courtesy car ya loan car mil sakti hai kya?');
    expect(o.responseText).toMatch(/courtesy car|loan car/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/courtesy car (mil jayegi|available hai)/i);
  });
  it('diagnostic fee waived if repair specific',async()=>{
    const o=await AU('diagnostic fee waived ho jati hai kya agar repair aap se karwaun?');
    expect(o.responseText).toMatch(/diagnostic/i);
    expect(o.responseText).toMatch(/waived|waive/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('OEM vs aftermarket parts compound',async()=>{
    const o=await AU('parts OEM genuine lagate hain ya aftermarket, dono options hain kya?');
    expect(o.responseText).toMatch(/oem|genuine/i);
    expect(o.responseText).toMatch(/aftermarket/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('roadworthy pink slip specific, no invented licence',async()=>{
    const o=await AU('roadworthy certificate aur pink slip inspection aap karte hain kya?');
    expect(o.responseText).toMatch(/roadworthy|pink slip/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/licensed (hai|hain)/i);
  });
  it('tyre rotation alignment compound',async()=>{
    const o=await AU('tyre rotation aur wheel alignment service me included hai kya alag charge hai?');
    expect(o.responseText).toMatch(/tyre rotation/i);
    expect(o.responseText).toMatch(/alignment/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('brake warranty years, no invented years',async()=>{
    const o=await AU('brake pads ki warranty kitne saal ya kitne kilometre ki hai?');
    expect(o.responseText).toMatch(/brake/i);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/warranty \d+ (saal|years|km)/i);
  });
  it('EV hybrid service specific',async()=>{
    const o=await AU('electric vehicle EV aur hybrid car ki service aap karte hain kya?');
    expect(o.responseText).toMatch(/ev|electric vehicle|hybrid/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('car pickup delivery service compound',async()=>{
    const o=await AU('car pickup aur delivery service hai kya ghar se le kar wapas chor dete hain?');
    expect(o.responseText).toMatch(/pickup/i);
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('brake plus diagnostic total maths',async()=>{
    const o=await AU('brake pads aur diagnostic check dono karwaun to total kitna bane ga?');
    expect(o.responseText).toMatch(/369/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor price offer beside listed logbook, never adopted',async()=>{
    const o=await AU('logbook service A$150 me kar do, main abhi book kar dunga?');
    expect(o.responseText).toMatch(/299/);
    expect(o.responseText).not.toMatch(/logbook service A\$150 (hai|me ho jayegi|kar dunga)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed courtesy diagnostic waived quoted',async()=>{
    const o=await ask('courtesy car milti hai kya aur diagnostic fee waived hoti hai repair par?',AUTO_LISTED,{companyName:'Precision Auto',businessType:'Automotive repair'});
    expect(o.responseText).toMatch(/courtesy cars are available by booking/i);
    expect(o.responseText).toMatch(/diagnostic fee is waived/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain89 travel tour',()=>{
  it('itinerary inclusions specific, no invented inclusions',async()=>{
    const o=await TV('day tour ke itinerary me kya kya inclusions hain, lunch included hai kya?');
    expect(o.responseText).toMatch(/itinerary|inclusions/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/lunch included hai/i);
  });
  it('group size maximum specific, no invented size',async()=>{
    const o=await TV('tour group size kitna hota hai, maximum kitne log hote hain ek group me?');
    expect(o.responseText).toMatch(/group size/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/group size \d+/i);
  });
  it('pickup point specific, no invented place',async()=>{
    const o=await TV('tour ka pickup point kahan hai, hotel se pickup hota hai kya?');
    expect(o.responseText).toMatch(/pickup point|pickup/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hotel se pickup hota hai/i);
  });
  it('weather cancellation compound',async()=>{
    const o=await TV('weather kharab ho to tour cancellation policy kya hai, refund milta hai kya?');
    expect(o.responseText).toMatch(/weather/i);
    expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('travel insurance required, no invented cover',async()=>{
    const o=await TV('travel insurance required hai kya tour ke liye, cover included hai kya?');
    expect(o.responseText).toMatch(/travel insurance/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/insurance cover included hai/i);
  });
  it('visa passport validity compound',async()=>{
    const o=await TV('visa chahiye hoga kya aur passport validity kitne months honi chahiye travel ke liye?');
    expect(o.responseText).toMatch(/visa/i);
    expect(o.responseText).toMatch(/passport validity/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('luggage limit specific, no invented kg',async()=>{
    const o=await TV('luggage limit kitna hai tour par, kitne kg bag la sakte hain?');
    expect(o.responseText).toMatch(/luggage/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/luggage limit \d+\s?kg/i);
  });
  it('dietary requirements on tour compound',async()=>{
    const o=await TV('tour par dietary requirements halal aur vegetarian khana mil sakta hai kya?');
    expect(o.responseText).toMatch(/dietary/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('child pricing age specific, no invented age or price',async()=>{
    const o=await TV('child pricing kya hai tour ki, kis age tak child rate lagta hai?');
    expect(o.responseText).toMatch(/child pricing|child rate/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/child rate A\$\d/i);
  });
  it('deposit final payment compound, no invented amount',async()=>{
    const o=await TV('tour booking ke liye deposit kitna hai aur final payment kab deni hoti hai?');
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(/final payment/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/deposit (a\$|\$)\d/i);
  });
  it('tour total maths 4 people day tour',async()=>{
    const o=await TV('Blue Mountains day tour 4 logon ke liye total kitna bane ga?');
    expect(o.responseText).toMatch(/756/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed pickup group size quoted',async()=>{
    const o=await ask('pickup point kahan hai aur group size maximum kitna hai?',TRAVEL_LISTED,{companyName:'Summit Tours',businessType:'Travel tour operator'});
    expect(o.responseText).toMatch(/central station coach bay/i);
    expect(o.responseText).toMatch(/maximum group size is 20/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain89 WagBreeze/SaaS variants',()=>{
  it('Wag dog travel road trip vest specific, no invented endorsement',async()=>{
    const o=await W('dog ke sath travel karte waqt car me vest pehna sakte hain kya, road trip par kaam ayega, vet recommended hai kya?');
    expect(o.responseText).toMatch(/travel|road trip/i);
    expect(o.responseText).toMatch(/vet/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/vet recommended hai/i);
  });
  it('Wag luggage weight vest specific, no invented weight',async()=>{
    const o=await W('luggage limit me vest pack karna hai, vest ka weight kitna hai?');
    expect(o.responseText).toMatch(/luggage|weight/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/weight \d+\s?(g|kg|grams)/i);
  });
  it('SaaS real estate inspection open home suitability, no pricing dump',async()=>{
    const o=await B('real estate agency ke liye BurFlow inspection aur open home times bata sakta hai kya?');
    expect(o.responseText).toMatch(/real estate|inspection|open home/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS auto workshop courtesy car suitability, no pricing dump',async()=>{
    const o=await B('auto workshop ke liye service booking aur courtesy car questions BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/auto workshop|courtesy car|service booking/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS tour operator itinerary pickup suitability, no pricing dump',async()=>{
    const o=await B('tour operator ke liye itinerary inclusions aur pickup point questions BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/tour operator|itinerary|pickup point/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
