import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const MIG=['[Consultation] Migration consultation A$180 per consultation.','[Visa application] Visa application A$1200 per applicant.',
 '[Services] Migration advice for visa applicants.','[Hours] Migration office open Monday to Friday 9am to 5pm.'].join('\n');
const MIG_LISTED=MIG+'\n[Migration services] Student visa applications are handled by our team. Partner visa applications are handled by our team. Skilled visa points are shown on our points page. Eligibility is assessed case by case. Our agents are MARA registered migration agents. Consultation fees are shown on our fees page. Processing times are shown on our processing page. We never guarantee a visa grant or permanent residency. A documents checklist is provided for each application. English test requirements such as IELTS are shown on our requirements page. Skills assessments are arranged through the assessing authority. Expressions of interest are submitted through SkillSelect. State nomination requirements are shown on our nomination page. Visitor visa applications for parents are handled by our team. Tourist visa applications are handled by our team. Bridging visa options are explained by our team. Visa refusal options and appeal rights are explained by our team. Employer sponsored work visas are handled by our team. Government fees are separate from our agent fee. Permanent residency pathways are explained by our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,MIG,{companyName:'OzPath Migration',businessType:'Migration Agency'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain116 — 2026-12-23 14:53 PKT: fresh class migration
 * agent / visa consultancy (migration agent/visa agent 0,
 * student/partner/skilled/visitor/tourist/bridging visa 0,
 * MARA 0, permanent residency/citizenship 0, skills
 * assessment/EOI/state nomination 0, visa refusal/grant/
 * application 0 non-test tip a6fe192; sirf generic bare
 * visa/immigration canned + payment-card Visa + competitor-
 * switch migration tha — teeno neighbour guards).
 * Generic core: own-KB line quoted jab listed, warna
 * specific honest + team route; invented price/fee/
 * guarantee/free/timeframe/eligibility/points kabhi nahi. */
