// Team4 2026-12-24 04:32 PKT — accessible-name + focus class after
// clickable-rows fix (59a57378), same live surface (ExecutiveDashboard).
// 1) KPI cards are real <button>s but aria-label={m.label} replaces the
//    content, so AT hears only "Conversations" — the value (and trend
//    direction, shown only by icon shape/colour) never reaches the
//    accessible name (WCAG 4.1.2 name/role/value, 1.4.1 use of colour).
//    <p> inside <button> is also invalid HTML.
// 2) Activity rows are role=button divs with keys but NO focus-visible
//    ring (WCAG 2.4.7), their href field is silently ignored, the
//    status dot/icon is not decorative-hidden, "View all" has no
//    type/focus ring, and the timeline section always passes an onClick
//    wrapper — rows stay focusable/clickable even when the caller gave
//    no onSessionClick (inert focusable control).
// Fix: KPI name = "label: value" (+ trend direction/value when present),
// spans instead of p in button; activity row = real button/link/plain
// div like recommendations, focus ring, decorative dot/icon hidden,
// timeline only wires onClick when a handler exists.
// Source evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const kpi = read('src/components/dashboard/sections/DashboardKpiSection.tsx');
const panel = read('src/components/dashboard/DashboardActivityPanel.tsx');
const timeline = read('src/components/dashboard/sections/DashboardActivityTimelineSection.tsx');
const exec = read('src/pages/admin/dashboard/ExecutiveDashboard.tsx');

test('live surface: executive dashboard wires KPI onClick + session click', () => {
  assert.match(exec, /\{kpiMetrics\.map\(\(m\) => \(\s*<StatCard key=\{m\.id\} icon=\{m\.icon\} label=\{m\.label\} value=\{String\(m\.value\)\} onClick=\{m\.onClick\} \/>/);
  assert.match(exec, /label: 'Chats', value: totalSessions\.toLocaleString\(\), onClick:/,
    'KPI cards navigate on click in production');
  assert.match(exec, /onSessionClick=\{\(id\) => navigate\(`\/dashboard\/conversations\/\$\{id\}`\)\}/,
    'activity rows navigate on click in production');
});

test('KPI button accessible name carries label AND value, not label alone', () => {
  assert.doesNotMatch(kpi, /'aria-label': m\.label \}/,
    'pre-fix: aria-label overrides content, value lost to AT');
  assert.match(kpi, /'aria-label': `\$\{m\.label\}: \$\{m\.value\}/,
    'name must include the metric value');
});

test('KPI trend direction is in the name, trend icon decorative', () => {
  assert.match(kpi, /m\.trend \? `, trend \$\{m\.trend\.direction\} \$\{m\.trend\.value\}%`/,
    'direction shown only by icon/colour must reach AT as text');
  assert.match(kpi, /<TrendIcon className="h-3 w-3" aria-hidden="true" \/>/);
});

test('KPI button contains no <p> (invalid inside button)', () => {
  assert.doesNotMatch(kpi, /<p className="mt-3 text-2xl/,
    'pre-fix: p inside button, same defect fixed in recommendation rows');
  assert.match(kpi, /<span className="mt-3 block text-2xl/);
  assert.match(kpi, /<span className="mt-0\.5 block text-xs/);
});

test('activity row is a real button/link, not a role=button div', () => {
  assert.doesNotMatch(panel, /role=\{item\.onClick \? 'button' : undefined\}/,
    'pre-fix: div impersonating a button');
  assert.doesNotMatch(panel, /tabIndex=\{item\.onClick \? 0 : undefined\}/);
  assert.match(panel, /item\.onClick \? 'button' : item\.href \? 'a' : 'div'/,
    'onClick -> button, href-only -> link, neither -> plain div');
  assert.match(panel, /href: item\.href/, 'href field must not be silently ignored');
  assert.match(panel, /type: 'button' as const, onClick: item\.onClick/);
});

test('activity row focus visible, no fake affordance, dot decorative', () => {
  assert.match(panel, /focus-visible:ring-2/, 'keyboard focus must be visible (was missing)');
  assert.match(panel, /\(item\.onClick \|\| item\.href\) && 'cursor-pointer/,
    'pointer affordance only on actionable rows');
  assert.match(panel, /w-full/, 'button/link row keeps full-width layout');
  assert.match(panel, /text-start/, 'button/link row keeps start-aligned layout (RTL-safe)');
  assert.match(panel, /dotColors\[item\.variant \|\| 'default'\]\)\} aria-hidden="true" \/>/,
    'status dot is decorative; title/description text already adjacent');
});

test('View all is a typed button with focus ring', () => {
  assert.doesNotMatch(panel, /<button onClick=\{onViewAll\}/,
    'pre-fix: implicit submit type, no focus ring');
  assert.match(panel, /<button type="button" onClick=\{onViewAll\} className="[^"]*focus-visible:ring-2/);
});

test('timeline does not fabricate an onClick when no handler given', () => {
  assert.doesNotMatch(timeline, /onClick: \(\) => onSessionClick\?\.\(s\.sessionId\),/,
    'pre-fix: rows focusable/clickable even when inert');
  assert.match(timeline, /onClick: onSessionClick \? \(\) => onSessionClick\(s\.sessionId\) : undefined,/);
});
