import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const DRY=['[Wash and fold] Wash and fold A$4 per kg.','[Shirt dry cleaning] Shirt dry cleaning A$8 per shirt.',
 '[Services] Dry cleaning and laundry services.','[Hours] Dry cleaner open Monday to Saturday 8am to 6pm.'].join('\n');
const DRY_LISTED=DRY+'\n[Dry cleaning services] Dry cleaning is available at our shop. Dry cleaning prices per item are shown on our price list. Wash and fold prices per kg are shown on our price list. Ironing and pressing services are explained on our services page. Stain removal is explained on our FAQ page. Dry cleaning turnaround times are shown on our services page. Pickup and delivery for dry cleaning is explained on our delivery page. Delicate and wedding dress dry cleaning is explained on our services page. Lost or damaged item policy is explained on our policy page. Minimum order for dry cleaning is shown on our price list. Weekly laundry subscriptions are explained on our plans page. Self-service laundromat machines are explained on our laundromat page. Eco-friendly dry cleaning chemicals are explained on our FAQ page. Alterations and tailoring are explained on our services page. Dry cleaning bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,DRY,{companyName:'Fresh Press Dry Cleaners',businessType:'Dry Cleaning Laundromat'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain122 — 2026-12-23 18:53 PKT: fresh class dry
 * cleaning / laundromat (dry clean/laundromat/wash
 * and fold/ironing/stain removal 0 hits tip 41a7afc;
 * laundry sirf 2 generic care/washing hits; neighbours
 * tailoring/alterations, hair salon, massage, dog
 * vest washing care par dry shape NAHI). Generic core:
 * own-KB line quoted jab listed, warna specific honest
 * + team route; invented price/turnaround/guarantee/
 * free/stain-removal-pakka/damage-compensation kabhi
 * nahi. */
