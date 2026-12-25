import { describe, expect, it } from 'vitest';
import { advanceBooking, type BookingDraft } from '../services/booking';

/**
 * Session/memory hunt 2026-12-19 P1-8: corrections lost to the first
 * (wrong) value. "Friday nahi Saturday", "3pm nahi 5pm", negated
 * email/service/name all completed on the rejected value because
 * extractors are first-match and negation is never parsed. Class fix,
 * generic for every business type and both channels (widget +
 * WhatsApp share advanceBooking): a negated value is dropped, the
 * replacement wins, a bare rejection clears the field and re-prompts,
 * and an invalid correction never silently completes on the old slot.
 */
const NOW = new Date('2026-12-14T10:00:00Z'); // Monday; Fri=18th, Sat=19th
const CLINIC = { now: NOW, businessType: 'Dental clinic' };
const SAAS = { now: NOW, businessType: 'SaaS software' };

function draft(partial: Partial<BookingDraft>): BookingDraft {
  return {
    id: 'booking_test', kind: 'appointment', status: 'collecting',
    businessType: 'Dental clinic',
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
    ...partial,
  } as BookingDraft;
}
const full = (partial: Partial<BookingDraft> = {}) => draft({
  name: 'Ali', contact: 'ali@example.com', email: 'ali@example.com',
  date: '2026-12-18', dateText: 'friday', time: '15:00', timeText: '3pm',
  service: 'teeth cleaning', ...partial,
});

describe('date corrections (P1-8)', () => {
  it('"nahi, Friday nahi Saturday" replaces Friday with Saturday', () => {
    const turn = advanceBooking(full(), 'nahi, Friday nahi Saturday', CLINIC)!;
    expect(turn.draft.date).toBe('2026-12-19');
    expect(turn.complete).toBe(true);
    expect(turn.reply).toContain('2026-12-19');
    expect(turn.reply).not.toContain('2026-12-18');
  });
  it('"not Friday, Saturday" and "Saturday instead of Friday" win', () => {
    expect(advanceBooking(full(), 'not Friday, Saturday', CLINIC)!.draft.date).toBe('2026-12-19');
    expect(advanceBooking(full(), 'Saturday instead of Friday', CLINIC)!.draft.date).toBe('2026-12-19');
    expect(advanceBooking(full(), 'Friday ki jagah Saturday', CLINIC)!.draft.date).toBe('2026-12-19');
  });
  it('bare rejection "Friday nahi" clears the date and re-prompts, never completes', () => {
    const turn = advanceBooking(full(), 'Friday nahi', CLINIC)!;
    expect(turn.complete).toBe(false);
    expect(turn.draft.date).toBeUndefined();
    expect(turn.draft.awaiting).toBe('date');
  });
  it('invalid correction (past date) re-prompts instead of completing on the old slot', () => {
    const turn = advanceBooking(full(), 'nahi, 2020-01-01 kar dein', CLINIC)!;
    expect(turn.complete).toBe(false);
    expect(turn.draft.awaiting).toBe('date');
    // Facets 1753: RU correction gets the RU re-prompt.
    expect(turn.reply).toMatch(/does not work|future date|date theek nahi/i);
  });
  it('plain date answer still works (no regression)', () => {
    const turn = advanceBooking(draft({ name: 'Ali', contact: 'ali@example.com', service: 'teeth cleaning', time: '15:00', awaiting: 'date' }), 'Saturday', CLINIC)!;
    expect(turn.draft.date).toBe('2026-12-19');
    expect(turn.complete).toBe(true);
  });
});

describe('time corrections (P1-8)', () => {
  it('"3pm nahi 5pm" replaces 15:00 with 17:00', () => {
    const turn = advanceBooking(full(), '3pm nahi 5pm', CLINIC)!;
    expect(turn.draft.time).toBe('17:00');
    expect(turn.complete).toBe(true);
  });
  it('"not 3pm, 5pm please" wins; bare "3pm nahi" clears and re-prompts', () => {
    expect(advanceBooking(full(), 'not 3pm, 5pm please', CLINIC)!.draft.time).toBe('17:00');
    const turn = advanceBooking(full(), '3pm nahi', CLINIC)!;
    expect(turn.complete).toBe(false);
    expect(turn.draft.time).toBeUndefined();
    expect(turn.draft.awaiting).toBe('time');
  });
});

