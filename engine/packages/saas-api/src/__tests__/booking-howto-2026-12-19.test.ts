import { describe, expect, it } from 'vitest';
import {
  advanceBooking, detectBookingIntent, storeBookingBlockedReply,
} from '../services/booking';

/**
 * Brain batch 5 residual 1 (live main d19dd4f): "demo kaise book
 * karun?" on the homepage got the canned decline, and English
 * "how do I book a demo?" dumped the KB line "Book a demo". A
 * how-to-book ask is a booking action for every business type —
 * it opens the same request flow the "Book a demo" chip and
 * "demo chahiye mujhe" open. FAQ shapes (do you offer / how does
 * booking work / price / availability), negations, cancel and
 * reschedule asks, and store tenants never open a flow.
 */
describe('how-to-book intent (batch 5 residual 1)', () => {
  it.each([
    'demo kaise book karun?',
    'demo book kaise karun?',
    'demo kaise book karna hai?',
    'booking kaise karun?',
    'demo schedule kaise karun?',
    'appointment kaise book karun?',
  ])('SaaS "%s" starts the demo flow', (q) => {
    expect(detectBookingIntent(q, 'SaaS software')).toEqual({ kind: 'demo' });
  });

  it.each([
    'how do I book a demo?',
    'how can I book a demo?',
    'how to book a demo',
    'how do I schedule a demo?',
    'how do I book an appointment?',
  ])('SaaS "%s" starts the demo flow', (q) => {
    expect(detectBookingIntent(q, 'SaaS software')).toEqual({ kind: 'demo' });
  });

  it('generic per-vertical: tenant kind wins', () => {
    expect(detectBookingIntent('appointment kaise book karun?', 'Dental clinic'))
      .toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('how do I book an appointment?', 'Dental clinic'))
      .toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('table kaise book karun?', 'Restaurant'))
      .toEqual({ kind: 'table' });
    expect(detectBookingIntent('how do I reserve a table?', 'Restaurant'))
      .toEqual({ kind: 'table' });
    expect(detectBookingIntent('demo class kaise book karun?', 'Education institute'))
      .toEqual({ kind: 'counselling' });
  });

  it('unknown tenant type: visitor noun decides', () => {
    expect(detectBookingIntent('demo kaise book karun?')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('how do I book an appointment?'))
      .toEqual({ kind: 'appointment' });
  });

  it('advanceBooking opens the request flow, never confirmed', () => {
    for (const q of ['demo kaise book karun?', 'how do I book a demo?']) {
      const turn = advanceBooking(null, q, { businessType: 'SaaS software' });
      expect(turn, q).not.toBeNull();
      expect(turn!.draft.kind).toBe('demo');
      expect(turn!.draft.awaiting).toBe('name');
      expect(turn!.reply).toMatch(/not confirmed/i);
    }
  });

  it('store tenant: no flow, honest blocked reply', () => {
    expect(detectBookingIntent('demo kaise book karun?', 'Pet store e-commerce')).toBeNull();
    expect(storeBookingBlockedReply('demo kaise book karun?', 'Pet store e-commerce'))
      .toMatch(/aren't taken here/i);
  });

  it.each([
    'do you offer appointments?',
    'how does booking work?',
    'demo kya hai?',
    'demo ki price kya hai?',
    'how much is a demo?',
    'what times are available for a demo?',
    'demo book nahi karna, pricing batao',
    'how do I cancel my booking?',
    'how do I reschedule my appointment?',
    'booking cancel kaise karun?',
  ])('FAQ/negated/cancel "%s" never opens a flow', (q) => {
    expect(detectBookingIntent(q, 'SaaS software')).toBeNull();
  });
});
