// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe1753 hunt (stale unread on reset): startFreshConversation never
 *  cleared unreadCount, and the fresh welcome it adds goes through
 *  addMessage, which badges every assistant message while closed.
 *  So a reset adopted from another tab (fe0253) into a closed widget
 *  kept the OLD conversation's unread count and added one more for
 *  the greeting itself — the launcher announced e.g. "3 unread
 *  messages" for a brand-new conversation containing only the
 *  welcome the visitor's own reset created. A greeting never counts
 *  as unread (fe1353), and a fresh conversation owns no stale badge. */
const streamChatMock = vi.hoisted(() => vi.fn());
vi.mock('../stream-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stream-client')>();
  return { ...actual, streamChat: streamChatMock };
});

import { ChatWidget } from '../chat-ui';

let widgets: ChatWidget[] = [];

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

/** Mount closed, session identity owned by storage (not host-provided)
 *  so a cross-tab reset can be adopted, like autoinit embeds. */
function mountClosed() {
  const widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'tenant-xtab', apiKey: 'key-1',
    greeting: 'Hi!',
  } as any);
  widgets.push(widget);
  widget.mount();
  return widget;
}

/** Deliver tab A's reset the way the browser would: storage already
 *  reflects the session-key write when the event fires. */
function adoptResetFromOtherTab() {
  const raw = JSON.stringify({
    sessionId: 'session_newtab1753',
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
  });
  window.localStorage.setItem('cw_session_tenant-xtab', raw);
  window.dispatchEvent(new StorageEvent('storage', {
    key: 'cw_session_tenant-xtab', newValue: raw,
  }));
}

const badge = () => document.querySelector('.cw-bubble-badge') as HTMLElement;
const launcherLabel = () =>
  document.querySelector('.cw-bubble')?.getAttribute('aria-label') || '';

describe('fe1753 reset clears stale unread badge', () => {
  it('cross-tab reset into a closed widget drops the old unread count', () => {
    const widget = mountClosed();
    // Two replies arrived while this tab sat closed (fe1353 path).
    (widget as any).unreadCount = 2;
    (widget as any).updateBadge();
    expect(badge().textContent).toBe('2');

    adoptResetFromOtherTab();

    expect(widget.getMessages().map((m) => m.content)).toEqual(['Hi!']);
    expect((widget as any).unreadCount).toBe(0);
    expect(badge().style.display).toBe('none');
    expect(launcherLabel()).not.toContain('unread');
  });

  it('the fresh welcome itself never counts as unread', () => {
    const widget = mountClosed();
    expect((widget as any).unreadCount).toBe(0);

    adoptResetFromOtherTab();

    expect(widget.getMessages().map((m) => m.content)).toEqual(['Hi!']);
    expect((widget as any).unreadCount).toBe(0);
    expect(badge().style.display).toBe('none');
    expect(launcherLabel()).not.toContain('unread');
  });

  it('own Restart while open still shows exactly one welcome, no badge (guard)', () => {
    const widget = mountClosed();
    widget.toggle();
    widget.resetConversation();
    expect(widget.getMessages().map((m) => m.content)).toEqual(['Hi!']);
    expect((widget as any).unreadCount).toBe(0);
  });
});
