import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const REST=['[Menu] Margherita pizza A$22. Pepperoni pizza A$26. Garlic bread A$9. Kids pasta A$12. Tiramisu A$14.',
'[Delivery] Delivery fee A$5, free delivery on orders over A$50. Minimum delivery order A$25. Delivery within 5km, 30-45 minutes.',
'[Policy] BYO wine welcome, corkage A$8 per bottle. Split bills accepted. Halal chicken options available. Gluten-free bases available for A$4 extra.',
'[Functions] Function room seats 40 guests, minimum spend A$800 on weekends.',
'[Hours] Open daily 11am to 10pm. Kitchen closes 9:30pm.'].join('\n');
const GYM=['[Membership] Gym membership A$18 per week, no lock-in contract. Joining fee A$49. Student membership A$14 per week with valid student ID.',
'[PT] Personal training session A$60 for 45 minutes. 10-session PT pack A$540.',
'[Policy] Freeze membership up to 4 weeks per year free. Cancel anytime with 14 days notice. Free 3-day trial pass for new members.',
'[Facilities] Sauna and steam room included. Creche available weekdays 8am to 12pm. Classes: spin, yoga, HIIT included in membership.',
'[Hours] Open 5am to 10pm weekdays, 7am to 7pm weekends. Staffed hours 8am to 8pm.'].join('\n');
const DENT=['[Fees] Check-up and clean A$180. Filling from A$220. Crown A$1,450. Teeth whitening A$399. Emergency consultation A$95.',
'[Policy] Payment plans available over 10 weeks, no interest. We accept all major health funds, HICAPS on the spot. Kids under 12 check-up A$90.',
'[Services] Sedation dentistry available for anxious patients. Same-day emergency appointments for toothache.',
'[Hours] Open Monday to Friday 8am to 6pm, Saturday 9am to 1pm.'].join('\n');
const VET=['[Fees] Vet consultation A$75. Annual vaccination A$95. Desexing dog from A$380, cat from A$260. Microchip A$65. Dental scale and polish from A$450.',
'[Boarding] Cat boarding A$35 per night, dog boarding A$55 per night. Boarding includes feeding and daily play.',
'[Policy] After-hours emergency line available, emergency consult A$180. Payment plans available. Puppy school 4-week course A$150.',
'[Hours] Open Monday to Saturday 8am to 7pm, Sunday 9am to 4pm.'].join('\n');
function ask(message:string,dump:string,profile:any){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;}
const R=(m:string)=>ask(m,REST,{companyName:'Luigi',businessType:'Restaurant'});
const G=(m:string)=>ask(m,GYM,{companyName:'Iron Gym',businessType:'Gym'});
const D=(m:string)=>ask(m,DENT,{companyName:'Bright Dental',businessType:'Dental clinic'});
const V=(m:string)=>ask(m,VET,{companyName:'Paws Vet',businessType:'Veterinary clinic'});
const CANNED=/ye tafseel mere paas yahan listed nahi hai/i;
/** Brain76 — supervisor 12:32 PKT 2026-12-22. Fresh typed
 * shapes restaurant/gym/dental/vet: quantity+two-item totals
 * canned, compound second half dropped (minimum order,
 * function capacity, kids price, delivery distance, puppy
 * weeks, same-day emergency), listed student membership /
 * PT / sauna / classes / boarding / tiramisu answered
 * not-listed or canned or payment-methods leak, payment-plan
 * checkout leak, vet dental SaaS $/month+demo leak, negated
 * dog-desexing answered with dog price. Generic core only:
 * own-KB quote/total/honest, never invented. */
