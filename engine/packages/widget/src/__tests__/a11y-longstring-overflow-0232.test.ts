// @vitest-environment jsdom
// Team4 2026-12-25 02:32 PKT: de/fr/nl long-string overflow audit
// (00:32 allotment). Chips, the preopen pill and product-card titles
// already wrap (max-width:100% + overflow-wrap:anywhere), but the
// remaining fixed-panel controls did not: active-card / guidance
// action buttons are flex items with min-width:auto and no max-width,
// so a long localized or server label (de "Implementierungszeit",
// longer server CTAs) overflows the 380px panel and is clipped by
// .cw-container overflow:hidden. Same class: the full-width CTA
// anchor, the active-card title+badge row, and the header
// title/subtitle next to the shrink-0 button group.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('long localized strings wrap inside fixed-panel controls', () => {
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

  function mount(locale: string, companyName = 'Acme') {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName, locale } as any);
    widget.mount();
    return widget as any;
  }

  it('action buttons cap at panel width and wrap long labels', () => {
    const w = mount('de');
    const btn = w.createActionButton({
      label: 'Implementierungszeitplanbesprechung',
      payload: 'x',
      variant: 'primary',
    }) as HTMLButtonElement;
    expect(btn.style.maxWidth).toBe('100%');
    expect(btn.style.overflowWrap).toBe('anywhere');
    expect(btn.style.whiteSpace).toBe('normal');
  });

  it('full-width CTA anchor wraps a long single-word label', () => {
    const w = mount('de');
    const wrap = w.createCtaButton({
      label: 'Unternehmenspreisvergleichsübersicht',
      link: '/signup',
    }) as HTMLDivElement;
    const a = wrap.querySelector('a.cw-cta') as HTMLAnchorElement;
    expect(a).not.toBeNull();
    expect(a.style.overflowWrap).toBe('anywhere');
    expect(a.style.maxWidth).toBe('100%');
  });

  it('active-card title can shrink/wrap and the badge never squeezes it out', () => {
    const w = mount('de');
    const card = w.createActiveCard({ type: 'demo_booking', data: {} }) as HTMLDivElement;
    const titleRow = card.firstElementChild as HTMLDivElement;
    const titleText = titleRow.firstElementChild as HTMLSpanElement;
    const badge = titleRow.lastElementChild as HTMLSpanElement;
    expect(titleText.style.minWidth).toBe('0px');
    expect(titleText.style.overflowWrap).toBe('anywhere');
    expect(badge.style.flexShrink).toBe('0');
  });

  it('header title/subtitle shrink and wrap instead of pushing the buttons out', () => {
    const w = mount('de', 'Vertriebsautomatisierungsgesellschaft');
    w.toggle();
    const title = w.headerTitleEl as HTMLDivElement;
    const subtitle = w.headerSubtitleEl as HTMLDivElement;
    expect(title.style.overflowWrap).toBe('anywhere');
    expect(subtitle.style.overflowWrap).toBe('anywhere');
    // textWrap + info flex chain must allow shrinking below content size.
    expect((title.parentElement as HTMLDivElement).style.minWidth).toBe('0px');
    expect((title.parentElement?.parentElement as HTMLDivElement).style.minWidth).toBe('0px');
  });
});
