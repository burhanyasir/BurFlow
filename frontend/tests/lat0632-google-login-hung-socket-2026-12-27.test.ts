// Team3 2026-12-27 06:32 PKT — completeGoogleLogin one-shot getMe
// unbounded (lat0553 next candidate). GoogleCallbackPage awaits
// completeGoogleLogin exactly once (started ref blocks re-entry) and
// only its .catch navigates to /login?error=google_failed; the
// getMe inside carried no abort signal and no bound, so one hung
// cold-wake socket left the "Signing you in" spinner up forever —
// no error, no retry, no way out but manual navigation. Fix: bound
// the one-shot getMe via withTimeout + getMe(signal) (signal already
// plumbed to fetch by lat0553), same 15s per-attempt bound as
// refreshUser's getMe on the same endpoint. Semantics preserved:
// still one attempt (no retry loop — the callback's error path is
// the retry, via signing in again), token stored before getMe so
// the call is authenticated, success still stores user+tenant and
// returns user.id, and a timeout does NOT clear the stored token
// (it may be perfectly valid; refreshUser on boot/focus can still
// recover the session, exactly as any pre-existing getMe failure
// left it). A result landing after the stored token changed
// (logout / another login mid-flight) is discarded instead of
// overwriting the newer session, mirroring lat0553's stale guard.
// Auth mutations (login/signup/switch) stay unbounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

let core: any = null;
try {
  core = await import('../src/lib/poll-guard-core.ts');
} catch { /* asserted per-test */ }

test('core: one-shot hung getMe settles at the bound as REQUEST_TIMEOUT, exactly one call', async () => {
  assert.ok(core?.withTimeout, 'poll-guard-core must export withTimeout');
  let calls = 0;
  let sawSignal: AbortSignal | null = null;
  const attempt = core.withTimeout(40, undefined, (signal: AbortSignal) => {
    calls += 1;
    sawSignal = signal;
    return new Promise(() => {}); // hung socket, ignores the signal
  });
  await assert.rejects(attempt, (err: any) => err?.code === 'REQUEST_TIMEOUT',
    'timeout must reject so the callback .catch can navigate to the error page');
  assert.equal(calls, 1, 'one-shot stays one attempt — no hidden retry loop');
  assert.ok(sawSignal, 'abort signal must be handed to the attempt');
  assert.equal((sawSignal as unknown as AbortSignal).aborted, true,
    'signal must actually fire so the hung socket is torn down');
});

test('wiring: completeGoogleLogin bounds getMe via signal; success/failure semantics preserved', () => {
  const ctx = read('src/lib/auth-context.tsx');
  assert.match(ctx, /AUTH_GOOGLE_LOGIN_TIMEOUT_MS = 15_000/, 'one-shot bound must be named');
  const start = ctx.indexOf('const completeGoogleLogin');
  assert.ok(start >= 0, 'completeGoogleLogin must exist');
  const google = ctx.slice(start, ctx.indexOf('return (', start));
  assert.match(google, /storage\.setAuthSession\(token\);/, 'token stored first so getMe is authenticated');
  assert.match(google, /withTimeout\(\s*AUTH_GOOGLE_LOGIN_TIMEOUT_MS/, 'getMe must be bounded via withTimeout');
  assert.match(google, /authClient\.getMe\(signal\)/, 'abort signal must reach the getMe socket');
  assert.doesNotMatch(google, /authClient\.getMe\(\)/, 'no unbounded getMe left in completeGoogleLogin');
  // Stale-identity guard: a slow result must not overwrite a newer
  // session that replaced the stored token mid-flight.
  assert.match(google, /storage\.getToken\(\) !== token/, 'stale-token result must be discarded');
  // Timeout/failure must not clear the possibly-valid token:
  // refreshUser recovery stays possible, as before this fix.
  assert.doesNotMatch(google, /removeToken/, 'failure path must not clear the stored token');
  // Success path unchanged.
  assert.match(google, /storage\.setAuthSession\(token, user, tenant\);/, 'success still stores user+tenant');
  assert.match(google, /setUser\(user, tenant\);/, 'success still sets auth state');
  assert.match(google, /return user\.id;/, 'success still returns user.id for the scanned-site carry');
});

test('wiring: callback error path exists for the timeout to land in; mutations stay unbounded', () => {
  const page = read('src/pages/auth/GoogleCallbackPage.tsx');
  assert.match(page, /\.catch\(\(\) => navigate\('\/login\?error=google_failed'/,
    'a settled timeout must reach the existing google_failed navigation, not the spinner');
  const client = read('src/lib/auth-client.ts');
  assert.match(client, /getMe\(signal\?: AbortSignal\)/, 'getMe must accept an abort signal');
  assert.doesNotMatch(client, /login\([^)]*signal/, 'login stays unbounded');
  assert.doesNotMatch(client, /signup\([^)]*signal/, 'signup stays unbounded');
  assert.doesNotMatch(client, /switchWorkspace\([^)]*signal/, 'workspace switch stays unbounded');
});
