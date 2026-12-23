import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CARE=['[Home care] Support worker visits A$65 per hour.',
 '[Services] Aged home care and disability support at home.','[Hours] Office open Monday to Friday 9am to 5pm.'].join('\n');
const CARE_LISTED=CARE+'\n[Care terms] Support workers help with personal care and domestic help at home. Respite care is available for short stays. Overnight care can be arranged. All support workers have a police check. An ACAT assessment is needed before a home care package starts. A co-contribution may apply to your home care package. Please give notice before cancelling a support worker visit. After-hours emergency contact is available for existing clients. We support NDIS plan-managed and self-managed participants. You can request a female carer and we will try to match your preference.';
const MEAL=['[Meal delivery] Home delivered meals A$12 per meal.',
 '[Services] Meal delivery and community transport for seniors.','[Hours] Office open Monday to Friday 9am to 5pm.'].join('\n');
const MEAL_LISTED=MEAL+'\n[Meal terms] Diabetic meal options are available. Halal meal options are available. The weekly menu is available on request. Meals are delivered fresh, not frozen. Meal delivery runs on weekdays. Community transport is available for eligible seniors. Please book community transport in advance. Our community transport vehicles have wheelchair access.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const CA=(m:string)=>ask(m,CARE,{companyName:'Gentle Home Care',businessType:'Aged home care'});
const ME=(m:string)=>ask(m,MEAL,{companyName:'Senior Meals and Transport',businessType:'Meal delivery'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain99 — 2026-12-23 02:53 PKT fresh class: aged/home
 * care + disability support + meal delivery/community
 * transport (aged care/home care/support worker/respite/
 * meal delivery/community transport/carer terms
 * advanced-sales mein 0 hits Brain98 tip par; brain94
 * allied-health NDIS, brain98 funeral/photo/florist pehle
 * se hain). Generic core: own-KB line quoted jab listed,
 * warna specific honest + team route; invented
 * price/guarantee/notice/eligibility kabhi nahi; maths sahi. */
describe('brain99 home care',()=>{
  it('support worker personal care + domestic help compound',async()=>{
    const o=await CA('home care package mein support worker ghar aa kar personal care aur domestic help dono karta hai kya?');
    expect(o.responseText).toMatch(/personal care/i);
    expect(o.responseText).toMatch(/domestic/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('respite + overnight care compound, no invented availability',async()=>{
    const o=await CA('respite care milti hai kya kuch din ke liye, aur overnight care bhi available hai kya?');
    expect(o.responseText).toMatch(/respite/i);
    expect(o.responseText).toMatch(/overnight/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('same carer guarantee honest, no invented promise',async()=>{
    const o=await CA('har visit par same carer aane ki guarantee milti hai kya?');
    expect(o.responseText).toMatch(/same carer|same support worker/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/same carer (zaroor|pakka|hamesha) (ayega|aayega|milega)/i);
  });
  it('police check + ACAT assessment compound, no invented rule',async()=>{
    const o=await CA('support workers ka police check hota hai kya, aur ACAT assessment ke baghair home care start ho sakta hai kya?');
    expect(o.responseText).toMatch(/police check/i);
    expect(o.responseText).toMatch(/ACAT/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('out-of-pocket co-contribution, no invented amount',async()=>{
    const o=await CA('home care package mein out-of-pocket ya co-contribution kitna dena padta hai?');
    expect(o.responseText).toMatch(/co-contribution|out-of-pocket/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/co-contribution[^.]{0,30}A?\$\d/i);
  });
  it('cancellation notice + after-hours emergency compound, no invented hours',async()=>{
    const o=await CA('support worker ki visit cancel karni ho to kitne ghante pehle notice dena padta hai, aur after-hours emergency mein contact ho sakta hai kya?');
    expect(o.responseText).toMatch(/cancel|notice/i);
    expect(o.responseText).toMatch(/after-hours|emergency/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/notice[^.]{0,20}\d+\s*(ghante|hours)/i);
  });
  it('NDIS plan-managed + self-managed compound',async()=>{
    const o=await CA('NDIS plan-managed aur self-managed dono participants ko support milta hai kya?');
    expect(o.responseText).toMatch(/plan-managed/i);
    expect(o.responseText).toMatch(/self-managed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('support worker choice female carer preference compound',async()=>{
    const o=await CA('support worker choose kar sakte hain kya, female carer ki preference chalegi kya?');
    expect(o.responseText).toMatch(/female carer|preference|choose/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed care personal domestic respite overnight police ACAT co-contribution notice after-hours NDIS female quoted',async()=>{
    const o=await ask('personal care domestic help, respite care, overnight care, police check, ACAT assessment, co-contribution, cancellation notice, after-hours emergency, NDIS plan-managed self-managed aur female carer preference sab bata dein?',CARE_LISTED,{companyName:'Gentle Home Care',businessType:'Aged home care'});
    expect(o.responseText).toMatch(/personal care/i);
    expect(o.responseText).toMatch(/respite/i);
    expect(o.responseText).toMatch(/police check/i);
    expect(o.responseText).toMatch(/ACAT/i);
    expect(o.responseText).toMatch(/plan-managed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain99 meals transport',()=>{
  it('diabetic + halal meal options + menu compound',async()=>{
    const o=await ME('meal delivery mein diabetic aur halal options milte hain kya, menu pehle dekh sakte hain kya?');
    expect(o.responseText).toMatch(/diabetic/i);
    expect(o.responseText).toMatch(/halal/i);
    expect(o.responseText).toMatch(/menu/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fresh vs frozen meals + delivery days compound',async()=>{
    const o=await ME('meals fresh aate hain ya frozen, aur meal delivery kin dinon hoti hai?');
    expect(o.responseText).toMatch(/fresh|frozen/i);
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('community transport eligibility booking wheelchair compound, no invented rule',async()=>{
    const o=await ME('community transport ke liye eligibility kya hai, booking kitne din pehle karni padti hai aur wheelchair access hai kya?');
    expect(o.responseText).toMatch(/community transport|eligibility/i);
    expect(o.responseText).toMatch(/wheelchair/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/booking[^.]{0,20}\d+\s*(din|days) pehle/i);
  });
  it('listed meals diabetic halal menu fresh delivery transport wheelchair quoted',async()=>{
    const o=await ask('diabetic meals, halal meals, weekly menu, fresh meals, meal delivery days, community transport eligibility booking aur wheelchair access sab bata dein?',MEAL_LISTED,{companyName:'Senior Meals and Transport',businessType:'Meal delivery'});
    expect(o.responseText).toMatch(/diabetic/i);
    expect(o.responseText).toMatch(/halal/i);
    expect(o.responseText).toMatch(/menu/i);
    expect(o.responseText).toMatch(/wheelchair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain99 wagbreeze saas variants',()=>{
  it('vest exchange + meal delivery compound on wagbreeze',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur meal delivery bhi karte hain kya aap?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/meal/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('home care support worker respite capability on saas, no pricing dump',async()=>{
    const o=await B('home care provider ke liye BurFlow support worker aur respite sawal handle karega kya, same carer guarantee invent kiye baghair?');
    expect(o.responseText).toMatch(/support worker|respite/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('ACAT co-contribution capability on saas, no pricing dump',async()=>{
    const o=await B('aged care website par ACAT assessment aur co-contribution sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/ACAT/i);
    expect(o.responseText).toMatch(/co-contribution/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('NDIS plan-managed capability on saas, no pricing dump',async()=>{
    const o=await B('disability support company ke liye NDIS plan-managed sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/plan-managed/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('same carer guarantee honest on saas',async()=>{
    const o=await B('same carer har visit ki guarantee mangne wale visitor ko widget guarantee dega kya?');
    expect(o.responseText).toMatch(/same carer|same support worker/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('police check capability on saas, no invented rule',async()=>{
    const o=await B('police check ke sawal widget bata sakta hai kya, check rule invent kiye baghair?');
    expect(o.responseText).toMatch(/police check/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('meal diabetic halal capability on saas, no pricing dump',async()=>{
    const o=await B('meal delivery business ke liye diabetic aur halal menu sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/diabetic/i);
    expect(o.responseText).toMatch(/halal/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('multi-business home care meal delivery separate knowledge on saas',async()=>{
    const o=await B('home care aur meal delivery dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('community transport wheelchair capability on saas, no pricing dump',async()=>{
    const o=await B('community transport eligibility aur wheelchair access sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/community transport|eligibility/i);
    expect(o.responseText).toMatch(/wheelchair/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('overnight care guarantee honest on saas',async()=>{
    const o=await B('overnight care available hone ki guarantee mangne wale ko widget guarantee dega kya?');
    expect(o.responseText).toMatch(/overnight/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('cancellation notice capability on saas, no invented notice',async()=>{
    const o=await B('cancellation notice period ka sawal widget bata sakta hai kya, notice invent kiye baghair?');
    expect(o.responseText).toMatch(/cancel|notice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain99 maths',()=>{
  it('visitor-premise support per hour x hours total + travel honest on saas',async()=>{
    const o=await B('agar support worker $65 per hour ho aur 4 ghante ki visit ho to total kitna hoga, aur travel charge us me shamil hai kya?');
    expect(o.responseText).toMatch(/260/);
    expect(o.responseText).toMatch(/travel/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('visitor-premise meal per meal x meals total + delivery honest on saas',async()=>{
    const o=await B('agar meal $12 per meal ho aur 14 meals chahiye hon to total kitna hoga, aur delivery us me shamil hai kya?');
    expect(o.responseText).toMatch(/168/);
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('listed support worker per hour x hours total',async()=>{
    const o=await CA('support worker visit 4 hours ke liye ho to total kitna hoga?');
    expect(o.responseText).toMatch(/260/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed meal per meal x meals total',async()=>{
    const o=await ME('14 meals chahiye hon to total kitna hoga?');
    expect(o.responseText).toMatch(/168/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated delivery guard visitor meal maths only total',async()=>{
    const o=await W('agar meal $12 per meal ho aur 14 meals chahiye hon to total kitna hoga, delivery nahi chahiye?');
    expect(o.responseText).toMatch(/168/);
    expect(o.responseText).not.toMatch(/delivery[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated travel guard visitor support maths only total',async()=>{
    const o=await B('agar support worker $65 per hour ho aur 4 ghante ki visit ho to total kitna hoga, travel nahi chahiye?');
    expect(o.responseText).toMatch(/260/);
    expect(o.responseText).not.toMatch(/travel[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
