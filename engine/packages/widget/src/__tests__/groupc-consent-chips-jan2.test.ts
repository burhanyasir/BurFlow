// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { consentChoiceKey } from '../consent';
import { localizeStarterLabel } from '../i18n';

/**
 * GroupC jan2: (10) fresh-profile consent — code path shows the
 * prompt at mount; the bug class was data-token embeds mounting
 * tenant-less so the choice stored under the shared 'site' key.
 * Remote config now names the tenant and the widget re-keys.
 * (11) Arabic starter chips + tofu font stack.
 */
let widget: ChatWidget | undefined;

function cardVisible(): boolean {
  const el = document.querySelector('.cw-consent-card') as HTMLElement | null;
  return Boolean(el && el.style.display !== 'none');
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete (window as any).BurFlowConsent;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('/api/widget/config')) {
      return {
        ok: true, status: 200,
        json: async () => ({ tenantId: 'tenant-from-token', locale: 'en' }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
});

afterEach(() => {
  widget?.destroy();
  widget = undefined;
  delete (window as any).BurFlowConsent;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('groupC consent tenant re-key', () => {
  it('fresh profile: prompt shows at mount for a data-token embed', () => {
    widget = new ChatWidget({
      apiUrl: 'http://test', widgetToken: 'tok',
      sessionId: 's1', greeting: 'Hi!',
    } as any);
    widget.mount();
    expect(cardVisible()).toBe(true);
  });

  it('decision after config lands stores per tenant, not site', async () => {
    widget = new ChatWidget({
      apiUrl: 'http://test', widgetToken: 'tok',
      sessionId: 's2', greeting: 'Hi!',
    } as any);
    widget.mount();
    await vi.advanceTimersByTimeAsync(10);
    const accept = document.querySelector('.cw-consent-accept') as HTMLElement;
    accept.click();
    expect(window.localStorage.getItem(consentChoiceKey('tenant-from-token')))
      .toBe('granted');
    expect(window.localStorage.getItem(consentChoiceKey(undefined))).toBeNull();
  });

  it('stored tenant choice hides prompt once config names tenant', async () => {
    window.localStorage.setItem(consentChoiceKey('tenant-from-token'), 'denied');
    widget = new ChatWidget({
      apiUrl: 'http://test', widgetToken: 'tok',
      sessionId: 's3', greeting: 'Hi!',
    } as any);
    widget.mount();
    await vi.advanceTimersByTimeAsync(10);
    expect(cardVisible()).toBe(false);
    expect((window as any).BurFlowConsent).toBe('denied');
  });
});

describe('groupC Arabic starter chips + font', () => {
  it('known starter labels localize ar/ur, tenant words pass through', () => {
    expect(localizeStarterLabel('View Pricing', 'ar')).toMatch(/[\u0600-\u06FF]/);
    expect(localizeStarterLabel('Book a Demo', 'ur')).toMatch(/[\u0600-\u06FF]/);
    expect(localizeStarterLabel('Our family story', 'ar')).toBe('Our family story');
    expect(localizeStarterLabel('View Pricing', 'en')).toBe('View Pricing');
  });

  it('container font stack names Arabic-capable families', () => {
    widget = new ChatWidget({
      apiUrl: 'http://test', tenantId: 't1', widgetToken: 'tok',
      sessionId: 's4', greeting: 'Hi!', locale: 'ar',
    } as any);
    widget.mount();
    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    expect(bubble.style.fontFamily).toContain('Noto Naskh Arabic');
  });
});
