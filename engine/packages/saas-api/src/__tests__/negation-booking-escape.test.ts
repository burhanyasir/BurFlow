import { describe, it, expect } from 'vitest';
import {
  advanceBooking, detectBookingIntent, isTopicSwitch, storeBookingBlockedReply,
} from '../services/booking';

// Live hunt 2026-12-18 18:53 PKT: "No demo please, what's your
// return policy?" got store booking boilerplate; homepage
// "book a demo" -> "actually just pricing" stored the intent change
// as the booking name and asked for contact.

describe('negated booking is not booking intent', () => {
  it.each([
    "No demo please, what's your return policy?",
    "I don't want to book anything, just tell me vest price",
    "I don't want a demo, just pricing",
    'No booking thanks, what are your prices?',
    'demo nahi chahiye, pricing batao',
  ])('%s', (msg) => {
    expect(detectBookingIntent(msg, undefined)).toBeNull();
    expect(storeBookingBlockedReply(msg, 'E-commerce pet store')).toBeNull();
  });
  it('real booking asks still detect', () => {
    expect(detectBookingIntent('book a demo', 'SaaS')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('demo please', undefined)).toBeTruthy();
    expect(storeBookingBlockedReply('book a demo', 'E-commerce pet store'))
      .toMatch(/aren't taken here/);
  });
});

describe('booking flow escape on intent change', () => {
  it.each([
    'actually just pricing',
    'actually, just pricing please',
    'wait, pricing instead',
    'no, just the price',
    "actually I don't want a demo",
    'just pricing',
    'pricing batao',
  ])('"%s" is a topic switch at name step', (msg) => {
    expect(isTopicSwitch(msg, 'name', 'demo')).toBe(true);
  });

  it('book a demo -> actually just pricing escapes, never stored as name', () => {
    const first = advanceBooking(null, 'book a demo', { businessType: 'SaaS' })!;
    expect(first.reply).toMatch(/name/i);
    const second = advanceBooking(first.draft, 'actually just pricing', { businessType: 'SaaS' })!;
    expect(second.escaped).toBe(true);
    expect(second.draft.name).toBeUndefined();
    expect(second.reply).toBe('');
  });

  it('intent words are never accepted as a name', () => {
    const first = advanceBooking(null, 'book a demo', { businessType: 'SaaS' })!;
    const second = advanceBooking(first.draft, 'just the pricing info', { businessType: 'SaaS' })!;
    expect(second.draft.name).toBeUndefined();
  });

  it.each([
    'actually just pricing',
    'wait, pricing instead',
    'pricing batao',
  ])('escape at contact step: "%s" after name given', (msg) => {
    const first = advanceBooking(null, 'book a demo', { businessType: 'SaaS' })!;
    const named = advanceBooking(first.draft, 'Burhan Yasir', { businessType: 'SaaS' })!;
    expect(named.reply).toMatch(/email|phone|contact/i);
    const escaped = advanceBooking(named.draft, msg, { businessType: 'SaaS' })!;
    expect(escaped.escaped).toBe(true);
    expect(escaped.reply).toBe('');
    expect(escaped.draft.contact).toBeUndefined();
  });

  it('a real name still advances the flow', () => {
    const first = advanceBooking(null, 'book a demo', { businessType: 'SaaS' })!;
    const second = advanceBooking(first.draft, 'Burhan Yasir', { businessType: 'SaaS' })!;
    expect(second.draft.name).toBe('Burhan Yasir');
    expect(second.reply).toMatch(/email|phone|contact/i);
  });
});
