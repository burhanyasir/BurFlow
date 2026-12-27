/**
 * Security81 (hunt0653 Team6): single-booking lookup scan bound.
 *
 * findLeadWithBooking (single-booking .ics + PATCH decision) pages
 * the WHOLE tenant 1000 leads at a time until found/exhausted
 * (hunt0553 made it exact so the oldest booking is reachable).
 * That left the scan-bound class security80 explicitly deferred:
 * a staff token looping a NONEXISTENT booking id forces a full
 * tenant paging (every lead row materialised + metadata parsed in
 * JS) on every request, bounded by nothing except the global
 * per-IP limiter, and it bypasses the security80 bulk-export
 * budget entirely — the whole-list calendar .ics pays 20/15min
 * for the same scan a nonexistent single id gets for free,
 * unboundedly, IP rotation included. Even a legit ancient booking
 * pays the full paging.
 *
 * Fix shape pinned here:
 *  - Indexed candidate lookup first: tenant-scoped metadata LIKE
 *    needle for the exact JSON `"id":<bookingId>` (escaped LIKE
 *    metacharacters, kb_chunks precedent), candidates verified
 *    exactly in JS. Legit recent AND ancient bookings resolve
 *    with ZERO searchLeads paging and consume no budget.
 *  - Only a candidate miss (nonexistent id, or legacy metadata
 *    whose JSON spacing differs) may fall back to the exact
 *    full-tenant paging — and that fallback claims the SAME
 *    security80 bulk-export budget (20/15min per tenant,
 *    120/15min global) before paging, so alternating bulk
 *    exports and deep misses cannot multiply the allowance.
 *    Past the budget: 429 + Retry-After, no paging; legit
 *    candidate-hit downloads/decisions still work.
 *  - Tenant isolation unchanged: another tenant's booking id is
 *    a miss here, never a leak; viewer/unauthenticated junk
 *    consumes nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  LeadRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';

const JWT_SECRET = 'security81-test-secret';
const DAY = 86_400_000;

let server: any;
let base: string;
let tokenA: string;
let tokenB: string;
let tokenC: string;
let viewerTokenA: string;

// Paging instrumentation: every searchLeads call + rows returned.
const paging = { calls: 0, rows: 0 };
function resetPaging() { paging.calls = 0; paging.rows = 0; }

async function request(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* ICS */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

