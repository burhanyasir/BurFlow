import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const AUTO=['[Detailing] Car detailing A$180 per car.','[Towing] Towing A$120 per tow.',
 '[Services] Smash repair, panel beating, windscreen replacement, towing and car detailing.','[Hours] Workshop open Monday to Friday 8am to 5pm.'].join('\n');
const AUTO_LISTED=AUTO+'\n[Repair terms] Your insurance excess is payable when you collect the car. We send the repair quote to your insurer for approval before starting work. A courtesy car is available while your car is being repaired. Repair time depends on parts availability and damage. We use genuine parts where your insurer approves them. Aftermarket parts are used only with your approval. We guarantee our paint match on smash repairs. Smash repairs carry a lifetime warranty on workmanship. ADAS camera calibration is done after windscreen replacement. Small windscreen chips can often be repaired without replacing the glass. Windscreen replacement is available for most makes and models. Our tow trucks cover the metro area and surrounds. After-hours towing is available every night. A per kilometre charge applies beyond the included towing distance. Ceramic coating is available as a detailing package add-on. Interior detailing covers seats, carpets and trims. Interior detailing includes pet hair removal from seats and carpets. Hand car wash is available while you wait. Detailing packages include wash, polish and interior clean.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const AU=(m:string)=>ask(m,AUTO,{companyName:'Metro Smash and Detailing',businessType:'Smash repair'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain100 — 2026-12-23 03:53 PKT fresh class:
 * automotive smash repair/panel beating + windscreen
 * replacement + towing + car detailing/wash (smash
 * repair/panel beat/windscreen/tow truck/car wash/
 * detailing/ceramic/chip terms advanced-sales mein
 * 0 hits Brain99 tip par; brain85/89 auto courtesy
 * car + OEM/aftermarket, brain95 trades pehle se
 * hain). Generic core: own-KB line quoted jab listed,
 * warna specific honest + team route; invented
 * price/guarantee/timeframe/excess kabhi nahi. */
