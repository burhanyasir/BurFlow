// @vitest-environment jsdom
// Team4 2026-12-26 18:32 PKT: remote-config locale change never reaches
// the already-rendered chrome. The widget mounts from the embed (often
// English/default), then applyRemoteConfig merges the tenant's stored
// locale (server resolvePublicLocale) — header subtitle and new messages
// switch language, but container/bubble/pre-open lang+dir and the static
// aria-labels (close/restart/human/send/input/messages) stay in the
// mount locale. An Urdu/Arabic tenant therefore gets RTL text announced
// as English by screen readers, in an LTR layout, with English control
// names — lang-of-parts broken for the whole panel, not one string.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

describe('remote config locale change updates rendered chrome', () => {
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

  function mount(locale: string) {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'WagBreeze', locale } as any);
    widget.mount();
    return widget as any;
  }

  it('en -> ur remote locale flips lang/dir and relabels controls', () => {
    const w = mount('en');
    w.toggle();
    expect(document.querySelector('.cw-container')?.getAttribute('lang')).toBe('en');
    expect(document.querySelector('.cw-close')?.getAttribute('aria-label')).toBe(t('header.close', 'en'));

    w.applyRemoteConfig({ locale: 'ur' });

    const container = document.querySelector('.cw-container');
    expect(container?.getAttribute('lang')).toBe('ur');
    expect(container?.getAttribute('dir')).toBe('rtl');
    expect(document.querySelector('.cw-close')?.getAttribute('aria-label')).toBe(t('header.close', 'ur'));
    expect(document.querySelector('.cw-restart')?.getAttribute('aria-label')).toBe(t('header.restart', 'ur'));
    expect(document.querySelector('.cw-human')?.getAttribute('aria-label')).toBe(t('human.button', 'ur'));
    expect(document.querySelector('.cw-send')?.getAttribute('aria-label')).toBe(t('input.send', 'ur'));
    expect(document.querySelector('.cw-input')?.getAttribute('aria-label')).toBe(t('input.label', 'ur'));
    expect(document.querySelector('.cw-messages')?.getAttribute('aria-label')).toBe(t('chat.messages', 'ur'));
  });

  it('ur -> en remote locale flips back to ltr English chrome', () => {
    const w = mount('ur');
    w.toggle();
    expect(document.querySelector('.cw-container')?.getAttribute('dir')).toBe('rtl');

    w.applyRemoteConfig({ locale: 'en' });

    const container = document.querySelector('.cw-container');
    expect(container?.getAttribute('lang')).toBe('en');
    expect(container?.getAttribute('dir')).toBe('ltr');
    expect(document.querySelector('.cw-close')?.getAttribute('aria-label')).toBe(t('header.close', 'en'));
    expect(document.querySelector('.cw-send')?.getAttribute('aria-label')).toBe(t('input.send', 'en'));
  });

  it('same-locale poll does not disturb chrome or a typed draft', () => {
    const w = mount('en');
    w.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'draft text';
    w.applyRemoteConfig({ locale: 'en' });
    expect(document.querySelector('.cw-container')?.getAttribute('lang')).toBe('en');
    expect(document.querySelector('.cw-close')?.getAttribute('aria-label')).toBe(t('header.close', 'en'));
    expect(input.value).toBe('draft text');
  });
});
