import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const SALON=['[Haircut] Ladies haircut and blow dry is A$65 for a 60 minute appointment. Mens haircut is A$45.','[Colour] Balayage colour service is A$180. Full head foils are A$160.','[Facial] Signature facial is A$90 for 60 minutes.','[Nails] Manicure is A$35. Pedicure is A$50.','[Hours] Open Tuesday to Saturday, 9am to 7pm. Closed Sunday and Monday.','[Booking] Book online or call the salon. Walk-ins welcome on weekdays. Bridal packages are quoted after a consultation.'].join('\n');
const REAL=['[Rental Parramatta] 3 bedroom house for rent in Parramatta at A$850 per week, available now.','[Rental Chatswood] 2 bedroom apartment for rent in Chatswood at A$620 per week, available 5 January.','[For Sale Epping] 4 bedroom house for sale in Epping, guide price A$1,250,000.','[Inspections] Open home inspections are Saturday 11am to 11:30am. Private inspections by appointment.','[Bond] Rental bond is 4 weeks rent. Applications need photo ID and two recent payslips.','[Hours] Office open Monday to Friday 9am to 5:30pm, Saturday 9am to 1pm.'].join('\n');
const GYM=['[Membership] Gym membership is A$19 per week with a A$49 joining fee. No lock-in contract.','[Personal Training] Personal training is A$60 per session.','[Classes] Yoga classes run Monday and Wednesday at 6pm. Spin classes run Tuesday and Thursday at 6:30am.','[Hours] Open every day 5am to 10pm, including public holidays.','[Trial] A free 3-day trial pass is available for new members.','[Freeze] Membership can be frozen for up to 8 weeks per year. Cancellation needs 30 days notice.'].join('\n');
const VET=['[Consult] Vet consultation is A$85 for a 20 minute appointment.','[Vaccination] Dog vaccination is A$95. Cat vaccination is A$85.','[Desexing] Dog desexing from A$380. Cat desexing from A$260.','[Hours] Open Monday to Saturday 8am to 6pm. Closed Sundays.','[Emergency] After-hours emergency care is available by phone referral.','[Boarding] Dog boarding is A$55 per night including food.'].join('\n');
const PLUMB=['[Callout] Plumber callout fee is A$99, waived if you proceed with the repair.','[Blocked Drain] Blocked drain clearing from A$220.','[Hot Water] Hot water system replacement from A$1,450 including installation.','[Hours] Open Monday to Friday 7am to 5pm. Emergency plumbing available 24/7.','[Warranty] All work includes a 12 month workmanship warranty.','[Quotes] Free quotes for bathroom renovations.'].join('\n');
const CLEAN=['[Regular Clean] Regular house cleaning is A$45 per hour, minimum 2 hours.','[End of Lease] End of lease cleaning for a 2 bedroom home is A$349.','[Carpet] Carpet steam cleaning is A$39 per room.','[Hours] Cleaning available Monday to Saturday 8am to 6pm.','[Products] We bring all cleaning products and equipment. Eco products available on request.','[Booking] Book online. Same-day cleaning subject to availability.'].join('\n');
function ask(message:string,opts:any={}){const dump=opts.dump;const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:opts.turns??[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:opts.profile} as any) as Promise<any>;}
const T=(pairs:[string,string][])=>pairs.map(([message,response])=>({message,response,polarity:0,frustration:0,urgency:0,timestamp:Date.now()}));

const S=(m:string)=>ask(m,{dump:SALON,profile:{companyName:'Glow Studio',businessType:'Hair salon and spa'}});
const RE=(m:string)=>ask(m,{dump:REAL,profile:{companyName:'Harbour Realty',businessType:'Real estate agency'}});
const G=(m:string)=>ask(m,{dump:GYM,profile:{companyName:'Pulse Fitness',businessType:'Gym and fitness'}});
const V=(m:string)=>ask(m,{dump:VET,profile:{companyName:'Paws Vet',businessType:'Veterinary clinic'}});
const P=(m:string)=>ask(m,{dump:PLUMB,profile:{companyName:'FlowFix Plumbing',businessType:'Plumbing service'}});
const CL=(m:string)=>ask(m,{dump:CLEAN,profile:{companyName:'Sparkle Clean',businessType:'House cleaning service'}});
const CANNED59=/don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
/** Brain59 — supervisor 00:32 PKT 2026-12-22: Brain58 partials
 * (gym monthly conversion, salon ladies duration, suburb-less
 * bond) + fresh vet/plumber/cleaning verticals. 28 shapes probed
 * reproduce-first; fails fixed below, guards must stay. */
