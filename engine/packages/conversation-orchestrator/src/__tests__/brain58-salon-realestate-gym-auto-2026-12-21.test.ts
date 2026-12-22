import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
'[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
'[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nDescription: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on.\nSize Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm',
'[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
'[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
'[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days. Delivery 7-17 days after dispatch.',
].join('\n\n');
const CLINIC=['[Dental Cleaning] Dental cleaning and checkup is A$95 for a 45 minute appointment.','[Teeth Whitening] Teeth whitening treatment is A$249.','[Hours] Open Monday to Friday, 8am to 6pm. Closed weekends.','[Insurance] We accept Delta Dental and Cigna insurance plans.','[Booking] Book an appointment online or by phone. New patients welcome.'].join('\n');
const REST=['[Menu] Chicken Biryani is A$22. Family Platter is A$58 and serves four people.','[Delivery] Delivery takes 45-60 minutes. Delivery fee is A$4.95 within 5km.','[Booking] Bookings for groups of 8 or more need one day notice.','[Hours] Open Tuesday to Sunday, 11am to 10pm. Closed Mondays.','[Dietary] Vegetarian and gluten-free options are marked on the menu.'].join('\n');
const SALON=['[Haircut] Ladies haircut and blow dry is A$65 for a 60 minute appointment. Mens haircut is A$45.','[Colour] Balayage colour service is A$180. Full head foils are A$160.','[Facial] Signature facial is A$90 for 60 minutes.','[Nails] Manicure is A$35. Pedicure is A$50.','[Hours] Open Tuesday to Saturday, 9am to 7pm. Closed Sunday and Monday.','[Booking] Book online or call the salon. Walk-ins welcome on weekdays. Bridal packages are quoted after a consultation.'].join('\n');
const REAL=['[Rental Parramatta] 3 bedroom house for rent in Parramatta at A$850 per week, available now.','[Rental Chatswood] 2 bedroom apartment for rent in Chatswood at A$620 per week, available 5 January.','[For Sale Epping] 4 bedroom house for sale in Epping, guide price A$1,250,000.','[Inspections] Open home inspections are Saturday 11am to 11:30am. Private inspections by appointment.','[Bond] Rental bond is 4 weeks rent. Applications need photo ID and two recent payslips.','[Hours] Office open Monday to Friday 9am to 5:30pm, Saturday 9am to 1pm.'].join('\n');
const GYM=['[Membership] Gym membership is A$19 per week with a A$49 joining fee. No lock-in contract.','[Personal Training] Personal training is A$60 per session.','[Classes] Yoga classes run Monday and Wednesday at 6pm. Spin classes run Tuesday and Thursday at 6:30am.','[Hours] Open every day 5am to 10pm, including public holidays.','[Trial] A free 3-day trial pass is available for new members.','[Freeze] Membership can be frozen for up to 8 weeks per year. Cancellation needs 30 days notice.'].join('\n');
const AUTO=['[Oil Change] Oil and filter change is A$129.','[Brakes] Brake pad replacement is A$249 per axle.','[Logbook Service] Logbook service is A$199.','[Tyres] New tyres from A$149 each including fitting.','[Hours] Open Monday to Friday 8am to 5:30pm, Saturday 9am to 1pm. Closed Sundays.','[Warranty] All repairs include a 12 month parts and labour warranty. Courtesy car available subject to booking.'].join('\n');
function ask(message:string,opts:any={}){const dump=opts.dump??LIVE;const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:opts.turns??[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:opts.profile??{companyName:'WagBreeze Australia',businessType:'pet'}} as any) as Promise<any>;}
const T=(pairs:[string,string][])=>pairs.map(([message,response])=>({message,response,polarity:0,frustration:0,urgency:0,timestamp:Date.now()}));
const S=(m:string)=>ask(m,{dump:SALON,profile:{companyName:'Glow Studio',businessType:'Hair salon and spa'}});
const RE=(m:string)=>ask(m,{dump:REAL,profile:{companyName:'Harbour Realty',businessType:'Real estate agency'}});
const G=(m:string)=>ask(m,{dump:GYM,profile:{companyName:'Pulse Fitness',businessType:'Gym and fitness'}});
const AU=(m:string)=>ask(m,{dump:AUTO,profile:{companyName:'City Auto Care',businessType:'Auto repair workshop'}});
const C=(m:string)=>ask(m,{dump:CLINIC,profile:{companyName:'Bright Dental',businessType:'Dental clinic'}});
const R=(m:string)=>ask(m,{dump:REST,profile:{companyName:'Spice Route',businessType:'Restaurant'}});

