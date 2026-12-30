// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** lat1053: the takeover SSE resubscribes after a stream settles
 *  (ops2353), but silence was unbounded — a half-open socket (proxy
 *  silently drops it, mobile network switch) never settles
 *  reader.read(), so sseConnected latched true forever, history
 *  polling idled at the 20s SSE-fallback cadence, and operator
 *  messages stopped arriving live with no reconnect ever running.
 *  The server heartbeats `: ping` every 15s, so 45s of silence
 *  (3 missed heartbeats) proves the path dead: idle-expire the
 *  attempt and let the ops2353 reconnect ladder run. Heartbeat
 *  chunks re-arm the bound. */
let widget: ChatWidget | undefined;
let fetchMock: any;
const encoder = new TextEncoder();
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
    pushRaw: (raw: string) => controller.enqueue(encoder.encode(raw)),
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

describe('lat1053 takeover SSE idle bound', () => {
  it('silent half-open stream idle-expires and resubscribes', async () => {
    const streams: Array<ReturnType<typeof openStream>> = [];
    stubFetch(() => { const s = openStream(); streams.push(s); return Promise.resolve(s.res); });
    // Fake timers first: the idle watchdog is armed at subscribe,
    // so it must be created under the fake clock.
    vi.useFakeTimers();
    const w = mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo('/api/chat/events')).toHaveLength(1);
    expect((w as any).sseConnected).toBe(true);

    // Silence: no heartbeat, no frames. 45s idle bound + reconnect
    // backoff (<= ~2.5s first failure) must produce a fresh attempt.
    await vi.advanceTimersByTimeAsync(50_000);
    expect(callsTo('/api/chat/events').length).toBeGreaterThanOrEqual(2);
    expect((w as any).sseConnected).toBe(true);
  });

  it('heartbeat pings re-arm the bound (healthy stream stays up)', async () => {
    const streams: Array<ReturnType<typeof openStream>> = [];
    stubFetch(() => { const s = openStream(); streams.push(s); return Promise.resolve(s.res); });
    vi.useFakeTimers();
    const w = mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo('/api/chat/events')).toHaveLength(1);

    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      streams[0].pushRaw(': ping\n\n');
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(callsTo('/api/chat/events')).toHaveLength(1);
    expect((w as any).sseConnected).toBe(true);
  });
});
