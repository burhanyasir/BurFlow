// @vitest-environment jsdom
// fe0553: the token-exchange failure banner was the one visible chrome
// surface never localized. index.ts hardcoded English copy and
// setConnectionError set no lang/dir, so an Arabic/Urdu (RTL) or German
// tenant whose public-token exchange failed got an English LTR alert
// read by screen readers in the host page's language — while every
// sibling surface (busy notice fe0453, container/bubble/pre-open
// applyLocaleChrome) follows the widget locale. The banner also stayed
// in the mount locale when remote config later changed the locale.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

describe('connection-error banner follows widget locale', () => {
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
    delete (window as any).__CURRENT_WIDGET;
    delete (window as any).__BurFlowWidgetInstance;
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  function mount(locale: string) {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale } as any);
    widget.mount();
    return widget as any;
  }
  const banner = () => document.querySelector('.cw-connection-error') as HTMLElement | null;

  it('autoInit token-exchange failure shows localized RTL banner for data-lang=ar', async () => {
    const script = document.createElement('script');
    script.src = '/widget/widget.js';
    script.setAttribute('data-tenant-id', 'demo-tenant');
    script.setAttribute('data-lang', 'ar');
    document.body.appendChild(script);
    try {
      Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
    } catch { /* jsdom may pin readyState */ }
    await import('../index');
    await new Promise((r) => setTimeout(r, 30));
    widget = (window as any).__CURRENT_WIDGET;
    const el = banner();
    expect(el).toBeTruthy();
    expect(el!.textContent).toBe(t('error.stream', 'ar'));
    expect(el!.getAttribute('lang')).toBe('ar');
    expect(el!.getAttribute('dir')).toBe('rtl');
    expect(el!.getAttribute('role')).toBe('alert');
  });

  it('default banner copy is the widget locale (de), with lang/dir', () => {
    const w = mount('de');
    w.setConnectionError();
    const el = banner();
    expect(el!.textContent).toBe(t('error.stream', 'de'));
    expect(el!.getAttribute('lang')).toBe('de');
    expect(el!.getAttribute('dir')).toBe('ltr');
  });

  it('remote locale change re-renders a live localized banner', () => {
    const w = mount('en');
    w.setConnectionError();
    expect(banner()!.textContent).toBe(t('error.stream', 'en'));
    w.config.locale = 'ur';
    w.applyLocaleChrome();
    expect(banner()!.textContent).toBe(t('error.stream', 'ur'));
    expect(banner()!.getAttribute('lang')).toBe('ur');
    expect(banner()!.getAttribute('dir')).toBe('rtl');
  });

  it('explicit message is preserved verbatim and null still clears', () => {
    const w = mount('ar');
    w.setConnectionError('Custom outage note');
    expect(banner()!.textContent).toBe('Custom outage note');
    // A locale flip must not clobber caller-supplied copy.
    w.config.locale = 'de';
    w.applyLocaleChrome();
    expect(banner()!.textContent).toBe('Custom outage note');
    w.setConnectionError(null);
    expect(banner()).toBeNull();
  });
});
