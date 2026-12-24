// Team4 2026-12-24 06:32 PKT — name/focus audit of the remaining live
// ExecutiveDashboard sections (04:32 report's named next class):
// AiHealth / UsageBilling / ConversationChart. Only live caller is
// ExecutiveDashboard (grep-verified).
// 1) ConversationChart: aria-label on plain <div>s (container + each bar)
//    with no role is ignored by AT (WCAG 4.1.2) — the intended
//    "Mon: 12" names never exist; AT gets loose value/day text with no
//    chart context. Bar transition also ignores reduced-motion.
// 2) UsageBilling: "View billing" button has no type and NO
//    focus-visible ring (WCAG 2.4.7; "Upgrade plan" has one), neither
//    button is type="button", decorative lucide icons are not
//    aria-hidden, and near-limit state is colour-only (1.4.1).
// 3) AiHealth: score number is bare ("82", no unit/context; null is a
//    bare dash) and each sub-metric's success/warning/error state is
//    colour-only — same text, different meaning (1.4.1).
// Fix: chart = role="img" with a full per-day summary name, columns
// decorative-hidden; billing buttons typed + ring, icons hidden,
// near-limit in text; health score gets sr-only context/unit, metric
// state in sr-only text. Visual layout unchanged except the usage
// suffix. Source evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const chart = read('src/components/dashboard/sections/DashboardConversationChartSection.tsx');
const billing = read('src/components/dashboard/sections/DashboardUsageBillingSection.tsx');
const health = read('src/components/dashboard/sections/DashboardAiHealthSection.tsx');
const exec = read('src/pages/admin/dashboard/ExecutiveDashboard.tsx');

test('live surface: executive dashboard renders all three sections', () => {
  assert.match(exec, /<DashboardConversationChartSection/);
  assert.match(exec, /<DashboardAiHealthSection/);
  assert.match(exec, /<DashboardUsageBillingSection/);
  assert.match(exec, /onBilling=\{\(\) => navigate\('\/dashboard\/billing'\)\}/,
    'View billing is a real navigation control in production');
});

test('chart name exists: role=img with per-day summary, no inert aria-labels', () => {
  assert.match(chart, /role="img"/, 'aria-label needs a role to reach AT');
  assert.match(chart, /aria-label=\{summary\}/);
  assert.match(chart, /`Conversations per day: \$\{data\.map\(\(d, i\) => `\$\{days\[i\]\} \$\{d\.value\}`\)\.join\(', '\)\}`/,
    'summary carries every day + value');
  assert.doesNotMatch(chart, /aria-label=\{`\$\{days\[i\]\}: \$\{d\.value\}`\}/,
    'pre-fix: per-bar aria-label on plain div, ignored by AT');
  assert.doesNotMatch(chart, /aria-label="Conversations per day">/,
    'pre-fix: container aria-label on plain div, ignored by AT');
});

test('chart columns decorative-hidden under the img name, motion-safe bars', () => {
  assert.match(chart, /<div key=\{d\.date\} aria-hidden="true" className="flex flex-1/);
  assert.match(chart, /motion-safe:transition-all motion-safe:duration-500/);
  assert.doesNotMatch(chart, /className="w-full rounded-t-md transition-all duration-500"/,
    'pre-fix: bar animation ignores prefers-reduced-motion');
});

test('billing buttons typed, both with visible focus ring', () => {
  assert.match(billing, /<button type="button" onClick=\{onUpgrade\}/);
  assert.match(billing, /<button type="button" onClick=\{onBilling\} className="[^"]*focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/,
    'pre-fix: View billing keyboard focus invisible (2.4.7)');
});

test('billing decorative icons hidden, near-limit state in text not colour only', () => {
  assert.match(billing, /<Zap aria-hidden="true" className="mr-1 inline h-3 w-3" \/>/);
  assert.match(billing, /<BarChart3 aria-hidden="true"/);
  assert.match(billing, /<Zap aria-hidden="true" className="mx-auto/);
  assert.match(billing, /<CalendarDays aria-hidden="true"/);
  assert.match(billing, /usagePct >= 90 \? ' \\u00b7 near limit' : usagePct >= 75 \? ' \\u00b7 approaching limit' : ''/,
    'warning/destructive colour must have a text equivalent');
});

test('health score has sr-only context and unit; null is words, not a bare dash', () => {
  assert.match(health, /<span className="sr-only">AI health score: <\/span>/);
  assert.match(health, /score === null \? 'not measured yet' : score/);
  assert.match(health, /\{score !== null && <span className="sr-only"> out of 100<\/span>\}/);
});

test('health metric state is text, not colour only', () => {
  assert.match(health, /const variantSrText = \{ success: ' \(good\)', warning: ' \(warning\)', error: ' \(critical\)', default: '' \}/);
  assert.match(health, /<span className="sr-only">\{variantSrText\[m\.variant\]\}<\/span>/);
});

test('already-correct parts stay: decorative ring/bars hidden, honest nulls', () => {
  assert.match(health, /<svg aria-hidden/);
  assert.match(billing, /'Usage unavailable'/);
  assert.match(billing, /plan\.name \?\? 'Plan unavailable'/);
});
