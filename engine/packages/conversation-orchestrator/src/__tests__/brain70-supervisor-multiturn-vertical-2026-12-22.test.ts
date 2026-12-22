import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement. Change of mind: We do not offer change-of-mind refunds, except as required by Australian consumer law.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const RE=['[Listing] 2 bedroom apartment in Richmond, rent A$520 per week.','[Inspection] Open home inspection Saturday 10am to 10:30am.','[Lease] Bond is 4 weeks rent. Lease term 12 months.'].join('\n');
const AUTO=['[Servicing] Logbook service from A$249. Roadworthy certificate inspection A$99.','[Hours] Open Monday to Friday 8am to 5:30pm.'].join('\n');
const CLEAN=['[Cleaning] End of lease clean from A$349. Regular home clean A$45 per hour.','[Areas] We service Melbourne inner suburbs.'].join('\n');
const T=(pairs:[string,string][])=>pairs.map(([message,response])=>({message,response,polarity:0,frustration:0,urgency:0,timestamp:Date.now()}));
function ask(message:string,dump:string,profile:any,turns:any[]=[]){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns,persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string,t:any[]=[])=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'},t);
const B=(m:string,t:any[]=[])=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'},t);
const REf=(m:string,t:any[]=[])=>ask(m,RE,{companyName:'Harbour Realty',businessType:'Real estate agency'},t);
const A=(m:string,t:any[]=[])=>ask(m,AUTO,{companyName:'Precision Auto Service',businessType:'Auto repair service'},t);
const CL=(m:string,t:any[]=[])=>ask(m,CLEAN,{companyName:'Sparkle Home Cleaning',businessType:'Cleaning service'},t);
const vestTurn=T([['vest kitne ki hai','Dog Cooling Vest Australia A$59.95 hai, 2-pack A$99.95.']]);
const twoTurn=T([['vest aur cooling mat dono ke rate batao','Dog Cooling Vest A$59.95 hai aur XL Pet Cooling Mat A$64.95 hai.']]);
const proTurn=T([['Pro plan kitne ka hai','Pro plan $49/month hai, 10,000 conversations/month.']]);
const inspTurn=T([['inspection kab hai','Open home inspection Saturday 10am to 10:30am hai.']]);
const logTurn=T([['logbook service kitne ki hai','Logbook service A$249 se start hai.']]);
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Plans|Services|Courses|Menu|Prices|Listings)/i;
/** Brain70 — supervisor 08:32 PKT 2026-12-22. Multi-turn
 * context-switch / negation-compound + fresh real-estate /
 * auto / cleaning shapes (44 probed reproduce-first). Fails:
 * negated-topic answered anyway (logbook nahi -> logbook
 * quote), mat-negated two-vest total gave single price,
 * RE application/sublet/guarantor/smoking canned, break-lease
 * + rent-increase lease-term dodge, maintenance answered with
 * ecommerce faulty-refund wording, rent-payment ask misread
 * as "kiraya listed nahi" though rent is listed, auto
 * while-you-wait/diagnostic/battery/shuttle canned + duration
 * price dodge, cleaning fridge care-hijack, windows/carpet/
 * deep/insured/Airbnb/min-hours/pets/move-in canned,
 * cancellation-fee treated as a cancel request. Own-KB quote
 * or specific honest, zero invented/leak. Local only. */
