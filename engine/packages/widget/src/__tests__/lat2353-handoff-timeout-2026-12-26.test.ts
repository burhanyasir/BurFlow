// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

/**
 * lat2353 — handoff submit had NO timeout.
 * submitHandoff sets handoffSubmitting (and aria-disables the
 * submit button), released only in the fetch's finally. A
 * cold-wake socket that never answers left the fetch unsettled
 * forever: lead form stuck in "submitting", no honest error
 * copy, and the latch blocked every retry for the whole session
 * — the lead was silently lost. The request must abort after a
 * bounded wait and take the existing network-error path,
 * releasing the latch with the form and typed values intact so
 * the visitor can retry exactly once per explicit submit.
 */

let widget: ChatWidget | null = null;
function mountWithForm(): ChatWidget {
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1',
    widgetToken: 'tok-1', tenantId: 'tenant-1',
  } as any);
  widget.mount();
  widget.toggle();
  (widget as any).maybeShowHandoffForm({ explicit: true });
  const email = document.querySelector('.cw-handoff-email') as HTMLInputElement;
  email.value = 'visitor@example.com';
  return widget;
}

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

function handoffCalls(fetchMock: any): any[] {
  return fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/api/widget/handoff'));
}

beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  widget?.destroy(); widget = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lat2353 handoff submit timeout (cold-wake hung socket)', () => {
  it('aborts a hung submit, shows network-error copy, releases latch, retry succeeds once', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('/api/widget/handoff')) {
        attempts += 1;
        if (attempts === 1) return hangUntilAbort(init);
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mountWithForm();

    const pending = (w as any).submitHandoff();
    await vi.advanceTimersByTimeAsync(0);
    expect(handoffCalls(fetchMock)).toHaveLength(1);
    expect((w as any).handoffSubmitting).toBe(true);
    expect(document.querySelector('.cw-handoff-submit')!.getAttribute('aria-disabled')).toBe('true');

    // A second submit while in flight must not duplicate the POST.
    await (w as any).submitHandoff();
    expect(handoffCalls(fetchMock)).toHaveLength(1);

    // Well past any sane bound, the hung submit must have settled
    // into the honest network-error copy with the latch released,
    // the form kept and the typed email intact for retry.
    await vi.advanceTimersByTimeAsync(60_000);
    await pending;
    const errEl = document.querySelector('.cw-handoff-error') as HTMLElement;
    expect(errEl.textContent).toContain('Network error. Please try again.');
    expect(errEl.style.display).toBe('block');
    expect((w as any).handoffSubmitting).toBe(false);
    expect(document.querySelector('.cw-handoff-submit')!.hasAttribute('aria-disabled')).toBe(false);
    expect((document.querySelector('.cw-handoff-email') as HTMLInputElement).value)
      .toBe('visitor@example.com');

    // Retry is no longer blocked by the latch and succeeds with
    // exactly one more POST (no duplicate submit).
    await (w as any).submitHandoff();
    expect(handoffCalls(fetchMock)).toHaveLength(2);
    expect(document.querySelector('.cw-handoff')?.textContent ?? document.body.textContent)
      .toContain('Request sent');
    expect((w as any).handoffSubmitting).toBe(false);
  });

  it('a fast success carries a signal that is not aborted afterwards (timer cleared)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('/api/widget/handoff')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mountWithForm();

    await (w as any).submitHandoff();
    expect(handoffCalls(fetchMock)).toHaveLength(1);
    const signal: AbortSignal | undefined = handoffCalls(fetchMock)[0][1]?.signal;
    expect(signal).toBeDefined();
    expect(document.body.textContent).toContain('Request sent');
    expect((w as any).handoffSubmitting).toBe(false);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(signal!.aborted).toBe(false);
    expect(handoffCalls(fetchMock)).toHaveLength(1); // no phantom retry
  });

  it('a fast HTTP failure still shows error copy and releases the latch', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('/api/widget/handoff')) {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mountWithForm();

    await (w as any).submitHandoff();
    const signal: AbortSignal | undefined = handoffCalls(fetchMock)[0][1]?.signal;
    expect(signal).toBeDefined();
    const errEl = document.querySelector('.cw-handoff-error') as HTMLElement;
    expect(errEl.textContent).toContain('Something went wrong. Please try again.');
    expect((w as any).handoffSubmitting).toBe(false);
    expect((document.querySelector('.cw-handoff-email') as HTMLInputElement).value)
      .toBe('visitor@example.com');
  });
});
