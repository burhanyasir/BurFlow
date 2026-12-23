import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const CW=['[Coworking] Coworking desk A$300 per month.',
 '[Services] Coworking space services.','[Hours] Coworking hub open Monday to Friday 8am to 8pm.'].join('\n');
const CW_LISTED=CW+'\n[Coworking services] Coworking spaces are available at our hub. Coworking prices per desk per month are shown on our price list. Hot desks, dedicated desks and private offices are explained on our spaces page. Meeting room hire per hour is explained on our rooms page. Day passes and trial days are explained on our passes page. 24/7 access for coworking members is explained on our access page. Internet speed at our coworking space is explained on our facilities page. Parking for coworking members is explained on our facilities page. Printing credits for coworking members are explained on our facilities page. Lock-in contracts and minimum terms are explained on our terms page. Notice period and cancellation for coworking memberships are explained on our terms page. Guest and visitor policy is explained on our policy page. Virtual office and mail handling are explained on our services page. Community events are explained on our community page. Coworking bookings and tours can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,CW,{companyName:'City Coworking Hub',businessType:'Coworking Space'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain125 — 2026-12-23 20:53 PKT: coworking
 * space completer, fresh vertical. Coworking/
 * co-working/hot desk/dedicated desk/meeting room
 * hire/virtual office non-test engine par 0 hits
 * tip 9de9de9 par. Hotel room, real estate office
 * lease, storage unit, cafe wifi, library, escape
 * room sirf neighbours. Own-KB line quoted jab
 * listed, warna specific honest + team route;
 * invented price/access hours/internet speed/
 * contract term/free/guarantee kabhi nahi. */
