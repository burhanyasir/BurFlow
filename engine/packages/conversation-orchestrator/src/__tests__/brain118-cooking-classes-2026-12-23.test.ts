import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const COOK=['[Cooking class] Cooking class A$90 per person.','[Private cooking class] Private cooking class A$120 per class.',
 '[Services] Cooking classes and cookery lessons.','[Hours] Cooking school open Monday to Saturday 9am to 8pm.'].join('\n');
const COOK_LISTED=COOK+'\n[Cooking school services] Cooking classes are available at our cooking school. Kids cooking classes are shown on our timetable page. The starting age for kids cooking is shown on our timetable page. Adult beginner cooking classes are shown on our timetable page. Baking classes are shown on our timetable page. Knife skills classes are shown on our timetable page. Cuisine classes are shown on our timetable page. Cooking class fees are shown on our fees page. Ingredients are provided in cooking classes. Aprons and equipment are provided in cooking classes. Vegetarian options are shown on our dietary page. Gluten-free options are shown on our dietary page. Halal options are shown on our dietary page. Nut allergy care is explained on our dietary page. Private cooking classes can be arranged with our team. Group cooking classes are shown on our timetable page. Cooking class duration is shown on our timetable page. Recipe cards are given to take home after cooking classes. Food cooked in class can be taken home. Trial taster classes are shown on our timetable page. Rescheduling a cooking class is explained on our bookings page. Our cooking teachers are qualified chefs. Working with children checks for kids cooking teachers are explained on our team page. Birthday cooking parties can be arranged with our team. Team building cooking classes can be arranged with our team. Cooking class bookings can be made with our team.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const S=(m:string)=>ask(m,COOK,{companyName:'Saffron Cooking School',businessType:'Cooking Classes'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain118 — 2026-12-23 16:32 PKT: fresh class cooking
 * classes / cooking school (cooking class sirf Brain115
 * comment mein, cookery/culinary/baking class/knife
 * skills/cooking school/kids cooking/ingredients
 * provided/recipe card/food allergy/private cooking/
 * taster class 0 non-test tip c676df0; neighbours
 * restaurant dietary menu, bakery cake order, catering,
 * childcare allergy, art apron, dog food par cooking
 * shape NAHI). Generic core: own-KB line quoted jab
 * listed, warna specific honest + team route; invented
 * price/fee/guarantee/free/timeframe/age/allergen-free
 * kabhi nahi. */
