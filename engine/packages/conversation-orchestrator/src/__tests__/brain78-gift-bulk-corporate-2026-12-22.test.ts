import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nWet it, wring out the excess, and pop it on — as the water evaporates, the fabric feels cool against your dog\'s coat.',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95',
 '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof. Change of mind: We do not offer change-of-mind refunds, except as required by Australian consumer law.',
 '[Ordering] Orders are placed online through the store checkout.',
 '[Services] IT management, payment processing, data analytics, customer support, cloud storage, fulfillment and shipping.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start\nMulti-workspace control: manage multiple client environments or brand portfolios from one dashboard, with team roles.',
 '[Data] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule.'].join('\n\n');
const HOME_YEARLY=HOME+'\n\n[Yearly] Pro yearly plan is $490 per year.';
const SALON=['[Services] Haircut A$45. Colour from A$90. Beard trim A$25.',
 '[Policy] Free cancellation up to 24 hours before your appointment. A 50% deposit is taken for colour bookings.',
 '[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const GYM=['[Membership] Gym membership A$18 per week, no lock-in contract. Joining fee A$49.',
 '[Policy] Freeze membership up to 4 weeks per year free. Cancel anytime with 14 days notice.',
 '[Hours] Open 5am to 10pm weekdays.'].join('\n');
