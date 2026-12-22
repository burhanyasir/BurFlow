import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nWet it, wring out the excess, and pop it on — as the water evaporates, the fabric feels cool against your dog\'s coat.',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Yearly] Yearly prices: Starter plan $278/year, Pro plan $470/year, Advanced plan $950/year.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CAFE=['[Menu] Flat white A$5. Croissant A$7. Sourdough loaf A$12. Custom birthday cake from A$65.',
 '[Hours] Open daily 7am to 3pm. Kitchen closes 2pm.'].join('\n');
const CAFE_LISTED=CAFE+'\n[Preorder] Custom cakes: please order at least 48 hours in advance. Gluten-free options available daily.';
const LEGAL=['[Fees] Initial consultation A$150 for 30 minutes. Will drafting from A$450. Conveyancing fixed fee A$1,200.',
 '[Hours] Open Monday to Friday 9am to 5pm.'].join('\n');
const LEGAL_LISTED=LEGAL+'\n[Privacy] Everything you share with us is confidential and privileged.';
const PHOTO=['[Packages] Wedding package A$2,400 for 8 hours coverage. Portrait session A$350 for 1 hour. Extra hour A$250.',
 '[Delivery] Online gallery delivered within 3 weeks.'].join('\n');
const PHOTO_LISTED=PHOTO+'\n[Album] A printed album is included in the wedding package. Raw files are not provided.';
const REAL=['[Listing] 3 bedroom house in Parramatta. Rent A$650 per week. Bond is 4 weeks rent. Available from 5 January. 2 parking spaces.',
 '[Inspection] Open inspection Saturday 11am to 11:30am. Lease term 12 months.'].join('\n');
