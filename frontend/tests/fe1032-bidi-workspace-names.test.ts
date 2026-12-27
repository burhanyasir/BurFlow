// Team FE 2026-12-27 10:32 PKT — remaining workspace/tenant-name
// plain-text joins (integrate-0953 next list: "statusSentence/notice
// workspace names"). fe0953 isolated confirm/toast-label/title-prop
// names, but the same owner-typed workspace name still joined fixed
// English heads/tails un-isolated in: DashboardPage statusSentence
// ("Here's how <name> is doing…", PageHead sub string), Billing
// sub ("…payments for <name>."), OwnerPowers success notice
// ("<name> is now on the <plan> plan" — its confirm was isolated in
// fe0953, the notice was not), and OwnerAdminPanel plan/status
// choice-menu ariaLabel/menuLabel ("Plan for <name>, currently …").
// An Arabic workspace name pulls the English head/tail into its RTL
// run and the sentence/label reorders. Fix is the fe0653/fe0832/
// fe0953 pattern exactly: FSI (U+2068) … PDI (U+2069) around the
// name only, plan/status enums and fixed text outside, reassembled
// text identical apart from invisible marks, nothing new shown.
// Standalone name renders (sidebar, ExecutiveDashboard sub) are not
// joins and stay untouched; JSX-text joins stay <bdi> territory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

const FSI = '\\\\u2068';
const PDI = '\\\\u2069';
const isolated = (head: string, expr: string, tail = '') =>
  new RegExp(head + FSI + '\\$\\{' + expr + '\\}' + PDI + tail);

test('statusSentence: workspace name isolated, English frame outside', () => {
  const s = read('src/pages/admin/dashboard/DashboardPage.tsx');
  assert.doesNotMatch(s, /Here's how \$\{workspaceName\} is doing/);
  assert.match(s, isolated("Here's how ", 'workspaceName', ' is doing this week\\.'));
});

test('billing sub: workspace name isolated', () => {
  const s = read('src/pages/admin/billing/BillingDashboard.tsx');
  assert.doesNotMatch(s, /payments for \$\{workspaceName\}\./);
  assert.match(s, isolated('Your plan, usage and payments for ', 'workspaceName', '\\.'));
});

test('owner powers notice: tenant name isolated like its confirm, plan enum outside', () => {
  const s = read('src/pages/admin/owner/OwnerPowers.tsx');
  assert.doesNotMatch(s, /notify\(`\$\{item\.name\} is now/);
  assert.match(s, isolated('', 'item\\.name', ' is now on the \\$\\{plan\\} plan'));
  assert.doesNotMatch(s, /\\u2068\$\{plan\}/, 'plan enum is not name-bearing');
});

test('owner admin choice menus: tenant name isolated in aria + menu labels x4', () => {
  const s = read('src/pages/admin/owner/OwnerAdminPanel.tsx');
  assert.doesNotMatch(s, /(ariaLabel|menuLabel)=\{`(Plan|Status) for \$\{t\.name\}/);
  assert.match(s, isolated('ariaLabel=\\{`Plan for ', 't\\.name', ', currently '));
  assert.match(s, isolated('menuLabel=\\{`Plan for ', 't\\.name', '`\\}'));
  assert.match(s, isolated('ariaLabel=\\{`Status for ', 't\\.name', ', currently '));
  assert.match(s, isolated('menuLabel=\\{`Status for ', 't\\.name', '`\\}'));
  assert.doesNotMatch(s, /\\u2068\$\{(planLabel|statusLabel)\(/,
    'plan/status enum labels stay outside the isolate');
});

test('standalone name renders untouched (not joins)', () => {
  const exec = read('src/pages/admin/dashboard/ExecutiveDashboard.tsx');
  assert.match(exec, /sub=\{workspaceName\}/);
  assert.doesNotMatch(exec, /sub=\{`\\u2068/);
});