const CLINIC=['[Fees] Standard consultation A$85. Follow-up consultation A$65.',
 '[Vouchers] Gift vouchers are available for A$50 and A$100 and can be used for any consultation.',
 '[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const HOTEL=['[Rooms] Deluxe king room A$220 per night. Family room A$320 per night.',
 '[Policy] Free cancellation up to 48 hours before check-in.',
 '[Hours] Check-in from 2pm, check-out by 10am.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26. Garlic bread A$9.',
 '[Policy] Table bookings for 8 or more guests need a A$50 deposit. Free cancellation up to 3 hours before your booking.',
 '[Hours] Open daily 11am to 10pm.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const BY=(m:string)=>ask(m,HOME_YEARLY,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const S=(m:string)=>ask(m,SALON,{companyName:'Glow Salon',businessType:'Salon'});
const G=(m:string)=>ask(m,GYM,{companyName:'Iron Gym',businessType:'Gym'});
const C=(m:string)=>ask(m,CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
const H=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Hotel',businessType:'Hotel'});
const R=(m:string)=>ask(m,REST,{companyName:'Luigi',businessType:'Restaurant'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga/i;
const HONEST=/listed nahi|not listed/i;
/** Brain78 — live hunt 13:53 PKT 2026-12-22 (live 94674d1).
 * Gift / bulk / corporate class: gift price-tag/invoice in
 * parcel dodged into shipping, corporate invoice + split
 * addresses canned, gift recipient exchange quoted
 * change-of-mind only, birthday-tomorrow timing dodged,
 * donate special rate unanswered; SaaS gift subscription,
 * direct reseller, startup 6-months-free canned, white-label
 * dodged into multi-workspace/resell, yearly rate/saving
 * unaddressed, agency bulk discount half-missed. Generic
 * core: own-KB listed line quoted (totals only from listed
 * single price), else specific honest + team route, never
 * invented fact/price/timing/discount/plan inclusion. */
describe('brain78 WagBreeze gift/bulk/corporate (live fails)',()=>{
  it('gift price tag/invoice in parcel -> specific honest + team confirm, no shipping dodge',async()=>{
    const o=await W('ye vest gift karna hai dost ko, price wala tag ya invoice parcel me to nahi ayega?');
    expect(o.responseText).toMatch(/price tag|invoice/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/gift wrap|shipping free hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate 20 vest invoice -> honest corporate/bulk + listed total 1199 + team',async()=>{
    const o=await W('company ke staff ke pets ke liye 20 vest lene hain, corporate invoice banegi?');
    expect(o.responseText).toMatch(/corporate|bulk/i);
    expect(o.responseText).toMatch(/invoice/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/1,?199(\.00)?/);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gift recipient exchange without receipt -> listed 30-day exchange + honest receipt + team/order',async()=>{
    const o=await W('gift recipient ko size pasand na aye to wo khud exchange kar sakta hai baghair receipt ke?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30/);
    expect(o.responseText).toMatch(/receipt/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team|order number/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('split two addresses one order -> honest + listed free shipping/dispatch + team confirm',async()=>{
    const o=await W('do alag addresses par bhejna hai, ek order me ho jayega ya alag alag?');
    expect(o.responseText).toMatch(/alag|split|do address|two address/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/free|1-3/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday tomorrow -> no promise + listed dispatch/delivery window quoted',async()=>{
    const o=await W('birthday kal hai, gift time par pohonch jayega agar aaj order karun?');
    expect(o.responseText).toMatch(/kal|tomorrow/i);
    expect(o.responseText).toMatch(/1-3/);
    expect(o.responseText).toMatch(/7-17/);
    expect(o.responseText).toMatch(/nahi pohonch|wada nahi|promise nahi|cannot promise/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('shelter donate special rate -> honest special rate + listed price + team',async()=>{
    const o=await W('shelter ko donate karne ke liye vest lun to koi special rate hai?');
    expect(o.responseText).toMatch(/special|donate|shelter/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain78 SaaS gift/resell/yearly (live fails)',()=>{
  it('gift one month Pro -> honest gift subscription + listed Pro $49 + team/demo',async()=>{
    const o=await B('client ko gift karna hai ek mahina Pro, gift subscription milti hai?');
    expect(o.responseText).toMatch(/gift/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/\$49|49\/month|49 per month/i);
    expect(o.responseText).toMatch(/team|demo/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('direct reseller own name -> honest resell/white-label + team, no permission promise',async()=>{
    const o=await B('reseller ban kar apne naam se bech sakta hun BurFlow ko?');
    expect(o.responseText).toMatch(/resell/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/ijazat hai|permission hai|bech sakte hain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('white label logo which plan -> honest white-label/logo + team, no plan named as including it',async()=>{
    const o=await B('white label me mera logo ayega widget par, konsa plan chahiye?');
    expect(o.responseText).toMatch(/white.?label|logo/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/(Pro|Advanced|Starter)[^.]{0,60}(white|logo)|(white|logo)[^.]{0,60}(Pro|Advanced|Starter) plan/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('startup 6 months free -> honest + listed Free $0 100 conversations + cancel anytime',async()=>{
    const o=await B('startup hai, pehle 6 mahine free mil sakta hai phir paid karunga?');
    expect(o.responseText).toMatch(/6 mahine|six month/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/Free \$0|\$0\/month/i);
    expect(o.responseText).toMatch(/100 conversations/i);
    expect(o.responseText).toMatch(/cancel anytime/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('yearly plan monthly rate/saving -> yearly addressed: listed yearly quoted + per-month/saving maths, never monthly list only',async()=>{
    // Capability KB carries yearly prices (Starter $278, Pro
    // $470, Advanced $950/year), so quote + compute from KB;
    // a tenant with no yearly line gets honest + monthly Whop.
    const o=await B('saal ka plan lun to mahine wala rate kitna padega, total kitna bachega?');
    expect(o.responseText).toMatch(/saal|yearly|annual/i);
    expect(o.responseText).toMatch(/470/);
    expect(o.responseText).toMatch(/39\.17/);
    expect(o.responseText).toMatch(/118/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('yearly plan listed in KB -> quote yearly + per-month/saving computed from KB only',async()=>{
    const o=await BY('Pro ka saal ka plan lun to mahine wala rate kitna padega, total kitna bachega?');
    expect(o.responseText).toMatch(/490/);
    expect(o.responseText).toMatch(/40\.83/);
    expect(o.responseText).toMatch(/98/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('agency 10 clients bulk discount -> honest bulk discount + listed multi-workspace + team',async()=>{
    const o=await B('agency hai meri, 10 clients ki websites ke liye bulk discount milega?');
    expect(o.responseText).toMatch(/bulk|discount/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/multi-workspace|multiple client/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain78 fresh vertical variants',()=>{
  it('salon gift card for friend, none listed -> honest gift card + team, no invented amount',async()=>{
    const o=await S('dost ke liye gift card milta hai salon ka, birthday par dena hai?');
    expect(o.responseText).toMatch(/gift card/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym corporate memberships 20 staff -> honest corporate/bulk rate + listed weekly + team',async()=>{
    const o=await G('company ke 20 staff ke liye corporate memberships chahiye, bulk rate milega?');
    expect(o.responseText).toMatch(/corporate|bulk/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/18/);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic gift voucher listed -> listed voucher line quoted',async()=>{
    const o=await C('amma ke liye gift voucher milta hai clinic ka?');
    expect(o.responseText).toMatch(/gift voucher/i);
    expect(o.responseText).toMatch(/50/);
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant corporate booking 30 guests -> honest bulk/menu discount + team, no invented rate',async()=>{
    const o=await R('company ki party hai, 30 guests ki corporate booking par menu discount milega?');
    expect(o.responseText).toMatch(/corporate|bulk|discount/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel corporate rate 10 rooms -> honest corporate rate + listed room price + team',async()=>{
    const o=await H('company ke liye 10 rooms chahiye, corporate rate milega kya?');
    expect(o.responseText).toMatch(/corporate/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/220/);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain78 guards: sane shapes stay sane',()=>{
  it('gift wrap honest',async()=>{
    const o=await W('gift ke liye wrap kar ke bhej sakte ho, card par message likh doge?');
    expect(o.responseText).toMatch(/gift wrap|wrapping/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('bulk 3 vest total 179.85',async()=>{
    const o=await W('mere 3 kutton ke liye 3 vest chahiye, bulk me kuch discount milega?');
    expect(o.responseText).toMatch(/179\.85/); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wholesale 50 total',async()=>{
    const o=await W('pet shop hai meri, 50 vest wholesale rate par milenge?');
    expect(o.responseText).toMatch(/2,?997\.50/); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gift card honest',async()=>{
    const o=await W('gift card milta hai tumhare paas, 50 dollar wala?');
    expect(o.responseText).toMatch(/gift card/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2-year contract honest + monthly',async()=>{
    const o=await B('do saal ka plan ek sath lun to aur sasta padega?');
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/monthly/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('team invite honest',async()=>{
    const o=await B('team member ko invite karun to usay bhi alag se pay karna padega?');
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('student discount honest + Free steer if present stays honest',async()=>{
    const o=await B('student hun, student discount milega Pro par?');
    expect(o.responseText).toMatch(/discount|offer/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
