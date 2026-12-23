import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const LOCK=['[Key cutting] Key cutting A$15 per key.','[Lock change] Lock change A$80 per lock.',
 '[Services] Locksmith and key cutting services.','[Hours] Locksmith open Monday to Saturday 8am to 6pm.'].join('\n');
const LOCK_LISTED=LOCK+'\n[Locksmith services] Locksmith services are available in our area. Locksmith prices are shown on our price list. Emergency locked-out help for home and car is explained on our emergency page. Key cutting and spare key prices per key are shown on our price list. Lock change and rekey after moving is explained on our services page. Smart lock installation is explained on our services page. Car key fob replacement and programming is explained on our auto page. Safe opening is explained on our services page. Broken key extraction is explained on our services page. After-hours emergency callout fees are shown on our price list. Locksmith arrival times are shown on our emergency page. ID and ownership proof requirements are explained on our policy page. Locksmith warranty and guarantee terms are explained on our policy page. Locksmith bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,LOCK,{companyName:'City Locksmiths',businessType:'Locksmith Key Cutting'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain123 — 2026-12-23 19:53 PKT: locksmith / key
 * cutting dedicated completer. Base a8ca926 par
 * narrow Brain96 lockout/rekey shapes pehle se thay
 * (home-improvement completer mein), baqi shapes
 * (key cutting/spare/smart lock/car fob/safe/broken
 * key/callout/ID/warranty) fresh. Neighbours escape
 * room locked/claustrophobia, dog vest/collar, hair
 * salon, dry cleaning, home security/alarm, car
 * mechanic, SaaS pricing/install/human-handoff par
 * locksmith shape NAHI. Own-KB line quoted jab
 * listed, warna specific honest + team route;
 * invented price/callout fee/arrival time/guarantee/
 * free/ID requirement/licence/warranty kabhi nahi. */
