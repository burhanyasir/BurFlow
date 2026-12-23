import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const INS=['[Income protection] Income protection premium A$85 per month.','[Life cover] Life insurance premium A$60 per policy.',
 '[Services] Life insurance, TPD insurance, trauma insurance and income protection advice.','[Hours] Office open Monday to Friday 9am to 5pm.'].join('\n');
const INS_LISTED=INS+'\n[Policy terms] The income protection waiting period is 30 days before benefits start. The benefit period can run to age 65. Your sum insured is set from your income and debts at advice time. Stepped premiums rise each year as you age. Level premiums stay more stable over the long term. TPD insurance pays a lump sum if you can never work again. Trauma insurance pays a lump sum on a listed serious illness diagnosis. We never guarantee a claim will be approved. Pre-existing conditions must be disclosed at application. Underwriting may request medical evidence before cover starts. Our broker fee is disclosed in writing before you proceed. We may receive commission from the insurer, disclosed in your advice documents. We provide personal advice based on your circumstances. General advice does not consider your personal circumstances. You receive a statement of advice before any policy starts. We operate under an AFSL held by our licensee. Our advisers are authorised representatives of the licensee. A 14 day cooling-off period applies after your policy starts. Premiums paid are refunded if you cancel in the cooling-off period. Insurance inside superannuation is paid from your super balance. Insurance outside superannuation is paid from your bank account. A quote is usually ready within 2 business days. A medical test may be required for larger cover amounts.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const IN=(m:string)=>ask(m,INS,{companyName:'Shield Insurance Brokers',businessType:'Insurance broker'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain102 — 2026-12-23 04:53 PKT fresh class:
 * insurance broker/adviser (life/TPD/trauma/income
 * protection; insurance broker/income protection/life
 * insurance/TPD/trauma/underwriting/stepped/level
 * premium/sum insured/AFSL terms advanced-sales mein
 * 0 hits integration tip 6202ea3 par; neighbours
 * health-insurance allied, smash excess brain100,
 * pet insurance brain97, travel insurance brain98,
 * mortgage broker fee brain93 pehle se hain).
 * Generic core: own-KB line quoted jab listed, warna
 * specific honest + team route; invented premium/
 * guarantee/period/eligibility kabhi nahi. */
