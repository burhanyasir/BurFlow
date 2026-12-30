// Owner dashboard audit 2026-12-30: session gate, discoverable nav,
// dead/orphan surfaces.
// Behavioural part drives the real owner-session core; wiring part
// asserts each owner surface is reachable and gated. Source checks
// only — no browser/SR claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

const core: any = await import('../src/lib/owner-session-core.ts');

function jwt(payload: Record<string, unknown>): string {
  const enc = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.sig`;
}

const NOW = 1_800_000_000_000;
const future = Math.floor(NOW / 1000) + 3600;
const past = Math.floor(NOW / 1000) - 3600;

test('live owner token is a session', () => {
  assert.equal(core.hasOwnerSession(jwt({ role: 'owner', panel: 'owner', exp: future }), NOW), true);
});

test('expired owner token is not a session (padding-safe decode)', () => {
  // Vary payload length so base64url padding cases are all covered —
  // the old bare-atob gate threw on these and let expired tokens in.
  for (const name of ['', 'a', 'ab', 'abc', 'abcd', 'Burhan Yasir — owner']) {
    assert.equal(
      core.hasOwnerSession(jwt({ role: 'owner', panel: 'owner', exp: past, name }), NOW),
      false,
      `name=${JSON.stringify(name)}`,
    );
  }
});

test('workspace token / garbage / missing exp fail closed', () => {
  assert.equal(core.hasOwnerSession(jwt({ role: 'owner', exp: future }), NOW), false);
  assert.equal(core.hasOwnerSession(jwt({ role: 'admin', panel: 'owner', exp: future }), NOW), false);
  assert.equal(core.hasOwnerSession(jwt({ role: 'owner', panel: 'owner' }), NOW), false);
  assert.equal(core.hasOwnerSession('not-a-jwt', NOW), false);
  assert.equal(core.hasOwnerSession('', NOW), false);
  assert.equal(core.hasOwnerSession(null, NOW), false);
  assert.equal(core.hasOwnerSession(undefined, NOW), false);
});

test('session errors are 401/403 only', () => {
  assert.equal(core.isOwnerSessionError({ status: 401 }), true);
  assert.equal(core.isOwnerSessionError({ status: 403 }), true);
  assert.equal(core.isOwnerSessionError({ status: 500 }), false);
  assert.equal(core.isOwnerSessionError(new Error('boom')), false);
  assert.equal(core.isOwnerSessionError(null), false);
});

test('owner nav is discoverable only with a live owner session', () => {
  const shell = read('src/components/dash/shell.tsx');
  assert.match(shell, /readOwnerSession/);
  assert.match(shell, /ownerSession \? \[/);
  assert.match(shell, /to: '\/owner', label: 'Owner panel'/);
  assert.match(shell, /to: '\/owner\/signups'/);
  assert.match(shell, /to: '\/dashboard\/billing\/manual'/);
});

test('OwnerRoute uses the fail-closed core', () => {
  const route = read('src/lib/protected-route.tsx');
  assert.match(route, /readOwnerSession\(\)/);
  assert.doesNotMatch(route, /atob\(/);
});

test('owner panel links every owner surface and counts every queue', () => {
  const panel = read('src/pages/admin/owner/OwnerAdminPanel.tsx');
  assert.match(panel, /href="\/owner\/signups"/);
  assert.match(panel, /href="\/dashboard\/billing\/manual"/);
  assert.match(panel, /\/support\/inbox/);
  assert.match(panel, /ticketsWaitingTotal/);
  assert.match(panel, /paymentsWaitingTotal/);
  // Overview fields that were fetched and dropped now render.
  assert.match(panel, /recentConversations/);
  assert.match(panel, /recentLeads/);
  assert.match(panel, /topTenants/);
  // Deep-linkable inbox view.
  assert.match(panel, /view.*inbox/);
});

test('signup/manual pages carry no dead sidebar props and bounce on dead session', () => {
  for (const rel of [
    'src/pages/admin/owner/SignupDashboard.tsx',
    'src/pages/admin/billing/AdminManualBilling.tsx',
  ]) {
    const src = read(rel);
    assert.doesNotMatch(src, /NAV_ITEMS|sidebarItems|onSettings/, rel);
    assert.match(src, /isOwnerSessionError/, rel);
    assert.match(src, /href="\/owner"/, rel);
  }
});

test('inbox search + powers empty states are wired', () => {
  const inbox = read('src/pages/admin/owner/OwnerInbox.tsx');
  assert.match(inbox, /owner-inbox-search/);
  assert.match(inbox, /100dvh/);
  const powers = read('src/pages/admin/owner/OwnerPowers.tsx');
  assert.match(powers, /id="owner-unmatched"/);
  assert.match(powers, /None waiting/);
});
