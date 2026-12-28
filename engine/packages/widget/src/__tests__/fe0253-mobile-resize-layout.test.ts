// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe0253: the chat window's mobile/desktop box is chosen ONCE from
 *  window.innerWidth when the container styles are built
 *  (getContainerStyles: <640px -> inline left/right:10px, width:auto,
 *  height:min(70dvh,600px)). The injected stylesheet's
 *  @media (max-width:640px) rules rescue the wide->narrow direction,
 *  but nothing rescues narrow->wide: rotate a phone to landscape,
 *  unfold a foldable, exit split-screen or drag a desktop window
 *  wider and the inline mobile box stays — the panel stretches
 *  edge-to-edge across the full viewport width instead of returning
 *  to the 380px corner panel, for the rest of the page session.
 *  Crossing the 640px breakpoint either way must rebuild the box;
 *  resizes inside one breakpoint must not (the visualViewport
 *  keyboard adjustment lives in the same inline style). */
let widget: ChatWidget | undefined;

function setWidth(w: number) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });
}
function resizeTo(w: number) {
  setWidth(w);
  window.dispatchEvent(new Event('resize'));
}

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
  setWidth(1024);
  vi.unstubAllGlobals();
});

function mountOpen(width: number) {
  setWidth(width);
  widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'brandco', greeting: 'Hi!',
    starterOptions: ['See pricing', 'Book a demo'],
  } as any);
  widget.mount();
  widget.toggle();
  return document.querySelector('.cw-container') as HTMLElement;
}

describe('fe0253 container box follows viewport across the 640px breakpoint', () => {
  it('narrow mount -> rotate/resize wide: mobile inline box is replaced by the 380px corner panel', () => {
    const c = mountOpen(390);
    expect(c.style.getPropertyValue('left')).toBe('10px');
    expect(c.style.getPropertyValue('width')).toBe('auto');

    resizeTo(1024);
    expect(c.style.getPropertyValue('width')).toBe('380px');
    expect(c.style.getPropertyValue('right')).toBe('20px');
    expect(c.style.getPropertyValue('left')).toBe('');
    expect(c.style.getPropertyValue('display')).toBe('flex');
  });

  it('wide mount -> resize narrow: desktop inline box is replaced by the mobile box', () => {
    const c = mountOpen(1024);
    expect(c.style.getPropertyValue('width')).toBe('380px');

    resizeTo(390);
    expect(c.style.getPropertyValue('left')).toBe('10px');
    expect(c.style.getPropertyValue('right')).toBe('10px');
    expect(c.style.getPropertyValue('width')).toBe('auto');
    expect(c.style.getPropertyValue('display')).toBe('flex');
  });

  it('bottom-left tenant: narrow -> wide restores left:20px, no stale right:10px', () => {
    setWidth(390);
    widget = new ChatWidget({
      apiUrl: 'http://test', tenantId: 'brandco', greeting: 'Hi!',
      position: 'bottom-left', starterOptions: ['See pricing'],
    } as any);
    widget.mount();
    widget.toggle();
    const c = document.querySelector('.cw-container') as HTMLElement;

    resizeTo(1280);
    expect(c.style.getPropertyValue('width')).toBe('380px');
    expect(c.style.getPropertyValue('left')).toBe('20px');
    expect(c.style.getPropertyValue('right')).toBe('');
  });

  it('guard: resize inside one breakpoint does not reset the inline box (keyboard adjustment survives)', () => {
    const c = mountOpen(1024);
    c.style.setProperty('height', '500px', 'important');
    resizeTo(900);
    expect(c.style.getPropertyValue('height')).toBe('500px');
    expect(c.style.getPropertyValue('width')).toBe('380px');
  });

  it('guard: after destroy, breakpoint resize does not resurrect the widget', () => {
    mountOpen(390);
    widget?.destroy(); widget = undefined;
    resizeTo(1024);
    expect(document.querySelector('.cw-container')).toBeNull();
    expect(document.querySelector('.cw-bubble')).toBeNull();
  });
});
