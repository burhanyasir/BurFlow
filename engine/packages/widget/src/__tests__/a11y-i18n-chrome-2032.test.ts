// @vitest-environment jsdom
// Team4 2026-12-21 20:32 PKT: a11y chrome labels (aria-labels, buttons,
// handoff form labels, busy copy, unread suffix) must be translated in
// every shipped locale, not silently fall back to English via t().
// Placeholder starter copy is a separate, larger residual (see report).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t, LOCALES } from '../i18n';

const CHROME_KEYS = [
  'input.label', 'input.stop', 'header.restart',
  'chat.messages', 'chat.suggested', 'chat.products', 'chat.try_again',
  'preopen.dismiss',
  'handoff.email_label', 'handoff.phone_label', 'handoff.message_label',
  'handoff.email_error', 'handoff.close', 'handoff.dismiss',
  'error.busy', 'human.button', 'human.sent',
  'product.view', 'product.ask_order', 'product.source',
  'bubble.unread_one', 'bubble.unread_many',
];

describe('a11y chrome i18n completeness', () => {
  it('every chrome key is translated (not English fallback) in every locale', () => {
    const failures: string[] = [];
    for (const locale of LOCALES) {
      for (const key of CHROME_KEYS) {
        const value = t(key, locale);
        if (!value) failures.push(`${locale}:${key} empty`);
        // 'Email' and 'Stop' (da/ga) are legitimately identical to English.
        else if (locale !== 'en' && key !== 'handoff.email_label' && key !== 'input.stop' && value === t(key, 'en')) {
          failures.push(`${locale}:${key} English fallback`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('unread templates carry the {count} placeholder', () => {
    for (const locale of LOCALES) {
      expect(t('bubble.unread_one', locale)).toContain('{count}');
      expect(t('bubble.unread_many', locale)).toContain('{count}');
    }
  });
});

describe('unread launcher aria-label localization', () => {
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

  it('German launcher announces unread count in German, not English', () => {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', locale: 'de' } as any);
    widget.mount();
    (widget as any).unreadCount = 2;
    (widget as any).updateBadge();
    const label = document.querySelector('.cw-bubble')?.getAttribute('aria-label') || '';
    expect(label).toContain('2');
    expect(label).not.toContain('unread message');
    (widget as any).unreadCount = 1;
    (widget as any).updateBadge();
    const labelOne = document.querySelector('.cw-bubble')?.getAttribute('aria-label') || '';
    expect(labelOne).toContain('1');
    expect(labelOne).not.toContain('unread message');
    expect(labelOne).not.toBe(label);
  });

  it('English launcher keeps the exact existing wording', () => {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets' } as any);
    widget.mount();
    (widget as any).unreadCount = 2;
    (widget as any).updateBadge();
    expect(document.querySelector('.cw-bubble')?.getAttribute('aria-label')).toContain('2 unread messages');
    (widget as any).unreadCount = 1;
    (widget as any).updateBadge();
    expect(document.querySelector('.cw-bubble')?.getAttribute('aria-label')).toContain('1 unread message');
  });
});
