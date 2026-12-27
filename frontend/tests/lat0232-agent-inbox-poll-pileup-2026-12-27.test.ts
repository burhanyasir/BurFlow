// Team3 2026-12-27 02:32 PKT — owner Agent Inbox poll pile-up.
// AgentInboxPage short-polls every 3s with a bare setInterval:
// refreshSessions() + refreshThread(selectedId) fire unconditionally,
// and apiClient.request had no timeout/signal at all. On a cold-wake
// socket that never answers (not even 502), every tick stacked two
// more hung GETs on the browser per-host connection pool — 40/min —
// until the pool starved the owner's own takeover/send actions on
// the same host, and slow responses landing out of order overwrote
// fresher sessions/thread state. Widget config/token/operator-history
// polls already got this class fixed (lat0032/lat2032/lat0053); the
// owner inbox poll was the remaining unguarded one.
// Fix: single-flight guard core (join in-flight, clear on settle) +
// per-attempt timeout signal core, wired into api-client (opt-in
// timeoutMs), agent-api poll reads, and the inbox page (hidden-tab
// tick skip + latest-thread-wins).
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

test('single-flight: 20 poll ticks on a hung fetch run it once, all join', async () => {
  assert.ok(core?.SingleFlight, 'poll-guard-core must export SingleFlight');
  const guard = new core.SingleFlight();
  let calls = 0;
  let release!: (v: string) => void;
  const hung = () => { calls += 1; return new Promise<string>((r) => { release = r; }); };
  const joined = Array.from({ length: 20 }, () => guard.run('sessions', hung));
  assert.equal(calls, 1, 'concurrent ticks must not stack hung fetches');
  assert.equal(guard.inFlight('sessions'), true);
  release('fresh');
  assert.deepEqual(await Promise.all(joined), Array(20).fill('fresh'));
  assert.equal(guard.inFlight('sessions'), false);
  // After settle the next tick fetches fresh — guard is not a latch.
  assert.equal(await guard.run('sessions', async () => { calls += 1; return 'next'; }), 'next');
  assert.equal(calls, 2);
});

test('single-flight: failure clears the slot so the next tick retries; keys are independent', async () => {
  assert.ok(core?.SingleFlight, 'poll-guard-core must export SingleFlight');
  const guard = new core.SingleFlight();
  let calls = 0;
  await assert.rejects(guard.run('sessions', async () => { calls += 1; throw new Error('cold wake'); }));
  assert.equal(await guard.run('sessions', async () => { calls += 1; return 'ok'; }), 'ok');
  assert.equal(calls, 2);
  // Sessions and thread polls must not block each other.
  let releaseThread!: (v: string) => void;
  const thread = guard.run('thread:1', () => new Promise<string>((r) => { releaseThread = r; }));
  assert.equal(await guard.run('sessions', async () => 'sessions-ok'), 'sessions-ok');
  releaseThread('thread-ok');
  assert.equal(await thread, 'thread-ok');
});

test('timeout signal: hung attempt aborts at the bound, fast answer never aborts late', async () => {
  assert.ok(core?.timeoutSignal, 'poll-guard-core must export timeoutSignal');
  const hung = core.timeoutSignal(30);
  assert.equal(hung.signal.aborted, false);
  await sleep(60);
  assert.equal(hung.signal.aborted, true, 'hung socket must be aborted at the bound');
  assert.equal(hung.timedOut(), true);
  hung.cleanup();

  const fast = core.timeoutSignal(30);
  fast.cleanup(); // settled fast: timer cleared
  await sleep(60);
  assert.equal(fast.signal.aborted, false, 'cleanup must stop a late abort');
  assert.equal(fast.timedOut(), false);

  // Outer (unmount) abort still propagates and is not a timeout.
  const outer = new AbortController();
  const linked = core.timeoutSignal(10_000, outer.signal);
  outer.abort();
  assert.equal(linked.signal.aborted, true);
  assert.equal(linked.timedOut(), false);
  linked.cleanup();
});

test('wiring: api-client honours opt-in timeoutMs, agent poll reads use it, mutations do not', () => {
  const api = read('src/lib/api-client.ts');
  assert.match(api, /timeoutMs\?: number/, 'RequestOptions must accept timeoutMs');
  assert.match(api, /timeoutSignal\(/, 'request must build a bounded signal');
  assert.match(api, /signal[,:}]/, 'fetch must receive the signal');
  const agent = read('src/services/agent-api.ts');
  assert.match(agent, /AGENT_POLL_TIMEOUT_MS/, 'agent-api must bound poll reads');
  const sessions = agent.slice(agent.indexOf('fetchSessions'), agent.indexOf('fetchMessages'));
  const messages = agent.slice(agent.indexOf('fetchMessages'), agent.indexOf('initiateTakeover'));
  assert.match(sessions, /timeoutMs/, 'fetchSessions must pass timeoutMs');
  assert.match(messages, /timeoutMs/, 'fetchMessages must pass timeoutMs');
  // Mutations stay unbounded: aborting the client does not cancel the
  // server, and a retry could double-send an agent message.
  const mutations = agent.slice(agent.indexOf('initiateTakeover'), agent.indexOf('openAgentEventStream'));
  assert.doesNotMatch(mutations, /timeoutMs/, 'takeover/release/send must not gain a client timeout');
});

test('wiring: inbox page single-flights both polls, skips hidden ticks, latest thread wins', () => {
  const page = read('src/pages/admin/agent/AgentInboxPage.tsx');
  assert.match(page, /SingleFlight/, 'page must use the single-flight guard');
  assert.match(page, /run\('sessions'/, 'sessions poll must be single-flighted');
  assert.match(page, /run\(`thread:/, 'thread poll must be single-flighted per conversation');
  assert.match(page, /visibilityState === 'hidden'/, 'hidden-tab ticks must not fetch');
  assert.match(page, /threadLatestRef/, 'a slow thread response must not overwrite a newer selection');
});
