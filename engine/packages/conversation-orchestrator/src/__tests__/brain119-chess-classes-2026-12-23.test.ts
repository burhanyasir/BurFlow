import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CHESS=['[Chess class] Chess class A$40 per person.','[Private chess lesson] Private chess lesson A$80 per class.',
 '[Services] Chess classes and chess coaching.','[Hours] Chess academy open Monday to Saturday 9am to 8pm.'].join('\n');
const CHESS_LISTED=CHESS+'\n[Chess academy services] Chess classes are available at our chess academy. Kids chess classes are shown on our timetable page. The starting age for kids chess is shown on our timetable page. Adult beginner chess classes are shown on our timetable page. Online chess classes are shown on our timetable page. In-person chess classes are shown on our timetable page. Private chess lessons can be arranged with our team. Group chess classes are shown on our timetable page. Our chess coaches are qualified coaches. Coach ratings and titles are shown on our team page. Tournament preparation is shown on our tournaments page. Tournament entry is explained on our tournaments page. Rating improvement is explained on our coaching page. Trial chess lessons are shown on our timetable page. Chess boards and pieces are provided in chess classes. Bringing your own chess board is explained on our classes page. Chess class duration is shown on our timetable page. Chess class schedule is shown on our timetable page. Chess homework and puzzles are explained on our classes page. Working with children checks for kids chess coaches are explained on our team page. Birthday chess parties can be arranged with our team. Team chess events can be arranged with our team. Chess class fees are shown on our fees page. Chess class bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,CHESS,{companyName:'Checkmate Chess Academy',businessType:'Chess Classes'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain119 — 2026-12-23 16:53 PKT: fresh class chess
 * classes / chess coaching (chess class/coach/club/
 * tournament/rating/grandmaster/checkmate/lesson/
 * academy/kids chess/board 0 non-test tip e6f2cdf,
 * chess sirf Brain115 comment mein, word-boundary fide
 * 0 — 214 hits conFIDEence/confidential false positive;
 * neighbours kids coding, music/dance/art/cooking
 * classes, tutoring, dog vest par chess shape NAHI).
 * Generic core: own-KB line quoted jab listed, warna
 * specific honest + team route; invented fee/guarantee/
 * free/timeframe/age/rating/title kabhi nahi. */
