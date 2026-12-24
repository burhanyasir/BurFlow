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
 '[Data] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule.'].join('\n\n');
const SALON=['[Services] Haircut A$45. Colour from A$90. Beard trim A$25.','[Policy] Free cancellation up to 24 hours before your appointment.','[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26. Garlic bread A$9.','[Hours] Open daily 11am to 10pm.'].join('\n');
const CLINIC=['[Fees] Standard consultation A$85. Follow-up consultation A$65.','[Policy] If we cancel your appointment, any prepaid fee is refunded in full.','[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const RE=['[Fees] Property management fee is 7% of rent collected. Letting fee is one week of rent.','[Listing] 2 bedroom apartment in Richmond, rent A$520 per week.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga/i;
const HONEST=/listed nahi|not listed/i;
const CLARIFIER=/Konsa wala keh rahe hain/i;
/** Brain75 — live hunt 11:53 PKT 2026-12-22 (live 94674d1).
 * Objection/trust/competitor class: discount-code ask dodged
 * into bulk/wholesale, scam/trust and unnamed price-match
 * dumped a product clarifier, COD quoted an unrelated KB
 * chunk as the payment method, effectiveness doubt got
 * price-only, mehnga-kyun got a currency dodge; SaaS DIY and
 * student-discount dumped plans, Urdu-language and
 * 100-visitors canned-declined, data-training dodged into
 * retention only. Generic core: objection shapes answered
 * from own KB only — honest not-listed for code/match/
 * discount/COD/training, listed price/policy/feature beside
 * it, never visitor-supplied price/code/percent adopted. */
describe('brain75 objection WagBreeze (live fails)',()=>{
  it('discount code 20% off -> no code listed, no bulk dodge, no invented code',async()=>{
    const o=await W('discount code do, 20% off chahiye tabhi order karunga');
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/discount|code/i);
    expect(o.responseText).not.toMatch(/bulk|wholesale/i);
    expect(o.responseText).not.toMatch(/code\s*(hai|is|:)\s*[A-Z0-9]{3,}/i);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('scam / paisay doob -> trust from listed policies, no clarifier, no ABN',async()=>{
    const o=await W('ye scam to nahi hai, paisay doob gaye to kya hoga?');
    expect(o.responseText).not.toMatch(CLARIFIER);
    expect(o.responseText).toMatch(/1-3|dispatch/i);
    expect(o.responseText).toMatch(/exchange|refund/i);
    expect(o.responseText).not.toMatch(/\bABN\b/i);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('unnamed price match 49.95 -> honest + own prices, never match visitor price',async()=>{
    const o=await W('dusri store par ye 49.95 ka hai, price match kar do');
    expect(o.responseText).not.toMatch(CLARIFIER);
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(/49\.95/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('COD -> honest + real order route, never unrelated KB chunk',async()=>{
    const o=await W('pehle product ghar aa jaye phir payment kar dun, cash on delivery hai?');
    expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(/IT management|data analytics|cloud storage/i);
    expect(o.responseText).toMatch(/online|checkout|team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('vest kaam nahi karta -> mechanism + honest, not price-only',async()=>{
    const o=await W('mera dost keh raha hai cooling vest kaam hi nahi karta, sach batao');
    expect(o.responseText).toMatch(/wet|wring|evaporat/i);
    expect(o.responseText).toMatch(/exchange|refund|garanti|guarantee|listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('mehnga kyun 20 dollar -> value from listed, no currency dodge, no visitor price',async()=>{
    const o=await W('itna mehnga kyun hai ye, 20 dollar ka hona chahiye tha');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/free shipping|shipping free|wet|wring|evaporat/i);
    expect(o.responseText).not.toMatch(/A\$20\b|20 dollar mein (de|mil)/i);
    expect(o.responseText).not.toMatch(/rupee/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain75 objection SaaS (live fails)',()=>{
  it('DIY ChatGPT free -> listed-features comparison + Free $0, not plans dump',async()=>{
    const o=await B('main khud ChatGPT se bana lun to free parega, tumhe paisay kyun dun?');
    expect(o.responseText).not.toMatch(/^Plans ye hain/i);
    expect(o.responseText).toMatch(/verified|scan|widget|handoff|analytics/i);
    expect(o.responseText).toMatch(/Free[^\n]{0,20}\$0|\$0\/month/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('student/startup discount -> not listed + Free/Starter, not plans dump',async()=>{
    const o=await B('student discount hai koi, ya startup ke liye sasta plan?');
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/student|startup/i);
    expect(o.responseText).toMatch(/Free[^\n]{0,20}\$0|\$0\/month/i);
    expect(o.responseText).toMatch(/Starter[^\n]{0,20}\$29|\$29\/month/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Urdu customers -> Roman Urdu answer, honest languages, not canned',async()=>{
    const o=await B('mere customers Urdu bolte hain, agent Urdu samjhega?');
    expect(o.responseText).toMatch(/Urdu/i);
    expect(o.responseText).toMatch(/Roman Urdu|isi (zuban|language)|yeh jawab/i);
    // Brain148: expectation updated — Urdu/Roman Urdu reply
    // capability is core-wide knowable (brain11), not a
    // tenant KB fact, so the correct answer states it
    // plainly instead of the old "listed nahi / team se
    // confirm" dodge this test previously pinned.
    expect(o.responseText).not.toMatch(/listed nahi|team se confirm/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('100 visitors fit -> Free 100 conversations vs visitors distinction, no ROI claim',async()=>{
    const o=await B('meri website par mahine ke sirf 100 visitor aate hain, faida hoga bhi?');
    expect(o.responseText).toMatch(/100[^\n]{0,30}conversation/i);
    expect(o.responseText).toMatch(/visitor[^\n]{0,60}(conversation|chat)|conversation[^\n]{0,60}visitor/i);
    expect(o.responseText).not.toMatch(/sales (barh|badh)|ROI|guarantee/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('data training -> addresses training directly, honest + retention, no invented promise',async()=>{
    const o=await B('mera data dusre customers ko train karne me use hoga kya?');
    expect(o.responseText).toMatch(/train/i);
    expect(o.responseText).toMatch(/listed nahi|team se confirm/i);
    expect(o.responseText).not.toMatch(/train(ing)? (nahi|nahin) (hoga|hoti|karte)|never (used|train)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain75 fresh vertical objections',()=>{
  it('salon cheaper elsewhere -> price-match honest + own haircut price',async()=>{
    const o=await ask('dusre salon mein haircut 30 dollar ka hai, price match kar do',SALON,{companyName:'Sharp Salon',businessType:'Salon'});
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/45/);
    expect(o.responseText).not.toMatch(/A\$30\b/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant discount code -> no code listed + own menu price context',async()=>{
    const o=await ask('discount code do, 20% off chahiye tabhi pizza order karunga',REST,{companyName:'Luigi',businessType:'Restaurant'});
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/22/);
    expect(o.responseText).not.toMatch(/code\s*(hai|is|:)\s*[A-Z0-9]{3,}/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic trust/scam -> listed refund policy, no clarifier dump',async()=>{
    const o=await ask('ye clinic scam to nahi hai, paisay doob gaye to kya hoga?',CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
    expect(o.responseText).not.toMatch(CLARIFIER);
    expect(o.responseText).toMatch(/refund/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('real-estate fee mehnga kyun -> listed fee, no invented breakdown',async()=>{
    const o=await ask('management fee itni mehngi kyun hai, 2% honi chahiye thi',RE,{companyName:'RentCo',businessType:'Real estate'});
    expect(o.responseText).toMatch(/7%/);
    expect(o.responseText).not.toMatch(/2%\s*(mein|par|kar|de)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
