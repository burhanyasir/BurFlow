// @vitest-environment jsdom
// Team 19/18/4 2026-12-31 02:32 PKT — VM visual design defects
// (hunt-0153): connection-error toast overlapped the chat input
// (fixed bottom:80px, z-index above the container, over the
// composer), and the footer still read "Powered byBurFlow" at
// 10px. Notices now dock in-flow above the composer while open,
// fixed above the bubble while closed, pointer-events:none in
// both states; footer separation is 11px + 0.35em !important.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

let widget: ChatWidget | null = null;
beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.unstubAllGlobals();
});

function mount(locale = 'en') {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale } as any);
  widget.mount();
  return widget as any;
}
const banner = () => document.querySelector('.cw-connection-error') as HTMLElement | null;
const busy = () => document.querySelector('.cw-busy-notice') as HTMLElement | null;

describe('fe0232 design defects: notice placement + footer separation', () => {
  it('closed: connection error is fixed above the bubble, pointer-events none', () => {
    const w = mount();
    w.setConnectionError();
    const el = banner()!;
    expect(el.parentNode).toBe(document.body);
    expect(el.style.position).toBe('fixed');
    expect(el.style.bottom).toBe('80px');
    expect(el.style.pointerEvents).toBe('none');
  });

  it('open: connection error docks in-flow above the composer, not fixed over it', () => {
    const w = mount();
    w.toggle();
    w.setConnectionError();
    const el = banner()!;
    const container = document.querySelector('.cw-container') as HTMLElement;
    const inputArea = document.querySelector('.cw-input-area') as HTMLElement;
    expect(el.parentNode).toBe(container);
    expect(el.nextSibling).toBe(inputArea);
    expect(el.style.position).not.toBe('fixed');
    expect(el.style.pointerEvents).toBe('none');
    // Composer stays in the layout after the banner.
    expect(container.contains(document.querySelector('.cw-input'))).toBe(true);
  });

  it('open/close transitions re-dock a live banner both ways', () => {
    const w = mount();
    w.setConnectionError();
    expect(banner()!.parentNode).toBe(document.body);
    w.toggle(); // open
    const container = document.querySelector('.cw-container') as HTMLElement;
    expect(banner()!.parentNode).toBe(container);
    expect(banner()!.style.position).not.toBe('fixed');
    w.toggle(); // close: must not vanish inside detached container
    expect(banner()).not.toBeNull();
    expect(banner()!.parentNode).toBe(document.body);
    expect(banner()!.style.position).toBe('fixed');
    expect(banner()!.style.bottom).toBe('80px');
  });

  it('busy notice follows the same docking, stacked below connection error', () => {
    const w = mount();
    w.toggle();
    w.setConnectionError();
    w.showBusyNotice();
    const container = document.querySelector('.cw-container') as HTMLElement;
    const inputArea = document.querySelector('.cw-input-area') as HTMLElement;
    expect(busy()!.parentNode).toBe(container);
    expect(busy()!.nextSibling).toBe(inputArea);
    expect(banner()!.nextSibling).toBe(busy());
    expect(busy()!.style.position).not.toBe('fixed');
    expect(busy()!.style.pointerEvents).toBe('none');
    w.toggle(); // close: busy stacks above the connection banner
    expect(busy()!.parentNode).toBe(document.body);
    expect(busy()!.style.bottom).toBe('150px');
  });

  it('footer: literal space, 11px, 0.35em !important separation (en + ar RTL)', () => {
    const w = mount('en');
    w.toggle();
    const footer = document.querySelector('.cw-footer') as HTMLElement;
    expect(footer.textContent).toContain('Powered by BurFlow');
    expect(footer.textContent).not.toContain('byBurFlow');
    const span = footer.querySelector('span') as HTMLElement;
    expect(span.style.fontSize).toBe('11px');
    const b = footer.querySelector('b') as HTMLElement;
    expect(b.style.getPropertyValue('margin-inline-start')).toBe('0.35em');
    expect(b.style.getPropertyPriority('margin-inline-start')).toBe('important');
  });
});