describe('brain122 dry cleaning core',()=>{
  it('dry cleaning availability + price per item compound, no hammock hijack',async()=>{
    const o=await S('dry cleaning karwani hai, shirt ki dry cleaning price kitni hai per item?');
    expect(o.responseText).toMatch(/dry clean/i); expect(o.responseText).toMatch(/price|per item/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('wash and fold + per kg price compound',async()=>{
    const o=await S('wash and fold service hai kya, per kg price kitna hai?');
    expect(o.responseText).toMatch(/wash and fold/i); expect(o.responseText).toMatch(/per kg|price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('ironing pressing only honest',async()=>{
    const o=await S('sirf ironing / pressing karwani hai kapdon ki, ho jati hai kya?');
    expect(o.responseText).toMatch(/ironing|pressing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('stain removal pakki guarantee honest, stain guarantee NAHI',async()=>{
    const o=await S('kapde par stain hai, stain removal ki pakki guarantee hai kya bilkul saaf ho jayega?');
    expect(o.responseText).toMatch(/stain/i); expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/bilkul saaf ho jayega pakka|stain pakka nikal jayega/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('same-day turnaround pakka honest, time invent NAHI',async()=>{
    const o=await S('same-day dry cleaning ho jati hai kya, turnaround kitna hai pakka batao?');
    expect(o.responseText).toMatch(/same-day|turnaround/i);
    expect(o.responseText).not.toMatch(/same-day ho jati hai pakka|24 ghante mein pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pickup and delivery compound',async()=>{
    const o=await S('pickup and delivery service hai kya dry cleaning ke liye, ghar se le jaoge?');
    expect(o.responseText).toMatch(/pickup/i); expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wedding dress leather delicate compound, safe guarantee NAHI',async()=>{
    const o=await S('wedding dress aur leather jacket dry clean ho sakti hai kya, delicate kapde safe hain?');
    expect(o.responseText).toMatch(/wedding|delicate/i); expect(o.responseText).toMatch(/leather|suede/i);
    expect(o.responseText).not.toMatch(/bilkul safe hain pakka|damage nahi hoga pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lost damaged compensation policy honest, compensation invent NAHI',async()=>{
    const o=await S('agar kapda kho jaye ya damage ho jaye to compensation milega kya, policy kya hai?');
    expect(o.responseText).toMatch(/kho|lost|damage/i); expect(o.responseText).toMatch(/compensation|policy/i);
    expect(o.responseText).not.toMatch(/full compensation milega pakka|paisay wapas milenge pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum order honest, minimum invent NAHI',async()=>{
    const o=await S('dry cleaning ka minimum order kitna hai, ek shirt bhi de sakte hain kya?');
    expect(o.responseText).toMatch(/minimum order/i);
    expect(o.responseText).not.toMatch(/minimum order \$?\d+ hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('weekly laundry subscription compound',async()=>{
    const o=await S('weekly regular laundry subscription hai kya, har haftay kapde dhulwane ke liye?');
    expect(o.responseText).toMatch(/weekly|subscription/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('self-service laundromat vs drop-off compound',async()=>{
    const o=await S('self-service laundromat machines hain ya drop-off service hai?');
    expect(o.responseText).toMatch(/self-service|laundromat/i); expect(o.responseText).toMatch(/drop-off/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('eco chemicals honest, eco invent NAHI',async()=>{
    const o=await S('eco-friendly chemicals use hote hain kya dry cleaning mein?');
    expect(o.responseText).toMatch(/eco|chemical/i);
    expect(o.responseText).not.toMatch(/eco-friendly chemicals use hote hain pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('alterations tailoring with dry cleaning compound',async()=>{
    const o=await S('dry cleaning ke saath alterations aur tailoring bhi hoti hai kya?');
    expect(o.responseText).toMatch(/alteration|tailoring/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed wash fold ironing stain quoted',async()=>{
    const o=await ask('wash and fold, ironing pressing aur stain removal sab bata dein?',DRY_LISTED,{companyName:'Fresh Press Dry Cleaners',businessType:'Dry Cleaning Laundromat'});
    expect(o.responseText).toMatch(/wash and fold/i); expect(o.responseText).toMatch(/stain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain122 dry terms',()=>{
  it('listed pickup minimum subscription quoted',async()=>{
    const o=await ask('dry cleaning pickup delivery, minimum order aur weekly laundry subscription sab bata dein?',DRY_LISTED,{companyName:'Fresh Press Dry Cleaners',businessType:'Dry Cleaning Laundromat'});
    expect(o.responseText).toMatch(/pickup/i); expect(o.responseText).toMatch(/minimum order|subscription/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('stain guarantee pakka honest, no pricing dump',async()=>{
    const o=await B('stain removal ki pakki guarantee mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/stain/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('free dry cleaning guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free dry cleaning ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain122 wagbreeze/saas variants',()=>{
  it('WagBreeze dry price + minimum, no hammock/shipping hijack',async()=>{
    const o=await W('dry cleaning price kitni hai per item aur minimum order kitna hai?');
    expect(o.responseText).toMatch(/price|per item/i); expect(o.responseText).toMatch(/minimum order/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + dry cleaning booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur dry cleaning booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/dry cleaning booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS dry cleaning capability, no pricing/privacy dump',async()=>{
    const o=await B('dry cleaning business ke liye BurFlow per item aur per kg price ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per item/i); expect(o.responseText).toMatch(/per kg/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business dry cleaner + pet store alag knowledge',async()=>{
    const o=await B('dry cleaner aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pickup minimum lost damaged, no widget dump',async()=>{
    const o=await B('dry cleaning pickup delivery, minimum order aur lost damaged kapde ki compensation policy ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/pickup/i); expect(o.responseText).toMatch(/compensation|lost|damage/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS self-service eco turnaround, no pricing dump',async()=>{
    const o=await B('self-service laundromat machines, eco-friendly chemicals aur same-day turnaround ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/self-service|laundromat/i); expect(o.responseText).toMatch(/eco|turnaround/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (dry hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/dry cleaning booking|wash and fold|stain removal/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain122 maths',()=>{
  it('visitor-premise per-kg maths + delivery honest',async()=>{
    const o=await B('agar wash and fold $4 per kg ho aur 6 kg kapde hon to total kitna hoga, aur delivery us me shamil hai kya?');
    expect(o.responseText).toMatch(/24/); expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-shirt maths + ironing honest',async()=>{
    const o=await B('agar shirt dry cleaning $8 per shirt ho aur 5 shirts hon to total kitna hoga, aur ironing us me shamil hai kya?');
    expect(o.responseText).toMatch(/40/); expect(o.responseText).toMatch(/ironing/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-kg maths',async()=>{
    const o=await S('wash and fold 6 kg ka total kitna hoga?');
    expect(o.responseText).toMatch(/24/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-shirt maths',async()=>{
    const o=await S('shirt dry cleaning 5 shirts ka total kitna hoga?');
    expect(o.responseText).toMatch(/40/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated delivery guard: maths only, no delivery shape',async()=>{
    const o=await B('agar wash and fold $4 per kg ho aur 6 kg kapde hon to total kitna hoga, delivery nahi chahiye?');
    expect(o.responseText).toMatch(/24/);
    expect(o.responseText).not.toMatch(/delivery[^.]*listed nahi/i);
  });
  it('negated ironing guard: maths only, no ironing shape',async()=>{
    const o=await B('agar shirt dry cleaning $8 per shirt ho aur 5 shirts hon to total kitna hoga, ironing nahi chahiye?');
    expect(o.responseText).toMatch(/40/);
    expect(o.responseText).not.toMatch(/ironing[^.]*listed nahi/i);
  });
});
describe('brain122 neighbour guards',()=>{
  it('tailoring alterations-only neighbour par dry shape NAHI',async()=>{
    const o=await B('tailoring alterations karwani hain, pant ki fitting aur price kitni hai?');
    expect(o.responseText).not.toMatch(/dry cleaning booking|wash and fold|stain removal/i);
  });
  it('hair salon neighbour par dry shape NAHI',async()=>{
    const o=await B('haircut karwana hai, barber available hai kya aaj?');
    expect(o.responseText).not.toMatch(/dry cleaning booking|wash and fold|stain removal/i);
  });
  it('massage neighbour par dry shape NAHI',async()=>{
    const o=await B('massage karwana hai, deep tissue massage milta hai kya?');
    expect(o.responseText).not.toMatch(/dry cleaning booking|wash and fold|stain removal/i);
  });
  it('dog vest washing care par dry shape NAHI hijack',async()=>{
    const o=await W('dog cooling vest ko wash kaise karna hai, washing care batao?');
    expect(o.responseText).not.toMatch(/dry cleaning booking|wash and fold|stain removal|per kg/i);
  });
  it('dog vest exchange neighbour par dry shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/dry cleaning booking|wash and fold|stain removal/i);
  });
  it('sick-dog vet line mehfooz (cross-vertical merge)',async()=>{
    const o=await W('mera dog beemar hai ulti kar raha hai, aur cooling vest exchange bhi karna hai size galat aa gaya?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/exchange/i);
  });
  it('Brain104 dual-maths mehfooz',async()=>{
    const o=await W('support worker $50 per hour hai 4 hours ka total kitna hoga, aur bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/200/); expect(o.responseText).toMatch(/510/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
