import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CHILD=['[Fees] Long day care A$145 per day.','[Weekly fees] Childcare fees A$400 per week.',
 '[Services] Childcare and early learning for children.','[Hours] Centre open Monday to Friday 7am to 6pm.'].join('\n');
const CHILD_LISTED=CHILD+'\n[Childcare services] Children can enrol from 6 weeks of age. Babies and toddlers rooms are available. Sibling discounts are shown on our fees page. We are CCS approved and subsidy eligibility depends on your circumstances. Long day care hours are shown on our centre page. A kindergarten program runs each week. A preschool program runs each week. Vacation care is available in school holidays. Before and after school care is available. Our educators are qualified. Educators hold a working with children check. We never guarantee how quickly a child will settle. Centre tours can be booked each week. Settling-in orientation days are available. Casual days are available for enrolled children. A minimum of 2 days per week applies. All meals and nappies are included. Sick children must stay home under our exclusion policy. An immunisation record is required for enrolment. Waitlist places are offered as spots become available.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,CHILD,{companyName:'Sunshine Early Learning',businessType:'Childcare'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain114 — 2026-12-23 13:53 PKT: childcare/daycare/
 * kindergarten/preschool residual (Brain88 pehle se CCS/
 * waitlist/ratio/meals/nappies/sick/orientation/
 * immunisation/sibling/casual/school-readiness cover
 * karta hai — grep non-test hits Brain88 mein mile, fresh
 * class NAHI; gaps starting age/enrolment, fees per
 * day/week + sibling pakka, CCS eligibility/amount,
 * hours/long day care, educator qualified + WWCC,
 * settling-in, vacation care/kindy/OSHC, tour booking,
 * guarantee settle/learn, vest compound, multi-business,
 * visitor maths; pet daycare trap — dog daycare par
 * childcare shape NAHI, childcare WagBreeze dog jawab
 * mein leak NAHI; neighbours kids coding 113, swim,
 * tutoring, school generally). Generic core: own-KB line
 * quoted jab listed, warna specific honest + team route;
 * invented price/fee/subsidy/guarantee/free/timeframe/
 * age/ratio kabhi nahi. */
