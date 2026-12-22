import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement. Change of mind: We do not offer change-of-mind refunds, except as required by Australian consumer law.'].join('\n\n');
const HOME=[
 '[Analytics] Analytics dashboard: conversation volume, time on page, entry pages, exit pages and top journeys.',
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const SALON=['[Cuts] Ladies cut and blow-dry is A$85. Kids haircut (under 12) is A$35.','[Colour] Full head colour from A$160. Keratin smoothing treatment from A$220.','[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const GYM=['[Membership] Gym membership is A$18 per week, no lock-in contract. Joining fee is A$49.','[Classes] Group fitness classes included in membership. Personal training session is A$60.','[Hours] Open 24 hours for members.'].join('\n');
const REST=['[Menu] Mains from A$24. Kids menu A$12. Halal options available. Gluten-free options available.','[Booking] Bookings recommended on weekends.','[Hours] Open daily 11am to 10pm.'].join('\n');
const CLINIC=['[Fees] Standard GP consult is A$85, Medicare rebate applies. Flu vaccination is A$25.','[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const HOTEL=['[Rooms] Twin room A$180 per night. Family room A$240 per night.','[Policy] Free cancellation up to 48 hours before check-in. Check-in from 2pm, check-out by 10am.','[Extras] Breakfast buffet A$25 per person. Parking A$15 per night.'].join('\n');
const TUTOR=['[Courses] Year 10 maths tutoring A$60 per hour. Year 12 maths tutoring A$70 per hour. Sibling discount 10%.','[Trial] First trial class free. Make-up class can be rescheduled within the same week.'].join('\n');
const LEGAL=['[Fees] First consultation free. Conveyancing fixed fee A$1,450. Will drafting A$450.','[Areas] Family law, conveyancing, wills and estates.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const S=(m:string)=>ask(m,SALON,{companyName:'Glow Hair Salon',businessType:'Hair salon'});
const G=(m:string)=>ask(m,GYM,{companyName:'PulseFit Gym',businessType:'Gym'});
const R=(m:string)=>ask(m,REST,{companyName:'Spice Route Restaurant',businessType:'Restaurant'});
const C=(m:string)=>ask(m,CLINIC,{companyName:'CityCare Medical',businessType:'Medical clinic'});
const H=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Stay Hotel',businessType:'Hotel'});
const T=(m:string)=>ask(m,TUTOR,{companyName:'BrightMinds Tutoring',businessType:'Tutoring'});
const L=(m:string)=>ask(m,LEGAL,{companyName:'Harbour Legal',businessType:'Law firm'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Plans|Services|Courses|Menu)/i;
/** Brain67 — supervisor 06:32 PKT 2026-12-22 fresh angles,
 * 44-shape reproduce-first probe, both tenants + salon/gym/
 * restaurant/clinic/hotel/tutoring/legal. Fails: listed
 * keratin/kids-cut/joining-fee/gluten-free canned or denied,
 * bulk-billing wholesale hijack, group-booking/late-arrival
 * SaaS booking-feature line, price-adjust/cancel-order
 * dodges, anxiety claim canned, SaaS affiliate/webhook-retry/
 * IP/PO/sandbox dodges. Local evidence only; live chip+typed
 * retest is the gate, sell-ready NAHI. */
describe('brain67 WagBreeze sub-topics',()=>{
  it('price adjustment addressed, not exchange quote',async()=>{
    const o=await W('order ke baad price kam ho jaye to difference refund milta hai, price adjustment policy hai?');
    expect(o.responseText).toMatch(/price adjustment|difference refund/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('cancel order before dispatch addressed, not shipping recital',async()=>{
    const o=await W('order cancel karna hai dispatch se pehle, cancel ho sakta hai?');
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/order number/i);
  });
  it('anxiety/calming claim: specific honest, no health claim',async()=>{
    const o=await W('vest pehnane se dog ki anxiety kam ho jati hai kya, calming effect hai?');
    expect(o.responseText).toMatch(/anxiety|calming/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('arthritis/joint claim + back-in-stock notify specific',async()=>{
    const a=await W('senior dog hai arthritis hai, mat se joints ko faida hoga kya?');
    expect(a.responseText).toMatch(/arthritis|joints/i);
    expect(a.responseText).toMatch(/listed nahi|not listed/i);
    const n=await W('vest out of stock ho jaye to back in stock notify / waitlist par naam likh sakta hun?');
    expect(n.responseText).toMatch(/waitlist|notify/i);
    expect(n.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('guards: loyalty honest, vest price, bulk still bulk',async()=>{
    expect((await W('loyalty points ya rewards program hai kya?')).responseText).toMatch(/loyalty/i);
    expect((await W('vest kitne ki hai?')).responseText).toMatch(/59\.95/);
    const bulk=await W('20 vest bulk mein lun to total kitna hoga wholesale rate hai?');
    expect(bulk.responseText).not.toMatch(/bulk billing/i);
  });
});
describe('brain67 SaaS sub-topics',()=>{
  it('uptime/SLA credits specific, no invented number promise',async()=>{
    const o=await B('uptime guarantee kitni hai, downtime ho to SLA credits milte hain kya?');
    expect(o.responseText).toMatch(/uptime|SLA/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('webhook retry + sandbox + IP allowlist specific',async()=>{
    const w=await B('webhook fail ho jaye to retry hota hai kya, kitni dafa?');
    expect(w.responseText).toMatch(/webhook/i); expect(w.responseText).toMatch(/retry/i);
    const s=await B('sandbox ya test mode environment milta hai live se pehle testing ke liye?');
    expect(s.responseText).toMatch(/sandbox|test-mode/i);
    expect(s.responseText).toMatch(/listed nahi|not listed/i);
    const ip=await B('IP allowlist ya firewall restriction laga sakte hain dashboard par?');
    expect(ip.responseText).toMatch(/IP allowlist|firewall/i);
    expect(ip.responseText).not.toMatch(CANNED);
  });
  it('affiliate + purchase order specific, not plans dodge',async()=>{
    const a=await B('BurFlow ka affiliate ya referral commission program hai kya, kitna percent milta hai?');
    expect(a.responseText).toMatch(/affiliate|referral/i);
    expect(a.responseText).toMatch(/listed nahi|not listed/i);
    const po=await B('company purchase order (PO) aur bank transfer se payment kar sakti hai kya?');
    expect(po.responseText).toMatch(/purchase order|bank transfer/i);
    expect(po.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('guards: Pro price + cancel anytime still work',async()=>{
    expect((await B('Pro plan kitne ka hai?')).responseText).toMatch(/49/);
    expect((await B('plan kabhi bhi cancel kar sakta hun, cancel anytime hai?')).responseText).toMatch(/cancel anytime/i);
  });
});
describe('brain67 salon/gym/restaurant/clinic',()=>{
  it('keratin 220 + kids cut 35 listed prices surface',async()=>{
    expect((await S('keratin smoothing treatment ki price kitni se shuru hai?')).responseText).toMatch(/220/);
    expect((await S('bachay ki haircut kitne ki hai, under 12 kids cut price batao')).responseText).toMatch(/35/);
  });
  it('late arrival + guest pass + student discount specific',async()=>{
    const l=await S('appointment par 20 minute late ho jaun to kya hoga, late arrival policy hai?');
    expect(l.responseText).toMatch(/late/i); expect(l.responseText).not.toMatch(/booking wala feature/i);
    expect((await G('dost ko guest pass par free la sakta hun kya ek din ke liye?')).responseText).toMatch(/guest pass/i);
    expect((await G('student discount milta hai kya membership par concession rate hai?')).responseText).toMatch(/student|concession/i);
  });
  it('joining fee 49 surfaces, not membership price only',async()=>{
    expect((await G('joining fee kitni hai membership shuru karne par?')).responseText).toMatch(/49/);
  });
  it('gluten-free + halal listed surface; split bill + group + dog specific',async()=>{
    const g=await R('gluten free khana milta hai kya, allergy hai mujhe');
    expect(g.responseText).toMatch(/gluten/i); expect(g.responseText).not.toMatch(/listed nahi/i);
    expect((await R('halal options milte hain kya menu mein?')).responseText).toMatch(/halal options available/i);
    expect((await R('bill split kar sakte hain kya doston ke darmiyan alag alag pay karna hai')).responseText).toMatch(/split/i);
    const grp=await R('20 logon ki group booking ho sakti hai kya birthday ke liye?');
    expect(grp.responseText).toMatch(/group/i); expect(grp.responseText).not.toMatch(/booking wala feature/i);
    expect((await R('outdoor seating par dog la sakte hain kya pet friendly hai?')).responseText).toMatch(/dog/i);
  });
  it('clinic results/repeat-script specific; bulk billing not wholesale',async()=>{
    expect((await C('test results online portal par milte hain kya ya clinic ana padega?')).responseText).toMatch(/results/i);
    expect((await C('repeat prescription bina consult ke mil sakta hai kya?')).responseText).toMatch(/repeat prescription/i);
    const bb=await C('bulk billing hoti hai kya ya gap fee deni padti hai?');
    expect(bb.responseText).toMatch(/bulk billing/i);
    expect(bb.responseText).toMatch(/medicare rebate/i);
    expect(bb.responseText).not.toMatch(/wholesale/i);
  });
  it('guards: flu 25, gym 18/week',async()=>{
    expect((await C('flu vaccination ki price kitni hai clinic mein?')).responseText).toMatch(/25/);
    expect((await G('gym membership per week kitni hai?')).responseText).toMatch(/18/);
  });
});
describe('brain67 hotel/tutoring/legal',()=>{
  it('early check-in surfaces listed 2pm; luggage/shuttle/adjoining specific',async()=>{
    const e=await H('early check-in subah 9 baje ho sakta hai kya, charge hai?');
    expect(e.responseText).toMatch(/early check-in/i); expect(e.responseText).toMatch(/2pm/);
    expect((await H('check-out ke baad luggage storage milta hai kya kuch ghante?')).responseText).toMatch(/luggage/i);
    expect((await H('airport shuttle service hai kya hotel se?')).responseText).toMatch(/shuttle/i);
    expect((await H('adjoining ya connecting rooms mil sakte hain kya family ke liye?')).responseText).toMatch(/adjoining|connecting/i);
  });
  it('NAPLAN + progress report + group vs one-on-one specific',async()=>{
    expect((await T('NAPLAN test ki tayyari karwate hain kya year 5 ke bachay ke liye?')).responseText).toMatch(/NAPLAN/i);
    expect((await T('parents ko progress report milti hai kya har mahine bachay ki?')).responseText).toMatch(/progress report/i);
    const g=await T('group class sasti hai ya one-on-one tutoring, dono ki price batao');
    expect(g.responseText).toMatch(/group/i); expect(g.responseText).toMatch(/one-on-one/i);
    expect(g.responseText).not.toMatch(CANNED);
  });
  it('no win no fee + court representation specific, areas listed',async()=>{
    expect((await L('no win no fee par case lete hain kya, jeetne par hi fees deni hai?')).responseText).toMatch(/no win no fee/i);
    const c=await L('court mein representation bhi karte hain kya ya sirf advice dete hain?');
    expect(c.responseText).toMatch(/court/i);
    expect(c.responseText).toMatch(/family law/i);
  });
});
