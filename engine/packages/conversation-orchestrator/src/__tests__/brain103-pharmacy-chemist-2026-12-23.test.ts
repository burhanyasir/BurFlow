import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const PHARM=['[Blister pack] Blister pack A$12 per week.','[Prescription medicine] Prescription medicine A$25 per script.',
 '[Services] Prescription dispensing, pharmacist advice and pharmacy services.','[Hours] Pharmacy open Monday to Saturday 8am to 8pm.'].join('\n');
const PHARM_LISTED=PHARM+'\n[Pharmacy services] Our pharmacist offers a medication review in store. MedsCheck reviews are available with our pharmacist. We are a compounding pharmacy for custom medicines. Compounded medicines are usually ready within 2 business days. We pack blister packs and Webster packs as a dose administration aid. A generic brand can be substituted where your prescriber allows it. Generic substitution savings depend on the medicine, so no saving is guaranteed. PBS medicines are priced under the Pharmaceutical Benefits Scheme. Concession card holders pay the concessional PBS rate where eligible. We can keep your script on file for repeats. We send a repeat reminder before your last repeat runs out. Flu vaccination is available at our pharmacy by booking or walk-in. Blood pressure checks are free with our pharmacist. We supply NDSS products and diabetes supplies in store. Medicine home delivery is available for prescription medicines in our local area. Our pharmacist can explain medicine side effects. We never guarantee a medicine will work for you.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const PH=(m:string)=>ask(m,PHARM,{companyName:'CarePoint Pharmacy',businessType:'Pharmacy'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain103 — 2026-12-23 05:53 PKT fresh class:
 * pharmacy/chemist (pharmacist/compounding/blister
 * pack/Webster pack/dose administration aid/PBS/
 * MedsCheck/NDSS/script on file terms advanced-sales
 * mein 0 hits tip 55590c3 par; neighbours clinic
 * repeat-prescription, glasses prescription, pet
 * boarding vaccination pehle se hain).
 * Generic core: own-KB line quoted jab listed, warna
 * specific honest + team route; invented price/fee/
 * guarantee/free/timeframe kabhi nahi. */
