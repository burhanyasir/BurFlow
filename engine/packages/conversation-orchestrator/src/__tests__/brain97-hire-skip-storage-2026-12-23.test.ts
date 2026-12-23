import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const HIRE=['[Equipment hire] Mini excavator hire A$250 per day.',
 '[Services] Equipment hire and machinery rental.','[Hours] Open Monday to Saturday 7am to 5pm.'].join('\n');
const HIRE_LISTED=HIRE+'\n[Hire terms] No licence is required for the mini excavator. An operator is available with the excavator. Delivery and pickup are available for equipment hire. A damage waiver is available on equipment hire. The hire bond is A$500. Weekend hire is returned on Monday morning. Equipment is returned with a full fuel tank.';
const SKIP=['[Skip bins] Skip bin hire A$180 per bin.',
 '[Services] Skip bin hire for household and building waste.','[Hours] Open Monday to Friday 7am to 5pm.'].join('\n');
const SKIP_LISTED=SKIP+'\n[Skip terms] A council permit is required for a skip bin on the street. The skip bin hire period is 7 days. Asbestos is not accepted in skip bins. Tyres are not accepted in skip bins. The skip bin weight limit is 2 tonnes. Overfilled skip bins cannot be collected. Soil and concrete must go in a separate bin.';
const STORE=['[Self storage] Storage units from A$120 per month.',
 '[Services] Self-storage units in several sizes.','[Hours] Office open Monday to Saturday 9am to 5pm.'].join('\n');
