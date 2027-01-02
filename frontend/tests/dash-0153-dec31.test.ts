// Run: node --test tests/dash-0153-dec31.test.ts (from frontend/)
// Dashboard load honesty (2026-12-31 01:53 hunt): busy hours must
// not claim "no chats" when the sessions read is pending/failed or
// analytics already counts chats; visitor funnel reads dedupe
// across hook instances; chat-settings load must not depend on the
// unrelated /tenants read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commandCentreView } from '../src/lib/command-centre-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('busy hours: real timestamps -> ready with peak', () => {
  const v = commandCentreView({
    kind: 'store',
    sessions: [{ createdAt: '2026-12-30T10:15:00' }, { createdAt: '2026-12-30T10:45:00' }],
    sessionsState: 'ready',
  });
  assert.equal(v.busyHoursState, 'ready');
  assert.equal(v.peakHour, 10);
});

test('busy hours: measured zero only when read succeeded and no chats anywhere', () => {
  const v = commandCentreView({ kind: 'store', sessions: [], sessionsState: 'ready' });
  assert.equal(v.busyHoursState, 'no-chats');
});

test('busy hours: loading / error / analytics-counts-chats never pose as zero', () => {
  assert.equal(
    commandCentreView({ kind: 'store', sessions: [], sessionsState: 'loading' }).busyHoursState,
    'loading',
  );
  assert.equal(
    commandCentreView({ kind: 'store', sessions: [], sessionsState: 'error' }).busyHoursState,
    'unavailable',
  );
  // Sessions list empty but analytics counted chats (list read raced
  // or was capped): blank chart must not say "no chats yet".
  assert.equal(
    commandCentreView({
      kind: 'store', sessions: [], sessionsState: 'ready',
      analytics: { totalSessions: 42 },
    }).busyHoursState,
    'unavailable',
  );
  // Sessions present but timestamps unparseable.
  assert.equal(
    commandCentreView({
      kind: 'store', sessionsState: 'ready',
      sessions: [{ createdAt: 'not-a-date' }],
    }).busyHoursState,
    'unavailable',
  );
});

test('visitor funnel: concurrent identical reads join one attempt', () => {
  const hook = read('../src/hooks/useConversationIntelligence.ts');
  assert.match(hook, /visitorFunnelFlight\.run\(/);
  assert.match(hook, /visitor-funnel:\$\{days\}/);
});

test('visitor panel: titled loading state, not a bare skeleton', () => {
  const panel = read('../src/components/dash/VisitorInsights.tsx');
  assert.match(panel, /title="Your visitors" sub="Loading visitor activity/);
});

test('chat settings: owner-config load is parallel, transient-retried, /tenants best-effort', () => {
  const page = read('../src/pages/admin/widget/WidgetDashboard.tsx');
  assert.match(page, /Promise\.allSettled\(\[\s*fetchOwnerConfig\(\)/);
  assert.match(page, /isTransientTenantLoadError\(err\)/);
  assert.match(page, /widgetRes\.tenantSlug/);
  // Security panel seeded from the page load on the success path.
  assert.match(page, /<AllowedDomainsPanel initial=\{securityInitial\} \/>/);
});

test('dashboard home passes sessions state into Command Centre', () => {
  const home = read('../src/pages/admin/dashboard/DashboardPage.tsx');
  assert.match(home, /sessionsState=\{sessionsLoading/);
  const centre = read('../src/components/dash/CommandCentre.tsx');
  // Design home: a failed/loading chats read renders — / could-not-load,
  // never a bare zero (busy-hours panel moved off Home; core state above).
  assert.match(centre, /chatsValue === null/);
  assert.match(centre, /liveChatsState === 'error'/);
});
