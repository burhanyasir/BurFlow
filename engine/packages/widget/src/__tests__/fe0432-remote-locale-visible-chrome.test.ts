// @vitest-environment jsdom
// Team4 2026-12-28 04:32 PKT: fe1832 relocalized lang/dir + aria-labels on
// a remote-config locale change, but the VISIBLE static chrome kept the
// mount locale: footer ("Powered by"), human-button tooltip, pre-open
// status/prompt/escape text and the default pre-open starter options
// (welcomeSignature has no locale, so renderPreOpenOptions never re-ran).
// An Urdu tenant mounting in English showed an RTL panel whose footer and
// pre-open panel still read English — mixed-language chrome on the first
// surface a visitor sees.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

const stripTags = (s: string) => s.replace(/<[^>]+>/g, '');

describe('remote locale change relocalizes visible static chrome (fe0432)', () => {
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
    vi.useRealTimers();
  });

  function mount(locale: string, extra: Record<string, unknown> = {}) {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'WagBreeze', locale, ...extra } as any);
    widget.mount();
    widget.toggle();
    return widget as any;
  }
  const footerText = () => document.querySelector('.cw-footer')?.textContent ?? '';
  const preopenOptions = () =>
    [...document.querySelectorAll('.cw-preopen-option .cw-preopen-pill')].map((el) => el.textContent);

  it('en -> ur: footer, human tooltip and pre-open text/options switch to Urdu', () => {
    const w = mount('en');
    expect(footerText()).toContain(stripTags(t('input.footer', 'en')).split('·')[0].trim());
    expect(preopenOptions()).toEqual(w.defaultStarterOptions());

    w.applyRemoteConfig({ locale: 'ur' });

    expect(footerText()).toContain(stripTags(t('input.footer', 'ur')).split('·')[0].trim());
    expect(footerText()).not.toContain('Your digital sales employee');
    expect((document.querySelector('.cw-human') as HTMLElement)?.title).toBe(t('human.button', 'ur'));
    const panel = document.querySelector('.cw-preopen-panel');
    expect(panel?.textContent).toContain(t('preopen.status', 'ur'));
    expect(panel?.textContent).toContain(t('preopen.prompt', 'ur'));
    expect(document.querySelector('.cw-preopen-escape')?.textContent).toContain(t('preopen.escape', 'ur'));
    expect(preopenOptions()).toEqual(w.defaultStarterOptions());
    expect(preopenOptions()).not.toContain(t('starter.default_0', 'en'));
    // Default starter chips under the welcome bubble relocalize too.
    const chips = [...document.querySelectorAll('.cw-message-chips .cw-chip')].map((el) => el.textContent);
    expect(chips.join(' ')).toContain(t('starter.default_0', 'ur'));
    expect(chips.join(' ')).not.toContain(t('starter.default_0', 'en'));
  });

  it('ur -> en: visible chrome flips back to English', () => {
    const w = mount('ur');
    expect(footerText()).toContain(stripTags(t('input.footer', 'ur')).split('·')[0].trim());

    w.applyRemoteConfig({ locale: 'en' });

    expect(footerText()).toContain('Your digital sales employee');
    expect((document.querySelector('.cw-human') as HTMLElement)?.title).toBe(t('human.button', 'en'));
    const panel = document.querySelector('.cw-preopen-panel');
    expect(panel?.textContent).toContain(t('preopen.status', 'en'));
    expect(panel?.textContent).toContain(t('preopen.prompt', 'en'));
    expect(preopenOptions()).toEqual(w.defaultStarterOptions());
  });

  it('guard: an active proactive prompt is not clobbered by a locale change', () => {
    const w = mount('en');
    w.toggle(); // close: proactive prompts only show on the closed launcher
    w.showProactivePrompt({ message: 'Still comparing vests?', options: ['Sizes', 'Delivery'], trigger: 'hesitation' });
    expect(document.querySelector('.cw-preopen-panel')?.textContent).toContain('Still comparing vests?');

    w.applyRemoteConfig({ locale: 'ur' });

    const panel = document.querySelector('.cw-preopen-panel');
    expect(panel?.textContent).toContain('Still comparing vests?');
    expect(preopenOptions()).toEqual(['Sizes', 'Delivery']);
    // Static chrome around it still relocalizes (closed widget's
    // container is out of the DOM, so read the footer element itself).
    expect(w.footerEl?.textContent).toContain(stripTags(t('input.footer', 'ur')).split('·')[0].trim());
  });

  it('guard: tenant-configured starter options keep tenant copy, footer branding stays hidden', () => {
    const w = mount('en', { starterOptions: ['Vest sizes', 'Delivery time'], hideBranding: true });
    expect(preopenOptions()).toEqual(['Vest sizes', 'Delivery time']);
    expect((document.querySelector('.cw-footer') as HTMLElement)?.style.display).toBe('none');

    w.applyRemoteConfig({ locale: 'ur' });

    expect(preopenOptions()).toEqual(['Vest sizes', 'Delivery time']);
    expect((document.querySelector('.cw-footer') as HTMLElement)?.style.display).toBe('none');
  });
});
