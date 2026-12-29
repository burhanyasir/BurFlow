// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { nextSseReconnectDelayMs } from '../poll-schedule';

/** ops2353: the takeover SSE subscription was one-shot. Any drop —
 *  deploy restart, proxy idle timeout, the per-IP stream-cap 429 —
 *  killed live operator delivery for the rest of the page session:
 *  sseConnected latched false, nothing ever resubscribed, and the
 *  visitor silently fell back to history polling until a remount or
 *  session rebind. The cap 429 even sent Retry-After: 30, which the
 *  widget never read. Fix contract: a dropped/failed stream
 *  resubscribes with jittered exponential backoff, a 429 waits at
 *  least the server's Retry-After, terminal auth/gate refusals
 *  (401/403) do not hammer, and unmount cancels a pending reconnect. */
let widget: ChatWidget | undefined;
let fetchMock: any;
const encoder = new TextEncoder();
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};
const callsTo = (frag: string) =>
  fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes(frag));

function mount() {
  widget = new ChatWidget({
    apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
    sessionId: 'sess-1', tenantId: 'tenant-1', widgetToken: 'tok-1',
    starterOptions: ['See pricing'],
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
}
function stubFetch(eventsHandler: (n: number) => Promise<any>) {
  let n = 0;
  fetchMock = vi.fn((url: string) => {
    const u = String(url);
    if (u.includes('/api/chat/events')) return eventsHandler(++n);
    if (u.includes('/api/chat/history')) {
      return Promise.resolve({ ok: true, json: async () => ({ messages: [] }) });
    }
    return Promise.resolve({ ok: true, json: async () => ({ companyName: 'BrandCo' }) });
  });
  vi.stubGlobal('fetch', fetchMock);
}
const openStream = () => {
  let controller!: ReadableStreamDefaultController;
  const body = new ReadableStream({ start(c) { controller = c; } });
  return {
    res: { ok: true, status: 200, body },
    push: (event: any) => controller.enqueue(
      encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
    close: () => { try { controller.close(); } catch { /* already closed */ } },
  };
};

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  vi.useRealTimers();
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ops2353 SSE reconnect delay', () => {
  it('backs off exponentially with a cap, jittered', () => {
    const mid = () => 0.5;
    expect(nextSseReconnectDelayMs({ consecutiveFailures: 1 }, mid)).toBe(2_000);
    expect(nextSseReconnectDelayMs({ consecutiveFailures: 2 }, mid)).toBe(4_000);
    expect(nextSseReconnectDelayMs({ consecutiveFailures: 3 }, mid)).toBe(8_000);
    expect(nextSseReconnectDelayMs({ consecutiveFailures: 20 }, mid)).toBe(60_000);
    expect(nextSseReconnectDelayMs({ consecutiveFailures: 1 }, () => 0)).toBe(1_500);
    expect(nextSseReconnectDelayMs({ consecutiveFailures: 1 }, () => 1)).toBe(2_500);
  });
  it('never reconnects sooner than the server Retry-After', () => {
    expect(nextSseReconnectDelayMs(
      { consecutiveFailures: 1, retryAfterSeconds: 30 }, () => 0)).toBe(30_000);
    expect(nextSseReconnectDelayMs(
      { consecutiveFailures: 1, retryAfterSeconds: 9999 }, () => 0.5)).toBe(300_000);
    expect(nextSseReconnectDelayMs(
      { consecutiveFailures: 1, retryAfterSeconds: -5 }, () => 0.5)).toBe(2_000);
  });
});

describe('ops2353 takeover SSE resubscribes after a drop', () => {
  it('stream ends (deploy restart) -> reconnects and delivers again', async () => {
    const streams: Array<ReturnType<typeof openStream>> = [];
    stubFetch(() => { const s = openStream(); streams.push(s); return Promise.resolve(s.res); });
    const w = mount();
    await flush();
    expect(callsTo('/api/chat/events')).toHaveLength(1);
    expect((w as any).sseConnected).toBe(true);

    vi.useFakeTimers();
    streams[0].close();
    await vi.advanceTimersByTimeAsync(0);
    expect((w as any).sseConnected).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(callsTo('/api/chat/events')).toHaveLength(2);
    expect((w as any).sseConnected).toBe(true);
    streams[1].push({
      type: 'OPERATOR_MESSAGE',
      payload: { content: 'Back live', sequenceNumber: 1, id: 'op-1' },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect((w as any).messages.map((m: any) => m.content)).toContain('Back live');
  });

  it('429 stream cap -> waits the server Retry-After before resubscribing', async () => {
    const s = openStream();
    stubFetch((n) => Promise.resolve(n === 1
      ? {
          ok: false, status: 429, body: null,
          headers: { get: (h: string) => (h.toLowerCase() === 'retry-after' ? '30' : null) },
          json: async () => ({ code: 'EVENT_STREAM_LIMIT', retryAfterSeconds: 30 }),
        }
      : s.res));
    // Fake timers first: the 429 settles during mount, so the
    // reconnect timer must be created under the fake clock.
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo('/api/chat/events')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(callsTo('/api/chat/events')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(callsTo('/api/chat/events')).toHaveLength(2);
  });

  it('terminal 403 gate refusal -> no reconnect hammering', async () => {
    stubFetch(() => Promise.resolve({
      ok: false, status: 403, body: null,
      headers: { get: () => null },
      json: async () => ({ code: 'WIDGET_PAUSED' }),
    }));
    mount();
    await flush();
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(callsTo('/api/chat/events')).toHaveLength(1);
  });

  it('unmount cancels a pending reconnect', async () => {
    const s = openStream();
    stubFetch(() => Promise.resolve(s.res));
    const w = mount();
    await flush();
    vi.useFakeTimers();
    s.close();
    await vi.advanceTimersByTimeAsync(0);
    w.unmount();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(callsTo('/api/chat/events')).toHaveLength(1);
  });
});
