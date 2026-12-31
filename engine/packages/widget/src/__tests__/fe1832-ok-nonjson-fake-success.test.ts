// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { BehaviorTracker } from '../behavior';
import { readOkJson } from '../ok-json';

/**
 * fe1832 — widget twin of fe1753 (frontend ok+non-JSON fake {}
 * success). Overlap audit: every other widget fetch already parses
 * the body and fails honestly on a non-JSON ok body (config ->
 * defaults + warn, history poll -> false/backoff, public-token ->
 * connection error + retry, stream/jsonAttempt -> retry ladder /
 * onError). Three sites decided success on res.ok ALONE and never
 * read the body:
 *   - handoff submit (chat-ui): 200 + proxy HTML showed "Request
 *     sent", set the submitted flag and dropped the form — the
 *     lead never reached the server and could not be retried.
 *   - request-human (chat-ui): 200 + proxy HTML showed "request
 *     has been sent" although no handoff/alert was created.
 *   - behavior flush: 202 + proxy HTML counted events as sent and
 *     dropped them — visitor signals silently lost (owner
 *     dashboard undercounts, Burhan's main product).
 * All three endpoints answer JSON on success ({success:true},
 * {ok:true}, 202 {recorded}), so an ok response whose body is
 * empty or non-JSON is not our server answering. These tests stub
 * fetch with REAL Response objects (single-read body), like
 * fe1753: emptiness must be decided from a pre-parse clone, never
 * from a text() read after json() consumed the body.
 */

const RAW = '<html>502 Bad Gateway — upstream tenant stack /srv/app/db.js:42</html>';

let widget: ChatWidget | null = null;
let tracker: BehaviorTracker | null = null;

