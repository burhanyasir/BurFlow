// Team3 2026-12-27 03:53 PKT — useBackoffPolling hung load kills polling.
// The backoff poller is self-rescheduling: tick() awaits load() and only
// then schedules the next tick, so failure backoff engages only when a
// load settles. Its loaders (shell action-inbox bell every 60s on every
// dashboard page, useSessions/useAnalytics every 15s on Analytics) all
// fetch through fetchJson, which had no timeout and no signal at all.
// One cold-wake socket that never answers (not even 502) therefore froze
// the await forever: no next tick, no backoff, bell/analytics dead for
// the whole session — the lat0053 hung-socket class on the dashboard
// poller (Agent Inbox got single-flight+timeout in lat0232, widget
// config/history in lat0032/lat0053; this poller was left out). The
// initial load() also raced the first poll tick with no single-flight,
// so a slow first answer could overwrite a fresher poll result.
// Fix: withTimeout core (bound + abort signal, tick settles even if the
// load ignores the signal, cleanup so fast answers never abort late),
// fetchJson opt-in timeoutMs (mutations stay unbounded — client abort
// does not cancel the server, a retry could double-apply), poll reads
// bounded at DASHBOARD_POLL_TIMEOUT_MS, loaders single-flighted so
// initial/poll/reload join one attempt.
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('withTimeout: hung load settles at the bound as REQUEST_TIMEOUT and its signal aborts', async () => {
  assert.ok(core?.withTimeout, 'poll-guard-core must export withTimeout');
  let seenSignal: AbortSignal | null = null;
  const started = Date.now();
  await assert.rejects(
    core.withTimeout(40, undefined, (signal: AbortSignal) => {
      seenSignal = signal;
      return new Promise(() => {}); // hung socket, ignores the signal
    }),
    (err: any) => err?.code === 'REQUEST_TIMEOUT',
  );
  assert.ok(Date.now() - started < 1000, 'tick must settle near the bound, not hang');
  assert.equal(seenSignal!.aborted, true, 'the hung socket itself must be aborted');
});

test('withTimeout: fast answer resolves and never aborts late; outer abort is not a timeout', async () => {
  assert.ok(core?.withTimeout, 'poll-guard-core must export withTimeout');
  let seenSignal: AbortSignal | null = null;
  const value = await core.withTimeout(40, undefined, async (signal: AbortSignal) => {
    seenSignal = signal;
    return 'fresh';
  });
  assert.equal(value, 'fresh');
  await sleep(80);
  assert.equal(seenSignal!.aborted, false, 'cleanup must stop a late abort');

  const outer = new AbortController();
  const attempt = core.withTimeout(10_000, outer.signal, () => new Promise(() => {}));
  outer.abort();
  await assert.rejects(attempt, (err: any) => err?.code !== 'REQUEST_TIMEOUT');
});

test('self-rescheduling poll loop retries after a hung load instead of dying', async () => {
  assert.ok(core?.withTimeout, 'poll-guard-core must export withTimeout');
  // Mirror useBackoffPolling: await the attempt, then schedule the next.
  let calls = 0;
  const load = () => core.withTimeout(30, undefined, () => {
    calls += 1;
    return calls < 3 ? new Promise<boolean>(() => {}) : Promise.resolve(true);
  }).catch(() => false);
  let ok = false;
  for (let tick = 0; tick < 5 && !ok; tick += 1) {
    ok = await load();
    if (!ok) await sleep(10); // backoff wait between ticks
  }
  assert.equal(ok, true, 'polling must recover once the server answers');
  assert.equal(calls, 3, 'each hung attempt must settle so the next tick fires');
});

test('wiring: fetchJson honours opt-in timeoutMs, poll reads use it, mutations do not', () => {
  const hook = read('src/hooks/useConversationIntelligence.ts');
  assert.match(hook, /timeoutMs\?: number/, 'fetchJson options must accept timeoutMs');
  assert.match(hook, /withTimeout\(/, 'fetchJson must bound the attempt via the core');
  assert.match(hook, /DASHBOARD_POLL_TIMEOUT_MS = 30_000/, 'poll bound must be named and generous for cold wake');
  const sessions = hook.slice(hook.indexOf('export function useSessions'), hook.indexOf('export function useSessionDetail'));
  const analytics = hook.slice(hook.indexOf('export function useAnalytics'), hook.indexOf('export function useDashboard'));
  const inbox = hook.slice(hook.indexOf('export async function fetchActionInbox'));
  assert.match(sessions, /timeoutMs: DASHBOARD_POLL_TIMEOUT_MS/, 'sessions poll read must be bounded');
  assert.match(analytics, /timeoutMs: DASHBOARD_POLL_TIMEOUT_MS/, 'analytics poll read must be bounded');
  assert.match(inbox, /timeoutMs: DASHBOARD_POLL_TIMEOUT_MS/, 'action-inbox bell read must be bounded');
  // Mutations through the same fetchJson stay unbounded: aborting the
  // client does not cancel the server and a retry could double-apply.
  const mutations = hook.slice(hook.indexOf('export async function updateSessionStatus'), hook.indexOf('// ─── Leads'));
  assert.doesNotMatch(mutations, /timeoutMs/, 'session mutations must not gain a client timeout');
});

test('wiring: initial load, poll tick and reload join one single-flight attempt', () => {
  const hook = read('src/hooks/useConversationIntelligence.ts');
  assert.match(hook, /SingleFlight/, 'hook loaders must use the single-flight guard');
  const sessions = hook.slice(hook.indexOf('export function useSessions'), hook.indexOf('export function useSessionDetail'));
  const analytics = hook.slice(hook.indexOf('export function useAnalytics'), hook.indexOf('export function useDashboard'));
  assert.match(sessions, /\.run\('load'/, 'sessions load must be single-flighted');
  assert.match(analytics, /\.run\('load'/, 'analytics load must be single-flighted');
  const shell = read('src/components/dash/shell.tsx');
  assert.match(shell, /SingleFlight/, 'shell bell must use the single-flight guard');
  assert.match(shell, /\.run\('inbox'/, 'bell loadInbox must be single-flighted');
});
