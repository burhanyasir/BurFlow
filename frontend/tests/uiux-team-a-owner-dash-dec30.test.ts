// UI/UX Team A 2026-12-30 — owner dashboard audit fixes.
// 1) Visitor behaviour is the MAIN product, but Home/Executive/Results
//    all rendered chat KPI cards first and buried the visitor panel
//    below them (Results even commented "Visitors first" while it
//    was not). Visitor panel must precede the KPI grid on all three.
// 2) Clickable BigNumber/StatCard set aria-label to the label only,
//    so a screen reader announced "Chats this week, button" and
//    never the number — the one thing the card exists to say.
// 3) HBar value column was fixed w-14: "1,234 · 56%" wrapped/clipped
//    on mobile; label must shrink instead of the number.
// 4) VisitorInsights loading skeleton had aria-label on a role-less
//    div (ignored by AT) and its error panel had no alert role;
//    order-feed <summary> and inline Settings button had no visible
//    focus ring and sub-44px targets.
// 5) DashButton size=sm was min-h-9 (36px) — under the 44px owner
//    touch target used everywhere else in the shell.
// 6) StatCard hint/help used muted-foreground at /80 and /70 opacity
//    for 11-12px text — below AA contrast on surface.
// Per-type gating guard: store rows stay gated by shouldShowStoreRows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const home = read('src/pages/admin/dashboard/DashboardPage.tsx');
const exec = read('src/pages/admin/dashboard/ExecutiveDashboard.tsx');
const results = read('src/pages/admin/analytics/AnalyticsDashboard.tsx');
const charts = read('src/components/dash/charts.tsx');
const ui = read('src/components/dash/ui.tsx');
const visitor = read('src/components/dash/VisitorInsights.tsx');

test('visitor behaviour is a first-row panel on Home; visitor panel precedes KPI cards on Executive and Results', () => {
  const centre = readFileSync(new URL('../src/components/dash/CommandCentre.tsx', import.meta.url), 'utf8');
  assert.ok(home.indexOf('<CommandCentre') !== -1, 'Home renders the Command centre');
  assert.ok(centre.indexOf('title="Visitor behaviour"') < centre.indexOf('title={recentTitle}'),
    'visitor behaviour panel precedes recent outcomes on Home');
  assert.ok(exec.indexOf('<VisitorInsights key={visitorRefresh} kind={kind} compact />\n            </DashboardSection>\n\n            {/* Section 1') !== -1
    || exec.lastIndexOf('<VisitorInsights') < exec.indexOf('{kpiMetrics.map'),
    'Executive: visitors before KPI section');
  assert.ok(results.indexOf('<VisitorInsights') < results.indexOf('label="Chats"'),
    'Results: visitors before the four numbers');
});

test('clickable number cards announce label AND value', () => {
  assert.match(charts, /<StatCard label=\{label\} value=\{value\} onClick=\{onClick\}>/, 'BigNumber delegates to StatCard, whose name carries the value');
  assert.match(ui, /aria-label=\{ariaLabel \|\| `\$\{label\}: \$\{value\}`\}/, 'StatCard name carries the value');
});

test('HBar number never clips: label shrinks, value is nowrap auto-width', () => {
  assert.doesNotMatch(charts, /w-14 shrink-0 text-right/, 'fixed 56px value column removed');
  assert.match(charts, /min-w-14 shrink-0 whitespace-nowrap text-right/);
  assert.match(charts, /min-w-0 flex-1 truncate text-sm sm:w-44 sm:flex-none/);
});

test('visitor loading/error are announced; disclosure targets are focusable 44px', () => {
  assert.match(visitor, /role="status" aria-busy="true" aria-label="Loading visitor activity"/);
  assert.match(visitor, /role="alert"/, 'load failure is an alert, not silent text');
  assert.doesNotMatch(visitor, /className="cursor-pointer text-sm font-bold"/,
    'bare summary without focus ring / target height');
  assert.match(visitor, /min-h-11[^"]*focus-visible:ring-2/);
});

test('small DashButton is a 44px touch target', () => {
  assert.doesNotMatch(ui, /min-h-9 gap-1\.5/, '36px small button removed');
  assert.match(ui, /min-h-11 gap-1\.5 px-3\.5/);
});

test('StatCard hint/help text is full-strength muted (AA), not faded', () => {
  assert.doesNotMatch(ui, /text-muted-foreground\/(70|80)/);
});

test('guard: per-type store rows remain gated in the visitor panel', () => {
  assert.match(visitor, /shouldShowStoreRows\(kind, visitorStoreEventTotal\(v\)\)/);
  assert.match(visitor, /visitorFunnelRows\(v, kind\)/);
});
