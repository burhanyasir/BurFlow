// Hunt 1053 LATENCY 2026-12-30 — SSE half-open idle unbounded.
//
// Both long-lived SSE clients (agent-inbox presence here, widget
// takeover in chat-ui) reconnect after a stream *settles* (ops0153 /
// ops2353), but neither bounded silence: a half-open socket (proxy
// silently drops the connection, mobile network switch, NAT state
// expiry) never settles reader.read(), so no reconnect ever runs.
// The server heartbeats `: ping` every 15s on both streams
// (takeover-events openSessionEventStream), so silence past a few
// heartbeats is proof the path is dead, not a quiet stream. For
// presence that meant the agent believed they still held takeovers
// on a dead stream; the fix idle-bounds each attempt (default 45s =
// 3 heartbeats, injectable here) and lets the existing reconnect
// ladder run. Heartbeat chunks re-arm the bound; the outer abort
// (unmount) stays terminal.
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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function streamResponse(readImpl: () => Promise<any>) {
  return {
    ok: true,
    status: 200,
    headers: { get: (_: string) => null },
    text: async () => '',
    body: { getReader: () => ({ read: readImpl, cancel: async () => {} }) },
  };
}

test('presence: silent half-open stream idle-expires and reconnects', async () => {
  assert.ok(core?.runAgentPresenceStream, 'agent-presence-core must export runAgentPresenceStream');
  let attempts = 0;
  const outer = new AbortController();
  const run = core.runAgentPresenceStream({
    // Headers arrive, then silence forever (half-open): read never settles.
    fetchStream: async () => { attempts += 1; return streamResponse(() => new Promise(() => {})); },
    sleep: async () => {},
    random: () => 0,
    idleTimeoutMs: 30,
  }, outer.signal);
  await wait(250);
  const seen = attempts;
  outer.abort();
  await Promise.race([run, wait(500)]);
  assert.ok(seen >= 2, `silent stream must idle-expire and reconnect (attempts=${seen})`);
});

test('presence: heartbeat chunks re-arm the idle bound (no reconnect while alive)', async () => {
  assert.ok(core?.runAgentPresenceStream);
  let attempts = 0;
  const outer = new AbortController();
  const run = core.runAgentPresenceStream({
    fetchStream: async () => {
      attempts += 1;
      // A `: ping` chunk every 10ms, well inside the 60ms idle bound.
      return streamResponse(async () => { await wait(10); return { done: false, value: new Uint8Array([58]) }; });
    },
    sleep: async () => {},
    random: () => 0,
    idleTimeoutMs: 60,
  }, outer.signal);
  await wait(220);
  const seen = attempts;
  outer.abort();
  await Promise.race([run, wait(500)]);
  assert.equal(seen, 1, 'a heartbeating stream must not be torn down');
});

test('presence: outer abort during silence stays terminal (unmount)', async () => {
  assert.ok(core?.runAgentPresenceStream);
  let attempts = 0;
  const outer = new AbortController();
  const run = core.runAgentPresenceStream({
    fetchStream: async () => { attempts += 1; return streamResponse(() => new Promise(() => {})); },
    sleep: async () => {},
    random: () => 0,
    idleTimeoutMs: 30,
  }, outer.signal);
  await wait(20);
  outer.abort();
  const settled = await Promise.race([run.then(() => true), wait(500).then(() => false)]);
  assert.equal(settled, true, 'run must resolve on outer abort even mid-silence');
  const seen = attempts;
  await wait(120);
  assert.equal(attempts, seen, 'no reconnect after unmount');
});

test('wiring: default idle bound is 3 server heartbeats on both SSE clients', () => {
  const presence = read('src/lib/agent-presence-core.ts');
  assert.match(presence, /PRESENCE_IDLE_TIMEOUT_MS = 45_000/,
    'presence default idle bound must be named (3 x 15s server heartbeat)');
  const chatUi = read('../engine/packages/widget/src/chat-ui.ts');
  assert.match(chatUi, /TAKEOVER_SSE_IDLE_TIMEOUT_MS = 45_000/,
    'widget takeover SSE idle bound must be named (3 x 15s server heartbeat)');
});
