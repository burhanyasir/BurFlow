import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import { visitorDwellLabel } from '../../../../../frontend/src/lib/visitor-labels-core';

/**
 * dash2153 — owner dashboard honesty residuals.
 *
 * (a) Dwell-time rows: server buckets are seconds (<10s … 180s+);
 *     the shared label core must say seconds below a minute and
 *     minutes at/above it, on both dashboard surfaces.
 * (b) Daily visitors: the chart bucketed by UTC day while the
 *     frontend labels the last bar "Today". For an owner ahead of
 *     UTC (Sydney, Karachi) this morning's visitors landed on
 *     "yesterday" and last evening's on "Today"; behind UTC
 *     (New York) the reverse. The funnel now takes the owner's
 *     browser timezone and buckets by local calendar day.
 */

const seed = (db: any, tenantId: string, sessionKey: string, at: string, events?: any[]) => {
  const batch = validateVisitorBatch({
    consent: 'not_denied',
    sessionKey,
    events: events || [{ type: 'page_view', path: '/', seq: 1 }],
  }, tenantId);
  expect(batch.ok).toBe(true);
  if (batch.ok) recordVisitorEvents(db, tenantId, batch.batch, new Date(at));
};

const makeTenant = (db: any, email: string, name: string) => {
  const owner = new UserRepository(db).create({ email, password: 'password123', name });
  return new TenantRepository(db).create({ name, ownerId: owner.id }).id;
};

const byDate = (summary: any) =>
  Object.fromEntries(summary.dailySessions.map((d: any) => [d.date, d]));

describe('daily visitors bucket by owner timezone (dash2153)', () => {
  it('Sydney owner (UTC+11): local today is not the UTC date', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'tz-sydney@test.example', 'TZ Sydney');
      // now = 2026-12-29 09:30 in Sydney, still 2026-12-28 in UTC.
      const now = new Date('2026-12-28T22:30:00.000Z');
      seed(db, tenantId, 'sess_syd_today', '2026-12-28T20:00:00.000Z'); // Dec 29 07:00 Sydney
      seed(db, tenantId, 'sess_syd_yday', '2026-12-28T12:00:00.000Z'); // Dec 28 23:00 Sydney

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30, now, {
        timezone: 'Australia/Sydney',
      } as any);
      const days = byDate(summary);
      expect(summary.dailySessions[summary.dailySessions.length - 1].date).toBe('2026-12-29');
      expect(days['2026-12-29']).toMatchObject({ sessions: 1, pageViews: 1 });
      expect(days['2026-12-28']).toMatchObject({ sessions: 1, pageViews: 1 });
      expect(summary.totalSessions).toBe(2);
    } finally { db.close(); }
  });

  it('Karachi owner (UTC+5): just-after-midnight visitor counts today', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'tz-karachi@test.example', 'TZ Karachi');
      // now = 2026-12-29 01:00 PKT, 2026-12-28 20:00 UTC.
      const now = new Date('2026-12-28T20:00:00.000Z');
      seed(db, tenantId, 'sess_khi_today', '2026-12-28T19:30:00.000Z'); // Dec 29 00:30 PKT
      seed(db, tenantId, 'sess_khi_yday', '2026-12-28T18:30:00.000Z'); // Dec 28 23:30 PKT

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30, now, {
        timezone: 'Asia/Karachi',
      } as any);
      const days = byDate(summary);
      expect(summary.dailySessions[summary.dailySessions.length - 1].date).toBe('2026-12-29');
      expect(days['2026-12-29']).toMatchObject({ sessions: 1, pageViews: 1 });
      expect(days['2026-12-28']).toMatchObject({ sessions: 1, pageViews: 1 });
    } finally { db.close(); }
  });

  it('New York owner (UTC-5): local today trails the UTC date', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'tz-ny@test.example', 'TZ New York');
      // now = 2026-12-27 21:00 EST, already 2026-12-28 in UTC.
      const now = new Date('2026-12-28T02:00:00.000Z');
      seed(db, tenantId, 'sess_ny_today', '2026-12-28T01:00:00.000Z'); // Dec 27 20:00 EST
      seed(db, tenantId, 'sess_ny_yday', '2026-12-27T04:30:00.000Z'); // Dec 26 23:30 EST

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30, now, {
        timezone: 'America/New_York',
      } as any);
      const days = byDate(summary);
      expect(summary.dailySessions[summary.dailySessions.length - 1].date).toBe('2026-12-27');
      expect(days['2026-12-27']).toMatchObject({ sessions: 1, pageViews: 1 });
      expect(days['2026-12-26']).toMatchObject({ sessions: 1, pageViews: 1 });
    } finally { db.close(); }
  });

  it('DST spring-forward day (23h) buckets by local date, not 24h slices', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'tz-dst@test.example', 'TZ DST');
      // US spring forward 2026-03-08 02:00 EST -> 03:00 EDT.
      const now = new Date('2026-03-09T12:00:00.000Z'); // Mar 9 08:00 EDT
      seed(db, tenantId, 'sess_dst_before', '2026-03-08T04:30:00.000Z'); // Mar 7 23:30 EST
      seed(db, tenantId, 'sess_dst_morning', '2026-03-08T08:30:00.000Z'); // Mar 8 04:30 EDT
      seed(db, tenantId, 'sess_dst_night', '2026-03-09T03:30:00.000Z'); // Mar 8 23:30 EDT

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30, now, {
        timezone: 'America/New_York',
      } as any);
      const days = byDate(summary);
      expect(days['2026-03-07']).toMatchObject({ sessions: 1, pageViews: 1 });
      expect(days['2026-03-08']).toMatchObject({ sessions: 2, pageViews: 2 });
      expect(summary.dailySessions[summary.dailySessions.length - 1].date).toBe('2026-03-09');
    } finally { db.close(); }
  });

  it('invalid or absent timezone keeps the UTC chart (no invented zone)', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'tz-bad@test.example', 'TZ Bad');
      const now = new Date('2026-12-28T22:30:00.000Z');
      seed(db, tenantId, 'sess_bad_tz', '2026-12-28T20:00:00.000Z');

      for (const options of [{}, { timezone: 'Not/AZone' }, { timezone: '' }]) {
        const summary = getVisitorFunnelSummary(db as any, tenantId, 30, now, options as any);
        expect(summary.dailySessions).toHaveLength(31);
        expect(summary.dailySessions[summary.dailySessions.length - 1])
          .toEqual({ date: '2026-12-28', sessions: 1, pageViews: 1 });
      }
    } finally { db.close(); }
  });

  it('dashboard surfaces send the browser timezone; funnel cache keys on it', () => {
    const root = join(__dirname, '../../../../..');
    const hook = readFileSync(join(root, 'frontend/src/hooks/useConversationIntelligence.ts'), 'utf8');
    const owner = readFileSync(join(root, 'frontend/src/pages/admin/owner/OwnerPowers.tsx'), 'utf8');
    const route = readFileSync(join(__dirname, '../routes/visitor-behavior.ts'), 'utf8');
    const ownerRoute = readFileSync(join(__dirname, '../routes/owner-admin.ts'), 'utf8');
    expect(hook).toContain('tz=');
    expect(hook).toContain('Intl.DateTimeFormat().resolvedOptions().timeZone');
    expect(owner).toContain('tz=');
    // Two owners in different zones must never share a cached chart.
    expect(route).toMatch(/cacheKey = .*timezone/);
    expect(ownerRoute).toContain('timezone');
  });
});

