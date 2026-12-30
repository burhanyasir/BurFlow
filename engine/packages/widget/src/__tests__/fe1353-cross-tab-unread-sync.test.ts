// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe1353 hunt (cross-tab unread): handleStorageSync merged another
 *  tab's turns by pushing + rendering directly, bypassing addMessage
 *  — the only place unreadCount increments — and the body-level SR
 *  announcer. So a visitor chatting in tab A while tab B's widget sat
 *  closed got no unread badge and no announcement in tab B for the
 *  assistant/operator replies, even though the same replies arriving
 *  via stream/poll in tab B badge + announce. Synced assistant turns
 *  must count like local ones while closed (visitor's own synced
 *  turns and the adopted greeting never count), duplicates must not
 *  double-count, and an open widget must not badge. */
const streamChatMock = vi.hoisted(() => vi.fn());
vi.mock('../stream-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stream-client')>();
  return { ...actual, streamChat: streamChatMock };
});

import { ChatWidget } from '../chat-ui';

let widgets: ChatWidget[] = [];
const SESSION = 'session_xtab1353';
const MSG_KEY = `cw_msgs_${SESSION}`;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  streamChatMock.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  }));
});

afterEach(() => {
  widgets.forEach((w) => w.destroy?.());
  widgets = [];
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
});

function mountClosed() {
  const widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'tenant-xtab', apiKey: 'key-1',
    sessionId: SESSION, greeting: 'Hi!',
  } as any);
  widgets.push(widget);
  widget.mount();
  return widget;
}

/** Deliver another tab's transcript write as the browser would:
 *  storage already reflects the write when the event fires. */
function syncTranscript(messages: Array<Record<string, unknown>>) {
  const raw = JSON.stringify(messages);
  window.localStorage.setItem(MSG_KEY, raw);
  window.dispatchEvent(new StorageEvent('storage', { key: MSG_KEY, newValue: raw }));
}

function badge() {
  return document.querySelector('.cw-bubble-badge') as HTMLElement;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('fe1353 cross-tab sync unread badge + announcement', () => {
  it('closed widget badges synced assistant + operator replies, not the visitor turn', async () => {
    mountClosed();
    syncTranscript([
      { id: 'm-user-1', role: 'user', content: 'Price?', timestamp: 1000 },
      { id: 'm-asst-1', role: 'assistant', content: 'It is A$59.95.', timestamp: 2000 },
      { id: 'm-agent-1', role: 'assistant', content: 'Operator here.', timestamp: 3000, sender: 'agent', sequenceNumber: 1 },
    ]);
    expect(badge().textContent).toBe('2');
    expect(badge().style.display).toBe('flex');
    expect(document.querySelector('.cw-bubble')?.getAttribute('aria-label'))
      .toContain('2 unread messages');
    await sleep(90);
    expect(document.querySelector('.cw-sr-announcer')?.textContent)
      .toContain('Operator here.');
  });

  it('adopted greeting into a never-opened widget does not count as unread', () => {
    mountClosed();
    syncTranscript([
      { id: 'm-welcome', role: 'assistant', content: 'Hi!', timestamp: 1000 },
      { id: 'm-user-1', role: 'user', content: 'Price?', timestamp: 2000 },
      { id: 'm-asst-1', role: 'assistant', content: 'It is A$59.95.', timestamp: 3000 },
    ]);
    expect(badge().textContent).toBe('1');
    expect(document.querySelector('.cw-bubble')?.getAttribute('aria-label'))
      .toContain('1 unread message');
  });

  it('open widget does not badge synced replies (guard)', () => {
    const widget = mountClosed();
    widget.toggle();
    syncTranscript([
      { id: 'm-user-1', role: 'user', content: 'Price?', timestamp: 1000 },
      { id: 'm-asst-1', role: 'assistant', content: 'It is A$59.95.', timestamp: 2000 },
    ]);
    expect((widget as any).unreadCount).toBe(0);
  });

  it('re-delivering the same transcript does not double-count (guard)', () => {
    mountClosed();
    const transcript = [
      { id: 'm-user-1', role: 'user', content: 'Price?', timestamp: 1000 },
      { id: 'm-asst-1', role: 'assistant', content: 'It is A$59.95.', timestamp: 2000 },
    ];
    syncTranscript(transcript);
    syncTranscript(transcript);
    expect(badge().textContent).toBe('1');
  });
});
