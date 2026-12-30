// Run: node --test tests/dash0953-dec29-home-weekly-chats-floor.test.ts (from frontend/)
// Home loads only the latest 200 sessions (useSessions(200, 0)) and
// counts "chats this week" from that capped list. The BigNumber
// qualifies itself ("From your latest N chats") and the trend chip
// hides when the loaded window is incomplete — but the status
// sentence at the top of the page still claimed the capped count
// exactly: a store with 350 chats in the last 7 days read "Your
// agent handled 200 chats this week". The same capped fallback fed
// "Chats today" (dailyCounts[6]) with a bare "Since midnight" when
// the onboarding payload carried no server count. A count taken
// from a capped newest-first list is exact only when every chat is
// loaded or the oldest loaded chat predates the counted window;
// otherwise it is a floor and must read as one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  loadedWindowCoversSince,
  floorCountLabel,
} from '../src/pages/admin/dashboard/dashboardMetrics.ts';

const DAY = 86_400_000;
const weekStart = 1_700_000_000_000;

test('every chat loaded: the weekly count is exact', () => {
  assert.equal(loadedWindowCoversSince(150, 150, weekStart + DAY, weekStart), true);
  assert.equal(loadedWindowCoversSince(0, 0, null, weekStart), true);
});

test('oldest loaded chat predates the week: no this-week chat was cut', () => {
  // 200 newest loaded, oldest is 10 days back — every chat from
  // the last 7 days is necessarily among the newest 200.
  assert.equal(loadedWindowCoversSince(900, 200, weekStart - 3 * DAY, weekStart), true);
  // Exactly at the window start the loaded list may still be
  // missing same-instant chats past the cap: not proven complete.
  assert.equal(loadedWindowCoversSince(900, 200, weekStart, weekStart), false);
});

test('loaded window ends inside the week: the count is only a floor', () => {
  // 350 chats this week, only the newest 200 loaded.
  assert.equal(loadedWindowCoversSince(350, 200, weekStart + 2 * DAY, weekStart), false);
  // Unknown oldest (unparseable dates) never proves completeness.
  assert.equal(loadedWindowCoversSince(350, 200, null, weekStart), false);
  assert.equal(loadedWindowCoversSince(350, 200, Number.NaN, weekStart), false);
});

test('floor counts read as floors, exact counts stay plain', () => {
  assert.equal(floorCountLabel(200, false), 'at least 200');
  assert.equal(floorCountLabel(200, true), '200');
  assert.equal(floorCountLabel(1, false), 'at least 1');
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('Home status sentence floors the capped weekly count', () => {
  const src = read('../src/pages/admin/dashboard/DashboardPage.tsx');
  assert.match(src, /loadedWindowCoversSince\(/);
  assert.match(src, /floorCountLabel\(chatsThisWeek, thisWeekComplete\)/);
  // The old exact claim from the capped list is gone.
  assert.doesNotMatch(src, /handled \$\{chatsThisWeek\}/);
});

test('Chats today fallback names its cap instead of bare exactness', () => {
  const src = read('../src/pages/admin/dashboard/DashboardPage.tsx');
  assert.match(src, /chatsTodayIsFloor/);
});
