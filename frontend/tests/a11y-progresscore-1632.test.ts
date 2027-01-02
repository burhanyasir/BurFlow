// Team4 2026-12-23 16:32 PKT — remaining raw progressbars onto progressCore.
// Audit (base 14a3a7c): 10 hand-written role="progressbar" instances in 9
// files outside ui/Progress. Brand/scan-card/Insights clamped by hand;
// Billing/Settings (usagePct min-only), Onboarding (step ratio raw),
// ScanProgress/Knowledge (pages ratio min-only) and ConversationDetail
// (score*10, width clamped but aria-valuenow not) let negative/NaN/over-max
// values reach AT — aria-valuenow outside [valuemin, valuemax] or NaN.
// Fix: every instance decides attrs+width through progressAttrs (one clamp,
// indeterminate omits valuenow); Billing keeps its "X of Y conversations"
// valuetext via a core override. Source + core evidence only, no SR claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const core: any = await import(join(here, '..', 'src/hooks/progressCore.ts'));

const MIGRATED = [
  'src/components/landing/scan-card.tsx',
  'src/pages/admin/billing/BillingDashboard.tsx',
  'src/pages/admin/conversations/ConversationDetailPage.tsx',
  'src/pages/admin/insights/InsightsDashboard.tsx',
  'src/pages/admin/knowledge/KnowledgeDashboard.tsx',
  'src/pages/admin/onboarding/OnboardingPage.tsx',
  // SettingsPage dropped 2027-01-02: its duplicate plan/usage bars
  // were removed in the billing dedupe (billing page above is the
  // one usage surface, still pinned); settings renders no bar.
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

test('no hand-written role="progressbar" left in src; all migrated files use progressAttrs', () => {
  const srcDir = join(here, '..', 'src');
  const raw = walk(srcDir).filter((p) => /role="progressbar"/.test(readFileSync(p, 'utf8')));
  assert.deepEqual(raw, [], `raw progressbars remain: ${raw.join(', ')}`);
  assert.doesNotMatch(read('src/pages/admin/settings/SettingsPage.tsx'),
    /aria-valuenow=|role="progressbar"/, 'settings must not hand-write a bar');
  for (const rel of MIGRATED) {
    assert.match(read(rel), /progressAttrs\(/, `${rel} must decide via progressCore`);
    assert.doesNotMatch(read(rel), /aria-valuenow=/, `${rel} must not hand-write aria-valuenow`);
  }
});

test('core: custom valuetext override (Billing "X of Y"), indeterminate ignores it', () => {
  const p = core.progressAttrs(30, 100, 'Conversations used this month', false, '30 of 100 conversations used');
  assert.equal(p.attrs['aria-valuetext'], '30 of 100 conversations used');
  assert.equal(p.attrs['aria-valuenow'], 30);
  const ind = core.progressAttrs(-1, 100, 'Crawl in progress', false, 'should not appear');
  assert.equal(ind.attrs['aria-valuenow'], undefined);
  assert.equal(ind.attrs['aria-valuetext'], undefined, 'indeterminate has no valuetext');
  const blank = core.progressAttrs(30, 100, 'Conversations used', false, '   ');
  assert.equal(blank.attrs['aria-valuetext'], '30%', 'blank override falls back to percent');
});

test('core: out-of-range inputs from the raw sites can never reach AT', () => {
  // Conversation score 12/10, Billing negative usage, Onboarding step past end,
  // scan ratio NaN — the exact shapes the hand-written bars passed through.
  assert.equal(core.progressAttrs(Math.round(12 * 10), 100, 'Conversation quality score').attrs['aria-valuenow'], 100);
  assert.equal(core.progressAttrs(-5, 100, 'Conversations used').indeterminate, true);
  assert.equal(core.progressAttrs(140, 100, 'Onboarding progress').pct, 100);
  assert.equal(core.progressAttrs(NaN, 100, 'Pages read').attrs['aria-valuenow'], undefined);
});
