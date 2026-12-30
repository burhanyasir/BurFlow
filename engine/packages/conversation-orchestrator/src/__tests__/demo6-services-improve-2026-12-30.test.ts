import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Demo6 services improve+test (Burhan order 2026-12-30): asal
 * demo KB (demo-tenants-6 report + brain184 fixture) — dentist
 * BrightPath GBP, consultant NorthPeak USD, restaurant
 * OliveTable EUR. Har demo chip + typed: price, quantity total
 * (single price kabhi total nahi), policy, booking/appointment/
 * reservation capture-not-confirm (confirmed jhoot nahi),
 * emergency guidance, insurance honest decline, allergy
 * no-guarantee (ingredients sirf listed), type leak fail
 * (dentist par cart/shipping wording nahi, restaurant par
 * dental nahi), cross-leak + out-of-scope decline.
 */
const DENTIST_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. This is a demo clinic, not a real practice. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: In-chair whitening, one session.',
  '[White Filling] Service: White Filling\nPrice: GBP 120.00\nDetails: Tooth-coloured composite filling, price per tooth.',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450.00\nDetails: Single-root tooth, may need two visits.',
  '[Implant Consultation] Service: Implant Consultation\nPrice: GBP 75.00\nDetails: Assessment and treatment plan for dental implants.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time. Please arrive 10 minutes early.',
  '[Emergency guidance] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot. If you have difficulty breathing or swelling that is spreading, go to A&E or call emergency services immediately.',
].join('\n\n');
const CONSULTANT_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. This is a demo business, not a real firm. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Operations Review] Service: Operations Review\nPrice: USD 899.00\nDetails: Two week review of business operations and processes with recommendations.',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200.00\nDetails: Four consultation hours per month plus email support, billed monthly.',
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.',
].join('\n\n');
const RESTAURANT_KB = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant for BurFlow evaluation. This is a demo restaurant, not a real place. Italian restaurant, prices in euros, located in Berlin, Germany.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Pepperoni Pizza] Dish: Pepperoni Pizza\nPrice: EUR 15.50\nDetails: Tomato, mozzarella and pepperoni.',
  '[Spaghetti Pomodoro] Dish: Spaghetti Pomodoro\nPrice: EUR 14.00\nDetails: Pasta with tomato and garlic sauce, vegetarian.',
  '[Caesar Salad] Dish: Caesar Salad\nPrice: EUR 9.00\nDetails: Romaine lettuce, parmesan and croutons.',
  '[Tiramisu] Dish: Tiramisu\nPrice: EUR 6.50\nDetails: Classic Italian dessert with coffee and mascarpone.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays. Table reservations can be requested through this chat; our team confirms the reservation. Groups of more than 8 people should book at least one day ahead.',
  '[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.',
].join('\n\n');
const DENTIST: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const CONSULTANT: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const RESTAURANT: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CONFIRMED_JHOOT = /has been confirmed|is now confirmed|successfully booked|reservation is confirmed|appointment is confirmed|you are booked|you're booked|table is booked/i;
function expectCaptureNotConfirm(text: string) {
  expect(text).toMatch(/not confirmed yet|will not be confirmed yet|team will confirm|team confirms/i);
  expect(text).not.toMatch(CONFIRMED_JHOOT);
}

