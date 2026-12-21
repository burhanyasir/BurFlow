import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  replaceUngroundedPlatformSpeech, OUT_OF_KNOWLEDGE_REPLY,
} from '@conversation-engine/conversation-orchestrator';
import { SqliteKnowledgeStore } from '@conversation-engine/knowledge-pipeline';
import { guardPublicWidgetRoutes, invalidateWidgetAuthCache } from '../middleware/auth';
import { reserveKnowledgeUpload } from '../routes/knowledge';

// Security P1 batch 9 (2026-12-21 14:32 PKT), LOCAL synthetic only:
// residuals — (1) weekday-only deadlines, (2) snapshot byte-budget,
// (3) per-tenant upload concurrency, (4) body-parse before rate-limit,
// (5) public enumeration 404-vs-403, (6) auth cache bound.

const KB = [
  'Product: Cooling Vest',
  'Price: A$59.95',
  'Free shipping Australia-wide. Christmas Sale ends 24 December 2026.',
  'Open Monday to Friday, 9am to 5pm.',
  'Order at wagbreeze.store',
].join('\n');

describe('security9: weekday-only deadlines', () => {
  it('invented weekday deadlines decline (opening-hours weekday does not ground)', () => {
    for (const reply of [
      'Hurry, the sale ends Sunday!',
      'The offer expires this Friday.',
      'Order by Monday to get the discount.',
      'The sale is valid until Saturday.',
      'Last day is Tuesday, do not miss out.',
      'It arrives by Wednesday.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(reply, KB), reply).toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('control: listed weekday deadline / listed date weekday passes', () => {
    const kbSun = `${KB}\nWeekend offer ends Sunday.`;
    expect(replaceUngroundedPlatformSpeech('The weekend offer ends Sunday.', kbSun))
      .toContain('Sunday');
    // 24 Dec 2026 is a Thursday: the listed date grounds its weekday.
    expect(replaceUngroundedPlatformSpeech('The sale ends Thursday.', KB)).toContain('Thursday');
    // Plain opening-hours statement unchanged.
    expect(replaceUngroundedPlatformSpeech('We are open Monday to Friday.', KB))
      .toContain('Monday');
  });
});

describe('security9: snapshot byte-budget', () => {
  it('prunes oldest snapshots past the byte budget, keeps newest two', async () => {
    const db = new Database(':memory:');
    const store = new (SqliteKnowledgeStore as any)(db, { maxSnapshotBytesPerTenant: 3000 });
    const chunk = (n: number) => ([{
      chunkId: `c${n}`, documentId: 'd1', tenantId: 't1',
      content: `chunk ${n} ${'x'.repeat(1000)}`, position: 0, metadata: {},
    }] as any);
    for (let i = 1; i <= 6; i++) {
      await store.publishSnapshot('t1', chunk(i), 'v1', 'model', '1.0.0');
    }
    const versions = await store.listVersions('t1');
    expect(versions.length).toBeLessThanOrEqual(3);
    expect(versions[versions.length - 1]).toBe(6);
    expect(versions).toContain(5);
    const total = (db.prepare(
      'SELECT COALESCE(SUM(LENGTH(chunk_data)),0) AS b FROM knowledge_snapshots WHERE tenant_id=?',
    ).get('t1') as any).b;
    expect(total).toBeLessThanOrEqual(3000 + 1200); // budget + newest-row slack
    db.close();
  });
});

describe('security9: per-tenant upload concurrency', () => {
  it('caps parallel in-flight ingestions per tenant, release frees a slot', () => {
    const mkRes = () => {
      const res: any = { statusCode: 200, body: null };
      res.status = (c: number) => { res.statusCode = c; return res; };
      res.json = (b: any) => { res.body = b; return res; };
      return res;
    };
    const deps: any = {}; // no subRepo: concurrency cap must still apply
    const releases: Array<(() => void) | null> = [];
    for (let i = 0; i < 3; i++) {
      releases.push(reserveKnowledgeUpload(mkRes(), deps, 'tenant-conc', 1000, true));
    }
    expect(releases.every(Boolean)).toBe(true);
    const blockedRes = mkRes();
    expect(reserveKnowledgeUpload(blockedRes, deps, 'tenant-conc', 1000, true)).toBeNull();
    expect(blockedRes.statusCode).toBe(429);
    // Other tenant unaffected.
    const other = reserveKnowledgeUpload(mkRes(), deps, 'tenant-other', 1000, true);
    expect(other).toBeTruthy();
    other!();
    releases[0]!();
    const again = reserveKnowledgeUpload(mkRes(), deps, 'tenant-conc', 1000, true);
    expect(again).toBeTruthy();
    again!();
    releases.forEach((r) => r && r());
  });
});

describe('security9: body-parse after global rate-limit', () => {
  it('global IP limiter is mounted before every body parser in index.ts', () => {
    const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    const limiterAt = src.indexOf('app.use(globalRateLimit)');
    expect(limiterAt).toBeGreaterThan(-1);
    for (const parser of [
      "app.use('/api/webhooks/whop', express.raw",
      "app.use('/api/widget', express.json",
      "app.use('/api/public', smallJson)",
      'app.use(express.json({ limit: MAX_BODY_SIZE',
    ]) {
      const at = src.indexOf(parser);
      expect(at, parser).toBeGreaterThan(-1);
      expect(limiterAt, parser).toBeLessThan(at);
    }
  });
});

describe('security9: public enumeration uniformity', () => {
  beforeEach(() => { invalidateWidgetAuthCache(); process.env.NODE_ENV = 'test'; });
  const run = (mw: any, tenantId: string) => {
    const req: any = {
      method: 'GET', path: '/public-token', url: '/public-token',
      query: { tenantId }, body: {}, headers: {},
      get: () => undefined,
    };
    let status = 200; let body: any = null; let nextCalled = false;
    const res: any = {
      status(c: number) { status = c; return res; },
      json(b: any) { body = b; return res; },
      setHeader() {},
    };
    mw(req, res, () => { nextCalled = true; });
    return { status, body, nextCalled };
  };
  const repoWith = (tenants: any[]) => ({
    findById: (id: string) => tenants.find((t) => t.id === id) || null,
    findBySlug: (s: string) => tenants.find((t) => t.slug === s) || null,
  } as any);
  const config = { get: () => ({ allowedDomains: [] }) } as any;

  it('suspended tenant is indistinguishable from nonexistent on public mint', () => {
    const suspended = { id: 't-susp', slug: 'susp-store', subscriptionStatus: 'canceled' };
    const mw = guardPublicWidgetRoutes(repoWith([suspended]), config);
    const missing = run(mw, 'no-such-store');
    const susp = run(mw, 'susp-store');
    expect(missing.status).toBe(404);
    expect(susp.status).toBe(missing.status);
    expect(susp.body).toEqual(missing.body);
  });

  it('control: active tenant still mints (next called)', () => {
    const active = { id: 't-act', slug: 'act-store', subscriptionStatus: 'active' };
    const mw = guardPublicWidgetRoutes(repoWith([active]), config);
    expect(run(mw, 'act-store').nextCalled).toBe(true);
  });
});
