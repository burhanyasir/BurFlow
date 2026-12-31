// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe0153: the pre-open teaser panel is only *consumed* on the mouse
 *  path — a bubble click bubbles to the document listener, which
 *  dismisses the panel with inline `display:none !important`.
 *  Opening any other way (keyboard Enter/Space on the launcher,
 *  programmatic toggle(), auto-open) never dismisses it: the panel
 *  is merely hidden by the `html.cw-widget-open` CSS rule while the
 *  chat is open, so closing the chat inside the teaser's lifetime
 *  (12s starter / 20s proactive) brings the stale panel — including
 *  a proactive prompt's question + options — straight back, even
 *  though the visitor has already opened (and closed) the widget.
 *  Opening the widget must consume the teaser on every path. */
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
    apiUrl: 'http://test', tenantId: 'brandco', greeting: 'Hi!',
    starterOptions: ['See pricing', 'Book a demo'],
  } as any);
  widget.mount();
  return widget;
}

const panel = () => document.querySelector('.cw-preopen-panel') as HTMLElement;
const panelHidden = () =>
  panel().style.getPropertyValue('display') === 'none'
  && panel().style.getPropertyPriority('display') === 'important';

describe('fe0153 pre-open teaser consumed on open (every path)', () => {
  it('guard: teaser still shows when the widget was never opened', async () => {
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('flex'); // fe0353: capped flex-column panel
    expect(panel().textContent).toContain('See pricing');
  });

  it('keyboard Enter open -> close: stale teaser does not come back', async () => {
    vi.useFakeTimers();
    const w = mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('flex'); // fe0353: capped flex-column panel

    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    bubble.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(document.querySelector('.cw-container')).toBeTruthy();

    w.toggle(); // close, still inside the 12s teaser lifetime
    expect(panelHidden()).toBe(true);
  });

  it('programmatic toggle open -> close: stale teaser does not come back', async () => {
    vi.useFakeTimers();
    const w = mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('flex'); // fe0353: capped flex-column panel

    w.toggle(); // open (auto-open takes this same path)
    w.toggle(); // close
    expect(panelHidden()).toBe(true);
  });

  it('proactive prompt: keyboard open -> close does not reshow its question/options', async () => {
    vi.useFakeTimers();
    const w = mount();
    (w as any).showProactivePrompt({
      trigger: 'hesitation', pageType: 'pricing', variant: 'a',
      message: 'Comparing plans?', options: ['Compare plans', 'Talk to sales'],
    });
    expect(panel().style.getPropertyValue('display')).toBe('flex'); // fe0353: capped flex-column panel
    expect(panel().textContent).toContain('Compare plans');

    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    bubble.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    w.toggle(); // close inside the 20s proactive lifetime
    expect(panelHidden()).toBe(true);
  });
});
