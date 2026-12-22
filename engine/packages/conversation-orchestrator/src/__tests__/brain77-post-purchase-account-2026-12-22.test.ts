import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nWet it, wring out the excess, and pop it on — as the water evaporates, the fabric feels cool against your dog\'s coat.',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95',
 '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.',
 '[Ordering] Orders are placed online through the store checkout.',
 '[Services] IT management, payment processing, data analytics, customer support, cloud storage, fulfillment and shipping.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start',
 '[Data] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule. Workspace owners can export their leads and conversations, delete individual leads and conversations, delete their whole workspace, or delete their entire account from dashboard settings; deletion removes the data from primary systems and it then cycles out of provider backups on their normal schedule, with no fixed deletion timeline promised.'].join('\n\n');
const SALON=['[Services] Haircut A$45. Colour from A$90. Beard trim A$25.',
 '[Policy] Free cancellation up to 24 hours before your appointment. A 50% deposit is taken for colour bookings.',
 '[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const GYM=['[Membership] Gym membership A$18 per week, no lock-in contract. Joining fee A$49.',
 '[Policy] Freeze membership up to 4 weeks per year free. Cancel anytime with 14 days notice.',
 '[Hours] Open 5am to 10pm weekdays.'].join('\n');
const CLINIC=['[Fees] Standard consultation A$85. Follow-up consultation A$65.',
 '[Policy] Rescheduling is free up to 4 hours before your appointment. If we cancel your appointment, any prepaid fee is refunded in full.',
 '[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const HOTEL=['[Rooms] Deluxe king room A$220 per night. Family room A$320 per night.',
 '[Policy] A A$200 security deposit pre-authorisation is taken at check-in. Free cancellation up to 48 hours before check-in.',
 '[Hours] Check-in from 2pm, check-out by 10am.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26. Garlic bread A$9.',
 '[Policy] Table bookings for 8 or more guests need a A$50 deposit. Free cancellation up to 3 hours before your booking.',
 '[Hours] Open daily 11am to 10pm.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const S=(m:string)=>ask(m,SALON,{companyName:'Glow Salon',businessType:'Salon'});
const G=(m:string)=>ask(m,GYM,{companyName:'Iron Gym',businessType:'Gym'});
const C=(m:string)=>ask(m,CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
const H=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Hotel',businessType:'Hotel'});
const R=(m:string)=>ask(m,REST,{companyName:'Luigi',businessType:'Restaurant'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga/i;
const HONEST=/listed nahi|not listed/i;
/** Brain77 — live hunt 12:53 PKT 2026-12-22 (live 94674d1).
 * Post-purchase / account lifecycle class: damaged-item
 * photo question dodged into media-send, pre-dispatch size
 * change into shipping, missed delivery into generic
 * tracking, missing second item into 2-pack total, payment
 * deducted no confirmation into late-order apology; SaaS
 * invoice into generic not-listed order/price, account
 * delete + export canned despite listed retention line,
 * payment-fail grace into card-not-listed. Generic core:
 * own-KB listed line quoted, else specific honest + team /
 * order-number route, never invented fact/price/timing. */
describe('brain77 WagBreeze post-purchase (live fails)',()=>{
  it('damaged vest photo -> faulty photo-proof refund/replacement, no media dodge, no price',async()=>{
    const o=await W('vest phata hua aya hai, photo bhej dun to refund milega ya naya bhejoge?');
    expect(o.responseText).toMatch(/photo proof|photo/i);
    expect(o.responseText).toMatch(/refund/i); expect(o.responseText).toMatch(/replacement|naya/i);
    expect(o.responseText).not.toMatch(/tasveer.*nahi bhej sakta|media yahan/i);
    expect(o.responseText).not.toMatch(/59\.95/);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('size change before dispatch -> honest not-listed + order number/team + dispatch window',async()=>{
    const o=await W('galti se medium order ho gaya, large me change kar sakte ho dispatch se pehle?');
    expect(o.responseText).toMatch(/change|tabdeel/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/order number/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).toMatch(/1-3/);
    expect(o.responseText).not.toMatch(/shipping free hai — checkout/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('missed delivery -> honest not-listed + tracking/order number/team, not generic tracking only',async()=>{
    const o=await W('delivery wala ghar par nahi mila to parcel kahan jayega, dobara ayega?');
    expect(o.responseText).toMatch(/dobara|redeliver|missed|ghar par nahi/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/tracking/i);
    expect(o.responseText).toMatch(/order number|team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('missing second item -> honest + order number/team check, no 2-pack total',async()=>{
    const o=await W('do vest order kiye thay ek hi aya hai, dusra kahan hai?');
    expect(o.responseText).toMatch(/dusra|missing|ek hi|kam aya/i);
    expect(o.responseText).toMatch(/order number/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/99\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('payment deducted no confirmation -> honest + team check, no late-order dodge, no promise',async()=>{
    const o=await W('payment kat gayi lekin order confirm nahi aya, paisay phas gaye kya?');
    expect(o.responseText).toMatch(/payment/i);
    expect(o.responseText).toMatch(/confirm/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/order late hone par maafi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain77 SaaS account lifecycle (live fails)',()=>{
  it('invoice company name -> honest + listed Whop billing + team, no order/price dodge',async()=>{
    const o=await B('invoice chahiye company ke naam par, kahan se milegi?');
    expect(o.responseText).toMatch(/invoice/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/Whop/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/order ya price andaze/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('account delete + export first -> listed export/delete route quoted, not canned',async()=>{
    const o=await B('account delete karna hai pura, data export kar sakta hun pehle?');
    expect(o.responseText).toMatch(/export/i);
    expect(o.responseText).toMatch(/delete/i);
    expect(o.responseText).toMatch(/dashboard settings|leads and conversations/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('payment fail grace -> honest grace not listed + Whop billing + team, no card dodge',async()=>{
    const o=await B('payment fail ho gayi card se, agent band ho jayega foran ya time milega?');
    expect(o.responseText).toMatch(/payment fail|fail/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/Whop/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/card se payment yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain77 fresh vertical variants',()=>{
  it('salon booking cancel deposit refund timing -> honest timing + listed cancel/deposit + team',async()=>{
    const o=await S('appointment cancel kar di hai, deposit ke paisay wapis kab ayenge?');
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/24 hours|cancellation/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym membership payment fail -> honest grace not listed + team, no invented entry ban',async()=>{
    const o=await G('membership ki payment fail ho gayi, gym entry band ho jayegi foran ya time milega?');
    expect(o.responseText).toMatch(/payment fail|fail/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic appointment reschedule -> listed reschedule line quoted',async()=>{
    const o=await C('appointment kal hai, reschedule kar sakta hun dusre din par?');
    expect(o.responseText).toMatch(/reschedul/i);
    expect(o.responseText).toMatch(/4 hours/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel security deposit refund timing -> honest timing + listed deposit + team',async()=>{
    const o=await H('checkout ho gaya hai, security deposit wapis kab milega?');
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/200/);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant booking cancel deposit -> honest refund timing + listed policy + team',async()=>{
    const o=await R('table booking cancel karni hai, deposit wapis milega kya?');
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain77 guards: sane shapes stay sane',()=>{
  it('tracking sane',async()=>{
    const o=await W('order kar diya hai, tracking number kahan milega aur parcel kab tak ayega?');
    expect(o.responseText).toMatch(/tracking/i); expect(o.responseText).toMatch(/1-3/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wrong-size exchange sane',async()=>{
    const o=await W('size galat aa gaya, exchange ka exact process kya hai, wapis bhejne ka kharcha mera hoga?');
    expect(o.responseText).toMatch(/30/); expect(o.responseText).toMatch(/postage/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('refund timing sane (honest, no invented days)',async()=>{
    const o=await W('refund approve ho gaya tha, kitne din me paisay wapis milte hain?');
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/team|order number/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('warranty sane',async()=>{
    const o=await W('vest ki warranty kitni hai, 6 mahine baad kharab ho jaye to?');
    expect(o.responseText).toMatch(/warranty/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('downgrade sane',async()=>{
    const o=await B('Pro se Starter par downgrade karun to zyada conversations ka kya hoga?');
    expect(o.responseText).toMatch(/downgrade/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pause sane',async()=>{
    const o=await B('ek mahina pause kar sakta hun plan, paisay nahi katne chahiye us mahine');
    expect(o.responseText).toMatch(/pause/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('prorate sane',async()=>{
    const o=await B('mahine ke beech me upgrade karun to paisay pure katengay ya farq sirf?');
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/Whop/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