describe('brain118 cooking classes core',()=>{
  it('cooking classes availability + class fee compound, no hammock hijack',async()=>{
    const o=await S('cooking classes milti hain kya, class fee per person kitni hai?');
    expect(o.responseText).toMatch(/cooking class/i); expect(o.responseText).toMatch(/class fee|fee/i);
    expect(o.responseText).not.toMatch(CANNED); expect(o.responseText).not.toMatch(/hammock/i);
  });
  it('kids cooking + starting age compound honest',async()=>{
    const o=await S('bachon ke liye kids cooking classes hain kya, starting age kitni hai?');
    expect(o.responseText).toMatch(/kids cooking/i); expect(o.responseText).toMatch(/starting age|age/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('adult beginner + baking class compound',async()=>{
    const o=await S('adult beginner cooking classes hoti hain kya, baking class bhi milti hai kya?');
    expect(o.responseText).toMatch(/beginner/i); expect(o.responseText).toMatch(/baking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('knife skills + cuisine classes compound',async()=>{
    const o=await S('knife skills class hoti hai kya, Italian cuisine cooking class bhi hai kya?');
    expect(o.responseText).toMatch(/knife skills/i); expect(o.responseText).toMatch(/cuisine/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('ingredients provided vs bring own + apron equipment compound',async()=>{
    const o=await S('cooking class mein ingredients provided hote hain kya ya apne lane padte hain, apron aur equipment milta hai kya?');
    expect(o.responseText).toMatch(/ingredients/i); expect(o.responseText).toMatch(/apron/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('vegetarian gluten-free halal options compound honest',async()=>{
    const o=await S('cooking class mein vegetarian option milta hai kya, gluten-free aur halal option bhi hai kya?');
    expect(o.responseText).toMatch(/vegetarian/i); expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).toMatch(/halal/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('nut allergy care compound honest, allergen-free guarantee NAHI',async()=>{
    const o=await S('mere bachay ko nut allergy hai, kids cooking class mein nut allergy ka khayal rakha jata hai kya, pakka nut-free hoga kya?');
    expect(o.responseText).toMatch(/nut allergy/i);
    expect(o.responseText).not.toMatch(/pakka nut-free hoga|guaranteed nut-free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('private vs group cooking class compound',async()=>{
    const o=await S('private cooking class le sakte hain kya, ya group cooking class hi hoti hai?');
    expect(o.responseText).toMatch(/private/i); expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('class duration + recipe cards take home compound',async()=>{
    const o=await S('cooking class duration kitni hoti hai, recipe cards ghar le ja sakte hain kya?');
    expect(o.responseText).toMatch(/duration/i); expect(o.responseText).toMatch(/recipe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('food take home + trial taster class compound honest',async()=>{
    const o=await S('class mein banaya khana ghar le ja sakte hain kya, trial taster class milti hai kya?');
    expect(o.responseText).toMatch(/take home|ghar le/i); expect(o.responseText).toMatch(/trial|taster/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('reschedule class + teacher qualified chef compound',async()=>{
    const o=await S('cooking class reschedule kar sakte hain kya agar na aa saken, teacher qualified chef hai kya?');
    expect(o.responseText).toMatch(/reschedule/i); expect(o.responseText).toMatch(/qualified|chef/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('working with children check + birthday cooking party compound',async()=>{
    const o=await S('kids cooking teacher ka working with children check hota hai kya, birthday cooking party kar sakte hain kya?');
    expect(o.responseText).toMatch(/working with children/i); expect(o.responseText).toMatch(/birthday/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed ingredients apron dietary quoted',async()=>{
    const o=await ask('ingredients provided, apron equipment, vegetarian option aur halal option sab bata dein?',COOK_LISTED,{companyName:'Saffron Cooking School',businessType:'Cooking Classes'});
    expect(o.responseText).toMatch(/ingredients are provided/i); expect(o.responseText).toMatch(/vegetarian/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain118 cooking terms',()=>{
  it('listed kids age duration recipe take home quoted',async()=>{
    const o=await ask('kids cooking starting age, class duration, recipe cards aur khana take home sab bata dein?',COOK_LISTED,{companyName:'Saffron Cooking School',businessType:'Cooking Classes'});
    expect(o.responseText).toMatch(/starting age/i); expect(o.responseText).toMatch(/recipe cards/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed private group trial reschedule quoted',async()=>{
    const o=await ask('private cooking class, group cooking class, trial taster class aur reschedule sab bata dein?',COOK_LISTED,{companyName:'Saffron Cooking School',businessType:'Cooking Classes'});
    expect(o.responseText).toMatch(/private cooking/i); expect(o.responseText).toMatch(/rescheduling/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cooking seekhne guarantee honest, no generic garanti dump',async()=>{
    const o=await B('cooking class ke baad pakka chef banne ki guarantee mangne wale ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('class fee pakka honest, no human handoff hijack',async()=>{
    const o=await B('cooking class fee pakka mangne wale visitor ko widget kya jawab dega?');
    expect(o.responseText).toMatch(/class fee|fee/i);
    expect(o.responseText).not.toMatch(/human handoff/i); expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain118 wagbreeze/saas variants',()=>{
  it('WagBreeze cooking class fee + ingredients, no hammock hijack',async()=>{
    const o=await W('cooking classes milti hain kya, class fee kitni hai aur ingredients provided hote hain kya?');
    expect(o.responseText).toMatch(/class fee|fee/i); expect(o.responseText).toMatch(/ingredients/i);
    expect(o.responseText).not.toMatch(/hammock/i); expect(o.responseText).not.toMatch(CANNED);
  });
  it('WagBreeze vest exchange + cooking class booking compound dono hisse',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur cooking class booking bhi kar sakte hain kya?');
    expect(o.responseText).toMatch(/exchange/i); expect(o.responseText).toMatch(/cooking class booking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS cooking school capability, no pricing dump',async()=>{
    const o=await B('cooking school business ke liye BurFlow class fee aur ingredients provided ke sawal handle karega kya, fee invent kiye baghair?');
    expect(o.responseText).toMatch(/class fee|fee/i); expect(o.responseText).toMatch(/ingredients/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS multi-business cooking school + pet store alag knowledge',async()=>{
    const o=await B('cooking school aur pet store dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i); expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS kids cooking age + working with children, no widget dump',async()=>{
    const o=await B('kids cooking starting age aur working with children check ka sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/starting age|age/i); expect(o.responseText).toMatch(/working with children/i);
    expect(o.responseText).not.toMatch(/self-serve/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS dietary halal gluten-free, no pricing dump',async()=>{
    const o=await B('cooking class mein halal option aur gluten-free option ka sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/halal/i); expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS team building + birthday cooking party, no pricing dump',async()=>{
    const o=await B('team building cooking class aur birthday cooking party ka sawal widget handle karega kya?');
    expect(o.responseText).toMatch(/team building/i); expect(o.responseText).toMatch(/birthday/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('SaaS install no-coding jawab mehfooz (cooking hijack NAHI)',async()=>{
    const o=await B('mujhe coding nahi aati, widget phir bhi lag jayega kya website par?');
    expect(o.responseText).not.toMatch(/ingredients provided|kids cooking|class fee/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain118 maths',()=>{
  it('visitor-premise per-person maths + ingredients honest',async()=>{
    const o=await B('agar cooking class $90 per person ho aur 4 persons hon to total kitna hoga, aur ingredients provided us me shamil hain kya?');
    expect(o.responseText).toMatch(/360/); expect(o.responseText).toMatch(/ingredients/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise per-class maths + apron honest',async()=>{
    const o=await B('agar private cooking class $120 per class ho aur 3 classes hon to total kitna hoga, aur apron us me shamil hai kya?');
    expect(o.responseText).toMatch(/360/); expect(o.responseText).toMatch(/apron/i);
    expect(o.responseText).not.toMatch(PRICING_DUMP); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-person maths',async()=>{
    const o=await S('cooking class 4 persons ka total kitna hoga?');
    expect(o.responseText).toMatch(/360/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed per-class maths',async()=>{
    const o=await S('private cooking class 3 classes ka total kitna hoga?');
    expect(o.responseText).toMatch(/360/); expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated ingredients guard: maths only, no ingredients shape',async()=>{
    const o=await B('agar cooking class $90 per person ho aur 4 persons hon to total kitna hoga, ingredients nahi chahiye?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(/ingredients[^.]*listed nahi/i);
  });
  it('negated apron guard: maths only, no apron shape',async()=>{
    const o=await B('agar private cooking class $120 per class ho aur 3 classes hon to total kitna hoga, apron nahi chahiye?');
    expect(o.responseText).toMatch(/360/);
    expect(o.responseText).not.toMatch(/apron[^.]*listed nahi/i);
  });
});
describe('brain118 neighbour guards',()=>{
  it('restaurant dietary menu neighbour par cooking shape NAHI',async()=>{
    const o=await W('restaurant menu mein vegetarian aur gluten-free options hain kya, table booking kar sakte hain kya?');
    expect(o.responseText).not.toMatch(/ingredients provided|kids cooking|cooking class booking/i);
  });
  it('bakery birthday cake order neighbour par cooking shape NAHI',async()=>{
    const o=await W('birthday cake order karna hai bakery se, eggless cake milta hai kya?');
    expect(o.responseText).not.toMatch(/ingredients provided|kids cooking|cooking class/i);
  });
  it('catering wedding neighbour par cooking shape NAHI',async()=>{
    const o=await B('wedding catering ke liye per head menu price kitna hai, halal catering milti hai kya?');
    expect(o.responseText).not.toMatch(/ingredients provided|kids cooking|cooking class booking/i);
  });
  it('art class apron neighbour par cooking shape NAHI',async()=>{
    const o=await B('bachon ke liye kids art classes milti hain kya, apron aur paints provided hote hain kya?');
    expect(o.responseText).not.toMatch(/ingredients provided|kids cooking|cooking class/i);
  });
  it('car rental neighbour par cooking shape NAHI',async()=>{
    const o=await B('car rental par gaari hire kar sakte hain kya, security bond kitna hota hai?');
    expect(o.responseText).not.toMatch(/ingredients provided|kids cooking|cooking class/i);
  });
  it('childcare neighbour par cooking shape NAHI',async()=>{
    const o=await B('childcare enrolment kis age se shuru hoti hai, babies aur toddlers rooms hain kya?');
    expect(o.responseText).not.toMatch(/ingredients provided|kids cooking|cooking class/i);
  });
  it('dog vest neighbour par cooking shape NAHI',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, exchange kitne din mein hota hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/ingredients provided|cooking class booking|kids cooking/i);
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
