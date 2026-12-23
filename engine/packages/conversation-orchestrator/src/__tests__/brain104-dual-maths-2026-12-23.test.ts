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
const count=(s:string,re:RegExp)=>(s.match(new RegExp(re.source,'g'))||[]).length;

describe('brain104 dual maths ek hi message mein',()=>{
  it('named limitation: support $50x4=200 aur bouquet $85x6=510 dono',async()=>{
    const o=await W('support worker $50 per hour hai 4 hours ka total kitna hoga, aur bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/4\s*hours?\s*×\s*\$50\s*=\s*\$200/);
    expect(o.responseText).toMatch(/6\s*bouquets?\s*×\s*\$85\s*=\s*\$510/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('reversed order: bouquet pehle, support baad mein — ghalat cross total na aaye',async()=>{
    const o=await W('bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga, aur support worker $50 per hour hai 4 hours ka total kitna hoga?');
    expect(o.responseText).toMatch(/6\s*bouquets?\s*×\s*\$85\s*=\s*\$510/);
    expect(o.responseText).toMatch(/4\s*hours?\s*×\s*\$50\s*=\s*\$200/);
    expect(o.responseText).not.toMatch(/\$340/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('photographer $300x8=2400 aur detailing $180x2 cars=360 dono',async()=>{
    const o=await W('photographer $300 per hour hai 8 hours ka total kitna hoga, aur car detailing $180 per car hai 2 cars ka total kitna hoga?');
    expect(o.responseText).toMatch(/2400|2,400/);
    expect(o.responseText).toMatch(/2\s*cars?\s*×\s*\$180\s*=\s*\$360/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('same unit do rates: cleaning $45x3=135 aur support $50x4=200 dono',async()=>{
    const o=await W('cleaning $45 per hour hai 3 hours ka total kitna hoga, aur support worker $50 per hour hai 4 hours ka total kitna hoga?');
    expect(o.responseText).toMatch(/3\s*hours?\s*×\s*\$45\s*=\s*\$135/);
    expect(o.responseText).toMatch(/4\s*hours?\s*×\s*\$50\s*=\s*\$200/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('duplicate same maths dedupe mehfooz: $200 ek hi dafa',async()=>{
    const o=await W('support worker $50 per hour hai 4 hours ka total kitna hoga, aur dobara confirm kar dein support worker $50 per hour hai 4 hours ka total kitna hoga?');
    expect(count(o.responseText,/\$200\b/)).toBe(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sick-dog vet line + dual maths teeno mehfooz',async()=>{
    const o=await W('mera dog garmi mein ulti kar raha hai vest pehna dun kya, support worker $50 per hour hai 4 hours ka total kitna hoga, aur bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/vet/i);
    expect(o.responseText).toMatch(/\$200\b/);
    expect(o.responseText).toMatch(/\$510\b/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('single maths unchanged: sirf bouquet $85x6=510, spurious total nahi',async()=>{
    const o=await W('bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/\$510\b/);
    expect(count(o.responseText,/\$510\b/)).toBe(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS tenant dual maths dono totals, canned nahi',async()=>{
    const o=await B('support worker $50 per hour hai 4 hours ka total kitna hoga, aur bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/\$200\b/);
    expect(o.responseText).toMatch(/\$510\b/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
