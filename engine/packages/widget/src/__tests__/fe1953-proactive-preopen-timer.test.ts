// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1953 hunt (proactive prompt cut / poisoned by the teaser timer):
 *  createPreOpenPanel arms an unstored 12s auto-dismiss at mount.
 *  showProactivePrompt (hesitation / exit-intent) reuses the same panel
 *  with its own 20s window, but nothing cancels the mount timer:
 *   - proactive shown before 12s (visitor opened+closed quickly, so
 *     the teaser never consumed the shown cap) is dismissed by the
 *     stale mount timer after a few seconds, not its 20s window;
 *   - proactive shown after 12s inherits the !important
 *     display/visibility/pointer-events suppression the mount timer
 *     wrote while the panel was hidden (same poisoning fe1553 fixed
 *     for outside clicks), and its plain display:flex cannot undo
 *     !important in a real browser — the prompt never appears.
 *  One owned auto-dismiss timer, replaced on every show, and a
 *  non-force dismiss that only acts on a showing panel. */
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
    apiUrl: 'http://test', tenantId: 'brandco-fe1953', greeting: 'Hi!',
    starterOptions: ['See pricing', 'Book a demo'],
  } as any);
  widget.mount();
  return widget;
}

const panel = () => document.querySelector('.cw-preopen-panel') as HTMLElement;
const proactive = (w: ChatWidget) =>
  (w as any).showProactivePrompt({
    trigger: 'hesitation', pageType: 'pricing', variant: 'a',
    message: 'Comparing plans?', options: ['See pricing'],
  });

describe('fe1953 proactive prompt owns its dismiss window', () => {
  it('mount teaser timer does not cut a proactive prompt shown before 12s', async () => {
    vi.useFakeTimers();
    const w = mount();
    w.toggle(); // open inside the first 2s: teaser never shows
    await vi.advanceTimersByTimeAsync(8_000);
    w.toggle(); // close again
    proactive(w);
    expect(panel().style.getPropertyValue('display')).toBe('flex');

    // Past the 12s mount timer, well inside the 20s proactive window.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(panel().style.getPropertyValue('display')).toBe('flex');
    expect(panel().textContent).toContain('Comparing plans?');

    // Its own 20s window still ends it.
    await vi.advanceTimersByTimeAsync(15_100);
    expect(panel().style.getPropertyValue('display')).toBe('none');
  });

  it('proactive prompt after the mount timer fired is not poisoned by hidden-panel suppression', async () => {
    vi.useFakeTimers();
    const w = mount();
    w.toggle(); // open: teaser suppressed, panel hidden
    await vi.advanceTimersByTimeAsync(13_000); // mount timer fires hidden
    w.toggle(); // close
    proactive(w);
    expect(panel().style.getPropertyValue('display')).toBe('flex');
    expect(panel().style.getPropertyPriority('display')).not.toBe('important');
    expect(panel().style.getPropertyValue('visibility')).not.toBe('hidden');
    expect(panel().style.getPropertyValue('pointer-events')).not.toBe('none');
  });

  it('plain teaser still auto-dismisses on its mount window (guard)', async () => {
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('flex');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(panel().style.getPropertyValue('display')).toBe('none');
  });
});
