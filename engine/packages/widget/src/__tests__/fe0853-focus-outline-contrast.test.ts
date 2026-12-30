// @vitest-environment jsdom
// fe0853: the one generic :focus-visible rule paints the ring in the
// tenant primary colour on every surface. Two widget-controlled
// surfaces make that ring invisible / sub-AA:
//  - header: background is the primary colour itself
//    (.cw-header background var(--burflow-header-bg, primary)), so the
//    human/restart/close buttons get a primary ring on a primary
//    background = 1:1 — keyboard focus in the header cannot be seen.
//  - dark theme: container/messages/pre-open surfaces flip dark
//    (#111827 / #0F172A / #1F2937) but the ring stays primary
//    (#006248 = 1.99–2.41:1), under the WCAG 1.4.11 non-text 3:1
//    floor for a focus indicator. fe0753 fixed dark *text*; the ring
//    was left behind (the two dark outline-color rules that exist
//    lack !important and lose to the generic !important shorthand).
// jsdom does not evaluate :focus-visible, so the injected stylesheet
// is the behaviour under test, with contrast computed from the
// colours the rules actually declare.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('focus ring visible on header + dark surfaces (fe0853)', () => {
  let widget: ChatWidget | null = null;
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('data-cw-theme');
    sessionStorage.clear();
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  });
  afterEach(() => {
    widget?.destroy();
    widget = null;
    vi.unstubAllGlobals();
  });

  function mount(theme: 'dark' | 'light') {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', theme } as any);
    widget.mount();
    (widget as any).toggle();
    return document.getElementById('cw-widget-styles')?.textContent || '';
  }

  it('header buttons get a white ring (primary-on-primary was 1:1)', () => {
    const css = mount('light');
    // Header really is primary-backed, and its buttons really exist.
    expect(css).toMatch(/\.cw-header \{ background: var\(--burflow-header-bg/);
    expect(document.querySelector('.cw-header .cw-close')).toBeTruthy();
    expect(document.querySelector('.cw-header .cw-restart')).toBeTruthy();
    expect(document.querySelector('.cw-header .cw-human')).toBeTruthy();
    const rule = css.match(/\.cw-header button:focus-visible \{([^}]*)\}/);
    expect(rule, 'header focus-visible rule').toBeTruthy();
    expect(rule![1]).toMatch(/outline-color:\s*#fff\s*!important/i);
    // White vs the default primary clears even text AA; primary is
    // normalised to >=4.5:1 vs white (ensureWhiteTextContrast), and
    // effectiveHeaderBg is held to the same floor (a11y-contrast-1432).
    expect(ratio('#ffffff', '#006248')).toBeGreaterThanOrEqual(4.5);
  });

  it('dark theme ring clears 3:1 on every dark surface', () => {
    const css = mount('dark');
    const rule = css.match(
      /html\[data-cw-theme='dark'\] \.cw-container button:focus-visible[^{]*\{([^}]*)\}/,
    );
    expect(rule, 'dark focus-visible rule').toBeTruthy();
    const colour = rule![1].match(/outline-color:\s*(#[0-9a-fA-F]{6})\s*!important/);
    expect(colour, 'dark ring colour with !important').toBeTruthy();
    for (const surface of ['#111827', '#0F172A', '#1F2937']) {
      expect(ratio(colour![1], surface), `${colour![1]} on ${surface}`)
        .toBeGreaterThanOrEqual(3);
    }
    // The surfaces the generic rule covers must all be re-covered:
    // container controls, pre-open panel, scroll regions.
    const selectorList = css.slice(css.indexOf("html[data-cw-theme='dark'] .cw-container button:focus-visible"));
    const selectors = selectorList.slice(0, selectorList.indexOf('{'));
    for (const sel of ['.cw-preopen-panel button:focus-visible', '.cw-messages:focus-visible',
      '.cw-active-card:focus-visible', '.cw-product-cards:focus-visible']) {
      expect(selectors, sel).toContain(sel);
    }
    // Header keeps its white ring in dark too: equal-specificity
    // header rule must come after the dark rule.
    expect(css.indexOf('.cw-header button:focus-visible'))
      .toBeGreaterThan(css.indexOf("html[data-cw-theme='dark'] .cw-container button:focus-visible"));
  });

  it('light theme generic ring stays primary (guard)', () => {
    const css = mount('light');
    expect(css).toMatch(/outline:3px solid var\(--cw-primary-color,#006248\) !important/);
    expect(ratio('#006248', '#ffffff')).toBeGreaterThanOrEqual(3);
  });
});
