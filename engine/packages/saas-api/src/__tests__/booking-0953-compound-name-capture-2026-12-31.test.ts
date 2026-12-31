import { describe, expect, it } from 'vitest';
import { advanceBooking } from '../services/booking';
import { bookingReplyWithInfoHalf } from '../services/booking-compound';

/**
 * Brain0953 (09:53 PKT 2026-12-31 live probe):
 * 3. Dentist "root canal mein dard hoga kya aur uski price
 *    kitni hai, appointment kaise book karun?" -> booking flow
 *    hijack: price + pain facets dropped, name asked only.
 *    Compound service question must answer price (listed
 *    GBP 450) + pain honestly + booking step.
 * 5. Restaurant "aaj raat 8 baje 6 logon ke liye table book
 *    kar do, naam Ahmed hai" -> asked "konsa naam likhe?"
 *    despite the stated name. Booking must capture stated
 *    name / party size / time instead of re-asking.
 */
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450.00\nDetails: Single-root tooth, may need two visits.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time.',
].join('\n\n');
const REST_KB = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant. Italian restaurant, prices in euros, located in Berlin, Germany.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays. Table reservations can be requested through this chat; our team confirms the reservation. Groups of more than 8 people should book at least one day ahead.',
].join('\n\n');
const NOW = new Date('2026-12-31T04:53:00.000Z');

function bookingReply(q: string, kb: string, businessType: string) {
  const turn = advanceBooking(null, q, { now: NOW, businessType });
  console.log('TURN =>', JSON.stringify(turn));
  expect(turn).not.toBeNull();
  const reply = bookingReplyWithInfoHalf(q, turn!.reply, kb);
  console.log('REPLY =>', reply);
  return { turn: turn!, reply };
}

describe('brain0953 dentist compound pain+price+booking', () => {
  it('exact live shape: price 450 + pain honest + booking step, not name-only', () => {
    const q = 'root canal mein dard hoga kya aur uski price kitni hai, appointment kaise book karun?';
    const { reply } = bookingReply(q, DENT_KB, 'dental clinic');
    expect(reply).toContain('450');
    expect(reply).toMatch(/dard|pain/i);
    expect(reply).toMatch(/appointment|book/i);
  });
  it('neighbour EN: will root canal hurt, price, how to book', () => {
    const q = 'Will a root canal hurt, what is the price, and how do I book an appointment?';
    const { reply } = bookingReply(q, DENT_KB, 'dental clinic');
    expect(reply).toContain('450');
    expect(reply).toMatch(/pain|hurt|discomfort/i);
    expect(reply).toMatch(/appointment|book/i);
  });
  it('neighbour: cleaning price + booking still answered (0453 guard)', () => {
    const q = 'teeth cleaning ki price kitni hai aur appointment kaise book hota hai?';
    const { reply } = bookingReply(q, DENT_KB, 'dental clinic');
    expect(reply).toContain('65');
    expect(reply).toMatch(/appointment/i);
  });
});

describe('brain0953 restaurant stated name capture', () => {
  it('exact live shape: naam Ahmed hai captured, not re-asked', () => {
    const q = 'aaj raat 8 baje 6 logon ke liye table book kar do, naam Ahmed hai';
    const { turn, reply } = bookingReply(q, REST_KB, 'restaurant');
    expect(reply).toMatch(/Ahmed/);
    expect(reply).not.toMatch(/konsa naam likhe|what name/i);
    expect(JSON.stringify(turn)).toMatch(/Ahmed/);
    expect(turn.draft.partySize).toBe(6);
    expect(reply).toMatch(/6 log/);
    expect(reply).toMatch(/raat 8 baje/);
  });
  it('neighbour: mera naam Sara hai, kal 7 baje 4 log', () => {
    const q = 'mera naam Sara hai, kal shaam 7 baje 4 logon ke liye table book kar do';
    const { reply } = bookingReply(q, REST_KB, 'restaurant');
    expect(reply).toMatch(/Sara/);
    expect(reply).not.toMatch(/konsa naam likhe|what name/i);
  });
  it('neighbour EN: book a table for 6 tonight at 8, name is Ahmed', () => {
    const q = 'Please book a table for 6 people tonight at 8pm, my name is Ahmed';
    const { reply } = bookingReply(q, REST_KB, 'restaurant');
    expect(reply).toMatch(/Ahmed/);
    expect(reply).not.toMatch(/what name|konsa naam/i);
  });
  it('guard: no name stated still asks name', () => {
    const q = 'aaj raat 8 baje 6 logon ke liye table book kar do';
    const { reply } = bookingReply(q, REST_KB, 'restaurant');
    expect(reply).toMatch(/konsa naam|what name|naam/i);
  });
});

describe('brain0953 pain facet evidence', () => {
  it('listed anaesthetic line is quoted for the pain half', () => {
    const kb = `${DENT_KB}\n\n[Comfort] Root canal treatment is done under local anaesthetic so the tooth is numb during the procedure.`;
    const q = 'root canal mein dard hoga kya aur uski price kitni hai, appointment kaise book karun?';
    const { reply } = bookingReply(q, kb, 'dental clinic');
    expect(reply).toContain('450');
    expect(reply).toMatch(/anaesthetic|numb/i);
  });
  it('guard: naam kya hai question does not capture a name', () => {
    const turn = advanceBooking(null,
      'table book kar do, naam kya hai?', { now: NOW, businessType: 'restaurant' });
    expect(turn?.draft.name).toBeUndefined();
  });
});
