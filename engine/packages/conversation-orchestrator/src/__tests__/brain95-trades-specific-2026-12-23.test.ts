import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const PLUMB=['[Plumbing] Blocked drain clearing from A$220. Labour A$110 per hour.',
 '[Services] Plumbing, blocked drains and hot water.','[Hours] Open Monday to Saturday 7am to 5pm.'].join('\n');
const PLUMB_LISTED=PLUMB+'\n[Plumbing terms] CCTV drain camera inspection is available. Pipe relining is available without digging up the driveway. Backflow prevention testing with a compliance certificate is available. Electronic leak detection is available. Water pressure testing is available.';
const ELEC=['[Electrical] Downlight installation A$65 per downlight. Ceiling fan installation from A$180.',
 '[Services] Electrical work, lighting and ceiling fans.','[Hours] Open Monday to Friday 7am to 4pm.'].join('\n');
const ELEC_LISTED=ELEC+'\n[Electrical terms] Safety switch RCD testing is available. Smoke alarm compliance checks are available. EV charger installation is available. A certificate of compliance is provided for electrical work. Switchboard upgrades are available.';
const ROOF=['[Roofing] Roof leak repair from A$350.',
 '[Services] Roof repairs, gutters and re-roofing.','[Hours] Open Monday to Friday 8am to 5pm.'].join('\n');
const ROOF_LISTED=ROOF+'\n[Roofing terms] Colorbond re-roofing is available. Gutter replacement with new downpipes is available. Roof restoration is available. Asbestos roof removal is only done by licensed asbestos removalists.';
const HVAC=['[Air conditioning] Split system service A$149 per service.',
 '[Services] Split system and ducted air conditioning.','[Hours] Open Monday to Friday 8am to 5pm.'].join('\n');
