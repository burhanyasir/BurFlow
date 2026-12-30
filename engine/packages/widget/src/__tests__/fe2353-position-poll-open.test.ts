// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe2353: an owner position change (dashboard widgetPosition) landing
// on the 30s config poll while a visitor has the chat OPEN hid the
// open window with no way back. applyRemoteConfig's position branch
// reset container.style.cssText AFTER updateBubbleAndContainerStyles
// had preserved the inline display — wiping the `display:flex
// !important` applyWidgetState set on open, so the stylesheet's
// `.cw-container{display:none !important}` took over while isOpen
// stayed true, the bubble stayed detached and html.cw-widget-open
// kept it hidden. The pre-open panel also kept the old side's class
// + inline offset, so the teaser reappeared on the opposite side
// from the moved launcher.

let widget: ChatWidget | null = null;

function mount(position: 'bottom-right' | 'bottom-left' = 'bottom-right') {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: false, status: 400, headers: { get: () => 'application/json' },
    json: async () => ({ error: 'bad request' }),
  })));
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Acme Pets',
    sessionId: 'sess-fe2353', position,
  } as any);
  widget.mount();
  return widget as any;
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  document.documentElement.className = '';
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.unstubAllGlobals();
});

describe('config-poll position change keeps the widget usable (fe2353)', () => {
  it('open chat stays visible and moves side when position flips', () => {
    const w = mount('bottom-right');
    widget!.toggle();
    const container = document.querySelector('.cw-container') as HTMLElement;
    expect(container.style.getPropertyValue('display')).toBe('flex');
    expect(container.style.getPropertyPriority('display')).toBe('important');

    w.applyRemoteConfig({ position: 'bottom-left' });

    // Still open, still visible — not stylesheet-hidden under the visitor.
    expect(w.isOpen).toBe(true);
    expect(container.style.getPropertyValue('display')).toBe('flex');
    expect(container.style.getPropertyPriority('display')).toBe('important');
    // And it actually moved: left offset, no stale right offset.
    expect(container.style.left).toBe('20px');
    expect(container.style.right).toBe('');
  });

  it('closed widget: bubble and pre-open panel move with the position', () => {
    const w = mount('bottom-right');
    w.applyRemoteConfig({ position: 'bottom-left' });

    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    expect(bubble.style.left).toBe('20px');
    expect(bubble.style.right).toBe('');

    const panel = document.querySelector('.cw-preopen-panel') as HTMLElement;
    expect(panel.classList.contains('cw-preopen-left')).toBe(true);
    expect(panel.classList.contains('cw-preopen-right')).toBe(false);
    expect(panel.style.left).toBe('80px');
    expect(panel.style.right).toBe('');
  });

  it('guard: same-position poll never touches the open display', () => {
    const w = mount('bottom-right');
    widget!.toggle();
    const container = document.querySelector('.cw-container') as HTMLElement;
    w.applyRemoteConfig({ position: 'bottom-right' });
    expect(container.style.getPropertyValue('display')).toBe('flex');
    expect(container.style.right).toBe('20px');
  });
});
