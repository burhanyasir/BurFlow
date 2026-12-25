import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase } from '../db/database';
import { LeadRepository } from '../db/repositories';

/**
 * Storage-bound sweep (2026-12-25 14:32 PKT, security55): lead
 * metadata.crm arrays. lead-crm caps tags (20, 40 chars each) and
 * activity (newest 50) only at the service layer; the repository
 * choke point boundLeadMetadata capped bookingRequests (security53)
 * but stored crm.tags / crm.activity exactly as handed in. Any other
 * or future caller — or a legacy bloated row carried through a
 * widget upsertBySession metadata merge, a mergeLeadMetadata CAS
 * write, or an update/updateLead re-save — could grow one lead row
 * without limit, and the whole metadata blob is parsed on every
 * dashboard / CRM-filter / export read. Same class as security53
 * (bookingRequests) and security54 (conversation tags/notes).
 *
 * Fix contract: stored crm.tags capped at 20 entries of at most 40
 * chars, stored crm.activity capped at the newest 50 entries with
 * detail at most 2000 chars — the exact lead-crm limits — enforced
 * in boundLeadMetadata so every write path is covered. Small arrays
 * byte-unchanged; caller objects never mutated; non-crm metadata
 * and other crm fields untouched.
 */
describe('lead crm tags/activity storage bound (security55)', () => {
  const TEST_DB = join(__dirname, '__security55_lead_crm_bound_1432_test__.db');
  let db: Database.Database;
  let repo: LeadRepository;
  const tenantId = 'tenant-crm-bound';

  const activity = (n: number, detail = `entry ${n}`) => ({
    type: 'note', at: new Date(Date.now() + n * 1000).toISOString(),
    by: null, detail,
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
    ).run('u-crm-bound', 'owner@crm-bound.test', 'hash', 'Owner', now, now);
    db.prepare(
      "INSERT INTO tenants (id, name, slug, owner_id, plan, subscription_status, settings, created_at, updated_at) VALUES (?, ?, ?, ?, 'free', 'active', '{}', ?, ?)",
    ).run(tenantId, 'CRM Bound Co', 'slug-crm-bound', 'u-crm-bound', now, now);
  });

  afterAll(() => {
    try { db.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('a huge crm.tags array written via upsert is capped at 20', () => {
    const huge = Array.from({ length: 5000 }, (_, i) => `tag-${i + 1}`);
    const res = upsert('tags-session', { crm: { stage: 'new', tags: huge, activity: [] } });
    const stored = (repo.findById(res.lead.id)!.metadata as any).crm;
    expect(stored.tags.length).toBeLessThanOrEqual(20);
    expect(stored.tags[0]).toBe('tag-1');
    // Caller array is never mutated by the bound.
    expect(huge.length).toBe(5000);
  });

  it('oversized individual crm tags are truncated to the 40-char service limit', () => {
    const res = upsert('long-tag-session', {
      crm: { stage: 'new', tags: ['x'.repeat(5000), 'ok'], activity: [] },
    });
    const stored = (res.lead.metadata as any).crm;
    expect(stored.tags[0].length).toBeLessThanOrEqual(40);
    expect(stored.tags[1]).toBe('ok');
  });

  it('appended crm activity cannot grow the row forever: newest 50 kept', () => {
    let prior: any[] = [];
    let leadId = '';
    for (let n = 1; n <= 350; n++) {
      const res = upsert('activity-session', {
        crm: { stage: 'qualified', tags: ['booking'], activity: [...prior, activity(n)] },
      });
      leadId = res.lead.id;
      prior = (res.lead.metadata as any).crm.activity;
    }
    const stored = (repo.findById(leadId)!.metadata as any).crm.activity;
    expect(stored.length).toBeLessThanOrEqual(50);
    expect(stored[stored.length - 1].detail).toBe('entry 350');
    expect(stored.some((a: any) => a.detail === 'entry 1')).toBe(false);
  });

  it('oversized activity detail is truncated to the 2000-char note limit', () => {
    const res = upsert('detail-session', {
      crm: { stage: 'new', tags: [], activity: [activity(1, 'y'.repeat(50000))] },
    });
    const stored = (res.lead.metadata as any).crm.activity;
    expect(stored[0].detail.length).toBeLessThanOrEqual(2000);
  });

  it('legacy bloated crm shrinks on a mergeLeadMetadata re-save', () => {
    const res = upsert('legacy-session', { message: 'hi' });
    // Plant a pre-cap bloated row directly, as legacy data would sit.
    const bloated = {
      message: 'hi',
      crm: {
        stage: 'proposal', tags: Array.from({ length: 3000 }, (_, i) => `t${i}`),
        activity: Array.from({ length: 900 }, (_, i) => activity(i + 1)),
      },
    };
    db.prepare('UPDATE leads SET metadata = ? WHERE id = ?')
      .run(JSON.stringify(bloated), res.lead.id);
    const merged = repo.mergeLeadMetadata(res.lead.id, tenantId, (meta) => ({
      ...meta, staffNote: 'called',
    }));
    expect(merged.applied).toBe(true);
    const stored = (repo.findById(res.lead.id)!.metadata as any);
    expect(stored.crm.tags.length).toBeLessThanOrEqual(20);
    expect(stored.crm.activity.length).toBeLessThanOrEqual(50);
    expect(stored.crm.stage).toBe('proposal');
    expect(stored.staffNote).toBe('called');
  });

  it('small crm arrays and other metadata pass through byte-unchanged (guard)', () => {
    const crm = {
      stage: 'qualified', tags: ['booking', 'booking-demo'],
      assignedToUserId: 'u-crm-bound', expectedValue: { amount: 150, currency: 'USD' },
      activity: [activity(1), activity(2)],
    };
    const res = upsert('small-session', { crm, message: 'hello', consent: true });
    const stored = res.lead.metadata as any;
    expect(stored.crm).toEqual(crm);
    expect(stored.message).toBe('hello');
    expect(stored.consent).toBe(true);
    // Caller object untouched.
    expect(crm.tags).toEqual(['booking', 'booking-demo']);
  });
});
