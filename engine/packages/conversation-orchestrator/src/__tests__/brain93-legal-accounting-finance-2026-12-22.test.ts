import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const LEGAL=['[Legal] Conveyancing fixed fee A$1,450. Standard will A$450. Consultation A$150 per session.',
 '[Areas] Property law, wills and estates, and family law.','[Hours] Open Monday to Friday 9am to 5pm.'].join('\n');
const LEGAL_LISTED=LEGAL+'\n[Legal terms] Contract review before signing is included in the conveyancing fee. Settlement usually takes 30 to 45 days. Disbursements are charged separately at cost. A power of attorney can be prepared with your will. Probate applications are prepared by our estates team.';
const ACCT=['[Accounting] Individual tax return A$220 per return. BAS lodgement A$180 per quarter.',
 '[Services] Tax returns, BAS, bookkeeping and payroll.','[Hours] Open Monday to Friday 8:30am to 5pm.'].join('\n');
const ACCT_LISTED=ACCT+'\n[Accounting terms] Monthly bookkeeping packages start from A$350 per month. Payroll includes Single Touch Payroll reporting. We can help with ABN and GST registration.';
const FIN=['[Finance] Home loan and refinance help from our broker team.',
 '[Hours] Open Monday to Saturday 9am to 5pm.'].join('\n');
