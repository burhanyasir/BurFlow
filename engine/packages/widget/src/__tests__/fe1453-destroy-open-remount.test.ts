// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe1453 hunt (destroy-while-open): applyWidgetState('open') puts
 *  `cw-widget-open` on <html>, and the injected stylesheet hides
 *  .cw-bubble / .cw-preopen-panel with !important under that class.
 *  unmount() removed the DOM but never removed the class or reset
 *  isOpen/widgetState. In-repo hosts destroy + remount on the same
 *  page (homepage WidgetLauncher on SPA unmount, onboarding
 *  Step6Embed destroying a stale widget before initChatWidget), so
 *  destroying an OPEN widget left the class behind and the next
 *  widget's launcher rendered invisible + unclickable — a dead
 *  bubble with no way to open the chat. Teardown must release the
 *  open state it owns (and only that: a closed stale instance must
 *  not strip the class from a live open widget). */
const streamChatMock = vi.hoisted(() => vi.fn());
vi.mock('../stream-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stream-client')>();
  return { ...actual, streamChat: streamChatMock };
});

import { ChatWidget } from '../chat-ui';

let widgets: ChatWidget[] = [];

beforeEach(() => {
  document.body.innerHTML = '';
  document.documentElement.classList.remove('cw-widget-open');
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

function mount() {
  const widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'tenant-fe1453', apiKey: 'key-1',
    sessionId: 'session_fe1453', greeting: 'Hi!',
  } as any);
  widgets.push(widget);
  widget.mount();
  return widget;
}

describe('fe1453 destroy while open releases the open state', () => {
  it('destroying an open widget removes html.cw-widget-open', () => {
    const widget = mount();
    widget.toggle();
    expect(document.documentElement.classList.contains('cw-widget-open')).toBe(true);
    widget.destroy();
    expect(document.documentElement.classList.contains('cw-widget-open')).toBe(false);
    expect((widget as any).isOpen).toBe(false);
  });

  it('a widget remounted after destroying an open one has a visible, working launcher', () => {
    const first = mount();
    first.toggle();
    first.destroy();

    const second = mount();
    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    expect(bubble).toBeTruthy();
    // The hiding rule is html.cw-widget-open .cw-bubble — with the
    // class gone the launcher is not CSS-hidden.
    expect(document.documentElement.classList.contains('cw-widget-open')).toBe(false);
    second.toggle();
    expect(document.querySelector('.cw-container')).toBeTruthy();
    expect(document.documentElement.classList.contains('cw-widget-open')).toBe(true);
    second.toggle();
    expect(document.documentElement.classList.contains('cw-widget-open')).toBe(false);
  });

  it('destroying a closed widget does not strip the class (guard)', () => {
    const widget = mount();
    // Simulate a live open widget owning the class while a stale
    // closed instance is torn down.
    document.documentElement.classList.add('cw-widget-open');
    widget.destroy();
    expect(document.documentElement.classList.contains('cw-widget-open')).toBe(true);
  });
});