const STORE_LISTED=STORE+'\n[Storage terms] Storage access is available 24 hours. Customers supply their own lock for the storage unit. Storage insurance is available for stored goods. Late payment may lock the storage unit. Storage notice period is 14 days. The storage bond is refunded after the unit is emptied.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const HI=(m:string)=>ask(m,HIRE,{companyName:'Aussie Equipment Hire',businessType:'Equipment hire'});
const SK=(m:string)=>ask(m,SKIP,{companyName:'QuickSkip Bins',businessType:'Skip bin hire'});
const ST=(m:string)=>ask(m,STORE,{companyName:'SafeStore Storage',businessType:'Self storage'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain97 — 2026-12-23 01:53 PKT fresh class: equipment
 * hire + skip bin + self-storage (brain85 auto/cleaning/
 * events, brain88 childcare/pet/trades, brain92 cleaning/
 * removalist/events, brain95 trades, brain96 home
 * improvement pehle se hain; skip bin/excavator/storage/
 * damage waiver terms advanced-sales mein 0 hits). Generic
 * core: own-KB line quoted jab listed, warna specific
 * honest + team route; invented licence rule/permit rule/
 * bond amount/weight limit/access hours/guarantee kabhi
 * nahi; maths sahi. */
describe('brain97 equipment hire',()=>{
  it('excavator licence + operator compound, no invented licence rule',async()=>{
    const o=await HI('mini excavator hire karne ke liye licence chahiye hota hai kya, aur operator ke saath bhi milta hai kya?');
    expect(o.responseText).toMatch(/licence/i);
    expect(o.responseText).toMatch(/operator/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/licence (chahiye|nahi chahiye|required|not required)/i);
  });
  it('hire delivery + pickup included or separate compound',async()=>{
    const o=await HI('excavator hire mein delivery aur pickup shamil hota hai kya, ya alag charge lagta hai?');
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).toMatch(/pickup/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('damage waiver cover + bond amount compound, no invented bond',async()=>{
    const o=await HI('equipment hire par damage waiver lene se damage ka kharcha cover ho jata hai kya, aur bond kitna lagta hai?');
    expect(o.responseText).toMatch(/damage waiver/i);
    expect(o.responseText).toMatch(/bond/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/bond[^.]{0,30}A?\$\d/i);
  });
  it('weekend hire Monday return + fuel refill compound',async()=>{
    const o=await HI('weekend par excavator hire karun to Monday subah wapas karna hota hai kya, aur fuel bhar kar wapas karna padta hai kya?');
    expect(o.responseText).toMatch(/weekend|monday/i);
    expect(o.responseText).toMatch(/fuel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed hire licence operator delivery waiver bond weekend fuel quoted',async()=>{
    const o=await ask('mini excavator licence, operator, delivery pickup, damage waiver, bond, weekend hire Monday return aur fuel wapas sab bata dein?',HIRE_LISTED,{companyName:'Aussie Equipment Hire',businessType:'Equipment hire'});
    expect(o.responseText).toMatch(/licence/i);
    expect(o.responseText).toMatch(/operator/i);
    expect(o.responseText).toMatch(/damage waiver/i);
    expect(o.responseText).toMatch(/A\$500/);
    expect(o.responseText).toMatch(/fuel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain97 skip bin',()=>{
  it('skip bin council permit + hire days compound, no invented permit rule',async()=>{
    const o=await SK('skip bin driveway par rakhna hai, council permit ki zaroorat padti hai kya aur bin kitne din rakh sakte hain?');
    expect(o.responseText).toMatch(/council permit/i);
    expect(o.responseText).toMatch(/skip bin/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/permit (chahiye|nahi chahiye|required|not required)/i);
  });
  it('asbestos tyres + weight limit extra charge compound, no invented limit',async()=>{
    const o=await SK('skip bin mein asbestos ya tyres daal sakte hain kya, aur weight limit se zyada ho jaye to extra charge lagta hai kya?');
    expect(o.responseText).toMatch(/asbestos/i);
    expect(o.responseText).toMatch(/tyres/i);
    expect(o.responseText).toMatch(/weight limit/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/weight limit[^.]{0,30}\d+\s*(tonnes?|kg)/i);
  });
  it('overfill driver collection + soil concrete separate bin compound',async()=>{
    const o=await SK('skip bin overfill kar dein to driver le jayega kya, aur mitti aur concrete alag bin mein daalna padta hai kya?');
    expect(o.responseText).toMatch(/overfill/i);
    expect(o.responseText).toMatch(/concrete/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed skip permit period asbestos tyres weight overfill soil quoted',async()=>{
    const o=await ask('skip bin council permit, hire period, asbestos, tyres, weight limit, overfilled bin aur soil concrete separate bin sab bata dein?',SKIP_LISTED,{companyName:'QuickSkip Bins',businessType:'Skip bin hire'});
    expect(o.responseText).toMatch(/council permit/i);
    expect(o.responseText).toMatch(/7 days/i);
    expect(o.responseText).toMatch(/asbestos/i);
    expect(o.responseText).toMatch(/2 tonnes/i);
    expect(o.responseText).toMatch(/overfilled/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain97 self storage',()=>{
  it('24 hour access + own lock compound, no invented access',async()=>{
    const o=await ST('self-storage unit mein 24 ghante access milta hai kya, aur apna lock lagana padta hai ya lock milta hai?');
    expect(o.responseText).toMatch(/access/i);
    expect(o.responseText).toMatch(/lock/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/24 (ghante|hours) access (milta|available|hai)/i);
  });
  it('storage insurance + late payment unit lock compound',async()=>{
    const o=await ST('storage unit ka insurance shamil hota hai kya, aur payment late ho jaye to unit lock kar dete hain kya?');
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/late payment|payment late/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('storage notice period + bond refund compound, no invented days',async()=>{
    const o=await ST('storage unit chorna ho to kitne din pehle notice dena padta hai, aur bond wapas milta hai kya?');
    expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).toMatch(/bond/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/notice[^.]{0,30}\d+\s*(din|days)/i);
  });
  it('listed storage access lock insurance late notice bond quoted',async()=>{
    const o=await ask('storage 24 hours access, apna lock, insurance, late payment lock, notice period aur bond wapas sab bata dein?',STORE_LISTED,{companyName:'SafeStore Storage',businessType:'Self storage'});
    expect(o.responseText).toMatch(/24 hours/i);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/14 days/i);
    expect(o.responseText).toMatch(/bond/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('storage unit size choose help, no invented size',async()=>{
    const o=await B('storage unit size choose karne mein widget madad karega kya, size invent kiye baghair?');
    expect(o.responseText).toMatch(/unit size|storage unit/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(/\d+\s*(x|×)\s*\d+\s*(m|metres?|feet)/i);
  });
});
describe('brain97 wagbreeze saas variants',()=>{
  it('vest exchange + skip bin hire compound on wagbreeze',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur skip bin hire bhi karte hain kya aap?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/skip bin/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hire licence operator capability on saas, no pricing dump',async()=>{
    const o=await B('equipment hire company ke liye BurFlow licence aur operator sawal handle karega kya, licence rule invent kiye baghair?');
    expect(o.responseText).toMatch(/licence/i);
    expect(o.responseText).toMatch(/operator/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('skip asbestos weight capability on saas, no pricing dump',async()=>{
    const o=await B('skip bin business ki website par asbestos aur weight limit sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/asbestos/i);
    expect(o.responseText).toMatch(/weight limit/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('storage access insurance capability on saas, no pricing dump',async()=>{
    const o=await B('self-storage company ke liye 24 ghante access aur insurance sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/access/i);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('damage waiver guarantee honest on saas, no invented cover',async()=>{
    const o=await B('damage waiver se sab damage cover hone ki guarantee mangne wale visitor ko widget kya jawab dega, guarantee dega kya?');
    expect(o.responseText).toMatch(/damage waiver/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('council permit capability on saas, no invented rule',async()=>{
    const o=await B('council permit ke sawal widget bata sakta hai kya, permit rule invent kiye baghair?');
    expect(o.responseText).toMatch(/council permit/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('storage late payment lock capability on saas, no pricing dump',async()=>{
    const o=await B('storage payment late hone par unit lock hone ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/late|lock/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('multi-business equipment skip separate knowledge on saas',async()=>{
    const o=await B('equipment hire aur skip bin dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('weekend hire fuel capability on saas, no pricing dump',async()=>{
    const o=await B('weekend hire rate aur fuel return ke sawal widget handle karega kya hire company ke liye?');
    expect(o.responseText).toMatch(/weekend/i);
    expect(o.responseText).toMatch(/fuel/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('bond refund guarantee honest on saas',async()=>{
    const o=await B('bond wapas milne ki guarantee mangne wale ko widget guarantee dega kya?');
    expect(o.responseText).toMatch(/bond/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('overfilled skip capability on saas, no pricing dump',async()=>{
    const o=await B('overfilled skip bin driver le jayega kya, ye sawal widget bata sakta hai kya?');
    expect(o.responseText).toMatch(/overfill/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain97 maths',()=>{
  it('visitor-premise excavator per day x days total + delivery honest',async()=>{
    const o=await W('agar excavator hire $250 per day ho aur 3 din ke liye loon to total kitna hoga, aur delivery us me shamil hai kya?');
    expect(o.responseText).toMatch(/750/);
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise skip per bin x bins total + weight honest on saas',async()=>{
    const o=await B('agar skip bin $180 per bin ho aur 2 bin chahiye hon to total kitna hoga, aur weight limit us me shamil hai kya?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).toMatch(/weight limit/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('listed excavator per day x days total',async()=>{
    const o=await HI('mini excavator 4 din ke liye hire karun to total kitna hoga?');
    expect(o.responseText).toMatch(/1000|1,000/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed skip per bin x bins total',async()=>{
    const o=await SK('3 skip bin chahiye hon to total kitna hoga?');
    expect(o.responseText).toMatch(/540/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated delivery guard visitor maths only total',async()=>{
    const o=await W('agar excavator hire $250 per day ho aur 3 din ke liye loon to total kitna hoga, delivery nahi chahiye?');
    expect(o.responseText).toMatch(/750/);
    expect(o.responseText).not.toMatch(/delivery[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
