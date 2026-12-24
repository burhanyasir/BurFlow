import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const RC=['[Rock Climbing] Rock climbing A$25 per person.',
 '[Services] Climbing gym services.','[Hours] Climbing gym open Monday to Sunday 9am to 10pm.'].join('\n');
const RC_LISTED=RC+'\n[Climbing services] Rock climbing and bouldering are available at our climbing gym. Rock climbing prices per person and day pass prices are shown on our price list. Climbing session duration is explained on our climbing page. Climbing shoes and harness hire included or extra charge is explained on our gear page. Minimum age and weight limits for rock climbing are explained on our safety page. Beginner intro class and belay lesson are explained on our lessons page. Birthday party packages are explained on our parties page. Corporate events and group packages are explained on our events page. Monthly membership and lock-in contract terms are explained on our membership page. Booking deposit and cancellation policy are explained on our booking page. Peak and off-peak pricing is explained on our price list. Maximum group size for climbing sessions is explained on our booking page. Walk-ins and advance booking are explained on our booking page. Accessibility at our climbing gym is explained on our accessibility page. What to bring and clothing requirement is explained on our safety page. Rock climbing session bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,RC,{companyName:'Summit Climbing Gym',businessType:'Climbing Gym'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain129 — 2026-12-24 01:12 PKT: rock climbing /
 * bouldering gym completer, fresh vertical.
 * Rock-climb/bouldering non-test engine par bilkul
 * nahi tip 8979aa4d par, koi handler nahi.
 * Go-kart/paintball, bowling, escape room, gym
 * membership, dog vest sirf neighbours. Own-KB
 * line quoted jab listed, warna specific honest +
 * team route; invented price/duration/age/weight/
 * group max/deposit/free/guarantee/membership
 * kabhi nahi. */
