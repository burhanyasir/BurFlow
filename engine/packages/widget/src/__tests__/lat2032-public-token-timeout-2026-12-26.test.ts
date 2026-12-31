// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * lat2032 — public-token exchange had NO timeout.
 * The tenant-id embed mounts the bubble immediately and exchanges
 * the tenant id for a widget token in the background. A failed
 * exchange (503 / network throw) already surfaced a visible
 * connection-error state and scheduled a 60s retry, but a
 * cold-wake socket that simply never answers (proxy holds the
 * connection, no 502 yet) left the fetch unsettled forever:
 * no token (queued visitor sends never flush, behavior events
 * never leave), no error state, and no retry ever scheduled —
 * a silent dead bubble for the whole session. Same class on the
 * pre-expiry refresh: a hung refresh meant the token expired
 * with no retry. The exchange must abort after a bounded wait
 * and take the existing error + retry path. A hung response
 * BODY (headers arrived, json never completes) is the same
 * defect and must abort too.
 */

/** A fetch that hangs until its AbortSignal fires, like a real
 *  fetch against a socket that never answers. No signal = hangs
 *  forever (the pre-fix behaviour). */
function hangUntilAbort(init: any): Promise<never> {
  return new Promise((_resolve, reject) => {
    const signal: AbortSignal | undefined = init?.signal;
    if (!signal) return; // never settles
    if (signal.aborted) { reject(new Error('aborted')); return; }
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
}

function tokenCalls(fetchMock: any): any[] {
  return fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/api/widget/public-token'));
}

beforeEach(() => {
  document.body.innerHTML = '';
  const script = document.createElement('script');
  script.src = '/widget/widget.js';
  script.setAttribute('data-tenant-id', 'demo-tenant');
  document.body.appendChild(script);
  try {
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
  } catch { /* jsdom may expose a non-configurable getter */ }
  window.localStorage.clear();
  delete (window as any).__CURRENT_WIDGET;
  delete (window as any).__BurFlowWidgetInstance;
});

afterEach(() => {
  const widget = (window as any).__CURRENT_WIDGET || (window as any).__BurFlowWidgetInstance;
  if (widget && typeof widget.destroy === 'function') widget.destroy();
  else if (widget && typeof widget.unmount === 'function') widget.unmount();
  delete (window as any).__CURRENT_WIDGET;
  delete (window as any).__BurFlowWidgetInstance;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('lat2032 public-token exchange timeout (cold-wake hung socket)', () => {
  it('aborts a hung exchange, shows the error state, and the scheduled retry delivers a token', async () => {
    vi.useFakeTimers();
    let tokenAttempts = 0;
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('/api/widget/public-token')) {
        tokenAttempts += 1;
        if (tokenAttempts === 1) return hangUntilAbort(init);
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({ token: 'retry-token', tenantId: 'demo-tenant', expiresIn: 1800 }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ messages: [] }) });
    });
    vi.stubGlobal('fetch', fetchMock);

    await import('../index');
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.cw-bubble')).toBeTruthy();
    expect(tokenCalls(fetchMock)).toHaveLength(1);

    // Past the 15s exchange bound, the hung exchange must have
    // settled into the visible error state instead of hanging
    // silently (chip 0232 bound; was 30s + flat 60s retry).
    await vi.advanceTimersByTimeAsync(16_000);
    expect(document.querySelector('.cw-connection-error')).toBeTruthy();

    // The fast first retry (5s ladder, chip 0232) must deliver a
    // token, clearing the error state — inside a queued first
    // chip's 25s watchdog.
    await vi.advanceTimersByTimeAsync(6_000);
    expect(tokenCalls(fetchMock).length).toBeGreaterThanOrEqual(2);
    const widget = (window as any).__CURRENT_WIDGET;
    expect(widget.config.widgetToken).toBe('retry-token');
    expect(document.querySelector('.cw-connection-error')).toBeFalsy();
  });

  it('aborts when response headers arrive but the body never completes', async () => {
    vi.useFakeTimers();
    let tokenAttempts = 0;
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('/api/widget/public-token')) {
        tokenAttempts += 1;
        if (tokenAttempts === 1) {
          return Promise.resolve({
            ok: true, status: 200,
            json: () => hangUntilAbort(init),
          });
        }
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({ token: 'retry-token', tenantId: 'demo-tenant', expiresIn: 1800 }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ messages: [] }) });
    });
    vi.stubGlobal('fetch', fetchMock);

    await import('../index');
    await vi.advanceTimersByTimeAsync(16_000);
    expect(document.querySelector('.cw-connection-error')).toBeTruthy();

    await vi.advanceTimersByTimeAsync(6_000);
    expect(tokenCalls(fetchMock).length).toBeGreaterThanOrEqual(2);
    const widget = (window as any).__CURRENT_WIDGET;
    expect(widget.config.widgetToken).toBe('retry-token');
  });

  it('a fast success carries a signal that is not aborted afterwards (timer cleared)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('/api/widget/public-token')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({ token: 'fast-token', tenantId: 'demo-tenant', expiresIn: 1800 }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ messages: [] }) });
    });
    vi.stubGlobal('fetch', fetchMock);

    await import('../index');
    await vi.advanceTimersByTimeAsync(0);
    const widget = (window as any).__CURRENT_WIDGET;
    expect(widget.config.widgetToken).toBe('fast-token');
    expect(tokenCalls(fetchMock)).toHaveLength(1);
    const signal: AbortSignal | undefined = tokenCalls(fetchMock)[0][1]?.signal;
    expect(signal).toBeDefined();

    await vi.advanceTimersByTimeAsync(120_000);
    expect(signal!.aborted).toBe(false);
    // No phantom retry: the pre-expiry refresh is ~28 minutes out.
    expect(tokenCalls(fetchMock)).toHaveLength(1);
    expect(document.querySelector('.cw-connection-error')).toBeFalsy();
  });
});