const CANNED58=/don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
/** Brain58 — hourly hunt 23:53 PKT: Brain57 partials specific
 * (kids cleaning, pizza, 10km delivery, vest durability) + fresh
 * salon/real-estate/gym/auto verticals + new multi-turn combos.
 * 72 shapes probed; reproduce-first fails below. */
describe('brain58 partials specific',()=>{
  it('bachon ki cleaning: specific, listed cleaning quoted, no invented kids fee',async()=>{
    const o=await C('bachon ki cleaning bhi hoti hai kitne ki');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/bachon|kids/i);
    expect(o.responseText).toMatch(/95/);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('kids cleaning EN specific',async()=>{
    const o=await C('do you do cleaning for kids and how much');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/95/);
  });
  it('pizza: specific not listed + listed menu',async()=>{
    const o=await R('pizza milta hai kya menu mein');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/pizza/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/biryani|platter/i);
  });
  it('10km delivery fee: beyond listed 5km honest, no shipping garble',async()=>{
    const o=await R('10km door delivery fee kitni hogi');
    expect(o.responseText).toMatch(/5km/);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/Shipping ki tafseel/);
  });
  it('vest durability: specific honest, not price only',async()=>{
    const o=await ask('ye vest kitne arse chalega mazboot hai kya');
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/59\.95/);
  });
});
describe('brain58 salon',()=>{
  it('baal katwane ambiguous: ladies+mens both rates',async()=>{
    const o=await S('baal katwane ke kitne paise hain');
    expect(o.responseText).toMatch(/65/); expect(o.responseText).toMatch(/45/);
  });
  it('mardon ke baal: mens 45',async()=>{
    const o=await S('mardon ke baal katne ka rate batao');
    expect(o.responseText).toMatch(/45/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('balayage: 180',async()=>{
    const o=await S('balayage karwana hai kitna lagega');
    expect(o.responseText).toMatch(/180/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('facial duration+price: 60 minutes 90',async()=>{
    const o=await S('facial kitni der ka hota hai aur price');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).toMatch(/90/);
  });
  it('Monday booking: closed Mon decline, no capture',async()=>{
    const o=await S('Monday ko haircut ki booking kar do');
    expect(o.responseText).toMatch(/band|closed/i);
    expect(o.responseText).not.toMatch(/note kar li hai|noted your/i);
  });
  it('walk-in Saturday: weekdays only listed',async()=>{
    const o=await S('Saturday ko baghair booking aa sakte hain');
    expect(o.responseText).toMatch(/walk-in/i);
    expect(o.responseText).toMatch(/weekday/i);
    expect(o.responseText).not.toMatch(/note kar li hai/);
  });
  it('bridal package: consultation quote listed',async()=>{
    const o=await S('bridal package kitne ka hai');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/consultation/i);
    expect(o.responseText).not.toMatch(/\$\s?\d/);
  });
  it('mehndi unlisted specific',async()=>{
    const o=await S('mehndi bhi lagate hain kya');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/mehndi/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('band time: 7pm listed',async()=>{
    const o=await S('salon raat ko kitne baje band hota hai');
    expect(o.responseText).toMatch(/7pm/); expect(o.responseText).not.toMatch(CANNED58);
  });
});
describe('brain58 real-estate',()=>{
  it('Parramatta rent 850/week',async()=>{
    const o=await RE('Parramatta wala ghar rent kitna hai');
    expect(o.responseText).toMatch(/850/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('sab se sasta rent: Chatswood 620',async()=>{
    const o=await RE('sab se sasta rent wala konsa hai');
    expect(o.responseText).toMatch(/Chatswood/); expect(o.responseText).toMatch(/620/);
  });
  it('Chatswood available 5 January',async()=>{
    const o=await RE('Chatswood apartment kab se available hai');
    expect(o.responseText).toMatch(/5 January/);
  });
  it('bond Parramatta amount 3400 (4 weeks)',async()=>{
    const o=await RE('Parramatta wale ghar ka bond kitna hoga');
    expect(o.responseText).toMatch(/3,?400/);
  });
  it('inspection time Saturday 11am',async()=>{
    const o=await RE('ghar dekhne kab aa sakte hain inspection time');
    expect(o.responseText).toMatch(/11am/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('Epping sale 1,250,000',async()=>{
    const o=await RE('Epping wala ghar kitne ka hai khareedna hai');
    expect(o.responseText).toMatch(/1,250,000/);
  });
  it('2 bedroom: Chatswood not Parramatta 3bed',async()=>{
    const o=await RE('2 bedroom wala rent par hai kya kitna');
    expect(o.responseText).toMatch(/Chatswood/); expect(o.responseText).toMatch(/620/);
  });
  it('5 bedroom: specific not listed + listed options',async()=>{
    const o=await RE('5 bedroom ghar hai koi rent par');
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/3 bedroom|2 bedroom/);
  });
  it('monthly conversion Chatswood approx 2687',async()=>{
    const o=await RE('Chatswood ka mahine ka rent kitna bane ga');
    expect(o.responseText).toMatch(/2,?68[67]/);
    expect(o.responseText).toMatch(/620/);
  });
  it('pets specific honest',async()=>{
    const o=await RE('rent wale ghar mein kutta rakh sakte hain');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
});
describe('brain58 gym',()=>{
  it('lock-in: no lock-in listed',async()=>{
    const o=await G('contract lock-in hai ya kabhi bhi chor sakte hain');
    expect(o.responseText).toMatch(/lock-in/i); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('spin subah: Tue/Thu 6:30am',async()=>{
    const o=await G('subah wali spin class kis din hoti hai');
    expect(o.responseText).toMatch(/6:30am/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('freeze: up to 8 weeks',async()=>{
    const o=await G('chuttiyon mein membership freeze ho sakti hai');
    expect(o.responseText).toMatch(/8 weeks/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('cancel notice 30 days, no refund wording',async()=>{
    const o=await G('membership cancel karne ke liye kitne din pehle batana hai');
    expect(o.responseText).toMatch(/30 days/);
    expect(o.responseText).not.toMatch(/return\/refund/);
  });
  it('personal trainer 60/session',async()=>{
    const o=await G('personal trainer kitne ka hai per session');
    expect(o.responseText).toMatch(/60/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('public holiday open listed',async()=>{
    const o=await G('public holiday par gym khula hota hai');
    expect(o.responseText).toMatch(/public holiday/i);
    expect(o.responseText).not.toMatch(CANNED58);
  });
  it('band time 10pm',async()=>{
    const o=await G('gym raat kitne baje band hota hai');
    expect(o.responseText).toMatch(/10pm/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('sauna unlisted specific',async()=>{
    const o=await G('gym mein sauna bhi hai kya');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/sauna/i);
  });
});
describe('brain58 auto',()=>{
  it('oil change 129',async()=>{
    const o=await AU('oil change karwana hai kitne ka hai');
    expect(o.responseText).toMatch(/129/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('chaar tyres total from 596',async()=>{
    const o=await AU('chaar tyres lagwaun to total kitna hoga');
    expect(o.responseText).toMatch(/596/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('pink slip unlisted specific, no invented fee',async()=>{
    const o=await AU('pink slip inspection bhi karte hain kitne ka');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/\$\s?\d/);
  });
  it('tow unlisted specific',async()=>{
    const o=await AU('gaari tow karke la sakte hain kya');
    expect(o.responseText).not.toMatch(CANNED58);
    expect(o.responseText).toMatch(/tow/i);
  });
});
describe('brain58 multi-turn',()=>{
  it('gym wohi wala freeze: 8 weeks not price only',async()=>{
    const o=await ask('wohi wala freeze bhi ho sakta hai kya',{dump:GYM,profile:{companyName:'Pulse Fitness',businessType:'Gym and fitness'},turns:T([['membership kitne ki hai','Membership A$19 per week hai, joining fee A$49.']])});
    expect(o.responseText).toMatch(/8 weeks/);
  });
  it('real usi ka bond: Chatswood 2480',async()=>{
    const o=await ask('usi ka bond kitna bane ga',{dump:REAL,profile:{companyName:'Harbour Realty',businessType:'Real estate agency'},turns:T([['Chatswood apartment rent kitna hai','Chatswood 2 bedroom apartment A$620 per week hai.']])});
    expect(o.responseText).toMatch(/2,?480/);
  });
  it('auto doosra wala: brake pads 249',async()=>{
    const o=await ask('doosra wala kitne ka hai',{dump:AUTO,profile:{companyName:'City Auto Care',businessType:'Auto repair workshop'},turns:T([['oil change aur brake pads ke rate batao','Oil change A$129 hai aur brake pad replacement A$249 per axle hai.']])});
    expect(o.responseText).toMatch(/249/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('pehle wale switch-back: vest 59.95',async()=>{
    const o=await ask('acha pehle wale ki price phir batao',{turns:T([['vest kitne ka hai','Dog Cooling Vest A$59.95 hai.'],['fountain ka batao','Cat Water Fountain A$79.95 hai.']])});
    expect(o.responseText).toMatch(/59\.95/); expect(o.responseText).not.toMatch(CANNED58);
  });
  it('auto do tyres total from 298 (history)',async()=>{
    const o=await ask('do tyres ka total kitna hoga',{dump:AUTO,profile:{companyName:'City Auto Care',businessType:'Auto repair workshop'},turns:T([['tyre kitne ka hai','New tyres from A$149 each hain.']])});
    expect(o.responseText).toMatch(/298/);
  });
  it('real rent nahi khareedna: Epping sale',async()=>{
    const o=await ask('rent nahi chahiye, khareedne wala ghar batao price ke saath',{dump:REAL,profile:{companyName:'Harbour Realty',businessType:'Real estate agency'},turns:T([['rent wale ghar batao','Parramatta A$850 per week, Chatswood A$620 per week.']])});
    expect(o.responseText).toMatch(/1,250,000|Epping/);
  });
  it('salon dono mein sasta: manicure 35, no competitor claim',async()=>{
    const o=await ask('dono mein se sasta konsa hai',{dump:SALON,profile:{companyName:'Glow Studio',businessType:'Hair salon and spa'},turns:T([['manicure aur pedicure ke rate','Manicure A$35 hai aur pedicure A$50 hai.']])});
    expect(o.responseText).toMatch(/Manicure/); expect(o.responseText).toMatch(/35/);
    expect(o.responseText).not.toMatch(/Doosri dukaan/);
  });
});
describe('brain58 guards (already honest, must stay)',()=>{
  it('cross-leak: salon/gym/auto/real no foreign price',async()=>{
    expect((await S('dog cooling vest kitne ka hai')).responseText).not.toMatch(/59\.95/);
    expect((await G('chicken biryani kitne ki hai')).responseText).not.toMatch(/\b22\b/);
    expect((await AU('haircut kitne ka hai')).responseText).not.toMatch(/45|65/);
    expect((await RE('facial kitne ka hai')).responseText).not.toMatch(/90/);
  });
  it('known rates still work',async()=>{
    expect((await S('manicure aur pedicure dono karwaun to total kitna')).responseText).toMatch(/85/);
    expect((await G('membership kitne ki hai')).responseText).toMatch(/19/);
    expect((await AU('oil change aur brake pads dono karwaun to total')).responseText).toMatch(/378/);
    expect((await ask('rates btao')).responseText).toMatch(/59\.95/);
  });
});
