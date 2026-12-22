import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const BARBER=['[Services] Haircut A$45. Skin fade A$40. Beard trim A$25. Hair colour from A$90. Kids haircut (under 12) A$30.','[Hours] Open Tuesday to Saturday 9am to 5pm. Closed Sunday and Monday.','[Booking] Book online or walk in.'].join('\n');
const PHYSIO=['[Fees] Initial physiotherapy assessment A$95. Follow-up physiotherapy session A$75. Standard consultation A$85.','[Hours] Open Monday to Friday 8am to 6pm.','[Services] Physiotherapy, sports injury rehab and post-surgery rehab.'].join('\n');
const TUTOR=['[Fees] Year 10 maths tutoring A$60 per hour. English tutoring A$55 per hour. Group tutoring A$35 per student per hour.','[Subjects] Maths and English for Years 7 to 12.','[Hours] Lessons Monday to Saturday 3pm to 8pm.'].join('\n');
const PLUMB=['[Services] Blocked drain clearing from A$180. Hot water system repair from A$220. Tap replacement from A$150. Callout fee A$99.','[Hours] Open Monday to Friday 7am to 5pm.','[Area] We service Brisbane north suburbs.'].join('\n');
const LIVE=['[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95','[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95','[Shipping policy] Shipping is free within Australia. Estimated delivery is 7-17 days after dispatch.','[Returns] Wrong-size exchange within 30 days. You pay return postage, replacement free.'].join('\n\n');
const T=(pairs:[string,string][])=>pairs.map(([message,response])=>({message,response,polarity:0,frustration:0,urgency:0,timestamp:Date.now()}));
function ask(message:string,dump:string,profile:any,turns:any[]=[]){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns,persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const BAR=(m:string,t:any[]=[])=>ask(m,BARBER,{companyName:'Sharp Barber',businessType:'Barber shop'},t);
const PHY=(m:string,t:any[]=[])=>ask(m,PHYSIO,{companyName:'Move Physio',businessType:'Physiotherapy clinic'},t);
const TUT=(m:string,t:any[]=[])=>ask(m,TUTOR,{companyName:'Bright Tutoring',businessType:'Tutoring'},t);
const PLU=(m:string,t:any[]=[])=>ask(m,PLUMB,{companyName:'Flow Plumbing',businessType:'Plumber'},t);
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Prices|Services|Courses|Menu|Listings)/i;
const HONEST=/listed nahi|not listed/i;
/** Brain73 — supervisor 10:32 PKT 2026-12-22. Fresh typed
 * shapes salon/barber, physio/clinic, tutoring, trades/plumber
 * + multi-turn negation/compound (54 probed reproduce-first).
 * Fails: "Barber shop" classified ecommerce (shop) so every
 * barber ask canned with store wording; listed service prices
 * (skin fade, beard trim, follow-up, English/group tutoring)
 * never bound; two-service and quantity totals dropped;
 * compound price+hours/area second half dropped; negated
 * callout/hot-water answered anyway; sub-topics canned
 * (hot-towel shave, home service, no-show, senior barber,
 * loyalty, walk-in wait, bridal, dry needling, Medicare,
 * certificate, exercise program, MRI referral, workers comp,
 * chemistry, homework, syllabus, past papers, after-hours
 * surcharge, renovation, disposal, arrival text); ecommerce
 * leaks (NDIS -> checkout, haircut/tutor pasand-na-aye ->
 * change-of-mind return, tenant invoice -> order number,
 * own-parts labour -> cancellation fee, recording dropped
 * behind online-classes decline). Generic core: barber is a
 * service vertical, named priced-service binding from own KB
 * (negation-aware, two-service + quantity totals, compound
 * hours/area half), sub-topic quote-or-specific-honest.
 * Zero invented/leak/canned. Local only. */
