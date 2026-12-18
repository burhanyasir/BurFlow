import { describe, it, expect } from 'vitest';
import {
  advanceBooking, detectBookingIntent, storeBookingBlockedReply,
} from '../services/booking';

// Live 2026-12-18: homepage "Watch Demo" chip generic-declined and
// looped the same chips; WagBreeze "Watch Demo" dumped competitor
// chunks. Typed/chip watch-demo is a demo action on SaaS tenants and
// a clean store block on store tenants.
describe('watch demo intent', () => {
  it.each(['Watch Demo', 'watch demo', 'Show me a demo', 'I want to watch a demo', 'See the demo'])(
    '"%s" opens the demo flow on a SaaS tenant', (msg) => {
      expect(detectBookingIntent(msg, 'saas')?.kind).toBe('demo');
      const turn = advanceBooking(null, msg, { businessType: 'saas' });
      expect(turn?.reply).toMatch(/demo request/i);
      expect(turn?.reply).not.toMatch(/don't have that/i);
    });

  it.each(['Watch Demo', 'watch demo', 'book a demo'])(
    '"%s" is a clean booking-not-available on a store tenant', (msg) => {
      const reply = storeBookingBlockedReply(msg, 'ecommerce');
      expect(reply).toMatch(/Booking requests aren't taken here/);
      expect(reply).not.toMatch(/Kurgo|Ruffwear/i);
    });

  it('negation and FAQ shapes do not open booking', () => {
    expect(detectBookingIntent("I don't want to watch a demo", 'saas')).toBeNull();
    expect(detectBookingIntent('Do you have a demo video?', 'saas')).toBeNull();
    expect(storeBookingBlockedReply('Do you have a demo video?', 'ecommerce')).toBeNull();
  });
});
