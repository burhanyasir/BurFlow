import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nWet it, wring out the excess, and pop it on — as the water evaporates, the fabric feels cool against your dog\'s coat. How it works: Wet the vest with cool water.',
 '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
 '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
 '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
 '[Returns and exchanges] Wrong-size exchange within 30 days of delivery. You pay return postage, replacement free. Faulty or damaged: send a photo, refund or replacement. Change of mind: We do not offer change-of-mind refunds, except as required by Australian consumer law.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
 '[Embed] Embed variants are provided for HTML, React, WordPress, Shopify and Webflow.',
 '[Analytics] Analytics dashboard: conversation volume, time on page, entry pages, exit pages and top journeys.',
 '[Data] Data retention: workspace data is kept while the workspace is active and is not automatically purged on a fixed schedule. Owners can delete their whole workspace from dashboard settings.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start'].join('\n\n');
const SALON=['[Services] Haircut A$45. Colour from A$90.','[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const REST=['[Menu] Margherita pizza A$22. Pasta A$26.','[Hours] Open daily 11am to 10pm.'].join('\n');
const RE=['[Listing] 2 bedroom apartment in Richmond, rent A$520 per week.','[Inspection] Open home inspection Saturday 10am to 10:30am.','[Lease] Bond is 4 weeks rent. Lease term 12 months.'].join('\n');
const CLINIC=['[Fees] Standard consultation fee A$85.','[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const AUTO=['[Services] Full service A$249. Brake inspection A$79.','[Hours] Open Monday to Friday 8am to 5pm.'].join('\n');
const CLEAN=['[Services] Regular clean from A$120. End of lease clean from A$350.','[Area] We service inner Melbourne suburbs.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable/i;
/** Brain72 — live hunt 09:53 PKT 2026-12-22 (live 94674d1).
 * Conditional/hypothetical "agar X ho to Y?" class: the
 * consequence half was dodged (refund-timing, free-shipping
 * gibberish, change-of-mind quote, usage dump, websites
 * answer, Shopify-only, billing quote, generic decline,
 * signup dodge). The conditional consequence must be named:
 * own-KB quote when a line covers it, else specific honest
 * decline for that consequence + team/human route. Generic
 * core, fresh salon/restaurant/clinic/real-estate/auto/
 * cleaning conditional shapes. Zero invented/leak/canned. */
describe('brain72 conditional WagBreeze (live fails)',()=>{
  it('dog still hot in vest -> effectiveness/guarantee named, not refund timing',async()=>{
    const o=await W('agar mera dog vest pehen kar bhi garam rahe to refund milega kya?');
    expect(o.responseText).toMatch(/garam|thanda/i);
    expect(o.responseText).toMatch(/guarantee|garanti|effectiveness/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/faulty|damaged/i);
    expect(o.responseText).not.toMatch(/Refund kitne din/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('delivery 10+ days late -> compensation named, delivery estimate quoted',async()=>{
    const o=await W('agar delivery 10 din se zyada late ho jaye to compensation milta hai kya?');
    expect(o.responseText).toMatch(/compensation/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/7-17/);
    expect(o.responseText).not.toMatch(/Agar delivery mere paas/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gift return by friend -> who-can-return named beside change-of-mind',async()=>{
    const o=await W('agar main gift ke liye lun aur dost ko pasand na aye to wo khud return kar sakta hai?');
    expect(o.responseText).toMatch(/gift|dost/i);
    expect(o.responseText).toMatch(/change.of.mind/i);
    expect(o.responseText).toMatch(/kaun|khud return|gift receipt|receipt/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wet vest still not cooling -> guarantee named beside usage',async()=>{
    const o=await W('agar vest geela karne ke baad bhi thanda na kare to kya karun, guarantee hai koi?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/wet|geela|wring/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain72 conditional SaaS homepage (live fails)',()=>{
  it('5000 visitors/month -> visitors vs conversations mapping, Pro if 5000 chats',async()=>{
    const o=await B('agar meri website par mahine mein 5000 visitors ayen to konsa plan lena chahiye?');
    expect(o.responseText).toMatch(/visitor/i);
    expect(o.responseText).toMatch(/conversation/i);
    expect(o.responseText).toMatch(/3,000/);
    expect(o.responseText).toMatch(/Pro/);
    expect(o.responseText).toMatch(/10,000/);
    expect(o.responseText).not.toMatch(/sab se sasta/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('website not on Shopify -> non-Shopify embed affirmed from KB variants',async()=>{
    const o=await B('agar meri website Shopify par nahi hai to phir bhi widget lag sakta hai kya?');
    expect(o.responseText).toMatch(/Shopify (zaroori nahi|ke baghair|par na ho)|non-Shopify|Shopify ke ilawa/i);
    expect(o.responseText).toMatch(/HTML/);
    expect(o.responseText).toMatch(/WordPress|Webflow|React/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('customer asks at 3am -> hours claim honest, widget answering named',async()=>{
    const o=await B('agar customer raat 3 baje sawal kare to agent jawab dega ya subah tak wait karega?');
    expect(o.responseText).toMatch(/3 baje|raat/i);
    expect(o.responseText).toMatch(/24\/7|hours/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/widget/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cancel -> widget removal named, not billing quote only',async()=>{
    const o=await B('agar main cancel kar dun to widget meri site se khud hat jayega ya mujhe remove karna hoga?');
    expect(o.responseText).toMatch(/widget/i);
    expect(o.responseText).toMatch(/remove|hatana|snippet|script/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('agent has no answer -> human handoff from KB, honest on what customer sees',async()=>{
    const o=await B('agar agent ko jawab na aye kisi sawal ka to customer ko kya dikhega, human se connect hoga?');
    expect(o.responseText).toMatch(/human handoff/i);
    expect(o.responseText).toMatch(/listed nahi|not listed|confirm/i);
    expect(o.responseText).not.toMatch(/Plans, pricing ya features/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('free to paid -> data retention quoted, upgrade-chats rule honest',async()=>{
    const o=await B('agar main free plan se shuru karun aur baad mein paid lun to purani chats aur data rahega kya?');
    expect(o.responseText).toMatch(/workspace data/i);
    expect(o.responseText).toMatch(/active|kept|purge/i);
    expect(o.responseText).toMatch(/chats|data/i);
    expect(o.responseText).not.toMatch(/Start free button/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain72 guards (already sane live)',()=>{
  it('size exchange charges, fountain warranty, prorated upgrade',async()=>{
    const s=await W('agar vest ka size chota nikal aya to exchange ho jayega kya, charges kitne honge?');
    expect(s.responseText).toMatch(/30 din|30 days/i); expect(s.responseText).toMatch(/postage/i);
    const f=await W('agar fountain ki motor kharab ho jaye 2 mahine baad to warranty hai kya?');
    expect(f.responseText).toMatch(/warranty/i); expect(f.responseText).toMatch(/listed nahi|not listed/i);
    const p=await B('agar main plan upgrade karun darmiyan mahine mein to paisay prorated honge kya?');
    expect(p.responseText).toMatch(/prorat/i); expect(p.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('bulk 10 vest honest total, duplicate order cancel honest',async()=>{
    const b=await W('agar main 10 vest ek sath lun to bulk discount milega kya?');
    expect(b.responseText).toMatch(/599\.50/);
    const d=await W('agar main ghalti se 2 dafa order kar dun to ek cancel ho jayega paisay katne se pehle?');
    expect(d.responseText).toMatch(/cancel/i); expect(d.responseText).not.toMatch(CANNED);
  });
});
describe('brain72 fresh conditional shapes (generic core)',()=>{
  it('salon late arrival -> appointment consequence named honestly',async()=>{
    const o=await ask('agar main appointment par 15 minute late pahuncha to appointment cancel ho jayegi kya?',SALON,{companyName:'Glow Salon',businessType:'Salon'});
    expect(o.responseText).toMatch(/late|der/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant rain -> outdoor booking reschedule named honestly',async()=>{
    const o=await ask('agar barish ho jaye to outdoor table booking reschedule ho jayegi kya?',REST,{companyName:'Bella Restaurant',businessType:'Restaurant'});
    expect(o.responseText).toMatch(/barish|rain/i);
    expect(o.responseText).toMatch(/reschedule/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic late reports -> second consultation fee named honestly',async()=>{
    const o=await ask('agar meri reports late ayen to dobara consultation ki fee phir se lagegi kya?',CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
    expect(o.responseText).toMatch(/report/i);
    expect(o.responseText).toMatch(/fee/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('real-estate pet damage -> bond deduction named, bond quoted',async()=>{
    const o=await ask('agar mere pet se property ko damage ho jaye to bond se paisay kat jayenge kya?',RE,{companyName:'Harbour Realty',businessType:'Real estate agency'});
    expect(o.responseText).toMatch(/pet|damage/i);
    expect(o.responseText).toMatch(/bond/i);
    expect(o.responseText).toMatch(/4 weeks/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('auto same fault returns -> repeat-charge/warranty named honestly',async()=>{
    const o=await ask('agar repair ke baad wohi masla phir aa jaye to dobara charges lagenge kya?',AUTO,{companyName:'City Auto',businessType:'Auto repair'});
    expect(o.responseText).toMatch(/dobara|phir/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cleaning no-show -> reschedule/refund consequence named honestly',async()=>{
    const o=await ask('agar cleaner booked time par na aye to reschedule hoga ya paisay wapas milenge?',CLEAN,{companyName:'Sparkle Clean',businessType:'Cleaning service'});
    expect(o.responseText).toMatch(/cleaner/i);
    expect(o.responseText).toMatch(/reschedule|wapas|refund/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('own-KB quote: listed late-compensation + guarantee lines surface',async()=>{
    const dump=LIVE+'\n[Delivery promise] Late delivery compensation: orders delivered more than 10 days late receive a A$10 store credit.\n[Guarantee] Cooling guarantee: if the vest does not cool after wetting, return it within 14 days for a full refund.';
    const c=await ask('agar delivery 10 din se zyada late ho jaye to compensation milta hai kya?',dump,{companyName:'WagBreeze Australia',businessType:'pet'});
    expect(c.responseText).toMatch(/A\$10|store credit/i);
    const g=await ask('agar vest geela karne ke baad bhi thanda na kare to kya karun, guarantee hai koi?',dump,{companyName:'WagBreeze Australia',businessType:'pet'});
    expect(g.responseText).toMatch(/14 days|full refund/i);
  });
});
