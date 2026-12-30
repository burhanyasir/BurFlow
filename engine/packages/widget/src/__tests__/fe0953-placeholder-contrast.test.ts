// @vitest-environment jsdom
// fe0953: the widget never styles ::placeholder, so every placeholder
// renders in the browser UA default (Chrome #757575; Firefox also
// applies opacity 0.54). The composer placeholder is the rotating
// example-question guidance and the handoff placeholders label the
// lead fields, yet on the widget's own input backgrounds the UA grey
// is under WCAG AA 4.5:1 for this small text:
//   light composer/handoff bg #F8F9FB -> #757575 = 4.37:1
//   dark composer bg #1F2937 (fe0753 dark input) -> 3.19:1
// fe0753 fixed dark muted/brand text and fe0853 the focus ring; the
// placeholder pseudo-element was left to the UA. The handoff panel
// stays a light panel in dark theme (inline #fff/#F8F9FB, no dark
// override), so its placeholder must keep the light colour even in
// dark theme — a blanket dark placeholder rule would put #9CA3AF on
// #F8F9FB (2.41:1). jsdom does not evaluate ::placeholder, so the
// injected stylesheet is the behaviour under test, with contrast
// computed from the colours the rules actually declare.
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

describe('placeholder text readable in light + dark (fe0953)', () => {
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

  it('composer + handoff placeholders get an explicit AA colour, opacity 1', () => {
    const css = mount('light');
    // The placeholders under test really render.
    const composer = document.querySelector('.cw-input') as HTMLTextAreaElement;
    expect(composer?.placeholder).toBeTruthy();
    const rule = css.match(/\.cw-input::placeholder[^{]*\{([^}]*)\}/);
    expect(rule, 'composer ::placeholder rule').toBeTruthy();
    const selectors = css.slice(css.lastIndexOf('.cw-input::placeholder', css.indexOf(rule![0])));
    expect(selectors.slice(0, selectors.indexOf('{'))).toContain('.cw-handoff-input::placeholder');
    const colour = rule![1].match(/color:\s*(#[0-9a-fA-F]{6})\s*!important/);
    expect(colour, 'placeholder colour with !important').toBeTruthy();
    // Firefox UA placeholder opacity 0.54 must be neutralised or the
    // declared colour never reaches the computed contrast.
    expect(rule![1]).toMatch(/opacity:\s*1\s*!important/);
    // Light input bg #F8F9FB, focused composer/handoff bg #fff.
    for (const bg of ['#F8F9FB', '#ffffff']) {
      expect(ratio(colour![1], bg), `${colour![1]} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('dark composer placeholder clears AA on the dark input bg', () => {
    const css = mount('dark');
    // Dark input really flips (fe0753), so the placeholder must too.
    expect(css).toMatch(/html\[data-cw-theme='dark'\] \.cw-input \{[^}]*background:#1F2937/);
    const rule = css.match(
      /html\[data-cw-theme='dark'\] \.cw-input::placeholder[^{]*\{([^}]*)\}/,
    );
    expect(rule, 'dark composer ::placeholder rule').toBeTruthy();
    const colour = rule![1].match(/color:\s*(#[0-9a-fA-F]{6})\s*!important/);
    expect(colour, 'dark placeholder colour with !important').toBeTruthy();
    expect(rule![1]).toMatch(/opacity:\s*1\s*!important/);
    expect(ratio(colour![1], '#1F2937')).toBeGreaterThanOrEqual(4.5);
    // Handoff panel stays light in dark theme: the dark placeholder
    // colour must NOT be applied to handoff inputs.
    const selectorList = css.slice(
      css.indexOf("html[data-cw-theme='dark'] .cw-input::placeholder"),
    );
    expect(selectorList.slice(0, selectorList.indexOf('{')))
      .not.toContain('.cw-handoff-input::placeholder');
  });

  it('entered text colours unchanged (guard)', () => {
    const css = mount('dark');
    expect(css).toMatch(/html\[data-cw-theme='dark'\] \.cw-input \{[^}]*color:#F3F4F6 !important/);
    expect(ratio('#F3F4F6', '#1F2937')).toBeGreaterThanOrEqual(4.5);
  });
});