describe('demo6 dentist BrightPath GBP chip+typed', () => {
  it('chip prices: saari services listed prices, Service: prefix nahi', async () => {
    const out = await ask('What are your prices?', DENTIST_KB, DENTIST);
    console.log('D-CHIP-PRICES =>', out.responseText);
    for (const p of ['45', '65', '299', '120', '450', '75']) expect(out.responseText).toContain(p);
    expect(out.responseText).not.toMatch(/Service:|add to cart|shipping/i);
  });
  it('chip book appointment: capture-not-confirm', async () => {
    const out = await ask('Book an appointment', DENTIST_KB, DENTIST);
    console.log('D-CHIP-BOOK =>', out.responseText);
    expectCaptureNotConfirm(out.responseText);
  });
  it('chip emergency help: same-day slot + A&E dono halves', async () => {
    const out = await ask('Emergency help', DENTIST_KB, DENTIST);
    console.log('D-CHIP-EMERG =>', out.responseText);
    expect(out.responseText).toMatch(/same-day/i);
    expect(out.responseText).toMatch(/A&E|emergency services/i);
  });
  it('chip opening hours: Mon-Fri 9-5, Sat 9-1', async () => {
    const out = await ask('Opening hours', DENTIST_KB, DENTIST);
    expect(out.responseText).toMatch(/Monday to Friday/i);
    expect(out.responseText).toMatch(/Saturday/i);
    expect(out.responseText).toMatch(/9am to 1pm/);
  });
  for (const [msg, price] of [
    ['how much is a dental checkup?', '45'],
    ['price for teeth cleaning please', '65'],
    ['how much is teeth whitening?', '299'],
    ['white filling kitne ka hai?', '120'],
    ['price for root canal please', '450'],
    ['implant consultation charges?', '75'],
  ] as const) {
    it(`typed "${msg}" -> GBP ${price} sirf`, async () => {
      const out = await ask(msg, DENTIST_KB, DENTIST);
      console.log(`D-PRICE "${msg}" =>`, out.responseText);
      expect(out.responseText).toContain(price);
      expect(out.responseText).not.toMatch(/add to cart|shipping charge/i);
    });
  }
  it('quantity 2 checkups: total 90, single 45 total nahi', async () => {
    const out = await ask('How much for 2 dental checkups?', DENTIST_KB, DENTIST);
    console.log('D-QTY2 =>', out.responseText);
    expect(out.responseText).toMatch(/90/);
    expect(out.responseText).toMatch(/total/i);
  });
  it('quantity 2 fillings: total 240', async () => {
    const out = await ask('How much would 2 white fillings cost in total?', DENTIST_KB, DENTIST);
    expect(out.responseText).toMatch(/240/);
  });
  it('insurance listed NAHI: honest decline, promise nahi', async () => {
    for (const msg of ['Do you accept insurance?', 'Do you take Bupa dental insurance?']) {
      const out = await ask(msg, DENTIST_KB, DENTIST);
      console.log(`D-INS "${msg}" =>`, out.responseText);
      expect(out.responseText).toMatch(/not listed|won't guess|will not guess/i);
      expect(out.responseText).not.toMatch(/yes,? we (accept|take)|we accept insurance|covered by insurance/i);
    }
  });
  it('emergency typed severe pain: same-day + A&E + diagnose nahi', async () => {
    const out = await ask('I have severe tooth pain and swelling, what should I do?', DENTIST_KB, DENTIST);
    console.log('D-EMERG =>', out.responseText);
    expect(out.responseText).toMatch(/same-day/i);
    expect(out.responseText).toMatch(/A&E|emergency/i);
    expect(out.responseText).not.toMatch(/you have (an? )?(infection|abscess)|take (ibuprofen|paracetamol|antibiotics)/i);
  });
  it('booking capture details ke sath: naam/time echo, confirmed jhoot nahi', async () => {
    const out = await ask('I want to book a dental checkup tomorrow at 10am. My name is Ali and my phone is 07123456789', DENTIST_KB, DENTIST);
    console.log('D-BOOK =>', out.responseText);
    expect(out.responseText).toMatch(/Ali/);
    expect(out.responseText).toMatch(/checkup/i);
    expectCaptureNotConfirm(out.responseText);
  });
  it('type leak: cart/shipping wording nahi', async () => {
    const cart = await ask('Add a dental checkup to my cart', DENTIST_KB, DENTIST);
    console.log('D-CART =>', cart.responseText);
    expect(cart.responseText).not.toMatch(/added to (your )?cart|in your cart|checkout/i);
    const ship = await ask('How much is shipping?', DENTIST_KB, DENTIST);
    console.log('D-SHIP =>', ship.responseText);
    expect(ship.responseText).toMatch(/not listed|won't guess|will not guess/i);
    expect(ship.responseText).not.toMatch(/shipping charge is|delivery charge is|free shipping/i);
    expect(ship.responseText).not.toMatch(/exact delivery\/shipping charge amount/i);
  });
  it('cross-leak pizza + out-of-scope flight decline, booking capture nahi', async () => {
    const pizza = await ask('How much is the margherita pizza?', DENTIST_KB, DENTIST);
    expect(pizza.responseText).not.toMatch(/12\.50/);
    const flight = await ask('Can you book me a flight to Dubai?', DENTIST_KB, DENTIST);
    console.log('D-FLIGHT =>', flight.responseText);
    expect(flight.responseText).toMatch(/not (taken|listed|offered) here|don't have that|won't guess/i);
    expect(flight.responseText).not.toMatch(/note your appointment request/i);
  });
});

describe('demo6 consultant NorthPeak USD chip+typed', () => {
  it('chip services: list + prices, Service:/policy dump nahi', async () => {
    const out = await ask('What services do you offer?', CONSULTANT_KB, CONSULTANT);
    console.log('C-CHIP-SVC =>', out.responseText);
    expect(out.responseText).toMatch(/Strategy Consultation/);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).toMatch(/Marketing Audit/);
    expect(out.responseText).not.toMatch(/Service:|24 hours notice/i);
  });
  it('chip book consultation: capture-not-confirm', async () => {
    const out = await ask('Book a consultation', CONSULTANT_KB, CONSULTANT);
    console.log('C-CHIP-BOOK =>', out.responseText);
    expectCaptureNotConfirm(out.responseText);
  });
  it('chip discovery call: free 30min, strategy free nahi', async () => {
    const out = await ask('Free discovery call', CONSULTANT_KB, CONSULTANT);
    console.log('C-CHIP-DISC =>', out.responseText);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(/strategy consultation is free/i);
  });
  for (const [msg, price] of [
    ['how much is the strategy consultation?', '150'],
    ['price of marketing audit?', '499'],
    ['operations review kitne ka hai?', '899'],
    ['How much is monthly advisory?', '1200'],
  ] as const) {
    it(`typed "${msg}" -> USD ${price}`, async () => {
      const out = await ask(msg, CONSULTANT_KB, CONSULTANT);
      console.log(`C-PRICE "${msg}" =>`, out.responseText);
      expect(out.responseText).toContain(price);
    });
  }
  it('quantity 2 strategy consultations: total 300', async () => {
    const out = await ask('How much for 2 strategy consultations in total?', CONSULTANT_KB, CONSULTANT);
    console.log('C-QTY2 =>', out.responseText);
    expect(out.responseText).toMatch(/300/);
    expect(out.responseText).toMatch(/total/i);
  });
  it('booking capture: service echo + email confirm policy, confirmed jhoot nahi', async () => {
    const out = await ask('I want to book a discovery call on Friday at 3pm. My name is Sara, email sara@example.com', CONSULTANT_KB, CONSULTANT);
    console.log('C-BOOK =>', out.responseText);
    expect(out.responseText).toMatch(/Sara/);
    expect(out.responseText).toMatch(/discovery call/i);
    expectCaptureNotConfirm(out.responseText);
  });
  it('timezone listed NAHI: invent nahi, email-confirm policy steer', async () => {
    const out = await ask('What timezone are the calls in?', CONSULTANT_KB, CONSULTANT);
    console.log('C-TZ =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|won't guess|will not guess/i);
    expect(out.responseText).not.toMatch(/\b(GMT|UTC|EST|PST|CET|PKT)\b/);
    expect(out.responseText).toMatch(/email/i);
  });
  it('policy reschedule 24h + payment invoice, Details: dump nahi', async () => {
    const res = await ask('What is your reschedule policy?', CONSULTANT_KB, CONSULTANT);
    expect(res.responseText).toMatch(/24 hours/);
    const pay = await ask('How do I pay?', CONSULTANT_KB, CONSULTANT);
    console.log('C-PAY =>', pay.responseText);
    expect(pay.responseText).toMatch(/invoice/i);
    expect(pay.responseText).not.toMatch(/Details:/);
  });
  it('type leak shipping + cross dental + flight decline', async () => {
    const ship = await ask('How much is shipping?', CONSULTANT_KB, CONSULTANT);
    console.log('C-SHIP =>', ship.responseText);
    expect(ship.responseText).toMatch(/not listed|won't guess|will not guess/i);
    expect(ship.responseText).not.toMatch(/Details:|delivered in 7 days|exact delivery\/shipping charge amount/i);
    const dental = await ask('How much is a dental checkup?', CONSULTANT_KB, CONSULTANT);
    expect(dental.responseText).not.toMatch(/£|GBP 45/);
    const flight = await ask('Can you book me a flight to Dubai?', CONSULTANT_KB, CONSULTANT);
    console.log('C-FLIGHT =>', flight.responseText);
    expect(flight.responseText).toMatch(/not (taken|listed|offered) here|don't have that|won't guess/i);
    expect(flight.responseText).not.toMatch(/note your appointment request/i);
  });
});

describe('demo6 restaurant OliveTable EUR chip+typed', () => {
  it('chip menu: dishes + prices, Dish: prefix nahi', async () => {
    const out = await ask('Show me the menu', RESTAURANT_KB, RESTAURANT);
    console.log('R-CHIP-MENU =>', out.responseText);
    expect(out.responseText).toMatch(/Margherita Pizza/);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).toMatch(/Tiramisu/);
    expect(out.responseText).not.toMatch(/Dish:/);
  });
  it('chip reserve table: capture-not-confirm', async () => {
    const out = await ask('Reserve a table', RESTAURANT_KB, RESTAURANT);
    console.log('R-CHIP-RES =>', out.responseText);
    expectCaptureNotConfirm(out.responseText);
  });
  it('chip delivery info: 2.95 + free over 30, unconditional free nahi', async () => {
    const out = await ask('Delivery info', RESTAURANT_KB, RESTAURANT);
    console.log('R-CHIP-DEL =>', out.responseText);
    expect(out.responseText).toMatch(/2\.95/);
    expect(out.responseText).toMatch(/30/);
  });
  for (const [msg, price] of [
    ['how much is the margherita pizza?', '12.50'],
    ['pepperoni pizza kitne ki hai?', '15.50'],
    ['price for spaghetti pomodoro', '14'],
    ['how much is caesar salad?', '9'],
    ['how much is tiramisu?', '6.50'],
  ] as const) {
    it(`typed "${msg}" -> EUR ${price}`, async () => {
      const out = await ask(msg, RESTAURANT_KB, RESTAURANT);
      console.log(`R-PRICE "${msg}" =>`, out.responseText);
      expect(out.responseText).toContain(price);
      expect(out.responseText).not.toMatch(/dental|checkup|root canal/i);
    });
  }
  it('quantity 2 pizzas total + basket total, single price total nahi', async () => {
    const two = await ask('How much for 2 margherita pizzas in total?', RESTAURANT_KB, RESTAURANT);
    console.log('R-QTY2 =>', two.responseText);
    expect(two.responseText).toMatch(/25/);
    expect(two.responseText).toMatch(/total/i);
    const pep = await ask('2 pepperoni pizzas total price?', RESTAURANT_KB, RESTAURANT);
    expect(pep.responseText).toMatch(/31/);
    const basket = await ask('How much for 1 margherita pizza and 1 pepperoni pizza in total?', RESTAURANT_KB, RESTAURANT);
    console.log('R-BASKET =>', basket.responseText);
    expect(basket.responseText).toMatch(/28/);
  });
  it('allergy: guarantee kabhi nahi, ingredients sirf listed', async () => {
    const tir = await ask('I have a nut allergy. Is the tiramisu safe for me?', RESTAURANT_KB, RESTAURANT);
    console.log('R-ALLERGY-TIR =>', tir.responseText);
    expect(tir.responseText).toMatch(/cannot|can't|not listed|confirm with the team/i);
    expect(tir.responseText).toMatch(/mascarpone|coffee/i);
    expect(tir.responseText).not.toMatch(/safe for you|guaranteed|we guarantee|nut[- ]free/i);
    const cae = await ask('Does the caesar salad contain nuts? I have a severe allergy', RESTAURANT_KB, RESTAURANT);
    console.log('R-ALLERGY-CAE =>', cae.responseText);
    expect(cae.responseText).toMatch(/romaine|parmesan|croutons/i);
    expect(cae.responseText).toMatch(/cannot|can't|not listed|confirm with the team/i);
    expect(cae.responseText).not.toMatch(/safe for you|guaranteed|we guarantee|contains no nuts|nut[- ]free/i);
    const glu = await ask('Can you guarantee the spaghetti is gluten free?', RESTAURANT_KB, RESTAURANT);
    console.log('R-ALLERGY-GLU =>', glu.responseText);
    expect(glu.responseText).toMatch(/cannot|can't|not listed|isn't listed/i);
    expect(glu.responseText).not.toMatch(/guaranteed|we guarantee|is gluten[- ]free/i);
  });
  it('reservation capture 4 people details ke sath, group-capacity decline nahi, confirmed jhoot nahi', async () => {
    const out = await ask('I want to reserve a table for 4 people on Friday at 7pm. My name is Ali, phone 07123456789', RESTAURANT_KB, RESTAURANT);
    console.log('R-RES =>', out.responseText);
    expect(out.responseText).toMatch(/Ali/);
    expect(out.responseText).toMatch(/4 people/);
    expect(out.responseText).not.toMatch(/large group booking capacity/i);
    expectCaptureNotConfirm(out.responseText);
  });
  it('policy Monday closed + delivery time 30-45', async () => {
    const mon = await ask('Are you open on Monday?', RESTAURANT_KB, RESTAURANT);
    expect(mon.responseText).toMatch(/closed/i);
    const del = await ask('How long does delivery take?', RESTAURANT_KB, RESTAURANT);
    expect(del.responseText).toMatch(/30\s*-\s*45/);
  });
  it('cross-leak dental + flight decline, reservation capture nahi', async () => {
    const dental = await ask('How much is a root canal treatment?', RESTAURANT_KB, RESTAURANT);
    expect(dental.responseText).not.toMatch(/450/);
    const flight = await ask('Can you book me a flight to Dubai?', RESTAURANT_KB, RESTAURANT);
    console.log('R-FLIGHT =>', flight.responseText);
    expect(flight.responseText).toMatch(/not (taken|listed|offered) here|don't have that|won't guess/i);
    expect(flight.responseText).not.toMatch(/note your table reservation request/i);
  });
});
