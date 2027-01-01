// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

/**
 * Widget 06:32 slice 2027-01-01 (Team 4 + 18/19), hunt-0553 residuals.
 * Typed-message selector sync already landed (widget-jan1); the same
 * class still broke on the persisted-profile paths hunt-0553 saw:
 *  1. Reload with a restored Roman Urdu transcript: selector +
 *     placeholder stayed English beside Roman Urdu history/chips.
 *  2. Restart after a Roman Urdu chat: visitorLocale cleared but
 *     the selector kept showing Roman Urdu over English chrome.
 *  3. A logo arriving via remote config had no error fallback, so a
 *     dead logo URL rendered the broken-image glyph in the header
 *     (mount-time logo already fell back to the monogram).
 */
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete (window as any).BurFlowConsent;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
});

function mount(extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'w0632-tenant', greeting: 'Hi!',
    locale: 'en', businessProfile: { businessType: 'ecommerce' },
    ...extra,
  } as any);
  widget.mount();
  return widget;
}
const select = () => document.querySelector('.cw-language') as HTMLSelectElement;

function seedTranscript(userText: string) {
  const sessionId = 'session_w0632restore1';
  window.localStorage.setItem('cw_session_w0632-tenant',
    JSON.stringify({ sessionId, expiresAt: Date.now() + 60_000 }));
  window.localStorage.setItem(`cw_msgs_${sessionId}`, JSON.stringify([
    { id: 'm1', role: 'assistant', content: 'Hi! How can I help?', timestamp: Date.now() },
    { id: 'm2', role: 'user', content: userText, timestamp: Date.now() },
    { id: 'm3', role: 'assistant', content: 'Vest ki price A$59.95 hai.', timestamp: Date.now() },
  ]));
}

describe('widget0632 selector sync on persisted-profile paths', () => {
  it('restored Roman Urdu transcript moves selector + placeholder off English', () => {
    seedTranscript('mujhe vest ki price batao, delivery kitne din mein milegi?');
    const w = mount();
    w.toggle();
    expect(select().value).toBe('ur-latn');
    // Display sync only: no explicit override is persisted.
    expect(window.localStorage.getItem('cw_locale_w0632-tenant')).toBeNull();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    expect(input.placeholder).toBe('Product, price ya shipping ke baare mein poochein...');
  });

  it('restored transcript never clobbers an explicit stored selector pick', () => {
    seedTranscript('mujhe vest ki price batao, delivery kitne din mein milegi?');
    window.localStorage.setItem('cw_locale_w0632-tenant', 'ar');
    const w = mount();
    w.toggle();
    expect(select().value).toBe('ar');
  });

  it('restart after a Roman Urdu chat returns the selector to the tenant locale', () => {
    const w = mount();
    w.toggle();
    (w as any).noteVisitorMessageLanguage('mujhe vest ki price batao, delivery kitne din mein milegi?');
    expect(select().value).toBe('ur-latn');
    w.resetConversation();
    expect(select().value).toBe('en');
  });
});

describe('widget0632 remote-config logo broken-image fallback', () => {
  it('dead logo URL from remote config swaps to the monogram, no broken glyph', () => {
    const w = mount();
    w.toggle();
    (w as any).applyRemoteConfig({
      companyName: 'Olive Table', logoUrl: 'https://cdn.example/dead-logo.png',
    });
    const logo = document.querySelector('img.cw-logo') as HTMLImageElement;
    expect(logo).toBeTruthy();
    logo.dispatchEvent(new Event('error'));
    expect(document.querySelector('img.cw-logo')).toBeNull();
    expect(document.querySelector('.cw-logo-monogram')?.textContent).toBe('O');
  });
});