describe('brain123 locksmith core',()=>{
  it('locksmith availability + price compound, no hammock hijack',async()=>{
    const o=await S('locksmith available hai kya, locksmith price kitni hai?');
    expect(o.responseText).toMatch(/locksmith/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('emergency locked-out home compound',async()=>{
    const o=await S('main ghar ke bahar locked out ho gaya hun, emergency mein darwaza khul sakta hai kya?');
    expect(o.responseText).toMatch(/locked out|lockout/i); expect(o.responseText).toMatch(/emergency|ghar|home/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('emergency locked-out car compound',async()=>{
    const o=await S('car mein chabi band ho gayi, car locked out emergency help mil sakti hai kya?');
    expect(o.responseText).toMatch(/locked out|lockout|car/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('key cutting spare key price per key compound',async()=>{
    const o=await S('key cutting karwani hai, spare key price kitni hai per key?');
    expect(o.responseText).toMatch(/key cutting|spare key/i); expect(o.responseText).toMatch(/per key|price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lock change rekey after moving compound',async()=>{
    const o=await S('naye ghar mein shift ho gaya hun, lock change aur rekey karwana hai, ho jata hai kya?');
    expect(o.responseText).toMatch(/lock change|rekey/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('smart lock install compound',async()=>{
    const o=await S('smart lock install karwana hai darwaze par, installation ho jati hai kya?');
    expect(o.responseText).toMatch(/smart lock/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('car key fob replacement programming compound',async()=>{
    const o=await S('car key fob gum ho gaya, replacement aur programming ho sakti hai kya?');
    expect(o.responseText).toMatch(/key fob/i); expect(o.responseText).toMatch(/replacement|programming/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('safe opening compound',async()=>{
    const o=await S('safe opening karwani hai, safe ka code bhool gaya hun, khul sakta hai kya?');
    expect(o.responseText).toMatch(/safe opening|safe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('broken key extraction compound',async()=>{
    const o=await S('chabi lock ke andar toot gayi hai, broken key extraction ho sakti hai kya?');
    expect(o.responseText).toMatch(/broken key|extraction/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('after-hours emergency callout fee honest, fee invent NAHI',async()=>{
    const o=await S('raat ko after-hours emergency callout fee kitni hogi locksmith ki?');
    expect(o.responseText).toMatch(/callout/i); expect(o.responseText).toMatch(/fee|after-hours/i);
    expect(o.responseText).not.toMatch(/callout fee \$?\d+ hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('arrival time pakka honest, time invent NAHI',async()=>{
    const o=await S('locksmith kitni dair mein aa jayega, arrival time pakka batao?');
    expect(o.responseText).toMatch(/arrival|aa jayega|dair/i);
    expect(o.responseText).not.toMatch(/\d+ minute mein pakka aa jayega/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('ID ownership proof requirement honest, requirement invent NAHI',async()=>{
    const o=await S('lock khulwane ke liye ID ya ownership proof chahiye hoga kya?');
    expect(o.responseText).toMatch(/ID|ownership proof/i);
    expect(o.responseText).not.toMatch(/ID lazmi chahiye pakka|ownership proof lazmi hai pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('warranty guarantee honest, warranty invent NAHI',async()=>{
    const o=await S('lock change par warranty ya guarantee milti hai kya?');
    expect(o.responseText).toMatch(/warranty|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/\d+ saal warranty pakka|warranty milti hai pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed key cutting smart lock fob quoted',async()=>{
    const o=await ask('key cutting, smart lock installation aur car key fob programming sab bata dein?',LOCK_LISTED,{companyName:'City Locksmiths',businessType:'Locksmith Key Cutting'});
    expect(o.responseText).toMatch(/key cutting/i); expect(o.responseText).toMatch(/smart lock|key fob/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain123 lock terms',()=>{
  it('listed callout arrival ID quoted',async()=>{
    const o=await ask('after-hours callout fee, arrival time aur ID ownership proof sab bata dein?',LOCK_LISTED,{companyName:'City Locksmiths',businessType:'Locksmith Key Cutting'});
    expect(o.responseText).toMatch(/callout/i); expect(o.responseText).toMatch(/arrival|ID|ownership/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('arrival pakka guarantee honest, no pricing dump',async()=>{
    const o=await B('locksmith arrival time pakka mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/arrival/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('free locksmith guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free locksmith callout ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain123 wagbreeze/saas variants',()=>{
  it('WagBreeze key price + callout, no hammock/shipping hijack',async()=>{
    const o=await W('key cutting price kitni hai per key aur callout fee kitni hai?');
    expect(o.responseText).toMatch(/per key|price/i); expect(o.responseText).toMatch(/callout/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + locksmith booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur locksmith booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/locksmith booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS locksmith capability, no pricing/privacy dump',async()=>{
    const o=await B('locksmith business ke liye BurFlow per key aur per lock price ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per key/i); expect(o.responseText).toMatch(/per lock/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business locksmith + pet store alag knowledge',async()=>{
    const o=await B('locksmith aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS callout arrival ID, no widget dump',async()=>{
    const o=await B('locksmith callout fee, arrival time aur ID ownership proof ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/callout/i); expect(o.responseText).toMatch(/arrival|ID|ownership/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS smart lock safe broken key, no pricing dump',async()=>{
    const o=await B('smart lock install, safe opening aur broken key extraction ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/smart lock/i); expect(o.responseText).toMatch(/safe|broken key/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (locksmith hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/locksmith booking|key cutting|smart lock/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain123 maths',()=>{
  it('visitor-premise per-key maths + callout honest',async()=>{
    const o=await B('agar key cutting $15 per key ho aur 4 keys hon to total kitna hoga, aur callout us me shamil hai kya?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/callout/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-lock maths + keys honest',async()=>{
    const o=await B('agar lock change $80 per lock ho aur 3 locks hon to total kitna hoga, aur keys us me shamil hain kya?');
    expect(o.responseText).toMatch(/240/); expect(o.responseText).toMatch(/keys|chabi/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-key maths',async()=>{
    const o=await S('key cutting 4 keys ka total kitna hoga?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-lock maths',async()=>{
    const o=await S('lock change 3 locks ka total kitna hoga?');
    expect(o.responseText).toMatch(/240/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated callout guard: maths only, no callout shape',async()=>{
    const o=await B('agar key cutting $15 per key ho aur 4 keys hon to total kitna hoga, callout nahi chahiye?');
    expect(o.responseText).toMatch(/60/);
    expect(o.responseText).not.toMatch(/callout[^.]*listed nahi/i);
  });
  it('negated keys guard: maths only, no keys shape',async()=>{
    const o=await B('agar lock change $80 per lock ho aur 3 locks hon to total kitna hoga, keys nahi chahiye?');
    expect(o.responseText).toMatch(/240/);
    expect(o.responseText).not.toMatch(/keys[^.]*listed nahi/i);
  });
});
describe('brain123 neighbour guards',()=>{
  it('escape room locked claustrophobia neighbour par locksmith shape NAHI',async()=>{
    const o=await B('escape room mein locked hona aur claustrophobia ka kya scene hai, scary hai kya?');
    expect(o.responseText).not.toMatch(/locksmith booking|key cutting|callout fee/i);
  });
  it('dog vest collar neighbour par locksmith shape NAHI',async()=>{
    const o=await W('dog collar aur cooling vest ka size kaise choose karna hai?');
    expect(o.responseText).not.toMatch(/locksmith booking|key cutting|callout fee/i);
  });
  it('hair salon neighbour par locksmith shape NAHI',async()=>{
    const o=await B('haircut karwana hai, barber available hai kya aaj?');
    expect(o.responseText).not.toMatch(/locksmith booking|key cutting|callout fee/i);
  });
  it('dry cleaning neighbour par locksmith shape NAHI',async()=>{
    const o=await B('dry cleaning karwani hai, shirt ki price kitni hai per item?');
    expect(o.responseText).not.toMatch(/locksmith booking|key cutting|callout fee/i);
  });
  it('home security alarm neighbour par locksmith shape NAHI',async()=>{
    const o=await B('home security alarm system lagwana hai, monitoring hoti hai kya?');
    expect(o.responseText).not.toMatch(/locksmith booking|key cutting|callout fee/i);
  });
  it('car mechanic neighbour par locksmith shape NAHI',async()=>{
    const o=await B('car mechanic se engine service karwani hai, price kitni hogi?');
    expect(o.responseText).not.toMatch(/locksmith booking|key cutting|callout fee/i);
  });
  it('dog vest exchange neighbour par locksmith shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/locksmith booking|key cutting|callout fee/i);
  });
  it('sick-dog vet line mehfooz (cross-vertical merge)',async()=>{
    const o=await W('mera dog beemar hai ulti kar raha hai, aur cooling vest exchange bhi karna hai size galat aa gaya?');
    expect(o.responseText).toMatch(/vet/i); expect(o.responseText).toMatch(/exchange/i);
  });
  it('Brain104 dual-maths mehfooz',async()=>{
    const o=await W('support worker $50 per hour hai 4 hours ka total kitna hoga, aur bouquet $85 per bouquet hai 6 bouquets ka total kitna hoga?');
    expect(o.responseText).toMatch(/200/); expect(o.responseText).toMatch(/510/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
