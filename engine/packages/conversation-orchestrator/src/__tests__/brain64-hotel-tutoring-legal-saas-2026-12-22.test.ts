import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement.'].join('\n\n');
const HOME=[
 '[Analytics] Analytics dashboard: conversation volume, time on page, entry pages, exit pages and top journeys.',
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const HOTEL=['[Rooms] Deluxe King Room is A$220 per night. Twin Room is A$180 per night. Family Suite is A$340 per night.','[Check-in] Check-in from 2pm. Check-out by 10am. Late check-out until 12pm is A$40 subject to availability.','[Breakfast] Buffet breakfast is A$28 per person, served 6:30am to 10am.','[Parking] On-site parking is A$25 per night.','[Cancellation] Free cancellation up to 48 hours before check-in. After that the first night is charged.','[Pool] Outdoor pool open 6am to 9pm.'].join('\n');
const TUTOR=['[Maths] Year 10 maths tutoring is A$55 per hour. Year 12 maths is A$70 per hour.','[English] English tutoring is A$50 per hour for all year levels.','[Trial] First trial lesson is free for new students.','[Sibling] Sibling discount is 10% off the second child.','[Mode] Lessons are online via Zoom or in person at our centre.','[Make-up] Missed lessons can be rescheduled with 24 hours notice.'].join('\n');
const LEGAL=['[Consult] First 30 minute consultation is free.','[Conveyancing] Fixed fee conveyancing is A$1,450 plus disbursements.','[Wills] A standard will is A$450. A couples will package is A$750.','[Hours] Open Monday to Friday 9am to 5pm.','[Areas] We practise property law, wills and estates, and family law.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const H=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Stay Hotel',businessType:'Hotel'});
const T=(m:string)=>ask(m,TUTOR,{companyName:'BrightPath Tutoring',businessType:'Tutoring centre'});
const L=(m:string)=>ask(m,LEGAL,{companyName:'Harbour Legal',businessType:'Law firm'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Plans|Services|Courses)/i;
/** Brain64 — supervisor 04:32 PKT 2026-12-22 fresh typed hunt
 * (hotel/tutoring/legal verticals + SaaS sub-topics + WagBreeze
 * gift/warranty/COD angles). 40 shapes probed reproduce-first;
 * WagBreeze mostly sane already, 13 asal fails fixed. Local
 * evidence only — live chip+typed retest is the gate. */
describe('brain64 tutoring/legal listed facts',()=>{
  it('year 12 vs year 10 maths: comparison, not qty-10 total',async()=>{
    const o=await T('year 12 maths mehnga hai ya year 10 maths?');
    expect(o.responseText).toMatch(/70/); expect(o.responseText).toMatch(/55/);
    expect(o.responseText).toMatch(/mehnga/i);
    expect(o.responseText).not.toMatch(/700/);
  });
  it('sibling discount listed 10% surfaced',async()=>{
    const o=await T('do bachon ki tutoring par sibling discount kitna milta hai?');
    expect(o.responseText).toMatch(/10%/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('make-up class reschedule listed surfaced',async()=>{
    const o=await T('class miss ho jaye to make-up class mil jati hai?');
    expect(o.responseText).toMatch(/reschedul/i); expect(o.responseText).toMatch(/24 hours/);
  });
  it('first consultation free listed surfaced (legal)',async()=>{
    const o=await L('pehli consultation free hai ya fees lagti hai?');
    expect(o.responseText).toMatch(/free/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('conveyancing fixed fee listed surfaced (RU ask)',async()=>{
    const o=await L('ghar khareedne ki conveyancing fixed fee kitni hai?');
    expect(o.responseText).toMatch(/1,450/);
  });
  it('guard trial class + will price still work',async()=>{
    const t=await T('pehli trial class free hai ya charges hain?');
    expect(t.responseText).toMatch(/free/i);
    const w=await L('standard will banwane ki fees kitni hai?');
    expect(w.responseText).toMatch(/450/);
  });
});
describe('brain64 hotel policy vs request',()=>{
  it('cancellation policy info: 48 hours, not a cancel capture',async()=>{
    const o=await H('booking cancel karni ho to kitne ghante pehle free hai?');
    expect(o.responseText).toMatch(/48 hours/);
    expect(o.responseText).not.toMatch(/request note kar/i);
  });
  it('pet-friendly room: specific honest, no promise',async()=>{
    const o=await H('kutta sath la sakte hain room mein, pet friendly hai?');
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).toMatch(/pet/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('guard twin room 3 nights total still 540',async()=>{
    const o=await H('twin room 3 nights ka total kitna hoga?');
    expect(o.responseText).toMatch(/540/);
  });
});
describe('brain64 SaaS sub-topics specific honest',()=>{
  it('pause subscription: pause addressed, not cancel answer',async()=>{
    const o=await B('subscription pause kar sakte hain ek mahina, cancel nahi karna?');
    expect(o.responseText).toMatch(/pause/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('SSO/SAML specific honest',async()=>{
    const o=await B('SSO ya SAML login support hai kya?');
    expect(o.responseText).toMatch(/SSO\/SAML/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2FA specific honest',async()=>{
    const o=await B('two factor authentication hai account par?');
    expect(o.responseText).toMatch(/two-factor|2FA/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('audit logs specific honest',async()=>{
    const o=await B('audit logs milte hain kis ne kya change kiya?');
    expect(o.responseText).toMatch(/audit logs/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('custom domain specific honest',async()=>{
    const o=await B('apna custom domain use kar sakte hain dashboard ke liye?');
    expect(o.responseText).toMatch(/custom domain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('white label: name removal not promised, branding surfaced',async()=>{
    const o=await B('widget par BurFlow ka naam hat sakta hai, white label hai?');
    expect(o.responseText).toMatch(/white label/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('API rate limit: no invented number, API listed noted',async()=>{
    const o=await B('API rate limit kitni hai per minute?');
    expect(o.responseText).toMatch(/rate limit/i);
    expect(o.responseText).not.toMatch(/\d+\s*(requests?|calls?)\s*(per|\/)/i);
  });
  it('guard cancel anytime + Pro price still work',async()=>{
    const c=await B('plan cancel kar sakta hun kabhi bhi?');
    expect(c.responseText).toMatch(/cancel/i);
    const p=await B('Pro plan ki price kya hai?');
    expect(p.responseText).toMatch(/49/);
  });
});
describe('brain64 WagBreeze guards (already sane in probe)',()=>{
  it('gift wrap / COD / NZ specific honest',async()=>{
    const g=await W('vest gift wrap kar ke bhej sakte hain kya?');
    expect(g.responseText).toMatch(/gift/i);
    expect(g.responseText).not.toMatch(/temporarily unavailable/i);
    const cod=await W('cash on delivery available hai kya?');
    expect(cod.responseText).toMatch(/cash on delivery/i);
    const nz=await W('New Zealand delivery ho jati hai ya sirf Australia?');
    expect(nz.responseText).toMatch(/New Zealand/);
    expect(nz.responseText).toMatch(/listed nahi|not listed/i);
  });
});
