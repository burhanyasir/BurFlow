// @vitest-environment jsdom
// Team4 2026-12-26 20:32 PKT: the monthly-quota bubble (quota1153) was
// localized in English only. 'error.quota' exists in the en catalog
// but in none of the other 25, so t() silently fell back to English:
// an Urdu/Arabic/German visitor whose tenant hit its conversation
// limit got an English explanation inside a panel whose lang/dir say
// otherwise (screen reader pronounces it with the wrong voice, and a
// visitor who does not read English never learns why replies stopped
// or that retrying cannot help until next month). Every supported
// locale must carry its own quota copy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { LOCALES, t } from '../i18n';

describe('monthly-quota copy exists in every locale', () => {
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

  it('no locale falls back to the English quota text', () => {
    const english = t('error.quota', 'en');
    expect(english).toBeTruthy();
    for (const locale of LOCALES) {
      const copy = t('error.quota', locale);
      expect(copy, locale).toBeTruthy();
      if (locale !== 'en') expect(copy, locale).not.toBe(english);
    }
  });

  it('Arabic and Urdu quota copy is in Arabic script, not Latin fallback', () => {
    for (const locale of ['ar', 'ur']) {
      expect(t('error.quota', locale), locale).toMatch(/[؀-ۿ]/);
    }
  });

  it('quota bubble in an Urdu widget renders Urdu copy with no Try again', () => {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'WagBreeze', locale: 'ur' } as any);
    widget.mount();
    const w = widget as any;
    w.toggle();
    const msg = w.addMessage({ role: 'assistant', content: '' });
    w.showUnavailable(msg, 'price?', t('error.quota', 'ur'));
    const row = document.querySelector(`[data-message-id="${msg.id}"]`);
    expect(row?.textContent).toContain(t('error.quota', 'ur'));
    expect(row?.textContent).not.toContain('monthly conversation limit');
    // Quota cannot succeed on retry — no button, by design (quota1153).
    expect(row?.querySelector('.cw-try-again')).toBeNull();
  });
});