describe('dwell-time unit labels (dash2153)', () => {
  it('every server bucket labels in the unit it measures', () => {
    expect(visitorDwellLabel('<10s')).toBe('Under 10 seconds');
    expect(visitorDwellLabel('10-30s')).toBe('10–30 seconds');
    expect(visitorDwellLabel('30-60s')).toBe('30–60 seconds');
    expect(visitorDwellLabel('60-180s')).toBe('1–3 minutes');
    expect(visitorDwellLabel('180s+')).toBe('Over 3 minutes');
  });

  it('dwellMs boundaries land in the bucket the label describes', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'dwell@test.example', 'Dwell Store');
      const now = new Date('2026-12-28T12:00:00.000Z');
      const cases: [string, number][] = [
        ['sess_dwell_9', 9_999], ['sess_dwell_10', 10_000],
        ['sess_dwell_59', 59_999], ['sess_dwell_60', 60_000],
        ['sess_dwell_179', 179_999], ['sess_dwell_180', 180_000],
      ];
      cases.forEach(([sessionKey, dwellMs], i) => {
        seed(db, tenantId, sessionKey, '2026-12-28T11:00:00.000Z', [
          { type: 'page_view', path: '/', seq: 1 },
          { type: 'page_exit', path: '/', dwellMs, seq: 2 },
        ]);
        void i;
      });
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      const dwell = Object.fromEntries(summary.dwellBuckets.map((d) => [d.bucket, d.exits]));
      expect(dwell).toEqual({ '<10s': 1, '10-30s': 1, '30-60s': 1, '60-180s': 2, '180s+': 1 });
      // The minute-labelled rows are exactly the >=60s buckets.
      for (const row of summary.dwellBuckets) {
        const label = visitorDwellLabel(row.bucket);
        if (row.bucket === '60-180s' || row.bucket === '180s+') {
          expect(label).toContain('minute');
        } else {
          expect(label).toContain('seconds');
        }
      }
    } finally { db.close(); }
  });
});