describe('brain114 childcare residual core',()=>{
  it('starting age + babies enrolment compound',async()=>{
    const o=await S('childcare mein bacha kis age se enrol ho sakta hai, babies bhi lete hain kya?');
    expect(o.responseText).toMatch(/age|enrol/i);
    expect(o.responseText).toMatch(/babies|baby/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fees per day + per week + sibling pakka compound',async()=>{
    const o=await S('daycare ki fees per day kitni hai, per week kitni banti hai aur sibling discount pakka milta hai kya?');
    expect(o.responseText).toMatch(/per day/i);
    expect(o.responseText).toMatch(/per week/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('CCS eligibility + amount honest, no invented amount',async()=>{
    const o=await S('CCS subsidy ke liye main eligible hun kya, kitni subsidy milegi pakka batao?');
    expect(o.responseText).toMatch(/ccs|subsidy/i);
    expect(o.responseText).toMatch(/eligib|amount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('long day care hours compound',async()=>{
    const o=await S('long day care ke hours kya hain, subah kitne baje khulta hai aur sham kitne baje band hota hai?');
    expect(o.responseText).toMatch(/hours/i);
    expect(o.responseText).not.toMatch(/hammock|christmas sale/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('kindergarten + vacation care + before after school care compound',async()=>{
    const o=await S('kindergarten program hai kya, vacation care aur before after school care bhi milti hai kya?');
    expect(o.responseText).toMatch(/kindergarten/i);
    expect(o.responseText).toMatch(/vacation care/i);
    expect(o.responseText).toMatch(/before.*after school care|after school care/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('educator qualified + WWCC compound',async()=>{
    const o=await S('educators qualified hain kya, working with children check bhi hai kya sab ke paas?');
    expect(o.responseText).toMatch(/educator/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(/moulds/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('settle guarantee honest, no timeframe promise',async()=>{
    const o=await S('bacha pehle din settle ho jayega is ki guarantee hai kya, kitne din mein seekh jayega?');
    expect(o.responseText).toMatch(/settle/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('centre tour booking compound',async()=>{
    const o=await S('childcare centre ka tour book kar sakte hain kya, pehle visit kar ke dekh sakte hain kya?');
    expect(o.responseText).toMatch(/tour/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('settling-in orientation compound',async()=>{
    const o=await S('settling-in ke liye orientation days milte hain kya, bacha ahista ahista adjust karega kya?');
    expect(o.responseText).toMatch(/settling|orientation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('preschool casual days + minimum days compound',async()=>{
    const o=await S('preschool mein casual days milte hain kya, ya minimum kitne din ana padta hai?');
    expect(o.responseText).toMatch(/casual/i);
    expect(o.responseText).toMatch(/minimum/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('meals nappies + sick child policy compound',async()=>{
    const o=await S('childcare mein meals aur nappies included hain kya, bacha bimar ho to sick child policy kya hai?');
    expect(o.responseText).toMatch(/meal/i);
    expect(o.responseText).toMatch(/sick|bimar/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('waitlist spot pakka + immunisation compound',async()=>{
    const o=await S('childcare waitlist par spot pakka milega kya, immunisation record lazmi hai kya?');
    expect(o.responseText).toMatch(/waitlist|spot/i);
    expect(o.responseText).toMatch(/immunisation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed childcare lines quoted',async()=>{
    const o=await ask('childcare enrolment age, kindergarten program, vacation care aur centre tour sab bata dein?',CHILD_LISTED,{companyName:'Sunshine Early Learning',businessType:'Childcare'});
    expect(o.responseText).toMatch(/enrol from 6 weeks|age/i);
    expect(o.responseText).toMatch(/kindergarten/i);
    expect(o.responseText).toMatch(/vacation care/i);
    expect(o.responseText).toMatch(/tour/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed CCS WWCC settling quoted',async()=>{
    const o=await ask('CCS approved hai kya, working with children check hai kya aur settling-in orientation milta hai kya?',CHILD_LISTED,{companyName:'Sunshine Early Learning',businessType:'Childcare'});
    expect(o.responseText).toMatch(/ccs/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).toMatch(/settling|orientation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain114 wagbreeze + saas variants',()=>{
  it('WagBreeze childcare age babies honest, no hammock',async()=>{
    const o=await W('childcare mein bacha kis age se enrol ho sakta hai, babies bhi lete hain kya?');
    expect(o.responseText).toMatch(/age|enrol/i);
    expect(o.responseText).toMatch(/babies|baby/i);
    expect(o.responseText).not.toMatch(/hammock/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze fees sibling honest, no shipping dump',async()=>{
    const o=await W('daycare ki fees per day kitni hai, per week kitni banti hai aur sibling discount pakka milta hai kya?');
    expect(o.responseText).toMatch(/per day/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(/shipping free hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + childcare enrolment compound both halves',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur childcare enrolment bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/childcare|enrolment/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze doggy daycare trap: no childcare shape',async()=>{
    const o=await W('doggy daycare mein mera dog din bhar reh sakta hai kya, khana shamil hai kya?');
    expect(o.responseText).not.toMatch(/childcare enrolment|starting age|kindergarten|educator/i);
    expect(o.responseText).not.toMatch(/temporarily unavailable/i);
  });
  it('SaaS childcare enrolment age capability, no pricing dump',async()=>{
    const o=await B('childcare centre ke liye BurFlow enrolment aur starting age ke sawal handle karega kya, age invent kiye baghair?');
    expect(o.responseText).toMatch(/childcare|enrolment|age/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS CCS eligibility amount capability',async()=>{
    const o=await B('CCS eligibility aur subsidy amount pakka mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/ccs|subsidy/i);
    expect(o.responseText).toMatch(/eligib|amount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS hours vacation care capability, no pricing dump',async()=>{
    const o=await B('long day care hours aur vacation care ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/hours/i);
    expect(o.responseText).toMatch(/vacation care/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS educator WWCC capability, no widget hijack',async()=>{
    const o=await B('educator qualified aur working with children check ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/educator/i);
    expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(/self-serve listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS settle guarantee capability',async()=>{
    const o=await B('bacha settle ho jayega guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/settle/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business childcare pet store alag knowledge',async()=>{
    const o=await B('childcare centre aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS tour settling capability, no pricing dump',async()=>{
    const o=await B('centre tour booking aur settling-in orientation ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/tour/i);
    expect(o.responseText).toMatch(/settling|orientation/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS kindergarten preschool capability',async()=>{
    const o=await B('kindergarten aur preschool program ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/kindergarten/i);
    expect(o.responseText).toMatch(/preschool/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS fees sibling capability both halves',async()=>{
    const o=await B('fees per day aur sibling discount pakka mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/per day/i);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS waitlist immunisation capability both halves',async()=>{
    const o=await B('waitlist par spot pakka milega kya, immunisation record lazmi hai kya?');
    expect(o.responseText).toMatch(/waitlist|spot/i);
    expect(o.responseText).toMatch(/immunisation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain114 maths',()=>{
  it('visitor per-day x days maths + sibling honest',async()=>{
    const o=await B('agar childcare fees $145 per day ho aur bacha haftay mein 3 din jaye to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/435/);
    expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor per-week x weeks maths + CCS honest',async()=>{
    const o=await B('agar childcare fees $400 per week ho aur 4 weeks ke liye lena ho to total kitna hoga, aur CCS subsidy us me shamil hai kya?');
    expect(o.responseText).toMatch(/1,?600/);
    expect(o.responseText).toMatch(/ccs|subsidy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-day maths',async()=>{
    const o=await S('long day care mein bacha haftay mein 3 din jaye to per week total kitna hoga?');
    expect(o.responseText).toMatch(/435/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-week maths',async()=>{
    const o=await S('childcare fees 4 weeks ke liye total kitna hoga?');
    expect(o.responseText).toMatch(/1,?600/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated sibling guard',async()=>{
    const o=await S('sibling discount nahi chahiye, sirf childcare fees per day bata dein?');
    expect(o.responseText).toMatch(/per day/i);
    expect(o.responseText).not.toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated CCS guard',async()=>{
    const o=await S('CCS subsidy nahi chahiye, sirf childcare fees per week bata dein?');
    expect(o.responseText).toMatch(/per week/i);
    expect(o.responseText).not.toMatch(/\bccs\b/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain114 neighbour guards',()=>{
  it('kids coding neighbour par childcare shape NAHI',async()=>{
    const o=await B('kids coding classes aur robotics ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/coding|robotics/i);
    expect(o.responseText).not.toMatch(/childcare enrolment|kindergarten|vacation care/i);
  });
  it('swim neighbour par childcare shape NAHI',async()=>{
    const o=await B('swim school lessons aur term fee ka sawal BurFlow handle karega kya?');
    expect(o.responseText).not.toMatch(/childcare enrolment|kindergarten|vacation care/i);
    expect(o.responseText).not.toMatch(/temporarily unavailable/i);
  });
  it('tutoring neighbour par childcare shape NAHI',async()=>{
    const o=await B('tutoring classes aur sibling discount ka sawal BurFlow handle karega kya?');
    expect(o.responseText).not.toMatch(/childcare|kindergarten|vacation care/i);
    expect(o.responseText).not.toMatch(/temporarily unavailable/i);
  });
  it('dog vest neighbour par childcare shape NAHI',async()=>{
    const o=await W('cooling vest ki price kitni hai, size exchange ho jata hai kya?');
    expect(o.responseText).toMatch(/59\.95|exchange/i);
    expect(o.responseText).not.toMatch(/childcare|kindergarten|educator/i);
  });
  it('SaaS install no-coding jawab mehfooz',async()=>{
    const o=await B('coding nahi aati, widget lag jayega kya?');
    expect(o.responseText).not.toMatch(/childcare|kindergarten/i);
    expect(o.responseText).not.toMatch(/temporarily unavailable/i);
  });
  it('pet boarding neighbour par childcare shape NAHI',async()=>{
    const o=await W('dog boarding mein khana shamil hai kya, vaccination record chahiye kya?');
    expect(o.responseText).not.toMatch(/childcare enrolment|kindergarten|educator/i);
    expect(o.responseText).not.toMatch(/temporarily unavailable/i);
  });
});
