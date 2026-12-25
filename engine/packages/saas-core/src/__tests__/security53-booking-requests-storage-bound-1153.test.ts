import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase } from '../db/database';
import { LeadRepository } from '../db/repositories';

/**
 * Storage-bound hunt (2026-12-25 11:53 PKT, security53):
 * metadata.bookingRequests is append-only history on the lead row.
 * Chat (routes/chat.ts) and WhatsApp (routes/whatsapp.ts) append one
 * entry per completed booking in the same session, and
 * LeadRepository.upsertBySession union-merges prior+next by id — with
 * no count cap anywhere. One visitor session completing bookings with
 * different slots (or one upsert carrying a huge array) grows the
 * lead metadata row forever; every dashboard/action-inbox/reminder
 * read then parses and iterates the whole blob. Same class as
 * security52 (session tags/notes caps) and lead-crm MAX_ACTIVITY=50.
 *
 * Fix contract: stored bookingRequests capped at 50 per lead at the
 * repository choke point (every caller: chat, WhatsApp, public demo
 * form, lead service), newest kept, staff-confirmed entries retained
 * ahead of visitor-requested spam, small histories byte-unchanged,
 * duplicate-id union behaviour preserved.
 */
describe('bookingRequests storage bound (security53)', () => {
  const TEST_DB = join(__dirname, '__security53_booking_bound_1153_test__.db');
  let db: Database.Database;
  let repo: LeadRepository;
  const tenantId = 'tenant-bound';

  const booking = (n: number, status = 'requested') => ({
    id: `bk-${n}`, status, kind: 'appointment',
    date: '2027-01-15', time: '10:00', contact: 'visitor@example.com',
    requestedAt: new Date(Date.now() + n * 1000).toISOString(),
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
    ).run('u-bound', 'owner@bound.test', 'hash', 'Owner', now, now);
    db.prepare(
      "INSERT INTO tenants (id, name, slug, owner_id, plan, subscription_status, settings, created_at, updated_at) VALUES (?, ?, ?, ?, 'free', 'active', '{}', ?, ?)",
    ).run(tenantId, 'Bound Co', 'slug-bound', 'u-bound', now, now);
  });

  afterAll(() => {
    try { db.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('repeated completed bookings in one session cannot grow the row forever', () => {
    // Mirror the chat route append pattern: [...priorRequests, draft].
    let prior: any[] = [];
    let leadId = '';
    for (let n = 1; n <= 120; n++) {
      const res = upsert('spam-session', {
        booking: booking(n),
        bookingRequests: [...prior, booking(n)],
      });
      leadId = res.lead.id;
      prior = (res.lead.metadata as any).bookingRequests;
    }
    const stored = (repo.findById(leadId)!.metadata as any).bookingRequests;
    expect(stored.length).toBeLessThanOrEqual(50);
    // Newest request always survives; the oldest spam is dropped.
    expect(stored[stored.length - 1].id).toBe('bk-120');
    expect(stored.some((r: any) => r.id === 'bk-1')).toBe(false);
  });

  it('a single upsert carrying a huge array is capped on create', () => {
    const huge = Array.from({ length: 500 }, (_, i) => booking(i + 1));
    const res = upsert('huge-session', { booking: booking(500), bookingRequests: huge });
    const stored = (res.lead.metadata as any).bookingRequests;
    expect(stored.length).toBeLessThanOrEqual(50);
    expect(stored[stored.length - 1].id).toBe('bk-500');
  });

  it('union merge of prior + disjoint next stays capped, newest retained', () => {
    const first = Array.from({ length: 40 }, (_, i) => booking(i + 1));
    upsert('union-session', { bookingRequests: first });
    const second = Array.from({ length: 40 }, (_, i) => booking(i + 101));
    const res = upsert('union-session', { bookingRequests: second });
    const stored = (res.lead.metadata as any).bookingRequests;
    expect(stored.length).toBeLessThanOrEqual(50);
    expect(stored.some((r: any) => r.id === 'bk-140')).toBe(true);
    expect(stored.some((r: any) => r.id === 'bk-1')).toBe(false);
  });

  it('staff-confirmed bookings are retained ahead of requested spam', () => {
    const confirmed = booking(1, 'confirmed');
    const spam = Array.from({ length: 80 }, (_, i) => booking(i + 2));
    const res = upsert('confirmed-session', {
      booking: booking(81), bookingRequests: [confirmed, ...spam],
    });
    const stored = (res.lead.metadata as any).bookingRequests;
    expect(stored.length).toBeLessThanOrEqual(50);
    expect(stored.some((r: any) => r.id === 'bk-1' && r.status === 'confirmed')).toBe(true);
    expect(stored[stored.length - 1].id).toBe('bk-81');
  });

  it('legacy bloated row shrinks on the next upsert even without bookingRequests', () => {
    const res = upsert('legacy-session', { bookingRequests: [booking(1)] });
    const bloated = Array.from({ length: 300 }, (_, i) => booking(i + 1));
    db.prepare('UPDATE leads SET metadata = ? WHERE id = ?')
      .run(JSON.stringify({ bookingRequests: bloated }), res.lead.id);
    const after = upsert('legacy-session', { message: 'hello again' });
    const stored = (after.lead.metadata as any).bookingRequests;
    expect(stored.length).toBeLessThanOrEqual(50);
    expect(stored[stored.length - 1].id).toBe('bk-300');
  });

  it('direct create / updateLead / CAS merge writes are bounded too', () => {
    const huge = Array.from({ length: 200 }, (_, i) => booking(i + 1));
    const created = repo.create({
      tenantId, sessionId: 'direct-session', email: 'visitor@example.com',
      qualificationStatus: 'sales_qualified', leadScore: 90,
      buyingIntent: 'high', source: 'chat',
      metadata: { bookingRequests: huge },
    });
    expect((created.metadata as any).bookingRequests.length).toBeLessThanOrEqual(50);
    const viaUpdate = repo.updateLead(created.id, tenantId, {
      metadata: { bookingRequests: huge },
    } as any);
    expect((viaUpdate!.metadata as any).bookingRequests.length).toBeLessThanOrEqual(50);
    const viaMerge = repo.mergeLeadMetadata(created.id, tenantId, (meta) => ({
      ...meta, bookingRequests: huge,
    }));
    expect(viaMerge.applied).toBe(true);
    expect((viaMerge.lead!.metadata as any).bookingRequests.length).toBeLessThanOrEqual(50);
  });

  it('small history, duplicate-id update and metadata.booking are unchanged', () => {
    const reqs = [booking(1), booking(2), booking(3)];
    const res = upsert('small-session', { booking: booking(3), bookingRequests: reqs });
    expect((res.lead.metadata as any).bookingRequests).toEqual(reqs);
    expect((res.lead.metadata as any).booking.id).toBe('bk-3');
    // Same id re-upserted with a new status: union updates in place,
    // no duplicate row appended.
    const updated = upsert('small-session', {
      bookingRequests: [{ ...booking(2), status: 'confirmed' }],
    });
    const stored = (updated.lead.metadata as any).bookingRequests;
    expect(stored.length).toBe(3);
    expect(stored.find((r: any) => r.id === 'bk-2').status).toBe('confirmed');
  });
});
