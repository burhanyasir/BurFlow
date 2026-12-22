import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const AUTO=['[Services] Logbook service from A$249. Brake pads replacement A$279. Air-conditioning regas A$149. Diagnostic scan A$89.',
 '[Hours] Open Monday to Friday 8am to 5:30pm, Saturday 9am to 2pm.'].join('\n');
const AUTO_LISTED=AUTO+'\n[Warranty] All repairs include a 12 month / 20,000 km parts and labour warranty. A free courtesy car is available when booked in advance.';
const CLEAN=['[Services] Regular home clean A$45 per hour, minimum 2 hours. End of lease clean for a 2 bedroom home A$349. Carpet steam clean A$39 per room.',
 '[Hours] Bookings Monday to Saturday 8am to 6pm.'].join('\n');
const CLEAN_LISTED=CLEAN+'\n[Policy] All cleaners are police-checked and insured. Free re-clean within 72 hours if you are not happy with the clean.';
const VENUE=['[Venue] Wedding hall hire A$2,500 for the day. The hall seats up to 150 guests. Catering from A$65 per person.',
 '[Hours] Venue access from 10am to 11pm on the event day.'].join('\n');
const VENUE_LISTED=VENUE+'\n[Drinks] BYO alcohol is allowed with a corkage fee of A$8 per person. External caterers are welcome.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const AU=(m:string)=>ask(m,AUTO,{companyName:'City Auto Repairs',businessType:'Automotive'});
const CL=(m:string)=>ask(m,CLEAN,{companyName:'Sparkle Home Cleaning',businessType:'Cleaning'});
const VE=(m:string)=>ask(m,VENUE,{companyName:'Rosewood Wedding Venue',businessType:'Events'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
/** Brain85 — supervisor 18:32 PKT 2026-12-22 fresh class:
 * automotive/repair + cleaning/home-services + events/
 * wedding-venue typed shapes (+ WagBreeze/SaaS variants).
 * Reproduce-first probe on Brain84 tip 20f4630: 33 shapes,
 * ~9 pass / 11 partial / 13 fail — venue total maths WRONG
 * (50 x A$2,500 + A$65 = A$125,065 instead of hire +
 * per-person x 100 = A$9,000), 200 guests vs listed 150
 * seats dodged, BYO/corkage + music curfew + extra-work
 * approval + EV/hybrid + same cleaner + keys + dog-at-home
 * canned, listed insured/re-clean falsely claimed not
 * listed with a salon haircut label, second halves dropped
 * (diagnostic adjustment, courtesy car, external caterer,
 * deposit refundability, negotiation on logbook/regular
 * clean/hall hire/Pro), hall-hire negotiation canned in
 * English. Generic core: own-KB line quoted when it covers
 * the shape, else specific honest + team route; never an
 * outcome guarantee, never the visitor price adopted. */
describe('brain85 automotive/repair',()=>{
  it('extra work approval specific honest',async()=>{
    const o=await AU('agar extra kaam nikla to pehle mujh se poochoge ya seedha kar ke bill barha doge?');
    expect(o.responseText).toMatch(/extra/i); expect(o.responseText).toMatch(/approval/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('EV/hybrid specific honest, no invented specialist claim',async()=>{
    const o=await AU('electric ya hybrid gaari ki service karte ho kya?');
    expect(o.responseText).toMatch(/electric|hybrid/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/specialist hain|certified/i);
  });
  it('diagnostic adjustment half beside listed fee',async()=>{
    const o=await AU('diagnostic scan ke A$89 repair bill mein adjust ho jayenge kya?');
    expect(o.responseText).toMatch(/diagnostic/i); expect(o.responseText).toMatch(/89/);
    expect(o.responseText).toMatch(/adjust/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negotiable logbook beside listed 249, visitor 200 not adopted',async()=>{
    const o=await AU('logbook service A$200 mein kar do, main regular customer ban jaunga?');
    expect(o.responseText).toMatch(/negotiation/i); expect(o.responseText).toMatch(/249/);
    expect(o.responseText).not.toMatch(/A\$200 (mein|par) (kar|de) (dunga|denge|dete)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed warranty + courtesy car both halves',async()=>{
    const o=await ask('repair warranty kitni hai aur courtesy car milegi kya?',AUTO_LISTED,{companyName:'City Auto Repairs',businessType:'Automotive'});
    expect(o.responseText).toMatch(/12 month/i); expect(o.responseText).toMatch(/courtesy car/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('warranty unlisted honest, no invented months',async()=>{
    const o=await AU('repair par warranty kitni milti hai, parts aur labour dono par?');
    expect(o.responseText).toMatch(/warranty/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/12 month|20,000 km/i);
  });
});
describe('brain85 cleaning/home-services',()=>{
  it('bond-back guarantee named, never promised',async()=>{
    const o=await CL('end of lease clean par bond wapas milne ki guarantee hai kya?');
    expect(o.responseText).toMatch(/bond/i); expect(o.responseText).toMatch(/guarantee/i);
    expect(o.responseText).not.toMatch(/guarantee (hai|dete hain|milegi)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('same cleaner specific honest',async()=>{
    const o=await CL('har dafa wohi cleaner ayegi ya har baar naya banda hoga?');
    expect(o.responseText).toMatch(/cleaner/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('keys handover safety + return specific',async()=>{
    const o=await CL('ghar ki chaabi de dun to safe hai kya, chaabi wapas kaise milegi?');
    expect(o.responseText).toMatch(/chaabi/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('dog at home during clean specific',async()=>{
    const o=await CL('ghar par dog hoga cleaning ke waqt, koi masla to nahi?');
    expect(o.responseText).toMatch(/dog|pet/i); expect(o.responseText).toMatch(/clean/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('re-clean unhappy, no salon haircut label',async()=>{
    const o=await CL('safai pasand na aye to dobara free clean kar doge kya?');
    expect(o.responseText).toMatch(/dobara clean|safai/i);
    expect(o.responseText).not.toMatch(/haircut/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negotiable regular clean beside listed 45, visitor 35 not adopted',async()=>{
    const o=await CL('regular clean A$35 per hour mein kar do, weekly booking dunga?');
    expect(o.responseText).toMatch(/negotiation/i); expect(o.responseText).toMatch(/45/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed insured + re-clean quoted, not false-honest',async()=>{
    const o=await ask('cleaners insured hain kya aur safai pasand na aye to kya hoga?',CLEAN_LISTED,{companyName:'Sparkle Home Cleaning',businessType:'Cleaning'});
    expect(o.responseText).toMatch(/police-checked and insured/i);
    expect(o.responseText).toMatch(/re-clean within 72 hours/i);
    expect(o.responseText).not.toMatch(/haircut/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain85 events/wedding venue',()=>{
  it('200 guests vs listed 150 seats honest mismatch',async()=>{
    const o=await VE('hamare 200 guests ayenge, hall mein sab aa jayenge kya?');
    expect(o.responseText).toMatch(/150/); expect(o.responseText).toMatch(/200/);
    expect(o.responseText).not.toMatch(/aa jayenge|fit ho jayenge/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('venue + catering total maths 9000, never 125065',async()=>{
    const o=await VE('100 guests ke liye hall hire aur catering mila kar total kitna hoga?');
    expect(o.responseText).toMatch(/9,000/);
    expect(o.responseText).not.toMatch(/125,065/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('BYO alcohol corkage specific, no invented fee',async()=>{
    const o=await VE('apni alcohol la sakte hain kya, corkage fee kitni hai?');
    expect(o.responseText).toMatch(/alcohol|corkage/i);
    expect(o.responseText).not.toMatch(/A\$8/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('external caterer half beside catering price',async()=>{
    const o=await VE('apna bahar ka caterer la sakte hain ya aap ki catering lazmi hai?');
    expect(o.responseText).toMatch(/caterer/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('music curfew specific honest',async()=>{
    const o=await VE('music raat kitne baje tak chala sakte hain, noise curfew hai kya?');
    expect(o.responseText).toMatch(/music|curfew/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('setup access listed hours quoted',async()=>{
    const o=await VE('setup ke liye kitne ghante pehle aa sakte hain, extra charge lagega kya?');
    expect(o.responseText).toMatch(/setup/i); expect(o.responseText).toMatch(/10am to 11pm/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit hold refundability specific, no invented amount',async()=>{
    const o=await VE('date hold karne ke liye deposit kitna hai aur refundable hai kya?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negotiable hall hire beside listed 2500, visitor 2000 not adopted',async()=>{
    const o=await VE('hall hire A$2,000 mein kar do, hum Friday ko le lenge?');
    expect(o.responseText).toMatch(/negotiation/i); expect(o.responseText).toMatch(/2,500/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed BYO + external caterer both quoted',async()=>{
    const o=await ask('apni alcohol la sakte hain kya aur bahar ka caterer chalega?',VENUE_LISTED,{companyName:'Rosewood Wedding Venue',businessType:'Events'});
    expect(o.responseText).toMatch(/corkage fee of A\$8/i);
    expect(o.responseText).toMatch(/external caterers are welcome/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain85 pre-existing brain58/59 fails',()=>{
  it('3bed end-of-lease mismatch, 2bed 349 never multiplied',async()=>{
    const o=await CL('3 bedroom end of lease cleaning kitne ki');
    expect(o.responseText).toMatch(/listed nahi/i); expect(o.responseText).toMatch(/349/);
    expect(o.responseText).not.toMatch(/1,047/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('inspection time listed Saturday 11am quoted',async()=>{
    const o=await ask('ghar dekhne kab aa sakte hain inspection time',
      '[Inspections] Open home inspections are Saturday 11am to 11:30am. Private inspections by appointment.',
      {companyName:'Harbour Realty',businessType:'Real estate agency'});
    expect(o.responseText).toMatch(/11am/); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain85 wagbreeze/saas variants',()=>{
  it('Wag same-day dispatch guarantee honest beside listed window',async()=>{
    const o=await W('order aaj karun to aaj hi dispatch ho jayega kya, guarantee hai?');
    expect(o.responseText).toMatch(/guarantee/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/aaj hi dispatch (ho jayega|kar denge)/i);
  });
  it('Wag negotiable vest beside listed 59.95',async()=>{
    const o=await W('cooling vest A$45 mein de do, do le lunga?');
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS uptime SLA no invented percentage promise',async()=>{
    const o=await B('uptime guarantee hai kya, SLA kitna hai 99.9% ?');
    expect(o.responseText).toMatch(/sla|uptime/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/99\.9% (guarantee|uptime hai)/i);
  });
  it('SaaS setup + migration listed no-setup-fee, no demo dodge',async()=>{
    const o=await B('setup aur data migration aap karenge ya hum, extra charge hai kya?');
    expect(o.responseText).toMatch(/setup/i); expect(o.responseText).toMatch(/migration/i);
    expect(o.responseText).toMatch(/no setup fee/i);
    expect(o.responseText).not.toMatch(/demo book kar dun/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS negotiable Pro beside listed 49, visitor 35 not adopted',async()=>{
    const o=await B('Pro plan $35 mein kar do, hum annual le lenge?');
    expect(o.responseText).toMatch(/negotiation/i); expect(o.responseText).toMatch(/\$49/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
