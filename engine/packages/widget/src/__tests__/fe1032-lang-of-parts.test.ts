// @vitest-environment jsdom
// Team4 2026-12-26 10:32 PKT: language of parts (WCAG 3.1.2).
// sup0832 made message/chip DIRECTION follow content, but lang stayed
// the widget locale everywhere: on the English homepage an Urdu/Arabic
// reply (visual-0953 Urdu Starter ask, Urdu chips) inherits lang="en"
// from the container, and the SR announcer is pinned lang="en" too —
// a screen reader pronounces Urdu/Arabic text with an English voice
// (or skips it). Fix class: content whose script identifies its
// language gets that lang on the message content, chips and announcer;
// script-ambiguous text (Latin) keeps the locale fallback, never a
// guessed lang.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { langForText } from '../i18n';

describe('content language of parts (visual-0953 Urdu on English widget)', () => {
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
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale } as any);
    widget.mount();
    return widget as any;
  }
  const lastContent = (sel: string) => {
    const rows = document.querySelectorAll(sel);
    return rows[rows.length - 1].querySelector('.cw-message-content') as HTMLElement;
  };

  it('langForText identifies script-unambiguous languages only', () => {
    expect(langForText('اسٹارٹر پلان کی قیمت کیا ہے؟')).toBe('ur'); // Urdu-specific ٹ/ے
    expect(langForText('آپ کی قیمتیں کیا ہیں؟')).toBe('ur');
    expect(langForText('ما هي أسعاركم؟')).toBe('ar'); // Arabic, no Urdu letters
    expect(langForText('خطة Starter هي $29 شهريًا')).toBe('ar');
    expect(langForText('מה המחיר?')).toBe('he');
    expect(langForText('Ποια είναι η τιμή;')).toBe('el');
    // Latin script is shared by en/de/fr/… — never guess.
    expect(langForText('Starter is $29/month')).toBeUndefined();
    expect(langForText('Wie viel kostet das?')).toBeUndefined();
    expect(langForText('👍 $29')).toBeUndefined();
    expect(langForText('')).toBeUndefined();
    expect(langForText(undefined)).toBeUndefined();
  });

  it('Urdu reply + user turn on English widget carry lang="ur", not inherited en', () => {
    const w = mount('en');
    w.toggle();
    w.addMessage({ role: 'user', content: 'اسٹارٹر پلان کی قیمت کیا ہے؟' });
    w.addMessage({ role: 'assistant', content: 'اسٹارٹر پلان $29 ہے اور اس میں 3,000 گفتگو شامل ہیں۔' });
    expect(lastContent('.cw-message-user').getAttribute('lang')).toBe('ur');
    expect(lastContent('.cw-message-assistant').getAttribute('lang')).toBe('ur');
  });

  it('Arabic reply carries lang="ar"; English reply keeps locale fallback (no guessed lang)', () => {
    const w = mount('en');
    w.toggle();
    w.addMessage({ role: 'assistant', content: 'خطة Starter هي $29 شهريًا' });
    expect(lastContent('.cw-message-assistant').getAttribute('lang')).toBe('ar');
    w.addMessage({ role: 'assistant', content: 'Starter is $29/month' });
    expect(lastContent('.cw-message-assistant').getAttribute('lang')).toBeNull();
  });

  it('Urdu chips carry lang="ur" on group and buttons', () => {
    const w = mount('en');
    w.toggle();
    const msg = w.addMessage({ role: 'assistant', content: 'Hi! What brings you here today?' });
    const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
    w.renderMessageChips(msgEl, [
      { label: 'قیمتیں دیکھیں', payload: 'قیمتیں دیکھیں', category: 'pricing' },
      { label: 'ڈیمو بک کریں', payload: 'ڈیمو بک کریں', category: 'demo' },
    ], []);
    const chips = msgEl.querySelector('.cw-message-chips') as HTMLElement;
    expect(chips.getAttribute('lang')).toBe('ur');
    chips.querySelectorAll('.cw-chip').forEach((chip) => {
      expect(chip.getAttribute('lang')).toBe('ur');
    });
  });

  it('streaming Urdu reply gains lang="ur" once text arrives', () => {
    const w = mount('en');
    w.toggle();
    const msg = w.addMessage({ role: 'assistant', content: '', streaming: true });
    const content = document.querySelector(`[data-message-id="${msg.id}"] .cw-message-content`) as HTMLElement;
    expect(content.getAttribute('lang')).toBeNull();
    msg.content = 'اسٹارٹر پلان $29 ہے۔';
    msg.streaming = false;
    w.updateMessageContent(msg);
    expect(content.getAttribute('lang')).toBe('ur');
  });

  it('SR announcer speaks a completed Urdu reply as Urdu, English status as locale', () => {
    vi.useFakeTimers();
    const w = mount('en');
    w.toggle();
    const msg = w.addMessage({ role: 'assistant', content: '', streaming: true });
    msg.content = 'اسٹارٹر پلان $29 ہے اور اس میں 3,000 گفتگو شامل ہیں۔';
    msg.streaming = false;
    w.updateMessageContent(msg);
    vi.advanceTimersByTime(60);
    const announcer = document.querySelector('.cw-sr-announcer') as HTMLElement;
    expect(announcer.textContent).toContain('اسٹارٹر');
    expect(announcer.getAttribute('lang')).toBe('ur');
    // A later English announcement must not stay pinned to Urdu.
    w.announceStatus('A human teammate has joined the chat.');
    vi.advanceTimersByTime(60);
    expect(announcer.getAttribute('lang')).toBe('en');
  });
});
