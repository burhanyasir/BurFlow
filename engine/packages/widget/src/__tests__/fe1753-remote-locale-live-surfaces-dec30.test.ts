// @vitest-environment jsdom
// Hunt 1753 PKT 2026-12-30 (frontend/widget): the visitor widget has no
// language/RTL selector by design — locale comes from the embed or the
// owner's dashboard choice ("Chat on your website" selector), which
// lands via remote config AFTER mount. fe1832/fe0432/fe0553 relocalized
// lang/dir, aria-labels, footer, pre-open text, starter chips and a live
// connection-error banner on that late locale change, but the one-shot
// surfaces built once kept the mount language for as long as they stay
// up: the lead handoff form (until submit/dismiss), the human-takeover
// banner (until release) and the busy notice. An Urdu/Arabic tenant
// whose visitor opened the chat + contact form before config landed
// (cold wake makes this seconds-long) got an RTL panel with Urdu chips
// around an English lead form — the exact surface that captures the
// lead — while its submit-time errors already spoke the new locale.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

describe('remote locale change relocalizes live one-shot surfaces (fe1753)', () => {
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
    widget.toggle();
    return widget as any;
  }

  it('en -> ur: open handoff form relocalizes, typed values + focus survive', () => {
    const w = mount('en');
    w.maybeShowHandoffForm({ explicit: true });
    const email = document.querySelector('.cw-handoff-email') as HTMLInputElement;
    expect(email).toBeTruthy();
    email.value = 'visitor@example.com';
    email.dispatchEvent(new Event('input', { bubbles: true }));
    const phone = document.querySelector('.cw-handoff-phone') as HTMLInputElement;
    phone.value = '+92 300 1234567';
    phone.dispatchEvent(new Event('input', { bubbles: true }));
    email.focus();
    expect(document.querySelector('.cw-handoff')?.textContent).toContain(t('handoff.instruction', 'en'));

    w.applyRemoteConfig({ locale: 'ur' });

    const form = document.querySelector('.cw-handoff');
    expect(form?.textContent).toContain(t('handoff.instruction', 'ur'));
    expect(form?.textContent).toContain(t('handoff.email_label', 'ur'));
    expect(form?.textContent).toContain(t('handoff.submit', 'ur'));
    expect(form?.textContent).not.toContain(t('handoff.instruction', 'en'));
    expect((document.querySelector('.cw-handoff-email') as HTMLInputElement).value)
      .toBe('visitor@example.com');
    expect((document.querySelector('.cw-handoff-phone') as HTMLInputElement).value)
      .toBe('+92 300 1234567');
    expect(document.activeElement?.classList.contains('cw-handoff-email')).toBe(true);
  });

  it('en -> ur: visible takeover banner and busy notice relocalize', () => {
    const w = mount('en');
    w.showTakeoverBanner();
    w.showBusyNotice();
    expect(document.querySelector('.cw-takeover')?.textContent)
      .toContain(t('takeover.banner_title', 'en'));
    expect(document.querySelector('.cw-busy-notice')?.textContent)
      .toBe(t('error.busy', 'en'));

    w.applyRemoteConfig({ locale: 'ur' });

    const banner = document.querySelector('.cw-takeover');
    expect(banner?.textContent).toContain(t('takeover.banner_title', 'ur'));
    expect(banner?.textContent).toContain(t('takeover.banner_desc', 'ur'));
    expect(banner?.textContent).not.toContain(t('takeover.banner_title', 'en'));
    const busy = document.querySelector('.cw-busy-notice') as HTMLElement;
    expect(busy?.textContent).toBe(t('error.busy', 'ur'));
    expect(busy?.getAttribute('lang')).toBe('ur');
    expect(busy?.getAttribute('dir')).toBe('rtl');
  });

  it('guard: handoff form not open yet opens in the new locale (no double render)', () => {
    const w = mount('en');
    w.applyRemoteConfig({ locale: 'ur' });
    w.maybeShowHandoffForm({ explicit: true });
    expect(document.querySelector('.cw-handoff')?.textContent)
      .toContain(t('handoff.instruction', 'ur'));
  });

  it('guard: a handoff submit in flight is not rebuilt under the visitor', () => {
    const w = mount('en');
    w.maybeShowHandoffForm({ explicit: true });
    const emailBefore = document.querySelector('.cw-handoff-email');
    w.handoffSubmitting = true;

    w.applyRemoteConfig({ locale: 'ur' });

    // Same node: the in-flight submit still owns this exact form.
    expect(document.querySelector('.cw-handoff-email')).toBe(emailBefore);
  });
});