describe('brain100 smash windscreen',()=>{
  it('insurance excess + insurer quote approval compound, no invented excess',async()=>{
    const o=await AU('smash repair ke liye insurance claim karun to excess kitna dena padega, aur quote pehle insurer se approve hoga kya?');
    expect(o.responseText).toMatch(/excess/i);
    expect(o.responseText).toMatch(/insurer|approval|approve/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/excess[^.]{0,30}A?\$\d/i);
  });
  it('courtesy car + repair timeframe compound, no invented days',async()=>{
    const o=await AU('panel beating ke dauran courtesy car milti hai kya, aur repair mein kitne din lagenge?');
    expect(o.responseText).toMatch(/courtesy car/i);
    expect(o.responseText).toMatch(/repair/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/repair[^.]{0,30}\d+\s*(din|days)/i);
  });
  it('genuine vs aftermarket parts compound, no invented rule',async()=>{
    const o=await AU('genuine parts lagte hain ya aftermarket parts bhi use hote hain smash repair mein?');
    expect(o.responseText).toMatch(/genuine/i);
    expect(o.responseText).toMatch(/aftermarket/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('paint match guarantee honest, no invented promise',async()=>{
    const o=await AU('paint match ki guarantee milti hai kya, rang bilkul same aane ki guarantee hai kya?');
    expect(o.responseText).toMatch(/paint/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/paint match (zaroor|pakka|bilkul) (hoga|milega)/i);
  });
  it('lifetime warranty honest, no invented warranty',async()=>{
    const o=await AU('smash repair par lifetime warranty milti hai kya workmanship par?');
    expect(o.responseText).toMatch(/lifetime|warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('windscreen ADAS calibration, no invented service',async()=>{
    const o=await AU('windscreen replace karne ke baad ADAS camera calibration bhi hota hai kya?');
    expect(o.responseText).toMatch(/ADAS|calibration/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('chip repair vs windscreen replace compound',async()=>{
    const o=await AU('windscreen par chhota chip hai, chip repair ho sakta hai ya poora windscreen badalna padega?');
    expect(o.responseText).toMatch(/chip/i);
    expect(o.responseText).toMatch(/windscreen/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed smash excess insurer courtesy timeframe genuine aftermarket paint warranty ADAS chip quoted',async()=>{
    const o=await ask('insurance excess, insurer approval, courtesy car, repair timeframe, genuine parts, aftermarket parts, paint match guarantee, lifetime warranty, ADAS calibration aur chip repair sab bata dein?',AUTO_LISTED,{companyName:'Metro Smash and Detailing',businessType:'Smash repair'});
    expect(o.responseText).toMatch(/excess/i);
    expect(o.responseText).toMatch(/courtesy car/i);
    expect(o.responseText).toMatch(/genuine/i);
    expect(o.responseText).toMatch(/ADAS/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain100 tow detailing',()=>{
  it('tow distance + after-hours towing compound, no invented distance',async()=>{
    const o=await AU('tow truck kitni door tak aata hai, aur after-hours towing bhi hoti hai kya?');
    expect(o.responseText).toMatch(/tow/i);
    expect(o.responseText).toMatch(/after-hours/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/tow[^.]{0,30}\d+\s*(km|kilometre)/i);
  });
  it('detailing ceramic coating + interior detailing compound',async()=>{
    const o=await AU('car detailing packages mein ceramic coating shamil hai kya, aur interior detailing alag hai kya?');
    expect(o.responseText).toMatch(/ceramic/i);
    expect(o.responseText).toMatch(/interior/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('interior detailing pet hair compound',async()=>{
    const o=await AU('interior detailing mein pet hair saaf ho jata hai kya, dog ke baal nikal jayenge kya?');
    expect(o.responseText).toMatch(/pet hair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('car wash hand wash + detailing compound',async()=>{
    const o=await AU('car wash aur detailing dono hota hai kya, hand wash milta hai kya?');
    expect(o.responseText).toMatch(/car wash|hand wash/i);
    expect(o.responseText).toMatch(/detailing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed tow after-hours per-km ceramic interior pet-hair hand-wash packages quoted',async()=>{
    const o=await ask('tow truck distance, after-hours towing, per km charge, ceramic coating, interior detailing, pet hair, hand car wash aur detailing packages sab bata dein?',AUTO_LISTED,{companyName:'Metro Smash and Detailing',businessType:'Smash repair'});
    expect(o.responseText).toMatch(/tow/i);
    expect(o.responseText).toMatch(/ceramic/i);
    expect(o.responseText).toMatch(/pet hair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain100 wagbreeze saas variants',()=>{
  it('vest exchange + smash repair compound on wagbreeze',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur smash repair bhi karte hain kya aap?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/smash/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('smash excess insurer capability on saas, no pricing dump',async()=>{
    const o=await B('smash repair shop ke liye BurFlow insurance excess aur insurer approval sawal handle karega kya, excess invent kiye baghair?');
    expect(o.responseText).toMatch(/excess/i);
    expect(o.responseText).toMatch(/insurer/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('panel courtesy timeframe capability on saas, no pricing dump',async()=>{
    const o=await B('panel beating business ke liye courtesy car aur repair timeframe sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/courtesy car/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('windscreen ADAS capability on saas, no pricing dump',async()=>{
    const o=await B('windscreen replacement company ke liye ADAS calibration sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/ADAS|calibration/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('paint match guarantee honest on saas',async()=>{
    const o=await B('paint match guarantee mangne wale visitor ko widget guarantee dega kya?');
    expect(o.responseText).toMatch(/paint/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('lifetime warranty capability on saas, no invented warranty',async()=>{
    const o=await B('lifetime warranty ke sawal widget bata sakta hai kya, warranty invent kiye baghair?');
    expect(o.responseText).toMatch(/lifetime|warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('towing after-hours distance capability on saas, no pricing dump',async()=>{
    const o=await B('towing company ke liye after-hours tow aur distance sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/tow/i);
    expect(o.responseText).toMatch(/after-hours/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('multi-business smash detailing separate knowledge on saas',async()=>{
    const o=await B('smash repair shop aur car detailing dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('detailing ceramic capability on saas, no pricing dump',async()=>{
    const o=await B('car detailing business ke liye ceramic coating package sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/ceramic/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('chip repair windscreen capability on saas, no pricing dump',async()=>{
    const o=await B('chip repair ya windscreen replace ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/chip/i);
    expect(o.responseText).toMatch(/windscreen/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('genuine aftermarket capability on saas, no invented rule',async()=>{
    const o=await B('genuine ya aftermarket parts ka sawal widget bata sakta hai kya, parts rule invent kiye baghair?');
    expect(o.responseText).toMatch(/genuine/i);
    expect(o.responseText).toMatch(/aftermarket/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain100 maths',()=>{
  it('visitor-premise detailing per car x cars total + ceramic honest on saas',async()=>{
    const o=await B('agar car detailing $180 per car ho aur 2 cars hon to total kitna hoga, aur ceramic coating us me shamil hai kya?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).toMatch(/ceramic/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('visitor-premise tow per tow x tows total + per km honest on saas',async()=>{
    const o=await B('agar tow $120 per tow ho aur 3 tows chahiye hon to total kitna hoga, aur per km charge us me shamil hai kya?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).toMatch(/per km|per kilometre/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('listed detailing per car x cars total',async()=>{
    const o=await AU('car detailing 2 cars ke liye ho to total kitna hoga?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed towing per tow x tows total',async()=>{
    const o=await AU('towing 3 tows ke liye ho to total kitna hoga?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated ceramic guard visitor detailing maths only total',async()=>{
    const o=await W('agar car detailing $180 per car ho aur 2 cars hon to total kitna hoga, ceramic coating nahi chahiye?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(/ceramic[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated per km guard visitor tow maths only total',async()=>{
    const o=await B('agar tow $120 per tow ho aur 3 tows chahiye hon to total kitna hoga, per km charge nahi chahiye?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(/per km[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
