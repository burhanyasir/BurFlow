import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const TATTOO=['[Tattoo] Tattoo A$150 per person.','[Tattoo session] Tattoo session A$200 per session.',
 '[Services] Tattoos and piercings.','[Hours] Tattoo studio open Monday to Saturday 10am to 7pm.'].join('\n');
const TATTOO_LISTED=TATTOO+'\n[Tattoo studio services] Tattoos are available at our tattoo studio. Piercings are available at our tattoo studio. Tattoo prices are shown on our pricing page. The minimum charge for a tattoo is shown on our pricing page. Custom tattoo designs can be arranged with our team. Flash tattoo designs are shown on our flash page. Artist portfolios and styles are shown on our artists page. Cover-up tattoos can be discussed with our team. Tattoo removal is explained on our services page. Tattoo consultations can be arranged with our team. Tattoo deposits are explained on our booking page. Tattoo bookings can be made with our team. Walk-in tattoos are explained on our booking page. Age and ID requirements for tattoos are shown on our policy page. Hygiene and single-use needles are explained on our hygiene page. Tattoo pain is explained on our FAQ page. Tattoo healing time is explained on our aftercare page. Tattoo aftercare is explained on our aftercare page. Tattoo touch-ups are explained on our policy page. Tattoo size and placement pricing is explained on our pricing page. Piercing jewellery materials are shown on our piercing page. Piercing healing and aftercare are explained on our aftercare page. Pregnancy and medication safety for tattoos is explained on our policy page.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,TATTOO,{companyName:'Ink House Tattoo Studio',businessType:'Tattoo Studio'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain120 — 2026-12-23 17:53 PKT: fresh class tattoo
 * studio / piercing (tattoo/piercing/cover-up/tattoo
 * removal/custom design/minimum charge/single-use/
 * sterilisation/touch-up 0 non-test tip 0032dfc;
 * aftercare 1 generic follow-up, walk-in salon/clinic
 * neighbours, flash gemini-1.5-flash false positive;
 * neighbours hair salon/barber, massage, nail salon,
 * beauty/facial, chess, cooking, dog vest par tattoo
 * shape NAHI). Generic core: own-KB line quoted jab
 * listed, warna specific honest + team route; invented
 * price/deposit/age/free/guarantee/timeframe/pain-free/
 * healing/infection-free/artist credential kabhi nahi. */
