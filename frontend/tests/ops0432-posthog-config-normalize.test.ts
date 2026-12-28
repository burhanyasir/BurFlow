// Team 7 ops 2026-12-28 04:32 PKT — PostHog config paste shapes.
// initAnalytics() used the raw VITE_POSTHOG_API_KEY / VITE_POSTHOG_REGION
// build-time values: a whitespace-only or quoted token paste (dashboard
// copy) was truthy, so posthog.init ran with a junk token, `ready`
// flipped true, and every track() event silently died while the
// operator believed analytics was on. A padded real token failed the
// same way. Region was compared exact 'us', so 'US' / ' us ' / '"us"'
// silently sent events to the EU host — wrong data-residency region
// for a US project (ingestion dead), with no signal anywhere. And
// `ready` only flipped after the async import resolved, so a second
// initAnalytics() in that window (StrictMode double effect, landing
// remount) initialised PostHog twice.
// Fix: normalize token (trim + one quote pair; blank/quote-only/
// internal-whitespace = not configured, analytics stays inert) and
// region (trim/quote/case-insensitive; unknown stays EU, the
// privacy-safe default), and guard init with a synchronous
// in-flight flag reset on import failure so a later call can retry.
// Source/behaviour evidence only — no live PostHog/browser claim;
// whether the key is set in production is unknown from here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const analyticsSrc = readFileSync(join(here, '..', 'src/lib/analytics.ts'), 'utf8');
const { normalizePostHogToken, resolvePostHogApiHost } =
  await import('../src/lib/analytics.ts');

test('blank / whitespace / quote-only token is not configured', () => {
  for (const raw of [undefined, '', '   ', '\n\t ', '""', "''", ' " " ']) {
    assert.equal(normalizePostHogToken(raw), undefined, JSON.stringify(raw));
  }
});

test('padded or quoted real token is honoured trimmed', () => {
  assert.equal(normalizePostHogToken('phc_example123'), 'phc_example123');
  assert.equal(normalizePostHogToken('  phc_example123\n'), 'phc_example123');
  assert.equal(normalizePostHogToken('"phc_example123"'), 'phc_example123');
  assert.equal(normalizePostHogToken(" 'phc_example123' "), 'phc_example123');
});

test('token with internal whitespace is junk, not a credential', () => {
  assert.equal(normalizePostHogToken('phc_one phc_two'), undefined);
  assert.equal(normalizePostHogToken('phc_\nexample'), undefined);
});

test('region spellings resolve to the intended host', () => {
  assert.equal(resolvePostHogApiHost('us'), 'https://us.i.posthog.com');
  assert.equal(resolvePostHogApiHost('US'), 'https://us.i.posthog.com');
  assert.equal(resolvePostHogApiHost(' us\n'), 'https://us.i.posthog.com');
  assert.equal(resolvePostHogApiHost('"us"'), 'https://us.i.posthog.com');
  assert.equal(resolvePostHogApiHost('eu'), 'https://eu.i.posthog.com');
  assert.equal(resolvePostHogApiHost('EU'), 'https://eu.i.posthog.com');
});

test('unset/blank/unknown region stays EU (privacy-safe default)', () => {
  for (const raw of [undefined, '', '  ', 'usa', 'ap', 'eu-west']) {
    assert.equal(resolvePostHogApiHost(raw), 'https://eu.i.posthog.com', JSON.stringify(raw));
  }
});

test('init wires the normalizers and guards the in-flight window', () => {
  assert.match(analyticsSrc, /normalizePostHogToken\(import\.meta\.env\.VITE_POSTHOG_API_KEY/,
    'init normalizes the token before the inert check');
  assert.match(analyticsSrc, /if \(!token\) return;/,
    'still inert when no usable key configured');
  assert.match(analyticsSrc, /resolvePostHogApiHost\(import\.meta\.env\.VITE_POSTHOG_REGION\)/,
    'init resolves the host through the region normalizer');
  assert.match(analyticsSrc, /let initStarted = false;/);
  assert.match(analyticsSrc, /if \(ready \|\| initStarted \|\| typeof window === 'undefined'\) return;/,
    'second init during async import is a no-op');
  assert.match(analyticsSrc, /initStarted = false;/,
    'import failure resets the guard so a later call can retry');
});
