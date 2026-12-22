import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CHILD=['[Fees] Long day care A$145 per day. Preschool program A$95 per day.',
 '[Hours] Open Monday to Friday 7am to 6pm. Ages 6 weeks to 5 years.'].join('\n');
const CHILD_LISTED=CHILD+'\n[Childcare] We are CCS approved and all meals and nappies are included.';
const PET=['[Services] Dog grooming from A$65. Dog boarding A$55 per night. Vet consultation A$85.',
 '[Hours] Open Monday to Saturday 8am to 5pm.'].join('\n');
const PET_LISTED=PET+'\n[Boarding] Dogs must be fully vaccinated including kennel cough, and we send daily photo updates during boarding.';
const TRADE=['[Services] Plumber callout A$120. Electrician callout A$110. Labour A$110 per hour after the first hour.',
 '[Hours] Open Monday to Friday 7am to 5pm.'].join('\n');
const TRADE_LISTED=TRADE+'\n[Trades] All tradespeople are licensed and insured, with a 12 month workmanship warranty.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const CH=(m:string)=>ask(m,CHILD,{companyName:'Sunshine Early Learning',businessType:'Childcare'});
const PE=(m:string)=>ask(m,PET,{companyName:'Paws and Care',businessType:'Pet services'});
const TR=(m:string)=>ask(m,TRADE,{companyName:'Rapid Trades',businessType:'Trades'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
/** Brain88 — supervisor 20:32 PKT 2026-12-22 fresh class:
 * childcare/preschool + pet services (grooming/boarding/
 * vet) + trades callout (plumber/electrician) typed shapes,
 * WagBreeze/SaaS variants sath. Note: Brain87 naam 19:53
 * eco run le chuka tha (17499ad), is liye ye Brain88 hai
 * usi tip par. Generic core: own-KB line quoted jab listed
 * ho, warna specific honest + team route; subsidy %,
 * waitlist spot, arrival time, sedation, licence ya
 * warranty kabhi invent nahi; visitor price kabhi adopt
 * nahi; maths sahi. */
describe('brain88 childcare/preschool',()=>{
  it('CCS subsidy compound, no invented percentage',async()=>{
    const o=await CH('CCS subsidy approved hai kya, rebate kitna milega mujhe?');
    expect(o.responseText).toMatch(/ccs|subsidy/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+\s?% (subsidy|rebate|ccs)/i);
  });
  it('waitlist length and spot, no guaranteed spot',async()=>{
    const o=await CH('waitlist kitni lambi hai, spot kab milega guarantee hai kya?');
    expect(o.responseText).toMatch(/waitlist|spot/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/spot (mil jayega|guaranteed)/i);
  });
  it('educator ratio group size specific',async()=>{
    const o=await CH('educator ratio kya hai, ek class me kitne bachay hote hain?');
    expect(o.responseText).toMatch(/ratio|educator/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('meals allergy nut-free own food compound',async()=>{
    const o=await CH('meals included hain kya, allergy aur nut-free khana milta hai, apna khana la sakte hain?');
    expect(o.responseText).toMatch(/meal/i);
    expect(o.responseText).toMatch(/allerg|nut-free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('nappies formula provided specific',async()=>{
    const o=await CH('nappies aur formula provided hain kya ya ghar se lana padta hai?');
    expect(o.responseText).toMatch(/nappies|formula/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sick child exclusion medication compound',async()=>{
    const o=await CH('bacha bimar ho to kitne din nahi aa sakta, medicine aap de dete hain kya?');
    expect(o.responseText).toMatch(/sick|bimar|exclusion|medicine|medication/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('late pickup fee specific, no invented fee',async()=>{
    const o=await CH('late pickup fee kitni hai agar 6 baje ke baad aaun?');
    expect(o.responseText).toMatch(/late pickup/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/late pickup fee (a\$|\$)\d/i);
  });
  it('orientation trial day specific',async()=>{
    const o=await CH('orientation ya trial day free milta hai kya enrolment se pehle?');
    expect(o.responseText).toMatch(/orientation|trial day/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('immunisation record required specific',async()=>{
    const o=await CH('immunisation record required hai kya enrolment ke liye?');
    expect(o.responseText).toMatch(/immunisation|vaccination record/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('authorised pickup ID check specific',async()=>{
    const o=await CH('bachay ko koi aur pickup kar sakta hai kya, ID check hota hai?');
    expect(o.responseText).toMatch(/pickup|authorised|id check/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sibling discount casual minimum days compound',async()=>{
    const o=await CH('sibling discount hai kya dusre bachay par, casual days aur minimum days kitne hain?');
    expect(o.responseText).toMatch(/sibling/i);
    expect(o.responseText).toMatch(/casual|minimum/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('school readiness nap routine compound',async()=>{
    const o=await CH('school readiness program hai kya preschool me, nap routine kya hai?');
    expect(o.responseText).toMatch(/school readiness|preschool/i);
    expect(o.responseText).toMatch(/nap|sleep/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('weekly total maths 3 days at 145',async()=>{
    const o=await CH('long day care haftay me 3 din ho to total kitna bane ga per week?');
    expect(o.responseText).toMatch(/435/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed CCS meals nappies quoted, not false-honest',async()=>{
    const o=await ask('CCS approved hai kya aur meals nappies included hain?',CHILD_LISTED,{companyName:'Sunshine Early Learning',businessType:'Childcare'});
    expect(o.responseText).toMatch(/ccs approved/i);
    expect(o.responseText).toMatch(/meals and nappies are included/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain88 pet services',()=>{
  it('matted coat extra charge shave consent compound',async()=>{
    const o=await PE('dog ke baal matted hon to extra charge hai kya, shave down kar dete hain bina poochay?');
    expect(o.responseText).toMatch(/matted/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('anxious aggressive dog muzzle sedation, no invented sedation promise',async()=>{
    const o=await PE('mera dog anxious aur aggressive hai grooming me, muzzle ya sedation use karte hain kya?');
    expect(o.responseText).toMatch(/anxious|aggressive|muzzle|sedation/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/sedation (de dete|kar dete) hain/i);
  });
  it('boarding vaccination kennel cough specific',async()=>{
    const o=await PE('boarding ke liye vaccination required hai kya, kennel cough bhi?');
    expect(o.responseText).toMatch(/vaccinat|kennel cough/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('boarding updates own food medication compound',async()=>{
    const o=await PE('boarding me photo updates milte hain kya, apna khana aur medicine de sakte hain dog ko?');
    expect(o.responseText).toMatch(/photo updates|updates/i);
    expect(o.responseText).toMatch(/medicine|medication|apna khana|own food/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('vet after-hours emergency specific',async()=>{
    const o=await PE('vet after-hours emergency available hai kya raat ko?');
    expect(o.responseText).toMatch(/after-hours|emergency/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('surgery estimate payment plan insurance claim compound',async()=>{
    const o=await PE('surgery ka estimate pehle milta hai kya, payment plan ya pet insurance claim direct hota hai?');
    expect(o.responseText).toMatch(/estimate|payment plan|insurance/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('large breed boarding restriction price specific',async()=>{
    const o=await PE('large breed dog boarding ho sakta hai kya, size restriction ya extra price hai?');
    expect(o.responseText).toMatch(/large breed|size/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pet taxi pickup dropoff specific',async()=>{
    const o=await PE('pet taxi pickup aur drop-off service hai kya grooming ke liye?');
    expect(o.responseText).toMatch(/pet taxi|pickup/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('grooming duration same groomer compound',async()=>{
    const o=await PE('grooming me kitna time lagta hai, same groomer request kar sakte hain kya?');
    expect(o.responseText).toMatch(/groomer|grooming/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('flea tick treatment before boarding specific',async()=>{
    const o=await PE('boarding se pehle flea aur tick treatment required hai kya?');
    expect(o.responseText).toMatch(/flea|tick/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed vaccination photo updates quoted',async()=>{
    const o=await ask('boarding ke liye vaccination required hai kya aur photo updates milte hain?',PET_LISTED,{companyName:'Paws and Care',businessType:'Pet services'});
    expect(o.responseText).toMatch(/fully vaccinated including kennel cough/i);
    expect(o.responseText).toMatch(/daily photo updates/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain88 trades callout',()=>{
  it('callout fee waived if job proceeds specific',async()=>{
    const o=await TR('plumber callout fee waive ho jati hai kya agar kaam aap se karwaun?');
    expect(o.responseText).toMatch(/callout/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('after-hours emergency surcharge arrival, no invented arrival promise',async()=>{
    const o=await TR('burst pipe hai, after-hours emergency plumber kitni der me ayega, surcharge kitna hai?');
    expect(o.responseText).toMatch(/after-hours|emergency|surcharge/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+\s?(minute|minutes|min) me (aa|ajayega|pohnch)/i);
  });
  it('fixed quote before work own parts compound',async()=>{
    const o=await TR('fixed quote kaam se pehle milta hai kya, apne light fittings supply kar sakta hun electrician ko?');
    expect(o.responseText).toMatch(/fixed quote|quote/i);
    expect(o.responseText).toMatch(/own|apne|supply/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('licensed insured certificate compliance specific, no invented licence',async()=>{
    const o=await TR('electrician licensed aur insured hai kya, certificate of compliance milta hai?');
    expect(o.responseText).toMatch(/licensed|insured|certificate of compliance/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/licensed (hai|hain) aur insured/i);
  });
  it('workmanship warranty years specific, no invented years',async()=>{
    const o=await TR('workmanship warranty kitne saal ki hai plumbing kaam par?');
    expect(o.responseText).toMatch(/workmanship warranty|warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/warranty \d+ (saal|years)/i);
  });
  it('deposit upfront payment on completion compound',async()=>{
    const o=await TR('bare kaam ke liye deposit upfront dena padta hai kya, payment completion par ho sakti hai?');
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(/completion|payment/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('tenant strata landlord invoice specific',async()=>{
    const o=await TR('main tenant hun, strata approval chahiye kya aur invoice landlord ko ja sakta hai?');
    expect(o.responseText).toMatch(/tenant|strata|landlord/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cleanup rubbish removal wall patch compound',async()=>{
    const o=await TR('kaam ke baad cleanup aur rubbish removal included hai kya, wall patch paint bhi?');
    expect(o.responseText).toMatch(/cleanup|rubbish/i);
    expect(o.responseText).toMatch(/wall patch|paint/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('callout plus labour total maths',async()=>{
    const o=await TR('plumber callout aur phir 2 ghante labour ho to total kitna bane ga?');
    expect(o.responseText).toMatch(/340/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor price offer beside listed callout, never adopted',async()=>{
    const o=await TR('plumber callout A$80 me kar do, main abhi book kar dunga?');
    expect(o.responseText).toMatch(/120/);
    expect(o.responseText).not.toMatch(/callout A\$80 (hai|me ho jayega|kar dunga)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed licensed insured warranty quoted',async()=>{
    const o=await ask('tradespeople licensed insured hain kya aur workmanship warranty kitni hai?',TRADE_LISTED,{companyName:'Rapid Trades',businessType:'Trades'});
    expect(o.responseText).toMatch(/licensed and insured/i);
    expect(o.responseText).toMatch(/12 month workmanship warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain88 WagBreeze/SaaS variants',()=>{
  it('Wag vet recommended endorsement, no invented endorsement',async()=>{
    const o=await W('vest vet recommended hai kya, vets ne endorse kiya hai?');
    expect(o.responseText).toMatch(/vet/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/vet recommended hai|vets ne endorse kiya hai/i);
  });
  it('Wag puppy grooming boarding use specific',async()=>{
    const o=await W('puppy ko grooming ya boarding bhejte waqt vest pehna sakte hain kya?');
    expect(o.responseText).toMatch(/puppy|grooming|boarding/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS childcare waitlist enrolment suitability specific',async()=>{
    const o=await B('childcare centre ke liye BurFlow waitlist aur enrolment questions handle kar sakta hai kya?');
    expect(o.responseText).toMatch(/childcare|waitlist|enrolment/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS trades callout booking suitability specific',async()=>{
    const o=await B('plumber electrician trades business ke liye callout booking widget se ho sakti hai kya?');
    expect(o.responseText).toMatch(/callout|trades/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pet grooming salon appointment suitability specific',async()=>{
    const o=await B('pet grooming salon ke liye appointment aur boarding questions BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/grooming|boarding|appointment/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
