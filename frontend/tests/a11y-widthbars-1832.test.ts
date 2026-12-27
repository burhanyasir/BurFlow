// Team4 2026-12-23 18:32 PKT — unnamed visual width-bars (16:32 residual).
// Adjacent-text audit of the ~13 bars: every LIVE one already sits next to
// its label + value as real text (shell usage "x / y conversations",
// sections label+value, Knowledge confidence %, scan-card readiness %),
// or is already a labelled role="img" (dash/charts HBar+UsageBar,
// Citation distribution). So the correct semantics is decorative
// (aria-hidden, value read from adjacent text / img label), NOT a second
// progressbar announcement. The real gaps: hand clamps were upper-only
// (negative/NaN/over-max width, NaN% img label), unknown values rendered
// a fake 0% fill under "unavailable / — / unlimited / Scan to see" text,
// and transitions ignored reduced-motion. Fix: width+hidden decided by
// progressAttrs(..., decorative) — one clamp; unknown => pct null =>
// no fill rendered. Unimported DashboardSidebar/LandingPageV2/
// ProductPreview bars left alone (not live surface, note in report).
// Source + core evidence only, no SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const core: any = await import(join(here, '..', 'src/hooks/progressCore.ts'));

const DECORATIVE = [
  'src/components/dash/shell.tsx',
  'src/components/dashboard/sections/DashboardAiHealthSection.tsx',
  'src/components/dashboard/sections/DashboardKnowledgeHealthSection.tsx',
  'src/components/dashboard/sections/DashboardUsageBillingSection.tsx',
  'src/components/landing/scan-card.tsx',
  'src/pages/admin/knowledge/KnowledgeDashboard.tsx',
  'src/pages/admin/citations/CitationDashboard.tsx',
];

test('core decorative: clamp both sides, NaN/unknown => pct null (no fake 0 fill)', () => {
  assert.equal(core.progressAttrs(150, 100, undefined, true).pct, 100);
  assert.equal(core.progressAttrs(-20, 100, undefined, true).pct, null, 'negative = unknown sentinel, no fill');
  assert.equal(core.progressAttrs(Number.NaN, 100, undefined, true).pct, null);
  assert.equal(core.progressAttrs(-1, 100, undefined, true).pct, null, 'unknown sentinel');
  assert.deepEqual(core.progressAttrs(40, 100, undefined, true).attrs, { 'aria-hidden': true });
  // exact raw-site shapes: HBar value>max, UsageBar negative used
  assert.equal(core.progressAttrs(120, 100, undefined, true).pct, 100);
  assert.equal(core.progressAttrs(-5, 100, undefined, true).pct, null);
});

test('live decorative bars: progressAttrs decorative + aria-hidden, no hand width clamp', () => {
  for (const rel of DECORATIVE) {
    const src = read(rel);
    assert.match(src, /progressAttrs\([^)]*true\)/, `${rel} must decide decorative bar via progressCore`);
    assert.doesNotMatch(src, /width: `\$\{Math\.min\(/, `${rel} hand upper-only width clamp remains`);
  }
  // unknown value => no fill (pct null guard), not fake 0%
  assert.match(read('src/components/dashboard/sections/DashboardKnowledgeHealthSection.tsx'), /coverageBar\.pct !== null/);
  assert.match(read('src/components/dashboard/sections/DashboardUsageBillingSection.tsx'), /usageBar\.pct !== null/);
  assert.match(read('src/components/landing/scan-card.tsx'), /readinessBar\.pct !== null/);
  assert.match(read('src/components/dash/shell.tsx'), /usageBar\.pct !== null/);
});

test('charts HBar/UsageBar keep labelled role=img, pct from core clamp, motion-safe', () => {
  const src = read('src/components/dash/charts.tsx');
  assert.match(src, /progressAttrs\(value, max, undefined, true\)/);
  assert.match(src, /progressAttrs\(used, total, undefined, true\)/);
  assert.doesNotMatch(src, /const pct = max > 0 \? Math\.round\(\(value \/ max\)/);
  assert.doesNotMatch(src, /const pct = total > 0 \? Math\.min/);
  assert.match(src, /role="img" aria-label=\{`\\u2068\$\{label\}\\u2069: \$\{display \?\? value\}`\}/, 'HBar label kept');
  assert.match(src, /aria-label=\{`\$\{label\}: \$\{pct\}% used`\}/, 'UsageBar label kept');
  assert.doesNotMatch(src, /transition-all duration-500/, 'reduced-motion: no unguarded transition in charts bars');
});