describe('brain102 insurance broker core',()=>{
  it('waiting period + benefit period compound, no invented period',async()=>{
    const o=await IN('income protection insurance mein waiting period kitna hota hai, aur benefit period kitna lamba hota hai?');
    expect(o.responseText).toMatch(/waiting period/i);
    expect(o.responseText).toMatch(/benefit period/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/waiting period[^.]{0,30}\d+\s*(din|days)/i);
  });
  it('sum insured + stepped vs level premium compound, no invented amount',async()=>{
    const o=await IN('life insurance ka sum insured kitna hona chahiye, aur stepped premium ya level premium behtar hai kya?');
    expect(o.responseText).toMatch(/sum insured/i);
    expect(o.responseText).toMatch(/stepped/i);
    expect(o.responseText).toMatch(/level premium/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('TPD vs trauma insurance compound',async()=>{
    const o=await IN('TPD insurance aur trauma insurance mein farq kya hai, dono lene chahiye kya?');
    expect(o.responseText).toMatch(/TPD/i);
    expect(o.responseText).toMatch(/trauma/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('claim guarantee honest, no invented promise',async()=>{
    const o=await IN('claim approve honay ki guarantee milti hai kya, paisa pakka mil jayega kya?');
    expect(o.responseText).toMatch(/claim/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/claim (zaroor|pakka|bilkul) (approve|milega)/i);
  });
  it('pre-existing condition + underwriting compound, no invented eligibility',async()=>{
    const o=await IN('pre-existing condition ho to insurance mil sakta hai kya, underwriting mein kya hota hai?');
    expect(o.responseText).toMatch(/pre-existing/i);
    expect(o.responseText).toMatch(/underwriting/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('broker fee + commission compound, no invented fee',async()=>{
    const o=await IN('insurance broker ki fee kitni hoti hai, aur commission bhi milta hai kya aap ko?');
    expect(o.responseText).toMatch(/broker fee|fee/i);
    expect(o.responseText).toMatch(/commission/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/broker fee[^.]{0,30}A?\$\d/i);
  });
  it('personal advice vs general advice + statement of advice compound',async()=>{
    const o=await IN('personal advice milti hai ya general advice, statement of advice bhi milta hai kya?');
    expect(o.responseText).toMatch(/personal advice/i);
    expect(o.responseText).toMatch(/general advice/i);
    expect(o.responseText).toMatch(/statement of advice/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('AFSL + authorised representative compound, no invented licence',async()=>{
    const o=await IN('AFSL licence hai kya aap ke paas, authorised representative hain kya aap?');
    expect(o.responseText).toMatch(/AFSL/i);
    expect(o.responseText).toMatch(/authorised representative/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed waiting benefit sum stepped level TPD trauma claim quoted',async()=>{
    const o=await ask('waiting period, benefit period, sum insured, stepped premium, level premium, TPD insurance, trauma insurance aur claim guarantee sab bata dein?',INS_LISTED,{companyName:'Shield Insurance Brokers',businessType:'Insurance broker'});
    expect(o.responseText).toMatch(/waiting period/i);
    expect(o.responseText).toMatch(/30 days/i);
    expect(o.responseText).toMatch(/sum insured/i);
    expect(o.responseText).toMatch(/trauma/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain102 insurance broker terms',()=>{
  it('cooling-off period + premium refund compound, no invented period',async()=>{
    const o=await IN('insurance policy cancel karun to cooling-off period kitna hota hai, premium wapas milta hai kya?');
    expect(o.responseText).toMatch(/cooling-off/i);
    expect(o.responseText).toMatch(/premium/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/cooling-off[^.]{0,30}\d+\s*(din|days)/i);
  });
  it('superannuation inside vs outside insurance compound',async()=>{
    const o=await IN('superannuation ke andar insurance lena behtar hai ya super ke bahar, dono ka farq kya hai?');
    expect(o.responseText).toMatch(/superannuation|super/i);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('quote timeframe + medical test compound, no invented days',async()=>{
    const o=await IN('income protection ka quote kitne din mein mil jata hai, medical test bhi hota hai kya?');
    expect(o.responseText).toMatch(/quote/i);
    expect(o.responseText).toMatch(/medical/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/quote[^.]{0,30}\d+\s*(din|days)/i);
  });
  it('listed pre-existing underwriting fee commission advice AFSL cooling-off super quote medical quoted',async()=>{
    const o=await ask('pre-existing condition, underwriting, broker fee, commission, personal advice, statement of advice, AFSL, authorised representative, cooling-off period, superannuation insurance, quote timeframe aur medical test sab bata dein?',INS_LISTED,{companyName:'Shield Insurance Brokers',businessType:'Insurance broker'});
    expect(o.responseText).toMatch(/underwriting/i);
    expect(o.responseText).toMatch(/AFSL/i);
    expect(o.responseText).toMatch(/cooling-off/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain102 wagbreeze saas variants',()=>{
  it('vest exchange + life insurance compound on wagbreeze',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur life insurance bhi karte hain kya aap?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/life insurance/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('waiting benefit capability on saas, no pricing dump',async()=>{
    const o=await B('insurance broker ke liye BurFlow waiting period aur benefit period sawal handle karega kya, period invent kiye baghair?');
    expect(o.responseText).toMatch(/waiting period/i);
    expect(o.responseText).toMatch(/benefit period/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('stepped level premium capability on saas, no pricing dump',async()=>{
    const o=await B('life insurance adviser ke liye stepped vs level premium sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/stepped/i);
    expect(o.responseText).toMatch(/level/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('TPD trauma capability on saas, no pricing dump',async()=>{
    const o=await B('TPD aur trauma insurance farq ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/TPD/i);
    expect(o.responseText).toMatch(/trauma/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('claim guarantee honest on saas',async()=>{
    const o=await B('claim guarantee mangne wale visitor ko widget guarantee dega kya?');
    expect(o.responseText).toMatch(/claim/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('pre-existing underwriting capability on saas, no invented eligibility',async()=>{
    const o=await B('pre-existing condition aur underwriting ke sawal widget bata sakta hai kya, eligibility invent kiye baghair?');
    expect(o.responseText).toMatch(/pre-existing/i);
    expect(o.responseText).toMatch(/underwriting/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('broker fee commission capability on saas, no pricing dump',async()=>{
    const o=await B('insurance broker business ke liye broker fee aur commission sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/broker fee/i);
    expect(o.responseText).toMatch(/commission/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('multi-business life income protection separate knowledge on saas',async()=>{
    const o=await B('life insurance aur income protection dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('personal advice statement capability on saas, no pricing dump',async()=>{
    const o=await B('personal advice aur statement of advice ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/personal advice/i);
    expect(o.responseText).toMatch(/statement of advice/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('AFSL authorised representative capability on saas, no pricing dump',async()=>{
    const o=await B('AFSL aur authorised representative licence ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/AFSL/i);
    expect(o.responseText).toMatch(/authorised representative/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('cooling-off premium refund capability on saas, no invented period',async()=>{
    const o=await B('cooling-off period aur premium refund ka sawal widget bata sakta hai kya, period invent kiye baghair?');
    expect(o.responseText).toMatch(/cooling-off/i);
    expect(o.responseText).toMatch(/premium/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain102 maths',()=>{
  it('visitor-premise premium per month x months total + waiting period honest on saas',async()=>{
    const o=await B('agar income protection premium $85 per month ho aur 12 months hon to total kitna hoga, aur waiting period us me shamil hai kya?');
    expect(o.responseText).toMatch(/1,?020/);
    expect(o.responseText).toMatch(/waiting period/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('visitor-premise premium per policy x policies total + broker fee honest on saas',async()=>{
    const o=await B('agar life insurance premium $60 per policy ho aur 3 policies hon to total kitna hoga, aur broker fee us me shamil hai kya?');
    expect(o.responseText).toMatch(/180/);
    expect(o.responseText).toMatch(/broker fee/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('listed income protection premium per month x months total',async()=>{
    const o=await IN('income protection premium 12 months ke liye ho to total kitna hoga?');
    expect(o.responseText).toMatch(/1,?020/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed life insurance premium per policy x policies total',async()=>{
    const o=await IN('life insurance premium 3 policies ke liye ho to total kitna hoga?');
    expect(o.responseText).toMatch(/180/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated waiting period guard visitor premium maths only total',async()=>{
    const o=await W('agar income protection premium $85 per month ho aur 12 months hon to total kitna hoga, waiting period nahi chahiye?');
    expect(o.responseText).toMatch(/1,?020/);
    expect(o.responseText).not.toMatch(/waiting period[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated broker fee guard visitor premium maths only total',async()=>{
    const o=await B('agar life insurance premium $60 per policy ho aur 3 policies hon to total kitna hoga, broker fee nahi chahiye?');
    expect(o.responseText).toMatch(/180/);
    expect(o.responseText).not.toMatch(/broker fee[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
