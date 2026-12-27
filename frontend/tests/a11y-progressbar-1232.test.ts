// Team4 2026-12-23 12:32 PKT — progressbar semantics on dashboard surfaces.
// ui/Progress is used in onboarding (Step3Knowledge crawl/upload,
// Step7Verify) with value={-1} for indeterminate work, but it rendered
// aria-valuenow={-1} (below aria-valuemin=0: invalid, SR may announce
// "-1%" or nothing), an empty 0% bar (looks stuck), showLabel "0%", and
// NO accessible name at all (no label prop existed). value>max / NaN were
// passed through unclamped. Same class elsewhere: BrandIntelligenceCard
// confidence bar and landing scan-card bar had no aria-label and unclamped
// values; Insights UsageBar clamped only the top (negative pct -> negative
// aria-valuenow/width). Step7Verify nests Progress inside a <Button>:
// button children are presentational, so a progressbar role there is
// ignored/confusing — that instance must be decorative (button text
// "Checking…" already says it). Fix: progressCore decides attrs
// (indeterminate omits aria-valuenow per ARIA, clamped determinate value,
// aria-valuetext %, never-unnamed label, decorative = aria-hidden),
// Progress + callers wire it, other bars named/clamped.
// Source + core evidence only — no SR claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const corePath = join(here, '..', 'src/hooks/progressCore.ts');
const core: any = existsSync(corePath) ? await import(corePath) : {};

test('indeterminate: value<0 / non-finite omits aria-valuenow, never -1', () => {
  assert.equal(typeof core.progressAttrs, 'function', 'core must decide progress attrs (pre-fix: none)');
  for (const v of [-1, -50, NaN, Infinity, -Infinity]) {
    const p = core.progressAttrs(v, 100, 'Scanning pages');
    assert.equal(p.indeterminate, true, `value=${v} is indeterminate`);
    assert.equal(p.attrs['aria-valuenow'], undefined, 'indeterminate must omit aria-valuenow');
    assert.equal(p.attrs['aria-valuetext'], undefined);
    assert.equal(p.pct, null, 'no fake 0% for indeterminate');
    assert.equal(p.attrs.role, 'progressbar');
    assert.equal(p.attrs['aria-label'], 'Scanning pages');
  }
});

test('determinate: clamped to 0..max, valuetext is the percent', () => {
  const over = core.progressAttrs(140, 100, 'Uploading a.pdf');
  assert.equal(over.indeterminate, false);
  assert.equal(over.attrs['aria-valuenow'], 100, 'value>max clamps, not 140');
  assert.equal(over.pct, 100);
  const half = core.progressAttrs(1, 4, 'Pages read');
  assert.equal(half.attrs['aria-valuenow'], 1);
  assert.equal(half.attrs['aria-valuemax'], 4);
  assert.equal(half.attrs['aria-valuetext'], '25%');
  assert.equal(half.pct, 25);
  const zero = core.progressAttrs(0, 100, 'Uploading');
  assert.equal(zero.indeterminate, false, '0 is determinate, not indeterminate');
  assert.equal(zero.attrs['aria-valuenow'], 0);
  // Broken max must not produce NaN/divide-by-zero attrs.
  for (const m of [0, -5, NaN]) {
    const p = core.progressAttrs(50, m, 'X');
    assert.equal(p.attrs['aria-valuemax'], 100, `max=${m} falls back to 100`);
    assert.ok(Number.isFinite(p.pct));
  }
});

test('never unnamed; decorative instance is aria-hidden with no role', () => {
  for (const label of [undefined, '', '   ']) {
    assert.equal(core.progressAttrs(10, 100, label).attrs['aria-label'], 'Progress');
  }
  const d = core.progressAttrs(-1, 100, 'Checking', true);
  assert.equal(d.attrs['aria-hidden'], true);
  assert.equal(d.attrs.role, undefined, 'inside a button the role is presentational noise');
  assert.equal(d.attrs['aria-label'], undefined);
});

test('wiring: Progress uses core, callers label, other dashboard bars named/clamped', () => {
  const progress = read('src/components/ui/Progress.tsx');
  assert.match(progress, /progressAttrs/, 'Progress must use progressCore');
  assert.match(progress, /label\?: string/, 'Progress gains a label prop');
  assert.match(progress, /decorative\?: boolean/, 'Progress gains decorative for in-button use');
  assert.doesNotMatch(progress, /aria-valuenow=\{value\}/, 'raw value must never reach aria-valuenow');
  assert.match(progress, /motion-safe:/, 'bar motion must respect prefers-reduced-motion');

  const step3 = read('src/pages/admin/onboarding/steps/Step3Knowledge.tsx');
  assert.match(step3, /<Progress value=\{-1\} size="sm" label="[^"]*[Ss]canning/, 'crawl bar labelled');
  assert.match(step3, /<Progress value=\{f\.progress\} size="sm" label=\{`Uploading \\u2068\$\{f\.name\}\\u2069`\}/, 'per-file upload bar names the file');
  assert.match(step3, /<Progress value=\{-1\} size="sm" label="Uploading documents" \/>/, 'overall upload bar labelled');

  const step7 = read('src/pages/admin/onboarding/steps/Step7Verify.tsx');
  assert.match(step7, /<Progress value=\{-1\} size="sm" className="w-5" decorative \/>/, 'in-button bar decorative; "Checking…" text carries it');

  // 16:32 follow-up: these three hand-written bars moved onto progressCore
  // too (a11y-progresscore-1632) — same intent, core decides name/clamp.
  const brand = read('src/components/dashboard/knowledge/BrandIntelligenceCard.tsx');
  assert.match(brand, /progressAttrs\(confidence, 100, 'Brand confidence'\)/, 'confidence bar named via core');

  const scan = read('src/components/landing/scan-card.tsx');
  assert.match(scan, /progressAttrs\(Math\.round\(progress\), 100, 'Website scan progress'\)/, 'landing scan bar named via core');

  const insights = read('src/pages/admin/insights/InsightsDashboard.tsx');
  assert.match(insights, /progressAttrs\(Math\.round\(pct\), 100, 'Monthly conversation usage'\)/, 'UsageBar clamped via core, negative pct included');
});
