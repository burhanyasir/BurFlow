// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe2053 hunt (pre-open panel stuck forever after keyboard focus):
 *  dismissPreOpenPanel clears the one owned auto-dismiss timer
 *  (fe1953) BEFORE its focus guard, then returns early when a
 *  keyboard/SR visitor is tabbing through the panel — correctly
 *  refusing to drop their focus to <body>. But nothing re-arms
 *  the timer, so once that visitor tabs away to the host page
 *  the teaser / proactive prompt never auto-dismisses: it stays
 *  pinned over the page content for the rest of the session
 *  until an outside click or the close button. The focus guard
 *  must DEFER the dismiss, not cancel it: keep checking while
 *  focus is inside, dismiss shortly after focus leaves, and
 *  preserve the proactive prompt's own expiry action. */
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
    apiUrl: 'http://test', tenantId: 'brandco-fe2053', greeting: 'Hi!',
    starterOptions: ['See pricing', 'Book a demo'],
  } as any);
  widget.mount();
  return widget;
}

const panel = () => document.querySelector('.cw-preopen-panel') as HTMLElement;
const display = () => panel().style.getPropertyValue('display');

describe('fe2053 pre-open auto-dismiss defers while focus is inside', () => {
  it('teaser focused at expiry stays, then dismisses after focus leaves', async () => {
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(display()).toBe('flex');

    const option = panel().querySelector('.cw-preopen-option') as HTMLElement;
    option.focus();
    expect(panel().contains(document.activeElement)).toBe(true);

    // Past the 12s mount window: focus guard keeps the panel (and
    // the visitor's place) instead of dropping focus to <body>.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(display()).toBe('flex');
    expect(document.activeElement).toBe(option);

    // Visitor tabs away to the host page: the deferred dismiss
    // must now land instead of pinning the teaser forever.
    (document.querySelector('.cw-bubble') as HTMLElement).focus();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(display()).toBe('none');
  });

  it('proactive prompt focused at expiry keeps its own expiry action after blur', async () => {
    vi.useFakeTimers();
    const w = mount();
    w.toggle(); // open inside the first 2s: teaser never shows
    await vi.advanceTimersByTimeAsync(3_000);
    w.toggle(); // close again
    (w as any).showProactivePrompt({
      trigger: 'hesitation', pageType: 'pricing', variant: 'a',
      message: 'Comparing plans?', options: ['See pricing'],
    });
    expect(display()).toBe('flex');

    const option = panel().querySelector('.cw-preopen-option') as HTMLElement;
    option.focus();
    await vi.advanceTimersByTimeAsync(25_000); // past the 20s window
    expect(display()).toBe('flex');

    (document.querySelector('.cw-bubble') as HTMLElement).focus();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(display()).toBe('none');
    // The proactive expiry action (not a plain dismiss) ran, so no
    // stale prompt is left for a later close/outcome to act on.
    expect((w as any).proactivePrompt).toBeNull();
  });

  it('guard: force close while focused still hides immediately', async () => {
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(display()).toBe('flex');
    (panel().querySelector('.cw-preopen-option') as HTMLElement).focus();
    (panel().querySelector('.cw-preopen-close') as HTMLElement).click();
    expect(display()).toBe('none');
    // And it does not resurrect on the deferred check.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(display()).toBe('none');
  });
});