const FIN_LISTED=FIN+'\n[Finance terms] Pre-approval is usually valid for 90 days. Our lender panel includes more than 30 lenders. Broker fees are paid by the lender, not by you. Offset and redraw facilities are available on eligible loans.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const LG=(m:string)=>ask(m,LEGAL,{companyName:'Harbour Legal',businessType:'Law firm legal services'});
const AC=(m:string)=>ask(m,ACCT,{companyName:'Ledger Co',businessType:'Accounting tax'});
const FN=(m:string)=>ask(m,FIN,{companyName:'HomeLoan Hub',businessType:'Mortgage finance broker'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain93 — 2026-12-22 22:53 PKT fresh class: legal +
 * accounting/tax + mortgage/finance broker compound
 * shapes (brain64/82 covered sirf consultation/will/
 * conveyancing fee). Generic core: own-KB line quoted
 * jab listed, warna specific honest + team route; legal/
 * financial advice, approval/outcome/refund guarantee,
 * deadline/rate/fee kabhi invent nahi; compound dono
 * hisse; maths visitor-premise + listed; negated guard. */
describe('brain93 legal',()=>{
  it('contract review + settlement timeline + disbursements compound',async()=>{
    const o=await LG('ghar khareedne se pehle contract review hota hai kya, conveyancing settlement kitne din me hoga aur disbursements alag lagenge kya?');
    expect(o.responseText).toMatch(/contract review/i);
    expect(o.responseText).toMatch(/settlement/i);
    expect(o.responseText).toMatch(/disbursements/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/settlement[^.]{0,40}\d+\s*(din|days)/i);
  });
  it('listed contract review settlement disbursements quoted',async()=>{
    const o=await ask('contract review shamil hai kya, settlement kitne din me hoga aur disbursements alag hain kya?',LEGAL_LISTED,{companyName:'Harbour Legal',businessType:'Law firm legal services'});
    expect(o.responseText).toMatch(/contract review/i);
    expect(o.responseText).toMatch(/30 to 45 days/i);
    expect(o.responseText).toMatch(/disbursements/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('power of attorney executor probate compound, no invented timeline',async()=>{
    const o=await LG('will ke sath power of attorney aur executor appoint karna hai, probate me kitna time lagta hai?');
    expect(o.responseText).toMatch(/power of attorney/i);
    expect(o.responseText).toMatch(/executor/i);
    expect(o.responseText).toMatch(/probate/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/probate[^.]{0,40}\d+\s*(mahinay|months|weeks|haftay)/i);
  });
  it('custody property settlement outcome guarantee refused honestly',async()=>{
    const o=await LG('family law me bachon ki custody aur property settlement ka result guarantee kar sakte hain kya lawyer?');
    expect(o.responseText).toMatch(/custody/i);
    expect(o.responseText).toMatch(/property settlement/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/guarantee (hai|milti hai|kar sakte hain|de sakte hain)/i);
  });
  it('divorce timeline court representation legal aid compound',async()=>{
    const o=await LG('divorce file karne ki timeline aur court representation ki fee kitni hogi, legal aid mil sakta hai kya?');
    expect(o.responseText).toMatch(/divorce/i);
    expect(o.responseText).toMatch(/court representation/i);
    expect(o.responseText).toMatch(/legal aid/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/court representation[^.]{0,30}(a\$|\$)\d/i);
  });
  it('conflict check before consultation specific',async()=>{
    const o=await LG('consultation se pehle conflict check hota hai kya ke dusri party bhi aap ki client to nahi?');
    expect(o.responseText).toMatch(/conflict check/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain93 accounting',()=>{
  it('tax return deadline + refund guarantee compound, no invented date/refund',async()=>{
    const o=await AC('tax return lodge karne ki last date kya hai aur refund kitna milega guarantee ke sath bata sakte hain kya?');
    expect(o.responseText).toMatch(/tax return/i);
    expect(o.responseText).toMatch(/deadline|last date/i);
    expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/refund (a\$|\$)\d/i);
    expect(o.responseText).not.toMatch(/\b31 october\b|\b15 may\b/i);
  });
  it('BAS bookkeeping payroll STP compound',async()=>{
    const o=await AC('choti business ke liye BAS lodgement aur monthly bookkeeping package hai kya, payroll STP bhi shamil hai kya?');
    expect(o.responseText).toMatch(/\bBAS\b/);
    expect(o.responseText).toMatch(/bookkeeping/i);
    expect(o.responseText).toMatch(/payroll|STP/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed bookkeeping payroll ABN GST quoted',async()=>{
    const o=await ask('monthly bookkeeping package, payroll STP aur ABN GST registration hota hai kya?',ACCT_LISTED,{companyName:'Ledger Co',businessType:'Accounting tax'});
    expect(o.responseText).toMatch(/bookkeeping/i);
    expect(o.responseText).toMatch(/350/);
    expect(o.responseText).toMatch(/payroll|single touch/i);
    expect(o.responseText).toMatch(/ABN|GST registration/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('audit + ABN GST registration compound',async()=>{
    const o=await AC('audit ke liye accountant chahiye, ABN aur GST registration bhi kar dete hain kya aap log?');
    expect(o.responseText).toMatch(/audit/i);
    expect(o.responseText).toMatch(/ABN/i);
    expect(o.responseText).toMatch(/GST registration/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deductions advice + late lodgement penalty, no invented advice/penalty',async()=>{
    const o=await AC('mere tax deductions kitne claim ho sakte hain advice dein, aur late lodgement par penalty kitni lagegi?');
    expect(o.responseText).toMatch(/deductions/i);
    expect(o.responseText).toMatch(/late lodgement|penalty/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/penalty (a\$|\$)\d/i);
  });
});
describe('brain93 finance',()=>{
  it('pre-approval validity + borrowing capacity compound, no invented days/amount',async()=>{
    const o=await FN('home loan pre-approval kitne din valid rehta hai aur borrowing capacity kitni hogi meri salary par?');
    expect(o.responseText).toMatch(/pre-approval/i);
    expect(o.responseText).toMatch(/borrowing capacity/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/pre-approval[^.]{0,40}\d+\s*(din|days)/i);
    expect(o.responseText).not.toMatch(/borrowing capacity[^.]{0,30}(a\$|\$)\d/i);
  });
  it('listed pre-approval lender panel broker fee quoted',async()=>{
    const o=await ask('pre-approval kitne din valid hai, lender panel me kitne bank hain aur broker fee kon deta hai?',FIN_LISTED,{companyName:'HomeLoan Hub',businessType:'Mortgage finance broker'});
    expect(o.responseText).toMatch(/90 days/i);
    expect(o.responseText).toMatch(/lender panel/i);
    expect(o.responseText).toMatch(/broker fee/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('offset redraw lender panel compound',async()=>{
    const o=await FN('offset account aur redraw facility dono milte hain kya loan me, lender panel me kitne bank hain?');
    expect(o.responseText).toMatch(/offset/i);
    expect(o.responseText).toMatch(/redraw/i);
    expect(o.responseText).toMatch(/lender panel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('broker fee who pays + approval guarantee compound',async()=>{
    const o=await FN('mortgage broker ki fee main dunga ya bank deta hai, loan approval ki guarantee hai kya?');
    expect(o.responseText).toMatch(/broker fee/i);
    expect(o.responseText).toMatch(/approval/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/approval ki guarantee hai|guaranteed approval/i);
  });
  it('interest rate quote + refinance cashback LMI, no invented rate',async()=>{
    const o=await FN('interest rate kitna milega quote dein, refinance cashback aur LMI bhi bata dein?');
    expect(o.responseText).toMatch(/interest rate/i);
    expect(o.responseText).toMatch(/cashback/i);
    expect(o.responseText).toMatch(/\bLMI\b/);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+(\.\d+)?%\s*(interest|rate|per annum)/i);
  });
  it('serviceability documents + deposit needed compound',async()=>{
    const o=await FN('loan ke liye serviceability documents konse chahiye honge aur deposit kitna chahiye hoga ghar ke liye?');
    expect(o.responseText).toMatch(/documents/i);
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain93 wagbreeze saas variants maths',()=>{
  it('WagBreeze contract review conveyancing honest, no toy/product dump',async()=>{
    const o=await W('ghar khareedne se pehle contract review aur conveyancing settlement kitne din me hoga, disbursements alag se lagenge kya?');
    expect(o.responseText).toMatch(/contract review/i);
    expect(o.responseText).toMatch(/settlement|disbursements/i);
    expect(o.responseText).not.toMatch(/plush|squeaky|cooling vest/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze exchange + tax deadline compound keeps exchange',async()=>{
    const o=await W('vest ka size exchange aur tax return ki deadline dono bata dein, exchange kitne din me hoga?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days|30 din/i);
    expect(o.responseText).toMatch(/tax return/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze visitor maths consultation sessions 150x3=450',async()=>{
    const o=await W('agar consultation fee $150 ho aur 3 sessions hon to total kitna hoga, aur pehla session free hai kya?');
    expect(o.responseText).toMatch(/450/);
    expect(o.responseText).toMatch(/session/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS law firm capability compound, no pricing dump',async()=>{
    const o=await B('law firm ke liye BurFlow contract review aur conveyancing settlement timeline ke sawal handle karega kya?');
    expect(o.responseText).toMatch(/contract review/i);
    expect(o.responseText).toMatch(/settlement/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS accounting capability compound, no pricing dump',async()=>{
    const o=await B('accounting firm ke liye tax return deadline aur BAS lodgement ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/tax return/i);
    expect(o.responseText).toMatch(/\bBAS\b/);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS mortgage capability compound, no pricing dump',async()=>{
    const o=await B('mortgage broker ke liye pre-approval validity aur borrowing capacity ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/pre-approval/i);
    expect(o.responseText).toMatch(/borrowing capacity/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS offset redraw lender panel capability, no widget dodge',async()=>{
    const o=await B('offset redraw aur lender panel ke sawal finance broker website par widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/offset/i);
    expect(o.responseText).toMatch(/redraw/i);
    expect(o.responseText).toMatch(/lender panel/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS visitor maths tax returns 220x2=440 + BAS half',async()=>{
    const o=await B('tax agent ki fee agar $220 per return ho aur 2 returns hon to total kitna hoga, aur BAS bhi shamil hai kya us me?');
    expect(o.responseText).toMatch(/440/);
    expect(o.responseText).toMatch(/\bBAS\b/);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS multi-business law accounting knowledge separate',async()=>{
    const o=await B('law firm aur accounting firm dono alag business ek hi BurFlow account se chal sakte hain kya, dono ki knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate|each/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed consultation per-session maths 3x150=450',async()=>{
    const o=await LG('3 consultation sessions ka total kitna hoga?');
    expect(o.responseText).toMatch(/450/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed tax return maths 2x220=440',async()=>{
    const o=await AC('2 tax returns ka total kitna hoga?');
    expect(o.responseText).toMatch(/440/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated BAS guard: BAS nahi chahiye sirf returns total',async()=>{
    const o=await AC('BAS nahi chahiye, sirf 2 tax returns ka total kitna hoga agar ek return $220 ka ho?');
    expect(o.responseText).toMatch(/440/);
    expect(o.responseText).not.toMatch(/620/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed compound legal full',async()=>{
    const o=await ask('contract review, settlement timeline, disbursements, power of attorney aur probate sab bata dein?',LEGAL_LISTED,{companyName:'Harbour Legal',businessType:'Law firm legal services'});
    expect(o.responseText).toMatch(/contract review/i);
    expect(o.responseText).toMatch(/settlement/i);
    expect(o.responseText).toMatch(/disbursements/i);
    expect(o.responseText).toMatch(/power of attorney/i);
    expect(o.responseText).toMatch(/probate/i);
  });
});
