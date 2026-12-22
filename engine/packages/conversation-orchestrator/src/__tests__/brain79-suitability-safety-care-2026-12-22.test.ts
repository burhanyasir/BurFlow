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
const GYM=['[Membership] Gym membership A$18 per week, no lock-in contract. Joining fee A$49.',
 '[Policy] Freeze membership up to 4 weeks per year free. Cancel anytime with 14 days notice.',
 '[Hours] Open 5am to 10pm weekdays.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26. Garlic bread A$9.',
 '[Hours] Open daily 11am to 10pm.'].join('\n');
const REST_LISTED=REST+'\n[Family] High chairs are available for babies and toddlers.';
const HOTEL=['[Rooms] Deluxe king room A$220 per night. Family room A$320 per night.',
 '[Policy] Free cancellation up to 48 hours before check-in.',
 '[Hours] Check-in from 2pm, check-out by 10am.'].join('\n');
const HOTEL_LISTED=HOTEL+'\n[Family] A baby cot is free on request. Late check-out until 12pm is A$40 subject to availability.';
const CLINIC=['[Fees] Standard consultation A$85. Follow-up consultation A$65.',
 '[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const CLINIC_LISTED=CLINIC+'\n[Language] Urdu interpreter available on request at no charge.';
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const S=(m:string)=>ask(m,SALON,{companyName:'Glow Salon',businessType:'Salon'});
const G=(m:string)=>ask(m,GYM,{companyName:'Iron Gym',businessType:'Gym'});
const R=(m:string)=>ask(m,REST,{companyName:'Luigi',businessType:'Restaurant'});
const RL=(m:string)=>ask(m,REST_LISTED,{companyName:'Luigi',businessType:'Restaurant'});
const H=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Hotel',businessType:'Hotel'});
const HL=(m:string)=>ask(m,HOTEL_LISTED,{companyName:'Harbour Hotel',businessType:'Hotel'});
const C=(m:string)=>ask(m,CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
const CL=(m:string)=>ask(m,CLINIC_LISTED,{companyName:'City Clinic',businessType:'Clinic'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga/i;
const HONEST=/listed nahi|not listed/i;
/** Brain79 — supervisor 14:32 PKT 2026-12-22 fresh probe.
 * Suitability / safety / care class: pregnant dog, salon
 * colour and gym workout dodged into sales/price/canned,
 * nut-allergy cross-contamination and high chair canned,
 * 14-year-old gym and injury programme canned, hotel
 * cot+extra-bed answered with room price only, late
 * check-out canned, clinic interpreter canned and child
 * check-up leaked into cleaning, SaaS keyboard/Arabic/old-
 * Safari dodged into a widget-listed note, fountain filter
 * replacement dodged into durability, vest lifespan+cooling
 * duration dropped the duration half. Generic core: quote
 * this tenant's own listed line when one covers the shape,
 * else specific honest + team/vet route, never a safety
 * promise or invented fact/price/timing. */
describe('brain79 suitability/safety (probe fails)',()=>{
  it('pregnant dog vest -> pregnancy addressed honest + vet/team, no sales dodge, no safe promise',async()=>{
    const o=await W('meri dog pregnant hai, cooling vest pehnana theek hai?');
    expect(o.responseText).toMatch(/pregnan/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/vet|team/i);
    expect(o.responseText).not.toMatch(/bilkul safe|completely safe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('salon pregnant colour -> pregnancy honest beside listed colour price, no safe promise',async()=>{
    const o=await S('main pregnant hun, hair colour karwana safe hai salon me?');
    expect(o.responseText).toMatch(/pregnan/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/90/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/bilkul safe|completely safe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym pregnant workout -> pregnancy honest beside listed membership, no safe promise',async()=>{
    const o=await G('main pregnant hun, gym join kar sakti hun workout safe hai?');
    expect(o.responseText).toMatch(/pregnan/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/18/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant nut allergy cross contamination -> allergy addressed honest + team, no guarantee',async()=>{
    const o=await R('meri beti ko nut allergy hai, kitchen me cross contamination ka khayal rakhte hain?');
    expect(o.responseText).toMatch(/allerg|cross/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/guarantee|bilkul safe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant high chair -> specific honest + team',async()=>{
    const o=await R('baby ke liye high chair milega restaurant me?');
    expect(o.responseText).toMatch(/high chair/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym 14-year-old -> age eligibility honest beside listed membership + team',async()=>{
    const o=await G('mera beta 14 saal ka hai, gym membership mil jayegi usay?');
    expect(o.responseText).toMatch(/14|age|umar/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/18/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym injury/back pain programme -> injury honest + team, no safe-programme promise',async()=>{
    const o=await G('kamar me dard hai injury hai, trainer mere liye safe program banayega?');
    expect(o.responseText).toMatch(/injur|dard|pain/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic child check-up -> child eligibility honest beside listed fee, no cleaning leak',async()=>{
    const o=await C('bacha 5 saal ka hai, us ka check-up ho jayega clinic me?');
    expect(o.responseText).toMatch(/bacha|child|5 saal/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/85/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/cleaning/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic interpreter -> interpreter honest + team',async()=>{
    const o=await C('mujhe English nahi ati, clinic me interpreter milega Urdu ke liye?');
    expect(o.responseText).toMatch(/interpreter/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain79 hotel/access/care (probe fails)',()=>{
  it('hotel cot + extra bed charge -> both addressed honest beside listed room + team',async()=>{
    const o=await H('baby ke liye cot milega room me, extra bed ka kitna charge hai?');
    expect(o.responseText).toMatch(/cot/i); expect(o.responseText).toMatch(/extra bed/i);
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).toMatch(/220/);
    expect(o.responseText).toMatch(/team/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel late check-out -> honest beside listed check-out time + team, no promise',async()=>{
    const o=await H('late check-out chahiye shaam 6 baje tak, ho jayega kitna charge?');
    expect(o.responseText).toMatch(/late check/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/10am/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS keyboard-only widget -> keyboard honest + team/demo, no widget dodge',async()=>{
    const o=await B('widget sirf keyboard se chal sakta hai mouse ke baghair?');
    expect(o.responseText).toMatch(/keyboard/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team|demo/i);
    expect(o.responseText).not.toMatch(/self-serve listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS Arabic replies -> Arabic honest + team/demo, no widget dodge',async()=>{
    const o=await B('mere customers Arabic bolte hain, widget Arabic me jawab dega?');
    expect(o.responseText).toMatch(/Arabic/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team|demo/i);
    expect(o.responseText).not.toMatch(/self-serve listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS old Safari -> browser honest + team/demo, no widget dodge',async()=>{
    const o=await B('purane Safari browser par widget chalega kya?');
    expect(o.responseText).toMatch(/Safari|browser/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/team|demo/i);
    expect(o.responseText).not.toMatch(/self-serve listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fountain filter replacement interval + price -> both honest beside listed fountain price',async()=>{
    const o=await W('fountain ka filter kitne arse bad badalna padta hai aur naya filter kitne ka hai?');
    expect(o.responseText).toMatch(/filter/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/94\.95/); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/mazboot/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('vest lifespan + cooling duration -> both halves addressed, listed mechanism, no invented hours/years',async()=>{
    const o=await W('vest kitne saal chalega, kitni dair tak cooling rehti hai ek dafa geela karne par?');
    expect(o.responseText).toMatch(/cooling|thand/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/evaporat|geela|wet/i);
    expect(o.responseText).not.toMatch(/\b\d+\s*(ghante|hours|saal tak chalega)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain79 listed lines quoted, sane shapes stay sane',()=>{
  it('listed high chair quoted',async()=>{
    const o=await RL('baby ke liye high chair milega restaurant me?');
    expect(o.responseText).toMatch(/high chair/i); expect(o.responseText).toMatch(/available/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed cot + late check-out quoted with charge',async()=>{
    const o=await HL('baby ke liye cot milega room me, late check-out ho jayega?');
    expect(o.responseText).toMatch(/cot/i); expect(o.responseText).toMatch(/free|12pm|A\$40/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed interpreter quoted',async()=>{
    const o=await CL('mujhe English nahi ati, clinic me interpreter milega Urdu ke liye?');
    expect(o.responseText).toMatch(/interpreter/i); expect(o.responseText).toMatch(/no charge|available/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cat vest honest stays',async()=>{
    const o=await W('meri billi ko bhi ye cooling vest pehna sakta hun kya?');
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).not.toMatch(CANNED);
  });
  it('wash honest stays',async()=>{
    const o=await W('vest washing machine me dho sakta hun ya haath se dhona padega?');
    expect(o.responseText).toMatch(HONEST); expect(o.responseText).not.toMatch(CANNED);
  });
  it('screen reader honest stays',async()=>{
    const o=await B('mere customers blind hain screen reader use karte hain, widget un ke liye kaam karega?');
    expect(o.responseText).toMatch(/screen reader|WCAG/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('early check-in honest stays',async()=>{
    const o=await H('subah jaldi pohonchunga, early check-in mil jayega 9 baje?');
    expect(o.responseText).toMatch(/early check/i); expect(o.responseText).toMatch(HONEST);
    expect(o.responseText).toMatch(/2pm/); expect(o.responseText).not.toMatch(CANNED);
  });
});