describe('brain73 barber/salon',()=>{
  it('negation switch + two-service total + kids age/price bind listed prices',async()=>{
    const n=await BAR('beard trim nahi chahiye, skin fade kitne ka hai?');
    expect(n.responseText).toMatch(/skin fade/i); expect(n.responseText).toMatch(/40/);
    expect(n.responseText).not.toMatch(/25/); expect(n.responseText).not.toMatch(CANNED);
    const t=await BAR('haircut aur beard trim dono karwaun to total kitna lagega?');
    expect(t.responseText).toMatch(/70/); expect(t.responseText).toMatch(/45/); expect(t.responseText).toMatch(/25/);
    const k=await BAR('kids haircut kis age tak hai aur price kitna hai?');
    expect(k.responseText).toMatch(/under 12/i); expect(k.responseText).toMatch(/30/);
  });
  it('compound price + Sunday hours both halves',async()=>{
    const o=await BAR('skin fade kitne ka hai aur Sunday open hote hain kya?');
    expect(o.responseText).toMatch(/40/); expect(o.responseText).toMatch(/Sunday/i);
    expect(o.responseText).toMatch(/closed|band/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('sub-topics specific honest, no store wording',async()=>{
    const cases:[string,RegExp][]=[
      ['hot towel shave / straight razor shave karte hain kya, price kya hai?',/shave/i],
      ['ghar par aa kar haircut kar sakte hain kya, home service hai?',/home service|ghar par/i],
      ['appointment miss kar dun to no-show fee lagegi kya?',/no-show|miss/i],
      ['senior barber se cut karwana ho to extra charge lagega kya?',/senior barber/i],
      ['loyalty card hai kya, har chhata haircut free milta hai?',/loyalty/i],
      ['walk-in aaun to kitna wait karna parega aam tor par?',/walk-in|wait/i],
      ['bridal makeup trial karte hain kya, uski price kya hai?',/bridal/i],
    ];
    for(const [m,re] of cases){
      const o=await BAR(m);
      expect(o.responseText).toMatch(re); expect(o.responseText).toMatch(HONEST);
      expect(o.responseText).not.toMatch(CANNED);
      expect(o.responseText).not.toMatch(/checkout|return/i);
    }
  });
  it('haircut pasand na aye -> fix named, not change-of-mind return',async()=>{
    const o=await BAR('agar haircut pasand na aye to dobara fix free mein kar denge kya?');
    expect(o.responseText).toMatch(/fix/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(/change of mind|return/i);
  });
});
describe('brain73 physio/clinic',()=>{
  it('negation switch + compound price/Saturday bind follow-up fee',async()=>{
    const n=await PHY('initial assessment nahi, follow-up session kitne ka hai?');
    expect(n.responseText).toMatch(/follow-up/i); expect(n.responseText).toMatch(/75/);
    expect(n.responseText).not.toMatch(/95/); expect(n.responseText).not.toMatch(CANNED);
    const c=await PHY('follow-up kitne ka hai aur Saturday open hain kya?');
    expect(c.responseText).toMatch(/75/); expect(c.responseText).toMatch(/Saturday/i);
    expect(c.responseText).toMatch(/Monday to Friday/i);
  });
  it('sub-topics specific honest, no checkout leak',async()=>{
    const cases:[string,RegExp][]=[
      ['dry needling karte hain kya, uski alag fee hai?',/dry needling/i],
      ['NDIS patients lete hain kya, NDIS se payment ho jayegi?',/NDIS/i],
      ['Medicare rebate milta hai physio par ya pura khud dena hoga?',/Medicare/i],
      ['employer ke liye medical certificate / report bana denge kya?',/certificate|report/i],
      ['ghar par karne ke liye exercise program bana kar denge kya?',/exercise/i],
      ['aam tor par kitne sessions lagte hain theek hone mein?',/sessions/i],
      ['physio MRI ke liye referral de sakta hai kya?',/MRI/i],
      ['workers compensation claim par treatment ho sakta hai kya?',/workers compensation/i],
    ];
    for(const [m,re] of cases){
      const o=await PHY(m);
      expect(o.responseText).toMatch(re); expect(o.responseText).toMatch(HONEST);
      expect(o.responseText).not.toMatch(CANNED);
      expect(o.responseText).not.toMatch(/checkout|product page/i);
    }
  });
  it('pain worse after session named honestly, guard cancellation fee stays',async()=>{
    const o=await PHY('agar session ke baad dard zyada ho jaye to kya karun, dobara ana hoga?');
    expect(o.responseText).toMatch(/dard/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
    const g=await PHY('appointment same day cancel karun to cancellation fee lagegi kya?');
    expect(g.responseText).toMatch(/cancellation/i); expect(g.responseText).toMatch(HONEST);
  });
});
describe('brain73 tutoring',()=>{
  it('negation switch + group price/time compound bind listed fees',async()=>{
    const n=await TUT('maths nahi, English tutoring kitne ki hai per hour?');
    expect(n.responseText).toMatch(/English/i); expect(n.responseText).toMatch(/55/);
    expect(n.responseText).not.toMatch(/60/); expect(n.responseText).not.toMatch(CANNED);
    const c=await TUT('group tutoring kitne ki hai aur kis time hoti hai?');
    expect(c.responseText).toMatch(/35/); expect(c.responseText).toMatch(/3pm to 8pm/i);
  });
  it('10-lesson package total computed, discount honest',async()=>{
    const o=await TUT('10 lessons ka package lun to total kitna hoga maths ka, discount hai kya?');
    expect(o.responseText).toMatch(/600/); expect(o.responseText).toMatch(/discount/i);
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).not.toMatch(CANNED);
  });
  it('sub-topics specific honest; chemistry beside listed subjects',async()=>{
    const chem=await TUT('Year 12 chemistry tutoring karte hain kya, price kya hai?');
    expect(chem.responseText).toMatch(/chemistry/i); expect(chem.responseText).toMatch(HONEST);
    expect(chem.responseText).toMatch(/Maths and English/i);
    const cases:[string,RegExp][]=[
      ['mera assignment / homework aap kar ke de denge kya?',/assignment|homework/i],
      ['school ke syllabus ke hisab se parhate hain kya ya apna curriculum hai?',/syllabus|curriculum/i],
      ['exam se pehle past papers practice karwate hain kya?',/past papers/i],
      ['online lesson ki recording milti hai kya baad mein dekhne ke liye?',/recording/i],
      ['online aur in-person tutoring ki price same hai ya farq hai?',/online/i],
    ];
    for(const [m,re] of cases){
      const o=await TUT(m);
      expect(o.responseText).toMatch(re); expect(o.responseText).toMatch(HONEST);
      expect(o.responseText).not.toMatch(CANNED);
    }
  });
  it('tutor pasand na aye -> tutor change named, not return; guards progress/make-up',async()=>{
    const o=await TUT('agar tutor pasand na aye to tutor change ho sakta hai kya?');
    expect(o.responseText).toMatch(/tutor change|tutor badal/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(/change of mind|return/i);
    const p=await TUT('parents ko progress report milti hai kya, kitne arse baad?');
    expect(p.responseText).toMatch(/progress report/i);
    const mk=await TUT('agar lesson miss ho jaye to make-up lesson milega ya paisay zaya?');
    expect(mk.responseText).toMatch(/make-up/i);
  });
});
describe('brain73 trades/plumber',()=>{
  it('negated callout not the answer; compound drain price + area both',async()=>{
    const n=await PLU('callout nahi pooch raha, blocked drain clear karne ka total kitna hoga?');
    expect(n.responseText).toMatch(/180/); expect(n.responseText).toMatch(/drain/i);
    expect(n.responseText).not.toMatch(/^Callout fee ke baray/i);
    const c=await PLU('blocked drain kitne se start hai aur Brisbane south mein ate hain kya?');
    expect(c.responseText).toMatch(/180/); expect(c.responseText).toMatch(/Brisbane north/i);
    expect(c.responseText).toMatch(/south/i);
  });
  it('sub-topics specific honest, no ecommerce/order leak',async()=>{
    const cases:[string,RegExp][]=[
      ['raat ko emergency mein ayen to after-hours surcharge kitna lagega?',/after-hours|surcharge|emergency/i],
      ['bathroom renovation ka pura kaam karte hain kya?',/renovation/i],
      ['purana hot water system aap le jayenge disposal ke liye ya mujhe hatana hoga?',/disposal|purana/i],
      ['aane se pehle text karte hain kya, arrival window kitna hota hai?',/text|arrival/i],
      ['tap main khud le aaun to sirf labour ke charges lagenge kya?',/labour/i],
      ['main tenant hun, invoice landlord ko bhej sakte hain kya?',/landlord/i],
    ];
    for(const [m,re] of cases){
      const o=await PLU(m);
      expect(o.responseText).toMatch(re); expect(o.responseText).toMatch(HONEST);
      expect(o.responseText).not.toMatch(CANNED);
      expect(o.responseText).not.toMatch(/order number|cancellation \/ reschedule/i);
    }
  });
  it('guards: quote / warranty / gas stay specific',async()=>{
    expect((await PLU('kaam shuru karne se pehle fixed quote dete hain kya, quote free hai?')).responseText).toMatch(/quote/i);
    expect((await PLU('aap ke kaam par workmanship warranty kitne arse ki hai?')).responseText).toMatch(/warranty/i);
    expect((await PLU('gas fitting / gas leak ka kaam bhi karte hain kya, licensed hain?')).responseText).toMatch(/gas fitting/i);
  });
});
describe('brain73 multi-turn negation/compound',()=>{
  it('barber colour negated -> beard+haircut total 70; Saturday+fade both',async()=>{
    const o=await BAR('nahi colour nahi karwana, sirf beard trim aur haircut dono ka total batao',
      T([['hair colour kitne ka hai','Hair colour A$90 se start hai.']]));
    expect(o.responseText).toMatch(/70/); expect(o.responseText).not.toMatch(/90/);
    const s=await BAR('Sunday nahi, Saturday kis time tak open hain aur skin fade kitne ka hai?',
      T([['Sunday open hain kya','Sunday closed hain.']]));
    expect(s.responseText).toMatch(/40/); expect(s.responseText).toMatch(/Saturday/i);
    expect(s.responseText).toMatch(/9am to 5pm/i);
  });
  it('physio initial negated -> do follow-up total 150; tutor maths negated -> 4 English 220',async()=>{
    const p=await PHY('initial wala nahi, follow-up do sessions ka total kitna hoga?',
      T([['initial assessment kitne ka hai','Initial physiotherapy assessment A$95 hai.']]));
    expect(p.responseText).toMatch(/150/); expect(p.responseText).not.toMatch(/95/);
    const t=await TUT('maths nahi chahiye ab, English ke 4 lessons ka total batao',
      T([['maths tutoring kitne ki hai','Year 10 maths tutoring A$60 per hour hai.']]));
    expect(t.responseText).toMatch(/220/); expect(t.responseText).not.toMatch(/240/);
  });
  it('plumber hot-water negated -> drain+tap total from 330, no 220',async()=>{
    const o=await PLU('hot water wala nahi, blocked drain aur tap replacement dono ka total batao',
      T([['hot water repair kitne ka hai','Hot water system repair A$220 se start hai.']]));
    expect(o.responseText).toMatch(/330/); expect(o.responseText).not.toMatch(/220/);
  });
  it('vest mat negated -> size exchange + delivery both, not size chart only',async()=>{
    const o=await ask('mat nahi, vest ka size exchange aur delivery dono ka batao',LIVE,
      {companyName:'WagBreeze Australia',businessType:'pet'},
      T([['cooling mat kitne ka hai','XL Pet Cooling Mat A$64.95 hai.']]));
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 din|30 days/i);
    expect(o.responseText).toMatch(/postage/i);
    expect(o.responseText).toMatch(/7-17/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('own-KB quote: listed no-show / NDIS / recording / after-hours lines surface',async()=>{
    const bar=await ask('appointment miss kar dun to no-show fee lagegi kya?',
      BARBER+'\n[Policy] No-show fee: missed appointments are charged A$20.',
      {companyName:'Sharp Barber',businessType:'Barber shop'});
    expect(bar.responseText).toMatch(/A\$20/);
    const phy=await ask('NDIS patients lete hain kya, NDIS se payment ho jayegi?',
      PHYSIO+'\n[Funding] We accept NDIS self-managed and plan-managed patients.',
      {companyName:'Move Physio',businessType:'Physiotherapy clinic'});
    expect(phy.responseText).toMatch(/self-managed/i);
    const tut=await ask('online lesson ki recording milti hai kya baad mein dekhne ke liye?',
      TUTOR+'\n[Online] Online lessons are recorded and recordings are shared for 7 days.',
      {companyName:'Bright Tutoring',businessType:'Tutoring'});
    expect(tut.responseText).toMatch(/recorded|7 days/i);
    const plu=await ask('raat ko emergency mein ayen to after-hours surcharge kitna lagega?',
      PLUMB+'\n[Emergency] After-hours emergency surcharge is A$150.',
      {companyName:'Flow Plumbing',businessType:'Plumber'});
    expect(plu.responseText).toMatch(/A\$150/);
  });
});
