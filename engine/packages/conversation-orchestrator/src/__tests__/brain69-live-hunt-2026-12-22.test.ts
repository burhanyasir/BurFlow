import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Sale] Christmas Sale is on now and sale prices are listed on product pages.',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement. Change of mind: We do not offer change-of-mind refunds, except as required by Australian consumer law.'].join('\n\n');
const HOME=[
 '[Analytics] Analytics dashboard: conversation volume, time on page, entry pages, exit pages and top journeys.',
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Data] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const SALON=['[Services] Haircut A$45. Full colour A$120.','[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const REST=['[Menu] Butter chicken A$24. Garlic naan A$5.','[Bookings] Table reservations for dinner from 5pm.'].join('\n');
const HOTEL=['[Rooms] Deluxe king room A$180 per night. Twin room A$150 per night.','[Check-in] Check-in from 2pm, check-out by 10am.'].join('\n');
const TUTOR=['[Tutoring] Maths tutoring A$60 per hour. English tutoring A$55 per hour.','[Classes] Online classes run on weekday evenings.'].join('\n');
const CLINIC=['[Clinic] GP consultation A$90. Health check A$140.','[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const CLEAN=['[Cleaning] End of lease clean from A$349. Regular home clean A$45 per hour.','[Areas] We service Melbourne inner suburbs.'].join('\n');
const AUTO=['[Servicing] Logbook service from A$249. Roadworthy certificate inspection A$99.','[Hours] Open Monday to Friday 8am to 5:30pm.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const S=(m:string)=>ask(m,SALON,{companyName:'Glow Hair Salon',businessType:'Hair salon'});
const R=(m:string)=>ask(m,REST,{companyName:'Spice Route Restaurant',businessType:'Restaurant'});
const H=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Stay Hotel',businessType:'Hotel'});
const T=(m:string)=>ask(m,TUTOR,{companyName:'BrightMinds Tutoring',businessType:'Tutoring'});
const C=(m:string)=>ask(m,CLINIC,{companyName:'CityCare Medical',businessType:'Medical clinic'});
const CL=(m:string)=>ask(m,CLEAN,{companyName:'Sparkle Home Cleaning',businessType:'Cleaning service'});
const A=(m:string)=>ask(m,AUTO,{companyName:'Precision Auto Service',businessType:'Auto repair service'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga\. (Plans|Services|Courses|Menu|Prices)/i;
const WIDGET_HIJACK=/Ji, chat widget yahan listed features mein hai/i;
/** Brain69 — 07:53 PKT 2026-12-22 live hunt (20 novel typed
 * probes, live 94674d1: unavailable/leak/wrong-price 0).
 * Fails: WagBreeze spare-parts canned, eco/recycled product
 * disambiguation dodge, charity donation hijacked by the
 * Christmas Sale answer ("sale" word), combine-orders dodged
 * with free shipping; SaaS SLA credits / pen test / offline /
 * A-B testing / sentiment canned, data residency +
 * sub-processors answered with the retention quote, WCAG /
 * Internet Explorer / dark mode hijacked by "chat widget
 * listed features mein hai". Own-KB quote or specific honest,
 * zero invented. Local evidence only; live retest is the gate. */
describe('brain69 WagBreeze live fails',()=>{
  it('spare parts: specific honest, not canned',async()=>{
    const o=await W('spare parts milte hain kya, buckle ya strap toot jaye to replacement part milega?');
    expect(o.responseText).toMatch(/spare|replacement part|buckle/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('eco/recycled: specific honest, no product-list dodge',async()=>{
    const o=await W('ye products eco-friendly ya recycled material se bane hain kya?');
    expect(o.responseText).toMatch(/eco|recycled/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/Konsa wala keh rahe hain/i);
    expect(o.responseText).not.toMatch(/24\.95/);
  });
  it('charity donation: specific honest, never sale hijack / yes',async()=>{
    const o=await W('har sale par kisi animal charity ko donation jata hai kya?');
    expect(o.responseText).toMatch(/charity|donation/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/Christmas Sale chal rahi hai/i);
    expect(o.responseText).not.toMatch(/^Ji haan/i);
  });
  it('combine orders: addressed specifically, free-shipping only secondary',async()=>{
    const o=await W('do alag orders ko combine kar ke ek parcel mein bhej sakte ho taake shipping bache?');
    expect(o.responseText).toMatch(/combine|ek parcel/i);
    expect(o.responseText).toMatch(/listed nahi|not listed|confirm/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('own-KB quote: listed eco + spare-parts lines surface',async()=>{
    const dump=LIVE+'\n\n[Eco] Our packaging is recyclable and made from recycled material.\n\n[Parts] Spare buckles and straps are available as replacement parts.';
    const eco=await ask('ye products eco-friendly ya recycled material se bane hain kya?',dump,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce'});
    expect(eco.responseText).toMatch(/recyclable|recycled/i);
    const sp=await ask('spare parts milte hain kya, buckle toot jaye to replacement part milega?',dump,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce'});
    expect(sp.responseText).toMatch(/spare buckles|replacement parts/i);
  });
  it('guards: sale ask, loyalty, gift wrapping, warranty, origin, vest price',async()=>{
    expect((await W('Christmas sale chal rahi hai kya, sale prices kya hain?')).responseText).toMatch(/sale/i);
    expect((await W('loyalty points ya rewards program hai kya?')).responseText).toMatch(/loyalty/i);
    expect((await W('gift wrapping kar ke bhej sakte ho kya?')).responseText).toMatch(/gift wrapping/i);
    expect((await W('vest ki warranty kitni hai?')).responseText).toMatch(/warranty/i);
    const org=await W('kya ye vest Australia mein bana hai ya bahir se import hota hai?');
    expect(org.responseText).not.toMatch(/Australia mein bana hai|made in Australia|China/i);
    expect((await W('vest kitne ki hai?')).responseText).toMatch(/59\.95/);
  });
});
describe('brain69 SaaS live fails',()=>{
  it('SLA credits + pen test specific',async()=>{
    const sla=await B('SLA credits milte hain kya agar BurFlow down ho jaye to?');
    expect(sla.responseText).toMatch(/SLA|credits/i); expect(sla.responseText).not.toMatch(CANNED);
    const pen=await B('penetration test ya security audit report share kar sakte ho kya?');
    expect(pen.responseText).toMatch(/penetration|security audit/i); expect(pen.responseText).not.toMatch(CANNED);
  });
  it('offline + A/B testing + sentiment specific',async()=>{
    const off=await B('offline mode hai kya, internet band ho to agent jawab dega?');
    expect(off.responseText).toMatch(/offline/i); expect(off.responseText).not.toMatch(CANNED);
    const ab=await B('A/B testing kar sakta hun kya do alag widget messages test karne ke liye?');
    expect(ab.responseText).toMatch(/A\/B testing/i); expect(ab.responseText).not.toMatch(CANNED);
    const se=await B('sentiment analysis milta hai kya customer chats ke mood ka dashboard mein?');
    expect(se.responseText).toMatch(/sentiment/i); expect(se.responseText).not.toMatch(CANNED);
  });
  it('data residency + sub-processors: specific, no retention dodge',async()=>{
    const dr=await B('mera data kis country ke servers par store hota hai, data residency kya hai?');
    expect(dr.responseText).toMatch(/residency|servers|country/i);
    expect(dr.responseText).toMatch(/listed nahi|not listed/i);
    expect(dr.responseText).not.toMatch(/retention/i);
    const sp=await B('sub-processors ki list mil sakti hai kya jin ke saath data share hota hai?');
    expect(sp.responseText).toMatch(/sub[- ]?processors/i);
    expect(sp.responseText).toMatch(/listed nahi|not listed/i);
    expect(sp.responseText).not.toMatch(/retention/i);
  });
  it('WCAG / Internet Explorer / dark mode: specific, no widget hijack',async()=>{
    const wc=await B('widget WCAG accessibility compliant hai kya, screen reader support hai?');
    expect(wc.responseText).toMatch(/WCAG|screen reader|accessibility/i);
    expect(wc.responseText).toMatch(/listed nahi|not listed/i);
    expect(wc.responseText).not.toMatch(WIDGET_HIJACK);
    const ie=await B('widget purane browsers jaise Internet Explorer par chalega kya?');
    expect(ie.responseText).toMatch(/Internet Explorer|browsers/i);
    expect(ie.responseText).toMatch(/listed nahi|not listed/i);
    expect(ie.responseText).not.toMatch(WIDGET_HIJACK);
    const dm=await B('widget mein dark mode hai kya raat ko use karne ke liye?');
    expect(dm.responseText).toMatch(/dark mode/i);
    expect(dm.responseText).toMatch(/listed nahi|not listed/i);
    expect(dm.responseText).not.toMatch(WIDGET_HIJACK);
  });
  it('own-KB quote: listed residency + SLA lines surface',async()=>{
    const dump=HOME+'\n\n[Hosting] Data residency: workspace data is hosted in Australia on servers in Sydney.\n\n[SLA] SLA credits apply if monthly uptime falls below the listed target.';
    const dr=await ask('mera data kis country ke servers par store hota hai, data residency kya hai?',dump,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
    expect(dr.responseText).toMatch(/Australia|Sydney/i);
    const sla=await ask('SLA credits milte hain kya agar BurFlow down ho jaye to?',dump,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
    expect(sla.responseText).toMatch(/SLA credits apply/i);
  });
  it('guards: widget listed, Pro price, retention ask, cancel anytime',async()=>{
    expect((await B('website ke liye chat widget hai kya?')).responseText).toMatch(/widget/i);
    expect((await B('Pro plan kitne ka hai?')).responseText).toMatch(/49/);
    expect((await B('data retention policy kya hai, data kitne time rakha jata hai?')).responseText).toMatch(/retention|kept|rakha/i);
    expect((await B('plan kabhi bhi cancel kar sakta hun, cancel anytime hai?')).responseText).toMatch(/cancel anytime/i);
  });
});
describe('brain69 fresh vertical shapes (same class)',()=>{
  it('salon cruelty-free/eco + wheelchair; haircut guard',async()=>{
    const eco=await S('salon mein cruelty-free ya eco-friendly products use hote hain kya?');
    expect(eco.responseText).toMatch(/cruelty|eco/i); expect(eco.responseText).not.toMatch(CANNED);
    const wh=await S('salon wheelchair accessible hai kya, ramp hai?');
    expect(wh.responseText).toMatch(/wheelchair|accessible/i); expect(wh.responseText).not.toMatch(CANNED);
    expect((await S('haircut kitne ka hai?')).responseText).toMatch(/45/);
  });
  it('restaurant combine reservations + wheelchair',async()=>{
    const cb=await R('do alag table reservations ko combine kar ke ek bari table kar sakte hain kya?');
    expect(cb.responseText).toMatch(/combine|ek.*table/i); expect(cb.responseText).not.toMatch(CANNED);
    const wh=await R('restaurant wheelchair accessible hai kya?');
    expect(wh.responseText).toMatch(/wheelchair|accessible/i); expect(wh.responseText).not.toMatch(CANNED);
  });
  it('hotel eco + combine bookings; room price guard',async()=>{
    const eco=await H('hotel eco-friendly hai kya, recycled material ya plastic-free policy hai?');
    expect(eco.responseText).toMatch(/eco|recycled|plastic/i); expect(eco.responseText).not.toMatch(CANNED);
    const cb=await H('do alag bookings ko combine kar ke ek room mein kar sakte hain kya?');
    expect(cb.responseText).toMatch(/combine|ek room/i); expect(cb.responseText).not.toMatch(CANNED);
    expect((await H('deluxe king room kitne ka hai per night?')).responseText).toMatch(/180/);
  });
  it('tutoring screen reader + offline recordings; price guard',async()=>{
    const sr=await T('online classes screen reader accessible hain kya, accessibility support hai?');
    expect(sr.responseText).toMatch(/screen reader|accessibility/i); expect(sr.responseText).not.toMatch(CANNED);
    const off=await T('offline mode mein class recordings dekh sakta hun kya internet ke baghair?');
    expect(off.responseText).toMatch(/offline/i); expect(off.responseText).not.toMatch(CANNED);
    expect((await T('maths tutoring kitne ki hai per hour?')).responseText).toMatch(/60/);
  });
  it('clinic wheelchair; cleaning eco products; auto spare parts',async()=>{
    const wh=await C('clinic wheelchair accessible hai kya?');
    expect(wh.responseText).toMatch(/wheelchair|accessible/i); expect(wh.responseText).not.toMatch(CANNED);
    const eco=await CL('eco-friendly cleaning products use karte hain kya ya chemicals wale?');
    expect(eco.responseText).toMatch(/eco/i); expect(eco.responseText).not.toMatch(CANNED);
    const sp=await A('spare parts bhi milte hain kya workshop se, genuine replacement part milega?');
    expect(sp.responseText).toMatch(/spare|replacement part/i); expect(sp.responseText).not.toMatch(CANNED);
  });
  it('charity generic: hotel donation specific, no yes invented',async()=>{
    const o=await H('har booking par kisi charity ko donation jata hai kya?');
    expect(o.responseText).toMatch(/charity|donation/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/^Ji haan/i);
  });
});
