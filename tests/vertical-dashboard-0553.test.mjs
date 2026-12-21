// Run: node --test tests/vertical-dashboard-0553.test.mjs
// Wiring: the pure rules must actually gate the owner surfaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('visitor funnel bought row is kind-gated (no clinic/saas cart signal)', () => {
  const page = read('frontend/src/components/dash/VisitorInsights.tsx');
  assert.match(page, /shouldShowBoughtRow\(kind, recorded\('purchase'\)\)/);
});

test('no hardcoded Ready to buy on kind-aware owner pages', () => {
  for (const rel of [
    'frontend/src/pages/admin/analytics/AnalyticsDashboard.tsx',
    'frontend/src/pages/admin/leads/LeadInboxPage.tsx',
    'frontend/src/pages/admin/followups/FollowUpQueuePage.tsx',
  ]) {
    assert.ok(!read(rel).includes("'Ready to buy'"), `${rel} leaks store wording`);
    assert.match(read(rel), /readyToActLabel\(kind\)/);
  }
});

test('shell nav badges recorded bookings for unknown kind', () => {
  const shell = read('frontend/src/components/dash/shell.tsx');
  assert.match(shell, /navForKind\(kind, bookingVisible\)/);
});

test('lead inbox booking buttons come from the transition table', () => {
  const page = read('frontend/src/pages/admin/leads/LeadInboxPage.tsx');
  assert.match(page, /bookingActionsFor\(booking\.status\)/);
  assert.ok(!/booking\.status !== 'confirmed' &&/.test(page));
});
