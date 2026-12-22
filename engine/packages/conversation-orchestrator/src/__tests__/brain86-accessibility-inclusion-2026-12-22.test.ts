import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const REST=['[Menu] Margherita pizza A$22. Grilled chicken burger A$19. Garden salad A$14.',
 '[Hours] Open Monday to Sunday 11am to 10pm.'].join('\n');
const REST_LISTED=REST+'\n[Access] Step-free entry with an accessible toilet on the ground floor. Halal options are available on request.';
const HOTEL=['[Rooms] Deluxe king room A$189 per night. Twin room A$159 per night.',
 '[Check-in] Check-in from 2pm, check-out by 10am.'].join('\n');
const HOTEL_LISTED=HOTEL+'\n[Access] Assistance animals are welcome. Accessible parking is available near the lift.';
const CLINIC=['[Services] GP consultation A$85. Skin check A$120.',
 '[Hours] Open Monday to Friday 8am to 6pm.'].join('\n');
const CLINIC_LISTED=CLINIC+'\n[Support] Interpreter services can be arranged for appointments.';
const SALON=['[Services] Haircut A$55. Colour from A$120.',
 '[Hours] Open Tuesday to Saturday 9am to 5pm.'].join('\n');
const GYM=['[Membership] Gym membership A$18 per week. Personal training A$60 per session.',
 '[Hours] Open 5am to 10pm daily.'].join('\n');
