import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import { ownerVisitorDetailSections } from '../../../../../frontend/src/lib/owner-powers-core';

/**
 * Team 2 dashboard bought/visitor gate (2026-12-22 10:32 PKT).
 * Gap reproduced here: GET /owner/tenants/:id/visitors returns the full
 * visitor summary (entryPages, exitPages, dwellBuckets, topJourneys,
 * truncation flags — same payload the tenant VisitorInsights renders),
 * but the platform OwnerPowers view dropped page-from/to, time stayed
 * and journeys on the floor. Visitor behaviour is the main product;
 * the platform owner must see the same signals as the tenant owner.
 */

const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (rel: string) => readFileSync(join(FRONTEND, rel), 'utf8');

const summary = {
  totalSessions: 42,
  entryPages: [
    { path: '/', pageType: 'home', sessions: 30 },
    { path: '/products/vest', pageType: 'product', sessions: 12 },
    { path: '/zero', pageType: 'page', sessions: 0 },
  ],
  exitPages: [{ path: '/cart', pageType: 'cart', sessions: 9 }],
  dwellBuckets: [
    { bucket: '<10s', exits: 20, sessions: 20, sharePct: 48 },
    { bucket: '60-180s', exits: 5, sessions: 5, sharePct: 12 },
    { bucket: '180s+', exits: 0, sessions: 0, sharePct: 0 },
  ],
  topJourneys: [{ journey: 'Home → Product → Cart', sessions: 7 }],
  sequentialTruncated: true,
};

describe('platform owner visitor detail', () => {
  it('surfaces entry, exit, dwell and journeys from the server summary', () => {
    const sections = ownerVisitorDetailSections(summary);
    const byTitle = Object.fromEntries(sections.map((s: any) => [s.title, s.rows]));
    expect(byTitle['First page they landed on']).toEqual([
      { label: 'Home page', value: 30, display: '30' },
      { label: '/products/vest', value: 12, display: '12' },
    ]);
    expect(byTitle['Last page before leaving']).toEqual([
      { label: '/cart', value: 9, display: '9' },
    ]);
    expect(byTitle['How long they stayed on a page']).toEqual([
      { label: 'Under 10 seconds', value: 20, display: '20 · 48%' },
      { label: '1–3 minutes', value: 5, display: '5 · 12%' },
    ]);
    expect(byTitle['Common journeys']).toEqual([
      { label: 'Home → Product → Cart', value: 7, display: '7' },
    ]);
  });

  it('empty or missing summary yields no sections, never invented rows', () => {
    expect(ownerVisitorDetailSections(null)).toEqual([]);
    expect(ownerVisitorDetailSections({})).toEqual([]);
    expect(ownerVisitorDetailSections({ entryPages: [], dwellBuckets: [] })).toEqual([]);
  });

  it('OwnerPowers page renders the detail sections and truncation honesty', () => {
    const page = read('pages/admin/owner/OwnerPowers.tsx');
    expect(page).toContain('ownerVisitorDetailSections');
    // dash0753: truncation honesty is the shared scanned/total note.
    expect(page).toContain('visitorTruncationNote');
  });
});