beforeAll(async () => {
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const leadRepo = new LeadRepository(db);

  const origSearch = leadRepo.searchLeads.bind(leadRepo);
  (leadRepo as any).searchLeads = (tenantId: string, params?: any) => {
    const out = origSearch(tenantId, params);
    paging.calls += 1;
    paging.rows += out.leads.length;
    return out;
  };

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security81.test`, password: 'password123', name: label,
    });
    const tenant = tenantRepo.create({ name: `Security81 ${label}`, ownerId: owner.id });
    const token = generateToken(
      { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
      JWT_SECRET,
    );
    return { owner, tenant, token };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  const c = mkTenant('c');
  tokenA = a.token; tokenB = b.token; tokenC = c.token;
  const viewer = userRepo.create({ email: 'viewer@security81.test', password: 'password123', name: 'Viewer' });
  viewerTokenA = generateToken(
    { sub: viewer.id, email: viewer.email, name: viewer.name, tenantId: a.tenant.id, role: 'viewer' },
    JWT_SECRET,
  );

  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const insert = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, name, qualification_status,
       lead_score, buying_intent, source, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'unqualified', 10, 'low', 'chat', ?, ?, ?)`,
  );
  const bookingMeta = (id: string, at: number) => JSON.stringify({
    bookingRequests: [{
      id, kind: 'appointment', status: 'requested', service: 'Checkup',
      date: '2099-01-01', time: '10:00', requestedAt: iso(at),
    }],
  });
  const seed = (tenantId: string, label: string, filler: number, extra: () => void) => {
    db.transaction(() => {
      extra();
      for (let i = 0; i < filler; i++) {
        const at = iso(now - (i + 1) * 60_000);
        insert.run(`lead-${label}-fill-${i}`, tenantId, `sess-${label}-${i}`,
          `fill${i}@example.com`, `fill-${i}`, '{}', at, at);
      }
    })();
  };

  // Tenant A: ancient + recent + wildcard-id bookings, one legacy
  // spaced-JSON booking, 60 LIKE-decoys newer than the wildcard
  // booking, then 2500 filler leads (3 paging pages).
  seed(a.tenant.id, 'a', 2500, () => {
    const ancient = iso(now - 365 * DAY);
    insert.run('lead-a-ancient', a.tenant.id, 'sess-a-ancient', 'ancient@example.com',
      'ancient', bookingMeta('bk-ancient-81', now - 365 * DAY), ancient, ancient);
    const spacedAt = iso(now - 364 * DAY);
    // Legacy pretty spacing: candidate needle must miss, exact
    // budgeted paging fallback must still find it (hunt0553).
    insert.run('lead-a-spaced', a.tenant.id, 'sess-a-spaced', 'spaced@example.com',
      'spaced',
      '{ "bookingRequests": [ { "id": "bk-spaced-81", "kind": "appointment",'
      + ' "status": "requested", "service": "Checkup", "date": "2099-01-01",'
      + ' "time": "10:00" } ] }',
      spacedAt, spacedAt);
    const wildAt = iso(now - 363 * DAY);
    insert.run('lead-a-wild', a.tenant.id, 'sess-a-wild', 'wild@example.com',
      'wild', bookingMeta('bk_%81', now - 363 * DAY), wildAt, wildAt);
    // Decoys an UNESCAPED LIKE 'bk_%81' would match ahead of the
    // real row (newer, past any sane candidate cap).
    for (let i = 0; i < 60; i++) {
      const at = iso(now - 362 * DAY + i * 1000);
      insert.run(`lead-a-decoy-${i}`, a.tenant.id, `sess-a-decoy-${i}`,
        `decoy${i}@example.com`, `decoy-${i}`,
        JSON.stringify({ noteId: { id: `bkXanything${i}81` } }), at, at);
    }
    const recent = iso(now - 1000);
    insert.run('lead-a-recent', a.tenant.id, 'sess-a-recent', 'recent@example.com',
      'recent', bookingMeta('bk-recent-81', now - 1000), recent, recent);
  });

  // Tenant B: no bookings, 1200 filler (2 pages) — budget exhaust.
  seed(b.tenant.id, 'b', 1200, () => {});

  // Tenant C: one ancient booking + 1200 filler — budget interplay.
  seed(c.tenant.id, 'c', 1200, () => {
    const ancient = iso(now - 365 * DAY);
    insert.run('lead-c-ancient', c.tenant.id, 'sess-c-ancient', 'c-ancient@example.com',
      'c-ancient', bookingMeta('bk-c-81', now - 365 * DAY), ancient, ancient);
  });

  const app = express();
  app.use(express.json());
  app.use('/api/leads', authMiddleware(JWT_SECRET), requireTenant(tenantRepo),
    createLeadRoutes(leadRepo));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('security81 — single-booking lookup scan bound', () => {
  it('legit ancient + recent single .ics resolve with zero tenant paging', async () => {
    for (const id of ['bk-ancient-81', 'bk-recent-81']) {
      resetPaging();
      const res = await request('GET', `/api/leads/bookings/${id}/calendar.ics`, tokenA);
      expect(res.status, id).toBe(200);
      expect(res.text).toContain('BEGIN:VCALENDAR');
      expect(paging.calls, `${id} paging calls`).toBe(0);
      expect(paging.rows, `${id} paging rows`).toBe(0);
    }
  });

  it('LIKE metacharacters in a booking id are escaped, not wildcards', async () => {
    resetPaging();
    const res = await request('GET',
      `/api/leads/bookings/${encodeURIComponent('bk_%81')}/calendar.ics`, tokenA);
    expect(res.status).toBe(200);
    expect(res.text).toContain('BEGIN:VCALENDAR');
    expect(paging.calls).toBe(0);
  });

  it('PATCH decision on the ancient booking resolves with zero paging', async () => {
    resetPaging();
    const res = await request('PATCH', '/api/leads/bookings/bk-ancient-81', tokenA,
      { status: 'confirmed' });
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('confirmed');
    expect(paging.calls).toBe(0);
  });

  it('legacy spaced-JSON booking still found exactly (budgeted paging fallback)', async () => {
    const res = await request('GET', '/api/leads/bookings/bk-spaced-81/calendar.ics', tokenA);
    expect(res.status).toBe(200);
    expect(res.text).toContain('BEGIN:VCALENDAR');
  });

  it('cross-tenant booking id is a 404 miss, never a leak', async () => {
    const res = await request('GET', '/api/leads/bookings/bk-c-81/calendar.ics', tokenA);
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('BEGIN:VCALENDAR');
  });

  it('viewer / unauthenticated junk consumes nothing', async () => {
    resetPaging();
    expect((await request('GET', '/api/leads/bookings/nope-81/calendar.ics', viewerTokenA)).status).toBe(403);
    expect((await request('GET', '/api/leads/bookings/nope-81/calendar.ics')).status).toBe(401);
    expect(paging.calls).toBe(0);
  });

  it('nonexistent-id deep scans are budget-bounded: 20 misses, then 429 with no paging', async () => {
    for (let i = 0; i < 20; i++) {
      const res = await request('GET', `/api/leads/bookings/missing-${i}-81/calendar.ics`, tokenB);
      expect(res.status, `miss ${i + 1}`).toBe(404);
    }
    resetPaging();
    const over = await request('GET', '/api/leads/bookings/missing-over-81/calendar.ics', tokenB);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(paging.calls).toBe(0);
    // PATCH decision shares the same bound — no route multiplication.
    const patch = await request('PATCH', '/api/leads/bookings/missing-over-81', tokenB,
      { status: 'confirmed' });
    expect(patch.status).toBe(429);
    expect(paging.calls).toBe(0);
  });

  it('deep-scan budget is the security80 export budget (no alternating multiplication)', async () => {
    for (let i = 0; i < 20; i++) {
      const res = await request('GET', '/api/leads/bookings/calendar.ics?status=all', tokenC);
      expect(res.status, `bulk export ${i + 1}`).toBe(200);
    }
    resetPaging();
    const miss = await request('GET', '/api/leads/bookings/missing-c-81/calendar.ics', tokenC);
    expect(miss.status).toBe(429);
    expect(paging.calls).toBe(0);
    // Legit candidate-hit single download is not locked out.
    const legit = await request('GET', '/api/leads/bookings/bk-c-81/calendar.ics', tokenC);
    expect(legit.status).toBe(200);
    expect(legit.text).toContain('BEGIN:VCALENDAR');
    expect(paging.calls).toBe(0);
  });
});
