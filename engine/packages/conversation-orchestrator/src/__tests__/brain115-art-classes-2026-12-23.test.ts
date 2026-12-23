import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const ART=['[Art lesson] Art lesson A$40 per lesson.','[Term fee] Art term fee A$320 per term.',
 '[Services] Art classes for children and adults.','[Hours] Art studio open Monday to Saturday 9am to 6pm.'].join('\n');
const ART_LISTED=ART+'\n[Art services] We offer kids art classes for children. Art classes start from 5 years of age. Adult art classes are available for adults. Beginner art classes are available. Painting classes are available in our studio. Drawing classes are available in our studio. Pottery classes are available in our studio. Ceramics classes are available in our studio. Clay classes are available in our studio. Term fees are shown on our fees page. Sibling discounts are shown on our fees page. Art materials are provided in class. Paints brushes canvas and aprons are provided in class. Students can bring their own materials. Make-up art classes are available for missed classes. Please give 24 hours notice for a make-up class. Our art teachers are qualified. Teachers hold a working with children check. A trial art class is available for new students. Group art classes run each week. Private art lessons are available by appointment. Birthday art parties are available at our studio. Portfolio preparation classes are available. We never guarantee art school admission or how quickly a student learns drawing. Students take their artwork home. Pottery pieces are fired in our kiln. Kiln firing times are shown on our studio page.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,ART,{companyName:'ColourKids Art Studio',businessType:'Art School'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain115 — 2026-12-23 14:32 PKT: fresh class art
 * classes (art class/pottery/ceramics/drawing/cooking
 * class/chess 0 hits tip 33d703b; painting sirf house-
 * painting trade wall patch/primer + translation dict
 * mein tha — house painter par art shape NAHI, painting
 * class par wall dump NAHI; neighbours kids coding,
 * childcare, swim, music, dance, tutoring, dog vest).
 * Generic core: own-KB line quoted jab listed, warna
 * specific honest + team route; invented price/fee/
 * guarantee/free/timeframe/age kabhi nahi. */