describe('contact corrections (P1-8)', () => {
  it('"old email nahi new email" — replacement email wins', () => {
    const turn = advanceBooking(
      full({ contact: 'old@example.com', email: 'old@example.com' }),
      'old@example.com nahi, new@example.com use karein', CLINIC)!;
    expect(turn.draft.email).toBe('new@example.com');
    expect(turn.draft.contact).toBe('new@example.com');
    expect(turn.reply).not.toContain('old@example.com');
  });
  it('negated third-party email is never captured ("yeh mera email nahi hai victim@…")', () => {
    const turn = advanceBooking(
      draft({ name: 'Ali', awaiting: 'contact' }),
      'yeh mera email nahi hai victim@example.com', CLINIC)!;
    expect(turn.draft.email).toBeUndefined();
    expect(turn.draft.contact).toBeUndefined();
    expect(turn.complete).toBe(false);
  });
  it('email correction clears the stale phone it replaces', () => {
    const turn = advanceBooking(
      full({ contact: '+92 300 1234567', phone: '+92 300 1234567', email: undefined }),
      'nahi, phone nahi, ali@example.com par email karein', CLINIC)!;
    expect(turn.draft.contact).toBe('ali@example.com');
    expect(turn.draft.phone).toBeUndefined();
  });
  it('adding a phone later without correction keeps the email', () => {
    const turn = advanceBooking(full(), 'mera number +92 300 1234567 bhi hai', CLINIC)!;
    expect(turn.draft.phone).toContain('300');
    expect(turn.draft.email).toBe('ali@example.com');
  });
});

describe('name corrections (P1-8)', () => {
  it('"nahi Ahmed" replaces Ali; "mera naam Ahmed hai" replaces too', () => {
    expect(advanceBooking(full(), 'nahi Ahmed', CLINIC)!.draft.name).toBe('Ahmed');
    expect(advanceBooking(full(), 'mera naam Ahmed hai', CLINIC)!.draft.name).toBe('Ahmed');
    expect(advanceBooking(full(), 'not Ali, Ahmed', CLINIC)!.draft.name).toBe('Ahmed');
  });
  it('greeting is never a name (hunt P3-10, same whole-reply path)', () => {
    const turn = advanceBooking(draft({ awaiting: 'name' }), 'hello', CLINIC)!;
    expect(turn.draft.name).toBeUndefined();
    expect(turn.draft.awaiting).toBe('name');
  });
});

describe('service corrections (P1-8)', () => {
  it('"teeth cleaning nahi haircut" — replacement service wins', () => {
    const turn = advanceBooking(full(), 'teeth cleaning nahi haircut', CLINIC)!;
    expect(turn.draft.service).toBe('haircut');
    expect(turn.complete).toBe(true);
  });
  it('awaiting service, "nahi Saturday" is a date, never the service', () => {
    const turn = advanceBooking(
      draft({ name: 'Ali', contact: 'ali@example.com', time: '15:00', awaiting: 'service' }),
      'nahi Saturday', CLINIC)!;
    expect(turn.draft.service).toBeUndefined();
    expect(turn.draft.date).toBe('2026-12-19');
    expect(turn.complete).toBe(false);
    expect(turn.draft.awaiting).toBe('service');
  });
  it('awaiting service, "nahi, haircut" accepts the replacement', () => {
    const turn = advanceBooking(
      draft({ name: 'Ali', contact: 'ali@example.com', date: '2026-12-19', time: '15:00', awaiting: 'service' }),
      'nahi, haircut', CLINIC)!;
    expect(turn.draft.service).toBe('haircut');
    expect(turn.complete).toBe(true);
  });
});

describe('corrections are generic across verticals', () => {
  it('SaaS demo: "Friday nahi Saturday, 3pm nahi 5pm" in one message', () => {
    const turn = advanceBooking(draft({
      kind: 'demo', businessType: 'SaaS software', name: 'Ali',
      contact: 'ali@example.com', email: 'ali@example.com',
      date: '2026-12-18', time: '15:00', service: 'sales',
    }), 'Friday nahi Saturday, 3pm nahi 5pm', SAAS)!;
    expect(turn.draft.date).toBe('2026-12-19');
    expect(turn.draft.time).toBe('17:00');
    expect(turn.complete).toBe(true);
  });
  it('one-shot message with correction extracts only the replacement', () => {
    const turn = advanceBooking(null,
      'Book an appointment for teeth cleaning nahi haircut on Saturday at 5pm, my name is Ahmed, ahmed@example.com',
      CLINIC)!;
    expect(turn.draft.service).toBe('haircut');
    expect(turn.draft.date).toBe('2026-12-19');
    expect(turn.draft.time).toBe('17:00');
    expect(turn.complete).toBe(true);
  });
});
