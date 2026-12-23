import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const PHYSIO=['[Physio] Initial physiotherapy session A$120. Follow-up appointment A$90 per appointment.',
 '[Services] Physiotherapy, sports injury and rehabilitation.','[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const PHYSIO_LISTED=PHYSIO+'\n[Physio terms] Initial sessions run for 45 minutes. Follow-up sessions run for 30 minutes. Medicare rebates may apply with a valid GP referral. HICAPS claiming is available on the spot for private health extras. We invoice plan-managed and self-managed NDIS participants. Telehealth appointments are available. Cancellations with less than 24 hours notice may incur a cancellation fee.';
const PSYCH=['[Psychology] Psychology session A$180 per session.',
 '[Services] Psychology and counselling.','[Hours] Open Monday to Saturday 9am to 5pm.'].join('\n');
const CLINIC=['[Clinic] Allied health services by appointment.',
 '[Services] Chiropractic, osteopathy, optometry, podiatry, audiology, speech pathology, occupational therapy and dietitian services.','[Hours] Open Monday to Friday 9am to 5pm.'].join('\n');
const CLINIC_LISTED=CLINIC+'\n[Clinic terms] Eye tests are bulk-billed for eligible patients. Glasses prescriptions are provided after your eye test. Ingrown nail treatment is available. Diabetic foot checks are available. Hearing tests are free for eligible adults. Hearing aids come with a trial period. Speech pathology reports are charged separately. Dietitian meal plans are available. X-rays are only requested when clinically indicated.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const PH=(m:string)=>ask(m,PHYSIO,{companyName:'MoveWell Physio',businessType:'Physiotherapy clinic'});
const PS=(m:string)=>ask(m,PSYCH,{companyName:'MindCare Psychology',businessType:'Psychology practice'});
const CL=(m:string)=>ask(m,CLINIC,{companyName:'Allied Care Clinic',businessType:'Allied health clinic'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain94 — 2026-12-22 23:53 PKT fresh class: allied
 * health compound shapes (brain65/67/73/76 covered sirf
 * physio/HICAPS/Medicare/NDIS/referral/telehealth basics).
 * Generic core: own-KB line quoted jab listed, warna
 * specific honest + team route; Medicare/private-health
 * rebate $/%, session counts, outcome guarantee, clinical
 * advice, fees, wait times kabhi invent nahi; compound
 * dono hisse; maths visitor-premise + listed; negated guard. */
describe('brain94 physio',()=>{
  it('initial vs follow-up session length fee compound',async()=>{
    const o=await PH('physio initial session kitni dair ka hota hai aur follow-up session ki fee kitni hai, dono bata dein?');
    expect(o.responseText).toMatch(/initial/i);
    expect(o.responseText).toMatch(/follow-up/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/initial[^.]{0,40}\d+\s*(minutes|minut)/i);
  });
  it('listed initial follow-up lengths quoted',async()=>{
    const o=await ask('initial session kitni dair ka hai aur follow-up session kitni dair ka?',PHYSIO_LISTED,{companyName:'MoveWell Physio',businessType:'Physiotherapy clinic'});
    expect(o.responseText).toMatch(/45 minutes/i);
    expect(o.responseText).toMatch(/30 minutes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Medicare rebate gap fee GP referral compound, no invented rebate',async()=>{
    const o=await PH('physio ke liye Medicare rebate kitna milta hai aur gap fee kitni padegi, GP referral lazmi hai ya direct aa sakta hun?');
    expect(o.responseText).toMatch(/Medicare rebate/i);
    expect(o.responseText).toMatch(/gap fee/i);
    expect(o.responseText).toMatch(/referral/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/rebate[^.]{0,30}(a\$|\$)\d/i);
    expect(o.responseText).not.toMatch(/rebate[^.]{0,30}\d+%/i);
  });
  it('HICAPS private health extras + NDIS invoicing compound',async()=>{
    const o=await PH('private health extras claim HICAPS se on the spot ho jata hai kya, aur NDIS plan-managed invoice bhi kar dete hain kya?');
    expect(o.responseText).toMatch(/HICAPS/i);
    expect(o.responseText).toMatch(/NDIS/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed HICAPS NDIS telehealth cancellation quoted',async()=>{
    const o=await ask('HICAPS claim on the spot hota hai kya, NDIS self-managed invoice aur telehealth appointment milta hai kya, cancellation fee bhi bata dein?',PHYSIO_LISTED,{companyName:'MoveWell Physio',businessType:'Physiotherapy clinic'});
    expect(o.responseText).toMatch(/HICAPS/i);
    expect(o.responseText).toMatch(/NDIS/i);
    expect(o.responseText).toMatch(/telehealth/i);
    expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('telehealth + cancellation no-show fee compound, no invented fee',async()=>{
    const o=await PH('telehealth appointment mil sakta hai kya, aur session cancel karne ya no-show par cancellation fee kitni lagti hai?');
    expect(o.responseText).toMatch(/telehealth/i);
    expect(o.responseText).toMatch(/cancellation|no-show/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/cancellation fee[^.]{0,20}(a\$|\$)\d/i);
  });
});
describe('brain94 psychology chiro osteo',()=>{
  it('mental health care plan sessions + rebate, no invented count/rebate',async()=>{
    const o=await PS('psychologist ke liye mental health care plan par kitne sessions milte hain aur Medicare rebate kitna hota hai?');
    expect(o.responseText).toMatch(/mental health care plan/i);
    expect(o.responseText).toMatch(/rebate/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\b(6|10|20)\s*sessions?\b[^.]{0,30}(milte|rebate|plan)/i);
    expect(o.responseText).not.toMatch(/rebate[^.]{0,30}(a\$|\$)\d/i);
  });
  it('chiro X-ray + outcome guarantee compound, no invented promise',async()=>{
    const o=await CL('chiropractor ke paas jane se pehle X-ray lazmi hai kya, aur treatment se dard khatam hone ki guarantee hai kya?');
    expect(o.responseText).toMatch(/x-ray/i);
    expect(o.responseText).toMatch(/guarantee/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/guarantee (hai|milti hai|kar sakte hain|de sakte hain)/i);
    expect(o.responseText).not.toMatch(/dard khatam ho jayega/i);
  });
  it('osteopath treatment + private health claim compound',async()=>{
    const o=await CL('osteopath ka treatment milta hai kya yahan, aur private health extras se claim ho sakta hai kya?');
    expect(o.responseText).toMatch(/osteopath/i);
    expect(o.responseText).toMatch(/private health/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain94 optometry podiatry hearing',()=>{
  it('eye test bulk-billed + glasses prescription compound',async()=>{
    const o=await CL('optometrist eye test bulk-billed hota hai kya, aur glasses ka prescription wahi se mil jata hai kya?');
    expect(o.responseText).toMatch(/eye test/i);
    expect(o.responseText).toMatch(/bulk-billed/i);
    expect(o.responseText).toMatch(/prescription/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed eye test glasses ingrown diabetic quoted',async()=>{
    const o=await ask('eye test bulk-billed hai kya, glasses prescription, ingrown nail treatment aur diabetic foot check hota hai kya?',CLINIC_LISTED,{companyName:'Allied Care Clinic',businessType:'Allied health clinic'});
    expect(o.responseText).toMatch(/bulk-billed/i);
    expect(o.responseText).toMatch(/prescription/i);
    expect(o.responseText).toMatch(/ingrown nail/i);
    expect(o.responseText).toMatch(/diabetic foot/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('podiatry ingrown nail + diabetic foot compound',async()=>{
    const o=await CL('podiatrist ingrown nail ka treatment karta hai kya, diabetic foot check bhi hota hai kya wahan?');
    expect(o.responseText).toMatch(/ingrown nail/i);
    expect(o.responseText).toMatch(/diabetic foot/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hearing test + hearing aid trial compound, no invented price',async()=>{
    const o=await CL('hearing test free hota hai kya aur hearing aid ka trial period milta hai kya pehle?');
    expect(o.responseText).toMatch(/hearing test/i);
    expect(o.responseText).toMatch(/hearing aid/i);
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hearing aid[^.]{0,30}(a\$|\$)\d/i);
  });
  it('listed hearing dietitian x-ray quoted',async()=>{
    const o=await ask('hearing test free hai kya, hearing aid trial, dietitian meal plan aur X-ray lazmi hai kya?',CLINIC_LISTED,{companyName:'Allied Care Clinic',businessType:'Allied health clinic'});
    expect(o.responseText).toMatch(/hearing test/i);
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/meal plan/i);
    expect(o.responseText).toMatch(/x-ray/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain94 speech OT dietitian',()=>{
  it('speech OT waitlist + report fee compound, no invented wait/fee',async()=>{
    const o=await CL('speech pathology aur occupational therapy ki waitlist kitni lambi hai, report ki fee alag se lagti hai kya?');
    expect(o.responseText).toMatch(/speech pathology/i);
    expect(o.responseText).toMatch(/occupational therapy/i);
    expect(o.responseText).toMatch(/waitlist|report/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/waitlist[^.]{0,30}\d+\s*(weeks|haftay|months|mahinay)/i);
    expect(o.responseText).not.toMatch(/report fee[^.]{0,20}(a\$|\$)\d/i);
  });
  it('dietitian meal plan + telehealth compound',async()=>{
    const o=await CL('dietitian meal plan bana deta hai kya, aur telehealth appointment bhi mil sakta hai kya ghar baithe?');
    expect(o.responseText).toMatch(/dietitian/i);
    expect(o.responseText).toMatch(/meal plan/i);
    expect(o.responseText).toMatch(/telehealth/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('audiology speech OT capability shapes specific',async()=>{
    const o=await CL('audiology hearing assessment aur speech pathology assessment dono hote hain kya yahan?');
    expect(o.responseText).toMatch(/hearing|audiology/i);
    expect(o.responseText).toMatch(/speech pathology/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain94 wagbreeze saas variants maths',()=>{
  it('WagBreeze physio rebate honest, no product dump',async()=>{
    const o=await W('physio ke liye Medicare rebate kitna milta hai aur gap fee kitni padegi, GP referral lazmi hai kya?');
    expect(o.responseText).toMatch(/Medicare rebate/i);
    expect(o.responseText).toMatch(/gap fee|referral/i);
    expect(o.responseText).not.toMatch(/plush|squeaky|cooling vest/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + physio cancellation compound keeps exchange',async()=>{
    const o=await W('dog cooling vest ka size exchange aur physio session ki cancellation fee dono bata dein, no-show par charge lagta hai kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days|30 din/i);
    expect(o.responseText).toMatch(/cancellation|no-show/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze visitor maths physio sessions 90x4=360 + rebate half',async()=>{
    const o=await W('agar physio session $90 ka ho aur 4 sessions hon to total kitna hoga, aur Medicare rebate us me shamil hai kya?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).toMatch(/rebate/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS allied clinic capability compound, no pricing dump',async()=>{
    const o=await B('allied health clinic ke liye BurFlow physio initial aur follow-up session fee ke sawal handle karega kya?');
    expect(o.responseText).toMatch(/initial/i);
    expect(o.responseText).toMatch(/follow-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS Medicare rebate gap capability, no pricing dump',async()=>{
    const o=await B('Medicare rebate aur gap fee ke sawal physio website par widget jawab de sakta hai kya, rebate invent kiye baghair?');
    expect(o.responseText).toMatch(/Medicare rebate/i);
    expect(o.responseText).toMatch(/gap fee/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(/rebate[^.]{0,30}(a\$|\$)\d/i);
  });
  it('SaaS psychology MHCP telehealth capability, no pricing dump',async()=>{
    const o=await B('psychology mental health care plan sessions aur telehealth ke sawal BurFlow handle karega kya clinic ke liye?');
    expect(o.responseText).toMatch(/mental health care plan/i);
    expect(o.responseText).toMatch(/telehealth/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS NDIS invoicing capability, no pricing dump',async()=>{
    const o=await B('NDIS plan-managed aur self-managed invoicing ke sawal allied health website par handle honge kya?');
    expect(o.responseText).toMatch(/NDIS/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS optometry podiatry capability, no pricing dump',async()=>{
    const o=await B('optometry eye test bulk-billed aur podiatry ingrown nail ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/eye test|bulk-billed/i);
    expect(o.responseText).toMatch(/ingrown nail/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS outcome guarantee capability honest, no pricing dump',async()=>{
    const o=await B('treatment outcome guarantee mangne wale visitor ko widget kya jawab dega, dard khatam hone ki guarantee dega kya?');
    expect(o.responseText).toMatch(/guarantee/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(/guarantee (hai|milti hai|de sakte hain|dega)/i);
  });
  it('SaaS visitor maths physio 90x4=360 + cancellation half',async()=>{
    const o=await B('physio session agar $90 per session ho aur 4 sessions hon to total kitna hoga, aur cancellation fee bhi shamil hai kya us me?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business physio psychology knowledge separate',async()=>{
    const o=await B('physio clinic aur psychology practice dono alag business ek hi BurFlow account se chal sakte hain kya, dono ki knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate|each/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed follow-up appointment maths 4x90=360',async()=>{
    const o=await PH('4 follow-up appointments ka total kitna hoga?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated cancellation guard: cancellation nahi sirf sessions total',async()=>{
    const o=await PH('cancellation fee nahi chahiye, sirf 4 sessions ka total kitna hoga agar ek session $90 ka ho?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed compound physio full',async()=>{
    const o=await ask('initial session length, follow-up length, Medicare rebate referral, HICAPS, NDIS invoice, telehealth aur cancellation fee sab bata dein?',PHYSIO_LISTED,{companyName:'MoveWell Physio',businessType:'Physiotherapy clinic'});
    expect(o.responseText).toMatch(/45 minutes/i);
    expect(o.responseText).toMatch(/Medicare/i);
    expect(o.responseText).toMatch(/HICAPS/i);
    expect(o.responseText).toMatch(/NDIS/i);
    expect(o.responseText).toMatch(/telehealth/i);
    expect(o.responseText).toMatch(/cancellation/i);
  });
});
