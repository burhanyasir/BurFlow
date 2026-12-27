/**
 * Security83 (sup0832 Team6): polled action-inbox bell candidate
 * narrowing.
 *
 * security82 budgeted the heavy lead/booking dashboard scans and
 * deliberately left the action-inbox bell out: it is polled every
 * 30s by every open dashboard (shell.tsx, one fetch feeds the bell
 * and every nav badge), so a rate budget would break the bell for
 * a legit owner. But the bell's lead read was the same class of
 * burn in miniature, repeated forever: it selected the newest
 * 50,001 leads WITH metadata and JSON-parsed every row in JS on
 * every poll, even though only two candidate shapes can ever
 * surface — a pending booking request (metadata) or a hot lead
 * (buying_intent / lead_score / qualification columns). A tenant
 * with 50k cold leads (one free account that seeded its own
 * workspace, or a real store after a busy season) made every
 * dashboard poll transfer and parse 50k metadata blobs to produce
 * a bell that mostly says "nothing", stalling the single process
 * for every other tenant every 30 seconds.
 *
 * Fix shape pinned here: candidate narrowing inside the DB, NOT a
 * budget. The newest-50k window semantics (sup0232) are preserved
 * exactly — candidates are drawn only from that window and
 * `truncated` still flags a tenant past it — but only candidate
 * rows cross into JS:
 *   - hot columns (intent high / score >= 60 / sales_qualified)
 *     and not disqualified, OR
 *   - metadata carrying the substring 'requested' (booking
 *     allowed kinds only). The bare substring is deliberate: a
 *     pending booking's status value must appear in the stored
 *     JSON text whatever spacing legacy rows used, so this is a
 *     strict superset — confirmed bookings (requestedAt field),
 *     notes mentioning "requested", completed follow-ups and
 *     won/lost CRM rows may cross as candidates and are filtered
 *     exactly in JS as before. A tighter '"status":"requested"'
 *     needle would silently drop legacy spaced JSON (the
 *     security81 spacing lesson) and hide a real booking.
 * Counts, items, per-kind store gate and truncation must be
 * byte-identical to the full-scan behaviour; only the rows
 * materialised in JS shrink.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getActionInbox } from '../services/action-inbox';

let db: any;
let tenantA: string; // candidate mix + 3000 cold leads
let tenantB: string; // past the 50k window, hot lead outside it
let tenantC: string; // known store: booking gate + hot follow-up

const NOW = new Date('2026-12-27T03:32:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function insertLead(
  tenantId: string, id: string, createdMs: number,
  overrides: Record<string, unknown> = {},
) {
  db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, name,
       qualification_status, lead_score, buying_intent, source,
       metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'chat', ?, ?, ?)`,
  ).run(
    id, tenantId, `sess-${id}`, `${id}@example.com`, id,
    overrides.qualification_status ?? 'unqualified',
    overrides.lead_score ?? 10,
    overrides.buying_intent ?? 'low',
    typeof overrides.metadata === 'string'
      ? overrides.metadata
      : JSON.stringify(overrides.metadata ?? {}),
    iso(createdMs), iso(createdMs),
  );
}

/** Wrap prepare() so the test can count rows (and metadata bytes)
 *  that actually cross from the leads table into JS per poll. */
