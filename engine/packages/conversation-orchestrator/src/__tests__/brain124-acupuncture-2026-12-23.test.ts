import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const ACU=['[Acupuncture] Acupuncture A$90 per session.',
 '[Services] Acupuncture clinic services.','[Hours] Acupuncture clinic open Monday to Saturday 9am to 6pm.'].join('\n');
const ACU_LISTED=ACU+'\n[Acupuncture services] Acupuncture services are available at our clinic. Acupuncture prices per session are shown on our price list. Initial consultation and follow-up acupuncture sessions are explained on our services page. Acupuncture for back pain, neck pain and migraine is explained on our conditions page. Single-use sterile acupuncture needles are explained on our hygiene page. Acupuncture session duration and number of sessions are explained on our services page. Acupuncture during pregnancy is explained on our policy page. Health fund rebates for acupuncture are explained on our fees page. Cupping, moxibustion and Chinese herbal medicine with acupuncture are explained on our services page. Registered acupuncture practitioner qualifications are explained on our team page. Acupuncture bookings can be made with our team. Acupuncture cancellation policy is explained on our policy page.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,ACU,{companyName:'City Acupuncture Clinic',businessType:'Acupuncture Clinic'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain124 — 2026-12-23 20:32 PKT: acupuncture
 * clinic completer, fresh vertical. Travel agent
 * candidate duplicate nikla (Brain89 tour operator
 * pehle se hai), acupuncture/cupping/moxibustion/
 * acupressure non-test engine par 0 hits. Dry
 * needling (physio) aur tattoo needles sirf
 * neighbours. Own-KB line quoted jab listed, warna
 * specific honest + team route; invented price/
 * duration/sessions/cure guarantee/free/pregnancy
 * safety/health fund rebate/registration kabhi
 * nahi. */
