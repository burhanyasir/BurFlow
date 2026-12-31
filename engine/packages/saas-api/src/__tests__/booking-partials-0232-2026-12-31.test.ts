import { describe, it, expect } from 'vitest';
import { advanceBooking, detectBookingIntent, bookingKindForBusinessType } from '../services/booking';

// Live 2026-12-31 consultant demo: "Kal subah 10 baje strategy
// session book kar do, slot confirm hai kya?" -> duplicate intro +
// generic five-kind menu (demo/appointment/table/viewing/
// counselling) although the visitor named the session. A named
// session is an appointment with that service; consultant-type
// tenants map to appointment; kind prompt never duplicates intro.
const NOW = new Date('2026-12-31T02:00:00.000Z');
const Q = 'Kal subah 10 baje strategy session book kar do, slot confirm hai kya?';

describe('booking partials 0232: named session context kept', () => {
  it('exact live Q, unknown type: appointment + strategy session, no menu, no duplicate', () => {
    const intent = detectBookingIntent(Q, undefined);
    expect(intent?.kind).toBe('appointment');
    const turn = advanceBooking(null, Q, { now: NOW });
    console.log('BOOKING =>', turn?.reply, turn?.draft);
    expect(turn?.draft.kind).toBe('appointment');
    expect(turn?.draft.service).toMatch(/strategy session/i);
    expect(turn?.reply).not.toMatch(/property viewing|counselling\?/i);
    expect((turn?.reply.match(/note kar leta hoon/g) || []).length).toBe(1);
    expect(turn?.reply).toMatch(/confirm nahi/i);
  });
  it('consultant business type maps to appointment', () => {
    expect(bookingKindForBusinessType('consultant')).toBe('appointment');
    const turn = advanceBooking(null, Q, { now: NOW, businessType: 'consultant' });
    expect(turn?.draft.kind).toBe('appointment');
    expect(turn?.reply).not.toMatch(/medical history|doctor/i);
  });
  it('EN neighbour: book a discovery session tomorrow', () => {
    const turn = advanceBooking(null, 'Please book a discovery session tomorrow at 3pm', { now: NOW });
    expect(turn?.draft.kind).toBe('appointment');
    expect(turn?.draft.service).toMatch(/discovery session/i);
  });
  it('bare booking ask still gets single-intro kind prompt', () => {
    const turn = advanceBooking(null, 'Booking karni hai', { now: NOW });
    console.log('BARE =>', turn?.reply);
    expect((turn?.reply.match(/note kar leta hoon/g) || []).length).toBeLessThanOrEqual(1);
  });
});
