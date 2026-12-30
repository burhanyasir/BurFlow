// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe0453 hunt: chip+typed parity break on the 2000-char limit.
 *  Typed send() refuses >2000 locally with the localized too_long
 *  copy and keeps the text for shortening. Every programmatic prompt
 *  (suggested-option chip, quick-reply payload, CTA, pre-open option)
 *  funnels through sendPromptText, which had NO length guard: an
 *  over-limit option/payload (server ui_state is unbounded widget-side;
 *  fe1953 made chips send the full untruncated text) was sent as-is,
 *  earned a server rejection / unavailable bubble, and its Try again
 *  replayed the same doomed over-limit turn forever.
 *  Fix contract: sendPromptText applies the same 2000 cap as typed —
 *  nothing sent/queued, no user bubble, localized too_long notice
 *  visible + announced, prompt staged in an empty composer (counter
 *  shows the overage, send disabled) so it can be shortened, and an
 *  existing draft is never overwritten. Exactly 2000 still sends. */
let widget: ChatWidget | undefined;
let fetchMock: any;

function streamOf(events: any[]) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  fetchMock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/chat/stream')) {
      return { ok: true, headers: { get: () => 'text/event-stream' },
        body: streamOf([{ type: 'complete', fullContent: 'Answer.', turnId: 't1' }]) };
    }
    if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
});

function mount(extra: any = {}) {
  widget = new ChatWidget({
    apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
    starterOptions: ['See pricing'], ...extra,
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

const sentMessages = () => fetchMock.mock.calls
  .filter((c: any[]) => String(c[0]).includes('/api/chat/stream'))
  .map((c: any[]) => JSON.parse(c[1].body).message);

function renderOptionChip(w: ChatWidget, option: string) {
  const msgEl = document.querySelector('.cw-message-assistant') as HTMLDivElement;
  (w as any).renderMessageChips(msgEl, [], [option]);
  return msgEl.querySelector('.cw-chip') as HTMLButtonElement;
}

const composer = () => document.querySelector('textarea') as HTMLTextAreaElement;

describe('fe0453 chip over-limit parity', () => {
  it('over-limit chip option is not sent; staged in empty composer with too_long notice', async () => {
    const w = mount();
    const option = 'x'.repeat(2001);
    renderOptionChip(w, option).click();
    await new Promise((r) => setTimeout(r, 30));
    expect(sentMessages()).toEqual([]);
    expect(w.getMessages().filter((m) => m.role === 'user')).toEqual([]);
    expect(composer().value).toBe(option);
    expect(document.body.textContent).toContain('2001/2000');
    const notice = document.querySelector('.cw-busy-notice') as HTMLElement;
    expect(notice?.textContent).toContain('too long');
    const sendBtn = [...document.querySelectorAll('button')]
      .find((b) => b.getAttribute('aria-label') === 'Send message') as HTMLButtonElement;
    expect(sendBtn?.disabled).toBe(true);
  });

  it('over-limit chip never overwrites an existing draft', async () => {
    const w = mount();
    composer().value = 'my unsent draft';
    renderOptionChip(w, 'y'.repeat(2500)).click();
    await new Promise((r) => setTimeout(r, 30));
    expect(sentMessages()).toEqual([]);
    expect(composer().value).toBe('my unsent draft');
    expect(document.querySelector('.cw-busy-notice')?.textContent).toContain('too long');
  });

  it('exactly-2000 chip option still sends (boundary parity with typed)', async () => {
    const w = mount();
    const option = 'z'.repeat(2000);
    renderOptionChip(w, option).click();
    await vi.waitFor(() => expect(sentMessages()).toEqual([option]));
  });

  it('RTL locale: too_long notice carries dir=rtl and localized copy', async () => {
    const w = mount({ locale: 'ar' });
    renderOptionChip(w, 'x'.repeat(2001)).click();
    await new Promise((r) => setTimeout(r, 30));
    expect(sentMessages()).toEqual([]);
    const notice = document.querySelector('.cw-busy-notice') as HTMLElement;
    expect(notice?.getAttribute('dir')).toBe('rtl');
    expect(notice?.textContent).not.toContain('too long');
    expect(notice?.textContent?.length).toBeGreaterThan(0);
  });
});
