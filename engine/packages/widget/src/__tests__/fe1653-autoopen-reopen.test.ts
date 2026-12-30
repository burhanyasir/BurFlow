// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1653 hunt (auto-open reopens a widget the visitor already
 *  closed): the constructor-config auto-open timer in
 *  createChatWindow never set autoOpenFired and its callback only
 *  checked !isOpen. Two reopen shapes:
 *  1. Visitor opens the chat themselves and closes it before the
 *     autoOpenDelay elapses — the pending timer then pops it back
 *     open against their explicit close.
 *  2. Auto-open fires, visitor closes it, then the next remote
 *     config poll (applyRemoteConfig, every ~30s) sees autoOpen &&
 *     !isOpen && !autoOpenTimer && !autoOpenFired — all true because
 *     the constructor path never marked it fired — and re-arms
 *     auto-open, reopening the chat the visitor just dismissed.
 *  The remote-config path already guards with autoOpenFired; the
 *  constructor path must honour the same once-only contract, and
 *  neither timer may reopen after the visitor has opened the chat
 *  themselves (widgetOpenedOnce). */
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount() {
  widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'brandco-fe1653', greeting: 'Hi!',
    autoOpen: true, autoOpenDelay: 3,
  } as any);
  widget.mount();
  return widget;
}

describe('fe1653 auto-open never reopens a chat the visitor closed', () => {
  it('manual open + close before the delay is not undone by the timer', async () => {
    vi.useFakeTimers();
    const w = mount();
    w.toggle(); // visitor opens it themselves
    w.toggle(); // and closes it before the 3s auto-open delay
    expect(w.isOpen).toBe(false);

    await vi.advanceTimersByTimeAsync(3_100);
    expect(w.isOpen).toBe(false);
  });

  it('config poll after auto-open + close does not re-arm auto-open', async () => {
    vi.useFakeTimers();
    const w = mount();
    await vi.advanceTimersByTimeAsync(3_100);
    expect(w.isOpen).toBe(true); // auto-open fired

    w.toggle(); // visitor dismisses it
    expect(w.isOpen).toBe(false);

    // Next remote-config poll lands with autoOpen still enabled.
    (w as any).applyRemoteConfig({ autoOpen: true, autoOpenDelay: 3 });
    await vi.advanceTimersByTimeAsync(3_100);
    expect(w.isOpen).toBe(false);
  });

  it('untouched visitor still gets the auto-open (guard)', async () => {
    vi.useFakeTimers();
    const w = mount();
    expect(w.isOpen).toBe(false);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(w.isOpen).toBe(true);
  });
});
