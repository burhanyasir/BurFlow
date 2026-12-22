import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nWet it, wring out the excess, and pop it on — as the water evaporates, the fabric feels cool against your dog\'s coat.',
 '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const SALON=['[Services] Haircut A$45. Colour from A$90. Beard trim A$25.',
 '[Policy] Free cancellation up to 24 hours before your appointment.',
 '[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const SALON_LISTED=SALON+'\n[Payment] Afterpay is available in salon for services over A$50.';
const GYM=['[Membership] Gym membership A$18 per week, no lock-in contract. Joining fee A$49.',
 '[Policy] Freeze membership up to 4 weeks per year free. Cancel anytime with 14 days notice.',
 '[Hours] Open 5am to 10pm weekdays.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26. Garlic bread A$9.',
 '[Hours] Open daily 11am to 10pm.'].join('\n');
const HOTEL=['[Rooms] Deluxe king room A$220 per night. Family room A$320 per night.',
 '[Policy] Free cancellation up to 48 hours before check-in.',
 '[Hours] Check-in from 2pm, check-out by 10am.'].join('\n');
const HOTEL_LISTED=HOTEL+'\n[Payment] A deposit of A$50 reserves your room, with the balance due at check-in.';
const CLINIC=['[Fees] Standard consultation A$85. Follow-up consultation A$65.',
 '[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const S=(m:string)=>ask(m,SALON,{companyName:'Glow Salon',businessType:'Salon'});
const SL=(m:string)=>ask(m,SALON_LISTED,{companyName:'Glow Salon',businessType:'Salon'});
const G=(m:string)=>ask(m,GYM,{companyName:'Iron Gym',businessType:'Gym'});
const R=(m:string)=>ask(m,REST,{companyName:'Luigi',businessType:'Restaurant'});
const H=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Hotel',businessType:'Hotel'});
const HL=(m:string)=>ask(m,HOTEL_LISTED,{companyName:'Harbour Hotel',businessType:'Hotel'});
const C=(m:string)=>ask(m,CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga|I don't have that in the details listed here/i;
const HONEST=/listed nahi|not listed/i;
/** Brain80 — live hunt 14:53 PKT 2026-12-22 fresh class:
 * payment terms (installments/BNPL, partial payment,
 * deposit/reserve/rate-lock/layby, split payment, trade-in,
 * price-match against a named competitor price, purchase
 * order / Net 30, named methods bank transfer/cheque/
 * PayPal+crypto). Live: partial/deposit/split dodged into a
 * generic checkout note, trade-in into a sale note,
 * price-match into a currency/competitor dodge, bank
 * transfer canned English, PO/Net30 canned, deposit-lock
 * price-only, SaaS split/cheque/partial/layby answered with
 * a product-page checkout note. Generic core: quote this
 * tenant's own listed payment line when one covers the
 * shape, else specific honest beside the listed price/
 * billing line + team route — never an invented installment,
 * discount, credit, permission or timing. */
describe('brain80 payment terms WagBreeze (live fails)',()=>{
  it('partial payment now, rest on delivery -> partial honest + team, no checkout dodge',async()=>{
    const o=await W('aadhi payment abhi kar dun, baqi delivery milne par de dunga, chalega?');
    expect(o.responseText).toMatch(/aadhi|partial/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('trade-in old vest -> trade-in honest beside listed price, no sale dodge',async()=>{
    const o=await W('purana cooling vest trade-in kar ke naye par discount milega?');
    expect(o.responseText).toMatch(/trade-in/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('price match named 45 -> price-match honest beside own listed price, never visitor price as ours',async()=>{
    const o=await W('doosri shop yehi vest 45 dollar me de rahi hai, price match kar doge?');
    expect(o.responseText).toMatch(/price match/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/A\$45|price A\$?45/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit reserve, rest in two weeks -> deposit honest + team',async()=>{
    const o=await W('deposit de kar vest reserve kar lun, baqi payment do haftay baad kar dunga?');
    expect(o.responseText).toMatch(/deposit|reserve/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('bank transfer direct -> bank transfer honest in Roman Urdu + team, no canned English',async()=>{
    const o=await W('bank transfer direct kar dun tumhare account me order ke liye?');
    expect(o.responseText).toMatch(/bank transfer/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('split payment two cards -> split honest + team',async()=>{
    const o=await W('payment do alag cards se split kar sakta hun, aadha ek se aadha doosre se?');
    expect(o.responseText).toMatch(/split|do cards|do alag cards/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain80 payment terms SaaS (live fails)',()=>{
  it('yearly plan in monthly installments -> qist honest beside listed billing/price',async()=>{
    const o=await B('saal wala plan mahina mahina qiston me pay kar sakta hun?');
    expect(o.responseText).toMatch(/qist|installment/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/Whop|\$49/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('purchase order Net 30 -> PO/Net honest beside listed billing, no canned order dodge',async()=>{
    const o=await B('company purchase order bhejegi, Net 30 invoice par payment ho jayegi?');
    expect(o.responseText).toMatch(/purchase order|Net 30/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/Whop|\$49/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('PayPal or crypto -> both named methods addressed honest beside Whop billing',async()=>{
    const o=await B('PayPal ya crypto se Pro plan ki payment ho jayegi?');
    expect(o.responseText).toMatch(/PayPal/i); expect(o.responseText).toMatch(/crypto/i);
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/Whop/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit rate lock rest next month -> deposit/rate-lock honest beside Pro price',async()=>{
    const o=await B('deposit de kar Pro rate lock kar lun, baqi payment agle mahine kar dunga?');
    expect(o.responseText).toMatch(/deposit|rate lock/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/\$49|Whop/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trade-in credit for old chatbot -> trade-in honest beside listed price, no features dodge',async()=>{
    const o=await B('purana chatbot use kar raha hun, trade-in credit milega BurFlow par shift karne par?');
    expect(o.responseText).toMatch(/trade-in/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/\$49|Whop|\$0/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('price match named 30 -> price-match honest beside own listed prices',async()=>{
    const o=await B('competitor yehi cheez 30 dollar me de raha hai, price match guarantee hai?');
    expect(o.responseText).toMatch(/price match/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/\$29|\$49/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('split payment two cards -> split honest, no product-page leak',async()=>{
    const o=await B('payment do cards me split ho sakti hai, aadha mera aadha partner ka?');
    expect(o.responseText).toMatch(/split|do cards/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/product page/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('cheque payment -> cheque honest, no product-page leak',async()=>{
    const o=await B('cheque bhej dun payment ke liye, plan activate ho jayega?');
    expect(o.responseText).toMatch(/cheque/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/product page/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('partial payment start now rest month end -> partial honest, no product-page leak',async()=>{
    const o=await B('aadhi payment abhi kar ke start kar dun, baqi mahine ke akhir me de dunga?');
    expect(o.responseText).toMatch(/aadhi|partial/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/product page/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('rate lock layby pay next month -> layby/rate-lock honest, no product-page leak',async()=>{
    const o=await B('aaj wala rate lock kar ke payment next month kar sakta hun, layby type?');
    expect(o.responseText).toMatch(/layby|rate lock/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/product page/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain80 fresh vertical variants',()=>{
  it('salon Afterpay -> Afterpay honest beside listed service price',async()=>{
    const o=await S('haircut Afterpay par qiston me karwa sakta hun?');
    expect(o.responseText).toMatch(/afterpay|qist/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/45/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym joining fee installments -> qist honest beside listed membership',async()=>{
    const o=await G('joining fee qiston me de sakta hun, membership monthly chalegi?');
    expect(o.responseText).toMatch(/qist|installment/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/18|49/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic partial consultation payment -> partial honest beside listed fee',async()=>{
    const o=await C('consultation ki aadhi payment abhi, baqi next visit par de dunga?');
    expect(o.responseText).toMatch(/aadhi|partial/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/85/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant split bill two cards -> split honest beside listed menu price',async()=>{
    const o=await R('bill do cards me split kar doge, aadha mera aadha dost ka?');
    expect(o.responseText).toMatch(/split|do cards/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/22|26/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel deposit reserve room -> deposit honest beside listed room price',async()=>{
    const o=await H('deposit de kar room reserve kar lun, baqi check-in par de dunga?');
    expect(o.responseText).toMatch(/deposit|reserve/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/220/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain80 listed lines quoted, sane shapes stay sane',()=>{
  it('listed Afterpay quoted',async()=>{
    const o=await SL('haircut Afterpay par qiston me karwa sakta hun?');
    expect(o.responseText).toMatch(/afterpay/i); expect(o.responseText).toMatch(/available|A\$50/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed hotel deposit quoted',async()=>{
    const o=await HL('deposit de kar room reserve kar lun, baqi check-in par de dunga?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/A\$50|reserves/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze Afterpay/Zip honest stays',async()=>{
    const o=await W('vest Afterpay ya Zip par 4 qiston me mil jayega?');
    expect(o.responseText).toMatch(/qist|afterpay/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze PayPal/Apple Pay honest stays',async()=>{
    const o=await W('PayPal ya Apple Pay se payment kar sakta hun?');
    expect(o.responseText).toMatch(/paypal/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gift card split honest stays',async()=>{
    const o=await W('gift card se aadhi payment aur baqi card se kar sakta hun ek hi order me?');
    expect(o.responseText).toMatch(/gift card/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cash at store honest stays',async()=>{
    const o=await W('store par aa kar cash de dun aur vest wahi se utha lun?');
    expect(o.responseText).toMatch(/cash|shop|store/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