describe('brain129 rock climbing core',()=>{
  it('rock climbing availability compound',async()=>{
    const o=await S('rock climbing available hai kya gym par, bouldering bhi hai kya?');
    expect(o.responseText).toMatch(/rock climbing/i); expect(o.responseText).toMatch(/bouldering|available/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('rock climbing price per person compound, no hammock hijack',async()=>{
    const o=await S('rock climbing session booking available hai kya, rock climbing price kitni hai per person?');
    expect(o.responseText).toMatch(/rock climbing/i); expect(o.responseText).toMatch(/per person|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('bouldering day pass price compound',async()=>{
    const o=await S('bouldering day pass price kitni hai, ek din ka rate kya hai?');
    expect(o.responseText).toMatch(/day pass|price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('session duration honest, duration invent NAHI',async()=>{
    const o=await S('rock climbing session duration kitna hota hai, kitni der climb kar sakte hain?');
    expect(o.responseText).toMatch(/duration|session/i);
    expect(o.responseText).not.toMatch(/duration pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('shoes harness hire included ya extra compound',async()=>{
    const o=await S('rock climbing mein climbing shoes aur harness hire shamil hain kya ya extra charge alag se hai?');
    expect(o.responseText).toMatch(/shoes/i); expect(o.responseText).toMatch(/harness/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum age weight limits honest, age/weight invent NAHI',async()=>{
    const o=await S('rock climbing ke liye minimum age aur weight limit kya hai bachon ke liye?');
    expect(o.responseText).toMatch(/minimum age|weight/i);
    expect(o.responseText).not.toMatch(/minimum age pakka \d|weight pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('beginner intro belay lesson compound',async()=>{
    const o=await S('rock climbing beginner ke liye intro class aur belay lesson milta hai kya?');
    expect(o.responseText).toMatch(/intro|belay|beginner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('birthday party packages compound',async()=>{
    const o=await S('climbing gym par birthday party packages milte hain kya bachon ke liye rock climbing ke liye?');
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/package/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate group packages compound',async()=>{
    const o=await S('bouldering gym par corporate events aur group packages ho sakte hain kya?');
    expect(o.responseText).toMatch(/corporate/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('monthly membership lock-in honest, membership invent NAHI',async()=>{
    const o=await S('rock climbing gym ki monthly membership price kitni hai aur lock-in contract hai kya?');
    expect(o.responseText).toMatch(/membership/i);
    expect(o.responseText).not.toMatch(/membership pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('booking deposit cancellation honest, deposit invent NAHI',async()=>{
    const o=await S('rock climbing session booking ke liye deposit kitna hai aur cancellation policy kya hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/cancellation/i);
    expect(o.responseText).not.toMatch(/deposit pakka \$?\d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('peak off-peak pricing honest',async()=>{
    const o=await S('rock climbing peak aur off-peak pricing mein farq hota hai kya, weekend rate alag hai kya?');
    expect(o.responseText).toMatch(/peak/i); expect(o.responseText).toMatch(/off-peak/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size max honest, max invent NAHI',async()=>{
    const o=await S('rock climbing session mein maximum group size kitna hota hai, kitne log ek session mein aa sakte hain?');
    expect(o.responseText).toMatch(/group size/i);
    expect(o.responseText).not.toMatch(/maximum pakka \d|group size pakka \d/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-ins vs booking compound',async()=>{
    const o=await S('bouldering ke liye walk-ins aa sakte hain kya ya pehle booking karni padti hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('accessibility honest',async()=>{
    const o=await S('rock climbing gym par accessibility hai kya, wheelchair access milta hai kya?');
    expect(o.responseText).toMatch(/accessibility|wheelchair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('what to bring clothing compound',async()=>{
    const o=await S('rock climbing ke liye what to bring aur clothing requirement kya hai, kya pehen kar aana hai?');
    expect(o.responseText).toMatch(/what to bring|clothing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('session booking compound',async()=>{
    const o=await S('rock climbing session booking kar sakte hain kya kal shaam ke liye?');
    expect(o.responseText).toMatch(/session booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed shoes age membership quoted',async()=>{
    const o=await ask('rock climbing shoes harness shamil, minimum age aur monthly membership sab bata dein?',RC_LISTED,{companyName:'Summit Climbing Gym',businessType:'Climbing Gym'});
    expect(o.responseText).toMatch(/shoes/i); expect(o.responseText).toMatch(/minimum age|membership/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed birthday deposit walk-ins quoted',async()=>{
    const o=await ask('rock climbing birthday party packages, booking deposit aur walk-ins sab bata dein?',RC_LISTED,{companyName:'Summit Climbing Gym',businessType:'Climbing Gym'});
    expect(o.responseText).toMatch(/birthday party/i); expect(o.responseText).toMatch(/deposit|walk-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain129 climbing terms',()=>{
  it('free climb guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free rock climbing session ya free bouldering day pass ki guarantee mangne wale climbing gym visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('top guarantee honest, no pricing dump',async()=>{
    const o=await B('rock climbing mein top tak pohanchne ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/top|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/top pakka pohanch|guarantee pakka milti hai/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain129 wagbreeze/saas variants',()=>{
  it('WagBreeze climbing price + shoes, no hammock/shipping hijack',async()=>{
    const o=await W('rock climbing price kitni hai per person aur climbing shoes shamil hain kya?');
    expect(o.responseText).toMatch(/per person|price/i); expect(o.responseText).toMatch(/shoes/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + climbing session booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur rock climbing session booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/session booking|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS climbing gym capability, no pricing/privacy dump',async()=>{
    const o=await B('rock climbing gym ke liye BurFlow per person price aur shoes hire ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per person/i); expect(o.responseText).toMatch(/shoes/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business climbing gym + pet store alag knowledge',async()=>{
    const o=await B('rock climbing gym aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS age deposit membership, no widget dump',async()=>{
    const o=await B('rock climbing minimum age, booking deposit aur monthly membership ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/minimum age/i); expect(o.responseText).toMatch(/deposit|membership/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS bouldering duration birthday, no pricing dump',async()=>{
    const o=await B('climbing gym bouldering day pass, session duration aur birthday party packages ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/bouldering|day pass/i); expect(o.responseText).toMatch(/duration|birthday party/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (climbing hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/session booking|rock climbing price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS pricing plan sawal climbing hijack NAHI',async()=>{
    const o=await B('BurFlow pricing plans kitne hain, Starter plan price kitni hai per month?');
    expect(o.responseText).not.toMatch(/session booking|shoes hire|bouldering day pass/i);
  });
  it('SaaS trial sawal climbing hijack NAHI',async()=>{
    const o=await B('BurFlow ka free trial milta hai kya, trial kitne din ka hai?');
    expect(o.responseText).not.toMatch(/session booking|shoes hire|harness/i);
  });
  it('SaaS privacy sawal climbing hijack NAHI',async()=>{
    const o=await B('BurFlow privacy policy kya hai, customer data kaise rakha jata hai?');
    expect(o.responseText).not.toMatch(/session booking|shoes hire|bouldering/i);
  });
  it('SaaS human handoff sawal climbing hijack NAHI',async()=>{
    const o=await B('widget se human handoff ho sakta hai kya jab jawab na mile?');
    expect(o.responseText).not.toMatch(/session booking|shoes hire|harness/i);
  });
  it('WagBreeze hammock shipping sawal climbing hijack NAHI',async()=>{
    const o=await W('dog car hammock price kitni hai aur shipping free hai kya Australia mein?');
    expect(o.responseText).not.toMatch(/session booking|shoes hire|bouldering/i);
  });
});
describe('brain129 maths',()=>{
  it('visitor-premise per-person maths + shoes honest',async()=>{
    const o=await B('agar rock climbing $25 per person ho aur 4 people hon to total kitna hoga, aur climbing shoes us me shamil hain kya?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).toMatch(/shoes/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise day-pass maths + harness honest',async()=>{
    const o=await B('agar bouldering day pass $18 per person ho aur 3 people hon to total kitna hoga, aur harness shamil hai kya?');
    expect(o.responseText).toMatch(/54/); expect(o.responseText).toMatch(/harness/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 4 people',async()=>{
    const o=await S('rock climbing 4 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/100/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths 2 people',async()=>{
    const o=await S('rock climbing 2 people ka total kitna hoga?');
    expect(o.responseText).toMatch(/50/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated shoes guard: maths only, no shoes shape',async()=>{
    const o=await B('agar rock climbing $25 per person ho aur 4 people hon to total kitna hoga, shoes nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/shoes[^.]*listed nahi/i);
  });
  it('negated harness guard: maths only, no harness shape',async()=>{
    const o=await B('agar rock climbing $25 per person ho aur 4 people hon to total kitna hoga, harness nahi chahiye?');
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/harness[^.]*listed nahi/i);
  });
});
describe('brain129 neighbour guards',()=>{
  it('go kart neighbour par climbing shape NAHI',async()=>{
    const o=await B('go kart race booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/shoes hire|bouldering day pass|belay/i);
  });
  it('bowling neighbour par climbing shape NAHI',async()=>{
    const o=await B('bowling lane booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/shoes hire|bouldering|belay/i);
  });
  it('escape room neighbour par climbing shape NAHI',async()=>{
    const o=await B('escape room booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/shoes hire|bouldering|harness/i);
  });
  it('gym membership neighbour par climbing shape NAHI',async()=>{
    const o=await B('gym monthly membership price kitni hai aur lock-in contract hai kya?');
    expect(o.responseText).not.toMatch(/shoes hire|bouldering|belay/i);
  });
  it('dog vest exchange neighbour par climbing shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/shoes hire|bouldering|harness/i);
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
