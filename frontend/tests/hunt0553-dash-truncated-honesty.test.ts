// hunt0553 Team2 dashboard: the action-inbox API flags `truncated`
// when booking/followup counts cover only the newest 50k leads, but
// the frontend ActionInbox type dropped the flag and every surface
// fed by it (bell badge/aria/status/footer, nav badges, dashboard
// attention tiles + status sentence) rendered capped counts as
// exact. Same class: fetchLeads type dropped the CRM-list truncated
// flag, so the Lead Inbox header total posed as exact past the bound.
// Wiring assertions in the house style: type carries the flag and
// each render surface qualifies capped numbers ("at least" / caveat).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

const hooks = read('src/hooks/useConversationIntelligence.ts');
const shell = read('src/components/dash/shell.tsx');
const dashboard = read('src/pages/admin/dashboard/DashboardPage.tsx');
const leadInbox = read('src/pages/admin/leads/LeadInboxPage.tsx');

test('ActionInbox type carries the API truncated flag', () => {
  const iface = hooks.slice(hooks.indexOf('export interface ActionInbox'));
  assert.match(iface.slice(0, 400), /truncated\?: boolean/);
});

test('fetchLeads type carries the CRM-list truncated flag', () => {
  const fn = hooks.slice(hooks.indexOf('export async function fetchLeads'));
  assert.match(fn.slice(0, 900), /truncated\?: boolean/);
});

test('bell qualifies capped total in aria, status and footer', () => {
  assert.match(shell, /inbox\?\.truncated === true|inbox\.truncated === true/);
  assert.match(shell, /at least \$\{total\}/);
  assert.match(shell, /At least \$\{total\} waiting for you/);
  assert.match(shell, /Showing \{visibleItems\.length\} of \{truncated \? `at least \$\{total\}` : total\}/);
});

test('bell never claims all-caught-up exact when the scan truncated', () => {
  assert.match(shell, /newest leads only/);
});

test('nav badges qualify booking/followup counts when truncated', () => {
  assert.match(shell, /badgeCapped|atLeast/);
});

test('dashboard attention tiles/status qualify capped counts', () => {
  assert.match(dashboard, /inbox\.truncated === true|inbox\?\.truncated === true/);
  assert.match(dashboard, /at least|newest leads only/);
});

test('lead inbox surfaces the CRM-list truncated flag', () => {
  assert.match(leadInbox, /leadsTruncated/);
  assert.match(leadInbox, /res\.truncated === true/);
});
