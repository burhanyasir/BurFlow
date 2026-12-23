import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const ESCAPE=['[Escape room] Escape room A$45 per person.','[Private escape room] Private escape room A$180 per room.',
 '[Services] Escape rooms and puzzle rooms.','[Hours] Escape room venue open Monday to Sunday 10am to 10pm.'].join('\n');
const ESCAPE_LISTED=ESCAPE+'\n[Escape room services] Escape rooms are available at our venue. Escape room themes are shown on our rooms page. Escape room prices are shown on our pricing page. Escape room group sizes are shown on our booking page. Escape room duration is explained on our rooms page. Escape room difficulty levels are shown on our rooms page. Age limits for escape rooms are shown on our policy page. Private escape room bookings are explained on our booking page. Escape room hints are explained on our FAQ page. Scary escape room themes are shown on our rooms page. Wheelchair access for escape rooms is explained on our venue page. Corporate escape room events are explained on our events page. Escape room birthday parties are explained on our events page. Escape room deposits are explained on our booking page. Escape room bookings can be made with our team. Late arrival and rescheduling for escape rooms is explained on our booking page. Escape room gift vouchers are shown on our gift page.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,ESCAPE,{companyName:'Puzzle House Escape Rooms',businessType:'Escape Room Venue'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain121 — 2026-12-23 18:32 PKT: fresh class escape
 * room / puzzle room venue (escape room/puzzle room/
 * game master/difficulty level/private room/clue 0
 * non-test tip f559bdf; hint sirf llmCtaHint variable,
 * team building cooking completer neighbour, lock-in
 * gym contract neighbour; neighbours bowling/laser
 * tag/mini golf/cooking team building/chess/tattoo/
 * dog vest par escape shape NAHI). Generic core:
 * own-KB line quoted jab listed, warna specific honest
 * + team route; invented price/deposit/age/free/
 * guarantee/duration/group size/difficulty kabhi nahi. */
