// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1553 hunt (teaser killed by a click before it ever showed): the
 *  document-level outside-click listener dismisses the pre-open panel
 *  on ANY page click, including clicks in the first 2s before the
 *  panel's show timer fires. dismissPreOpenPanel writes
 *  display:none / visibility:hidden / pointer-events:none all
 *  !important, while the show timer only sets display:flex without
 *  priority — in a real browser that cannot override the !important
 *  declarations, and visibility/pointer-events stay suppressed either
 *  way. The timer still marks the teaser shown, consuming the
 *  once-per-session cap, so a visitor who merely clicked somewhere on
 *  the host page (a product, a menu, a cookie banner) in the first
 *  two seconds never sees the teaser or its starter options at all.
 *  An outside click can only dismiss a panel that is actually
 *  showing. */
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  // Consent already decided (site flag): these suites test the teaser,
  // which now yields the launcher corner to the undecided consent prompt.
  (window as any).BurFlowConsent = 'denied';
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
    apiUrl: 'http://test', tenantId: 'brandco-fe1553', greeting: 'Hi!',
    starterOptions: ['See pricing', 'Book a demo'],
  } as any);
  widget.mount();
  return widget;
}

const panel = () => document.querySelector('.cw-preopen-panel') as HTMLElement;

describe('fe1553 pre-open teaser survives a page click before it shows', () => {
  it('click elsewhere on the page in the first 2s does not kill the teaser', async () => {
    vi.useFakeTimers();
    mount();
    expect(panel().style.getPropertyValue('display')).toBe('none');

    // Visitor clicks the host page before the 2s show timer fires.
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('flex');
    // The !important suppression a pre-show dismiss wrote must not be
    // there: visibility:hidden / pointer-events:none would keep the
    // panel invisible and unclickable even with display:flex.
    expect(panel().style.getPropertyValue('visibility')).not.toBe('hidden');
    expect(panel().style.getPropertyValue('pointer-events')).not.toBe('none');
    expect(panel().textContent).toContain('See pricing');
  });

  it('outside click after the teaser shows still dismisses it (guard)', async () => {
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('flex');

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(panel().style.getPropertyValue('display')).toBe('none');
    expect(panel().style.getPropertyPriority('display')).toBe('important');
  });

  it('open + close before the show timer still suppresses the teaser (fe0153 guard)', async () => {
    vi.useFakeTimers();
    const w = mount();
    w.toggle(); // open inside the first 2s
    w.toggle(); // close again before the timer fires

    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('none');
    expect(panel().style.getPropertyPriority('display')).toBe('important');
  });
});
