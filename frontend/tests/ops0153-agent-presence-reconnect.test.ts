// Hunt 0153 OPS (2026-12-30) — agent-inbox presence SSE one-shot.
//
// openAgentEventStream fired ONE fetch and swallowed failure. The
// server holds human takeovers only while that stream is open and
// releases every held session to the AI after a 30s disconnect
// grace (AGENT_DISCONNECT_GRACE_MS) unless the agent reconnects —
// cancelAllPendingReleases exists for exactly that reconnect, but
// the dashboard client never made one. Any transient drop (deploy
// restart, proxy idle timeout, stream-cap 429) therefore handed
// the agent's live conversations back to the AI while the agent
// sat in the inbox believing they still held them; the 3s poll
// covers list updates, not presence. The fetch body was also never
// consumed, so even a clean server close was undetectable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

let core: any = null;
try {
  core = await import('../src/lib/agent-presence-core.ts');
} catch { /* asserted per-test */ }

const tick = () => new Promise((r) => setTimeout(r, 0));

function fakeStreamResponse(chunksBeforeEnd = 0, onRead?: () => void) {
  let reads = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: (_: string) => null },
    text: async () => '',
    body: {
      getReader: () => ({
        read: async () => {
          onRead?.();
          reads += 1;
          return reads <= chunksBeforeEnd
            ? { done: false, value: new Uint8Array([58]) }
            : { done: true, value: undefined };
        },
        cancel: async () => {},
      }),
    },
  };
}

function fakeErrorResponse(status: number, body: any, retryAfterHeader: string | null = null) {
  return {
    ok: false,
    status,
    headers: { get: (n: string) => (n.toLowerCase() === 'retry-after' ? retryAfterHeader : null) },
    text: async () => JSON.stringify(body),
    body: null,
  };
}

/** Sleep that records delays and resolves immediately. */
function recordingSleep(delays: number[]) {
  return async (ms: number) => { delays.push(ms); };
}

test('dropped presence stream reconnects well inside the 30s server grace', async () => {
  assert.ok(core?.runAgentPresenceStream, 'agent-presence-core must export runAgentPresenceStream');
  const controller = new AbortController();
  const delays: number[] = [];
  let calls = 0;
  const done = core.runAgentPresenceStream({
    fetchStream: async () => {
      calls += 1;
      if (calls === 1) return fakeStreamResponse(2); // lived, then server closed
      controller.abort();
      return fakeStreamResponse(0);
    },
    sleep: recordingSleep(delays),
    random: () => 0,
  }, controller.signal);
  await done;
  assert.equal(calls, 2, 'a dropped stream must resubscribe, not latch dead');
  assert.equal(delays.length, 1);
  assert.ok(delays[0] <= 2_000, `first reconnect must beat the 30s grace, got ${delays[0]}ms`);
});

test('network failure reconnects with growing backoff, capped', async () => {
  assert.ok(core?.runAgentPresenceStream);
  const controller = new AbortController();
  const delays: number[] = [];
  let calls = 0;
  const done = core.runAgentPresenceStream({
    fetchStream: async () => {
      calls += 1;
      if (calls >= 8) controller.abort();
      throw new Error('connection reset');
    },
    sleep: recordingSleep(delays),
    random: () => 0,
  }, controller.signal);
  await done;
  assert.ok(calls >= 8, `must keep retrying, got ${calls} attempts`);
  assert.ok(delays[1] > delays[0], 'backoff must grow');
  assert.ok(Math.max(...delays) <= 15_000, `backoff cap 15s, got ${Math.max(...delays)}`);
});

test('stream-cap 429 honours the coded retryAfterSeconds wait, then reconnects', async () => {
  assert.ok(core?.runAgentPresenceStream);
  const controller = new AbortController();
  const delays: number[] = [];
  let calls = 0;
  const done = core.runAgentPresenceStream({
    fetchStream: async () => {
      calls += 1;
      if (calls === 1) {
        return fakeErrorResponse(429, { error: 'Too many agent event streams', code: 'EVENT_STREAM_LIMIT', retryAfterSeconds: 30 });
      }
      controller.abort();
      return fakeStreamResponse(0);
    },
    sleep: recordingSleep(delays),
    random: () => 0,
  }, controller.signal);
  await done;
  assert.equal(calls, 2, '429 must not latch presence dead for the page session');
  assert.ok(delays[0] >= 30_000, `must honour server wait, got ${delays[0]}ms`);
});

test('401 does not hammer: retries only at the slow auth cadence', async () => {
  assert.ok(core?.runAgentPresenceStream);
  const controller = new AbortController();
  const delays: number[] = [];
  let calls = 0;
  const done = core.runAgentPresenceStream({
    fetchStream: async () => {
      calls += 1;
      if (calls >= 3) controller.abort();
      return fakeErrorResponse(401, { error: 'unauthorized' });
    },
    sleep: recordingSleep(delays),
    random: () => 0,
  }, controller.signal);
  await done;
  assert.ok(delays.every((d: number) => d >= 30_000), `auth retry must be slow, got ${delays}`);
});

test('abort during the reconnect wait stops the loop (unmount)', async () => {
  assert.ok(core?.runAgentPresenceStream);
  const controller = new AbortController();
  let calls = 0;
  const done = core.runAgentPresenceStream({
    fetchStream: async () => { calls += 1; throw new Error('down'); },
    sleep: () => new Promise(() => {}), // wait that never settles on its own
    random: () => 0,
  }, controller.signal);
  await tick();
  controller.abort();
  await done; // must resolve, not hang on the pending wait
  assert.equal(calls, 1, 'no reconnect after abort');
});

test('a stream that lived >=30s resets backoff; instant-close loops keep backing off', async () => {
  assert.ok(core?.runAgentPresenceStream);
  const controller = new AbortController();
  const delays: number[] = [];
  let clock = 0;
  let calls = 0;
  const done = core.runAgentPresenceStream({
    fetchStream: async () => {
      calls += 1;
      if (calls <= 2) throw new Error('down'); // attempt grows to 2
      if (calls === 3) return fakeStreamResponse(1, () => { clock += 31_000; }); // lived 31s
      controller.abort();
      return fakeStreamResponse(0);
    },
    sleep: recordingSleep(delays),
    now: () => clock,
    random: () => 0,
  }, controller.signal);
  await done;
  assert.equal(delays.length, 3);
  assert.ok(delays[2] <= 2_000, `long-lived stream must reset backoff, got ${delays[2]}ms`);
});

test('delay helper: retryAfter honoured but capped so a bogus wait cannot kill presence', () => {
  assert.ok(core?.agentPresenceReconnectDelayMs, 'core must export agentPresenceReconnectDelayMs');
  assert.ok(core.agentPresenceReconnectDelayMs(0, 9999, () => 0) <= 60_000);
  assert.ok(core.agentPresenceReconnectDelayMs(0, 30, () => 0) >= 30_000);
  assert.ok(core.agentPresenceReconnectDelayMs(0, undefined, () => 1) <= 2_000);
});

test('agent-api wires the reconnecting core with a fresh token per attempt', () => {
  const src = read('src/services/agent-api.ts');
  assert.match(src, /runAgentPresenceStream/, 'openAgentEventStream must use the reconnecting core');
  const open = src.slice(src.indexOf('openAgentEventStream'));
  assert.match(open, /storage\.getToken\(\)/, 'token must be re-read per attempt, not captured once');
  assert.doesNotMatch(open, /\.catch\(\(\) => \{\s*\/\/ Presence stream is best-effort/,
    'the old one-shot swallow must be gone');
});
