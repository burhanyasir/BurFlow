// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe1853 hunt (duplicate init clobbers the singleton): mount()
 *  aborts when another widget's bubble/container is already in the
 *  DOM (duplicate-launcher defence), but initChatWidget ignored
 *  that abort — it unconditionally overwrote __CURRENT_WIDGET /
 *  __BurFlowWidgetInstance with the new, never-mounted instance and
 *  returned it. A host that calls initChatWidget twice (SPA
 *  remount, embed snippet pasted twice, onboarding re-init) got a
 *  dead widget back (toggle() opens nothing), and worse, the
 *  autoInit token-refresh chain checks
 *  `__BurFlowWidgetInstance !== widget` before every exchange, so
 *  clobbering the global silently stopped token refresh for the
 *  LIVE widget — its token expired ~30min later and the working
 *  bubble died with it. The documented contract is a strict
 *  singleton: a duplicate init must return the live instance and
 *  leave the globals pointing at it; an init blocked by a
 *  foreign (non-global) widget must not register a dead instance. */
import { ChatWidget } from '../chat-ui';
import { initChatWidget } from '../index';

let widgets: ChatWidget[] = [];

const config = {
  apiUrl: 'http://test', tenantId: 'tenant-fe1853',
  sessionId: 'session_fe1853', greeting: 'Hi!',
} as any;

beforeEach(() => {
  document.body.innerHTML = '';
  document.documentElement.classList.remove('cw-widget-open');
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete (window as any).__CURRENT_WIDGET;
  delete (window as any).__BurFlowWidgetInstance;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});

afterEach(() => {
  widgets.forEach((w) => w.destroy?.());
  widgets = [];
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  delete (window as any).__CURRENT_WIDGET;
  delete (window as any).__BurFlowWidgetInstance;
  vi.unstubAllGlobals();
});

describe('fe1853 duplicate initChatWidget keeps the live singleton', () => {
  it('second init returns the live instance, globals unclobbered, one bubble', () => {
    const first = initChatWidget(config);
    widgets.push(first);
    expect(document.querySelectorAll('.cw-bubble')).toHaveLength(1);

    const second = initChatWidget({ ...config, greeting: 'Other!' });
    if (second !== first) widgets.push(second);

    expect(second).toBe(first);
    expect((window as any).__CURRENT_WIDGET).toBe(first);
    expect((window as any).__BurFlowWidgetInstance).toBe(first);
    expect(document.querySelectorAll('.cw-bubble')).toHaveLength(1);
    // The returned handle is the working widget, not a dead shell.
    second.toggle();
    expect(document.querySelector('.cw-container')).toBeTruthy();
    expect((second as any).isOpen).toBe(true);
  });

  it('init blocked by a foreign mounted widget registers no dead instance', () => {
    const foreign = new ChatWidget(config);
    widgets.push(foreign);
    foreign.mount();
    expect(document.querySelectorAll('.cw-bubble')).toHaveLength(1);
    // Foreign mount never claimed the globals.
    expect((window as any).__BurFlowWidgetInstance).toBeFalsy();

    const blocked = initChatWidget(config);
    if (blocked !== foreign) widgets.push(blocked);

    expect((window as any).__CURRENT_WIDGET).toBeFalsy();
    expect((window as any).__BurFlowWidgetInstance).toBeFalsy();
    expect(document.querySelectorAll('.cw-bubble')).toHaveLength(1);
  });

  it('guard: init after destroy mounts a fresh instance', () => {
    const first = initChatWidget(config);
    first.destroy();
    expect(document.querySelector('.cw-bubble')).toBeFalsy();

    const second = initChatWidget(config);
    widgets.push(second);
    expect(second).not.toBe(first);
    expect((window as any).__BurFlowWidgetInstance).toBe(second);
    expect(document.querySelectorAll('.cw-bubble')).toHaveLength(1);
  });

  it('guard: init after unmount (stale global) mounts a fresh instance', () => {
    const first = initChatWidget(config);
    widgets.push(first);
    first.unmount();
    expect(document.querySelector('.cw-bubble')).toBeFalsy();

    const second = initChatWidget(config);
    widgets.push(second);
    expect(second).not.toBe(first);
    expect((window as any).__CURRENT_WIDGET).toBe(second);
    expect((window as any).__BurFlowWidgetInstance).toBe(second);
    expect(document.querySelectorAll('.cw-bubble')).toHaveLength(1);
  });
});