function mount(): ChatWidget {
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1',
    widgetToken: 'tok-1', tenantId: 'tenant-1',
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function mountWithForm(): ChatWidget {
  const w = mount();
  (w as any).maybeShowHandoffForm({ explicit: true });
  const email = document.querySelector('.cw-handoff-email') as HTMLInputElement;
  email.value = 'visitor@example.com';
  return w;
}

/** Real-Response fetch: `special` answers the matched URL, every
 *  other widget fetch (config poll etc.) gets a real JSON {}. */
function realFetch(match: string, special: () => Response) {
  return vi.fn((url: string) => Promise.resolve(
    String(url).includes(match)
      ? special()
      : new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  ));
}

beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
  delete (window as any).BurFlowConsent;
  window.history.replaceState({}, '', '/products/cooling-vest');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  widget?.destroy(); widget = null;
  tracker?.stop(); tracker = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fe1832 handoff submit ok+non-JSON is not fake success', () => {
  it('200 + HTML: honest error, form + email kept, no submitted flag, retry succeeds', async () => {
    let attempts = 0;
    vi.stubGlobal('fetch', realFetch('/api/widget/handoff', () => {
      attempts += 1;
      return attempts === 1
        ? new Response(RAW, { status: 200, headers: { 'Content-Type': 'text/html' } })
        : new Response(JSON.stringify({ success: true, handoffId: 'h1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    const w = mountWithForm();

    await (w as any).submitHandoff();
    const errEl = document.querySelector('.cw-handoff-error') as HTMLElement;
    expect(errEl.textContent).toContain('Something went wrong. Please try again.');
    expect(errEl.style.display).toBe('block');
    expect(document.body.textContent).not.toContain('Request sent');
    expect(document.body.textContent).not.toContain('Bad Gateway');
    expect((document.querySelector('.cw-handoff-email') as HTMLInputElement).value)
      .toBe('visitor@example.com');
    expect(sessionStorage.getItem((w as any).handoffSubmittedKey())).toBeNull();
    expect((w as any).handoffSubmitting).toBe(false);

    // The lead is not lost: an explicit retry really submits.
    await (w as any).submitHandoff();
    expect(attempts).toBe(2);
    expect(document.body.textContent).toContain('Request sent');
    expect(sessionStorage.getItem((w as any).handoffSubmittedKey())).toBe('1');
  });

  it('200 + truly empty body: honest error, never fake success', async () => {
    vi.stubGlobal('fetch', realFetch('/api/widget/handoff',
      () => new Response('', { status: 200 })));
    const w = mountWithForm();

    await (w as any).submitHandoff();
    expect(document.body.textContent).not.toContain('Request sent');
    expect((document.querySelector('.cw-handoff-error') as HTMLElement).style.display)
      .toBe('block');
    expect(sessionStorage.getItem((w as any).handoffSubmittedKey())).toBeNull();
    expect((w as any).handoffSubmitting).toBe(false);
  });

  it('200 + JSON success still succeeds (guard)', async () => {
    vi.stubGlobal('fetch', realFetch('/api/widget/handoff',
      () => new Response(JSON.stringify({ success: true, handoffId: 'h1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const w = mountWithForm();

    await (w as any).submitHandoff();
    expect(document.body.textContent).toContain('Request sent');
    expect(sessionStorage.getItem((w as any).handoffSubmittedKey())).toBe('1');
  });
});

describe('fe1832 request-human ok+non-JSON is not fake success', () => {
  it('200 + HTML: failure copy, no sent claim, latch released', async () => {
    vi.stubGlobal('fetch', realFetch('/api/support/request-human',
      () => new Response(RAW, { status: 200, headers: { 'Content-Type': 'text/html' } })));
    const w = mount();

    await (w as any).requestHumanAgent();
    const text = document.querySelector('.cw-messages')!.textContent || '';
    expect(text).toContain("wasn't able to reach a human");
    expect(text).not.toContain('request has been sent');
    expect(text).not.toContain('Bad Gateway');
    expect((w as any).humanRequestInFlight).toBe(false);
  });

  it('200 + empty body: failure copy, never fake sent', async () => {
    vi.stubGlobal('fetch', realFetch('/api/support/request-human',
      () => new Response('', { status: 200 })));
    const w = mount();

    await (w as any).requestHumanAgent();
    const text = document.querySelector('.cw-messages')!.textContent || '';
    expect(text).toContain("wasn't able to reach a human");
    expect(text).not.toContain('request has been sent');
    expect((w as any).humanRequestInFlight).toBe(false);
  });

  it('200 + JSON ok still sends (guard)', async () => {
    vi.stubGlobal('fetch', realFetch('/api/support/request-human',
      () => new Response(JSON.stringify({ ok: true, handoffId: 'h1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const w = mount();

    await (w as any).requestHumanAgent();
    expect(document.querySelector('.cw-messages')!.textContent)
      .toContain('request has been sent');
    expect((w as any).humanRequestInFlight).toBe(false);
  });
});

describe('fe1832 behavior flush ok+non-JSON does not drop events', () => {
  function startTracker(fetchMock: any): BehaviorTracker {
    // Consent-granted-only: flush cases exercise collection.
    (window as any).BurFlowConsent = 'granted';
    vi.stubGlobal('fetch', fetchMock);
    tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    } as any);
    tracker.start();
    return tracker;
  }

  it('202 + HTML: events requeued, next flush with real JSON sends them', async () => {
    let attempts = 0;
    const fetchMock = vi.fn(() => {
      attempts += 1;
      return Promise.resolve(attempts === 1
        ? new Response(RAW, { status: 202, headers: { 'Content-Type': 'text/html' } })
        : new Response(JSON.stringify({ recorded: 2 }),
          { status: 202, headers: { 'Content-Type': 'application/json' } }));
    });
    const t = startTracker(fetchMock);
    await t.flush();
    // page_view + product_view queued by start(); neither may be
    // counted sent or dropped on a proxy HTML 202.
    expect((t as any).sentCount).toBe(0);
    expect((t as any).queue.length).toBe(2);

    await t.flush();
    expect(attempts).toBe(2);
    expect((t as any).sentCount).toBe(2);
    expect((t as any).queue.length).toBe(0);
  });

  it('202 + empty body: events requeued, never counted sent', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('', { status: 202 })));
    const t = startTracker(fetchMock);
    await t.flush();
    expect((t as any).sentCount).toBe(0);
    expect((t as any).queue.length).toBe(2);
  });

  it('202 + JSON recorded still sends (guard)', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(
      new Response(JSON.stringify({ recorded: 2 }),
        { status: 202, headers: { 'Content-Type': 'application/json' } })));
    const t = startTracker(fetchMock);
    await t.flush();
    expect((t as any).sentCount).toBe(2);
    expect((t as any).queue.length).toBe(0);
  });
});

describe('fe1832 readOkJson empty-vs-invalid decision (real Response)', () => {
  it('distinguishes empty, non-JSON, JSON object, non-object JSON, http-error', async () => {
    // Real single-read bodies: a text() read after the failed
    // json() would reject and call the HTML body "empty" too.
    expect((await readOkJson(new Response('', { status: 200 }))).kind).toBe('empty');
    expect((await readOkJson(new Response(RAW, { status: 200 }))).kind).toBe('invalid');
    expect(await readOkJson(new Response('{"recorded":2}', { status: 202 })))
      .toEqual({ kind: 'json', data: { recorded: 2 } });
    expect((await readOkJson(new Response('null', { status: 200 }))).kind).toBe('invalid');
    expect((await readOkJson(new Response('[1,2]', { status: 200 }))).kind).toBe('invalid');
    expect((await readOkJson(new Response('{"error":"x"}', { status: 500 }))).kind)
      .toBe('http-error');
  });

  it('no-clone stubs keep working; abort mid-body rethrows', async () => {
    const stub = { ok: true, status: 200, json: async () => ({ ok: true }) } as any;
    expect((await readOkJson(stub)).kind).toBe('json');
    const aborting = {
      ok: true, status: 200,
      json: async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; },
    } as any;
    await expect(readOkJson(aborting)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