const REAL_LISTED=REAL+'\n[Pets] Pets allowed with owner approval. Offers considered above A$620 per week.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const CF=(m:string)=>ask(m,CAFE,{companyName:'Sunrise Cafe',businessType:'Cafe'});
const LG=(m:string)=>ask(m,LEGAL,{companyName:'Harbour Legal',businessType:'Legal'});
const PH=(m:string)=>ask(m,PHOTO,{companyName:'Lens Studio',businessType:'Photography'});
const RE=(m:string)=>ask(m,REAL,{companyName:'City Realty',businessType:'Real Estate'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
/** Brain82 — supervisor 16:32 PKT 2026-12-22 fresh class:
 * cafe/bakery, legal, photography, real-estate typed shapes
 * (+ WagBreeze/SaaS variants). Reproduce-first probe on
 * Brain81 tip 5ade690: 29 shapes, 7 fail / 18 partial /
 * 4 pass-ish — birthday-cake lead time leaked into group-
 * booking capacity, 12-croissant total dropped with an
 * invented listed delivery method, urgent lawyer leaked
 * clinic ilaaj/dard copy, legal notice / photo turnaround
 * + raw / travel canned, negotiable rent claimed weekly
 * rent not listed, SaaS sales guarantee dropped, second
 * halves (will fee, confidential, included-or-extra, photo
 * count, private viewing, lease, available date, bond and
 * extra-hours maths) dropped. Generic core: own-KB line
 * quoted when it covers the shape, else specific honest
 * beside the named listed price + team route; never an
 * outcome guarantee, never the visitor price adopted. */
describe('brain82 cafe/bakery',()=>{
  it('cake lead time + price, no group-booking leak',async()=>{
    const o=await CF('custom birthday cake kal subah chahiye, kitne ghante pehle order karna padta hai aur price kya hai?');
    expect(o.responseText).toMatch(/lead time|pehle order/i); expect(o.responseText).toMatch(/65/);
    expect(o.responseText).not.toMatch(/group booking|capacity/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('gluten-free honest + flat white price kept',async()=>{
    const o=await CF('gluten-free croissant hai kya, aur flat white kitne ki hai?');
    expect(o.responseText).toMatch(/gluten|dietary/i); expect(o.responseText).toMatch(/A\$5/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('laptop sitting + wifi both halves',async()=>{
    const o=await CF('laptop le kar 3 ghante baith kar kaam kar sakte hain, wifi hai kya?');
    expect(o.responseText).toMatch(/laptop/i); expect(o.responseText).toMatch(/wifi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('name writing + home delivery both halves',async()=>{
    const o=await CF('cake par naam likh sakte hain kya, aur ghar delivery bhi ho jayegi kya?');
    expect(o.responseText).toMatch(/naam|personal/i); expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('12 croissants total maths + pickup honest, no invented delivery',async()=>{
    const o=await CF('12 croissants office ke liye chahiye, total kitna hoga aur kal 8 baje pickup ho jayega kya?');
    expect(o.responseText).toMatch(/84/); expect(o.responseText).toMatch(/pickup/i);
    expect(o.responseText).not.toMatch(/listed tareeqa delivery/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('oat milk extra beside flat white price',async()=>{
    const o=await CF('flat white me oat milk ka extra charge hai kya?');
    expect(o.responseText).toMatch(/extra|shamil/i); expect(o.responseText).toMatch(/A\$5/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed preorder + gluten-free quoted',async()=>{
    const o=await ask('custom birthday cake kitne ghante pehle order karna padta hai, aur gluten-free croissant hai kya?',CAFE_LISTED,{companyName:'Sunrise Cafe',businessType:'Cafe'});
    expect(o.responseText).toMatch(/48 hours/); expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain82 legal',()=>{
  it('free first consultation + will fee both halves',async()=>{
    const o=await LG('pehli consultation free hai kya, aur will banane ki fee kitni hai?');
    expect(o.responseText).toMatch(/150/); expect(o.responseText).toMatch(/450/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('case outcome guarantee specific honest, never promised',async()=>{
    const o=await LG('mera case jeetne ki guarantee de sakte hain kya?');
    expect(o.responseText).toMatch(/guarantee/i); expect(o.responseText).toMatch(/listed nahi|wada nahi/i);
    expect(o.responseText).not.toMatch(/guarantee hai|jeet jayenge/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('confidential + consultation duration both halves',async()=>{
    const o=await LG('jo baat main yahan bataun wo confidential rahegi kya, aur consultation kitni der ki hoti hai?');
    expect(o.responseText).toMatch(/confidential/i); expect(o.responseText).toMatch(/30 minutes/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('court fees included-or-extra beside fixed fee',async()=>{
    const o=await LG('conveyancing fixed fee me court fees bhi shamil hain kya?');
    expect(o.responseText).toMatch(/shamil|extra/i); expect(o.responseText).toMatch(/1,200/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('urgent lawyer same-day, no clinic leak, hours listed',async()=>{
    const o=await LG('bohat urgent hai, aaj hi lawyer se baat ho sakti hai kya?');
    expect(o.responseText).toMatch(/urgent|aaj/i); expect(o.responseText).toMatch(/9am/);
    expect(o.responseText).not.toMatch(/ilaaj|dard|clinic/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('legal notice fee specific honest, no canned',async()=>{
    const o=await LG('dusri party ko legal notice bhej sakte hain kya, uski fee kitni lagegi?');
    expect(o.responseText).toMatch(/legal notice/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed confidential quoted',async()=>{
    const o=await ask('jo baat main yahan bataun wo confidential rahegi kya?',LEGAL_LISTED,{companyName:'Harbour Legal',businessType:'Legal'});
    expect(o.responseText).toMatch(/confidential and privileged/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain82 photography',()=>{
  it('coverage hours + photo count both halves',async()=>{
    const o=await PH('wedding package me kitne ghante coverage hai aur kitni photos milti hain?');
    expect(o.responseText).toMatch(/8 hours/); expect(o.responseText).toMatch(/kitni photos/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('turnaround quoted + raw files honest, no canned',async()=>{
    const o=await PH('photos kitne din me milengi, aur raw files bhi dete hain kya?');
    expect(o.responseText).toMatch(/3 weeks/); expect(o.responseText).toMatch(/raw/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rain reschedule + extra charge honest, no extra-hour dodge',async()=>{
    const o=await PH('baarish ho jaye to shoot reschedule ho jayega kya, extra charge lagega kya?');
    expect(o.responseText).toMatch(/reschedule/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('travel charges specific honest, no canned',async()=>{
    const o=await PH('travel charges alag se hain kya, venue 50km door hai?');
    expect(o.responseText).toMatch(/extra|alag|shamil/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('2 extra hours total maths from listed rates',async()=>{
    const o=await PH('wedding me 2 ghante extra rukna pade to total kitna hoga?');
    expect(o.responseText).toMatch(/2,900/); expect(o.responseText).toMatch(/250/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('album included-or-extra beside package price',async()=>{
    const o=await PH('wedding package me printed album shamil hai kya?');
    expect(o.responseText).toMatch(/shamil|extra/i); expect(o.responseText).toMatch(/2,400/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed album included + raw not provided quoted',async()=>{
    const o=await ask('wedding package me printed album shamil hai kya, aur raw files dete hain kya?',PHOTO_LISTED,{companyName:'Lens Studio',businessType:'Photography'});
    expect(o.responseText).toMatch(/album is included/i); expect(o.responseText).toMatch(/raw files are not provided/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain82 real estate',()=>{
  it('rent + bond total maths',async()=>{
    const o=await RE('is ghar ka rent haftay ka kitna hai aur bond total kitna lagega?');
    expect(o.responseText).toMatch(/650/); expect(o.responseText).toMatch(/2,600/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('inspection time + private viewing both halves',async()=>{
    const o=await RE('inspection kab hai, aur kya main private viewing bhi kar sakta hun?');
    expect(o.responseText).toMatch(/Saturday 11am/); expect(o.responseText).toMatch(/private/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pets + lease term both halves',async()=>{
    const o=await RE('is ghar me pets allowed hain kya, aur lease kitne mahine ka hai?');
    expect(o.responseText).toMatch(/pets/i); expect(o.responseText).toMatch(/12 months/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negotiable beside listed rent, visitor price never adopted',async()=>{
    const o=await RE('rent negotiable hai kya, owner A$550 per week par maan jayega kya?');
    expect(o.responseText).toMatch(/negotiation|negotiable/i); expect(o.responseText).toMatch(/650/);
    expect(o.responseText).not.toMatch(/550/); expect(o.responseText).not.toMatch(/kiraya yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('available date + parking both halves',async()=>{
    const o=await RE('ghar kab se available hai aur parking kitni hai?');
    expect(o.responseText).toMatch(/5 January/); expect(o.responseText).toMatch(/2 parking/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('approval guarantee honest + rent kept',async()=>{
    const o=await RE('application submit karun to approval ki guarantee hai kya, aur rent kitna hai?');
    expect(o.responseText).toMatch(/guarantee/i); expect(o.responseText).toMatch(/650/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed pets + offers considered quoted',async()=>{
    const o=await ask('is ghar me pets allowed hain kya, aur rent negotiable hai kya?',REAL_LISTED,{companyName:'City Realty',businessType:'Real Estate'});
    expect(o.responseText).toMatch(/pets allowed/i); expect(o.responseText).toMatch(/offers considered/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain82 WagBreeze/SaaS variants',()=>{
  it('Wag result guarantee honest + vest price',async()=>{
    const o=await W('cooling vest se dog ko garmi bilkul nahi lagegi, iski guarantee hai kya aur price kya hai?');
    expect(o.responseText).toMatch(/guarantee/i); expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Wag negotiable beside listed price, visitor price not adopted',async()=>{
    const o=await W('vest ki price negotiable hai kya, A$40 me de dein ge kya?');
    expect(o.responseText).toMatch(/negotiation|negotiable/i); expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(/A\$40/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS sales-double guarantee honest + Pro price focused',async()=>{
    const o=await B('BurFlow lagane se sales double hone ki guarantee hai kya, aur Pro kitna hai?');
    expect(o.responseText).toMatch(/guarantee/i); expect(o.responseText).toMatch(/Pro \$49/);
    expect(o.responseText).not.toMatch(/Advanced \$99/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS confidential + Pro price both halves',async()=>{
    const o=await B('jo customer data chat me aayega wo confidential rahega kya, aur Pro kitna hai?');
    expect(o.responseText).toMatch(/confidential/i); expect(o.responseText).toMatch(/Pro \$49/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS negotiable beside Pro price, visitor price not adopted',async()=>{
    const o=await B('Pro ki price negotiable hai kya, $30 me de dein ge kya?');
    expect(o.responseText).toMatch(/negotiation|negotiable/i); expect(o.responseText).toMatch(/Pro \$49/);
    expect(o.responseText).not.toMatch(/\$30/); expect(o.responseText).not.toMatch(CANNED);
  });
});