describe('brain121 escape room core',()=>{
  it('escape room availability + price per person compound, no hammock hijack',async()=>{
    const o=await S('escape rooms milte hain kya, escape room price kitna hai per person?');
    expect(o.responseText).toMatch(/escape room/i); expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('themes + difficulty beginner compound',async()=>{
    const o=await S('escape room themes konsay hain, difficulty level beginner ke liye easy room milta hai kya?');
    expect(o.responseText).toMatch(/theme/i); expect(o.responseText).toMatch(/difficulty|beginner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size players + duration compound, size/duration invent NAHI',async()=>{
    const o=await S('escape room mein group size kitne players ho sakte hain, duration kitni der hoti hai?');
    expect(o.responseText).toMatch(/group|players/i); expect(o.responseText).toMatch(/duration|der/i);
    expect(o.responseText).not.toMatch(/2 se 6 players|60 minutes hoti hai pakka|ek ghanta pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('age limit kids pakka honest, age invent NAHI',async()=>{
    const o=await S('escape room ke liye age limit pakka kya hai, bachay aa sakte hain kya?');
    expect(o.responseText).toMatch(/age|bach/i);
    expect(o.responseText).not.toMatch(/\b12 saal\b|\b16 saal\b|\b18 saal\b/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('private booking vs strangers share compound',async()=>{
    const o=await S('escape room private booking hoti hai kya ya strangers ke saath share karna padta hai?');
    expect(o.responseText).toMatch(/private/i); expect(o.responseText).toMatch(/stranger|share/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hints clues game master compound, unlimited invent NAHI',async()=>{
    const o=await S('escape room mein hints aur clues milte hain kya, game master madad karta hai kya?');
    expect(o.responseText).toMatch(/hint|clue/i); expect(o.responseText).toMatch(/game master|madad/i);
    expect(o.responseText).not.toMatch(/unlimited hints (hain|milte hain pakka)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('scary horror theme + claustrophobia locked honest, safety guarantee NAHI',async()=>{
    const o=await S('scary horror escape room hai kya, claustrophobia wale ke liye andar locked to nahi ho jate pakka?');
    expect(o.responseText).toMatch(/scary|horror/i); expect(o.responseText).toMatch(/claustrophobia|locked/i);
    expect(o.responseText).not.toMatch(/bilkul safe hai pakka|locked nahi hote pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wheelchair accessibility honest',async()=>{
    const o=await S('escape room wheelchair accessible hai kya?');
    expect(o.responseText).toMatch(/wheelchair|accessible/i);
    expect(o.responseText).not.toMatch(/fully wheelchair accessible hai pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('corporate team building + birthday party compound',async()=>{
    const o=await S('corporate team building ke liye escape room event ho sakta hai kya, birthday party bhi hoti hai kya?');
    expect(o.responseText).toMatch(/corporate|team building/i); expect(o.responseText).toMatch(/birthday/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit + booking compound, deposit invent NAHI',async()=>{
    const o=await S('escape room booking ke liye deposit kitna dena padta hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/booking/i);
    expect(o.responseText).not.toMatch(/deposit \$?\d+ hai|deposit free hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('late arrival + reschedule cancel compound',async()=>{
    const o=await S('escape room late arrival ho jaye to kya hota hai, reschedule ya cancel ho sakta hai kya?');
    expect(o.responseText).toMatch(/late/i); expect(o.responseText).toMatch(/reschedule|cancel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('gift voucher honest',async()=>{
    const o=await S('escape room gift voucher milta hai kya?');
    expect(o.responseText).toMatch(/gift voucher/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('escape pakka guarantee honest, escape guarantee NAHI',async()=>{
    const o=await S('escape room se pakka escape karne ki guarantee hai kya?');
    expect(o.responseText).toMatch(/escape|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/pakka escape kar lenge|guaranteed escape hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed themes difficulty hints quoted',async()=>{
    const o=await ask('escape room themes, difficulty level aur hints sab bata dein?',ESCAPE_LISTED,{companyName:'Puzzle House Escape Rooms',businessType:'Escape Room Venue'});
    expect(o.responseText).toMatch(/themes are shown/i); expect(o.responseText).toMatch(/hints/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain121 escape terms',()=>{
  it('listed corporate birthday gift voucher quoted',async()=>{
    const o=await ask('corporate escape room event, birthday party aur gift voucher sab bata dein?',ESCAPE_LISTED,{companyName:'Puzzle House Escape Rooms',businessType:'Escape Room Venue'});
    expect(o.responseText).toMatch(/corporate/i); expect(o.responseText).toMatch(/gift voucher/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('age limit pakka honest, no pricing dump',async()=>{
    const o=await B('escape room age limit pakka mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/age/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('group size pakka honest, no human handoff hijack',async()=>{
    const o=await B('escape room group size players pakka mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/group|players/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain121 wagbreeze/saas variants',()=>{
  it('WagBreeze escape price + deposit, no hammock/shipping hijack',async()=>{
    const o=await W('escape rooms milte hain kya, escape room price kitna hai aur deposit kitna hai?');
    expect(o.responseText).toMatch(/price/i); expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + escape booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur escape room booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/escape room booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS escape room capability, no pricing/privacy dump',async()=>{
    const o=await B('escape room business ke liye BurFlow escape room price aur deposit ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/price/i); expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business escape room + pet store alag knowledge',async()=>{
    const o=await B('escape room aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS age limit + wheelchair, no widget dump',async()=>{
    const o=await B('escape room age limit aur wheelchair accessibility ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/age/i); expect(o.responseText).toMatch(/wheelchair/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS themes difficulty hints corporate, no pricing dump',async()=>{
    const o=await B('escape room themes, difficulty level, hints aur corporate team building ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/theme/i); expect(o.responseText).toMatch(/corporate|team building/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS private strangers late reschedule, no trial-plan/pricing dump',async()=>{
    const o=await B('escape room private booking strangers share, late arrival aur reschedule ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/private/i); expect(o.responseText).toMatch(/late|reschedule/i);
    expect(o.responseText).not.toMatch(/there is no trial/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (escape hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/escape room booking|escape room themes|gift voucher/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain121 maths',()=>{
  it('visitor-premise per-person maths + deposit honest',async()=>{
    const o=await B('agar escape room $45 per person ho aur 4 persons hon to total kitna hoga, aur deposit us me shamil hai kya?');
    expect(o.responseText).toMatch(/180/); expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-room maths + hints honest',async()=>{
    const o=await B('agar private escape room $180 per room ho aur 2 rooms hon to total kitna hoga, aur hints us me shamil hain kya?');
    expect(o.responseText).toMatch(/360/); expect(o.responseText).toMatch(/hint/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths',async()=>{
    const o=await S('escape room 4 persons ka total kitna hoga?');
    expect(o.responseText).toMatch(/180/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-room maths',async()=>{
    const o=await S('private escape room 2 rooms ka total kitna hoga?');
    expect(o.responseText).toMatch(/360/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated deposit guard: maths only, no deposit shape',async()=>{
    const o=await B('agar escape room $45 per person ho aur 4 persons hon to total kitna hoga, deposit nahi chahiye?');
    expect(o.responseText).toMatch(/180/);
    expect(o.responseText).not.toMatch(/deposit[^.]*listed nahi/i);
  });
  it('negated hints guard: maths only, no hints shape',async()=>{
    const o=await B('agar private escape room $180 per room ho aur 2 rooms hon to total kitna hoga, hints nahi chahiye?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(/hints[^.]*listed nahi/i);
  });
});
describe('brain121 neighbour guards',()=>{
  it('bowling neighbour par escape shape NAHI',async()=>{
    const o=await B('bowling alley mein lane booking milti hai kya, price per person kitna hai?');
    expect(o.responseText).not.toMatch(/escape room booking|escape room themes|gift voucher/i);
  });
  it('laser tag neighbour par escape shape NAHI',async()=>{
    const o=await B('laser tag game milta hai kya, birthday party aur group size kya hai?');
    expect(o.responseText).not.toMatch(/escape room booking|escape room themes|gift voucher/i);
  });
  it('mini golf neighbour par escape shape NAHI',async()=>{
    const o=await B('mini golf milta hai kya, corporate event aur price per person kitna hai?');
    expect(o.responseText).not.toMatch(/escape room booking|escape room themes|gift voucher/i);
  });
  it('cooking team building neighbour par escape shape NAHI',async()=>{
    const o=await B('cooking classes mein team building hoti hai kya, ingredients provided hote hain kya?');
    expect(o.responseText).not.toMatch(/escape room booking|escape room themes|gift voucher/i);
  });
  it('chess classes neighbour par escape shape NAHI',async()=>{
    const o=await B('chess classes milti hain kya, class fee kitni hai aur board provided hota hai kya?');
    expect(o.responseText).not.toMatch(/escape room booking|escape room themes|gift voucher/i);
  });
  it('tattoo neighbour par escape shape NAHI',async()=>{
    const o=await B('tattoo milta hai kya, tattoo price aur minimum charge kitna hai?');
    expect(o.responseText).not.toMatch(/escape room booking|escape room themes|gift voucher/i);
  });
  it('dog vest neighbour par escape shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/escape room booking|escape room themes|gift voucher/i);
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
