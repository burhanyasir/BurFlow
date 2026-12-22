import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement.'].join('\n\n');
const HOME=[
 '[Analytics] Analytics dashboard: conversation volume, time on page, entry pages, exit pages and top journeys.',
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const DENTAL=['[Cleaning] Check-up and clean is A$180.','[Whitening] Teeth whitening is A$399.','[Emergency] Emergency appointments same day for tooth pain, call before 10am.','[Insurance] We accept all major health funds, HICAPS on the spot claiming.','[Hours] Open Monday to Saturday 8am to 6pm.'].join('\n');
const PHYSIO=['[Sessions] Initial physio assessment is A$110. Follow-up session is A$85.','[Referral] No referral needed for private patients.','[Home visits] Home visits available within 10km for A$140.','[Classes] Pilates classes A$35 per class.'].join('\n');
const ACCT=['[Tax] Individual tax return from A$165.','[BAS] BAS lodgement is A$220 per quarter.','[Business] Company tax return from A$880.','[Hours] Open Monday to Friday 9am to 5pm.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const D=(m:string)=>ask(m,DENTAL,{companyName:'BrightSmile Dental',businessType:'Dental clinic'});
const P=(m:string)=>ask(m,PHYSIO,{companyName:'MoveWell Physio',businessType:'Physiotherapy clinic'});
const A=(m:string)=>ask(m,ACCT,{companyName:'ClearTax Accounting',businessType:'Accounting firm'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Plans|Services|Courses)/i;
/** Brain65 — live hunt 2026-12-22 04:53 PKT (21 novel typed
 * probes, unavailable/leak/wrong-price 0) + dental/physio/
 * accounting fresh shapes. Reproduce-first: 12 local fails
 * (invoice GST-subtopic, subscription shipping dodge, chew-proof
 * efficacy/vest binding, handoff-notification, spam canned,
 * onboarding plans dodge, GDPR unnamed, dental HICAPS canned,
 * physio referral-discount binding + home-visit wrong price,
 * accounting tax-return GST hijack, audit canned). Damaged-photo
 * and WooCommerce already fixed in Brain55-64 local stack —
 * guards below. Local evidence only; live retest is the gate. */
describe('brain65 WagBreeze sub-topics',()=>{
  it('tax invoice: invoice addressed, not GST inclusion',async()=>{
    const o=await W('order ke baad tax invoice milega kya, GST wala invoice chahiye mujhe?');
    expect(o.responseText).toMatch(/invoice/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/GST\/tax price mein included/i);
  });
  it('subscription auto-ship: specific honest, not shipping recital',async()=>{
    const o=await W('kya vest subscription par har mahine auto-ship ho sakta hai?');
    expect(o.responseText).toMatch(/subscription|auto-ship/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('chew-proof guarantee: no chew-proof promise, no vest soak',async()=>{
    const o=await W('mat chew-proof hai kya, kutta kaat le to guarantee milegi?');
    expect(o.responseText).toMatch(/chew/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/bhigo kar nichor/i);
  });
  it('guards: damaged photo process + remote free shipping',async()=>{
    const d=await W('product damaged aya to photo bhejna hoga, process kya hai?');
    expect(d.responseText).toMatch(/photo/i);
    expect(d.responseText).toMatch(/refund ya replacement|refund or/i);
    const r=await W('remote area mein hoon, free shipping wahan bhi hai ya extra lagega?');
    expect(r.responseText).toMatch(/free/i);
  });
});
describe('brain65 SaaS sub-topics',()=>{
  it('handoff notification channel specific honest',async()=>{
    const o=await B('customer human se baat mange to mujhe notification kaise milega?');
    expect(o.responseText).toMatch(/notification/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('spam/abuse protection specific honest',async()=>{
    const o=await B('spam ya abuse messages se protection hai BurFlow mein?');
    expect(o.responseText).toMatch(/spam/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('onboarding help addressed, not plans list',async()=>{
    const o=await B('setup mein onboarding help milti hai ya khud hi karna padega sab?');
    expect(o.responseText).toMatch(/onboarding/i);
    expect(o.responseText).not.toMatch(/^Plans ye hain/i);
  });
  it('GDPR/residency named, no compliance claim',async()=>{
    const o=await B('mera customer data kahan store hota hai, GDPR compliant hai kya?');
    expect(o.responseText).toMatch(/GDPR/);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/GDPR compliant hai(?!.*nahi)/i);
  });
  it('guards: WooCommerce embed + seats honest',async()=>{
    const w=await B('WooCommerce site par bhi BurFlow chal jayega kya?');
    expect(w.responseText).toMatch(/WooCommerce/);
    expect(w.responseText).not.toMatch(CANNED);
    const s=await B('plan mein kitni team seats shamil hain, extra seat ka charge hai?');
    expect(s.responseText).toMatch(/listed nahi|not listed/i);
  });
});
describe('brain65 dental/physio/accounting',()=>{
  it('dental health fund HICAPS listed surfaced',async()=>{
    const o=await D('health fund insurance claim on the spot ho jata hai kya?');
    expect(o.responseText).toMatch(/HICAPS|health funds/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('physio referral-needed listed, not referral discount',async()=>{
    const o=await P('physio ke liye doctor ka referral lazmi hai kya?');
    expect(o.responseText).toMatch(/no referral needed/i);
    expect(o.responseText).not.toMatch(/discount/i);
  });
  it('physio home visit listed 140/10km, not assessment price',async()=>{
    const o=await P('ghar par home visit ho sakti hai physio ki, charges kya hain?');
    expect(o.responseText).toMatch(/140/);
    expect(o.responseText).not.toMatch(/110/);
  });
  it('accounting individual + company tax return fees, no GST hijack',async()=>{
    const i=await A('individual tax return file karwane ki fees kitni hai?');
    expect(i.responseText).toMatch(/165/);
    expect(i.responseText).not.toMatch(/GST\/tax price mein included/i);
    const c=await A('company tax return ki fees kitni se shuru hoti hai?');
    expect(c.responseText).toMatch(/880/);
  });
  it('accounting audit specific honest',async()=>{
    const o=await A('kya aap audit services bhi dete hain?');
    expect(o.responseText).toMatch(/audit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guards: dental clean 180, physio initial 110, BAS 220',async()=>{
    expect((await D('check-up aur cleaning ki fees kitni hai?')).responseText).toMatch(/180/);
    expect((await P('pehli physio assessment ki fees kitni hai?')).responseText).toMatch(/110/);
    expect((await A('BAS lodgement per quarter kitne mein ho jata hai?')).responseText).toMatch(/220/);
  });
});