describe('brain125 coworking core',()=>{
  it('coworking availability + price per desk per month compound, no hammock hijack',async()=>{
    const o=await S('coworking space available hai kya, coworking price kitni hai per desk per month?');
    expect(o.responseText).toMatch(/coworking/i); expect(o.responseText).toMatch(/per desk|per month|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('hot desk vs dedicated desk vs private office compound',async()=>{
    const o=await S('coworking mein hot desk, dedicated desk aur private office mein kya farq hai?');
    expect(o.responseText).toMatch(/hot desk/i); expect(o.responseText).toMatch(/dedicated desk|private office/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('meeting room hire per hour compound',async()=>{
    const o=await S('coworking meeting room hire per hour kitna padta hai?');
    expect(o.responseText).toMatch(/meeting room/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('day pass + trial day compound',async()=>{
    const o=await S('coworking day pass milta hai kya, trial day bhi hota hai kya?');
    expect(o.responseText).toMatch(/day pass|trial/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('24/7 access honest, access hours invent NAHI',async()=>{
    const o=await S('coworking mein 24/7 access milta hai kya, raat ko bhi aa sakte hain kya?');
    expect(o.responseText).toMatch(/24\/7|access/i);
    expect(o.responseText).not.toMatch(/24\/7 access pakka milta hai|raat ko pakka aa sakte/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('internet speed honest, Mbps invent NAHI',async()=>{
    const o=await S('coworking internet speed kitni hai, video calls chalengi kya?');
    expect(o.responseText).toMatch(/internet/i);
    expect(o.responseText).not.toMatch(/\d+\s?mbps/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('parking + printing credits compound',async()=>{
    const o=await S('coworking parking hai kya aur printing credits milte hain kya?');
    expect(o.responseText).toMatch(/parking/i); expect(o.responseText).toMatch(/printing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('lock-in contract + minimum term honest, term invent NAHI',async()=>{
    const o=await S('coworking lock-in contract hai kya, minimum term kitna hota hai?');
    expect(o.responseText).toMatch(/lock-in|minimum term|contract/i);
    expect(o.responseText).not.toMatch(/\d+ months? ka lock-in pakka|minimum term pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('notice period + cancellation compound',async()=>{
    const o=await S('coworking membership notice period kitna hai, cancellation kaise hoti hai?');
    expect(o.responseText).toMatch(/notice|cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guest visitor policy compound',async()=>{
    const o=await S('coworking guest visitor policy kya hai, client ko la sakte hain kya?');
    expect(o.responseText).toMatch(/guest|visitor/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('virtual office + mail handling compound',async()=>{
    const o=await S('coworking virtual office milta hai kya, mail handling bhi hoti hai kya?');
    expect(o.responseText).toMatch(/virtual office|mail/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('community events compound',async()=>{
    const o=await S('coworking community events hote hain kya members ke liye?');
    expect(o.responseText).toMatch(/community|events/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('coworking booking + tour booking compound',async()=>{
    const o=await S('coworking booking kar sakte hain kya, pehle tour booking bhi ho sakti hai kya?');
    expect(o.responseText).toMatch(/coworking booking|tour booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed hot dedicated meeting quoted',async()=>{
    const o=await ask('coworking hot desk, dedicated desk aur meeting room hire sab bata dein?',CW_LISTED,{companyName:'City Coworking Hub',businessType:'Coworking Space'});
    expect(o.responseText).toMatch(/hot desk/i); expect(o.responseText).toMatch(/meeting room/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed virtual guest printing quoted',async()=>{
    const o=await ask('coworking virtual office, guest policy aur printing credits sab bata dein?',CW_LISTED,{companyName:'City Coworking Hub',businessType:'Coworking Space'});
    expect(o.responseText).toMatch(/virtual office/i); expect(o.responseText).toMatch(/guest|printing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed 24/7 parking day pass quoted',async()=>{
    const o=await ask('coworking 24/7 access, parking aur day pass sab bata dein?',CW_LISTED,{companyName:'City Coworking Hub',businessType:'Coworking Space'});
    expect(o.responseText).toMatch(/24\/7|access/i); expect(o.responseText).toMatch(/parking|day pass/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain125 coworking terms',()=>{
  it('free desk month guarantee honest, no human handoff hijack',async()=>{
    const o=await B('free desk ya free month ki guarantee mangne wale coworking visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/free|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('internet speed pakka guarantee honest, no pricing dump',async()=>{
    const o=await B('coworking internet speed ki pakka guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/internet|guarantee|garanti/i);
    expect(o.responseText).not.toMatch(/\d+\s?mbps/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain125 wagbreeze/saas variants',()=>{
  it('WagBreeze coworking price + parking, no hammock/shipping hijack',async()=>{
    const o=await W('coworking price kitni hai per desk aur parking hai kya?');
    expect(o.responseText).toMatch(/per desk|price/i); expect(o.responseText).toMatch(/parking/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + coworking tour booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur coworking tour booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/coworking booking|tour booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS coworking capability, no pricing/privacy dump',async()=>{
    const o=await B('coworking space ke liye BurFlow per desk price aur meeting room hire ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/per desk/i); expect(o.responseText).toMatch(/meeting room/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business coworking + pet store alag knowledge',async()=>{
    const o=await B('coworking space aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS 24/7 internet lock-in, no widget dump',async()=>{
    const o=await B('coworking 24/7 access, internet speed aur lock-in contract ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/24\/7|access/i); expect(o.responseText).toMatch(/internet|lock-in/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS virtual office guest notice, no pricing dump',async()=>{
    const o=await B('coworking virtual office, guest policy aur notice period ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/virtual office/i); expect(o.responseText).toMatch(/guest|notice/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (coworking hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/coworking booking|coworking price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain125 maths',()=>{
  it('visitor-premise per-desk maths + meeting room honest',async()=>{
    const o=await B('agar coworking $300 per desk ho aur 4 desks hon to total kitna hoga, aur meeting room us me shamil hai kya?');
    expect(o.responseText).toMatch(/1200/); expect(o.responseText).toMatch(/meeting room/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-day maths + parking honest',async()=>{
    const o=await B('agar coworking day pass $50 per day ho aur 10 days hon to total kitna hoga, aur parking us me shamil hai kya?');
    expect(o.responseText).toMatch(/500/); expect(o.responseText).toMatch(/parking/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-month desk maths',async()=>{
    const o=await S('coworking 4 desks ka total kitna hoga per month?');
    expect(o.responseText).toMatch(/1,?200/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-month desk maths 2 desks',async()=>{
    const o=await S('coworking 2 desks ka total kitna hoga per month?');
    expect(o.responseText).toMatch(/600/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated meeting room guard: maths only, no meeting shape',async()=>{
    const o=await B('agar coworking $300 per desk ho aur 4 desks hon to total kitna hoga, meeting room nahi chahiye?');
    expect(o.responseText).toMatch(/1200/);
    expect(o.responseText).not.toMatch(/meeting room[^.]*listed nahi/i);
  });
  it('negated parking guard: maths only, no parking shape',async()=>{
    const o=await B('agar coworking $300 per desk ho aur 4 desks hon to total kitna hoga, parking nahi chahiye?');
    expect(o.responseText).toMatch(/1200/);
    expect(o.responseText).not.toMatch(/parking[^.]*listed nahi/i);
  });
});
describe('brain125 neighbour guards',()=>{
  it('hotel room booking neighbour par coworking shape NAHI',async()=>{
    const o=await B('hotel room booking karni hai, price kitni hai per night?');
    expect(o.responseText).not.toMatch(/coworking booking|coworking price|hot desk/i);
  });
  it('real estate office lease neighbour par coworking shape NAHI',async()=>{
    const o=await B('office lease par lena hai, rent kitna hai per month?');
    expect(o.responseText).not.toMatch(/coworking booking|coworking price|hot desk/i);
  });
  it('storage unit neighbour par coworking shape NAHI',async()=>{
    const o=await B('storage unit rent par chahiye, price kitni hai per month?');
    expect(o.responseText).not.toMatch(/coworking booking|coworking price|hot desk/i);
  });
  it('cafe wifi neighbour par coworking shape NAHI',async()=>{
    const o=await B('cafe mein wifi hai kya, baith kar kaam kar sakte hain kya?');
    expect(o.responseText).not.toMatch(/coworking booking|coworking price|hot desk/i);
  });
  it('library neighbour par coworking shape NAHI',async()=>{
    const o=await B('library membership price kitni hai, study desk milta hai kya?');
    expect(o.responseText).not.toMatch(/coworking booking|coworking price|hot desk/i);
  });
  it('escape room neighbour par coworking shape NAHI',async()=>{
    const o=await B('escape room booking karni hai, price kitni hai per person?');
    expect(o.responseText).not.toMatch(/coworking booking|coworking price|hot desk/i);
  });
  it('dog vest exchange neighbour par coworking shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/coworking booking|coworking price|hot desk/i);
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
