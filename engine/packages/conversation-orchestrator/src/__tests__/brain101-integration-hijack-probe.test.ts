import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE='[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\n[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.\n[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free.';
const HOME='[Pricing] BurFlow pricing: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.\n[Features] Embeddable chat widget\nHuman handoff';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai/i;
const cases:[string,(m:string)=>Promise<any>,string,RegExp,RegExp][]=[
 ['sick-dog Brain90 + florist Brain98',W,'garmi mein ulti kar raha hai vest pehna dun, aur kya aap flower bouquet delivery karte hain gift card ke sath?',/vet|ulti|bukhar|sick/i,/bouquet|flower|gift card/i],
 ['funeral98 + smash100',W,'funeral ke liye coffin choice milti hai kya, aur smash repair par courtesy car milti hai kya?',/coffin|funeral/i,/courtesy car/i],
 ['tutoring91 + legal93',B,'tutoring mein trial class milti hai kya, aur contract review ke liye lawyer kitne din lega?',/trial class|tutor/i,/contract|lawyer|legal/i],
 ['cleaning92 + allied94',W,'bond cleaning par guarantee milti hai kya, aur physio ki initial appointment kitni lambi hoti hai?',/bond|clean/i,/physio|appointment/i],
 ['trades95 + homecare99',W,'plumber CCTV drain camera lata hai kya, aur home care mein same carer guarantee milti hai kya?',/CCTV|drain|plumber/i,/carer|home care/i],
 ['hire97 + detailing100 maths hijack',W,'excavator hire par damage waiver milta hai kya, aur car detailing $180 per car hai to 2 cars ka total kitna hoga?',/waiver|excavator/i,/360/],
 ['photography98 maths + tutoring91',W,'photographer $300 per hour hai 8 hours ka total kitna, aur tutoring mein trial class milti hai kya?',/2400|2,400/,/trial class/i],
 ['support99 maths + bouquet98',W,'support worker $50 per hour hai 4 hours ka total kitna, aur bouquet ke sath gift card message milta hai kya?',/200/,/gift card/i],
 ['gym91 + salon91 + legal93 triple',B,'gym membership freeze ho sakti hai kya, salon mein patch test hota hai kya, aur tax return ki deadline kya hai?',/freeze|membership/i,/patch test|tax|deadline/i],
 ['vest exchange + tow100',W,'cooling vest ka size exchange ho sakta hai kya, aur after-hours towing milti hai kya per kilometre charge ke sath?',/exchange/i,/tow/i],
 ['SaaS pricing-dump guard funeral+smash',B,'kya BurFlow funeral homes ke liye coffin choice aur smash repair ke liye courtesy car wale sawalon ka jawab de sakta hai?',/coffin|funeral/i,/courtesy car/i],
 ['allied94 NDIS + homecare99 NDIS',W,'physio NDIS plan-managed invoice bhejta hai kya, aur disability support worker NDIS self-managed par milta hai kya?',/physio|NDIS/i,/support worker|NDIS/i],
];
describe('brain91-100 integration cross-vertical hijack probe',()=>{
  for(const [name,fn,msg,a,b] of cases){
    it(name,async()=>{
      const o=await fn(msg);
      expect(o.responseText).toMatch(a);
      expect(o.responseText).toMatch(b);
      expect(o.responseText).not.toMatch(CANNED);
    });
  }
});
