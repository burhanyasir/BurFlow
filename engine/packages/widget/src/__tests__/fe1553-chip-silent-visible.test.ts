// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1553 (VM visual 2026-12-28, WagBreeze): a teaser chip click
 *  closed the teaser and no bot reply ever came. Source class: every
 *  programmatic prompt path (teaser option, in-chat chip, product-card
 *  ask, action button) staged its text by OVERWRITING the composer and
 *  calling send(), whose blocked branches are silent or SR-only:
 *   - isStreaming: chip/card handlers return with no feedback at all;
 *     send() itself returns silently. The teaser is already dismissed
 *     (and the proactive outcome recorded "clicked"), the widget opens,
 *     and a sighted visitor sees nothing happen.
 *   - cross-tab send lock: only the sr-only announcer speaks; a sighted
 *     visitor sees the teaser close and no reply/explanation.
 *   - an unsent composer draft is destroyed by the overwrite even when
 *     the chip does send.
 *  Fix contract: programmatic prompts send directly without touching
 *  the composer; a blocked prompt shows a VISIBLE busy notice (+ SR
 *  announce) and stages its text in the composer only when empty, so
 *  retry is one tap and a draft is never destroyed. */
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

function baseFetch(extra?: (url: string, opts: any) => any) {
  return vi.fn(async (url: string, opts: any = {}) => {
    const u = String(url);
    const handled = extra?.(u, opts);
    if (handled) return handled;
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/chat/stream')) {
      return { ok: true, headers: { get: () => 'text/event-stream' },
        body: streamOf([{ type: 'complete', fullContent: 'Sure — here is the answer.', turnId: 't1' }]) };
    }
    if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

const streamCalls = () =>
  fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/api/chat/stream'));
const composer = () => document.querySelector('.cw-input') as HTMLTextAreaElement;
const busyNotice = () => document.querySelector('.cw-busy-notice') as HTMLElement | null;
const teaserOption = (text: string) =>
  [...document.querySelectorAll('.cw-preopen-option')]
    .find((el) => el.textContent?.includes(text)) as HTMLButtonElement;

function mount(extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({
    apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
    starterOptions: ['See pricing', 'Book a demo'],
    ...extra,
  } as any);
  widget.mount();
  return widget;
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  fetchMock = baseFetch();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('fe1553 chip-silent: blocked prompt is visible, draft survives', () => {
  it('teaser chip while a turn is streaming: visible busy notice, text staged, no second send', async () => {
    fetchMock = baseFetch((u) => {
      if (u.includes('/api/chat/stream')) return new Promise(() => {}); // hangs: turn in flight
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    w.toggle();
    composer().value = 'price?';
    w.send();
    expect(streamCalls()).toHaveLength(1);
    w.toggle(); // close mid-stream; teaser can still appear
    (w as any).showProactivePrompt({
      trigger: 'hesitation', pageType: 'pricing', variant: 'a',
      message: 'Need a hand?', options: ['See pricing', 'Book a demo'],
    });
    teaserOption('See pricing').click();
    await vi.waitFor(() => expect(busyNotice()).toBeTruthy());
    expect(busyNotice()!.textContent).toMatch(/handling a lot of chats/);
    await vi.waitFor(() => expect(document.querySelector('.cw-sr-announcer')?.textContent)
      .toMatch(/handling a lot of chats/));
    // Widget opened, chip text staged for one-tap retry, nothing sent twice.
    expect(document.querySelector('.cw-container')).toBeTruthy();
    expect(composer().value).toBe('See pricing');
    expect(streamCalls()).toHaveLength(1);
    expect(w.getMessages().filter((m) => m.role === 'user').map((m) => m.content))
      .toEqual(['price?']);
  });

  it('teaser chip sends without destroying an unsent composer draft', async () => {
    const w = mount();
    w.toggle();
    composer().value = 'my half-typed question';
    w.toggle(); // close with draft unsent
    (w as any).showProactivePrompt({
      trigger: 'hesitation', pageType: 'pricing', variant: 'a',
      message: 'Need a hand?', options: ['See pricing'],
    });
    teaserOption('See pricing').click();
    await vi.waitFor(() => expect(streamCalls()).toHaveLength(1));
    await vi.waitFor(() => expect(
      w.getMessages().some((m) => m.content.includes('here is the answer')),
    ).toBe(true));
    expect(w.getMessages().filter((m) => m.role === 'user').map((m) => m.content))
      .toEqual(['See pricing']);
    expect(composer().value).toBe('my half-typed question');
  });

  it('in-chat chip while streaming: visible busy notice instead of silent return', async () => {
    fetchMock = baseFetch((u) => {
      if (u.includes('/api/chat/stream')) return new Promise(() => {});
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    w.toggle();
    composer().value = 'price?';
    w.send();
    expect(streamCalls()).toHaveLength(1);
    const msgEl = document.querySelector('[data-message-id]') as HTMLDivElement;
    (w as any).renderMessageChips(msgEl, [], ['Book a demo']);
    (document.querySelector('.cw-chip') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(busyNotice()).toBeTruthy());
    expect(busyNotice()!.textContent).toMatch(/handling a lot of chats/);
    expect(streamCalls()).toHaveLength(1);
  });

  it('other-tab lock: chip click shows a visible busy notice, payload staged', async () => {
    const w = mount({ sessionId: 'sess-fe1553' });
    w.toggle();
    window.localStorage.setItem('cw_send_lock_sess-fe1553', JSON.stringify({
      owner: 'some-other-tab', expiresAt: Date.now() + 60_000,
      idempotencyKey: 'w-other', textHash: '6:price?',
    }));
    (document.querySelector('.cw-chip') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(busyNotice()).toBeTruthy());
    expect(busyNotice()!.textContent).toMatch(/handling a lot of chats/);
    expect(composer().value).toBe('See pricing');
    expect(streamCalls()).toHaveLength(0);
  });

  it('guard: normal teaser chip still sends and the reply lands', async () => {
    const w = mount();
    (w as any).showProactivePrompt({
      trigger: 'hesitation', pageType: 'pricing', variant: 'a',
      message: 'Need a hand?', options: ['Book a demo'],
    });
    teaserOption('Book a demo').click();
    await vi.waitFor(() => expect(streamCalls()).toHaveLength(1));
    await vi.waitFor(() => expect(
      w.getMessages().some((m) => m.content.includes('here is the answer')),
    ).toBe(true));
    expect(busyNotice()).toBeFalsy();
  });
});
