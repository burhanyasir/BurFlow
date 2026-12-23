import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const PEST=['[Pest control] General pest spray from A$180.',
 '[Services] Pest control and termite inspections.','[Hours] Open Monday to Saturday 8am to 5pm.'].join('\n');
const PEST_LISTED=PEST+'\n[Pest terms] Termite inspection with a thermal camera is available. Termite treatment warranty is 5 years. Children and pets should stay out for 2 hours after spraying. Free re-spray is available if cockroaches return within 30 days.';
const POOL=['[Pool service] Regular pool service A$70 per visit.',
 '[Services] Pool cleaning and equipment repairs.','[Hours] Open Monday to Friday 8am to 4pm.'].join('\n');
const POOL_LISTED=POOL+'\n[Pool terms] Green pool recovery is available. Salt chlorinator cell cleaning is available. Chemical balance is included in regular pool service. Filter backwash is included in regular pool service. Pool leak detection is available.';
const LAND=['[Landscaping] Garden maintenance from A$90 per visit.',
 '[Services] Landscaping and garden maintenance.','[Hours] Open Monday to Friday 7am to 4pm.'].join('\n');
const LAND_LISTED=LAND+'\n[Landscaping terms] Retaining wall construction is available. Artificial turf installation is available. Hedge trimming is available. Green waste removal is included in garden maintenance.';
const PAINT=['[Painting] Interior painting from A$450 per room.',
 '[Services] Interior and exterior painting.','[Hours] Open Monday to Saturday 7am to 5pm.'].join('\n');
