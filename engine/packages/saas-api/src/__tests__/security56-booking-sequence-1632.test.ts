import { describe, it, expect } from 'vitest';
import {
  buildIcsCalendar, bookingSequence, nextBookingSequence,
} from '../services/booking-calendar';

/**
 * security56 (2026-12-25 16:32 PKT): ICS SEQUENCE moves off
 * statusHistory.length onto a separate `sequence` counter so the
 * stored history can be capped (newest 50, repository choke point)
 * without SEQUENCE ever going backwards. Legacy bookings without a
 * counter keep SEQUENCE = history length exactly as before.
 */
const NOW = new Date('2026-12-25T11:32:00.000Z');
const base = {
  id: 'bk_seq', kind: 'appointment', name: 'Synthetic Visitor',
  date: '2027-01-20', time: '15:00', status: 'confirmed' as const,
};
const hist = (n: number) => Array.from({ length: n }, (_, i) => ({
  status: 'confirmed', at: `2026-12-25T00:00:${String(i % 60).padStart(2, '0')}.000Z`, by: null,
}));

describe('booking ICS sequence counter (security56)', () => {
  it('legacy booking without counter: SEQUENCE is history length (unchanged)', () => {
    const { ics } = buildIcsCalendar([{ ...base, statusHistory: hist(3) }], { now: NOW });
    expect(ics).toContain('SEQUENCE:3');
    expect(bookingSequence({ statusHistory: hist(3) })).toBe(3);
    expect(bookingSequence({})).toBe(0);
  });

  it('capped history with stamped counter: SEQUENCE stays at pre-cap length', () => {
    const capped = { ...base, statusHistory: hist(50), sequence: 5000 };
    const { ics } = buildIcsCalendar([capped], { now: NOW });
    expect(ics).toContain('SEQUENCE:5000');
    expect(bookingSequence(capped)).toBe(5000);
  });

  it('next decision increments past both counter and history length', () => {
    expect(nextBookingSequence({ statusHistory: hist(50), sequence: 5000 })).toBe(5001);
    expect(nextBookingSequence({ statusHistory: hist(3) })).toBe(4);
    expect(nextBookingSequence({})).toBe(1);
  });

  it('garbage counter values fall back to history length', () => {
    expect(bookingSequence({ statusHistory: hist(2), sequence: 'lots' as any })).toBe(2);
    expect(bookingSequence({ statusHistory: hist(2), sequence: -5 })).toBe(2);
    expect(bookingSequence({ statusHistory: hist(2), sequence: Number.NaN })).toBe(2);
  });
});
