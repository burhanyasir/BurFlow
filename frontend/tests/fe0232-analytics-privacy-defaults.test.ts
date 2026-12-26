// Team 4 2026-12-26 02:32 PKT — landing analytics privacy defaults.
// Published policy (CookiesPage/PrivacyPage): "BurFlow does not set
// authentication, analytics, advertising, or tracking cookies, and we
// do not use Google Analytics or similar trackers on this site" +
// "No other third party sets cookies through BurFlow pages."
// But lib/analytics.ts initAnalytics() called posthog.init with only
// api_host/capture_pageview/person_profiles, so posthog-js defaults
// applied the moment VITE_POSTHOG_API_KEY is configured: cookie +
// localStorage persistence (distinct_id stored on device), autocapture
// ON (every click/form interaction captured, not just explicit
// track() events), session recording not disabled. That silently
// contradicts the published policy on the highest-traffic page, in
// Europe-first targeting where storing identifiers on a visitor's
// device needs consent. Fix aligns code to policy without killing
// explicit track() events: memory-only persistence (nothing stored
// on device), autocapture off, session recording off, DNT respected.
// Whether analytics runs at all / consent banner stays Burhan's call.
// Source-wiring evidence only — no live PostHog/browser claim; whether
// VITE_POSTHOG_API_KEY is set in production is unknown from here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const analytics = readFileSync(join(here, '..', 'src/lib/analytics.ts'), 'utf8');
const cookies = readFileSync(join(here, '..', 'src/pages/legal/CookiesPage.tsx'), 'utf8');

test('published policy claim the code must match (guard)', () => {
  assert.match(cookies, /does not set authentication, analytics, advertising, or tracking cookies/);
  assert.match(cookies, /No other third party sets cookies through BurFlow pages/);
});

test('posthog stores nothing on the visitor device (memory persistence)', () => {
  assert.match(analytics, /persistence:\s*'memory'/,
    "persistence:'memory' so no analytics cookie/localStorage identifier is set");
  assert.doesNotMatch(analytics, /persistence:\s*'(cookie|localStorage|cookie\+localStorage)'/);
});

test('only explicit track() events are captured (no autocapture/recording)', () => {
  assert.match(analytics, /autocapture:\s*false/,
    'autocapture off — clicks/form interactions are not silently captured');
  assert.match(analytics, /disable_session_recording:\s*true/,
    'session recording explicitly off');
});

test('do-not-track is respected and explicit events still flow (guards)', () => {
  assert.match(analytics, /respect_dnt:\s*true/);
  assert.match(analytics, /person_profiles:\s*'identified_only'/,
    'identified_only profile guard stays');
  assert.match(analytics, /posthog\.capture\(event, props\)/,
    'explicit track() forwarding unchanged');
  assert.match(analytics, /if \(!token\) return;/,
    'still inert when no key configured');
});
