// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe0353: the pre-open teaser panel had no height bound at all.
 *  The owner config allows up to 10 starter options (server
 *  MAX_STARTER_OPTIONS, 200 chars each) and renderPreOpenOptions
 *  rendered every one as a >=44px row, so on a short viewport
 *  (landscape phone, small laptop, zoomed page) the fixed
 *  bottom-anchored panel grew past the top of the screen: the
 *  header, close button and first options were off-screen and
 *  unreachable — the panel is overflow:hidden with no scroller.
 *  Every sibling surface already caps itself (chat container
 *  100dvh, handoff min(38%,300px) scroll, active card 280px
 *  scroll); the teaser was the residual. Same un-normalized list
 *  also rendered empty/whitespace rows (dead buttons that open
 *  the chat and send nothing) and case-variant duplicates,
 *  unlike the in-chat chips which trim/drop/dedupe. */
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

function mount(starterOptions: string[]) {
  widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'brandco', greeting: 'Hi!',
    starterOptions,
  } as any);
  widget.mount();
  return widget;
}

const panel = () => document.querySelector('.cw-preopen-panel') as HTMLElement;
const optionRows = () =>
  [...document.querySelectorAll('.cw-preopen-option')] as HTMLElement[];

describe('fe0353 pre-open panel stays inside the viewport', () => {
  it('10 owner starter options: panel is viewport-capped and the options area scrolls', async () => {
    vi.useFakeTimers();
    mount(Array.from({ length: 10 }, (_, i) => `Starter option number ${i + 1} with a fairly long label`));
    await vi.advanceTimersByTimeAsync(2_100);

    expect(optionRows()).toHaveLength(10);
    // Panel can never grow past the viewport (bottom offset + margin).
    expect(panel().style.maxHeight).toContain('dvh');
    expect(panel().style.display).toBe('flex');
    expect(panel().style.flexDirection).toBe('column');
    // The options list is the scroller, so header/close/escape stay put.
    const wrap = document.querySelector('.cw-preopen-options') as HTMLElement;
    expect(wrap.style.overflowY).toBe('auto');
    expect(wrap.style.minHeight).toBe('0px');
    // Close + escape remain in the panel (reachable, not scrolled away).
    expect(panel().querySelector('.cw-preopen-close')).toBeTruthy();
    expect(panel().querySelector('.cw-preopen-escape')).toBeTruthy();
  });

  it('proactive prompt show path also uses the capped flex panel', () => {
    const w = mount(['See pricing']);
    (w as any).showProactivePrompt({
      trigger: 'hesitation', pageType: 'pricing', variant: 'a',
      message: 'Comparing plans?', options: ['Compare plans', 'Talk to sales'],
    });
    expect(panel().style.display).toBe('flex');
    expect(panel().style.maxHeight).toContain('dvh');
    expect(optionRows()).toHaveLength(2);
  });

  it('empty/whitespace and case-variant duplicate options render no dead rows', () => {
    mount(['  See pricing  ', '', '   ', 'see pricing', 'Book a demo', 'BOOK A DEMO']);
    const labels = optionRows().map((r) => r.textContent?.trim());
    expect(labels).toHaveLength(2);
    expect(labels[0]).toContain('See pricing');
    expect(labels[1]).toContain('Book a demo');
  });

  it('guard: ordinary 2-3 starters still render and send their full text', async () => {
    vi.useFakeTimers();
    const w = mount(['See pricing', 'Book a demo']);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(optionRows()).toHaveLength(2);
    const send = vi.spyOn(w as any, 'sendPromptText');
    optionRows()[0].click();
    expect(send).toHaveBeenCalledWith('See pricing');
  });
});
