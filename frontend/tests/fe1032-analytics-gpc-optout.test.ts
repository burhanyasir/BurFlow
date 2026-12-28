// Run: node --test tests/fe1032-analytics-gpc-optout.test.ts   (from frontend/)
// Team 4 2026-12-28 10:32 PKT — opt-out parity on the OTHER ingest.
// Widget behavior honors DNT + GPC in the browser (behavior.ts
// browserOptedOut) and the behavior ingest endpoint drops Sec-GPC: 1 /
// DNT: 1 server-side (fe0753/fe0832). The landing page's own analytics
// ingest (lib/analytics.ts -> PostHog capture_pageview + explicit
// track() events, incl. the ops0632 pre-init queue) only set
// respect_dnt: true — navigator.globalPrivacyControl was never read
// anywhere in frontend/src, so a visitor who explicitly opted out via
// GPC (Firefox/DuckDuckGo/Brave; several US state laws require
// honoring it) still had pageviews and CTA/tool events captured and
// sent to PostHog whenever VITE_POSTHOG_API_KEY is configured, and
// posthog-js itself was loaded for DNT visitors too. Fix: one
// analyticsOptedOut() gate mirroring the widget exactly (DNT === '1'
// or GPC === true; '0'/absent/non-'1' is not an opt-out) checked
// before init imports posthog-js and before track() queues/captures.
// respect_dnt stays as defence-in-depth. Source/behaviour evidence
// only — no live PostHog/browser claim; whether the key is set in
// production is unknown from here, and analytics on/off + consent
// banner stays Burhan's decision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const analyticsSrc = readFileSync(join(here, '..', 'src/lib/analytics.ts'), 'utf8');
const analytics = await import('../src/lib/analytics.ts');
const { analyticsOptedOut } = analytics as typeof analytics & {
  analyticsOptedOut: (nav?: { doNotTrack?: unknown; globalPrivacyControl?: unknown }) => boolean;
};

test('GPC opt-out is honored (the parity gap)', () => {
  assert.equal(typeof analyticsOptedOut, 'function', 'analyticsOptedOut exported');
  assert.equal(analyticsOptedOut({ globalPrivacyControl: true }), true);
  assert.equal(analyticsOptedOut({ doNotTrack: '0', globalPrivacyControl: true }), true,
    'GPC alone opts out even when DNT is off');
});

test('DNT opt-out mirrors the widget exactly', () => {
  assert.equal(analyticsOptedOut({ doNotTrack: '1' }), true);
  assert.equal(analyticsOptedOut({ doNotTrack: '1', globalPrivacyControl: false }), true);
});

test('no signal / off / non-spec values are not an opt-out (guards)', () => {
  assert.equal(analyticsOptedOut({}), false);
  assert.equal(analyticsOptedOut({ doNotTrack: '0', globalPrivacyControl: false }), false);
  assert.equal(analyticsOptedOut({ doNotTrack: null, globalPrivacyControl: undefined }), false);
  // Widget/server treat only the spec values as opt-out; truthy
  // lookalikes must not silently kill analytics for everyone.
  assert.equal(analyticsOptedOut({ globalPrivacyControl: 'true' }), false);
  assert.equal(analyticsOptedOut({ doNotTrack: 'yes' }), false);
  assert.equal(analyticsOptedOut(undefined), false, 'no navigator (SSR/node) is not opted out');
});

test('initAnalytics gates before loading posthog-js (no pageview for opted-out)', () => {
  const initBody = analyticsSrc.slice(analyticsSrc.indexOf('export function initAnalytics'));
  const gateAt = initBody.indexOf('analyticsOptedOut()');
  const importAt = initBody.indexOf("import('posthog-js')");
  assert.ok(gateAt >= 0, 'initAnalytics checks analyticsOptedOut()');
  assert.ok(importAt > gateAt, 'opt-out check runs before the posthog-js import');
  assert.match(initBody, /if \(analyticsOptedOut\(\)\) return;/);
});

test('track() gates before queue/capture (pre-init queue cannot leak opted-out events)', () => {
  const trackBody = analyticsSrc.slice(analyticsSrc.indexOf('export function track('));
  const gateAt = trackBody.indexOf('analyticsOptedOut()');
  const queueAt = trackBody.indexOf('queuePendingAnalyticsEvent(pendingAnalyticsEvents');
  const captureAt = trackBody.indexOf('posthog.capture');
  assert.ok(gateAt >= 0, 'track() checks analyticsOptedOut()');
  assert.ok(queueAt > gateAt && captureAt > gateAt,
    'opt-out check runs before queueing and before capture');
  assert.match(trackBody, /if \(analyticsOptedOut\(\)\) return;/);
});

test('existing privacy defaults and explicit-event flow stay (guards)', () => {
  assert.match(analyticsSrc, /respect_dnt:\s*true/, 'respect_dnt defence-in-depth kept');
  assert.match(analyticsSrc, /persistence:\s*'memory'/);
  assert.match(analyticsSrc, /autocapture:\s*false/);
  assert.match(analyticsSrc, /disable_session_recording:\s*true/);
  assert.match(analyticsSrc, /capture_pageview:\s*true/,
    'pageview still captured for non-opted-out visitors');
  assert.match(analyticsSrc, /posthog\.capture\(event, props\)/,
    'explicit track() forwarding unchanged for non-opted-out visitors');
});
