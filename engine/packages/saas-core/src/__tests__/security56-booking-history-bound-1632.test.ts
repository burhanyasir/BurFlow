import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase } from '../db/database';
import { LeadRepository } from '../db/repositories';

/**
 * Storage-bound sweep (2026-12-25 16:32 PKT, security56): booking
 * statusHistory. Staff decisions append one entry per decision with
 * no cap anywhere, and the history length doubles as the ICS calendar
 * SEQUENCE (booking-calendar.ts), so capping the array alone would
 * move SEQUENCE backwards and imported calendars would ignore the
 * update. Fix contract, in order: (1) a separate `sequence` counter
 * on the booking carries SEQUENCE; (2) the repository choke point
 * boundLeadMetadata caps stored statusHistory at the newest 50
 * entries (bookingRequests entries and the legacy metadata.booking
 * copy alike) and stamps sequence = max(existing sequence, original
 * history length) whenever it truncates, so SEQUENCE never goes
 * backwards for legacy bloated rows. Within-limit bookings are
 * byte-unchanged; caller objects never mutated.
 */
describe('booking statusHistory storage bound (security56)', () => {
  const TEST_DB = join(__dirname, '__security56_booking_history_1632_test__.db');
  let db: Database.Database;
  let repo: LeadRepository;
  const tenantId = 'tenant-history-bound';

  const history = (n: number) => Array.from({ length: n }, (_, i) => ({
    status: i % 2 ? 'confirmed' : 'requested',
    at: new Date(Date.now() + i * 1000).toISOString(),
    by: 'staff@example.com',
  }));
  const booking = (id: string, hist: unknown[], extra: Record<string, unknown> = {}) => ({
    id, status: 'confirmed', date: '2027-01-10', time: '10:00',
    statusHistory: hist, ...extra,
  });
  const upsert = (sessionId: string, metadata: Record<string, unknown>) =>
    repo.upsertBySession({
      tenantId, sessionId, email: 'visitor@example.com', name: 'Visitor',
      qualificationStatus: 'sales_qualified', leadScore: 90,
      buyingIntent: 'high', source: 'chat', metadata,
    });

  beforeAll(() => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    repo = new LeadRepository(db);
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO users (id, email, password_hash, name, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)",
    ).run('u-history-bound', 'owner@history-bound.test', 'hash', 'Owner', now, now);
    db.prepare(
      "INSERT INTO tenants (id, name, slug, owner_id, plan, subscription_status, settings, created_at, updated_at) VALUES (?, ?, ?, ?, 'free', 'active', '{}', ?, ?)",
    ).run(tenantId, 'History Bound Co', 'slug-history-bound', 'u-history-bound', now, now);
  });

  afterAll(() => {
    try { db.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('a huge statusHistory in bookingRequests is capped at newest 50 and sequence stamped with original length', () => {
    const hist = history(5000);
    const res = upsert('huge-history', { bookingRequests: [booking('bk-huge', hist)] });
    const stored = (repo.findById(res.lead.id)!.metadata as any).bookingRequests[0];
    expect(stored.statusHistory.length).toBe(50);
    // Newest entries win.
    expect(stored.statusHistory.at(-1).at).toBe(hist.at(-1)!.at);
    // SEQUENCE source preserved: counter carries the pre-cap length.
    expect(stored.sequence).toBe(5000);
    // Caller array never mutated.
    expect(hist.length).toBe(5000);
  });

  it('legacy metadata.booking copy is capped the same way', () => {
    const res = upsert('legacy-booking', { booking: booking('bk-legacy', history(900)) });
    const stored = (res.lead.metadata as any).booking;
    expect(stored.statusHistory.length).toBe(50);
    expect(stored.sequence).toBe(900);
  });

  it('an existing higher sequence counter is never lowered by truncation', () => {
    const res = upsert('seq-higher', {
      bookingRequests: [booking('bk-seq', history(300), { sequence: 1234 })],
    });
    const stored = (res.lead.metadata as any).bookingRequests[0];
    expect(stored.statusHistory.length).toBe(50);
    expect(stored.sequence).toBe(1234);
  });

  it('a garbage sequence value is replaced by the original history length on truncation', () => {
    const res = upsert('seq-garbage', {
      bookingRequests: [booking('bk-garbage', history(120), { sequence: 'lots' })],
    });
    const stored = (res.lead.metadata as any).bookingRequests[0];
    expect(stored.statusHistory.length).toBe(50);
    expect(stored.sequence).toBe(120);
  });

  it('oversized history entry strings are truncated', () => {
    const res = upsert('entry-strings', {
      bookingRequests: [booking('bk-strings', [
        { status: 'x'.repeat(5000), at: 'y'.repeat(5000), by: 'z'.repeat(5000) },
      ])],
    });
    const entry = (res.lead.metadata as any).bookingRequests[0].statusHistory[0];
    expect(entry.status.length).toBeLessThanOrEqual(32);
    expect(entry.at.length).toBeLessThanOrEqual(64);
    expect(entry.by.length).toBeLessThanOrEqual(254);
  });

  it('within-limit booking is stored byte-unchanged (guard)', () => {
    const small = booking('bk-small', history(3));
    const res = upsert('small-booking', { bookingRequests: [small], note: 'keep' });
    const stored = (res.lead.metadata as any).bookingRequests[0];
    expect(stored).toEqual(small);
    expect(stored.sequence).toBeUndefined();
    expect((res.lead.metadata as any).note).toBe('keep');
  });
});
