import { describe, expect, it } from 'vitest';
import { advanceBooking } from '../services/booking';
import { bookingReplyWithInfoHalf } from '../services/booking-compound';

/**
 * Hunt 04:53 PKT 2026-12-31 class A: compound info+booking turns
 * opened the booking flow in the route before the brain, so the
 * info half was swallowed ("teeth cleaning ki price … appointment
 * kaise book hota hai?" -> only the name prompt). The route now
 * runs the compound completion over a fresh booking reply; these
 * tests pin the real advanceBooking reply + info half together.
 */
const DENT_KB = 'BrightPath Dental clinic. Teeth Cleaning $80. Teeth whitening $350. Book an appointment Mon-Sat 9am-6pm.';
const REST_KB = 'Olive Table restaurant. Menu: Margherita Pizza $14, Veg Biryani $12, Grilled Chicken $18, Garden Salad $9. Reserve a table by phone or chat.';
const NOW = new Date('2026-12-31T00:00:00.000Z');

describe('booking reply keeps compound info half', () => {
  it('exact live dentist: price first, then booking name prompt', () => {
    const q = 'teeth cleaning ki price kitni hai aur appointment kaise book hota hai?';
    const turn = advanceBooking(null, q, { now: NOW, businessType: 'dental clinic' });
    expect(turn).not.toBeNull();
    const reply = bookingReplyWithInfoHalf(q, turn!.reply, DENT_KB);
    expect(reply).toMatch(/\$80/);
    expect(reply.indexOf('$80')).toBeLessThan(reply.indexOf('appointment request'));
    expect(reply).toMatch(/konsa naam/);
  });
  it('exact live restaurant: veg options first, then table name prompt', () => {
    const q = 'vegetarian options hain kya menu mein, aur table booking kaise hoti hai?';
    const turn = advanceBooking(null, q, { now: NOW, businessType: 'restaurant' });
    expect(turn).not.toBeNull();
    const reply = bookingReplyWithInfoHalf(q, turn!.reply, REST_KB);
    expect(reply).toMatch(/Margherita Pizza|Veg Biryani|Garden Salad/);
    expect(reply).not.toMatch(/Grilled Chicken/);
    expect(reply).toMatch(/konsa naam/);
  });
  it('neighbour english: whitening price + how do I book', () => {
    const q = 'What is the price of teeth whitening, and how do I book an appointment?';
    const turn = advanceBooking(null, q, { now: NOW, businessType: 'dental clinic' });
    expect(turn).not.toBeNull();
    const reply = bookingReplyWithInfoHalf(q, turn!.reply, DENT_KB);
    expect(reply).toMatch(/\$350/);
    expect(reply).toMatch(/name/i);
  });
  it('single-part booking ask unchanged', () => {
    const q = 'appointment kaise book hota hai?';
    const turn = advanceBooking(null, q, { now: NOW, businessType: 'dental clinic' });
    expect(turn).not.toBeNull();
    expect(bookingReplyWithInfoHalf(q, turn!.reply, DENT_KB)).toBe(turn!.reply);
  });
});
