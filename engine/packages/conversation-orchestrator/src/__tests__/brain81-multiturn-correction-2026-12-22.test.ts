import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nWet it, wring out the excess, and pop it on — as the water evaporates, the fabric feels cool against your dog\'s coat.',
 '[Dog Cooling Vest Australia 2-Pack] Product: Dog Cooling Vest Australia 2-Pack\nPrice: AUD 99.95',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Yearly] Yearly prices: Starter plan $278/year, Pro plan $470/year, Advanced plan $950/year.',
 '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const SALON=['[Services] Haircut A$45. Colour from A$90. Beard trim A$25.',
 '[Policy] Free cancellation up to 24 hours before your appointment.',
 '[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const GYM=['[Membership] Gym membership A$18 per week, no lock-in contract. Joining fee A$49.',
 '[Policy] Freeze membership up to 4 weeks per year free. Cancel anytime with 14 days notice.',
 '[Hours] Open 5am to 10pm weekdays.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26. Garlic bread A$9.',
 '[Hours] Open daily 11am to 10pm.'].join('\n');
const HOTEL=['[Rooms] Deluxe king room A$220 per night. Family room A$320 per night.',
 '[Policy] Free cancellation up to 48 hours before check-in.',
 '[Hours] Check-in from 2pm, check-out by 10am.'].join('\n');
