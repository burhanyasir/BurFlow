// Team4 2026-12-27 04:53 PKT — bidi isolation for RTL/Arabic path
// labels in dashboard VisitorInsights bars + same-class owner
// surfaces. Stored Arabic slugs are readable text now (sup0432), but
// rendering was not: HBar put the label in a plain span, so in the
// LTR dashboard a multi-segment Arabic path (/منتجات/السلة) has its
// segments visually swapped (the slash between two RTL runs joins
// the RTL level and the whole run reverses), and an Arabic→Arabic
// journey (/السلة → /الدفع) shows its legs in reverse order with
// the arrow still pointing right. dir="ltr" alone does not fix
// that — neutrals between two RTL runs still resolve RTL. Each
// path segment / journey leg must be its own <bdi> isolate inside
// an LTR container so segment order stays URL order while each
// Arabic segment reads RTL internally. Prose labels (funnel,
// source, topic) get a plain <bdi> (first-strong direction), never
// forced LTR. Source + core evidence only, no visual claim — VM
// visual at ship gate still owed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as labels from '../src/lib/visitor-labels-core.ts';
import { ownerVisitorDetailSections } from '../src/lib/owner-powers-core.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

test('core: path label splits into segments with separators kept, in logical order', () => {
  const seg = (labels as any).pathLabelSegments;
  assert.equal(typeof seg, 'function', 'pathLabelSegments helper exists');
  assert.deepEqual(seg('/منتجات/السلة'), [
    { text: '/', separator: true },
    { text: 'منتجات', separator: false },
    { text: '/', separator: true },
    { text: 'السلة', separator: false },
  ]);
  assert.deepEqual(seg('/السلة → /الدفع'), [
    { text: '/', separator: true },
    { text: 'السلة', separator: false },
    { text: ' → ', separator: true },
    { text: '/', separator: true },
    { text: 'الدفع', separator: false },
  ]);
  // Mixed journey: home leg is prose, stays one segment.
  assert.deepEqual(seg('Home page → /cart'), [
    { text: 'Home page', separator: false },
    { text: ' → ', separator: true },
    { text: '/', separator: true },
    { text: 'cart', separator: false },
  ]);
  // English path + trailing slash + empty: nothing invented or lost.
  assert.deepEqual(seg('/products/vest/').map((t: any) => t.text).join(''), '/products/vest/');
  assert.deepEqual(seg(''), []);
  assert.deepEqual(seg('Home page'), [{ text: 'Home page', separator: false }]);
  // Round-trip: joining tokens reproduces the label exactly (aria/
  // title text unchanged, no bidi control marks injected).
  for (const s of ['/منتجات/كلب-2', '/a → /ب → /c', '/']) {
    assert.equal(seg(s).map((t: any) => t.text).join(''), s);
    assert.doesNotMatch(s, /[\u200e\u200f\u2066-\u2069]/);
  }
});

test('charts HBar: prose label in <bdi>, path label LTR container + per-segment <bdi>', () => {
  const src = read('src/components/dash/charts.tsx');
  assert.match(src, /pathLabel/, 'HBar takes a pathLabel flag');
  assert.match(src, /pathLabelSegments\(label\)/, 'path rendering uses the segment helper');
  assert.match(src, /<bdi/, 'segments/prose wrapped in bdi isolates');
  assert.match(src, /dir=\{pathLabel \? 'ltr' : undefined\}/, 'path container pinned LTR (URL order), prose not forced');
  // The old plain-span label is gone.
  assert.doesNotMatch(src, /title=\{label\}>\{label\}<\/span>/, 'plain unisolated label span remains');
  // Accessible name: label FSI/PDI-isolated (fe1353), value outside.
  assert.match(src, /aria-label=\{`\\u2068\$\{label\}\\u2069: \$\{display \?\? value\}`\}/);
});

test('VisitorInsights: entry/top/exit/journey bars are path labels, prose bars are not', () => {
  const src = read('src/components/dash/VisitorInsights.tsx');
  assert.match(src, /pathLabels/, 'Bars forwards a pathLabels flag');
  for (const section of ['entry', 'top', 'exit', 'journeys']) {
    assert.match(
      src,
      new RegExp(`<Bars rows=\\{${section}\\}[^>]*pathLabels`),
      `${section} section must render as path labels`,
    );
  }
  for (const section of ['sources', 'dwell']) {
    assert.doesNotMatch(
      src,
      new RegExp(`<Bars rows=\\{${section}\\}[^>]*pathLabels`),
      `${section} is prose, must not be forced LTR`,
    );
  }
});

test('owner surfaces: OwnerPowers top paths + entry/exit/journey sections are path labels, dwell is not', () => {
  const sections = ownerVisitorDetailSections({
    entryPages: [{ path: '/منتجات', sessions: 3 }],
    dwellBuckets: [{ bucket: '10-30s', exits: 2, sharePct: 50 }],
    exitPages: [{ path: '/السلة', sessions: 1 }],
    topJourneys: [{ journey: '/ → /السلة', sessions: 1 }],
  });
  const byTitle = Object.fromEntries(sections.map((s: any) => [s.title, s]));
  assert.equal(byTitle['First page they landed on'].path, true);
  assert.equal(byTitle['Last page before leaving'].path, true);
  assert.equal(byTitle['Common journeys'].path, true);
  assert.ok(!byTitle['How long they stayed on a page'].path, 'dwell prose not marked path');

  const src = read('src/pages/admin/owner/OwnerPowers.tsx');
  assert.match(src, /ownerVisitorTopPathRows\(visitors\)\.map[\s\S]{0,300}pathLabel/, 'top paths render as path labels');
  assert.match(src, /pathLabel=\{section\.path\}/, 'detail sections forward their path flag');
});

test('scan-card policy path: same segmented isolation, parentheses stay outside', () => {
  const src = read('src/components/landing/scan-card.tsx');
  assert.match(src, /pathLabelSegments\(pol\.path\)/, 'policy path segmented like dashboard paths');
  assert.doesNotMatch(src, /> \(\{pol\.path\}\)</, 'raw parenthesised path remains');
});