describe('brain120 tattoo studio core',()=>{
  it('tattoo availability + price minimum charge compound, no hammock hijack',async()=>{
    const o=await S('tattoos milte hain kya, tattoo price aur minimum charge kitna hai per person?');
    expect(o.responseText).toMatch(/tattoo/i); expect(o.responseText).toMatch(/minimum charge|price/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('custom design vs flash compound',async()=>{
    const o=await S('custom design tattoo banwa sakte hain kya, ya flash tattoo designs hi milte hain?');
    expect(o.responseText).toMatch(/custom design/i); expect(o.responseText).toMatch(/flash/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('artist portfolio style fine line black grey colour compound, credential invent NAHI',async()=>{
    const o=await S('tattoo artist ka portfolio dekh sakte hain kya, fine line black and grey aur colour style milta hai kya?');
    expect(o.responseText).toMatch(/portfolio|style/i); expect(o.responseText).toMatch(/fine line|black|colour/i);
    expect(o.responseText).not.toMatch(/award-winning artist hai|10 saal experience hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cover-up old tattoo + consultation compound',async()=>{
    const o=await S('purane tattoo ka cover-up tattoo ho sakta hai kya, pehle consultation milti hai kya?');
    expect(o.responseText).toMatch(/cover-up/i); expect(o.responseText).toMatch(/consultation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('tattoo removal honest, offer invent NAHI',async()=>{
    const o=await S('tattoo removal bhi karte hain kya yahan?');
    expect(o.responseText).toMatch(/tattoo removal/i);
    expect(o.responseText).not.toMatch(/tattoo removal (hai|milta hai|karte hain pakka)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('deposit + booking appointment compound, deposit invent NAHI',async()=>{
    const o=await S('tattoo booking appointment ke liye deposit kitna dena padta hai?');
    expect(o.responseText).toMatch(/deposit/i); expect(o.responseText).toMatch(/booking|appointment/i);
    expect(o.responseText).not.toMatch(/deposit \$?\d+ hai|deposit free hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('walk-in vs appointment compound',async()=>{
    const o=await S('walk-in tattoo karwa sakte hain kya ya tattoo appointment lena padta hai?');
    expect(o.responseText).toMatch(/walk-in/i); expect(o.responseText).toMatch(/appointment|booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('age ID requirement pakka honest, legal age invent NAHI',async()=>{
    const o=await S('tattoo ke liye age requirement pakka kya hai, photo ID lana padta hai kya?');
    expect(o.responseText).toMatch(/age|id/i);
    expect(o.responseText).not.toMatch(/\b18\b|\b16\b/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hygiene single-use needles sterilisation honest, infection-free guarantee NAHI',async()=>{
    const o=await S('tattoo hygiene kaisi hai, single-use needles aur sterilisation hota hai kya, infection ki pakka guarantee hai kya?');
    expect(o.responseText).toMatch(/hygiene|single-use|sterilisation/i);
    expect(o.responseText).not.toMatch(/infection-free hai|infection free hai|pakka guarantee hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pain pakka honest, painless guarantee NAHI',async()=>{
    const o=await S('tattoo mein pain pakka kitna hota hai, bilkul painless hota hai kya?');
    expect(o.responseText).toMatch(/pain|dard/i);
    expect(o.responseText).not.toMatch(/painless hota hai|bilkul dard nahi hoga/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('healing time + aftercare honest, timeframe guarantee NAHI',async()=>{
    const o=await S('tattoo healing time kitna hota hai, aftercare mein kya karna padta hai?');
    expect(o.responseText).toMatch(/healing/i); expect(o.responseText).toMatch(/aftercare/i);
    expect(o.responseText).not.toMatch(/pakka \d+ din mein heal|guaranteed healing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('touch-up policy + size placement pricing compound',async()=>{
    const o=await S('tattoo touch-up policy kya hai, tattoo size aur placement se price badalta hai kya?');
    expect(o.responseText).toMatch(/touch-up/i); expect(o.responseText).toMatch(/size|placement/i);
    expect(o.responseText).not.toMatch(/free touch-up (hai|milta)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('piercing availability + jewellery material compound',async()=>{
    const o=await S('piercing milti hai kya, piercing jewellery material kya hota hai titanium ya gold?');
    expect(o.responseText).toMatch(/piercing/i); expect(o.responseText).toMatch(/jewellery|material/i);
    expect(o.responseText).not.toMatch(/titanium jewellery hai pakka|gold jewellery hai pakka/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('piercing healing + aftercare compound',async()=>{
    const o=await S('piercing healing time kitna hota hai, piercing aftercare kya hai?');
    expect(o.responseText).toMatch(/healing/i); expect(o.responseText).toMatch(/aftercare/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pregnancy medication blood thinner safety referral honest, medical guarantee NAHI',async()=>{
    const o=await S('pregnancy mein ya blood thinner medication lete hue tattoo karwana safe hai kya pakka?');
    expect(o.responseText).toMatch(/pregnancy|medication|blood thinner/i);
    expect(o.responseText).not.toMatch(/bilkul safe hai|pakka safe hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed hygiene aftercare touch-up quoted',async()=>{
    const o=await ask('tattoo hygiene single-use needles, aftercare aur touch-up sab bata dein?',TATTOO_LISTED,{companyName:'Ink House Tattoo Studio',businessType:'Tattoo Studio'});
    expect(o.responseText).toMatch(/single-use needles are explained/i); expect(o.responseText).toMatch(/touch-up/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain120 tattoo terms',()=>{
  it('listed cover-up removal consultation quoted',async()=>{
    const o=await ask('cover-up tattoo, tattoo removal aur consultation sab bata dein?',TATTOO_LISTED,{companyName:'Ink House Tattoo Studio',businessType:'Tattoo Studio'});
    expect(o.responseText).toMatch(/cover-up/i); expect(o.responseText).toMatch(/tattoo removal/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed custom flash portfolio quoted',async()=>{
    const o=await ask('custom design tattoo, flash tattoo aur artist portfolio style sab bata dein?',TATTOO_LISTED,{companyName:'Ink House Tattoo Studio',businessType:'Tattoo Studio'});
    expect(o.responseText).toMatch(/custom tattoo designs/i); expect(o.responseText).toMatch(/portfolio/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('age ID pakka honest, no pricing dump',async()=>{
    const o=await B('tattoo age requirement aur photo ID pakka mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/age|id/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('minimum charge pakka honest, no human handoff hijack',async()=>{
    const o=await B('tattoo minimum charge pakka mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/minimum charge/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain120 wagbreeze/saas variants',()=>{
  it('WagBreeze tattoo price + deposit, no hammock/shipping hijack',async()=>{
    const o=await W('tattoos milte hain kya, tattoo price kitna hai aur deposit kitna hai?');
    expect(o.responseText).toMatch(/price|minimum/i); expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(/shipping free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + tattoo booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur tattoo booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/tattoo booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS tattoo studio capability, no pricing/privacy dump',async()=>{
    const o=await B('tattoo studio business ke liye BurFlow tattoo price aur deposit ke sawal handle karega kya, price invent kiye baghair?');
    expect(o.responseText).toMatch(/price|minimum/i); expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(/privacy/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business tattoo studio + pet store alag knowledge',async()=>{
    const o=await B('tattoo studio aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS age ID + hygiene, no widget dump',async()=>{
    const o=await B('tattoo age ID requirement aur hygiene single-use needles ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/age|id/i); expect(o.responseText).toMatch(/hygiene|single-use/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS custom flash cover-up removal, no pricing dump',async()=>{
    const o=await B('custom design tattoo, flash tattoo, cover-up tattoo aur tattoo removal ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/custom design/i); expect(o.responseText).toMatch(/cover-up|removal/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS piercing jewellery healing, no trial-plan/pricing dump',async()=>{
    const o=await B('piercing jewellery material, piercing healing aur aftercare ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/jewellery|material/i); expect(o.responseText).toMatch(/aftercare|healing/i);
    expect(o.responseText).not.toMatch(/there is no trial/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (tattoo hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/tattoo booking|cover-up tattoo|piercing jewellery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain120 maths',()=>{
  it('visitor-premise per-person maths + deposit honest',async()=>{
    const o=await B('agar tattoo $150 per person ho aur 3 persons hon to total kitna hoga, aur deposit us me shamil hai kya?');
    expect(o.responseText).toMatch(/450/); expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-session maths + touch-up honest',async()=>{
    const o=await B('agar tattoo session $200 per session ho aur 2 sessions hon to total kitna hoga, aur touch-up us me shamil hai kya?');
    expect(o.responseText).toMatch(/400/); expect(o.responseText).toMatch(/touch-up/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths',async()=>{
    const o=await S('tattoo 3 persons ka total kitna hoga?');
    expect(o.responseText).toMatch(/450/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-session maths',async()=>{
    const o=await S('tattoo session 2 sessions ka total kitna hoga?');
    expect(o.responseText).toMatch(/400/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated deposit guard: maths only, no deposit shape',async()=>{
    const o=await B('agar tattoo $150 per person ho aur 3 persons hon to total kitna hoga, deposit nahi chahiye?');
    expect(o.responseText).toMatch(/450/);
    expect(o.responseText).not.toMatch(/deposit[^.]*listed nahi/i);
  });
  it('negated touch-up guard: maths only, no touch-up shape',async()=>{
    const o=await B('agar tattoo session $200 per session ho aur 2 sessions hon to total kitna hoga, touch-up nahi chahiye?');
    expect(o.responseText).toMatch(/400/);
    expect(o.responseText).not.toMatch(/touch-up[^.]*listed nahi/i);
  });
});
describe('brain120 neighbour guards',()=>{
  it('hair salon barber neighbour par tattoo shape NAHI',async()=>{
    const o=await B('hair salon mein haircut aur beard trim milta hai kya, walk-in ho sakta hai kya?');
    expect(o.responseText).not.toMatch(/tattoo booking|cover-up tattoo|piercing jewellery/i);
  });
  it('massage neighbour par tattoo shape NAHI',async()=>{
    const o=await B('massage therapy milti hai kya, pain relief aur healing ke liye session kitna hota hai?');
    expect(o.responseText).not.toMatch(/tattoo booking|cover-up tattoo|piercing jewellery/i);
  });
  it('nail salon neighbour par tattoo shape NAHI',async()=>{
    const o=await B('nail salon mein manicure aur nail art design milta hai kya, hygiene kaisi hai?');
    expect(o.responseText).not.toMatch(/tattoo booking|cover-up tattoo|piercing jewellery/i);
  });
  it('beauty facial neighbour par tattoo shape NAHI',async()=>{
    const o=await B('beauty salon mein facial treatment milta hai kya, skin healing aur aftercare kya hai?');
    expect(o.responseText).not.toMatch(/tattoo booking|cover-up tattoo|piercing jewellery/i);
  });
  it('chess classes neighbour par tattoo shape NAHI',async()=>{
    const o=await B('chess classes milti hain kya, class fee kitni hai aur board provided hota hai kya?');
    expect(o.responseText).not.toMatch(/tattoo booking|cover-up tattoo|piercing jewellery/i);
  });
  it('cooking classes neighbour par tattoo shape NAHI',async()=>{
    const o=await B('cooking classes milti hain kya, ingredients provided hote hain kya?');
    expect(o.responseText).not.toMatch(/tattoo booking|cover-up tattoo|piercing jewellery/i);
  });
  it('dog vest neighbour par tattoo shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/tattoo booking|cover-up tattoo|piercing jewellery/i);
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
