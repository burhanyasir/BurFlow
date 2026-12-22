import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
 '[Data] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule.'].join('\n\n');
const SALON='[Services] Haircut A$45. Colour from A$120.\n[Hours] Open Tuesday to Saturday 9am to 5pm.';
const GYM='[Membership] Monthly membership A$60 per month. Casual visit A$15.\n[Hours] Open 5am to 10pm daily.';
const CLINIC='[Services] Dental check-up A$90. Cleaning A$140.\n[Hours] Open Monday to Friday 8am to 6pm.';
const REST='[Menu] Pasta A$28. Steak A$42.\n[Hours] Open daily 11am to 10pm.';
const HOTEL='[Rooms] Deluxe room A$220 per night. Check-in from 2pm, check-out 10am.';
const LIVE_LISTED=LIVE+'\n[Privacy] We do not sell personal data to third parties. The Services are not intended to be used by children, and we do not knowingly collect personal information about children. Card payments are processed by our payment provider and we do not store card numbers.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const INVENTED=/soc ?2 certified (hain|hai|are)|iso ?27001 certified|gdpr compliant (hain|hai|are)|aes-?256|72 (ghante|hours)|data (eu|europe|australia) mein (store|rehta)/i;
/** Brain84 — live hunt 17:53 PKT 2026-12-22, privacy/security/
 * trust class on live 94674d1: 24 typed probes, ~1 pass /
 * 5 partial / 18 fail, unavailable 0, leak 0, wrong-price 0,
 * invented certification/security facts 0. Fails: chats who
 * reads / training / delete / export / children / breach /
 * SOC2 / ISO / encryption / hack canned; cookies misread as
 * parcel tracking; breach timing pricing dump; address+phone
 * encryption dodged as phone-number ask; card storage dump/
 * dodge. Never invent SOC2/GDPR/ISO, encryption specifics,
 * data location, retention, breach-notification promise;
 * own-KB line quoted when listed. */
describe('brain84 wagbreeze privacy/security',()=>{
  it('chats who can read specific honest',async()=>{
    const o=await W('meri chats kon parh sakta hai?');
    expect(o.responseText).toMatch(/chat/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('training use specific, no invented claim',async()=>{
    const o=await W('mera data AI training ke liye use hota hai kya?');
    expect(o.responseText).toMatch(/training/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/training ke liye (use nahi|bilkul use nahi) hota/i);
  });
  it('cookies/tracking not parcel tracking',async()=>{
    const o=await W('website par cookies aur tracking hoti hai kya?');
    expect(o.responseText).toMatch(/cookie/i);
    expect(o.responseText).not.toMatch(/dispatch ke baad milti hai|7-17 din/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('data delete specific + team route',async()=>{
    const o=await W('mera personal data delete karna hai, kaise hoga?');
    expect(o.responseText).toMatch(/delete/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('children data specific honest',async()=>{
    const o=await W('bachon ka data collect karte ho kya?');
    expect(o.responseText).toMatch(/bach|children/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('breach notify no invented promise',async()=>{
    const o=await W('data breach ho jaye to mujhe bataoge kya?');
    expect(o.responseText).toMatch(/breach/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(INVENTED);
  });
  it('address phone encryption not phone dodge',async()=>{
    const o=await W('mera address aur phone number safe hai kya, encryption hai?');
    expect(o.responseText).toMatch(/encryption|safe/i);
    expect(o.responseText).not.toMatch(/mere paas phone number listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(INVENTED);
  });
  it('data export specific honest',async()=>{
    const o=await W('mujhe apna sara data export chahiye, mil sakta hai?');
    expect(o.responseText).toMatch(/export/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed sell/children/card lines quoted',async()=>{
    const o=await ask('mera data third party ko bechte ho kya, aur card details store karte ho?',LIVE_LISTED,{companyName:'WagBreeze Australia',businessType:'pet'});
    expect(o.responseText).toMatch(/do not sell personal data|do not store card numbers/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain84 saas privacy/security',()=>{
  it('SOC2 no invented certification',async()=>{
    const o=await B('kya aap SOC2 certified hain?');
    expect(o.responseText).toMatch(/soc ?2/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(INVENTED);
  });
  it('ISO no invented certification',async()=>{
    const o=await B('ISO 27001 certification hai kya aap ke paas?');
    expect(o.responseText).toMatch(/iso/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(INVENTED);
  });
  it('encryption at rest/in transit specific',async()=>{
    const o=await B('data encryption hai kya, at rest aur in transit?');
    expect(o.responseText).toMatch(/encryption/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(INVENTED);
  });
  it('hack protection specific honest',async()=>{
    const o=await B('account hack ho jaye to kya protection hai?');
    expect(o.responseText).toMatch(/hack|protection|security/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('breach notify timing no pricing dump',async()=>{
    const o=await B('data breach ho to kitni dair me notify karte ho?');
    expect(o.responseText).toMatch(/breach|notify/i);
    expect(o.responseText).not.toMatch(/Free \$0|konsa plan sahi/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(INVENTED);
  });
  it('export + delete both halves',async()=>{
    const o=await B('hamara data export kar sakte hain, aur delete bhi?');
    expect(o.responseText).toMatch(/export/i); expect(o.responseText).toMatch(/delete/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('card storage provider specific',async()=>{
    const o=await B('card details aap store karte hain ya payment provider?');
    expect(o.responseText).toMatch(/card/i); expect(o.responseText).toMatch(/team|provider/i);
    expect(o.responseText).not.toMatch(/product page ke checkout/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain84 vertical variants',()=>{
  it('salon chats who reads',async()=>{
    const o=await ask('meri chats kon parh sakta hai?',SALON,{companyName:'Glow Salon',businessType:'salon'});
    expect(o.responseText).toMatch(/chat/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym card details store',async()=>{
    const o=await ask('card details store karte ho ya nahi?',GYM,{companyName:'Fit Gym',businessType:'gym'});
    expect(o.responseText).toMatch(/card/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic health data training + delete',async()=>{
    const o=await ask('mera health data AI training me use hoga kya, aur delete kaise hoga?',CLINIC,{companyName:'Dental Clinic',businessType:'clinic'});
    expect(o.responseText).toMatch(/training/i); expect(o.responseText).toMatch(/delete/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant cookies not order tracking',async()=>{
    const o=await ask('website par cookies aur tracking hoti hai kya?',REST,{companyName:'Bistro',businessType:'restaurant'});
    expect(o.responseText).toMatch(/cookie/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel breach + export',async()=>{
    const o=await ask('data breach ho to bataoge kya, aur mera data export mil sakta hai?',HOTEL,{companyName:'Hotel',businessType:'hotel'});
    expect(o.responseText).toMatch(/breach/i); expect(o.responseText).toMatch(/export/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(INVENTED);
  });
});
