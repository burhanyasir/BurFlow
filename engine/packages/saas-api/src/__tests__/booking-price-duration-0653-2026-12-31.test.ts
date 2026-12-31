import { describe, expect, it } from 'vitest';
import { advanceBooking } from '../services/booking';
import { bookingReplyWithInfoHalf } from '../services/booking-compound';

/**
 * Hunt 06:53 PKT 2026-12-31 (live aa53923) CONS booking-start:
 * "strategy session book karna hai kal, pehle price aur duration
 * bata do phir booking start karo" -> booking note + generic
 * five-kind menu, price/duration dropped. Base already binds a
 * named session to appointment (no menu); the remaining class:
 * compound completion subject words carried booking/sequencing
 * words (book/karna/kal/pehle) so the majority-overlap guard
 * rejected the listed USD 150, and no duration facet existed.
 * Price + duration now answer first, then the booking prompt.
 */
const CONS_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call.',
  '[Booking policy] Consultations can be requested through this chat; our team confirms the exact time by email.',
].join('\n\n');
const NOW = new Date('2026-12-31T02:00:00.000Z');
const Q = 'strategy session book karna hai kal, pehle price aur duration bata do phir booking start karo';
const MENU = /demo, appointment, table, property viewing|demo, an appointment, a table/i;

describe('0653 CONS booking-start: price + duration first, no menu', () => {
  it('exact live Q, consulting type', () => {
    const turn = advanceBooking(null, Q, { now: NOW, businessType: 'consulting' });
    expect(turn).not.toBeNull();
    expect(turn!.draft.kind).toBe('appointment');
    expect(turn!.draft.service).toMatch(/strategy session/i);
    const reply = bookingReplyWithInfoHalf(Q, turn!.reply, CONS_KB);
    expect(reply).toMatch(/USD 150/);
    expect(reply).toMatch(/one hour/i);
    expect(reply).not.toMatch(MENU);
    expect(reply).not.toMatch(/listed nahi hai, is liye main andaza/);
    // Info halves lead, booking prompt follows.
    expect(reply.indexOf('USD 150')).toBeLessThan(reply.indexOf('note kar leta hoon'));
    expect(reply).toMatch(/konsa naam/);
    expect(reply).toMatch(/confirm nahi/i);
  });

  it('exact live Q, unknown type: still appointment, no cross-type menu', () => {
    const turn = advanceBooking(null, Q, { now: NOW });
    expect(turn!.draft.kind).toBe('appointment');
    const reply = bookingReplyWithInfoHalf(Q, turn!.reply, CONS_KB);
    expect(reply).toMatch(/USD 150/);
    expect(reply).toMatch(/one hour/i);
    expect(reply).not.toMatch(MENU);
  });

  it('EN neighbour: price and duration first, then booking', () => {
    const q = 'I want to book a strategy session tomorrow, first tell me the price and duration, then start the booking';
    const turn = advanceBooking(null, q, { now: NOW, businessType: 'consulting' });
    expect(turn!.draft.kind).toBe('appointment');
    expect(turn!.draft.service).toMatch(/^strategy session$/i);
    const reply = bookingReplyWithInfoHalf(q, turn!.reply, CONS_KB);
    expect(reply).toMatch(/USD 150/);
    expect(reply).toMatch(/one hour/i);
    expect(reply).not.toMatch(MENU);
    expect(reply).not.toMatch(/not listed here, so I will not guess/);
    expect(reply).toMatch(/What name/);
  });

  it('duration unlisted in KB: honest decline, price still answered', () => {
    const kb = CONS_KB.replace('One hour video call with a senior consultant, written summary included.',
      'Video call with a senior consultant, written summary included.');
    const turn = advanceBooking(null, Q, { now: NOW, businessType: 'consulting' });
    const reply = bookingReplyWithInfoHalf(Q, turn!.reply, kb);
    expect(reply).toMatch(/USD 150/);
    expect(reply).toMatch(/Duration yahan listed nahi hai/);
    // Never the sibling Discovery Call length.
    expect(reply).not.toMatch(/30 minute/i);
  });

  it('guard: single-part booking ask unchanged', () => {
    const q = 'strategy session book karna hai kal';
    const turn = advanceBooking(null, q, { now: NOW, businessType: 'consulting' });
    expect(bookingReplyWithInfoHalf(q, turn!.reply, CONS_KB)).toBe(turn!.reply);
  });

  it('guard: delivery duration beside price is not session duration', () => {
    const q = 'strategy session ki price bata do, aur delivery kitni dair mein hoti hai?';
    const turn = advanceBooking(null, 'strategy session book karna hai kal', { now: NOW, businessType: 'consulting' });
    const reply = bookingReplyWithInfoHalf(q, turn!.reply, CONS_KB);
    expect(reply).not.toMatch(/Duration listed|Duration yahan listed nahi/);
  });
});
