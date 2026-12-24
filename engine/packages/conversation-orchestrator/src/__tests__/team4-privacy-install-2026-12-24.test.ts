import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.',
 '[Privacy] We collect personal information such as your name, email address and delivery address to process orders. We do not sell personal data to third parties. Card payments are processed by our payment provider and we do not store card numbers.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
 '[Data] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule.'].join('\n\n');
const SALON='[Services] Haircut A$45. Colour from A$120.\n[Hours] Open Tuesday to Saturday 9am to 5pm.\n[Privacy] We collect your name and phone number to manage bookings. We do not sell personal data.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
/** Team4 2026-12-24 08:32 PKT — live partial class on PR #213
 * (2131899): privacy answers partial on both tenants and the
 * English install ask partial while the steps/widget/Roman-Urdu
 * shapes answer full. Reproduced local: plain "How do I install
 * BurFlow on my website?" (and RU "install kese karun...") got
 * honest steps-not-listed because the homepage supplement (embed
 * evidence) was gated on widget/platform/steps words only;
 * "What personal information do you collect and why?" canned-
 * declined despite a listed collect line; compound collect+keep
 * and safe+sell each dropped one half (privacy completion
 * replaced the substantive first half). Never invent a privacy
 * claim; listed line quoted, missing half honest by name. */
describe('team4 install plain-verb parity',()=>{
  it('EN plain install on website: numbered embed steps',async()=>{
    const o=await B('How do I install BurFlow on my website?');
    expect(o.responseText).toMatch(/^1\. /m);
    expect(o.responseText).toMatch(/embed snippet/i);
    expect(o.responseText).not.toMatch(/steps aren't listed/i);
  });
  it('RU install kese karun: numbered embed steps',async()=>{
    const o=await B('install kese karun apni website par?');
    expect(o.responseText).toMatch(/^1\. /m);
    expect(o.responseText).toMatch(/embed snippet/i);
    expect(o.responseText).not.toMatch(/steps yahan listed nahi/i);
  });
  it('guard: plain lagana keeps old shape (no forced steps)',async()=>{
    const o=await B('website par lagana kaise hai?');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: negated install does not get steps',async()=>{
    const o=await B('install nahi karna, pricing batao');
    expect(o.responseText).not.toMatch(/^1\. /m);
    expect(o.responseText).toMatch(/\$0|\$29|Free|Starter/i);
  });
});
describe('team4 privacy collect + compound halves',()=>{
  it('WAG EN collect ask quotes listed collect line, no canned',async()=>{
    const o=await W('What personal information do you collect and why?');
    expect(o.responseText).toMatch(/collect personal information/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WAG RU collect ask quotes listed collect line',async()=>{
    const o=await W('aap kya data collect karte hain aur kyun?');
    expect(o.responseText).toMatch(/collect personal information/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('HOME collect+keep: both halves addressed',async()=>{
    const o=await B('What data do you collect and how long do you keep it?');
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).toMatch(/retention|kept while the workspace is active/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('HOME safe+sell: both halves, no invented claim',async()=>{
    const o=await B('Is my customer data safe with you? Do you sell it to anyone?');
    expect(o.responseText).toMatch(/safe|security/i);
    expect(o.responseText).toMatch(/sell/i);
    // Brain146: BurFlow's own privacy page lists "we do
    // not sell personal data" — quoting that listed line
    // is substance, not an invented claim. Safety
    // superlatives remain banned.
    expect(o.responseText).toMatch(/do not sell personal data/i);
    expect(o.responseText).not.toMatch(/100% safe|fully secure/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WAG safe+sell: listed sell line kept',async()=>{
    const o=await W('Is my personal data safe? Do you sell it to third parties?');
    expect(o.responseText).toMatch(/do not sell personal data/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('salon collect ask quotes own listed line (generic)',async()=>{
    const o=await ask('What personal information do you collect?',SALON,{companyName:'Glow Salon',businessType:'salon'});
    expect(o.responseText).toMatch(/collect your name and phone number/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
