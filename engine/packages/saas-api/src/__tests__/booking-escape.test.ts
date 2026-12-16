import { describe, it, expect } from 'vitest';
import { advanceBooking, isTopicSwitch } from '../services/booking';

const NOW = new Date('2026-12-16T09:00:00.000Z');

describe('booking topic-switch escape', () => {
  it('start free mid-booking escapes instead of becoming the name', () => {
    const first = advanceBooking(null, 'Book a demo', { now: NOW, businessType: 'SaaS' });
    expect(first?.draft.awaiting).toBe('name');
    const second = advanceBooking(first!.draft, 'start free', { now: NOW });
    expect(second?.escaped).toBe(true);
    expect(second?.draft.name).toBeUndefined();
  });

  it('pricing question mid-booking escapes', () => {
    const first = advanceBooking(null, 'Book a demo', { now: NOW });
    const second = advanceBooking(first!.draft, 'How much does it cost?', { now: NOW });
    expect(second?.escaped).toBe(true);
  });

  it('real field answers do not escape', () => {
    expect(isTopicSwitch('Burhan Yasir')).toBe(false);
    expect(isTopicSwitch('tomorrow')).toBe(false);
    expect(isTopicSwitch('3pm')).toBe(false);
    const first = advanceBooking(null, 'Book a demo', { now: NOW });
    const second = advanceBooking(first!.draft, 'Burhan Yasir', { now: NOW });
    expect(second?.escaped).toBeUndefined();
    expect(second?.draft.name).toBe('Burhan Yasir');
  });
});