describe('brain59 partials',()=>{
  it('gym monthly RU: 82.33 labelled calc + joining fee',async()=>{
    const o=await G('mahine ka kitna bane ga membership ka');
    expect(o.responseText).toMatch(/82\.33/); expect(o.responseText).toMatch(/19/);
    expect(o.responseText).not.toMatch(CANNED59);
  });
  it('gym monthly EN: 82.33',async()=>{
    const o=await G('how much is membership per month');
    expect(o.responseText).toMatch(/82\.33/);
  });
  it('gym yearly + joining: 988 / 1037',async()=>{
    const o=await G('saal ka total kitna hoga membership ka joining fee ke saath');
    expect(o.responseText).toMatch(/988/); expect(o.responseText).toMatch(/1037/);
  });
  it('gym multi-turn monthly: 82.33',async()=>{
    const o=await ask('usi ka mahine ka kitna bane ga',{dump:GYM,profile:{companyName:'Pulse Fitness',businessType:'Gym and fitness'},turns:T([['membership kitne ki hai','Membership A$19 per week hai.']])});
    expect(o.responseText).toMatch(/82\.33/);
  });
  it('ladies duration: ladies 60min 65, not mens',async()=>{
    const o=await S('ladies haircut kitni der lagti hai');
    expect(o.responseText).toMatch(/Ladies/); expect(o.responseText).toMatch(/60/);
    expect(o.responseText).toMatch(/65/); expect(o.responseText).not.toMatch(/Mens haircut ke time/);
  });
  it('ladies duration EN',async()=>{
    const o=await S('how long does a ladies haircut take');
    expect(o.responseText).toMatch(/Ladies/); expect(o.responseText).toMatch(/60/);
  });
  it('mens duration: honest not listed, no ladies minutes as mens',async()=>{
    const o=await S('mens haircut kitni der ka hota hai');
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/45/);
  });
  it('suburb-less bond: both amounts, asks which, no dup rows',async()=>{
    const o=await RE('bond kitna hoga rent wale ghar ka');
    expect(o.responseText).toMatch(/3,?400/); expect(o.responseText).toMatch(/2,?480/);
    expect(o.responseText.match(/Parramatta/g)?.length).toBe(1);
  });
  it('suburb-less bond EN',async()=>{
    const o=await RE('how much is the bond');
    expect(o.responseText).toMatch(/3,?400/); expect(o.responseText).toMatch(/2,?480/);
  });
});
describe('brain59 vet',()=>{
  it('boarding 3 nights total 165',async()=>{
    const o=await V('teen raat dog boarding ka total kitna hoga');
    expect(o.responseText).toMatch(/165/); expect(o.responseText).not.toMatch(CANNED59);
  });
  it('microchip unlisted specific, no invented fee',async()=>{
    const o=await V('microchip lagwana hai kitne ka');
    expect(o.responseText).toMatch(/microchip/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/\$\s?\d/);
  });
  it('dono sasta desexing: cat 260 vs dog 380',async()=>{
    const o=await V('dono mein sasta konsa hai desexing mein');
    expect(o.responseText).toMatch(/Cat desexing/); expect(o.responseText).toMatch(/260/);
    expect(o.responseText).toMatch(/380/);
  });
});
describe('brain59 plumber',()=>{
  it('callout waived quoted',async()=>{
    const o=await P('callout fee repair karwaun to bhi lagegi kya');
    expect(o.responseText).toMatch(/99/); expect(o.responseText).toMatch(/waived/i);
  });
  it('naali band: blocked drain from 220',async()=>{
    const o=await P('naali band ho gayi hai kholne ke kitne paise');
    expect(o.responseText).toMatch(/220/); expect(o.responseText).not.toMatch(CANNED59);
  });
  it('raat pipe phat: emergency 24/7 listed',async()=>{
    const o=await P('raat ko pipe phat jaye to aa sakte hain');
    expect(o.responseText).toMatch(/24\/7/);
  });
  it('gas fitting unlisted specific',async()=>{
    const o=await P('gas fitting bhi karte hain kya');
    expect(o.responseText).toMatch(/gas fitting/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('hot water badalna: from 1,450 quoted',async()=>{
    const o=await P('hot water system badalna hai total kitna');
    expect(o.responseText).toMatch(/1,450/);
  });
});
describe('brain59 cleaning',()=>{
  it('3 hours total 135, no viewing leak',async()=>{
    const o=await CL('teen ghante ki safai ka total kitna hoga');
    expect(o.responseText).toMatch(/135/);
    expect(o.responseText).not.toMatch(/viewing|listings/i);
  });
  it('ek ghanta: minimum 2 hours honest',async()=>{
    const o=await CL('ek ghanta cleaning ho sakti hai kya');
    expect(o.responseText).toMatch(/minimum 2/); expect(o.responseText).toMatch(/45/);
  });
  it('carpet 3 rooms total 117, no viewing capture',async()=>{
    const o=await CL('teen kamron ka carpet saaf karwana hai total');
    expect(o.responseText).toMatch(/117/);
    expect(o.responseText).not.toMatch(/viewing/i);
  });
  it('products: we bring listed',async()=>{
    const o=await CL('safai ka saaman aap laate hain ya hamein dena hoga');
    expect(o.responseText).toMatch(/bring all/i);
  });
  it('oven cleaning unlisted specific',async()=>{
    const o=await CL('oven cleaning bhi hoti hai kitne ki');
    expect(o.responseText).toMatch(/oven/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('3bed end-of-lease: mismatch honest, 2bed 349 not applied',async()=>{
    const o=await CL('3 bedroom end of lease cleaning kitne ki');
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/349/);
  });
});
describe('brain59 guards (already honest, must stay)',()=>{
  it('vet vaccine dog 95 / ambiguous both / sunday closed-ish',async()=>{
    expect((await V('kutte ki vaccination kitne ki hai')).responseText).toMatch(/95/);
    const amb=await V('vaccination kitne ki hai');
    expect(amb.responseText).toMatch(/95/); expect(amb.responseText).toMatch(/85/);
    expect((await V('Sunday ko vet khula hota hai')).responseText).toMatch(/8am to 6pm/);
  });
  it('cross-leak: vet/plumber/cleaning no foreign price',async()=>{
    expect((await V('haircut kitne ka hai')).responseText).not.toMatch(/\b65\b/);
    expect((await P('dog boarding kitne ki hai')).responseText).not.toMatch(/\b55\b/);
    expect((await CL('membership kitne ki hai')).responseText).not.toMatch(/\b19\b/);
  });
  it('known rates still work',async()=>{
    expect((await G('membership kitne ki hai')).responseText).toMatch(/19/);
    expect((await S('manicure kitne ki hai')).responseText).toMatch(/35/);
    expect((await RE('Parramatta wale ghar ka bond kitna hoga')).responseText).toMatch(/3,?400/);
  });
});
