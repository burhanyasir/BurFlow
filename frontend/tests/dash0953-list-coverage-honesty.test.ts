// Run: node --test tests/dash0953-list-coverage-honesty.test.ts   (from frontend/)
//
// dash0953 — entry/exit/journey (and most-viewed) presentation cuts.
// The API ships top-10 entry/exit/most-viewed and top-8 journeys;
// the panel then slices again (5, compact 3; journeys 4/3) under
// headings that read as the complete list ("First page they landed
// on", "Last page before leaving", "Common journeys"). Sources
// already disclose "top N of M"; these lists silently cut. The
// coverage note must name top N of M when the API ships the total,
// stay honest ("at least") on a legacy payload without one, and
// stay silent when nothing was cut. Same class on the platform
// owner visitor sections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visitorListCoverageNote } from '../src/lib/visitor-insights-core.ts';
import { ownerVisitorDetailSections } from '../src/lib/owner-powers-core.ts';

test('exact total: note names top N of M', () => {
  assert.equal(
    visitorListCoverageNote(5, 10, 12, 'entry pages'),
    'Showing the top 5 of 12 entry pages.',
  );
  assert.equal(
    visitorListCoverageNote(3, 8, 1234, 'journeys'),
    'Showing the top 3 of 1,234 journeys.',
  );
});

test('legacy payload without total: at-least, never an invented exact M', () => {
  assert.equal(
    visitorListCoverageNote(5, 10, undefined, 'exit pages'),
    'Showing the top 5 of at least 10 exit pages.',
  );
  assert.equal(
    visitorListCoverageNote(3, 8, null, 'journeys'),
    'Showing the top 3 of at least 8 journeys.',
  );
});

test('nothing cut: silent (complete list, empty list, bad numbers)', () => {
  assert.equal(visitorListCoverageNote(5, 5, 5, 'entry pages'), null);
  assert.equal(visitorListCoverageNote(3, 3, 3, 'journeys'), null);
  assert.equal(visitorListCoverageNote(0, 0, 0, 'entry pages'), null);
  assert.equal(visitorListCoverageNote(5, 5, undefined, 'entry pages'), null);
  // A total below what shipped is corrupt, not a licence to print it.
  assert.equal(
    visitorListCoverageNote(5, 10, 4, 'entry pages'),
    'Showing the top 5 of at least 10 entry pages.',
  );
});

test('owner detail sections carry the coverage note per cut list', () => {
  const pages = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ path: `/topic-${i}`, sessions: n - i }));
  const sections = ownerVisitorDetailSections({
    entryPages: pages(10),
    entryPagesTotal: 12,
    exitPages: pages(10),
    exitPagesTotal: 12,
    topJourneys: Array.from({ length: 8 }, (_, i) => ({
      journey: `/topic-${i} → /about`,
      sessions: 8 - i,
    })),
    topJourneysTotal: 11,
    dwellBuckets: [{ bucket: '10_30s', exits: 4, sharePct: 100 }],
  });
  const byTitle = Object.fromEntries(sections.map((s) => [s.title, s]));
  assert.equal(byTitle['First page they landed on'].note, 'Showing the top 5 of 12 entry pages.');
  assert.equal(byTitle['Last page before leaving'].note, 'Showing the top 5 of 12 exit pages.');
  assert.equal(byTitle['Common journeys'].note, 'Showing the top 4 of 11 journeys.');
  assert.equal(byTitle['How long they stayed on a page'].note ?? null, null);
});

test('owner sections stay silent when lists are complete', () => {
  const sections = ownerVisitorDetailSections({
    entryPages: [{ path: '/', sessions: 3 }],
    entryPagesTotal: 1,
    exitPages: [{ path: '/', sessions: 3 }],
    exitPagesTotal: 1,
    topJourneys: [{ journey: '/', sessions: 3 }],
    topJourneysTotal: 1,
  });
  for (const s of sections) assert.equal(s.note ?? null, null, s.title);
});

test('tenant panel + owner page render a note under every cut list', () => {
  const panel = readFileSync(
    new URL('../src/components/dash/VisitorInsights.tsx', import.meta.url),
    'utf8',
  );
  for (const noun of ['entry pages', 'most-viewed pages', 'exit pages', 'journeys']) {
    assert.ok(panel.includes(`'${noun}'`), `VisitorInsights coverage note for ${noun}`);
  }
  assert.ok(panel.includes('entryPagesTotal'), 'panel reads shipped entry total');
  assert.ok(panel.includes('exitPagesTotal'), 'panel reads shipped exit total');
  assert.ok(panel.includes('topJourneysTotal'), 'panel reads shipped journey total');
  assert.ok(panel.includes('topPathsTotal'), 'panel reads shipped most-viewed total');

  const owner = readFileSync(
    new URL('../src/pages/admin/owner/OwnerPowers.tsx', import.meta.url),
    'utf8',
  );
  assert.ok(owner.includes('section.note'), 'owner page renders section coverage note');
});