describe('brain70 multi-turn context-switch / negation-compound',()=>{
  it('mat negated, do vest total = 2-pack 99.95 not single',async()=>{
    const o=await W('mat nahi chahiye, sirf vest chahiye, do vest ka total batao',twoTurn);
    expect(o.responseText).toMatch(/99\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('logbook negated, roadworthy asked = 99 not logbook quote',async()=>{
    const o=await A('logbook nahi, roadworthy certificate kitne ka hai?',logTurn);
    expect(o.responseText).toMatch(/roadworthy/i);
    expect(o.responseText).toMatch(/99/);
    expect(o.responseText).not.toMatch(/249/);
  });
  it('guards: price->delivery switch, Pro nahi Free, inspection nahi bond, vest nahi fountain',async()=>{
    expect((await W('nahi price nahi pooch raha, delivery kitne din mein ho jati hai?',vestTurn)).responseText).toMatch(/7-17/);
    expect((await B('Pro nahi, Free plan mein kitni conversations milti hain?',proTurn)).responseText).toMatch(/100 conversations/);
    expect((await REf('inspection nahi, bond kitna lagega is apartment ka?',inspTurn)).responseText).toMatch(/2080|4 weeks/);
    expect((await W('vest nahi chahiye, cat water fountain kitne ka hai?',vestTurn)).responseText).toMatch(/79\.95/);
    expect((await A('logbook service kitne ki hai?')).responseText).toMatch(/249/);
    expect((await W('vest kitne ki hai?')).responseText).toMatch(/59\.95/);
  });
});
describe('brain70 real-estate fresh shapes',()=>{
  it('application documents + sublet + guarantor + smoking specific',async()=>{
    const app=await REf('rental application ke liye kya documents chahiye honge?');
    expect(app.responseText).toMatch(/application|documents/i); expect(app.responseText).not.toMatch(CANNED);
    const sub=await REf('kya main apartment kisi aur ko sublet kar sakta hun?');
    expect(sub.responseText).toMatch(/sublet/i); expect(sub.responseText).not.toMatch(CANNED);
    const gua=await REf('application ke liye guarantor chahiye hoga kya?');
    expect(gua.responseText).toMatch(/guarantor/i); expect(gua.responseText).not.toMatch(CANNED);
    const smo=await REf('apartment ke andar smoking allowed hai kya?');
    expect(smo.responseText).toMatch(/smoking/i); expect(smo.responseText).not.toMatch(CANNED);
  });
  it('break lease + rent increase: named topic, no lease-term dodge',async()=>{
    const br=await REf('agar lease beech mein torni pare to break lease fee kitni hogi?');
    expect(br.responseText).toMatch(/break lease|lease.*tor|early/i);
    expect(br.responseText).toMatch(/listed nahi|not listed/i);
    const ri=await REf('lease ke doran rent increase ho sakta hai kya?');
    expect(ri.responseText).toMatch(/rent increase/i);
    expect(ri.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('private inspection/video tour + short lease addressed, listed facts secondary',async()=>{
    const pv=await REf('Saturday nahi aa sakta, private inspection ya video tour ho sakta hai kya?');
    expect(pv.responseText).toMatch(/private inspection|video tour/i);
    expect(pv.responseText).toMatch(/listed nahi|not listed|Saturday/i);
    const sh=await REf('12 months lamba hai, 6 months ki short lease mil sakti hai kya?');
    expect(sh.responseText).toMatch(/short lease|6 months/i);
    expect(sh.responseText).toMatch(/12 months/);
  });
  it('maintenance: no ecommerce faulty-refund leak',async()=>{
    const o=await REf('ghar mein kuch kharab ho jaye to maintenance ya repair kaise request karun?');
    expect(o.responseText).toMatch(/maintenance|repair/i);
    expect(o.responseText).not.toMatch(/faulty ya damaged item|refund\/replacement/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rent payment method: listed rent surfaced, never "kiraya listed nahi"',async()=>{
    const o=await REf('rent weekly dena hai ya fortnightly, payment method kya hai?');
    expect(o.responseText).toMatch(/payment|fortnightly|weekly/i);
    expect(o.responseText).toMatch(/520/);
    expect(o.responseText).not.toMatch(/kiraya yahan listed nahi/i);
  });
  it('own-KB quote: listed application + maintenance lines surface',async()=>{
    const dump=RE+'\n[Apply] Rental application needs photo ID, proof of income and rental history documents.\n[Maintenance] Maintenance requests are lodged through the tenant portal and urgent repairs are prioritised.';
    const app=await ask('rental application ke liye kya documents chahiye honge?',dump,{companyName:'Harbour Realty',businessType:'Real estate agency'});
    expect(app.responseText).toMatch(/photo ID|proof of income/i);
    const mt=await ask('ghar mein kuch kharab ho jaye to maintenance ya repair kaise request karun?',dump,{companyName:'Harbour Realty',businessType:'Real estate agency'});
    expect(mt.responseText).toMatch(/tenant portal/i);
  });
});
describe('brain70 auto fresh shapes',()=>{
  it('while-you-wait + diagnostic + battery + shuttle specific',async()=>{
    const wy=await A('while you wait service ho sakti hai, main wahin ruk kar wait kar lun?');
    expect(wy.responseText).toMatch(/while you wait|wait/i); expect(wy.responseText).not.toMatch(CANNED);
    const dg=await A('diagnostic check ki fee kitni hai, fault dhoondhne ke charges?');
    expect(dg.responseText).toMatch(/diagnostic/i); expect(dg.responseText).not.toMatch(CANNED);
    const bt=await A('car battery replace karwani hai, battery replacement karte hain kya?');
    expect(bt.responseText).toMatch(/battery/i); expect(bt.responseText).not.toMatch(CANNED);
    const sh=await A('car drop kar ke station tak shuttle ya drop-off milta hai kya?');
    expect(sh.responseText).toMatch(/shuttle|drop/i); expect(sh.responseText).not.toMatch(CANNED);
  });
  it('service duration: addressed, not price-only dodge',async()=>{
    const o=await A('logbook service mein kitna time lagega, car kab wapas milegi?');
    expect(o.responseText).toMatch(/time|duration|kitni dair/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('own-KB quote: listed diagnostic + courtesy lines surface; guards',async()=>{
    const dump=AUTO+'\n[Diagnostics] Diagnostic check fee is A$89 and is waived if we do the repair.';
    const dg=await ask('diagnostic check ki fee kitni hai?',dump,{companyName:'Precision Auto Service',businessType:'Auto repair service'});
    expect(dg.responseText).toMatch(/89/);
    expect((await A('roadworthy certificate kitne ka hai?')).responseText).toMatch(/99/);
  });
});
describe('brain70 cleaning fresh shapes',()=>{
  it('fridge inside: cleaning topic, no product-care hijack',async()=>{
    const o=await CL('fridge ke andar ki safai bhi karte hain kya add-on mein?');
    expect(o.responseText).toMatch(/fridge/i);
    expect(o.responseText).toMatch(/safai|clean/i);
    expect(o.responseText).not.toMatch(/freezer mein rakhna/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('windows + carpet steam + deep/spring specific',async()=>{
    const wi=await CL('windows andar aur bahir dono taraf se saaf karte hain kya?');
    expect(wi.responseText).toMatch(/window/i); expect(wi.responseText).not.toMatch(CANNED);
    const ca=await CL('carpet steam cleaning ya shampoo karte hain kya?');
    expect(ca.responseText).toMatch(/carpet/i); expect(ca.responseText).not.toMatch(CANNED);
    const de=await CL('deep clean ya spring clean ka package hai kya regular se alag?');
    expect(de.responseText).toMatch(/deep clean|spring clean/i); expect(de.responseText).not.toMatch(CANNED);
  });
  it('cancellation fee: fee addressed, not a cancel-request capture',async()=>{
    const o=await CL('booking cancel ya reschedule karni pare to cancellation fee lagegi kya?');
    expect(o.responseText).toMatch(/cancellation fee|reschedule/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/note kar deta hoon/i);
  });
  it('insured/police-checked + Airbnb + min hours + pets + move-in specific',async()=>{
    const ins=await CL('cleaners insured aur police-checked hain kya?');
    expect(ins.responseText).toMatch(/insured|police/i); expect(ins.responseText).not.toMatch(CANNED);
    const ab=await CL('Airbnb turnover cleaning karte hain kya guests ke beech mein?');
    expect(ab.responseText).toMatch(/airbnb/i); expect(ab.responseText).not.toMatch(CANNED);
    const mh=await CL('regular clean ke liye minimum kitne hours book karne parte hain?');
    expect(mh.responseText).toMatch(/minimum/i); expect(mh.responseText).not.toMatch(CANNED);
    const pe=await CL('ghar mein pets hain, pet hair wali safai kar lete hain kya?');
    expect(pe.responseText).toMatch(/pet/i); expect(pe.responseText).not.toMatch(CANNED);
    const mi=await CL('naye ghar mein shift hone se pehle move-in clean karte hain kya?');
    expect(mi.responseText).toMatch(/move-in/i); expect(mi.responseText).not.toMatch(CANNED);
  });
  it('fortnightly discount named; own-KB quote; price guards',async()=>{
    const fd=await CL('fortnightly regular booking par discount milta hai kya?');
    expect(fd.responseText).toMatch(/fortnightly/i); expect(fd.responseText).not.toMatch(CANNED);
    const dump=CLEAN+'\n[Carpet] Carpet steam cleaning is A$39 per room.';
    const ca=await ask('carpet steam cleaning karte hain kya?',dump,{companyName:'Sparkle Home Cleaning',businessType:'Cleaning service'});
    expect(ca.responseText).toMatch(/39/);
    expect((await CL('regular home clean kitne ka hai per hour?')).responseText).toMatch(/45/);
    expect((await CL('end of lease clean kitne se start hota hai?')).responseText).toMatch(/349/);
  });
});