const PAINT_LISTED=PAINT+'\n[Painting terms] Wall patching is included before painting. Primer is included before painting. Peeling paint guarantee is 3 years.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const PE=(m:string)=>ask(m,PEST,{companyName:'SafeHome Pest Control',businessType:'Pest control'});
const PO=(m:string)=>ask(m,POOL,{companyName:'ClearWater Pools',businessType:'Pool service'});
const LA=(m:string)=>ask(m,LAND,{companyName:'GreenScape Landscaping',businessType:'Landscaping'});
const PA=(m:string)=>ask(m,PAINT,{companyName:'FreshCoat Painting',businessType:'Painter'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain96 — 2026-12-23 00:53 PKT fresh class: home
 * improvement specific sub-services (brain85 auto/cleaning/
 * events, brain88 childcare/pet/trades, brain92 cleaning/
 * removalist/events, brain95 plumber/electrician/roofing/
 * HVAC pehle se hain). Generic core: own-KB line quoted jab
 * listed, warna specific honest + team route; invented
 * price/warranty/guarantee/arrival-time/feed-in-rate/
 * licence/availability kabhi nahi; maths sahi. */
describe('brain96 pest termite pool',()=>{
  it('termite thermal camera + treatment warranty compound, no invented years',async()=>{
    const o=await PE('termite inspection mein thermal camera use hota hai kya, aur termite treatment ki warranty kitne saal ki milti hai?');
    expect(o.responseText).toMatch(/thermal camera/i);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/warranty[^.]{0,30}\d+\s*(saal|years?)/i);
  });
  it('spray re-entry kids pets + cockroach free re-spray compound, no invented hours',async()=>{
    const o=await PE('pest control spray ke baad bachon aur pets ko kitni dair bahar rakhna padta hai, aur cockroach wapas aaye to free re-spray hota hai kya?');
    expect(o.responseText).toMatch(/spray/i);
    expect(o.responseText).toMatch(/re-spray/i);
    expect(o.responseText).toMatch(/cockroach/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+\s*(ghante|hours?)\s*(bahar|out)/i);
  });
  it('listed pest thermal warranty re-entry re-spray quoted',async()=>{
    const o=await ask('thermal camera termite inspection, termite treatment warranty, spray ke baad bachay pets bahar, aur cockroach free re-spray sab bata dein?',PEST_LISTED,{companyName:'SafeHome Pest Control',businessType:'Pest control'});
    expect(o.responseText).toMatch(/thermal camera/i);
    expect(o.responseText).toMatch(/5 years/i);
    expect(o.responseText).toMatch(/2 hours/i);
    expect(o.responseText).toMatch(/re-spray/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('green pool recovery + salt chlorinator cell clean compound, no invented days',async()=>{
    const o=await PO('pool green ho gaya hai, green pool recovery mein kitne din lagte hain aur salt chlorinator cell clean bhi kar dete hain kya?');
    expect(o.responseText).toMatch(/green pool/i);
    expect(o.responseText).toMatch(/chlorinator/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/recovery[^.]{0,30}\d+\s*(din|days?)/i);
  });
  it('pool chemical balance + filter backwash + leak detection compound',async()=>{
    const o=await PO('regular pool service mein chemical balance aur filter backwash shamil hota hai kya, aur pool leak detection bhi karte hain kya?');
    expect(o.responseText).toMatch(/chemical/i);
    expect(o.responseText).toMatch(/backwash/i);
    expect(o.responseText).toMatch(/leak detection/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed pool recovery chlorinator chemical backwash leak quoted',async()=>{
    const o=await ask('green pool recovery, salt chlorinator cell cleaning, chemical balance, filter backwash aur pool leak detection sab hota hai kya?',POOL_LISTED,{companyName:'ClearWater Pools',businessType:'Pool service'});
    expect(o.responseText).toMatch(/green pool/i);
    expect(o.responseText).toMatch(/chlorinator/i);
    expect(o.responseText).toMatch(/chemical/i);
    expect(o.responseText).toMatch(/backwash/i);
    expect(o.responseText).toMatch(/leak detection/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain96 landscaping locksmith garage',()=>{
  it('retaining wall + artificial turf + council approval compound',async()=>{
    const o=await LA('landscaping mein retaining wall aur artificial turf dono karte hain kya, aur council approval ki zaroorat padti hai kya retaining wall ke liye?');
    expect(o.responseText).toMatch(/retaining wall/i);
    expect(o.responseText).toMatch(/artificial turf/i);
    expect(o.responseText).toMatch(/council/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hedge trimming + green waste removal included or separate compound',async()=>{
    const o=await LA('garden maintenance mein hedge trimming aur green waste removal shamil hai kya, ya alag charge lagta hai?');
    expect(o.responseText).toMatch(/hedge trimming/i);
    expect(o.responseText).toMatch(/green waste/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed landscaping retaining turf hedge green waste quoted',async()=>{
    const o=await ask('retaining wall, artificial turf, hedge trimming aur green waste removal sab hota hai kya?',LAND_LISTED,{companyName:'GreenScape Landscaping',businessType:'Landscaping'});
    expect(o.responseText).toMatch(/retaining wall/i);
    expect(o.responseText).toMatch(/artificial turf/i);
    expect(o.responseText).toMatch(/hedge trimming/i);
    expect(o.responseText).toMatch(/green waste/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('locksmith emergency lockout arrival + rekey old key compound, no invented time',async()=>{
    const o=await W('locksmith raat ko emergency lockout mein kitni dair mein aa jata hai, aur lock rekey karne se purani chabi kaam karna band kar deti hai kya?');
    expect(o.responseText).toMatch(/lockout/i);
    expect(o.responseText).toMatch(/rekey/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+\s*(minutes?|minut)\s*mein aa/i);
  });
  it('garage door spring + roller to sectional convert + motor warranty compound',async()=>{
    const o=await W('garage door spring toot gaya hai, roller door ko sectional door mein convert kar sakte hain kya aur motor warranty kitni hoti hai?');
    expect(o.responseText).toMatch(/spring/i);
    expect(o.responseText).toMatch(/sectional/i);
    expect(o.responseText).toMatch(/motor warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/motor warranty[^.]{0,30}\d+\s*(saal|years?)/i);
  });
});
describe('brain96 flooring painting fencing solar',()=>{
  it('hybrid vs laminate water + carpet remove dispose compound',async()=>{
    const o=await W('hybrid flooring aur laminate flooring mein pani se konsa zyada kharab hota hai, aur purana carpet remove karke dispose bhi kar dete hain kya?');
    expect(o.responseText).toMatch(/hybrid/i);
    expect(o.responseText).toMatch(/laminate/i);
    expect(o.responseText).toMatch(/carpet/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('painting wall patching + primer + peeling guarantee compound, no invented guarantee',async()=>{
    const o=await PA('ghar ki painting mein pehle wall patching aur primer shamil hota hai kya, aur paint peeling ki guarantee milti hai kya?');
    expect(o.responseText).toMatch(/patching/i);
    expect(o.responseText).toMatch(/primer/i);
    expect(o.responseText).toMatch(/peeling/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/guarantee[^.]{0,30}\d+\s*(saal|years?)/i);
  });
  it('listed painting patching primer peeling quoted',async()=>{
    const o=await ask('wall patching, primer aur paint peeling guarantee sab bata dein?',PAINT_LISTED,{companyName:'FreshCoat Painting',businessType:'Painter'});
    expect(o.responseText).toMatch(/patching/i);
    expect(o.responseText).toMatch(/primer/i);
    expect(o.responseText).toMatch(/3 years/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('colorbond vs timber fencing durability + neighbour cost-share notice compound',async()=>{
    const o=await W('colorbond fencing aur timber fencing mein konsi zyada dair chalti hai, aur padosi ke saath cost share karne ka notice bhi bhej dete hain kya?');
    expect(o.responseText).toMatch(/colorbond/i);
    expect(o.responseText).toMatch(/timber/i);
    expect(o.responseText).toMatch(/cost share|padosi|neighbour/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+\s*(saal|years?)\s*(chalti|chalega|lasts?)/i);
  });
  it('solar battery bill zero guarantee + feed-in tariff compound, never invented',async()=>{
    const o=await W('solar panels ke saath battery lagane se bijli ka bill zero ho jayega kya, aur feed-in tariff kitna milta hai?');
    expect(o.responseText).toMatch(/battery|bill/i);
    expect(o.responseText).toMatch(/feed-in/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/bill zero ho jayega|zero bill (ki )?guarantee (hai|milti)/i);
    expect(o.responseText).not.toMatch(/feed-in[^.]{0,30}\d+\s*(c|cent)/i);
  });
  it('security camera installation + alarm monitoring compound',async()=>{
    const o=await W('security camera installation aur alarm monitoring dono karte hain kya ghar ke liye?');
    expect(o.responseText).toMatch(/camera/i);
    expect(o.responseText).toMatch(/alarm monitoring/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('blinds measure and quote free + blockout bedroom compound, no invented free',async()=>{
    const o=await W('blinds ka measure and quote free hota hai kya, aur blockout blinds bedroom ke liye milte hain kya?');
    expect(o.responseText).toMatch(/measure/i);
    expect(o.responseText).toMatch(/blockout/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/measure and quote free (hai|hota hai)/i);
  });
});
describe('brain96 wagbreeze saas variants maths',()=>{
  it('WagBreeze termite thermal warranty honest, no product dump',async()=>{
    const o=await W('termite inspection mein thermal camera aur termite treatment warranty yahan milti hai kya?');
    expect(o.responseText).toMatch(/thermal camera/i);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toMatch(/plush|squeaky|cooling vest/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + termite compound keeps exchange',async()=>{
    const o=await W('dog cooling vest ka size exchange aur termite inspection thermal camera dono bata dein?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days|30 din/i);
    expect(o.responseText).toMatch(/thermal camera/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze visitor maths pool 70x4=280 + chemicals honest',async()=>{
    const o=await W('agar pool service $70 per visit ho aur mahine mein 4 visits hon to total kitna hoga, aur chemicals us me shamil hain kya?');
    expect(o.responseText).toMatch(/280/);
    expect(o.responseText).toMatch(/chemical/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pest termite warranty re-spray capability, no pricing dump',async()=>{
    const o=await B('pest control company ke liye BurFlow termite warranty aur re-spray guarantee ke sawal handle karega kya, warranty invent kiye baghair?');
    expect(o.responseText).toMatch(/termite/i);
    expect(o.responseText).toMatch(/re-spray/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/warranty[^.]{0,30}\d+\s*(saal|years?)/i);
  });
  it('SaaS pool green recovery chlorinator capability, no pricing dump',async()=>{
    const o=await B('pool service business ki website par green pool recovery aur chlorinator sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/green pool/i);
    expect(o.responseText).toMatch(/chlorinator/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS landscaping retaining council capability, no pricing dump',async()=>{
    const o=await B('landscaping company ke liye retaining wall council approval ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/retaining wall/i);
    expect(o.responseText).toMatch(/council/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS locksmith lockout arrival capability, no invented time, no pricing dump',async()=>{
    const o=await B('locksmith emergency lockout arrival time ke sawal widget bata sakta hai kya, time invent kiye baghair?');
    expect(o.responseText).toMatch(/lockout/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(/\d+\s*(minutes?|minut)\s*mein/i);
  });
  it('SaaS garage spring motor warranty capability, no pricing dump',async()=>{
    const o=await B('garage door company ke liye spring repair aur motor warranty sawal handle honge kya?');
    expect(o.responseText).toMatch(/spring/i);
    expect(o.responseText).toMatch(/motor warranty/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS flooring hybrid laminate capability, no pricing dump',async()=>{
    const o=await B('flooring store ke liye hybrid vs laminate comparison sawal BurFlow jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/hybrid/i);
    expect(o.responseText).toMatch(/laminate/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS painting primer patching capability, no pricing dump',async()=>{
    const o=await B('painting company ke liye primer aur patching shamil hai ya nahi, ye sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/primer/i);
    expect(o.responseText).toMatch(/patching/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business fencing solar alag knowledge, no pricing dump',async()=>{
    const o=await B('fencing company aur solar installer dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS solar battery bill zero guarantee capability honest, no pricing dump',async()=>{
    const o=await B('solar battery se bill zero hone ki guarantee mangne wale visitor ko widget kya jawab dega, guarantee dega kya?');
    expect(o.responseText).toMatch(/guarantee|bill/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(/guarantee (hai|milti hai|de sakte hain|dega)/i);
  });
  it('SaaS security camera alarm monitoring capability, no pricing dump',async()=>{
    const o=await B('security camera installation aur alarm monitoring ke sawal BurFlow handle karega kya security company ke liye?');
    expect(o.responseText).toMatch(/camera/i);
    expect(o.responseText).toMatch(/alarm monitoring/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS blinds measure quote blockout capability, no pricing dump',async()=>{
    const o=await B('blinds measure and quote free hota hai kya, aur blockout blinds bedroom ke liye milte hain kya, ye sawal widget bata sakta hai kya?');
    expect(o.responseText).toMatch(/measure/i);
    expect(o.responseText).toMatch(/blockout/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('listed pool per-visit maths 4x70=280',async()=>{
    const o=await PO('mahine mein 4 visits ka total kitna hoga regular pool service ka?');
    expect(o.responseText).toMatch(/280/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated chemicals guard: chemicals nahi sirf visits total',async()=>{
    const o=await PO('chemicals nahi chahiye, sirf 4 visits ka total kitna hoga agar ek visit $70 ka ho?');
    expect(o.responseText).toMatch(/280/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed compound pool full',async()=>{
    const o=await ask('green pool recovery, chlorinator cell cleaning, chemical balance, filter backwash, pool leak detection sab bata dein?',POOL_LISTED,{companyName:'ClearWater Pools',businessType:'Pool service'});
    expect(o.responseText).toMatch(/green pool/i);
    expect(o.responseText).toMatch(/chlorinator/i);
    expect(o.responseText).toMatch(/chemical/i);
    expect(o.responseText).toMatch(/backwash/i);
    expect(o.responseText).toMatch(/leak detection/i);
  });
});
