// Team 7 ops 2026-12-28 06:32 PKT — track() before PostHog import resolves.
// initAnalytics() loads posthog-js with a dynamic import; until it
// resolves `ready` is false and track() fell through to a dev-console
// log — the event was silently dropped in production. On the landing
// page that window covers exactly the first-surface events fired
// right after init (section_view from the IntersectionObserver,
// scroll_depth, scan_input_focus, a fast CTA click), and trackOnce()
// had already marked them seen, so they never re-fired. Worse, only
// LandingPageV3 calls initAnalytics(): the 30+ track() call sites on
// tool/blog pages never started the import at all, so a visitor
// landing directly on /tools/* dropped every event for the whole
// session even with a key configured.
// Fix: bounded FIFO queue (drop-oldest past the cap) for events
// tracked while configured-but-not-ready, flushed in order inside
// the init .then right after posthog.init; track() lazily starts
// init when a usable token is configured so non-landing surfaces
// queue+flush instead of dropping. No token = still inert, nothing
// queued. Privacy defaults untouched (memory persistence,
// autocapture off, no recording, DNT, visitor-text strip at queue
// time). Source/behaviour evidence only — no live PostHog/browser
// claim; whether the key is set in production is unknown from here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const analyticsSrc = readFileSync(join(here, '..', 'src/lib/analytics.ts'), 'utf8');
const analytics = await import('../src/lib/analytics.ts');
const {
  MAX_PENDING_ANALYTICS_EVENTS,
  queuePendingAnalyticsEvent,
  flushPendingAnalyticsEvents,
} = analytics as typeof analytics & {
  MAX_PENDING_ANALYTICS_EVENTS: number;
  queuePendingAnalyticsEvent: (
    queue: { event: string; props: Record<string, unknown> }[],
    event: string,
    props: Record<string, unknown>,
  ) => void;
  flushPendingAnalyticsEvents: (
    queue: { event: string; props: Record<string, unknown> }[],
    capture: (event: string, props: Record<string, unknown>) => void,
  ) => void;
};

test('queue is bounded: past the cap the oldest events drop, newest kept in order', () => {
  assert.equal(typeof MAX_PENDING_ANALYTICS_EVENTS, 'number');
  assert.ok(MAX_PENDING_ANALYTICS_EVENTS > 0 && MAX_PENDING_ANALYTICS_EVENTS <= 200,
    'cap is a sane bound, not unbounded retention');
  const queue: { event: string; props: Record<string, unknown> }[] = [];
  for (let i = 0; i < MAX_PENDING_ANALYTICS_EVENTS + 5; i++) {
    queuePendingAnalyticsEvent(queue, `event_${i}`, { i });
  }
  assert.equal(queue.length, MAX_PENDING_ANALYTICS_EVENTS);
  assert.equal(queue[0].event, 'event_5', 'oldest five dropped');
  assert.equal(queue[queue.length - 1].event,
    `event_${MAX_PENDING_ANALYTICS_EVENTS + 4}`, 'newest event retained');
});

test('flush drains FIFO exactly once and empties the queue', () => {
  const queue: { event: string; props: Record<string, unknown> }[] = [];
  queuePendingAnalyticsEvent(queue, 'section_view', { section: 'hero' });
  queuePendingAnalyticsEvent(queue, 'scroll_depth', { percent: 25 });
  queuePendingAnalyticsEvent(queue, 'cta_click', {});
  const sent: string[] = [];
  flushPendingAnalyticsEvents(queue, (event) => sent.push(event));
  assert.deepEqual(sent, ['section_view', 'scroll_depth', 'cta_click']);
  assert.equal(queue.length, 0, 'queue empty after flush');
  flushPendingAnalyticsEvents(queue, (event) => sent.push(event));
  assert.equal(sent.length, 3, 'second flush sends nothing (no duplicates)');
});

test('one failing capture does not lose the rest of the flush', () => {
  const queue: { event: string; props: Record<string, unknown> }[] = [];
  queuePendingAnalyticsEvent(queue, 'first', {});
  queuePendingAnalyticsEvent(queue, 'boom', {});
  queuePendingAnalyticsEvent(queue, 'third', {});
  const sent: string[] = [];
  flushPendingAnalyticsEvents(queue, (event) => {
    if (event === 'boom') throw new Error('capture failed');
    sent.push(event);
  });
  assert.deepEqual(sent, ['first', 'third']);
  assert.equal(queue.length, 0);
});

test('track() queues while configured-but-not-ready and lazily starts init', () => {
  assert.match(analyticsSrc, /queuePendingAnalyticsEvent\(pendingAnalyticsEvents, event, props\)/,
    'pre-ready track() enqueues instead of dropping');
  assert.match(analyticsSrc, /normalizePostHogToken\(import\.meta\.env\?\.VITE_POSTHOG_API_KEY/,
    'queueing is gated on a usable configured token');
  const trackBody = analyticsSrc.slice(analyticsSrc.indexOf('export function track('));
  assert.match(trackBody, /initAnalytics\(\)/,
    'track() starts init so tool/blog surfaces (no initAnalytics call) flush too');
  assert.match(trackBody, /props = sanitizeAnalyticsProps\(props\)/,
    'props sanitized before queueing, not only before capture');
});

test('init flushes the queue after posthog.init; failure keeps it for retry', () => {
  const initIdx = analyticsSrc.indexOf('posthog.init(token');
  const flushIdx = analyticsSrc.indexOf('flushPendingAnalyticsEvents(pendingAnalyticsEvents');
  assert.ok(initIdx !== -1 && flushIdx > initIdx,
    'flush happens after posthog.init, inside the import .then');
  assert.match(analyticsSrc,
    /flushPendingAnalyticsEvents\(pendingAnalyticsEvents, \(event, props\) => posthog\.capture\(event, props\)\)/,
    'flush forwards through the initialised client');
  const catchBody = analyticsSrc.slice(analyticsSrc.indexOf('.catch('));
  assert.doesNotMatch(catchBody, /pendingAnalyticsEvents\.length = 0|pendingAnalyticsEvents = \[\]/,
    'import failure does not discard queued events; retry flushes them');
});

test('privacy defaults and inert-when-unconfigured guards unchanged', () => {
  assert.match(analyticsSrc, /persistence: 'memory'/);
  assert.match(analyticsSrc, /autocapture: false/);
  assert.match(analyticsSrc, /disable_session_recording: true/);
  assert.match(analyticsSrc, /respect_dnt: true/);
  assert.match(analyticsSrc, /if \(!token\) return;/,
    'init still inert when no usable key configured');
});
