// Team3 2026-12-27 05:53 PKT — auth refreshUser hung-socket stall +
// focus duplicate-refresh storm.
// refreshUser looped up to 4 attempts of authClient.getMe(), but
// getMe's fetch carried no abort signal and no per-attempt bound:
// one cold-wake socket that never answers hung attempt 1 forever, so
// the retry loop never advanced, boot `loading` never cleared, and
// callers awaiting refreshUser (onboarding finish, verify-email,
// accept-invite) hung with it. The window-focus listener re-fired
// refreshUser unguarded, so every focus during the hang stacked
// another unbounded 4-attempt chain on the per-host pool; a slow
// chain landing after a workspace switch could also apply the old
// identity (or 401-remove the NEW token). Fix, same primitives as
// lat0232/0353/0432/0453: each attempt bounded via withTimeout with
// the signal reaching the socket (authClient.getMe(signal)), all
// triggers (boot, focus, explicit) join one SingleFlight keyed by
// the token, and a result whose token is no longer current is
// discarded. Semantics preserved: 4 attempts, 1s/2s/3s backoff,
// 401/403 still clears the session, a timeout is a retryable
// non-auth failure and never logs the user out by itself, and auth
// mutations (login/signup/switch/...) stay unbounded.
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

test('core: boot + focus triggers join one attempt; hung attempt settles at the bound and frees the key', async () => {
  assert.ok(core?.SingleFlight && core?.withTimeout, 'poll-guard-core must export SingleFlight + withTimeout');
  const flight = new core.SingleFlight();
  let calls = 0;
  const refresh = () => flight.run('refresh-user:tok', () =>
    core.withTimeout(40, undefined, () => {
      calls += 1;
      return new Promise(() => {}); // hung socket, ignores the signal
    }));
  const boot = refresh();
  const focus1 = refresh();
  const focus2 = refresh();
  assert.equal(boot, focus1, 'focus re-fire must join the in-flight refresh, not stack');
  assert.equal(boot, focus2, 'repeated focus must join, not stack');
  await assert.rejects(boot, (err: any) => err?.code === 'REQUEST_TIMEOUT');
  assert.equal(calls, 1, 'one socket for boot + both focus events');
  assert.equal(flight.inFlight('refresh-user:tok'), false, 'timeout must free the key so the next attempt/focus retries fresh');
});

test('wiring: refreshUser attempts are bounded, signal reaches getMe, triggers single-flighted by token', () => {
  const ctx = read('src/lib/auth-context.tsx');
  assert.match(ctx, /from '\.\/poll-guard-core'/, 'auth context must import the poll guard core');
  assert.match(ctx, /AUTH_REFRESH_TIMEOUT_MS = 15_000/, 'per-attempt bound must be named');
  const refresh = ctx.slice(ctx.indexOf('const refreshUser'), ctx.indexOf('useEffect(() => {\n    refreshUser();'));
  assert.match(refresh, /new SingleFlight\(\)|refreshFlightRef/, 'refresh must hold a single-flight guard');
  assert.match(refresh, /\.run\(`refresh-user:\$\{token\}`/, 'triggers must join one flight keyed by the current token');
  assert.match(refresh, /withTimeout\(\s*AUTH_REFRESH_TIMEOUT_MS/, 'each attempt must be bounded via withTimeout');
  assert.match(refresh, /authClient\.getMe\(signal\)/, 'abort signal must reach the getMe socket');
  assert.doesNotMatch(refresh, /authClient\.getMe\(\)/, 'no unbounded getMe left in refreshUser');
  // Retry/auth semantics preserved.
  assert.match(refresh, /attempt < 4/, 'four attempts stay');
  assert.match(refresh, /1000 \* \(attempt \+ 1\)/, '1s/2s/3s backoff stays');
  assert.match(refresh, /status === 401 \|\| status === 403/, 'only 401/403 count as auth errors (timeout never logs out)');
  // Stale-identity guard: a chain that started under an old token
  // must not apply its user or remove the new session's token.
  assert.match(refresh, /storage\.getToken\(\) !== token/, 'stale-token results must be discarded');
  // Focus listener still refreshes (freshness), now joining the flight.
  assert.match(ctx, /addEventListener\('focus', onFocus\)/, 'focus refresh stays');
});

test('wiring: authClient plumbs the signal to fetch; mutations stay unbounded', () => {
  const client = read('src/lib/auth-client.ts');
  assert.match(client, /getMe\(signal\?: AbortSignal\)/, 'getMe must accept an abort signal');
  assert.match(client, /signal,/, 'signal must reach the fetch call');
  // Login/signup/switch are user-initiated mutations: no client
  // timeout (abort does not cancel the server; retry could
  // double-apply), matching the lat0453 mutation rule.
  assert.doesNotMatch(client, /login\([^)]*signal/, 'login stays unbounded');
  assert.doesNotMatch(client, /signup\([^)]*signal/, 'signup stays unbounded');
  assert.doesNotMatch(client, /switchWorkspace\([^)]*signal/, 'workspace switch stays unbounded');
});
