import { describe, it, expect } from 'vitest';
import { advanceBooking, detectBookingIntent, isTopicSwitch } from '../services/booking';

const NOW = new Date('2026-12-16T09:00:00.000Z');

describe('booking false triggers', () => {
  it.each([
    // pricing / signup / start-free / human are never booking intent
    ['Pricing please', 'SaaS'],
    ['How much does it cost?', 'SaaS'],
    ['What are your prices?', 'SaaS'],
    ['Start free', 'SaaS'],
    ['I want to start free', 'SaaS'],
    ['Sign me up', 'SaaS'],
    ['I want to sign up', 'SaaS'],
    ['I want to talk to a human', 'SaaS'],
    ['Can I talk to a human instead?', 'SaaS'],
    // negations, including never / not interested
    ['Never book me for a demo', 'SaaS'],
    ['Never schedule anything for me', 'clinic'],
    ['I am not interested in booking a demo', 'SaaS'],
    ['No booking, just pricing please', 'SaaS'],
    ["Please don't book anything", 'clinic'],
    ['Do not schedule anything for me', 'SaaS'],
    ['No need to book, just asking', 'clinic'],
  ])('no booking intent: %s (%s)', (msg, type) => {
    expect(detectBookingIntent(msg, type)).toBeNull();
  });

  it.each([
    ['Book a demo', 'SaaS', 'demo'],
    ['Book an appointment', 'clinic', 'appointment'],
    ['Reserve a table for two', 'restaurant', 'table'],
    ['Schedule a viewing', 'real estate', 'viewing'],
    ['Book a counselling session', 'education', 'counselling'],
  ])('real booking intent: %s (%s)', (msg, type, kind) => {
    expect(detectBookingIntent(msg, type)?.kind).toBe(kind);
  });
});

describe('mid-booking topic-switch escapes', () => {
  it.each([
    'start free',
    'How do I start free?',
    'I want to sign up',
    'sign up please',
    'I want to talk to a human',
    'talk to a human please',
    'What are your prices?',
    'pricing please',
    'How much does it cost?',
  ])('escapes mid-booking: %s', (msg) => {
    expect(isTopicSwitch(msg)).toBe(true);
    const first = advanceBooking(null, 'Book a demo', { now: NOW, businessType: 'SaaS' });
    const second = advanceBooking(first!.draft, msg, { now: NOW });
    expect(second?.escaped).toBe(true);
    expect(second?.draft.name).toBeUndefined();
    expect(second?.suggestedOptions).toEqual([]);
  });

  it.each(['Burhan Yasir', 'tomorrow', '3pm'])('field answer does not escape: %s', (msg) => {
    expect(isTopicSwitch(msg)).toBe(false);
  });
});
