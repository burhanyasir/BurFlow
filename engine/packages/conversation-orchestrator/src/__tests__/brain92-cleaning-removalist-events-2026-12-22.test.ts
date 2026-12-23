import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CLEAN=['[Cleaning] Regular cleaning A$45 per hour. Deep cleaning A$65 per hour.',
 '[Hours] Open Monday to Saturday 8am to 6pm.'].join('\n');
const CLEAN_LISTED=CLEAN+'\n[Cleaning terms] A bond-back guarantee is offered on end of lease cleans. Eco-friendly products are used and we bring our own products. Inside oven cleaning is A$80 extra. Key pickup is free within 5km. Weekly recurring cleans get 10% off.';
const MOVE=['[Removals] Removalist truck and two movers A$120 per hour. Packing service A$55 per hour.',
 '[Hours] Open daily 7am to 7pm.'].join('\n');
const MOVE_LISTED=MOVE+'\n[Removals terms] Transit insurance is included for goods in transit. Storage is available at A$250 per month. A deposit of A$200 secures the booking date. Piano moves are quoted separately.';
const VENUE=['[Venue] Wedding venue hire A$6000. Catering A$110 per person.',
 '[Hours] Site visits by appointment.'].join('\n');
const VENUE_LISTED=VENUE+'\n[Venue terms] The venue capacity is 180 guests seated. A wet weather backup plan is included. BYO alcohol is allowed with a corkage fee. The noise curfew is 11pm. A deposit of A$1000 secures your date.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const CL=(m:string)=>ask(m,CLEAN,{companyName:'Sparkle Clean',businessType:'Cleaning service'});
const MV=(m:string)=>ask(m,MOVE,{companyName:'Swift Removals',businessType:'Removalist moving'});
const VN=(m:string)=>ask(m,VENUE,{companyName:'Rosewood Estate',businessType:'Wedding venue events'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain92 — 2026-12-22 22:32 PKT fresh class: cleaning +
 * removalist + events/wedding venue. Generic core: own-KB
 * line quoted jab listed, warna specific honest + team
 * route; bond guarantee/insurance/capacity/curfew/fee
 * kabhi invent nahi; compound dono hisse; maths sahi;
 * SaaS pricing-dump nahi. */
describe('brain92 cleaning',()=>{
  it('bond-back end of lease guarantee, no invented guarantee',async()=>{
    const o=await CL('end of lease cleaning par bond-back guarantee milti hai kya, bond wapas milega?');
    expect(o.responseText).toMatch(/bond-back|bond wapas/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/bond-back guarantee (hai|milti hai|offered)/i);
  });
  it('own products eco chemicals compound',async()=>{
    const o=await CL('cleaner apne products late hain kya, eco-friendly chemicals use hote hain ya mujhe dene padenge?');
    expect(o.responseText).toMatch(/own products|apne products/i);
    expect(o.responseText).toMatch(/eco/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('inside oven fridge windows extras, no invented extra price',async()=>{
    const o=await CL('deep cleaning mein inside oven, fridge aur windows andar se shamil hain kya ya extra charge hai?');
    expect(o.responseText).toMatch(/oven/i);
    expect(o.responseText).toMatch(/fridge|windows/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/oven[^.]{0,30}(a\$|\$)\d/i);
  });
  it('carpet steam cleaning specific',async()=>{
    const o=await CL('carpet steam cleaning bhi karte hain kya, pet stains nikal jayenge?');
    expect(o.responseText).toMatch(/carpet steam|steam cleaning/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('key pickup access alarm compound',async()=>{
    const o=await CL('ghar par na hun to key pickup ho sakta hai kya, alarm code dena padega?');
    expect(o.responseText).toMatch(/key pickup/i);
    expect(o.responseText).toMatch(/alarm/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('recurring weekly same cleaner discount compound, no invented %',async()=>{
    const o=await CL('weekly recurring cleaning par discount hai kya, aur har dafa same cleaner ayega?');
    expect(o.responseText).toMatch(/recurring/i);
    expect(o.responseText).toMatch(/same cleaner/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/discount \d+%/i);
  });
  it('reschedule cancellation fee cleaning, no invented fee',async()=>{
    const o=await CL('cleaning reschedule ya cancel karun to cancellation fee lagegi kya?');
    expect(o.responseText).toMatch(/reschedule|cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/cancellation fee (a\$|\$)\d/i);
  });
  it('police check insured cleaners, no invented claim',async()=>{
    const o=await CL('cleaners police checked aur insured hain kya?');
    expect(o.responseText).toMatch(/police check/i);
    expect(o.responseText).toMatch(/insured/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/police checked hain|fully insured hain/i);
  });
  it('listed bond eco oven key recurring quoted',async()=>{
    const o=await ask('bond-back guarantee hai kya, eco products use hote hain kya, inside oven kitna extra hai aur key pickup free hai kya?',CLEAN_LISTED,{companyName:'Sparkle Clean',businessType:'Cleaning service'});
    expect(o.responseText).toMatch(/bond-back guarantee is offered/i);
    expect(o.responseText).toMatch(/eco-friendly products are used/i);
    expect(o.responseText).toMatch(/inside oven cleaning is a\$80/i);
    expect(o.responseText).toMatch(/key pickup is free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cleaning maths 3 hours at 45 = 135',async()=>{
    const o=await CL('regular cleaning ke 3 ghantay ka total kitna bane ga?');
    expect(o.responseText).toMatch(/135/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain92 removalist',()=>{
  it('packing unpacking boxes compound',async()=>{
    const o=await MV('removalist packing aur unpacking bhi karte hain kya, boxes aap dete hain?');
    expect(o.responseText).toMatch(/packing/i);
    expect(o.responseText).toMatch(/unpacking|boxes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('transit insurance damage cover, no invented cover',async()=>{
    const o=await MV('moving mein transit insurance shamil hai kya, samaan damage ho jaye to cover milega?');
    expect(o.responseText).toMatch(/transit insurance/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/transit insurance (shamil hai|included hai)/i);
  });
  it('stairs lift long carry compound, no invented surcharge',async()=>{
    const o=await MV('apartment mein stairs hain, lift nahi hai, long carry par extra surcharge lagega kya?');
    expect(o.responseText).toMatch(/stairs|lift/i);
    expect(o.responseText).toMatch(/long carry/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/surcharge (a\$|\$)\d/i);
  });
  it('piano heavy items specific',async()=>{
    const o=await MV('piano aur heavy safe move kar sakte hain kya removalist?');
    expect(o.responseText).toMatch(/piano/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('storage between moves specific, no invented price',async()=>{
    const o=await MV('ghar ready na ho to samaan storage mein rakh sakte hain kya kuch haftay, price kya hai?');
    expect(o.responseText).toMatch(/storage/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/storage[^.]{0,30}(a\$|\$)\d/i);
  });
  it('interstate move + truck size compound',async()=>{
    const o=await MV('interstate move karte hain kya Sydney se Melbourne, truck size kitna bara hoga 3 bedroom ke liye?');
    expect(o.responseText).toMatch(/interstate/i);
    expect(o.responseText).toMatch(/truck size/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit cancellation date change removalist, no invented amount',async()=>{
    const o=await MV('removalist booking ke liye deposit kitna hai, date change ya cancel karun to kya hoga?');
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(/date change|cancel/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/deposit (a\$|\$)\d/i);
  });
  it('disassembly reassembly furniture compound',async()=>{
    const o=await MV('bed aur wardrobe disassembly aur reassembly removalist kar dete hain kya?');
    expect(o.responseText).toMatch(/disassembly/i);
    expect(o.responseText).toMatch(/reassembly/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed insurance storage deposit piano quoted',async()=>{
    const o=await ask('transit insurance shamil hai kya, storage kitne ka hai, deposit kitna hai aur piano move hota hai kya?',MOVE_LISTED,{companyName:'Swift Removals',businessType:'Removalist moving'});
    expect(o.responseText).toMatch(/transit insurance is included/i);
    expect(o.responseText).toMatch(/storage is available at a\$250/i);
    expect(o.responseText).toMatch(/deposit of a\$200/i);
    expect(o.responseText).toMatch(/piano moves are quoted/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('removalist maths 4 hours at 120 = 480',async()=>{
    const o=await MV('removalist truck ke 4 ghantay ka total kitna bane ga?');
    expect(o.responseText).toMatch(/480/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain92 events wedding venue',()=>{
  it('venue capacity guests, no invented capacity',async()=>{
    const o=await VN('wedding venue ki capacity kitni hai, kitne guests aa sakte hain seated?');
    expect(o.responseText).toMatch(/capacity/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/capacity \d+|capacity is \d+/i);
  });
  it('wet weather backup plan specific',async()=>{
    const o=await VN('barish ho jaye to wedding ke liye wet weather backup plan hai kya venue par?');
    expect(o.responseText).toMatch(/wet weather/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('BYO alcohol external catering compound, no invented corkage',async()=>{
    const o=await VN('venue par BYO alcohol la sakte hain kya, aur external catering apni marzi ki allowed hai?');
    expect(o.responseText).toMatch(/byo alcohol/i);
    expect(o.responseText).toMatch(/external catering/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/corkage (a\$|\$)\d/i);
  });
  it('noise curfew finish time, no invented time',async()=>{
    const o=await VN('wedding music ke liye noise curfew kya hai, party kitne baje tak chal sakti hai?');
    expect(o.responseText).toMatch(/noise curfew/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/curfew (hai )?\d/i);
  });
  it('venue deposit payment schedule compound, no invented amount',async()=>{
    const o=await VN('wedding date book karne ke liye deposit kitna hai aur baqi payment schedule kya hai?');
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(/payment schedule/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/deposit (a\$|\$)\d/i);
  });
  it('bump in access setup time compound',async()=>{
    const o=await VN('venue mein bump-in access kab milta hai setup ke liye, aur bump-out kab tak karna hota hai?');
    expect(o.responseText).toMatch(/bump-in/i);
    expect(o.responseText).toMatch(/bump-out/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('ceremony reception same venue + parking compound',async()=>{
    const o=await VN('ceremony aur reception dono same venue par ho sakte hain kya, guests ke liye parking hai?');
    expect(o.responseText).toMatch(/ceremony/i);
    expect(o.responseText).toMatch(/parking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('date hold pencil booking specific, no invented hold',async()=>{
    const o=await VN('wedding date kuch din hold ya pencil booking par rakh sakte hain kya deposit se pehle?');
    expect(o.responseText).toMatch(/date hold|pencil booking/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hold \d+ (din|days)/i);
  });
  it('confetti sparkler restrictions specific',async()=>{
    const o=await VN('venue par confetti ya sparkler exit allowed hai kya?');
    expect(o.responseText).toMatch(/confetti|sparkler/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed capacity wet weather BYO curfew deposit quoted',async()=>{
    const o=await ask('venue capacity kitni hai, wet weather backup hai kya, BYO alcohol allowed hai kya, noise curfew kya hai aur deposit kitna hai?',VENUE_LISTED,{companyName:'Rosewood Estate',businessType:'Wedding venue events'});
    expect(o.responseText).toMatch(/capacity is 180 guests/i);
    expect(o.responseText).toMatch(/wet weather backup plan is included/i);
    expect(o.responseText).toMatch(/byo alcohol is allowed/i);
    expect(o.responseText).toMatch(/noise curfew is 11pm/i);
    expect(o.responseText).toMatch(/deposit of a\$1000/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('catering maths 100 guests at 110 = 11000',async()=>{
    const o=await VN('catering ka 100 guests ka total kitna bane ga?');
    expect(o.responseText).toMatch(/11,?000/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain92 WagBreeze + SaaS variants',()=>{
  it('W dog hair carpet steam cleaning, no product dump',async()=>{
    const o=await W('dog ke baal carpet mein hain, carpet steam cleaning service milti hai kya WagBreeze se?');
    expect(o.responseText).toMatch(/carpet steam|steam cleaning/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('W moving house dog transit compound',async()=>{
    const o=await W('ghar shift kar rahe hain, removalist ke sath dog ka samaan transit insurance mein cover hoga kya?');
    expect(o.responseText).toMatch(/transit insurance|removalist/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W wedding venue dog ring bearer compound',async()=>{
    const o=await W('wedding venue par dog ring bearer la sakte hain kya, venue capacity kitni hoti hai aam tor par?');
    expect(o.responseText).toMatch(/capacity|ring bearer/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W vest exchange + cleaning compound keeps exchange',async()=>{
    const o=await W('vest ka size exchange aur ghar ki deep cleaning dono ek sath book ho sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/cleaning/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('H cleaning bond-back recurring capability, no pricing dump',async()=>{
    const o=await B('cleaning business ke liye BurFlow bond-back guarantee aur weekly recurring discount ke sawal handle karega kya?');
    expect(o.responseText).toMatch(/bond-back/i);
    expect(o.responseText).toMatch(/recurring/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H removalist insurance stairs capability compound',async()=>{
    const o=await B('removalist ke liye transit insurance aur stairs long carry surcharge sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/transit insurance/i);
    expect(o.responseText).toMatch(/long carry/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H wedding venue capacity curfew capability compound',async()=>{
    const o=await B('wedding venue ke liye capacity, wet weather backup aur noise curfew sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/capacity/i);
    expect(o.responseText).toMatch(/wet weather/i);
    expect(o.responseText).toMatch(/noise curfew/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H venue deposit BYO capability, no pricing dump',async()=>{
    const o=await B('events venue ke liye deposit payment schedule aur BYO alcohol external catering sawal bata sakta hai kya widget?');
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(/byo alcohol/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H cleaning + venue multi-business compound',async()=>{
    const o=await B('cleaning ke liye key pickup aur wedding venue ke liye date hold, dono ek hi BurFlow account se alag alag business par chal sakte hain kya?');
    expect(o.responseText).toMatch(/key pickup/i);
    expect(o.responseText).toMatch(/date hold/i);
    expect(o.responseText).toMatch(/alag alag business|multiple business/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('H visitor maths cleaning 4 hours $50 = 200 + bond-back',async()=>{
    const o=await B('cleaning company ke liye 4 ghantay ki safai agar ek ghanta $50 ho to total kitna hoga, aur bond-back guarantee bhi handle hogi kya?');
    expect(o.responseText).toMatch(/200/);
    expect(o.responseText).toMatch(/bond-back/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
