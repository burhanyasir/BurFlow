// Run: node --test tests/design-screens-gaps-jan2.test.ts (from frontend/)
// Claude screens gap batch (Burhan 2027-01-02): screens Claude sent in
// BurFlow-all-screens.pdf + BurFlow-new-screens.zip that the shipped
// unification had not built yet, plus pages Claude did not design,
// implemented in the same Command Centre format. Real data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, '..', p), 'utf8');

test('Notifications page is screen 10 on the real action-inbox queue', () => {
  const page = read('src/pages/admin/notifications/NotificationsPage.tsx');
  assert.match(page, /fetchActionInbox\(50\)/);
  for (const label of ['Urgent now', 'Today', 'This week', 'Knowledge gaps', 'Take over', 'Teach answer', 'All caught up']) {
    assert.match(page, new RegExp(label), label);
  }
  // No sample rows from the mockup.
  assert.doesNotMatch(page, /Tom is waiting|Trail boot|Sample data/);
  const app = read('src/App.tsx');
  assert.match(app, /path="\/dashboard\/notifications"/);
  const shell = read('src/components/dash/shell.tsx');
  assert.match(shell, /label: 'Notifications'/);
  assert.match(shell, /Open notifications/);
});

test('Visitor detail is screen 09 on real session data, honest consent', () => {
  const page = read('src/pages/admin/visitors/VisitorDetailPage.tsx');
  assert.match(page, /useSessionDetail/);
  for (const label of ['Journey', 'Chat transcript', 'Consent', 'signals', 'How far they got']) {
    assert.match(page, new RegExp(label), label);
  }
  assert.doesNotMatch(page, /Noor Ali|Sample data|Delete visitor data/);
  const app = read('src/App.tsx');
  assert.match(app, /path="\/dashboard\/visitors\/:sessionId"/);
  const detail = read('src/pages/admin/conversations/ConversationDetailPage.tsx');
  assert.match(detail, /\/dashboard\/visitors\/\$\{sessionId\}/);
});

test('owner admin nav matches Claude screens 01-08 incl Announcements page', () => {
  const owner = read('src/pages/admin/owner/OwnerAdminPanel.tsx');
  for (const label of ['Overview', 'Businesses', 'Usage', 'Plans and Billing', 'System Health', 'Feature Flags', 'Announcements', 'Audit Log']) {
    assert.match(owner, new RegExp(`label: '${label}'`), label);
  }
  assert.match(owner, /id: 'announcements'/);
  assert.match(owner, /v === 'announcements'/);
  const admin = read('src/pages/admin/owner/AdminCommandCentre.tsx');
  assert.match(admin, /'announcements'/);
  assert.match(admin, /section === 'announcements'/);
  // Announcements no longer hide inside Feature Flags.
  assert.doesNotMatch(admin, /Announcements & feature flags/);
});

test('auth shell is Command Centre format, not the old wine card', () => {
  const auth = read('src/pages/auth/AuthLayout.tsx');
  assert.match(auth, /bg-\[var\(--dash-banner\)\]/);
  assert.match(auth, /bg-\[var\(--dash-lime\)\]/);
  assert.doesNotMatch(auth, /wine-gradient|glass-strong/);
});