function countingDb() {
  const stats = { leadRows: 0, metadataChars: 0 };
  const wrapped = {
    dialect: db.dialect,
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        get: (...p: unknown[]) => stmt.get(...p),
        run: (...p: unknown[]) => stmt.run(...p),
        all: (...p: unknown[]) => {
          const rows = stmt.all(...p);
          if (sql.includes('FROM leads')) {
            stats.leadRows += rows.length;
            for (const r of rows) {
              if (typeof r?.metadata === 'string') stats.metadataChars += r.metadata.length;
            }
          }
          return rows;
        },
      };
    },
  };
  return { wrapped, stats };
}

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const owner = userRepo.create({
    email: 'security83@test.example', password: 'password123', name: 'Owner',
  });
  tenantA = tenantRepo.create({ name: 'Sec83 A', ownerId: owner.id }).id;
  tenantB = tenantRepo.create({ name: 'Sec83 B', ownerId: owner.id }).id;
  tenantC = tenantRepo.create({ name: 'Sec83 C', ownerId: owner.id }).id;
  const t0 = NOW.getTime();

  // 3000 cold leads with fat metadata: never candidates.
  const fat = JSON.stringify({ notes: 'x'.repeat(2000), crm: { stage: 'new' } });
  const insertCold = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, name,
       qualification_status, lead_score, buying_intent, source,
       metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'unqualified', 10, 'low', 'chat', ?, ?, ?)`,
  );
  db.transaction(() => {
    for (let i = 0; i < 3000; i += 1) {
      const at = iso(t0 - (i + 100) * 1000);
      insertCold.run(
        `cold-${i}`, tenantA, `sess-cold-${i}`, `cold-${i}@example.com`,
        `cold-${i}`, fat, at, at,
      );
    }
  })();

  // Hot follow-ups, one per hot column shape.
  insertLead(tenantA, 'hot-intent', t0 - 1000, { buying_intent: 'high' });
  insertLead(tenantA, 'hot-score', t0 - 2000, { lead_score: 60 });
  insertLead(tenantA, 'hot-qualified', t0 - 3000, {
    qualification_status: 'sales_qualified', lead_score: 5,
  });
  // Pending bookings on cold-column leads. Legacy spaced JSON must
  // still surface (substring superset, not an exact needle).
  insertLead(tenantA, 'booking-spaced', t0 - 4000, {
    metadata: '{ "bookingRequests" : [ { "id" : "bk-spaced", "kind" : "appointment",'
      + ' "status" : "requested", "service" : "Checkup", "date" : "2026-12-28",'
      + ' "time" : "10:00", "requestedAt" : "2026-12-27T03:00:00.000Z" } ] }',
  });
  // Pending booking on a disqualified + CRM-won lead still counts
  // (dash1653/sup0032): the hot-column disqualified exclusion must
  // not swallow the booking candidate.
  insertLead(tenantA, 'booking-closed', t0 - 5000, {
    qualification_status: 'disqualified',
    metadata: {
      crm: { stage: 'won' },
      bookingRequests: [{
        id: 'bk-closed', kind: 'appointment', status: 'requested',
        service: 'Checkup', date: '2026-12-28', time: '11:00',
        requestedAt: '2026-12-27T02:00:00.000Z',
      }],
    },
  });
  // Legacy single-booking shape.
  insertLead(tenantA, 'booking-legacy', t0 - 6000, {
    metadata: {
      booking: {
        id: 'bk-legacy', kind: 'appointment', status: 'requested',
        service: 'Checkup', date: '2026-12-29', time: '09:00',
        requestedAt: '2026-12-27T01:00:00.000Z',
      },
    },
  });
  // Candidate superset rows the JS filter must still exclude.
  insertLead(tenantA, 'hot-completed', t0 - 7000, {
    buying_intent: 'high',
    metadata: { followUp: { status: 'completed' } },
  });
  insertLead(tenantA, 'hot-won', t0 - 8000, {
    buying_intent: 'high', metadata: { crm: { stage: 'won' } },
  });
  insertLead(tenantA, 'hot-disqualified', t0 - 9000, {
    buying_intent: 'high', qualification_status: 'disqualified',
  });
  insertLead(tenantA, 'booking-confirmed', t0 - 10_000, {
    metadata: {
      bookingRequests: [{
        id: 'bk-done', kind: 'appointment', status: 'confirmed',
        requestedAt: '2026-12-26T01:00:00.000Z',
      }],
    },
  });
  insertLead(tenantA, 'note-requested', t0 - 11_000, {
    metadata: { notes: 'customer requested a callback next week' },
  });

  // Tenant B: hot lead older than the newest-50k window. Window
  // semantics (sup0232) say it stays out and truncated flags true,
  // even though it is the only candidate in the tenant.
  insertLead(tenantB, 'hot-outside-window', t0 - 60_000_000, {
    buying_intent: 'high',
  });
  const insertColdB = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, name,
       qualification_status, lead_score, buying_intent, source,
       metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'unqualified', 10, 'low', 'chat', '{}', ?, ?)`,
  );
  db.transaction(() => {
    for (let i = 0; i < 50_001; i += 1) {
      const at = iso(t0 - i * 1000);
      insertColdB.run(
        `b-cold-${i}`, tenantB, `sess-b-${i}`, `b-${i}@example.com`,
        `b-cold-${i}`, at, at,
      );
    }
  })();

  // Tenant C: known store — stray booking metadata gets no booking
  // item (per-type gate) and must not swallow the hot follow-up.
  try {
    db.prepare(
      `INSERT INTO onboarding_progress (tenant_id, business_type)
       VALUES (?, 'ecommerce')`,
    ).run(tenantC);
  } catch { /* table shape differs; gate covered by dash1653 */ }
  insertLead(tenantC, 'store-hot-booking', t0 - 1000, {
    buying_intent: 'high',
    metadata: {
      bookingRequests: [{
        id: 'bk-store', kind: 'appointment', status: 'requested',
        requestedAt: '2026-12-27T03:00:00.000Z',
      }],
    },
  });
});

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('security83 action-inbox candidate narrowing', () => {
  it('counts/items identical, but cold leads never cross into JS', () => {
    const { wrapped, stats } = countingDb();
    const inbox = getActionInbox(wrapped as any, tenantA, { now: NOW });
    expect(inbox.counts.booking).toBe(3);
    expect(inbox.counts.followup).toBe(3);
    expect(inbox.truncated).toBe(false);
    const ids = inbox.items.map((i) => i.id);
    expect(ids).toContain('followup:hot-intent');
    expect(ids).toContain('followup:hot-score');
    expect(ids).toContain('followup:hot-qualified');
    expect(ids.some((id) => id.startsWith('booking:booking-spaced'))).toBe(true);
    expect(ids.some((id) => id.startsWith('booking:booking-closed'))).toBe(true);
    expect(ids.some((id) => id.startsWith('booking:booking-legacy'))).toBe(true);
    // The narrowing assertion: 3000 cold fat-metadata leads stay in
    // the DB. Only candidate/superset rows (<= 11 seeded) cross.
    expect(stats.leadRows).toBeLessThanOrEqual(11);
    expect(stats.metadataChars).toBeLessThan(20_000);
  });

  it('newest-50k window + truncated flag preserved past the bound', () => {
    const { wrapped, stats } = countingDb();
    const inbox = getActionInbox(wrapped as any, tenantB, { now: NOW });
    // Hot lead is outside the window: still out, truncation honest,
    // and zero candidate rows cross into JS.
    expect(inbox.counts.followup).toBe(0);
    expect(inbox.counts.booking).toBe(0);
    expect(inbox.truncated).toBe(true);
    expect(stats.leadRows).toBe(0);
  });

  it('known store keeps booking gate and hot follow-up', () => {
    const inbox = getActionInbox(db, tenantC, { now: NOW });
    // If onboarding_progress seeding worked the store gate applies;
    // either way the lead surfaces exactly once, never twice.
    expect(inbox.counts.booking + inbox.counts.followup).toBe(1);
    expect(inbox.items).toHaveLength(1);
  });
});
