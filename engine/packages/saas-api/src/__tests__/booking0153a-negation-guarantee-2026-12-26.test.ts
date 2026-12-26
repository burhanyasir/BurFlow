import { describe, expect, it } from 'vitest';
import { advanceBooking, detectBookingIntent, isTopicSwitch } from '../services/booking';

// Brain0153a (live PR #230 probe 00:53 PKT 2026-12-26): weak
// action verbs (make/arrange/request/set up) + any object read
// as booking intent — "make my teeth whiter" opened the
// appointment flow, guarantee never declined. A weak verb is a
// booking action only with a booking object (demo/appointment/
// table/consultation/call/...). Negated booking mid-flow must
// escape in EN and Roman Urdu shapes.

describe('booking0153a: guarantee/loan-type questions are not booking intent', () => {
  it.each([
    'Do you guarantee teeth whitening will make my teeth 10 shades whiter?',
    'Can you make my smile perfect with whitening?',
    'Make my teeth whiter please',
    'Please make my company profitable',
    'Can you arrange a loan for my company?',
    'Arrange a loan for my company please',
    'I want to arrange a loan',
    'Please arrange tax filing for my company',
    'Can I request a refund?',
    'Request a quote please',
    'Can you set up my website for me?',
    'I need to make a payment',
  ])('not intent: %s', (msg) => {
    expect(detectBookingIntent(msg, 'dental clinic')).toBeNull();
    expect(detectBookingIntent(msg, 'consulting')).toBeNull();
    expect(advanceBooking(null, msg, { businessType: 'dental clinic' })).toBeNull();
  });
});

describe('booking0153a: weak verb + booking object still books', () => {
  it.each([
    ['I want to make a reservation', 'restaurant', 'table'],
    ['Can you arrange a consultation for tomorrow?', 'consulting', 'appointment'],
    ['Please arrange an appointment for me', 'dental clinic', 'appointment'],
    ['Can I request a demo?', 'SaaS', 'demo'],
    ['Set up a meeting please', 'SaaS', 'demo'],
    ['I would like to make an appointment', 'dental clinic', 'appointment'],
    ['Arrange a call with your team please', 'consulting', 'appointment'],
    ['Make a booking for tomorrow please', 'dental clinic', 'appointment'],
  ])('intent: %s', (msg, type, kind) => {
    expect(detectBookingIntent(msg, type)).toEqual({ kind });
  });
  it('strong verbs unchanged', () => {
    expect(detectBookingIntent('I want to book a checkup', 'dental clinic'))
      .toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('book a table for two', 'restaurant'))
      .toEqual({ kind: 'table' });
    expect(detectBookingIntent('schedule a call', 'SaaS')).toEqual({ kind: 'demo' });
  });
  it('store tenant still declines booking (no flow)', () => {
    expect(detectBookingIntent('I want to book an appointment', 'E-commerce pet store'))
      .toBeNull();
  });
});

describe('booking0153a: negated booking escapes mid-flow', () => {
  it.each([
    'Actually no, I do NOT want to book anything. Just tell me the checkup price.',
    "I don't want to book anything",
    'appointment nahi chahiye, sirf checkup ki price batao',
    'table nahi chahiye, sirf menu batao',
    'consultation nahi chahiye',
  ])('topic switch: %s', (msg) => {
    expect(isTopicSwitch(msg, 'name', 'appointment')).toBe(true);
  });
  it('advanceBooking escapes instead of collecting name', () => {
    const first = advanceBooking(null, 'I want to book a checkup', { businessType: 'dental clinic' });
    expect(first?.reply).toMatch(/name/i);
    const second = advanceBooking(first!.draft,
      'Actually no, I do NOT want to book anything. Just tell me the checkup price.',
      { businessType: 'dental clinic' });
    expect(second?.escaped).toBe(true);
    expect(second?.reply).toBe('');
  });
});
