import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
 '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement. Change of mind: We do not offer change-of-mind refunds, except as required by Australian consumer law.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
 '[Analytics] Analytics dashboard: conversation volume, time on page, entry pages, exit pages and top journeys.',
 '[Data] Data retention: workspace data is kept while the workspace is active and is not automatically purged on a fixed schedule. Owners can delete their whole workspace from dashboard settings.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const SALON=['[Services] Haircut A$45. Colour from A$90.','[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26.','[Hours] Open daily 11am to 10pm.'].join('\n');
const RE=['[Listing] 2 bedroom apartment in Richmond, rent A$520 per week.','[Inspection] Open home inspection Saturday 10am to 10:30am.','[Lease] Bond is 4 weeks rent. Lease term 12 months.'].join('\n');
const CLINIC=['[Fees] Standard consultation fee A$85.','[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable/i;
/** Brain71 — live hunt 08:53 PKT 2026-12-22 (live 94674d1).
 * Compound two-questions-in-one-message: second half dropped
 * in 12/20 probes (mat price, vest sizes, PO Box, filter
 * interval, re-wet, hammock weight limit, cancel method,
 * 2-vest+1-mat total wrong A$99.95, Free 100 conversations,
 * coding, privacy, pricing beside demo). Both halves must be
 * answered: own-KB quote when a line covers the topic, else
 * specific honest naming that half. Generic core, fresh
 * salon/restaurant/real-estate/clinic compound shapes.
 * Zero invented/leak/canned/unavailable. Local only. */
describe('brain71 compound WagBreeze',()=>{
  it('mat price + shipping both',async()=>{
    const o=await W('mat ki price kya hai aur shipping free hai ya charges hain?');
    expect(o.responseText).toMatch(/64\.95/); expect(o.responseText).toMatch(/free/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('vest colours + sizes both',async()=>{
    const o=await W('vest ke colours konsay hain aur sizes konsay milte hain?');
    expect(o.responseText).toMatch(/colour|rang/i);
    expect(o.responseText).toMatch(/size/i); expect(o.responseText).toMatch(/\bM\b/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('PO Box + weekend dispatch both named',async()=>{
    const o=await W('PO Box par delivery ho jati hai kya aur weekend par dispatch hota hai?');
    expect(o.responseText).toMatch(/PO Box/i); expect(o.responseText).toMatch(/weekend/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('fountain capacity + filter interval both',async()=>{
    const o=await W('fountain mein kitna pani ata hai aur filter kitne arse baad change karna padta hai?');
    expect(o.responseText).toMatch(/capacity|paani|pani/i);
    expect(o.responseText).toMatch(/filter/i); expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('vest duration + re-wet both',async()=>{
    const o=await W('vest garmi mein kitni der thanda rakhta hai aur dobara geela karna padta hai kya?');
    expect(o.responseText).toMatch(/duration|kitni dair|kitni der/i);
    expect(o.responseText).toMatch(/dobara geela|re-wet|geela karna/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('hammock price + weight limit both',async()=>{
    const o=await W('hammock ki price aur us ka weight limit dono batao');
    expect(o.responseText).toMatch(/44\.95/);
    expect(o.responseText).toMatch(/weight limit/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('refund timing + cancel method both',async()=>{
    const o=await W('order cancel karun to refund kitne din mein ayega aur cancel ka tareeqa kya hai?');
    expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).toMatch(/cancel karne ka tareeqa|tareeqa/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2 vest + 1 mat total = 164.90 with free shipping',async()=>{
    const o=await W('2 vest aur 1 mat ka total batao shipping samait');
    expect(o.responseText).toMatch(/164\.90/);
    expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).toMatch(/free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain71 compound SaaS homepage',()=>{
  it('credit card + Free conversations both',async()=>{
    const o=await B('signup ke liye credit card lazmi hai kya aur free plan mein kitni conversations milti hain?');
    expect(o.responseText).toMatch(/card/i);
    expect(o.responseText).toMatch(/100 conversations/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('install time + coding both',async()=>{
    const o=await B('widget install karne mein kitna time lagta hai aur coding aani chahiye kya?');
    expect(o.responseText).toMatch(/10 minutes/i);
    expect(o.responseText).toMatch(/coding/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor tracking + privacy both',async()=>{
    const o=await B('visitor tracking mein kya kya dikhta hai dashboard mein aur visitor ki privacy ka kya hota hai?');
    expect(o.responseText).toMatch(/analytics|time on page/i);
    expect(o.responseText).toMatch(/privacy/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('demo + pricing both',async()=>{
    const o=await B('demo book karna hai aur pricing bhi batao, dono kaam kar do');
    expect(o.responseText).toMatch(/demo/i);
    expect(o.responseText).toMatch(/\$29|\$49/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain71 guards (already sane live)',()=>{
  it('vest price+delivery, Pro price+conversations, Free vs Starter',async()=>{
    const v=await W('cooling vest ki price bhi batao aur delivery kitne din mein hogi, dono batao');
    expect(v.responseText).toMatch(/59\.95/); expect(v.responseText).toMatch(/7-17/);
    const p=await B('Pro plan ki price aur us mein monthly conversations kitni hain, dono batao');
    expect(p.responseText).toMatch(/49/); expect(p.responseText).toMatch(/10,000/);
    const f=await B('Free plan aur Starter plan ki conversations aur price compare kar ke batao');
    expect(f.responseText).toMatch(/100/); expect(f.responseText).toMatch(/29/);
  });
  it('cancel+data retention, WhatsApp+Instagram',async()=>{
    const c=await B('plan cancel karun to mera data delete ho jayega kya aur kitne din baad?');
    expect(c.responseText).toMatch(/cancel/i); expect(c.responseText).toMatch(/data|delete/i);
    const w=await B('WhatsApp aur Instagram dono par agent chal sakta hai kya?');
    expect(w.responseText).toMatch(/whatsapp/i); expect(w.responseText).toMatch(/instagram/i);
  });
  it('negation compound guard: mat nahi, do vest total 99.95',async()=>{
    const o=await W('mat nahi chahiye, sirf vest chahiye, do vest ka total batao');
    expect(o.responseText).toMatch(/99\.95/);
    expect(o.responseText).not.toMatch(/164\.90/);
  });
});
describe('brain71 fresh-shape compounds (generic core)',()=>{
  it('salon price + duration both',async()=>{
    const o=await ask('haircut ki price kya hai aur kitna time lagega?',SALON,{companyName:'Glow Salon',businessType:'Salon'});
    expect(o.responseText).toMatch(/45/);
    expect(o.responseText).toMatch(/time|duration/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant price + booking both',async()=>{
    const o=await ask('margherita pizza ki price kya hai aur table booking kaise hoti hai?',REST,{companyName:'Bella Restaurant',businessType:'Restaurant'});
    expect(o.responseText).toMatch(/22/);
    expect(o.responseText).toMatch(/booking|table/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('real-estate rent + inspection both',async()=>{
    const o=await ask('is apartment ka rent kitna hai aur inspection kab hai?',RE,{companyName:'Harbour Realty',businessType:'Real estate agency'});
    expect(o.responseText).toMatch(/520/);
    expect(o.responseText).toMatch(/Saturday/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic fee + timing both',async()=>{
    const o=await ask('consultation fee kitni hai aur clinic ki timing kya hai?',CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
    expect(o.responseText).toMatch(/85/);
    expect(o.responseText).toMatch(/8am|6pm|timing|hours/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('own-KB quote: listed filter + weight-limit lines surface in compound',async()=>{
    const dump=LIVE+'\n[Care] Replace the fountain filter every 4 weeks.\n[Hammock limit] Cat Window Hammock weight limit is 15 kg.';
    const f=await ask('fountain mein kitna pani ata hai aur filter kitne arse baad change karna padta hai?',dump,{companyName:'WagBreeze Australia',businessType:'pet'});
    expect(f.responseText).toMatch(/4 weeks/i);
    const h=await ask('hammock ki price aur us ka weight limit dono batao',dump,{companyName:'WagBreeze Australia',businessType:'pet'});
    expect(h.responseText).toMatch(/44\.95/); expect(h.responseText).toMatch(/15 kg/i);
  });
});
