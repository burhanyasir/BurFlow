// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { streamChat } from '../stream-client';

/**
 * fe1632 — widget package runs on tenant sites, so its console
 * output is visible in the tenant page's devtools / error
 * trackers. fe1553 closed the dashboard SyntaxError-snippet
 * channel; the widget still printed raw error material:
 *  - chat-ui config fetch: console.warn(err.message) — an ok +
 *    non-JSON config response makes response.json() throw a
 *    SyntaxError whose message embeds a raw-body snippet.
 *  - chat-ui Talk to Human: console.warn(err.message).
 *  - stream-client: console.error(fetch err object) and
 *    console.error(JSON data.error field).
 *  - stream-client onError frames carried err.message (JSON
 *    parse SyntaxError snippet, fetch/stream errors) to the
 *    consumer; chat-ui maps them to the generic localized
 *    bubble, but the frame itself must stay generic.
 * Fix: generic frames only in console + onError. The JSON
 * data.error intended copy still reaches onError untouched
 * (busy/quota sentinel mapping depends on server copy), it
 * just no longer prints to the tenant console. No i18n/RTL
 * strings change — user bubbles were already localized.
 */

const MARKER = 'RAW_BODY_MARKER_1632';

function syntaxErrorWithSnippet(): SyntaxError {
  try {
    JSON.parse(`<html>${MARKER}</html>`);
  } catch (err) {
    return err as SyntaxError;
  }
  throw new Error('unreachable');
}

function consoleText(spy: any): string {
  return spy.mock.calls
    .flat()
    .map((a: any) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a)))
    .join(' | ');
}

let widget: ChatWidget | null = null;
function mount(): ChatWidget {
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1',
    widgetToken: 'tok-1', tenantId: 'tenant-1',
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
});
afterEach(() => {
  widget?.destroy(); widget = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fe1632 widget console/onError raw error material', () => {
  it('config fetch ok+non-JSON: SyntaxError snippet stays out of console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('/api/widget/config')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => { throw syntaxErrorWithSnippet(); },
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    mount();
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    // SyntaxError snippet truncates the body, so assert on the
    // fragment that would survive truncation, not the full marker.
    expect(consoleText(warn)).not.toContain('RAW_BODY');
    expect(consoleText(warn)).not.toContain('is not valid JSON');
    expect(consoleText(warn)).toContain('Config fetch error');
    expect(consoleText(warn)).toContain('falling back to defaults');
  });

  it('Talk to Human fetch failure: err.message stays out of console.warn, bubble stays localized generic', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('request-human')) {
        return Promise.reject(new Error(`boom ${MARKER}`));
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    await (w as any).requestHumanAgent();
    expect(consoleText(warn)).not.toContain(MARKER);
    expect(consoleText(warn)).toContain('Talk to Human error');
    expect(document.querySelector('.cw-messages')!.textContent)
      .toContain('Connection error. Please try again.');
    expect(document.querySelector('.cw-messages')!.textContent).not.toContain(MARKER);
  });

  it('stream fetch rejection: err object out of console.error, onError generic', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = vi.fn(async () => { throw new Error(`boom ${MARKER}`); }) as any;
    const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete: vi.fn(), onError,
    } as any);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(consoleText(error)).not.toContain(MARKER);
    expect(consoleText(error)).toContain('Fetch error');
    expect(onError).toHaveBeenCalledWith('Network error');
  });

  it('stream HTTP error: JSON data.error out of console.error but onError copy untouched', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const intended = `Server intended copy ${MARKER}`;
    global.fetch = vi.fn(async () => ({
      ok: false, status: 400,
      headers: { get: () => 'application/json' },
      json: async () => ({ error: intended }),
    })) as any;
    const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete: vi.fn(), onError,
    } as any);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(consoleText(error)).not.toContain(MARKER);
    expect(consoleText(error)).toContain('400');
    // JSON intended copy untouched for the onError consumer.
    expect(onError).toHaveBeenCalledWith(intended);
  });

  it('stream ok JSON content-type + non-JSON body: SyntaxError snippet out of onError', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = vi.fn(async (url: string) => {
      if (String(url).includes('/stream')) {
        return {
          ok: true, status: 200,
          headers: { get: () => 'application/json' },
          json: async () => { throw syntaxErrorWithSnippet(); },
        };
      }
      return {
        ok: false, status: 400,
        headers: { get: () => 'application/json' },
        json: async () => ({}),
      };
    }) as any;
    const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete: vi.fn(), onError,
    } as any);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0][0])).not.toContain(MARKER);
    expect(onError).toHaveBeenCalledWith('Failed to parse JSON response');
  });

  it('stream reader failure: err.message out of onError, generic frame', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = vi.fn(async (url: string) => {
      if (String(url).includes('/stream')) {
        return {
          ok: true, status: 200,
          headers: { get: () => 'text/event-stream' },
          body: { getReader: () => { throw new Error(`boom ${MARKER}`); } },
          json: async () => ({}),
        };
      }
      return {
        ok: false, status: 400,
        headers: { get: () => 'application/json' },
        json: async () => ({}),
      };
    }) as any;
    const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete: vi.fn(), onError,
    } as any);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0][0])).not.toContain(MARKER);
    expect(onError).toHaveBeenCalledWith('Stream error');
  });
});
