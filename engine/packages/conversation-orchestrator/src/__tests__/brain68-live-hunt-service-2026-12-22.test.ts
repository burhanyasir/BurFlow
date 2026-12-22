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
const RE=['[Listing] 2 bedroom apartment in Richmond, rent A$520 per week.','[Inspection] Open home inspection Saturday 10am to 10:30am.','[Lease] Bond is 4 weeks rent. Lease term 12 months.'].join('\n');
const AUTO=['[Servicing] Logbook service from A$249. Roadworthy certificate inspection A$99.','[Hours] Open Monday to Friday 8am to 5:30pm.'].join('\n');
const CLEAN=['[Cleaning] End of lease clean from A$349. Regular home clean A$45 per hour.','[Areas] We service Melbourne inner suburbs.'].join('\n');
const PHOTO=['[Weddings] Wedding photography package from A$1,800. Family portrait session A$350.','[Delivery] Edited photos delivered within 3 weeks.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const REf=(m:string)=>ask(m,RE,{companyName:'Harbour Realty',businessType:'Real estate agency'});
const A=(m:string)=>ask(m,AUTO,{companyName:'Precision Auto Service',businessType:'Auto repair service'});
const CL=(m:string)=>ask(m,CLEAN,{companyName:'Sparkle Home Cleaning',businessType:'Cleaning service'});
const P=(m:string)=>ask(m,PHOTO,{companyName:'LensCraft Photography',businessType:'Photography service'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Plans|Services|Courses|Menu|Prices)/i;
/** Brain68 — overnight 06:53 PKT 2026-12-22 live hunt (20 novel
 * typed probes: 9 sane, 11 fail — recall/between-sizes canned,
 * pre-order garbled stock line, SaaS training/backup/import/
 * account-manager/feature-request/mobile-app/scheduled-reports/
 * reseller canned) + fresh real-estate/auto/cleaning/photography
 * shapes. Own-KB quote or specific honest, zero invented.
 * Local evidence only; live chip+typed retest is the gate. */
describe('brain68 WagBreeze live fails',()=>{
  it('recall/safety: specific honest, no invented safety claim',async()=>{
    const o=await W('is vest par kabhi product recall ya safety warning aya hai kya?');
    expect(o.responseText).toMatch(/recall|safety/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('between sizes: specific, surfaces wrong-size exchange',async()=>{
    const o=await W('mera dog do sizes ke beech mein hai, chhota lun ya bara size behtar rahega?');
    expect(o.responseText).toMatch(/size/i);
    expect(o.responseText).toMatch(/30 din|30 days|exchange/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pre-order: specific honest, no garbled stock line',async()=>{
    const o=await W('pre-order kar sakta hun jo product abhi stock mein nahi hai?');
    expect(o.responseText).toMatch(/pre[- ]?order/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/ility:/i);
  });
  it('guards: gift card honest, vest price',async()=>{
    expect((await W('gift card milta hai kya dost ko bhejna hai?')).responseText).toMatch(/gift card/i);
    expect((await W('vest kitne ki hai?')).responseText).toMatch(/59\.95/);
  });
});
describe('brain68 SaaS live fails',()=>{
  it('training + phone support specific',async()=>{
    const t=await B('meri team ko training milegi kya, staff ko BurFlow use karna kaise sikhaya jayega?');
    expect(t.responseText).toMatch(/training/i); expect(t.responseText).not.toMatch(CANNED);
  });
  it('backup/restore + import contacts specific',async()=>{
    const bk=await B('data backup hota hai kya, galti se delete ho jaye to restore kar sakte hain?');
    expect(bk.responseText).toMatch(/backup|restore/i); expect(bk.responseText).not.toMatch(CANNED);
    const im=await B('apne purane contacts import kar sakta hun BurFlow mein CSV se?');
    expect(im.responseText).toMatch(/import/i); expect(im.responseText).not.toMatch(CANNED);
  });
  it('account manager + feature request + mobile app specific',async()=>{
    expect((await B('dedicated account manager milega kya hamari company ko?')).responseText).toMatch(/account manager/i);
    expect((await B('feature request kaise bhejun, roadmap mein add hota hai kya?')).responseText).toMatch(/feature request|roadmap/i);
    const app=await B('owners ke liye mobile app hai kya ya sirf browser dashboard hai?');
    expect(app.responseText).toMatch(/mobile app|app/i); expect(app.responseText).not.toMatch(CANNED);
  });
  it('scheduled reports + reseller specific; guards Pro/cancel',async()=>{
    expect((await B('weekly reports email par schedule kar sakta hun kya automatically?')).responseText).toMatch(/report/i);
    const r=await B('reseller program hai kya, main apne clients ko BurFlow bech sakta hun?');
    expect(r.responseText).toMatch(/reseller/i); expect(r.responseText).not.toMatch(CANNED);
    expect((await B('Pro plan kitne ka hai?')).responseText).toMatch(/49/);
    expect((await B('plan kabhi bhi cancel kar sakta hun, cancel anytime hai?')).responseText).toMatch(/cancel anytime/i);
  });
});
describe('brain68 real-estate/auto/cleaning/photography',()=>{
  it('inspection time + bond listed surface; pets/parking specific',async()=>{
    expect((await REf('is apartment ki inspection kab hai, open home time batao')).responseText).toMatch(/Saturday|10am/i);
    expect((await REf('bond kitna dena padega is rental ke liye?')).responseText).toMatch(/bond/i);
    const pet=await REf('rental mein dog rakh sakte hain kya, pet allowed hai?');
    expect(pet.responseText).toMatch(/pet|dog/i); expect(pet.responseText).not.toMatch(CANNED);
    expect((await REf('parking space included hai kya rent mein, car park milta hai?')).responseText).toMatch(/parking|car park/i);
  });
  it('logbook 249 + roadworthy 99 listed; pickup/drop + after-hours specific',async()=>{
    expect((await A('logbook service ki price kitni hai gari ki?')).responseText).toMatch(/249/);
    expect((await A('roadworthy certificate inspection kitne ki hai?')).responseText).toMatch(/99/);
    const pd=await A('gari pick up aur drop off kar dete hain kya ghar se service ke liye?');
    expect(pd.responseText).toMatch(/pick|drop/i); expect(pd.responseText).not.toMatch(CANNED);
    expect((await A('after hours key drop kar sakta hun kya raat ko gari chor kar?')).responseText).toMatch(/key|after hours/i);
  });
  it('end-of-lease 349 listed; bond-back/equipment/same-cleaner specific',async()=>{
    expect((await CL('end of lease clean ki price kitni hai 2 bedroom ki?')).responseText).toMatch(/349/);
    const bb=await CL('bond back guarantee milti hai kya end of lease clean par?');
    expect(bb.responseText).toMatch(/bond/i); expect(bb.responseText).not.toMatch(CANNED);
    expect((await CL('apna equipment aur cleaning products khud late hain kya ya mujhe dene padenge?')).responseText).toMatch(/equipment|products/i);
    expect((await CL('har visit par same cleaner ayega kya ya har dafa alag banda?')).responseText).toMatch(/same cleaner|cleaner/i);
  });
  it('wedding 1800 listed; raw files/second shooter/travel specific',async()=>{
    expect((await P('wedding photography package kitne ka hai?')).responseText).toMatch(/1,?800/);
    const raw=await P('raw files bhi milti hain kya ya sirf edited photos milti hain?');
    expect(raw.responseText).toMatch(/raw/i); expect(raw.responseText).not.toMatch(CANNED);
    expect((await P('second shooter bhi ata hai kya wedding par do photographer honge?')).responseText).toMatch(/second shooter|photographer/i);
    expect((await P('dusre sheher travel karte hain kya wedding ke liye, travel fee hai?')).responseText).toMatch(/travel/i);
  });
});