const GYM_LISTED=GYM+'\n[Access] Step-free access throughout, with accessible change rooms.';
const CAFE=['[Menu] Flat white A$5. Avocado toast A$16.',
 '[Hours] Open daily 7am to 3pm.'].join('\n');
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const RE=(m:string)=>ask(m,REST,{companyName:'Olive Table',businessType:'Restaurant'});
const HO=(m:string)=>ask(m,HOTEL,{companyName:'Harbour Hotel',businessType:'Hotel'});
const CL=(m:string)=>ask(m,CLINIC,{companyName:'City Clinic',businessType:'Clinic'});
const SA=(m:string)=>ask(m,SALON,{companyName:'Glow Salon',businessType:'Salon'});
const GY=(m:string)=>ask(m,GYM,{companyName:'Power Gym',businessType:'Gym'});
const CA=(m:string)=>ask(m,CAFE,{companyName:'Corner Cafe',businessType:'Cafe'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
/** Brain86 — hourly hunt 18:53 PKT 2026-12-22 fresh class:
 * accessibility / inclusion / special-requirements typed
 * shapes. Live probe 24 (12 WagBreeze + 12 SaaS): 2 pass /
 * 17 partial / 5 fail, unavailable 0, leak 0, wrong-price 0,
 * invented accessibility/certification facts 0 — failures
 * were generic canned, allergen + halal/kosher answered with
 * a material dump, captions dodged as media-send, WCAG/
 * screen-reader misread as seats, large-text/high-contrast
 * answered with widget self-serve nonsense, second halves
 * dropped (accessible toilet, sign language). Generic core:
 * own-KB line quoted when listed, else specific honest +
 * team route; never invent features/certification/compliance. */
describe('brain86 restaurant/hotel/clinic',()=>{
  it('restaurant wheelchair access specific honest, no invented step-free',async()=>{
    const o=await RE('wheelchair user ke liye entry accessible hai kya, ramp hai?');
    expect(o.responseText).toMatch(/wheelchair/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/step-free (hai|entry hai)|ramp hai/i);
  });
  it('restaurant halal specific honest, no invented halal claim',async()=>{
    const o=await RE('halal khana milta hai kya aap ke restaurant me?');
    expect(o.responseText).toMatch(/halal/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/halal (hai|milta hai|options hain)/i);
  });
  it('restaurant allergen labelling specific honest',async()=>{
    const o=await RE('menu par allergen labelling hai kya, nut allergy hai mujhe?');
    expect(o.responseText).toMatch(/allergen|allergy/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant listed step-free + accessible toilet both quoted',async()=>{
    const o=await ask('wheelchair access hai kya aur accessible toilet bhi hai?',REST_LISTED,{companyName:'Olive Table',businessType:'Restaurant'});
    expect(o.responseText).toMatch(/step-free entry/i);
    expect(o.responseText).toMatch(/accessible toilet/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant listed halal options quoted, not false-honest',async()=>{
    const o=await ask('halal options hain kya?',REST_LISTED,{companyName:'Olive Table',businessType:'Restaurant'});
    expect(o.responseText).toMatch(/halal options are available/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel accessible parking + toilet compound both halves',async()=>{
    const o=await HO('accessible parking hai kya aur accessible toilet bhi?');
    expect(o.responseText).toMatch(/accessible parking/i);
    expect(o.responseText).toMatch(/accessible toilet/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel assistance dog specific honest, no invented welcome',async()=>{
    const o=await HO('mera assistance dog sath ayega, allowed hai kya?');
    expect(o.responseText).toMatch(/assistance (dog|animal)/i);
    expect(o.responseText).not.toMatch(/welcome|allowed hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('hotel listed assistance animals + accessible parking quoted',async()=>{
    const o=await ask('assistance dog allowed hai kya aur accessible parking hai?',HOTEL_LISTED,{companyName:'Harbour Hotel',businessType:'Hotel'});
    expect(o.responseText).toMatch(/assistance animals are welcome/i);
    expect(o.responseText).toMatch(/accessible parking is available/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic interpreter specific honest, no invented service',async()=>{
    const o=await CL('urdu interpreter mil sakta hai kya appointment ke liye?');
    expect(o.responseText).toMatch(/interpreter/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/interpreter (mil|arrange ho) (sakta|jayega)/i);
  });
  it('clinic sign language + hearing loop compound both halves',async()=>{
    const o=await CL('sign language support hai kya aur hearing loop bhi hai?');
    expect(o.responseText).toMatch(/sign language/i);
    expect(o.responseText).toMatch(/hearing loop/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('clinic listed interpreter quoted, not false-honest',async()=>{
    const o=await ask('interpreter arrange ho sakta hai kya?',CLINIC_LISTED,{companyName:'City Clinic',businessType:'Clinic'});
    expect(o.responseText).toMatch(/interpreter services can be arranged/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain86 salon/gym/cafe',()=>{
  it('salon quiet low-sensory specific honest',async()=>{
    const o=await SA('quiet hours ya low-sensory appointment ho sakta hai kya, shor se masla hai?');
    expect(o.responseText).toMatch(/quiet|low-sensory/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('salon elderly assistance specific honest',async()=>{
    const o=await SA('buzurg walida ke liye elderly assistance hai kya, chair tak madad milegi?');
    expect(o.responseText).toMatch(/elderly|buzurg/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('gym wheelchair accessible specific honest, no invented access',async()=>{
    const o=await GY('gym wheelchair accessible hai kya, equipment use kar sakta hun?');
    expect(o.responseText).toMatch(/wheelchair/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/step-free access (hai|throughout)/i);
  });
  it('gym listed step-free quoted, not false-honest',async()=>{
    const o=await ask('wheelchair access hai kya gym me?',GYM_LISTED,{companyName:'Power Gym',businessType:'Gym'});
    expect(o.responseText).toMatch(/step-free access throughout/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cafe vegan + gluten-free compound both halves honest',async()=>{
    const o=await CA('vegan options hain kya aur gluten-free bhi milta hai?');
    expect(o.responseText).toMatch(/vegan/i); expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cafe large print menu specific honest',async()=>{
    const o=await CA('large print menu mil sakta hai kya, nazar kamzor hai?');
    expect(o.responseText).toMatch(/large print/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('cafe prayer room specific honest',async()=>{
    const o=await CA('prayer room hai kya cafe me namaz ke liye?');
    expect(o.responseText).toMatch(/prayer room/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain86 wagbreeze variants',()=>{
  it('Wag allergen labelling specific, no material dump dodge',async()=>{
    const o=await W('vest ke material me allergen labelling hai kya, skin allergy walo ke liye safe hai?');
    expect(o.responseText).toMatch(/allergen|allergy/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/safe hai/i);
  });
  it('Wag halal/kosher specific, no invented certification',async()=>{
    const o=await W('halal ya kosher certified material hai kya vest ka?');
    expect(o.responseText).toMatch(/halal/i); expect(o.responseText).toMatch(/kosher/i);
    expect(o.responseText).not.toMatch(/certified hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Wag vegan material/leather specific honest',async()=>{
    const o=await W('vegan material hai kya, leather to nahi use hua?');
    expect(o.responseText).toMatch(/vegan/i); expect(o.responseText).toMatch(/leather/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Wag gluten-free specific honest',async()=>{
    const o=await W('gluten-free hai kya product, mere dog ko gluten allergy hai?');
    expect(o.responseText).toMatch(/gluten-free/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('Wag assistance dog suitability specific honest',async()=>{
    const o=await W('mera assistance dog hai, uske liye cooling vest suitable hai kya?');
    expect(o.responseText).toMatch(/assistance dog/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('Wag screen reader website specific honest, no invented compliance',async()=>{
    const o=await W('website screen reader ke sath accessible hai kya?');
    expect(o.responseText).toMatch(/screen reader/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/accessible hai/i);
  });
  it('Wag video captions specific, no media-send dodge',async()=>{
    const o=await W('hearing impaired customer ke liye video captions hain kya product videos par?');
    expect(o.responseText).toMatch(/caption/i); expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/tasveer\/video main yahan se nahi bhej sakta/i);
  });
  it('Wag braille/large print instructions compound both halves',async()=>{
    const o=await W('large print ya braille me product instructions mil sakti hain kya?');
    expect(o.responseText).toMatch(/large print/i); expect(o.responseText).toMatch(/braille/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain86 saas variants',()=>{
  it('SaaS WCAG/screen reader specific, no seats nonsense, no invented compliance',async()=>{
    const o=await B('widget wheelchair users aur screen reader ke sath accessible hai kya, WCAG compliant hai?');
    expect(o.responseText).toMatch(/screen reader|wcag/i);
    expect(o.responseText).not.toMatch(/seats ya team members/i);
    expect(o.responseText).not.toMatch(/wcag compliant (hai|hain)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS large text/high contrast compound both halves',async()=>{
    const o=await B('chat widget me large text ya high contrast mode hai kya visually impaired ke liye?');
    expect(o.responseText).toMatch(/large text/i); expect(o.responseText).toMatch(/high contrast/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS braille/large print documentation compound',async()=>{
    const o=await B('braille ya large print documentation mil sakti hai kya?');
    expect(o.responseText).toMatch(/braille/i); expect(o.responseText).toMatch(/large print/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS prayer room + accessible parking compound',async()=>{
    const o=await B('prayer room hai kya aur accessible parking bhi office visit par?');
    expect(o.responseText).toMatch(/prayer room/i);
    expect(o.responseText).toMatch(/accessible parking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS staff disability training no invented certification',async()=>{
    const o=await B('staff disability training certified hai kya aap ki team?');
    expect(o.responseText).toMatch(/disability training/i);
    expect(o.responseText).not.toMatch(/certified (hai|hain)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS ADA certification no invented compliance',async()=>{
    const o=await B('koi accessibility certification hai kya, ADA compliant ho?');
    expect(o.responseText).toMatch(/ada|accessibility certification/i);
    expect(o.responseText).not.toMatch(/ada compliant (hai|hain|ho)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS elderly chat font specific honest',async()=>{
    const o=await B('elderly customers ke liye chat font bara kar sakte hain kya?');
    expect(o.responseText).toMatch(/elderly|font/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
