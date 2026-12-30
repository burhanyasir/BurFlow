import { describe, it, expect } from 'vitest';
import { buildIcsCalendar } from '../services/booking-calendar';

const NOW = new Date('2026-12-30T07:00:00.000Z');
const base = {
  kind: 'appointment', status: 'confirmed', name: 'Ayesha Khan',
  date: '2027-01-20', time: '15:00', service: 'Consultation',
};

describe('security154: stored booking id cannot inject ICS lines', () => {
  it('CRLF in a stored booking id does not forge a second VEVENT', () => {
    // Booking ids are server-minted today, but the id is read back
    // from stored lead metadata (metadata.bookingRequests) — legacy,
    // imported or other-writer rows reach the staff calendar export
    // verbatim. SUMMARY/DESCRIPTION were escaped; UID was not, so a
    // CRLF-bearing id broke out of the UID line and injected whole
    // calendar properties/events into the owner's .ics.
    const forged = 'x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:evil\r\nSUMMARY:Forged event\r\nEND:VEVENT\r\nBEGIN:VEVENT';
    const { ics, included } = buildIcsCalendar([{ ...base, id: forged }], { now: NOW });
    expect(included).toBe(1);
    const lines = ics.split('\r\n');
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(lines.filter((l) => l === 'END:VEVENT')).toHaveLength(1);
    expect(lines.some((l) => l.startsWith('SUMMARY:Forged'))).toBe(false);
    expect(lines.some((l) => l === 'UID:evil')).toBe(false);
  });

  it('ordinary booking ids keep their exact UID (guard)', () => {
    const { ics } = buildIcsCalendar([{ ...base, id: 'booking_1730000000000_7' }], { now: NOW });
    expect(ics).toContain('UID:booking_1730000000000_7@burflow\r\n');
    const uuid = buildIcsCalendar(
      [{ ...base, id: '123e4567-e89b-12d3-a456-426614174000' }], { now: NOW }).ics;
    expect(uuid).toContain('UID:123e4567-e89b-12d3-a456-426614174000@burflow\r\n');
  });

  it('commas/semicolons/backslashes in a stored id are ICS-escaped', () => {
    const { ics } = buildIcsCalendar([{ ...base, id: 'a,b;c\\d' }], { now: NOW });
    expect(ics).toContain('UID:a\\,b\\;c\\\\d@burflow\r\n');
  });
});
