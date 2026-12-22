import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nWet it, wring out the excess, and pop it on — as the water evaporates, the fabric feels cool against your dog\'s coat.',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Yearly] Yearly prices: Starter plan $278/year, Pro plan $470/year, Advanced plan $950/year.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const SALON='[Services] Haircut A$45. Colour from A$120.\n[Hours] Open Tuesday to Saturday 9am to 5pm.';
const GYM='[Membership] Monthly membership A$60 per month. Casual visit A$15.\n[Hours] Open 5am to 10pm daily.';
const CLINIC='[Services] Dental check-up A$90. Cleaning A$140.\n[Hours] Open Monday to Friday 8am to 6pm.';
const REST='[Menu] Pasta A$28. Steak A$42.\n[Hours] Open daily 11am to 10pm.';
const HOTEL='[Rooms] Deluxe room A$220 per night. Check-in from 2pm, check-out 10am.';
const HOME_LISTED=HOME+'\n[Billing] Invoices are available in Dashboard Settings under Billing. You can update your payment card in Billing settings. Your renewal date is shown in Billing settings. Trials last 14 days, then the Free plan applies.';
const LIVE_LISTED=LIVE+'\n[Orders] Your tax invoice is emailed after dispatch. To add an item before dispatch, contact the team with your order number.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
/** Brain83 — live hunt 16:53 PKT 2026-12-22, post-purchase /
 * account-after-sale class on live 94674d1: 24 typed probes
 * (12 WagBreeze + 12 SaaS), ~10 pass / 4 partial / 10 fail,
 * unavailable 0, leak 0, wrong-price 0. Fails: order invoice
 * misread as email-order, add-item-to-order canned, payment
 * done no confirmation-email checkout dodge, lost order
 * number canned, SaaS invoice / paid-but-not-upgraded
 * product-page dodge, account+data delete canned, renewal
 * date pricing dump, card change / trial end / invoice
 * name-change canned. Local Brain82 tip already carries
 * postPurchaseAccountCompletion (not live) — this test is
 * reproduce-first on that tip; only residual local fails
 * get a generic fix. Never invent a tracking/order/invoice/
 * renewal/trial fact; own-KB line quoted when listed. */
describe('brain83 wagbreeze post-purchase residual',()=>{
  it('order invoice not misread as email order',async()=>{
    const o=await W('mujhe apne order ki invoice chahiye, email kar do');
    expect(o.responseText).toMatch(/invoice/i);
    expect(o.responseText).not.toMatch(/email par order lena|email order ka wada/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('add item to existing order specific honest',async()=>{
    const o=await W('order me ek aur vest add karna hai, ho jayega?');
    expect(o.responseText).toMatch(/add|shamil/i); expect(o.responseText).toMatch(/order number|team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('payment done, no confirmation email, no checkout dodge',async()=>{
    const o=await W('payment ho gayi lekin confirmation email nahi aaya');
    expect(o.responseText).toMatch(/confirmation/i); expect(o.responseText).toMatch(/team|order number/i);
    expect(o.responseText).not.toMatch(/checkout par jayein|payment complete kar dein/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lost order number specific honest + team route',async()=>{
    const o=await W('mera order number kho gaya hai, dobara kaise milega?');
    expect(o.responseText).toMatch(/order number/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed invoice + add-item quoted',async()=>{
    const o=await ask('mujhe apne order ki invoice chahiye, aur order me ek aur vest add karna hai',LIVE_LISTED,{companyName:'WagBreeze Australia',businessType:'pet'});
    expect(o.responseText).toMatch(/invoice is emailed after dispatch/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain83 saas account-after-sale residual',()=>{
  it('last month invoice specific, no order/price dodge',async()=>{
    const o=await B('mujhe last month ki invoice chahiye billing ke liye');
    expect(o.responseText).toMatch(/invoice/i); expect(o.responseText).toMatch(/team|billing|Whop/i);
    expect(o.responseText).not.toMatch(/is ka order ya price/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('paid but plan not upgraded, no product-page dodge',async()=>{
    const o=await B('payment kat gayi lekin plan upgrade nahi hua, kya karun?');
    expect(o.responseText).toMatch(/upgrade|plan/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/product page ke checkout/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('account delete + data delete both halves',async()=>{
    const o=await B('mera account delete karna hai, data bhi delete hoga?');
    expect(o.responseText).toMatch(/delete/i); expect(o.responseText).toMatch(/data/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('renewal date not a pricing dump',async()=>{
    const o=await B('plan renew kab hoga, date batao?');
    expect(o.responseText).toMatch(/renew/i);
    expect(o.responseText).not.toMatch(/konsa plan sahi rahega|demo book/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('card change specific honest beside billing',async()=>{
    const o=await B('card change karna hai billing me, kahan se hoga?');
    expect(o.responseText).toMatch(/card/i); expect(o.responseText).toMatch(/team|billing|Whop/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('team member remove + seats both halves',async()=>{
    const o=await B('team member ko remove karna hai, seats kam ho jayengi?');
    expect(o.responseText).toMatch(/remove|member/i); expect(o.responseText).toMatch(/seat/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trial end + what happens after both halves',async()=>{
    const o=await B('mera trial khatam kab hoga, uske baad kya hoga?');
    expect(o.responseText).toMatch(/trial/i); expect(o.responseText).toMatch(/team|listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('invoice company name change specific',async()=>{
    const o=await B('invoice par company ka naam change karna hai');
    expect(o.responseText).toMatch(/invoice/i); expect(o.responseText).toMatch(/naam|name/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed billing lines quoted',async()=>{
    const o=await ask('mujhe last month ki invoice chahiye, aur card change karna hai billing me',HOME_LISTED,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
    expect(o.responseText).toMatch(/Invoices are available in Dashboard Settings/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain83 vertical post-booking variants',()=>{
  it('salon booked appointment cancel/reschedule specific',async()=>{
    const o=await ask('meri kal ki haircut appointment cancel karni hai, reschedule ho jayegi kya?',SALON,{companyName:'Glow Salon',businessType:'Salon'});
    expect(o.responseText).toMatch(/appointment/i); expect(o.responseText).toMatch(/cancel|reschedule/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym membership freeze specific, price kept honest',async()=>{
    const o=await ask('meri gym membership ek month freeze karni hai, paisay kat-te rahenge kya?',GYM,{companyName:'Fit Gym',businessType:'Gym'});
    expect(o.responseText).toMatch(/freeze|membership/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic report/invoice after visit specific',async()=>{
    const o=await ask('kal check-up karwaya tha, meri report aur invoice kahan milegi?',CLINIC,{companyName:'Smile Clinic',businessType:'Clinic'});
    expect(o.responseText).toMatch(/report|invoice/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant reservation change specific',async()=>{
    const o=await ask('aaj raat ki table booking 8 baje se 9 baje change karni hai, ho jayegi?',REST,{companyName:'Bella Restaurant',businessType:'Restaurant'});
    expect(o.responseText).toMatch(/booking|table/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel booking cancel + refund timing honest',async()=>{
    const o=await ask('meri room booking cancel karni hai, refund kitne din me milega?',HOTEL,{companyName:'City Hotel',businessType:'Hotel'});
    expect(o.responseText).toMatch(/cancel/i); expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
