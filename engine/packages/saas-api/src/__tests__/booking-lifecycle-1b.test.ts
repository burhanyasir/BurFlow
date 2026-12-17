import { describe, it, expect } from 'vitest';
import {
  buildVisitorNotification, notifyVisitor, dueReminders, buildReminderEmail,
  consentRecord, isStopMessage, BOOKING_STATUSES,
} from '../services/booking-lifecycle';

const base = {
  id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
  email: 'ali@example.com', date: '2026-12-20', time: '10:00', timezone: 'Asia/Karachi',
};

describe('Phase 1B booking lifecycle', () => {
  it('statuses include lifecycle terminal states', () => {
    expect(BOOKING_STATUSES).toContain('cancelled');
    expect(BOOKING_STATUSES).toContain('completed');
    expect(BOOKING_STATUSES).toContain('no_show');
  });
  it('confirm notification reaches visitor email with slot+tz', () => {
    const p = buildVisitorNotification(base, 'Smile Clinic');
    expect(p?.to).toBe('ali@example.com');
    expect(p?.subject).toContain('confirmed');
    expect(p?.text).toContain('2026-12-20');
    expect(p?.text).toContain('Asia/Karachi');
  });
  it('decline carries reason, phone-only visitor gets no fake notification', async () => {
    const p = buildVisitorNotification({ ...base, status: 'declined', declineReason: 'Fully booked' });
    expect(p?.text).toContain('Fully booked');
    const out = await notifyVisitor({ ...base, email: null, contact: '+923001234567' }, async () => true);
    expect(out.status).toBe('no_email');
  });
  it('notify outcome honest on provider failure', async () => {
    expect((await notifyVisitor(base, async () => false)).status).toBe('failed');
    expect((await notifyVisitor(base, async () => { throw new Error('x'); })).status).toBe('failed');
    expect((await notifyVisitor(base, async () => true)).status).toBe('sent');
  });
  it('due reminders: only confirmed, queued, in grace window', () => {
    const now = new Date('2026-12-19T10:30:00Z');
    const booking = { ...base, reminders: [
      { id: 'r1', status: 'queued', delivery: 'not_sent', dueAtUtc: '2026-12-19T10:00:00Z' },
      { id: 'r2', status: 'queued', delivery: 'not_sent', dueAtUtc: '2026-12-18T10:00:00Z' },
      { id: 'r3', status: 'queued', delivery: 'not_sent', dueAtUtc: '2026-12-20T10:00:00Z' },
      { id: 'r4', status: 'sent', delivery: 'sent', dueAtUtc: '2026-12-19T10:00:00Z' },
    ] };
    expect(dueReminders(booking, now).map((r: any) => r.id)).toEqual(['r1']);
    expect(dueReminders({ ...booking, status: 'requested' }, now)).toEqual([]);
    expect(buildReminderEmail(base)?.subject).toContain('Reminder');
  });
  it('consent record + STOP detection', () => {
    const c = consentRecord('booking_request');
    expect(c.consent).toBe(true);
    expect(c.consentScope).toBe('booking_and_followup');
    expect(isStopMessage('STOP')).toBe(true);
    expect(isStopMessage('stop.')).toBe(true);
    expect(isStopMessage('please stop by tomorrow')).toBe(false);
  });
});
