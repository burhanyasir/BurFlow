import { describe, it, expect } from 'vitest';
import { advanceBooking, detectBookingIntent } from '../services/booking';

// DEMO tenants (1726): booking kind per vertical must match the
// business — appointment/viewing/counselling/table/demo, never a
// SaaS demo on a clinic or an appointment on a restaurant.
const NOW = new Date('2026-12-16T09:00:00.000Z');
const CASES = [
  { name: 'DEMO dentist', type: 'dental clinic', q: 'I want to book an appointment', kind: 'appointment' },
  { name: 'DEMO consultant', type: 'consulting', q: 'I want to book a consultation', kind: 'appointment' },
  { name: 'DEMO SaaS', type: 'saas', q: 'Can I book a demo?', kind: 'demo' },
  { name: 'DEMO restaurant', type: 'restaurant', q: 'I want to make a reservation', kind: 'table' },
  { name: 'DEMO clinic', type: 'clinic', q: 'I want to book an appointment', kind: 'appointment' },
  { name: 'DEMO education', type: 'education', q: 'I want to book a counselling session', kind: 'counselling' },
  { name: 'DEMO real estate', type: 'real estate', q: 'I want to schedule a viewing', kind: 'viewing' },
] as const;

describe('DEMO booking kind per vertical 1726', () => {
  for (const c of CASES) {
    it(`${c.name}: ${c.q} -> ${c.kind}`, () => {
      const intent = detectBookingIntent(c.q, c.type);
      const turn = advanceBooking(null, c.q, { now: NOW, businessType: c.type });
      console.log(`[${c.name}] intent=${JSON.stringify(intent)} reply=${turn?.reply}`);
      expect(intent?.kind).toBe(c.kind);
      expect(turn?.reply?.trim().length).toBeGreaterThan(10);
      expect(turn?.reply).not.toMatch(/you(?:'re| are) booked|confirmed booking(?! yet)/i);
      if (c.name === 'DEMO consultant') {
        expect(turn?.reply).not.toMatch(/doctor|medical history|insurance cover/i);
      }
      if (c.name === 'DEMO dentist' || c.name === 'DEMO clinic') {
        expect(turn?.reply).toMatch(/medical history/i);
      }
    });
  }
  it('DEMO ecommerce pet: ordering is not a booking', () => {
    expect(detectBookingIntent('How do I order the cooling vest?', 'ecommerce')).toBeNull();
  });
});
