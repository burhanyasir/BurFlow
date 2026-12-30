// Run: node --test tests/dash0853-dec29-coverage-total-floor.test.ts (from frontend/)
//
// dash0853-dec29 — visitor list coverage totals are scan-bounded
// floors, not exact distinct totals, when the underlying scan was
// truncated. entryPagesTotal / exitPagesTotal / topJourneysTotal
// count distinct pages/journeys among the newest scanned complete
// sessions only (journeysTruncated), and topPathsTotal counts
// distinct merged pages among the 1,000 most-viewed raw groups
// only (topPathsTruncated) — older activity can hold entry/exit
// pages, journeys and merged pages the totals never saw. The
// coverage note still claimed an exact "top N of M", and stayed
// silent entirely when shown == M even though the truncated scan
// could not prove the list complete. The separate truncation note
// says counts may be lower; it does not turn an exact M into a
// floor. Truncated lists must read "at least M" (and never go
// silent on shown == M); untruncated lists keep the exact note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visitorListCoverageNote } from '../src/lib/visitor-insights-core.ts';
import {
  ownerVisitorDetailSections,
  ownerVisitorTopPathNote,
} from '../src/lib/owner-powers-core.ts';

test('truncated scan: shipped total is a floor, never an exact M', () => {
  assert.equal(
    visitorListCoverageNote(5, 10, 12, 'entry pages', true),
    'Showing the top 5 of at least 12 entry pages.',
  );
  assert.equal(
    visitorListCoverageNote(3, 8, 11, 'journeys', true),
    'Showing the top 3 of at least 11 journeys.',
  );
});

test('truncated scan: shown == total is not proof the list is complete', () => {
  assert.equal(
    visitorListCoverageNote(5, 5, 5, 'exit pages', true),
    'Showing the top 5 of at least 5 exit pages.',
  );
  // Legacy/corrupt total under truncation: floor is what shipped.
  assert.equal(
    visitorListCoverageNote(5, 5, undefined, 'most-viewed pages', true),
    'Showing the top 5 of at least 5 most-viewed pages.',
  );
  assert.equal(
    visitorListCoverageNote(5, 10, 4, 'entry pages', true),
    'Showing the top 5 of at least 10 entry pages.',
  );
});

test('untruncated scan keeps the exact note and the silent complete list', () => {
  assert.equal(
    visitorListCoverageNote(5, 10, 12, 'entry pages', false),
    'Showing the top 5 of 12 entry pages.',
  );
  assert.equal(visitorListCoverageNote(5, 5, 5, 'entry pages', false), null);
  assert.equal(visitorListCoverageNote(0, 0, 0, 'entry pages', true), null);
});

test('owner sections pass the truncation flags through', () => {
  const pages = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ path: `/topic-${i}`, sessions: n - i }));
  const sections = ownerVisitorDetailSections({
    entryPages: pages(10),
    entryPagesTotal: 12,
    exitPages: pages(5),
    exitPagesTotal: 5,
    topJourneys: Array.from({ length: 8 }, (_, i) => ({
      journey: `/topic-${i} → /about`,
      sessions: 8 - i,
    })),
    topJourneysTotal: 11,
    journeysTruncated: true,
    dwellBuckets: [{ bucket: '10-30s', exits: 4, sharePct: 100 }],
  });
  const byTitle = Object.fromEntries(sections.map((s) => [s.title, s]));
  assert.equal(byTitle['First page they landed on'].note, 'Showing the top 5 of at least 12 entry pages.');
  assert.equal(byTitle['Last page before leaving'].note, 'Showing the top 5 of at least 5 exit pages.');
  assert.equal(byTitle['Common journeys'].note, 'Showing the top 4 of at least 11 journeys.');
  assert.equal(byTitle['How long they stayed on a page'].note ?? null, null);

  assert.equal(
    ownerVisitorTopPathNote({
      topPaths: pages(10).map((p) => ({ ...p, views: p.sessions })),
      topPathsTotal: 12,
      topPathsTruncated: true,
    }),
    'Showing the top 5 of at least 12 most-viewed pages.',
  );
  // Untruncated owner payloads are unchanged.
  assert.equal(
    ownerVisitorTopPathNote({
      topPaths: pages(10).map((p) => ({ ...p, views: p.sessions })),
      topPathsTotal: 12,
    }),
    'Showing the top 5 of 12 most-viewed pages.',
  );
});

test('tenant panel passes its truncation flags to every visitor list note', () => {
  const panel = readFileSync(
    new URL('../src/components/dash/VisitorInsights.tsx', import.meta.url),
    'utf8',
  );
  assert.match(panel, /'entry pages', v\.journeysTruncated\)/);
  assert.match(panel, /'most-viewed pages', v\.topPathsTruncated\)/);
  assert.match(panel, /'exit pages', v\.journeysTruncated\)/);
  assert.match(panel, /'journeys', v\.journeysTruncated\)/);
});