describe('brain103 pharmacy core',()=>{
  it('medication review + MedsCheck compound, no review-rating hijack',async()=>{
    const o=await PH('pharmacist se medication review mil sakta hai kya, MedsCheck bhi karte hain kya aap?');
    expect(o.responseText).toMatch(/medication review/i);
    expect(o.responseText).toMatch(/medscheck/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/rating\/stars/i);
  });
  it('compounding pharmacy + compounded timeframe compound, no invented days',async()=>{
    const o=await PH('compounding pharmacy hai kya, compounded medicine kitne din mein ban jati hai?');
    expect(o.responseText).toMatch(/compounding/i);
    expect(o.responseText).toMatch(/compounded/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/compounded[^.]{0,40}\d+\s*(din|days)/i);
  });
  it('blister pack + Webster pack + dose administration aid fee compound, no invented fee',async()=>{
    const o=await PH('blister pack ya Webster pack banate hain kya, dose administration aid ki fee kitni hai?');
    expect(o.responseText).toMatch(/blister pack/i);
    expect(o.responseText).toMatch(/webster/i);
    expect(o.responseText).toMatch(/dose administration/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('generic brand substitution savings guarantee honest, no brand dump',async()=>{
    const o=await PH('prescription par generic brand mil sakta hai kya, brand substitution se paisa bachega kya pakka?');
    expect(o.responseText).toMatch(/generic/i);
    expect(o.responseText).toMatch(/substitution|brand/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/paisa (pakka|zaroor) bachega/i);
  });
  it('PBS price + concession card compound, no invented price',async()=>{
    const o=await PH('PBS medicine ki price kitni hogi, concession card par sasta milega kya?');
    expect(o.responseText).toMatch(/pbs/i);
    expect(o.responseText).toMatch(/concession/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/pbs[^.]{0,40}A?\$\d/i);
  });
  it('script on file + repeat reminder compound',async()=>{
    const o=await PH('script on file rakh sakte hain kya, repeat khatam honay par reminder milta hai kya?');
    expect(o.responseText).toMatch(/script on file/i);
    expect(o.responseText).toMatch(/reminder/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('flu vaccination booking vs walk-in compound, no booking refusal',async()=>{
    const o=await PH('flu vaccination pharmacy par lagti hai kya, booking chahiye ya walk-in chalega?');
    expect(o.responseText).toMatch(/flu vaccination|vaccination/i);
    expect(o.responseText).toMatch(/walk-in|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('blood pressure check free compound, no invented free',async()=>{
    const o=await PH('blood pressure check free hai kya, pharmacist check kar deta hai kya?');
    expect(o.responseText).toMatch(/blood pressure/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/blood pressure[^.]{0,40}\bfree hai\b/i);
  });
  it('listed medication compounding blister generic PBS script flu quoted',async()=>{
    const o=await ask('medication review, MedsCheck, compounding pharmacy, blister pack, generic brand, PBS medicine, script on file aur flu vaccination sab bata dein?',PHARM_LISTED,{companyName:'CarePoint Pharmacy',businessType:'Pharmacy'});
    expect(o.responseText).toMatch(/medication review/i);
    expect(o.responseText).toMatch(/compounding/i);
    expect(o.responseText).toMatch(/pbs/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain103 pharmacy terms',()=>{
  it('NDSS + diabetes supplies compound',async()=>{
    const o=await PH('NDSS products milte hain kya yahan, diabetes supplies bhi rakhte hain kya?');
    expect(o.responseText).toMatch(/ndss/i);
    expect(o.responseText).toMatch(/diabetes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('medicine home delivery + prescription delivery compound',async()=>{
    const o=await PH('medicine home delivery hoti hai kya, prescription medicine bhi deliver ho jati hai kya?');
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).toMatch(/prescription|medicine/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('side effects pharmacist + medicine guarantee honest compound',async()=>{
    const o=await PH('pharmacist se dawai ke side effects pooch sakte hain kya, dawai kaam karegi is ki guarantee milti hai kya?');
    expect(o.responseText).toMatch(/side effects/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/dawai (pakka|zaroor) kaam karegi/i);
  });
  it('listed NDSS delivery side-effects guarantee blood-pressure quoted',async()=>{
    const o=await ask('NDSS products, medicine home delivery, side effects, medicine guarantee aur blood pressure check sab bata dein?',PHARM_LISTED,{companyName:'CarePoint Pharmacy',businessType:'Pharmacy'});
    expect(o.responseText).toMatch(/ndss/i);
    expect(o.responseText).toMatch(/blood pressure/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain103 wagbreeze saas variants',()=>{
  it('vest exchange + pharmacy prescription compound on wagbreeze',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur pharmacy par prescription bhi bhar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/prescription|pharmacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('medication review MedsCheck capability on saas, no pricing dump',async()=>{
    const o=await B('pharmacy ke liye BurFlow medication review aur MedsCheck sawal handle karega kya, fee invent kiye baghair?');
    expect(o.responseText).toMatch(/medication review/i);
    expect(o.responseText).toMatch(/medscheck/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('compounding timeframe capability on saas, no pricing dump',async()=>{
    const o=await B('compounding pharmacy ke liye compounded medicine timeframe sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/compounding/i);
    expect(o.responseText).toMatch(/compounded/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('blister Webster dose administration capability on saas, no pricing dump',async()=>{
    const o=await B('blister pack aur Webster pack dose administration aid ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/blister pack/i);
    expect(o.responseText).toMatch(/webster/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('generic substitution guarantee honest on saas',async()=>{
    const o=await B('generic brand substitution par pakki bachat guarantee mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/generic/i);
    expect(o.responseText).toMatch(/guarantee|garanti|bachat/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('PBS concession capability on saas, no invented price',async()=>{
    const o=await B('PBS price aur concession card sawal widget bata sakta hai kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/pbs/i);
    expect(o.responseText).toMatch(/concession/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('script on file repeat reminder capability on saas, no pricing dump',async()=>{
    const o=await B('script on file aur repeat reminder ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/script on file/i);
    expect(o.responseText).toMatch(/reminder/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('multi-business pharmacy pet store separate knowledge on saas',async()=>{
    const o=await B('pharmacy aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('flu vaccination walk-in capability on saas, no pricing dump',async()=>{
    const o=await B('flu vaccination booking ya walk-in ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/flu vaccination|vaccination/i);
    expect(o.responseText).toMatch(/walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('blood pressure free capability on saas, no invented free',async()=>{
    const o=await B('blood pressure check free hai ya nahi, ye sawal widget bata sakta hai kya, free invent kiye baghair?');
    expect(o.responseText).toMatch(/blood pressure/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('NDSS diabetes capability on saas, no pricing dump',async()=>{
    const o=await B('NDSS aur diabetes supplies ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/ndss/i);
    expect(o.responseText).toMatch(/diabetes/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain103 maths',()=>{
  it('visitor-premise blister pack per week x weeks total + delivery honest on saas',async()=>{
    const o=await B('agar blister pack $12 per week ho aur 4 weeks hon to total kitna hoga, aur delivery us me shamil hai kya?');
    expect(o.responseText).toMatch(/\b48\b/);
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('visitor-premise prescription per script x scripts total + PBS honest on saas',async()=>{
    const o=await B('agar prescription medicine $25 per script ho aur 3 scripts hon to total kitna hoga, aur PBS discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/\b75\b/);
    expect(o.responseText).toMatch(/pbs/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('listed blister pack per week x weeks total',async()=>{
    const o=await PH('blister pack 4 weeks ke liye ho to total kitna hoga?');
    expect(o.responseText).toMatch(/\b48\b/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed prescription medicine per script x scripts total',async()=>{
    const o=await PH('prescription medicine 3 scripts ke liye ho to total kitna hoga?');
    expect(o.responseText).toMatch(/\b75\b/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated delivery guard visitor blister maths only total',async()=>{
    const o=await W('agar blister pack $12 per week ho aur 4 weeks hon to total kitna hoga, delivery nahi chahiye?');
    expect(o.responseText).toMatch(/\b48\b/);
    expect(o.responseText).not.toMatch(/delivery[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated PBS guard visitor prescription maths only total',async()=>{
    const o=await B('agar prescription medicine $25 per script ho aur 3 scripts hon to total kitna hoga, PBS discount nahi chahiye?');
    expect(o.responseText).toMatch(/\b75\b/);
    expect(o.responseText).not.toMatch(/pbs[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