describe('brain76 restaurant',()=>{
  it('2 margherita + garlic bread total 53',async()=>{
    const o=await R('2 margherita aur ek garlic bread total kitna hoga?');
    expect(o.responseText).toMatch(/53/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('delivery free + minimum order both',async()=>{
    const o=await R('delivery free kab hoti hai, minimum order kitna hai?');
    expect(o.responseText).toMatch(/50/); expect(o.responseText).toMatch(/25/);
  });
  it('function room capacity + minimum spend both',async()=>{
    const o=await R('function room mein kitne guests aa sakte hain, weekend minimum spend?');
    expect(o.responseText).toMatch(/40/); expect(o.responseText).toMatch(/800/);
  });
  it('kids pasta price + kitchen close both',async()=>{
    const o=await R('kids pasta kitne ka hai aur kitchen kab band hoti hai?');
    expect(o.responseText).toMatch(/12/); expect(o.responseText).toMatch(/9:30/);
  });
  it('tiramisu listed dessert price, not not-listed',async()=>{
    const o=await R('tiramisu hai dessert mein, kitne ka?');
    expect(o.responseText).toMatch(/14/); expect(o.responseText).not.toMatch(/listed nahi/i);
  });
  it('delivery distance + time both',async()=>{
    const o=await R('delivery kitni door tak hai aur time kitna lagta hai?');
    expect(o.responseText).toMatch(/5\s*km/i); expect(o.responseText).toMatch(/30-45|30–45/);
  });
});
describe('brain76 gym',()=>{
  it('joining fee + first week total 67',async()=>{
    const o=await G('joining fee aur pehle hafte ka total kitna parega?');
    expect(o.responseText).toMatch(/49/); expect(o.responseText).toMatch(/67/);
  });
  it('student membership listed 14 + ID, not not-listed',async()=>{
    const o=await G('student membership kitna hai, ID chahiye hoga?');
    expect(o.responseText).toMatch(/14/); expect(o.responseText).toMatch(/student ID/i);
    expect(o.responseText).not.toMatch(/listed nahi/i);
  });
  it('PT session price + duration',async()=>{
    const o=await G('PT session kitne ka hai aur kitni dair ka hota hai?');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/45/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('10 PT pack per session 54',async()=>{
    const o=await G('10 PT sessions pack mein per session kitna parega?');
    expect(o.responseText).toMatch(/540/); expect(o.responseText).toMatch(/54/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sauna included',async()=>{
    const o=await G('sauna membership mein included hai ya alag charge hai?');
    expect(o.responseText).toMatch(/sauna/i); expect(o.responseText).toMatch(/included/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('classes included + names, no payment-methods leak',async()=>{
    const o=await G('classes included hain ya alag se pay karna hai, konsi classes hain?');
    expect(o.responseText).toMatch(/spin|yoga|HIIT/i); expect(o.responseText).toMatch(/included/i);
    expect(o.responseText).not.toMatch(/payment methods|checkout/i);
  });
});
describe('brain76 dental',()=>{
  it('crown price + payment plan half',async()=>{
    const o=await D('crown kitne ka hai, payment plan par mil sakta hai?');
    expect(o.responseText).toMatch(/1,450/); expect(o.responseText).toMatch(/payment plan/i);
  });
  it('emergency toothache same-day, not fee only',async()=>{
    const o=await D('daant mein dard hai, emergency appointment aaj mil sakta hai?');
    expect(o.responseText).toMatch(/same-day|aaj/i);
  });
  it('payment plan weeks + interest, no checkout leak',async()=>{
    const o=await D('payment plan kitne weeks ka hai, interest hai kya?');
    expect(o.responseText).toMatch(/10 weeks/i); expect(o.responseText).toMatch(/no interest/i);
    expect(o.responseText).not.toMatch(/checkout/i);
  });
  it('check-up label not Fees',async()=>{
    const o=await D('check-up aur clean kitne ka hai?');
    expect(o.responseText).toMatch(/180/); expect(o.responseText).not.toMatch(/^Fees ki price/i);
  });
});
describe('brain76 vet',()=>{
  it('cat desexing + microchip total 325',async()=>{
    const o=await V('cat desexing aur microchip dono ka total?');
    expect(o.responseText).toMatch(/325/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('dog boarding price + feeding included',async()=>{
    const o=await V('dog boarding per night kitna hai, khana included hai?');
    expect(o.responseText).toMatch(/55/); expect(o.responseText).toMatch(/feeding|khana|food/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('puppy school weeks + fee both',async()=>{
    const o=await V('puppy school kitne weeks ka hai aur fee?');
    expect(o.responseText).toMatch(/4-week|4 weeks/i); expect(o.responseText).toMatch(/150/);
  });
  it('dental scale price, no SaaS month/demo leak',async()=>{
    const o=await V('dental scale and polish kitne se start hai?');
    expect(o.responseText).toMatch(/450/);
    expect(o.responseText).not.toMatch(/\/month|demo book/i);
  });
  it('payment plan listed, no checkout leak',async()=>{
    const o=await V('payment plan hai bare bill ke liye?');
    expect(o.responseText).toMatch(/payment plan/i);
    expect(o.responseText).not.toMatch(/checkout/i);
  });
  it('grooming not listed specific honest, not canned generic',async()=>{
    const o=await V('grooming service hai kya, price?');
    expect(o.responseText).toMatch(/grooming/i); expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('dog desexing nahi, cat desexing 260 not 380',async()=>{
    const o=await V('dog desexing nahi, cat desexing ka price batao');
    expect(o.responseText).toMatch(/260/); expect(o.responseText).not.toMatch(/380/);
  });
});