describe('brain116 migration agent core',()=>{
  it('student visa + partner visa compound, no hammock hijack',async()=>{
    const o=await S('student visa ke liye apply kar sakte hain kya, partner visa bhi handle karte hain kya aap?');
    expect(o.responseText).toMatch(/student visa/i); expect(o.responseText).toMatch(/partner visa/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('skilled visa points + eligibility pakka compound, no loyalty hijack',async()=>{
    const o=await S('skilled visa ke liye kitne points chahiye hote hain, main eligible hun kya pakka batao?');
    expect(o.responseText).toMatch(/points/i); expect(o.responseText).toMatch(/eligible|eligibility/i);
    expect(o.responseText).not.toMatch(/loyalty/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('MARA registered + consultation fee compound',async()=>{
    const o=await S('aap MARA registered migration agent hain kya, consultation fee kitni hai?');
    expect(o.responseText).toMatch(/MARA/i); expect(o.responseText).toMatch(/consultation fee/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('processing time + visa grant guarantee compound honest',async()=>{
    const o=await S('visa processing mein kitna time lagega, visa grant ki guarantee milti hai kya?');
    expect(o.responseText).toMatch(/processing/i); expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('documents checklist + English test IELTS compound, no language hijack',async()=>{
    const o=await S('visa application ke liye documents checklist mil sakti hai kya, English test IELTS ya PTE lazmi hai kya?');
    expect(o.responseText).toMatch(/documents checklist/i); expect(o.responseText).toMatch(/IELTS|english test/i);
    expect(o.responseText).not.toMatch(/English mein baat ho sakti/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('skills assessment + EOI compound',async()=>{
    const o=await S('skills assessment karwana padta hai kya, expression of interest EOI bhi submit karte hain kya?');
    expect(o.responseText).toMatch(/skills assessment/i); expect(o.responseText).toMatch(/expression of interest|EOI/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('state nomination + permanent residency guarantee compound honest',async()=>{
    const o=await S('state nomination mil sakti hai kya, permanent residency PR milne ki guarantee hai kya?');
    expect(o.responseText).toMatch(/state nomination/i); expect(o.responseText).toMatch(/permanent residency/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor visa parents + tourist visa compound, no Visa-card hijack',async()=>{
    const o=await S('visitor visa par parents ko bula sakte hain kya, tourist visa bhi lagta hai kya yahan se?');
    expect(o.responseText).toMatch(/visitor visa/i); expect(o.responseText).toMatch(/tourist visa/i);
    expect(o.responseText).not.toMatch(/Visa se payment/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('bridging visa + refusal appeal compound',async()=>{
    const o=await S('bridging visa milta hai kya application ke doran, visa refusal ho jaye to appeal kar sakte hain kya?');
    expect(o.responseText).toMatch(/bridging visa/i); expect(o.responseText).toMatch(/refusal/i);
    expect(o.responseText).toMatch(/appeal/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('employer sponsor work visa + government fees vs agent fee compound',async()=>{
    const o=await S('employer sponsor work visa hota hai kya, government fees aur agent fee alag alag hoti hai kya?');
    expect(o.responseText).toMatch(/employer|sponsor/i); expect(o.responseText).toMatch(/government fees/i);
    expect(o.responseText).toMatch(/agent fee/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed student partner MARA documents quoted',async()=>{
    const o=await ask('student visa, partner visa, MARA registered agent aur documents checklist sab bata dein?',MIG_LISTED,{companyName:'OzPath Migration',businessType:'Migration Agency'});
    expect(o.responseText).toMatch(/student visa/i); expect(o.responseText).toMatch(/partner visa/i);
    expect(o.responseText).toMatch(/MARA registered/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed points eligibility processing guarantee quoted',async()=>{
    const o=await ask('skilled visa points, eligibility, processing time aur visa grant guarantee sab bata dein?',MIG_LISTED,{companyName:'OzPath Migration',businessType:'Migration Agency'});
    expect(o.responseText).toMatch(/points/i); expect(o.responseText).toMatch(/never guarantee/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain116 migration agent terms',()=>{
  it('listed skills assessment EOI state nomination quoted',async()=>{
    const o=await ask('skills assessment, expression of interest aur state nomination sab bata dein?',MIG_LISTED,{companyName:'OzPath Migration',businessType:'Migration Agency'});
    expect(o.responseText).toMatch(/skills assessment/i); expect(o.responseText).toMatch(/state nomination/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed visitor bridging refusal government fees quoted',async()=>{
    const o=await ask('visitor visa parents, bridging visa, visa refusal appeal aur government fees sab bata dein?',MIG_LISTED,{companyName:'OzPath Migration',businessType:'Migration Agency'});
    expect(o.responseText).toMatch(/visitor visa/i); expect(o.responseText).toMatch(/bridging/i);
    expect(o.responseText).toMatch(/government fees are separate/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('consultation fee pakka honest, no invented amount',async()=>{
    const o=await B('MARA registered agent aur consultation fee ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/MARA/i); expect(o.responseText).toMatch(/consultation fee/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('processing time pakka honest, no setup-time dump',async()=>{
    const o=await B('visa processing time pakka mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/processing/i);
    expect(o.responseText).not.toMatch(/setup time|deploy in under/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain116 wagbreeze/saas variants',()=>{
  it('WagBreeze student partner visa, no hammock hijack',async()=>{
    const o=await W('student visa ke liye apply kar sakte hain kya, partner visa bhi handle karte hain kya aap?');
    expect(o.responseText).toMatch(/student visa/i); expect(o.responseText).toMatch(/partner visa/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + migration consultation book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur migration consultation bhi book kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/migration consultation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS migration agency capability, no content-migration/pricing dump',async()=>{
    const o=await B('migration agency ke liye BurFlow student visa aur partner visa ke sawal handle karega kya, eligibility invent kiye baghair?');
    expect(o.responseText).toMatch(/student visa/i); expect(o.responseText).toMatch(/partner visa/i);
    expect(o.responseText).not.toMatch(/content migration/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business migration agency + pet store alag knowledge',async()=>{
    const o=await B('migration agency aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(/content migration/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS visa grant guarantee honest, no pricing dump',async()=>{
    const o=await B('visa grant ki guarantee mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i); expect(o.responseText).toMatch(/visa grant|visa/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS documents checklist + IELTS, no language/pricing dump',async()=>{
    const o=await B('documents checklist aur English test IELTS ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/documents checklist/i); expect(o.responseText).toMatch(/IELTS|english test/i);
    expect(o.responseText).not.toMatch(/English mein baat ho sakti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS skills assessment EOI state nomination, no pricing dump',async()=>{
    const o=await B('skills assessment, EOI aur state nomination ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/skills assessment/i); expect(o.responseText).toMatch(/state nomination/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (migration hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/student visa|MARA|migration consultation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain116 maths',()=>{
  it('visitor-premise per-consultation maths + documents checklist honest',async()=>{
    const o=await B('agar migration consultation $180 per consultation ho aur 3 consultations hon to total kitna hoga, aur documents checklist us me shamil hai kya?');
    expect(o.responseText).toMatch(/540/); expect(o.responseText).toMatch(/documents checklist/i);
    expect(o.responseText).not.toMatch(/content migration/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-applicant maths + government fees honest',async()=>{
    const o=await B('agar visa application fee $1200 per applicant ho aur 2 applicants hon to total kitna hoga, aur government fees us me shamil hai kya?');
    expect(o.responseText).toMatch(/2400/); expect(o.responseText).toMatch(/government fees/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-consultation maths',async()=>{
    const o=await S('migration consultations 3 consultations ka total kitna hoga?');
    expect(o.responseText).toMatch(/540/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-applicant maths',async()=>{
    const o=await S('visa application 2 applicants ka total kitna hoga?');
    expect(o.responseText).toMatch(/2,?400/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated documents checklist guard: maths only, no checklist shape',async()=>{
    const o=await B('agar migration consultation $180 per consultation ho aur 3 consultations hon to total kitna hoga, documents checklist nahi chahiye?');
    expect(o.responseText).toMatch(/540/);
    expect(o.responseText).not.toMatch(/documents checklist[^.]*listed nahi/i);
  });
  it('negated government fees guard: maths only, no government fees shape',async()=>{
    const o=await B('agar visa application fee $1200 per applicant ho aur 2 applicants hon to total kitna hoga, government fees nahi chahiye?');
    expect(o.responseText).toMatch(/2400/);
    expect(o.responseText).not.toMatch(/government fees[^.]*listed nahi/i);
  });
});
describe('brain116 neighbour guards',()=>{
  it('Visa card payment neighbour par migration shape NAHI',async()=>{
    const o=await W('payment Visa card se kar sakte hain kya, Mastercard bhi accept karte hain kya?');
    expect(o.responseText).not.toMatch(/student visa|MARA|migration consultation|documents checklist/i);
  });
  it('competitor agent migration switch neighbour par visa shape NAHI',async()=>{
    const o=await B('competitor agent se BurFlow par migrate karne ka process kya hai, data switch ho jayega kya?');
    expect(o.responseText).not.toMatch(/student visa|MARA|visa grant|documents checklist/i);
  });
  it('IELTS prep course tutoring neighbour par migration shape NAHI',async()=>{
    const o=await B('IELTS course ki fees kitni hai, IELTS prep classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/student visa|MARA|visa grant|migration consultation/i);
  });
  it('art classes neighbour par migration shape NAHI',async()=>{
    const o=await B('bachon ke liye kids art classes milti hain kya, pottery classes bhi hoti hain kya?');
    expect(o.responseText).not.toMatch(/student visa|MARA|visa grant/i);
  });
  it('childcare neighbour par migration shape NAHI',async()=>{
    const o=await B('childcare enrolment kis age se shuru hoti hai, babies aur toddlers rooms hain kya?');
    expect(o.responseText).not.toMatch(/student visa|MARA|visa grant/i);
  });
  it('mortgage broker neighbour par migration shape NAHI',async()=>{
    const o=await B('home loan ke liye mortgage broker kitni fee leta hai, loan approval ki guarantee milti hai kya?');
    expect(o.responseText).not.toMatch(/student visa|MARA|visa grant|migration consultation/i);
  });
  it('dog vest neighbour par migration shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/student visa|MARA|migration consultation/i);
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
