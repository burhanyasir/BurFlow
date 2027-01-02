// Team4 2026-12-24 02:32 PKT — mouse-only dashboard rows class.
// ExecutiveDashboard (live signed-in home) passes navigate() onClick to
// every recommendation and onSourceClick to knowledge sources, but both
// sections rendered plain <div onClick>: no role, no tabIndex, no key
// handler — keyboard/SR owners could not reach /dashboard/knowledge,
// /dashboard/analytics etc. from these rows at all (WCAG 2.1.1, 4.1.2),
// while KPI cards (real <button>) and activity rows (role=button +
// keys) on the same page already worked. Recommendations also always
// showed cursor-pointer and silently ignored their href field.
// Fix: actionable row = real <button type="button"> (or <a href> when
// only href is given), non-actionable row stays a plain div with no
// pointer affordance, visible focus ring on both.
// Source evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const recs = read('src/components/dashboard/sections/DashboardRecommendationsSection.tsx');
const know = read('src/components/dashboard/sections/DashboardKnowledgeHealthSection.tsx');
const exec = read('src/pages/admin/dashboard/ExecutiveDashboard.tsx');

test('live surface: executive dashboard wires navigate() into both sections', () => {
  assert.match(exec, /<DashboardRecommendationsSection/);
  assert.match(exec, /onSourceClick=\{\(\) => navigate\('\/dashboard\/knowledge'\)\}/,
    'knowledge rows navigate on click in production');
  assert.match(exec, /onClick: \(\) => navigate\('\/dashboard\/(knowledge|analytics)'\)/,
    'recommendation rows navigate on click in production');
});

test('recommendations: actionable row is a real button/link, not a click div', () => {
  assert.doesNotMatch(recs, /<div\s+key=\{r\.id\}\s+onClick=\{r\.onClick\}/,
    'pre-fix: mouse-only div, unreachable by keyboard, no role/name for AT');
  assert.match(recs, /r\.onClick \? 'button' : r\.href \? 'a' : 'div'/,
    'onClick -> button, href-only -> link, neither -> plain div');
  assert.match(recs, /type: 'button' as const, onClick: r\.onClick/);
  assert.match(recs, /href: r\.href/, 'href field must not be silently ignored');
});

test('recommendations: no fake affordance, focus visible', () => {
  assert.doesNotMatch(recs, /'group flex items-center gap-3 rounded-xl border p-3 transition cursor-pointer'/,
    'pre-fix: cursor-pointer even when the row does nothing');
  assert.match(recs, /\(r\.onClick \|\| r\.href\) && 'cursor-pointer/,
    'pointer affordance only on actionable rows');
  assert.match(recs, /focus-visible:ring-2/, 'keyboard focus must be visible');
  assert.match(recs, /w-full/, 'button/link row keeps full-width layout');
  assert.match(recs, /text-start/, 'button/link row keeps start-aligned layout (RTL-safe)');
});

test('knowledge sources: actionable row is a real button, not a click div', () => {
  assert.doesNotMatch(know, /<div\s+key=\{`\$\{s\.name\}-\$\{i\}`\}\s+onClick=/,
    'pre-fix: mouse-only div, unreachable by keyboard, no role/name for AT');
  assert.match(know, /onSourceClick \? 'button' : 'div'/,
    'button only when a handler exists, plain div otherwise');
  assert.match(know, /type: 'button' as const, onClick: \(\) => onSourceClick\?\.\(s\)/);
  assert.match(know, /focus-visible:ring-2/, 'keyboard focus must be visible');
  assert.match(know, /w-full/, 'button row keeps full-width layout');
  assert.match(know, /text-start/, 'button row keeps start-aligned layout (RTL-safe)');
});