const HVAC_LISTED=HVAC+'\n[Air conditioning terms] Ducted air conditioning installation is available. Zoning is available for ducted systems. Refrigerant regas is only done after a leak check. Smart thermostat installation is available.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const PL=(m:string)=>ask(m,PLUMB,{companyName:'FlowRight Plumbing',businessType:'Plumber'});
const EL=(m:string)=>ask(m,ELEC,{companyName:'SparkSafe Electrical',businessType:'Electrician'});
const RF=(m:string)=>ask(m,ROOF,{companyName:'TopCover Roofing',businessType:'Roofing contractor'});
const HV=(m:string)=>ask(m,HVAC,{companyName:'CoolAir HVAC',businessType:'Air conditioning contractor'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain95 — 2026-12-23 00:32 PKT fresh class: trades
 * specific sub-services (brain59/73/88 covered sirf generic
 * callout/after-hours/fixed quote/licence/warranty/drain/
 * hot water). Generic core: own-KB line quoted jab listed,
 * warna specific honest + team route; invented price/
 * guarantee/licence/availability kabhi nahi; maths sahi. */
describe('brain95 plumber specific',()=>{
  it('CCTV drain camera + pipe relining vs digging compound',async()=>{
    const o=await PL('blocked drain ke liye CCTV drain camera inspection hota hai kya, aur pipe relining driveway khode baghair ho sakti hai kya?');
    expect(o.responseText).toMatch(/cctv|camera inspection/i);
    expect(o.responseText).toMatch(/relining/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('leak detection behind wall + insurance report compound, no invented report promise',async()=>{
    const o=await PL('deewar ke peeche leak detection ho jata hai kya, aur insurance claim ke liye plumber report bhi mil jati hai kya?');
    expect(o.responseText).toMatch(/leak detection/i);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/report/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/claim (approve|approved|pass) ho jayega/i);
  });
  it('backflow prevention testing + compliance certificate compound',async()=>{
    const o=await PL('backflow prevention device ki annual testing hoti hai kya aur compliance certificate council ko bhejna padta hai kya?');
    expect(o.responseText).toMatch(/backflow/i);
    expect(o.responseText).toMatch(/certificate/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('toilet cistern repair + tap reseat compound',async()=>{
    const o=await PL('toilet cistern se paani leak ho raha hai us ki repair hoti hai kya, aur tap reseat bhi kar dete hain kya ek hi visit mein?');
    expect(o.responseText).toMatch(/cistern/i);
    expect(o.responseText).toMatch(/tap reseat|reseat/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('water pressure testing + pressure reducing valve compound, no invented pressure',async()=>{
    const o=await PL('ghar ka water pressure test ho sakta hai kya, aur pressure reducing valve lagana pade to wo bhi install kar dete hain kya?');
    expect(o.responseText).toMatch(/water pressure/i);
    expect(o.responseText).toMatch(/pressure reducing valve|prv/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+\s*kpa/i);
  });
  it('listed plumber CCTV relining backflow leak quoted',async()=>{
    const o=await ask('CCTV drain camera inspection, pipe relining, backflow testing certificate aur leak detection sab hota hai kya?',PLUMB_LISTED,{companyName:'FlowRight Plumbing',businessType:'Plumber'});
    expect(o.responseText).toMatch(/cctv/i);
    expect(o.responseText).toMatch(/relining/i);
    expect(o.responseText).toMatch(/backflow/i);
    expect(o.responseText).toMatch(/leak detection/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain95 electrician specific',()=>{
  it('switchboard upgrade + safety switch RCD compound, no invented price',async()=>{
    const o=await EL('purana switchboard upgrade karna hai, safety switch RCD bhi lag jayega kya us ke sath aur total kitna padega?');
    expect(o.responseText).toMatch(/switchboard/i);
    expect(o.responseText).toMatch(/safety switch|rcd/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/switchboard[^.]{0,40}(a\$|\$)\d/i);
  });
  it('smoke alarm compliance + certificate of compliance compound',async()=>{
    const o=await EL('rental property ke liye smoke alarm compliance check hota hai kya, aur electrical work ka certificate of compliance bhi milta hai kya?');
    expect(o.responseText).toMatch(/smoke alarm/i);
    expect(o.responseText).toMatch(/certificate of compliance/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('EV charger installation + switchboard capacity compound, no invented price',async()=>{
    const o=await EL('ghar par EV charger installation ho sakti hai kya, pehle switchboard capacity check karna padega kya us ke liye?');
    expect(o.responseText).toMatch(/ev charger/i);
    expect(o.responseText).toMatch(/switchboard/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/ev charger[^.]{0,40}(a\$|\$)\d/i);
  });
  it('tripping breaker fault finding + rewiring old house compound',async()=>{
    const o=await EL('breaker bar bar trip ho raha hai fault finding ho jati hai kya, aur purane ghar ki rewiring bhi kar dete hain kya?');
    expect(o.responseText).toMatch(/fault finding|trip/i);
    expect(o.responseText).toMatch(/rewiring/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('ceiling fan + downlights compound keeps both halves',async()=>{
    const o=await EL('ceiling fan installation aur lounge mein downlights lagwana dono ek hi din ho sakta hai kya?');
    expect(o.responseText).toMatch(/ceiling fan/i);
    expect(o.responseText).toMatch(/downlight/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed electrician RCD smoke EV certificate quoted',async()=>{
    const o=await ask('safety switch RCD testing, smoke alarm compliance check, EV charger installation aur certificate of compliance sab milta hai kya?',ELEC_LISTED,{companyName:'SparkSafe Electrical',businessType:'Electrician'});
    expect(o.responseText).toMatch(/rcd/i);
    expect(o.responseText).toMatch(/smoke alarm/i);
    expect(o.responseText).toMatch(/ev charger/i);
    expect(o.responseText).toMatch(/certificate of compliance/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain95 roofing hvac specific',()=>{
  it('roof leak repair + tile vs Colorbond re-roof compound',async()=>{
    const o=await RF('roof leak repair ho jati hai kya, aur tile roof ko Colorbond re-roof mein badalna behtar rahega kya?');
    expect(o.responseText).toMatch(/roof leak/i);
    expect(o.responseText).toMatch(/colorbond/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gutter replacement + downpipes compound, no invented price',async()=>{
    const o=await RF('purani gutter replacement aur naye downpipes lagwana hai, is ka total kitna padega aur kitne din lagenge?');
    expect(o.responseText).toMatch(/gutter/i);
    expect(o.responseText).toMatch(/downpipe/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/gutter[^.]{0,40}(a\$|\$)\d/i);
  });
  it('asbestos roof removal licensed + roof restoration compound, no invented licence claim',async()=>{
    const o=await RF('asbestos roof removal aap khud karte hain kya licensed tareeqay se, aur us ke baad roof restoration bhi ho jata hai kya?');
    expect(o.responseText).toMatch(/asbestos/i);
    expect(o.responseText).toMatch(/roof restoration/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hum licensed asbestos|we are licensed asbestos/i);
  });
  it('listed roofing Colorbond gutter restoration asbestos quoted',async()=>{
    const o=await ask('Colorbond re-roofing, gutter replacement downpipes, roof restoration aur asbestos roof removal sab hota hai kya?',ROOF_LISTED,{companyName:'TopCover Roofing',businessType:'Roofing contractor'});
    expect(o.responseText).toMatch(/colorbond/i);
    expect(o.responseText).toMatch(/gutter/i);
    expect(o.responseText).toMatch(/roof restoration/i);
    expect(o.responseText).toMatch(/asbestos/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('ducted vs split system installation + zoning compound',async()=>{
    const o=await HV('ducted air conditioning installation aur split system mein se ghar ke liye kya behtar hai, ducted mein zoning bhi mil jati hai kya?');
    expect(o.responseText).toMatch(/ducted/i);
    expect(o.responseText).toMatch(/split system/i);
    expect(o.responseText).toMatch(/zoning/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('split service filter clean + refrigerant regas leak compound, no invented regas price',async()=>{
    const o=await HV('split system service mein filter clean ho jata hai kya, aur cooling kam hai to refrigerant regas bhi kar dete hain kya leak check ke baghair?');
    expect(o.responseText).toMatch(/filter/i);
    expect(o.responseText).toMatch(/regas|refrigerant/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/regas[^.]{0,40}(a\$|\$)\d/i);
  });
  it('smart thermostat + reverse cycle heating compound',async()=>{
    const o=await HV('smart thermostat installation ho sakti hai kya, aur reverse cycle system heating par bhi chal jata hai kya sardiyon mein?');
    expect(o.responseText).toMatch(/thermostat/i);
    expect(o.responseText).toMatch(/reverse cycle/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed hvac ducted zoning regas thermostat quoted',async()=>{
    const o=await ask('ducted installation, zoning, refrigerant regas leak check aur smart thermostat sab hota hai kya?',HVAC_LISTED,{companyName:'CoolAir HVAC',businessType:'Air conditioning contractor'});
    expect(o.responseText).toMatch(/ducted/i);
    expect(o.responseText).toMatch(/zoning/i);
    expect(o.responseText).toMatch(/regas/i);
    expect(o.responseText).toMatch(/thermostat/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain95 wagbreeze saas variants maths',()=>{
  it('WagBreeze CCTV relining honest, no product dump',async()=>{
    const o=await W('blocked drain ke liye CCTV drain camera inspection aur pipe relining hota hai kya yahan?');
    expect(o.responseText).toMatch(/cctv|camera/i);
    expect(o.responseText).toMatch(/relining/i);
    expect(o.responseText).not.toMatch(/plush|squeaky|cooling vest/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + smoke alarm compound keeps exchange',async()=>{
    const o=await W('dog cooling vest ka size exchange aur smoke alarm compliance check dono bata dein?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days|30 din/i);
    expect(o.responseText).toMatch(/smoke alarm/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze visitor maths downlights 65x8=520 + EV half',async()=>{
    const o=await W('agar downlight $65 per downlight ho aur 8 downlights hon to total kitna hoga, aur EV charger installation bhi ho sakti hai kya?');
    expect(o.responseText).toMatch(/520/);
    expect(o.responseText).toMatch(/ev charger/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS plumber CCTV relining capability, no pricing dump',async()=>{
    const o=await B('plumber website ke liye BurFlow CCTV drain camera inspection aur pipe relining ke sawal handle karega kya?');
    expect(o.responseText).toMatch(/cctv|camera/i);
    expect(o.responseText).toMatch(/relining/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS electrician switchboard RCD capability, no pricing dump',async()=>{
    const o=await B('electrician ke switchboard upgrade aur safety switch RCD testing ke sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/switchboard/i);
    expect(o.responseText).toMatch(/safety switch|rcd/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS roofing gutter asbestos capability, no pricing dump',async()=>{
    const o=await B('roofing company ke gutter replacement aur asbestos roof removal ke sawal BurFlow handle karega kya, licence invent kiye baghair?');
    expect(o.responseText).toMatch(/gutter/i);
    expect(o.responseText).toMatch(/asbestos/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(/licensed asbestos removalist(s)? (hai|hain|are)/i);
  });
  it('SaaS hvac ducted zoning regas capability, no pricing dump',async()=>{
    const o=await B('HVAC ducted installation zoning aur refrigerant regas ke sawal BurFlow handle karega kya aircon website par?');
    expect(o.responseText).toMatch(/ducted/i);
    expect(o.responseText).toMatch(/zoning/i);
    expect(o.responseText).toMatch(/regas|refrigerant/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS leak fix guarantee capability honest, no pricing dump',async()=>{
    const o=await B('roof leak fix guarantee mangne wale visitor ko widget kya jawab dega, leak dobara na hone ki guarantee dega kya?');
    expect(o.responseText).toMatch(/guarantee/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(/guarantee (hai|milti hai|de sakte hain|dega)/i);
  });
  it('listed downlight maths 8x65=520',async()=>{
    const o=await EL('8 downlights ka total kitna hoga installation ke sath?');
    expect(o.responseText).toMatch(/520/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed labour maths 3 hours x110=330 + CCTV half',async()=>{
    const o=await PL('3 hours labour ka total kitna hoga, aur CCTV drain camera inspection bhi shamil hai kya us mein?');
    expect(o.responseText).toMatch(/330/);
    expect(o.responseText).toMatch(/cctv|camera/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated CCTV guard: CCTV nahi sirf labour total',async()=>{
    const o=await PL('CCTV camera inspection nahi chahiye, sirf 3 hours labour ka total kitna hoga agar ek ghanta $110 ka ho?');
    expect(o.responseText).toMatch(/330/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed compound electrician full',async()=>{
    const o=await ask('switchboard upgrade, safety switch RCD testing, smoke alarm compliance, EV charger aur certificate of compliance sab bata dein?',ELEC_LISTED,{companyName:'SparkSafe Electrical',businessType:'Electrician'});
    expect(o.responseText).toMatch(/switchboard/i);
    expect(o.responseText).toMatch(/rcd/i);
    expect(o.responseText).toMatch(/smoke alarm/i);
    expect(o.responseText).toMatch(/ev charger/i);
    expect(o.responseText).toMatch(/certificate of compliance/i);
  });
});
