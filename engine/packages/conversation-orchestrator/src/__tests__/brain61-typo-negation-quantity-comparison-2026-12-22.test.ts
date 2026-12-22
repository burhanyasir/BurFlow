import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const SHIPPING='[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.';
const RETURNS='[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement.';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
 '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nDescription: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on.\nSize Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm',
 '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
 '[Paw Cleaner Cup] Product: Paw Cleaner Cup\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
 '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nShips in black or orange.',
 SHIPPING,RETURNS].join('\n\n');
const HOME=['[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.','[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nWebsite scan that learns your offer\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nWhatsApp channel\nFree plan to start\nShopify sites add the widget with the embed snippet. No Wix embed variant is listed'].join('\n\n');
const GYM=['[Membership] Gym membership is A$19 per week with a A$49 joining fee. No lock-in contract.','[Personal Training] Personal training is A$60 per session.','[Classes] Yoga classes run Monday and Wednesday at 6pm. Spin classes run Tuesday and Thursday at 6:30am.','[Hours] Open every day 5am to 10pm, including public holidays.','[Trial] A free 3-day trial pass is available for new members.','[Freeze] Membership can be frozen for up to 8 weeks per year. Cancellation needs 30 days notice.'].join('\n');
const SALON=['[Haircut] Ladies haircut and blow dry is A$65 for a 60 minute appointment. Mens haircut is A$45.','[Colour] Balayage colour service is A$180. Full head foils are A$160.','[Facial] Signature facial is A$90 for 60 minutes.','[Nails] Manicure is A$35. Pedicure is A$50.','[Hours] Open Tuesday to Saturday, 9am to 7pm. Closed Sunday and Monday.','[Booking] Book online or call the salon. Walk-ins welcome on weekdays.'].join('\n');
const VET=['[Consult] Vet consultation is A$85 for a 20 minute appointment.','[Vaccination] Dog vaccination is A$95. Cat vaccination is A$85.','[Desexing] Dog desexing from A$380. Cat desexing from A$260.','[Hours] Open Monday to Saturday 8am to 6pm. Closed Sundays.','[Boarding] Dog boarding is A$55 per night including food.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const G=(m:string)=>ask(m,GYM,{companyName:'Pulse Fitness',businessType:'Gym and fitness'});
const S=(m:string)=>ask(m,SALON,{companyName:'Glow Studio',businessType:'Hair salon and spa'});
const V=(m:string)=>ask(m,VET,{companyName:'Paws Vet',businessType:'Veterinary clinic'});

const CANNED61=/don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
/** Brain61 — supervisor 02:32 PKT 2026-12-22 fresh typed hunt
 * (typos, mixed Roman Urdu/English, negation, quantity,
 * comparison) on both tenants + service KBs. 36 shapes probed
 * reproduce-first; 6 asal fails fixed, guards must stay.
 * Local evidence only — live chip+typed retest is the gate. */
describe('brain61 negation form/service switch',()=>{
  it('2-pack negated, single vest: 59.95 not pack total',async()=>{
    const o=await W('2-pack nahi chahiye, single vest kitne ka parega');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(/99\.95/);
  });
  it('facial negated, sirf manicure: 35 not facial 90',async()=>{
    const o=await S('facial nahi karwana, sirf manicure kitne ki hai');
    expect(o.responseText).toMatch(/Manicure/); expect(o.responseText).toMatch(/35/);
    expect(o.responseText).not.toMatch(/90/);
  });
  it('guard vest negated sirf bandana still 24.95',async()=>{
    const o=await W('vest nahi chahiye, sirf bandana kitne ka hai');
    expect(o.responseText).toMatch(/24\.95/);
  });
  it('guard real 2-pack ask still pack price',async()=>{
    const o=await W('vest 2-pack kitne ka hai');
    expect(o.responseText).toMatch(/99\.95/);
  });
});
describe('brain61 comparison ya-shape',()=>{
  it('vest sasta hai ya car hammock: both prices, vest cheaper',async()=>{
    const o=await W('vest sasta hai ya car hammock');
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).toMatch(/79\.95/);
    expect(o.responseText).not.toMatch(CANNED61);
  });
  it('vet consultation vs dog vaccination: 85 vs 95, consult sasta',async()=>{
    const o=await V('consultation sasti hai ya dog vaccination');
    expect(o.responseText).toMatch(/85/); expect(o.responseText).toMatch(/95/);
    expect(o.responseText).toMatch(/Vet consultation sasta/i);
    expect(o.responseText).not.toMatch(CANNED61);
  });
  it('gym PT vs membership: both prices, period note, no false winner',async()=>{
    const o=await G('personal training mehngi hai ya membership');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/19/);
    expect(o.responseText).toMatch(/period alag/i);
  });
  it('guard haggle sasta kar do is not comparison',async()=>{
    const o=await W('vest sasta kar do kuch discount do');
    expect(o.responseText).not.toMatch(/seedha comparison/i);
  });
  it('guard tie bandana/paw barabar',async()=>{
    const o=await W('bandana aur paw cleaner mein sasta konsa hai');
    expect(o.responseText).toMatch(/barabar/i);
  });
});
describe('brain61 quantity + typo',()=>{
  it('do kutton ki vaccination: 2x95=190, no cat pairing',async()=>{
    const o=await V('do kutton ki vaccination ka total kitna hoga');
    expect(o.responseText).toMatch(/190/);
    expect(o.responseText).not.toMatch(/Cat vaccination/);
  });
  it('dog vacination typo: dog vaccination 95, not boarding 55',async()=>{
    const o=await V('dog vacination kitne ki hai');
    expect(o.responseText).toMatch(/Dog vaccination/); expect(o.responseText).toMatch(/95/);
    expect(o.responseText).not.toMatch(/boarding/i);
  });
  it('guard chaar vest combo total 199.90',async()=>{
    const o=await W('chaar vest kitne ke honge total');
    expect(o.responseText).toMatch(/199\.90/);
  });
  it('guard typo colling/bandanna/hamock bind',async()=>{
    expect((await W('colling vest kitne ka hai')).responseText).toMatch(/59\.95/);
    expect((await W('bandanna ki price btao plz')).responseText).toMatch(/24\.95/);
    expect((await W('car hamock kitne ka hai')).responseText).toMatch(/79\.95/);
  });
  it('guard SaaS negated free, pro 49; 5000 conv pro',async()=>{
    expect((await B('free plan nahi chahiye, pro kitne ka hai')).responseText).toMatch(/49/);
    expect((await B('5000 conversations ke liye konsa plan theek rahega')).responseText).toMatch(/Pro/);
  });
  it('cross-leak: salon/vet/gym no foreign price',async()=>{
    expect((await S('dog vaccination kitne ki hai')).responseText).not.toMatch(/\b95\b/);
    expect((await V('manicure kitne ki hai')).responseText).not.toMatch(/\b35\b/);
    expect((await G('vest kitne ka hai')).responseText).not.toMatch(/59\.95/);
  });
});