describe('brain124 acupuncture core',()=>{
  it('acupuncture availability + price per session compound, no hammock hijack',async()=>{
    const o=await S('acupuncture available hai kya, acupuncture price kitni hai per session?');
    expect(o.responseText).toMatch(/acupuncture/i); expect(o.responseText).toMatch(/per session|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('initial consultation vs follow-up compound',async()=>{
    const o=await S('acupuncture initial consultation aur follow-up session mein kya farq hai?');
    expect(o.responseText).toMatch(/initial consultation/i); expect(o.responseText).toMatch(/follow-up/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('back pain neck pain migraine compound, cure invent NAHI',async()=>{
    const o=await S('acupuncture back pain, neck pain aur migraine ke liye ho sakti hai kya?');
    expect(o.responseText).toMatch(/back pain|neck pain|migraine/i);
    expect(o.responseText).not.toMatch(/pakka theek ho jayega|cure ho jayega pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('needles pain + single-use sterile compound',async()=>{
    const o=await S('acupuncture needles se dard hoga kya, single-use sterile needles use hoti hain kya?');
    expect(o.responseText).toMatch(/needle/i); expect(o.responseText).toMatch(/single-use|sterile|dard/i);
    expect(o.responseText).not.toMatch(/bilkul dard nahi hoga pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('session duration + kitne sessions honest, duration invent NAHI',async()=>{
    const o=await S('acupuncture session duration kitna hota hai aur kitne sessions lagenge?');
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/\d+ minute ka session pakka|\d+ sessions pakka lagenge/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pregnancy safety honest, safe guarantee NAHI',async()=>{
    const o=await S('pregnancy mein acupuncture safe hai kya?');
    expect(o.responseText).toMatch(/pregnancy/i);
    expect(o.responseText).not.toMatch(/pregnancy mein bilkul safe hai pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('health fund rebate honest, rebate invent NAHI',async()=>{
    const o=await S('acupuncture par health fund rebate milta hai kya?');
    expect(o.responseText).toMatch(/health fund/i);
    expect(o.responseText).not.toMatch(/rebate milta hai pakka|\d+% rebate/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cupping moxibustion herbal compound',async()=>{
    const o=await S('acupuncture ke saath cupping, moxibustion aur Chinese herbal medicine bhi hoti hai kya?');
    expect(o.responseText).toMatch(/cupping/i); expect(o.responseText).toMatch(/moxibustion|herbal/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('registered practitioner qualification honest, registration invent NAHI',async()=>{
    const o=await S('acupuncturist registered practitioner hai kya, qualification kya hai?');
    expect(o.responseText).toMatch(/registered|practitioner|qualification/i);
    expect(o.responseText).not.toMatch(/registered hai pakka|qualification pakka hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cure guarantee honest, cure invent NAHI',async()=>{
    const o=await S('acupuncture se back pain pakka theek hone ki guarantee hai kya?');
    expect(o.responseText).toMatch(/guarantee|garanti|cure|theek/i);
    expect(o.responseText).not.toMatch(/guarantee hai pakka|pakka theek ho jayega/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cancellation policy compound',async()=>{
    const o=await S('acupuncture appointment cancellation policy kya hai, late cancel par fee hai kya?');
    expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed initial needles health fund quoted',async()=>{
    const o=await ask('acupuncture initial consultation, single-use needles aur health fund rebate sab bata dein?',ACU_LISTED,{companyName:'City Acupuncture Clinic',businessType:'Acupuncture Clinic'});
    expect(o.responseText).toMatch(/initial consultation/i); expect(o.responseText).toMatch(/needle|health fund/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed cupping pregnancy cancellation quoted',async()=>{
    const o=await ask('acupuncture cupping, pregnancy aur cancellation policy sab bata dein?',ACU_LISTED,{companyName:'City Acupuncture Clinic',businessType:'Acupuncture Clinic'});
    expect(o.responseText).toMatch(/cupping/i); expect(o.responseText).toMatch(/pregnancy|cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain124 acu terms',()=>{
  it('cure pakka guarantee honest, no pricing dump',async()=>{
    const o=await B('acupuncture cure ki pakka guarantee mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/cure|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('free acupuncture guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free acupuncture session ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain124 wagbreeze/saas variants',()=>{
  it('WagBreeze acupuncture price + health fund, no hammock/shipping hijack',async()=>{
    const o=await W('acupuncture price kitni hai per session aur health fund rebate milta hai kya?');
    expect(o.responseText).toMatch(/per session|price/i); expect(o.responseText).toMatch(/health fund/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + acupuncture booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur acupuncture booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/acupuncture booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS acupuncture capability, no pricing/privacy dump',async()=>{
    const o=await B('acupuncture clinic ke liye BurFlow per session price aur initial consultation ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per session/i); expect(o.responseText).toMatch(/initial consultation/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business acupuncture + pet store alag knowledge',async()=>{
    const o=await B('acupuncture clinic aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS needles pregnancy duration, no widget dump',async()=>{
    const o=await B('acupuncture needles, pregnancy safety aur session duration ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/needle/i); expect(o.responseText).toMatch(/pregnancy|duration/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS cupping herbal registered, no pricing dump',async()=>{
    const o=await B('acupuncture cupping, Chinese herbal medicine aur registered practitioner ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/cupping/i); expect(o.responseText).toMatch(/herbal|registered|practitioner/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (acupuncture hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/acupuncture booking|acupuncture price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain124 maths',()=>{
  it('visitor-premise per-session maths + herbal honest',async()=>{
    const o=await B('agar acupuncture $90 per session ho aur 6 sessions hon to total kitna hoga, aur Chinese herbal medicine us me shamil hai kya?');
    expect(o.responseText).toMatch(/540/); expect(o.responseText).toMatch(/herbal/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise follow-up maths + initial consultation honest',async()=>{
    const o=await B('agar acupuncture follow-up $70 per session ho aur 4 sessions hon to total kitna hoga, aur initial consultation us me shamil hai kya?');
    expect(o.responseText).toMatch(/280/); expect(o.responseText).toMatch(/initial consultation/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-session maths',async()=>{
    const o=await S('acupuncture 6 sessions ka total kitna hoga?');
    expect(o.responseText).toMatch(/540/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-session maths 3 sessions',async()=>{
    const o=await S('acupuncture 3 sessions ka total kitna hoga?');
    expect(o.responseText).toMatch(/270/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated herbal guard: maths only, no herbal shape',async()=>{
    const o=await B('agar acupuncture $90 per session ho aur 6 sessions hon to total kitna hoga, herbal medicine nahi chahiye?');
    expect(o.responseText).toMatch(/540/);
    expect(o.responseText).not.toMatch(/herbal[^.]*listed nahi/i);
  });
  it('negated initial consultation guard: maths only, no initial shape',async()=>{
    const o=await B('agar acupuncture $90 per session ho aur 6 sessions hon to total kitna hoga, initial consultation nahi chahiye?');
    expect(o.responseText).toMatch(/540/);
    expect(o.responseText).not.toMatch(/initial consultation[^.]*listed nahi/i);
  });
});
describe('brain124 neighbour guards',()=>{
  it('dry needling physio neighbour par acupuncture shape NAHI',async()=>{
    const o=await B('physiotherapy mein dry needling hoti hai kya, fee kitni hai?');
    expect(o.responseText).not.toMatch(/acupuncture booking|acupuncture price/i);
  });
  it('tattoo needles neighbour par acupuncture shape NAHI',async()=>{
    const o=await B('tattoo studio mein single-use needles use hoti hain kya, hygiene kaisi hai?');
    expect(o.responseText).not.toMatch(/acupuncture booking|acupuncture price/i);
  });
  it('massage neighbour par acupuncture shape NAHI',async()=>{
    const o=await B('massage therapy karwani hai, price kitni hai per session?');
    expect(o.responseText).not.toMatch(/acupuncture booking|acupuncture price/i);
  });
  it('chiropractor neighbour par acupuncture shape NAHI',async()=>{
    const o=await B('chiropractor se back pain ka treatment milta hai kya, price kitni hai?');
    expect(o.responseText).not.toMatch(/acupuncture booking|acupuncture price/i);
  });
  it('locksmith neighbour par acupuncture shape NAHI',async()=>{
    const o=await B('locksmith available hai kya, key cutting price kitni hai per key?');
    expect(o.responseText).not.toMatch(/acupuncture booking|acupuncture price/i);
  });
  it('dog vest exchange neighbour par acupuncture shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/acupuncture booking|acupuncture price/i);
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
