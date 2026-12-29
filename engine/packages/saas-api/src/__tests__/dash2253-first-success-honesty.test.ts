import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  OnboardingProgressRepository, ConversationRepository, MessageRepository,
} from '@conversation-engine/saas-core';
// @ts-ignore - helper added by dash2253
import { firstSuccessDayBounds } from '../routes/onboarding';

/**
 * dash2253 — first-success dashboard honesty.
 *
 * (a) "Answers from your info / Of measured answers" was
 *     groundedAnswerRate = assistant messages whose safety_flags
 *     column IS NOT NULL. That counts '[]' (no flags at all),
 *     'fallback_triggered' and 'output_guard_blocked' as grounded,
 *     and every answer written without the column as ungrounded.
 *     No per-answer grounded signal is stored on messages, so the
 *     rate is not measured: it must ship null (the card already
 *     renders "— / Not measured yet"), never a fabricated percent.
 * (b) "Chats today" bucketed by UTC date (substr(started_at)),
 *     the dash2153 class on the next surface: a Sydney/Karachi
 *     owner's this-morning chats read as yesterday's and last
 *     evening's as today's. The route now takes the owner's
 *     browser timezone and passes local-midnight UTC bounds;
 *     absent/invalid zone keeps the UTC day.
 */

const makeTenant = (db: any, email: string, name: string) => {
  const owner = new UserRepository(db).create({ email, password: 'password123', name });
  return new TenantRepository(db).create({ name, ownerId: owner.id }).id;
};

describe('first-success dashboard honesty (dash2253)', () => {
  it('groundedAnswerRate is null, not safety_flags presence', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'grounded@test.example', 'Grounded Co');
      const conv = new ConversationRepository(db).create(tenantId, 'sess-grounded');
      const messages = new MessageRepository(db);
      // None of these rows records whether the answer came from the
      // owner's info; the old query called the first three grounded
      // (100% of the flagged three / 75% overall).
      messages.create({ conversationId: conv.id, tenantId, role: 'assistant', content: 'a', sequenceNumber: 1, safetyFlags: [] });
      messages.create({ conversationId: conv.id, tenantId, role: 'assistant', content: 'b', sequenceNumber: 2, safetyFlags: ['fallback_triggered'] });
      messages.create({ conversationId: conv.id, tenantId, role: 'assistant', content: 'c', sequenceNumber: 3, safetyFlags: ['output_guard_blocked'] });
      messages.create({ conversationId: conv.id, tenantId, role: 'assistant', content: 'd', sequenceNumber: 4 });

      const dash = new OnboardingProgressRepository(db).getFirstSuccessDashboard(tenantId);
      expect(dash.groundedAnswerRate).toBeNull();
    } finally {
      db.close();
    }
  });

  it('conversationsToday counts the owner-local day, not the UTC date', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'today@test.example', 'Today Co');
      const convRepo = new ConversationRepository(db);
      // now = 2026-12-29 09:30 Sydney, still 2026-12-28 in UTC.
      const now = new Date('2026-12-28T22:30:00.000Z');
      const seedAt = (session: string, startedAt: string) => {
        const conv = convRepo.create(tenantId, session);
        db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?').run(startedAt, conv.id);
      };
      seedAt('sess-syd-today', '2026-12-28T20:00:00.000Z'); // Dec 29 07:00 Sydney
      seedAt('sess-syd-yday', '2026-12-28T12:00:00.000Z'); // Dec 28 23:00 Sydney

      const bounds = firstSuccessDayBounds(now, 'Australia/Sydney');
      const dash = new OnboardingProgressRepository(db)
        .getFirstSuccessDashboard(tenantId, bounds as any);
      expect(dash.conversationsToday).toBe(1);

      // Behind UTC (New York, UTC-5): local Dec 28 runs to
      // 2026-12-29T05:00Z, so both chats are "today" there while
      // the UTC date of now is also Dec 28 — and a chat at
      // 2026-12-29T02:00Z (Dec 28 21:00 New York) is today too,
      // where the old substr(UTC date) dropped it.
      seedAt('sess-ny-evening', '2026-12-29T02:00:00.000Z');
      const nyBounds = firstSuccessDayBounds(now, 'America/New_York');
      const nyDash = new OnboardingProgressRepository(db)
        .getFirstSuccessDashboard(tenantId, nyBounds as any);
      expect(nyDash.conversationsToday).toBe(3);
    } finally {
      db.close();
    }
  });

  it('absent/invalid timezone keeps the UTC day, never invents a zone', () => {
    const now = new Date('2026-12-28T22:30:00.000Z');
    expect(firstSuccessDayBounds(now, undefined)).toEqual({
      todayStart: '2026-12-28T00:00:00.000Z',
      todayEnd: '2026-12-29T00:00:00.000Z',
    });
    expect(firstSuccessDayBounds(now, 'Not/AZone')).toEqual({
      todayStart: '2026-12-28T00:00:00.000Z',
      todayEnd: '2026-12-29T00:00:00.000Z',
    });
    // Sydney local Dec 29 starts 2026-12-28T13:00Z (UTC+11).
    expect(firstSuccessDayBounds(now, 'Australia/Sydney')).toEqual({
      todayStart: '2026-12-28T13:00:00.000Z',
      todayEnd: '2026-12-29T13:00:00.000Z',
    });
  });
});
