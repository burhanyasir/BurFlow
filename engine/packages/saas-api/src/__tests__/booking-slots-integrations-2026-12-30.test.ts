import { describe, it, expect } from 'vitest';
import { checkSlot, daySlots, requestsFromLeads } from '../services/booking-slots';
import { toZapierPayload, LocalCalendarStub, whatsappTemplatePayload } from '../services/integrations-stubs';
import { advanceBooking } from '../services/booking';

const req = (kind: string, date: string, time: string, status = 'requested') =>
  ({ kind, date, time, status, id: `${kind}-${date}-${time}-${Math.random()}` });

describe('slot inventory per vertical', () => {
  it('dentist: second patient same chair/time is full, alternatives offered', () => {
    const existing = [req('appointment', '2027-01-05', '10:00')];
    const v = checkSlot(existing, { kind: 'appointment', date: '2027-01-05', time: '10:00', id: 'new' });
    expect(v.available).toBe(false);
    expect(v.alternatives).toContain('09:00');
    expect(v.alternatives).not.toContain('10:00');
    // overlap: 10:15 start still collides with 30-min appointment
    expect(checkSlot(existing, { kind: 'appointment', date: '2027-01-05', time: '10:15', id: 'n2' }).available).toBe(false);
    // cancelled/declined do not hold the chair
    expect(checkSlot([req('appointment', '2027-01-05', '10:00', 'cancelled')],
      { kind: 'appointment', date: '2027-01-05', time: '10:00', id: 'n3' }).available).toBe(true);
  });
  it('consultant demo: 45-min session blocks the hour, next hour free', () => {
    const existing = [req('demo', '2027-01-05', '11:00', 'confirmed')];
    expect(checkSlot(existing, { kind: 'demo', date: '2027-01-05', time: '11:30', id: 'a' }).available).toBe(false);
    expect(checkSlot(existing, { kind: 'demo', date: '2027-01-05', time: '12:00', id: 'b' }).available).toBe(true);
  });
  it('restaurant: capacity is tables — 6 sittings fill 19:00, 5 do not', () => {
    const five = Array.from({ length: 5 }, () => req('table', '2027-01-05', '19:00'));
    expect(checkSlot(five, { kind: 'table', date: '2027-01-05', time: '19:00', id: 't' }).available).toBe(true);
    const six = [...five, req('table', '2027-01-05', '19:00')];
    const v = checkSlot(six, { kind: 'table', date: '2027-01-05', time: '19:00', id: 't' });
    expect(v.available).toBe(false);
    expect(v.alternatives.length).toBeGreaterThan(0);
  });
  it('commerce has no slot kind; other verticals never consume its capacity', () => {
    const existing = [req('appointment', '2027-01-05', '10:00'), req('table', '2027-01-05', '10:00')];
    expect(checkSlot(existing, { kind: 'demo', date: '2027-01-05', time: '10:00', id: 'x' }).available).toBe(true);
    expect(daySlots([], 'appointment', '2027-01-05')).toContain('09:00');
  });
  it('requestsFromLeads reads only bookingRequests metadata', () => {
    const leads = [{ metadata: { bookingRequests: [req('demo', '2027-01-05', '09:00')] } }, { metadata: {} }, {}];
    expect(requestsFromLeads(leads as any)).toHaveLength(1);
  });
});

describe('in-chat booking completes per vertical (existing flow)', () => {
  it('dentist appointment collects to complete without leaving chat', () => {
    let turn = advanceBooking(undefined, 'I want to book an appointment', { businessType: 'dental clinic' })!;
    for (const msg of ['Ali Khan', 'ali@example.com', '2027-01-05', '10:00', 'checkup']) {
      turn = advanceBooking(turn.draft, msg, { businessType: 'dental clinic' })!;
    }
    expect(turn.complete).toBe(true);
    expect(turn.draft.kind).toBe('appointment');
  });
});

describe('integration stubs (local, no network/secrets)', () => {
  it('Zapier payload is flat and carries the booking', () => {
    const p = toZapierPayload('booking.requested', {
      tenantId: 't1', lead: { name: 'Ali', email: 'a@b.co', source: 'chat' },
      booking: { kind: 'table', date: '2027-01-05', time: '19:00', partySize: 4, status: 'requested' } as any,
    });
    expect(p.event).toBe('booking.requested');
    expect(p.booking_kind).toBe('table');
    expect(p.party_size).toBe(4);
    expect(Object.values(p).every((v) => v === null || typeof v !== 'object')).toBe(true);
  });
  it('Calendly stub serves real slot inventory and records locally', async () => {
    const cal = new LocalCalendarStub([req('appointment', '2027-01-05', '09:00')]);
    const slots = await cal.listSlots('appointment', '2027-01-05');
    expect(slots).not.toContain('09:00');
    expect(slots).toContain('09:30');
    const ev = await cal.createEvent({ id: 'd1' } as any);
    expect(ev.externalId).toBe('local-d1');
    expect(cal.events).toHaveLength(1);
  });
  it('WhatsApp template payload builds without sending', () => {
    const p: any = whatsappTemplatePayload('+92 300 1234567', 'booking_confirmation', ['Ali', '2027-01-05 10:00']);
    expect(p.to).toBe('923001234567');
    expect(p.template.name).toBe('booking_confirmation');
    expect(p.template.components[0].parameters).toHaveLength(2);
  });
});