describe('brain115 art classes core',()=>{
  it('kids art classes + starting age compound, no hammock hijack',async()=>{
    const o=await S('bachon ke liye kids art classes milti hain kya, art classes kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/art/i); expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('adult + beginner art classes compound',async()=>{
    const o=await S('adult art classes bhi hain kya, beginner art classes bhi milti hain kya?');
    expect(o.responseText).toMatch(/adult/i); expect(o.responseText).toMatch(/beginner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('painting + drawing mediums compound, no wall-painting dump',async()=>{
    const o=await S('painting classes hain kya studio mein, drawing classes bhi hoti hain kya?');
    expect(o.responseText).toMatch(/painting/i); expect(o.responseText).toMatch(/drawing/i);
    expect(o.responseText).not.toMatch(/wall patching|primer|peeling/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pottery ceramics clay compound',async()=>{
    const o=await S('pottery classes hain kya, ceramics aur clay classes bhi hoti hain kya studio mein?');
    expect(o.responseText).toMatch(/pottery/i); expect(o.responseText).toMatch(/ceramics/i);
    expect(o.responseText).toMatch(/clay/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('term fee + sibling discount pakka compound, no neighbour term-fee label',async()=>{
    const o=await S('art class ki term fee kitni hai, sibling discount milta hai kya pakka?');
    expect(o.responseText).toMatch(/term fee/i); expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(/swimming term fee|tennis ki term fee|horse riding term fee|coding term fee/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('materials provided vs bring own compound',async()=>{
    const o=await S('art materials provided hote hain kya class mein, ya bacha apne materials laya kare?');
    expect(o.responseText).toMatch(/materials/i); expect(o.responseText).toMatch(/apne|own/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('paints brushes canvas apron compound',async()=>{
    const o=await S('paints aur brushes milte hain kya art class mein, canvas aur apron bhi diya jata hai kya?');
    expect(o.responseText).toMatch(/paints|brushes/i); expect(o.responseText).toMatch(/canvas|apron/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('portfolio + art school admission guarantee honest',async()=>{
    const o=await S('portfolio preparation classes hain kya, art school admission ki guarantee milti hai kya?');
    expect(o.responseText).toMatch(/portfolio/i); expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('drawing seekhne guarantee honest, no timeframe promise',async()=>{
    const o=await S('bacha drawing seekh jayega is ki guarantee hai kya, kitne time mein seekh jayega art class mein?');
    expect(o.responseText).toMatch(/drawing/i); expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('artwork take home + kiln firing timeframe honest compound',async()=>{
    const o=await S('bacha apna artwork ghar le ja sakta hai kya, pottery kiln firing mein kitna time lagta hai?');
    expect(o.responseText).toMatch(/artwork/i); expect(o.responseText).toMatch(/kiln/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed kids painting pottery materials quoted',async()=>{
    const o=await ask('kids art classes, painting classes, pottery classes aur art materials provided sab bata dein?',ART_LISTED,{companyName:'ColourKids Art Studio',businessType:'Art School'});
    expect(o.responseText).toMatch(/kids art/i); expect(o.responseText).toMatch(/painting classes/i);
    expect(o.responseText).toMatch(/pottery/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed adult beginner drawing age quoted',async()=>{
    const o=await ask('adult art classes, beginner art classes, drawing classes aur art classes kis age se shuru hoti hain sab bata dein?',ART_LISTED,{companyName:'ColourKids Art Studio',businessType:'Art School'});
    expect(o.responseText).toMatch(/adult/i); expect(o.responseText).toMatch(/beginner/i);
    expect(o.responseText).toMatch(/5 years/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain115 art classes terms',()=>{
  it('make-up class + notice compound, no invented notice',async()=>{
    const o=await S('art class miss ho jaye to make-up art class milti hai kya, kitni notice deni padti hai?');
    expect(o.responseText).toMatch(/make-up/i); expect(o.responseText).toMatch(/notice/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/\b24 hours notice\b/i);
  });
  it('art teacher qualified + working with children check compound',async()=>{
    const o=await S('art teacher qualified hai kya, working with children check bhi hai kya teachers ke paas?');
    expect(o.responseText).toMatch(/teacher/i); expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trial art class + group vs private compound, no invented free',async()=>{
    const o=await S('trial art class milti hai kya pehle, group art classes bhi hain kya ya sirf private art lessons?');
    expect(o.responseText).toMatch(/trial/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).toMatch(/private/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/free trial/i);
  });
  it('birthday art party compound',async()=>{
    const o=await S('bachon ke liye birthday art party hoti hai kya studio mein, art party book kar sakte hain kya?');
    expect(o.responseText).toMatch(/birthday/i); expect(o.responseText).toMatch(/art party/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed trial teacher birthday kiln quoted',async()=>{
    const o=await ask('trial art class, qualified art teachers, birthday art parties aur kiln firing sab bata dein?',ART_LISTED,{companyName:'ColourKids Art Studio',businessType:'Art School'});
    expect(o.responseText).toMatch(/trial/i); expect(o.responseText).toMatch(/teachers are qualified/i);
    expect(o.responseText).toMatch(/birthday/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain115 wagbreeze/saas variants',()=>{
  it('WagBreeze kids art age, no hammock hijack',async()=>{
    const o=await W('bachon ke liye kids art classes milti hain kya, art classes kis age se shuru hoti hain?');
    expect(o.responseText).toMatch(/art/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('WagBreeze vest exchange + art class book compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur art class book bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/art/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS art studio capability, no pricing dump',async()=>{
    const o=await B('art studio ke liye BurFlow bachon ki art aur pottery classes ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/art/i); expect(o.responseText).toMatch(/pottery/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business art studio + pet store alag knowledge',async()=>{
    const o=await B('art studio aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS drawing guarantee honest, no pricing dump',async()=>{
    const o=await B('bacha kitne time mein drawing seekh jayega is ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i); expect(o.responseText).toMatch(/drawing/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS trial art + group private, no SaaS trial-plan/install dump',async()=>{
    const o=await B('trial art class aur group vs private art class ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/trial/i); expect(o.responseText).toMatch(/group|private/i);
    expect(o.responseText).not.toMatch(/there is no trial|embed snippet/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('SaaS install no-coding jawab mehfooz (art hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/kids art|pottery|painting classes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain115 maths',()=>{
  it('visitor-premise per-lesson maths + make-up honest',async()=>{
    const o=await B('agar art lesson $40 per lesson ho aur 8 lessons hon to total kitna hoga, aur make-up class us me shamil hai kya?');
    expect(o.responseText).toMatch(/320/); expect(o.responseText).toMatch(/make-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise term fee maths 2 bachon + sibling honest',async()=>{
    const o=await B('agar art term fee $320 ho aur 2 bachon ke liye lena ho to total kitna hoga, aur sibling discount us me shamil hai kya?');
    expect(o.responseText).toMatch(/640/); expect(o.responseText).toMatch(/sibling discount/i);
    expect(o.responseText).not.toMatch(/swimming term fee|coding term fee/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-lesson maths',async()=>{
    const o=await S('art lessons 8 lessons ka total kitna hoga?');
    expect(o.responseText).toMatch(/320/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-term maths 2 bachon',async()=>{
    const o=await S('art term fee 2 bachon ka total kitna hoga?');
    expect(o.responseText).toMatch(/640/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated make-up guard: maths only, no make-up shape',async()=>{
    const o=await B('agar art lesson $40 per lesson ho aur 8 lessons hon to total kitna hoga, make-up class nahi chahiye?');
    expect(o.responseText).toMatch(/320/);
    expect(o.responseText).not.toMatch(/make-up class[^.]*listed nahi/i);
  });
  it('negated sibling guard: maths only, no sibling shape',async()=>{
    const o=await B('agar art term fee $320 ho aur 2 bachon ke liye lena ho to total kitna hoga, sibling discount nahi chahiye?');
    expect(o.responseText).toMatch(/640/);
    expect(o.responseText).not.toMatch(/sibling discount[^.]*listed nahi/i);
  });
});
describe('brain115 neighbour guards',()=>{
  it('house painting trade par art shape NAHI',async()=>{
    const o=await B('ghar ki painting mein pehle wall patching aur primer shamil hota hai kya, paint peeling ki guarantee milti hai kya?');
    expect(o.responseText).not.toMatch(/kids art|pottery|art classes|drawing classes/i);
  });
  it('kids coding neighbour par art shape NAHI',async()=>{
    const o=await B('bachon ke liye kids coding classes milti hain kya, coding kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/kids art|pottery|painting classes/i);
  });
  it('childcare neighbour par art shape NAHI',async()=>{
    const o=await B('childcare enrolment kis age se shuru hoti hai, babies aur toddlers rooms hain kya?');
    expect(o.responseText).not.toMatch(/kids art|pottery|painting classes/i);
  });
  it('swim neighbour par art shape NAHI',async()=>{
    const o=await B('bachon ke liye swimming lessons milte hain kya, squad training kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/kids art|pottery|painting classes/i);
  });
  it('music neighbour par art shape NAHI',async()=>{
    const o=await B('bachon ke liye piano lessons milte hain kya, music lessons kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/kids art|pottery|painting classes/i);
  });
  it('dance neighbour par art shape NAHI',async()=>{
    const o=await B('bachon ke liye ballet classes milti hain kya, dance classes kis age se shuru hoti hain?');
    expect(o.responseText).not.toMatch(/kids art|pottery|painting classes/i);
  });
  it('tutoring neighbour par art shape NAHI',async()=>{
    const o=await B('bachon ke liye maths tutoring milti hai kya, tutoring kis age se shuru hoti hai?');
    expect(o.responseText).not.toMatch(/kids art|pottery|painting classes/i);
  });
  it('dog vest neighbour par art shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/kids art|pottery|painting classes/i);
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
