// Team4 2026-12-27 06:32 PKT — bidi isolation for the two scan-card
// surfaces fe0553 deliberately left: the scanned URL line and the
// readiness-factor join. The URL is visitor-typed and may carry an
// Arabic host/path (https://مثال.com/منتجات/السلة): rendered as one
// plain string, the slashes between RTL runs join the RTL level and
// the segments visually swap, so the card shows a different URL than
// the one scanned. Same fix as fe0453 path chips: LTR container,
// each segment its own <bdi> (pathLabelSegments), segment order
// stays URL order, Arabic segments still read RTL internally.
// Readiness factors were join(' · ') into one plain string after an
// English lead-in: the ' · ' neutrals and the trailing +pts of each
// factor can join an RTL run (localized/Arabic factor text, or the
// whole line under an RTL page), reordering factor order visually.
// Each factor gets its own first-strong <bdi>, separators stay
// outside the isolates. No string content changes, no bidi marks in
// data, nothing new collected (URL/factors already displayed) —
// source evidence only, VM visual at ship gate still owed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathLabelSegments } from '../src/lib/visitor-labels-core.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const src = () => read('src/components/landing/scan-card.tsx');

test('core: a full Arabic URL segments in logical (URL) order', () => {
  const segs = pathLabelSegments('https://مثال.com/منتجات/السلة');
  assert.deepEqual(
    segs.filter((s) => !s.separator).map((s) => s.text),
    ['https:', 'مثال.com', 'منتجات', 'السلة'],
  );
  // Reassembled text is byte-identical: isolation is render-only.
  assert.equal(segs.map((s) => s.text).join(''), 'https://مثال.com/منتجات/السلة');
});

test('scan-card: URL line is an LTR run of per-segment bdi isolates', () => {
  const s = src();
  assert.match(s, /dir="ltr"[^>]*>\s*\{pathLabelSegments\(status === 'idle' \? 'https:\/\/yourcompany\.com\/' : url\)/,
    'URL line segments the displayed URL inside dir=ltr');
  assert.doesNotMatch(s, /\{status === 'idle' \? 'https:\/\/yourcompany\.com\/' : url\}/,
    'raw URL string remains');
});

test('scan-card: readiness factors are separate bdi isolates, not a join', () => {
  const s = src();
  assert.doesNotMatch(s, /readinessFactors\.join\(/, 'factor join remains');
  assert.match(s, /details\.readinessFactors\.map\(\(factor, i\) =>/,
    'factors rendered per-item');
  assert.match(s, /<bdi>\{factor\}<\/bdi>/, 'each factor isolated first-strong');
  assert.match(s, /Scored only from evidence found:/, 'lead-in unchanged');
});

test('scan-card: no forced LTR on factor prose, no bidi marks injected', () => {
  const s = src();
  assert.doesNotMatch(s, /<bdi dir=/, 'bdi never forced direction');
  assert.doesNotMatch(s, /\\u2066|\\u2067|\\u2068|\\u2069|\\u200e|\\u200f/,
    'no LRM/RLM/isolate marks in source strings');
});