describe('brain119 chess classes core',()=>{
  it('chess classes availability + class fee compound, no hammock hijack',async()=>{
    const o=await S('chess classes milti hain kya, class fee per person kitni hai?');
    expect(o.responseText).toMatch(/chess class/i); expect(o.responseText).toMatch(/class fee|fee/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('kids chess + starting age compound honest',async()=>{
    const o=await S('bachon ke liye kids chess classes hain kya, starting age kitni hai?');
    expect(o.responseText).toMatch(/kids chess/i); expect(o.responseText).toMatch(/starting age|age/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('adult beginner + online vs in-person compound',async()=>{
    const o=await S('adult beginner chess classes hoti hain kya, online chess class milti hai ya in-person aana padta hai?');
    expect(o.responseText).toMatch(/beginner/i); expect(o.responseText).toMatch(/online/i);
    expect(o.responseText).toMatch(/in-person/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('private 1-on-1 vs group chess class compound',async()=>{
    const o=await S('private chess lesson 1-on-1 le sakte hain kya, ya group chess class hi hoti hai?');
    expect(o.responseText).toMatch(/private/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('coach qualification + rating title honest, title invent NAHI',async()=>{
    const o=await S('chess coach qualified hai kya, coach ka rating aur title kya hai, grandmaster hai kya?');
    expect(o.responseText).toMatch(/coach/i); expect(o.responseText).toMatch(/rating|title/i);
    expect(o.responseText).not.toMatch(/grandmaster coach hai|rated 2\d00|rating 2\d00/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('tournament preparation + tournament entry compound',async()=>{
    const o=await S('chess tournament preparation karwate hain kya, tournament entry bhi karwa dete hain kya?');
    expect(o.responseText).toMatch(/tournament preparation/i); expect(o.responseText).toMatch(/tournament entry/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rating improvement guarantee honest, guarantee invent NAHI',async()=>{
    const o=await S('chess class se rating improvement ki pakka guarantee hai kya?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/pakka guarantee hai|guaranteed rating/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('trial lesson honest, free invent NAHI',async()=>{
    const o=await S('chess class se pehle trial lesson milta hai kya?');
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).not.toMatch(/free trial lesson (hai|milta|milti)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('board pieces provided vs bring own compound',async()=>{
    const o=await S('chess class mein board aur pieces provided hote hain kya ya apna board lana padta hai?');
    expect(o.responseText).toMatch(/board/i); expect(o.responseText).toMatch(/pieces|apna board|bring/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('class duration + schedule compound',async()=>{
    const o=await S('chess class duration kitni hoti hai, schedule kya hai haftay mein?');
    expect(o.responseText).toMatch(/duration/i); expect(o.responseText).toMatch(/schedule/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('homework puzzles + working with children check compound',async()=>{
    const o=await S('kids chess mein homework aur puzzles milte hain kya, coach ka working with children check hota hai kya?');
    expect(o.responseText).toMatch(/homework|puzzles/i); expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday chess party + team event compound',async()=>{
    const o=await S('birthday chess party kar sakte hain kya, team event ke liye chess class bhi hoti hai kya?');
    expect(o.responseText).toMatch(/birthday/i); expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed board trial homework quoted',async()=>{
    const o=await ask('chess board pieces provided, trial lesson aur homework puzzles sab bata dein?',CHESS_LISTED,{companyName:'Checkmate Chess Academy',businessType:'Chess Classes'});
    expect(o.responseText).toMatch(/boards and pieces are provided/i); expect(o.responseText).toMatch(/homework/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain119 chess terms',()=>{
  it('listed kids age duration schedule quoted',async()=>{
    const o=await ask('kids chess starting age, class duration aur schedule sab bata dein?',CHESS_LISTED,{companyName:'Checkmate Chess Academy',businessType:'Chess Classes'});
    expect(o.responseText).toMatch(/starting age/i); expect(o.responseText).toMatch(/schedule/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed private group tournament quoted',async()=>{
    const o=await ask('private chess lesson, group chess class, tournament preparation aur tournament entry sab bata dein?',CHESS_LISTED,{companyName:'Checkmate Chess Academy',businessType:'Chess Classes'});
    expect(o.responseText).toMatch(/private chess/i); expect(o.responseText).toMatch(/tournament entry/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rating guarantee pakka honest, no generic garanti dump',async()=>{
    const o=await B('chess class se rating improvement ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('class fee pakka honest, no human handoff hijack',async()=>{
    const o=await B('chess class fee pakka mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/class fee|fee/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain119 wagbreeze/saas variants',()=>{
  it('WagBreeze chess class fee + board, no hammock/shipping hijack',async()=>{
    const o=await W('chess classes milti hain kya, class fee kitni hai aur board provided hota hai kya?');
    expect(o.responseText).toMatch(/class fee|fee/i); expect(o.responseText).toMatch(/board/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + chess class booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur chess class booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/chess class booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS chess academy capability, no pricing/privacy dump',async()=>{
    const o=await B('chess academy business ke liye BurFlow class fee aur board provided ke sawal handle karega kya, fee invent kiye baghair?');
    expect(o.responseText).toMatch(/class fee|fee/i); expect(o.responseText).toMatch(/board/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business chess academy + pet store alag knowledge',async()=>{
    const o=await B('chess academy aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS kids chess age + working with children, no widget dump',async()=>{
    const o=await B('kids chess starting age aur working with children check ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/starting age|age/i); expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS online in-person private group, no pricing dump',async()=>{
    const o=await B('online chess class, in-person chess class, private chess lesson aur group chess class ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/online/i); expect(o.responseText).toMatch(/private/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS tournament rating trial, no trial-plan/pricing dump',async()=>{
    const o=await B('chess tournament preparation, coach rating aur trial lesson ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/tournament/i); expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).not.toMatch(/there is no trial/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (chess hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/kids chess|chess class fee|chess board/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain119 maths',()=>{
  it('visitor-premise per-person maths + board honest',async()=>{
    const o=await B('agar chess class $40 per person ho aur 4 persons hon to total kitna hoga, aur board provided us me shamil hai kya?');
    expect(o.responseText).toMatch(/160/); expect(o.responseText).toMatch(/board/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-class maths + trial honest',async()=>{
    const o=await B('agar private chess lesson $80 per class ho aur 3 classes hon to total kitna hoga, aur trial lesson us me shamil hai kya?');
    expect(o.responseText).toMatch(/240/); expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths',async()=>{
    const o=await S('chess class 4 persons ka total kitna hoga?');
    expect(o.responseText).toMatch(/160/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-class maths',async()=>{
    const o=await S('private chess lesson 3 classes ka total kitna hoga?');
    expect(o.responseText).toMatch(/240/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated board guard: maths only, no board shape',async()=>{
    const o=await B('agar chess class $40 per person ho aur 4 persons hon to total kitna hoga, board nahi chahiye?');
    expect(o.responseText).toMatch(/160/);
    expect(o.responseText).not.toMatch(/board[^.]*listed nahi/i);
  });
  it('negated trial guard: maths only, no trial shape',async()=>{
    const o=await B('agar private chess lesson $80 per class ho aur 3 classes hon to total kitna hoga, trial nahi chahiye?');
    expect(o.responseText).toMatch(/240/);
    expect(o.responseText).not.toMatch(/trial[^.]*listed nahi/i);
  });
});
describe('brain119 neighbour guards',()=>{
  it('kids coding neighbour par chess shape NAHI',async()=>{
    const o=await B('bachon ke liye kids coding classes milti hain kya, scratch aur python sikhate hain kya?');
    expect(o.responseText).not.toMatch(/kids chess|chess class booking|chess board/i);
  });
  it('music lessons neighbour par chess shape NAHI',async()=>{
    const o=await B('piano music lessons milte hain kya, trial lesson aur practice homework hota hai kya?');
    expect(o.responseText).not.toMatch(/kids chess|chess class|chess board/i);
  });
  it('dance studio neighbour par chess shape NAHI',async()=>{
    const o=await B('bachon ke liye dance classes milti hain kya, group class aur private lesson hota hai kya?');
    expect(o.responseText).not.toMatch(/kids chess|chess class|chess board/i);
  });
  it('art classes neighbour par chess shape NAHI',async()=>{
    const o=await B('bachon ke liye kids art classes milti hain kya, paints aur apron provided hote hain kya?');
    expect(o.responseText).not.toMatch(/kids chess|chess class|chess board/i);
  });
  it('cooking classes neighbour par chess shape NAHI',async()=>{
    const o=await B('cooking classes milti hain kya, ingredients provided hote hain kya?');
    expect(o.responseText).not.toMatch(/kids chess|chess class booking|chess board/i);
  });
  it('tutoring neighbour par chess shape NAHI',async()=>{
    const o=await B('maths tutoring milti hai kya, exam marks ki guarantee hai kya aur homework milta hai kya?');
    expect(o.responseText).not.toMatch(/kids chess|chess class|chess board/i);
  });
  it('dog vest neighbour par chess shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/kids chess|chess class booking|chess board/i);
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