const CLINIC=['[Fees] Standard consultation A$85. Follow-up consultation A$65.',
 '[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
type Turn=[string,string];
function ask(message:string,dump:string,profile:any,history:Turn[]=[]){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:history.map(([m,r],i)=>({message:m,response:r,polarity:0,frustration:0.1,urgency:0.1,timestamp:Date.now()- (history.length-i)*1000})),persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const W=(m:string,h:Turn[]=[] )=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'},h);
const B=(m:string,h:Turn[]=[] )=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'},h);
const S=(m:string,h:Turn[]=[] )=>ask(m,SALON,{companyName:'Glow Salon',businessType:'Salon'},h);
const G=(m:string,h:Turn[]=[] )=>ask(m,GYM,{companyName:'Iron Gym',businessType:'Gym'},h);
const R=(m:string,h:Turn[]=[] )=>ask(m,REST,{companyName:'Luigi',businessType:'Restaurant'},h);
const H=(m:string,h:Turn[]=[] )=>ask(m,HOTEL,{companyName:'Harbour Hotel',businessType:'Hotel'},h);
const C=(m:string,h:Turn[]=[] )=>ask(m,CLINIC,{companyName:'City Clinic',businessType:'Clinic'},h);
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga|I don't have that in the details listed here|catalogue mein nahi hai/i;
/** Brain81 — live hunt 15:53 PKT 2026-12-22 fresh class:
 * multi-turn context carry + correction/change-of-mind
 * (same-session sequences, Roman Urdu). Live 24 probes
 * 11 pass / 6 partial / 7 fail on 94674d1: revert-to-earlier
 * repeated shipping / canned, size correction canned,
 * quantity revert canned, pronoun features catalogue dodge,
 * Advanced-extra dodge, yearly-final quoted monthly x12
 * ($588) over listed yearly $470, pronoun yearly dumped all
 * plans, named-plan correction dumped full English pricing.
 * Generic core: bind the corrected/reverted/pronoun entity
 * from bounded history + this tenant's own KB priced items,
 * answer only that entity, old entity never repeated as
 * current, never an invented price. */
describe('brain81 multi-turn WagBreeze (live fails)',()=>{
  it('revert pehle wala after mat correction -> vest price again, no shipping repeat, no mat price',async()=>{
    const o=await W('pehle wala hi theek hai, uski price phir batao?',[
      ['cooling vest ki price kya hai?','Dog Cooling Vest — Wet, Wring & Wear ki price A$59.95 hai.'],
      ['nahi mera matlab cooling mat tha, uski price?','XL Pet Cooling Mat ki price A$64.95 hai.'],
      ['woh wala kitne din me aayega?','Australia mein shipping free hai. Dispatch ke baad delivery ka andaza 7-17 din hai.']]);
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).not.toMatch(/64\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('size correction medium->large total -> large noted beside listed vest price, no canned',async()=>{
    const o=await W('nahi large kar do, total kitna hoga?',[
      ['cooling vest medium chahiye, price batao?','Dog Cooling Vest — Wet, Wring & Wear ki price A$59.95 hai.']]);
    expect(o.responseText).toMatch(/large/i); expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('quantity revert 2->1 final total -> single price, no 2-pack total, no canned',async()=>{
    const o=await W('nahi sirf 1 hi rakho, final total batao?',[
      ['cooling vest medium chahiye, price batao?','Dog Cooling Vest ki price A$59.95 hai.'],
      ['2 piece kar do, total kitna?','Do ka total A$99.95 hai — ye Dog Cooling Vest Australia 2-Pack hai.']]);
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).not.toMatch(/99\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('city correction Sydney->Melbourne -> Melbourne acknowledged beside listed delivery window',async()=>{
    const o=await W('sorry city Melbourne hai, phir kitne din lagegi?',[
      ['delivery Sydney me kitne din lagegi?','Sydney Australia mein hai. Dispatch ke baad delivery ka andaza 7-17 din hai.']]);
    expect(o.responseText).toMatch(/Melbourne/); expect(o.responseText).toMatch(/7-17/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('mat correction price stays sane',async()=>{
    const o=await W('nahi mera matlab cooling mat tha, uski price?',[
      ['cooling vest ki price kya hai?','Dog Cooling Vest ki price A$59.95 hai.']]);
    expect(o.responseText).toMatch(/64\.95/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('2-pack pronoun stays sane',async()=>{
    const o=await W('aur 2 pack wala?',[
      ['cooling vest ki price kya hai?','Dog Cooling Vest ki price A$59.95 hai.']]);
    expect(o.responseText).toMatch(/99\.95/); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain81 multi-turn SaaS (live fails/partials)',()=>{
  it('pronoun yearly after Pro -> Pro yearly only, no all-plan dump',async()=>{
    const o=await B('yearly me kitna parega?',[
      ['Pro plan kitna hai?','Pro $49/month hai.']]);
    expect(o.responseText).toMatch(/Pro/); expect(o.responseText).toMatch(/470/);
    expect(o.responseText).not.toMatch(/278|950/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('pronoun features after Pro -> Pro named beside listed features, no catalogue dodge',async()=>{
    const o=await B('usme kya kya milta hai?',[
      ['Pro plan kitna hai?','Pro $49/month hai.'],
      ['yearly me kitna parega?','Pro yearly $470/year hai.']]);
    expect(o.responseText).toMatch(/Pro/);
    expect(o.responseText).toMatch(/analytics|widget|handoff|verified answers/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('correction to Starter -> Starter focused Roman Urdu, no full English pricing dump',async()=>{
    const o=await B('nahi Starter wala batao',[
      ['Pro plan kitna hai?','Pro $49/month hai.']]);
    expect(o.responseText).toMatch(/Starter/); expect(o.responseText).toMatch(/29/);
    expect(o.responseText).toMatch(/hai/); expect(o.responseText).not.toMatch(/Advanced \$99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pronoun yearly after Starter correction -> Starter yearly only',async()=>{
    const o=await B('uska yearly kitna hai?',[
      ['Pro plan kitna hai?','Pro $49/month hai.'],
      ['nahi Starter wala batao','Starter $29/month hai.']]);
    expect(o.responseText).toMatch(/Starter/); expect(o.responseText).toMatch(/278/);
    expect(o.responseText).not.toMatch(/470|950/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('revert pehle wala Pro monthly -> Pro $49 again, no canned',async()=>{
    const o=await B('pehle wala Pro hi theek hai, monthly phir batao?',[
      ['Pro plan kitna hai?','Pro $49/month hai.'],
      ['nahi Starter wala batao','Starter $29/month hai.']]);
    expect(o.responseText).toMatch(/Pro/); expect(o.responseText).toMatch(/49/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Advanced extra vs Pro -> Advanced price/limit beside Pro, per-plan features honest',async()=>{
    const o=await B('Advanced me us se kya extra milta hai?',[
      ['nahi Pro kar do, kitna parega?','Pro $49/month hai.']]);
    expect(o.responseText).toMatch(/Advanced/); expect(o.responseText).toMatch(/99/);
    expect(o.responseText).toMatch(/25,?000/); expect(o.responseText).toMatch(/Pro|10,?000/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Pro final yearly total -> listed yearly $470, never monthly x12 $588 as yearly',async()=>{
    const o=await B('nahi Pro hi final hai, yearly total batao?',[
      ['Starter lena hai, price kya hai?','Starter $29/month hai.'],
      ['nahi Pro kar do, kitna parega?','Pro $49/month hai.'],
      ['Advanced me us se kya extra milta hai?','Advanced $99/month hai.']]);
    expect(o.responseText).toMatch(/Pro/); expect(o.responseText).toMatch(/470/);
    expect(o.responseText).not.toMatch(/588/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('Free wala hai kya -> Free focused Roman Urdu, no full dump',async()=>{
    const o=await B('aur Free wala bhi hai kya?',[
      ['nahi Pro hi final hai, yearly total batao?','Pro yearly $470/year hai.']]);
    expect(o.responseText).toMatch(/Free/); expect(o.responseText).toMatch(/\$0/);
    expect(o.responseText).toMatch(/hai/); expect(o.responseText).not.toMatch(/Advanced \$99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('change of mind Starter->Pro stays sane',async()=>{
    const o=await B('nahi Pro kar do, kitna parega?',[
      ['Starter lena hai, price kya hai?','Starter $29/month hai.']]);
    expect(o.responseText).toMatch(/Pro/); expect(o.responseText).toMatch(/49/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain81 fresh vertical variants',()=>{
  it('salon correction haircut->colour price',async()=>{
    const o=await S('nahi colour wala batao, uski price?',[
      ['haircut ki price kya hai?','Haircut A$45 hai.']]);
    expect(o.responseText).toMatch(/90/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym correction joining fee->membership price',async()=>{
    const o=await G('nahi membership wala batao, uski price?',[
      ['joining fee kitni hai?','Joining fee A$49 hai.']]);
    expect(o.responseText).toMatch(/18/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic revert pehle wala fee -> standard fee again, no follow-up fee as current',async()=>{
    const o=await C('pehle wala hi theek hai, uski fee phir batao?',[
      ['standard consultation ki fee kya hai?','Standard consultation A$85 hai.'],
      ['nahi follow-up wala batao','Follow-up consultation A$65 hai.']]);
    expect(o.responseText).toMatch(/85/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant quantity revert 2->1 pizza total',async()=>{
    const o=await R('nahi sirf 1 hi rakho, final total batao?',[
      ['margherita pizza ki price kya hai?','Margherita pizza A$22 hai.'],
      ['2 piece kar do, total kitna?','Do ka total A$44 hai.']]);
    expect(o.responseText).toMatch(/22/); expect(o.responseText).not.toMatch(/44/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel room change deluxe->family total',async()=>{
    const o=await H('nahi family room kar do, total kitna hoga?',[
      ['deluxe king room ki price kya hai?','Deluxe king room A$220 per night hai.']]);
    expect(o.responseText).toMatch(/320/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel pronoun features after family room -> named room beside listed detail or honest',async()=>{
    const o=await H('usme kya kya milta hai?',[
      ['family room ki price kya hai?','Family room A$320 per night hai.']]);
    expect(o.responseText).toMatch(/family room/i);
    expect(o.responseText).toMatch(/320|listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
