// @vitest-environment jsdom
// Team4 2026-12-26 08:32 PKT: visual-0753 Arabic HOME partial RTL.
// Widget locale was English (homepage), visitor typed Arabic, reply and
// chips came back Arabic — but bubble alignment and chip flow stayed
// LTR because dir was set from the widget locale only, never from the
// message/chip content. Assistant text right-aligned (dir=auto) inside
// a left bubble, Arabic chips flowed left-to-right.
// Fix class: a message row / chips group takes its direction from its
// own content (first strong character, like dir=auto), falling back to
// the widget locale when content has no strong character.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { dirForText } from '../i18n';

describe('content-driven RTL direction (visual-0753)', () => {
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

  function mount(locale: string) {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale } as any);
    widget.mount();
    return widget as any;
  }

  it('dirForText follows the first strong character', () => {
    expect(dirForText('ما هي أسعاركم؟')).toBe('rtl'); // Arabic
    expect(dirForText('آپ کی قیمتیں کیا ہیں؟')).toBe('rtl'); // Urdu
    expect(dirForText('$29 هو سعر البداية')).toBe('rtl'); // price first, still Arabic
    expect(dirForText('Starter is $29/month')).toBe('ltr');
    expect(dirForText('👍 $29')).toBeUndefined(); // no strong char
    expect(dirForText('')).toBeUndefined();
    expect(dirForText(undefined)).toBeUndefined();
  });

  it('Arabic reply on an English-locale widget renders an RTL row (bubble at inline-start)', () => {
    const w = mount('en');
    w.toggle();
    w.addMessage({ role: 'user', content: 'ما هي أسعاركم؟' });
    w.addMessage({ role: 'assistant', content: 'خطة Starter هي $29 شهريًا' });
    const user = document.querySelector('.cw-message-user') as HTMLElement;
    const asstRows = document.querySelectorAll('.cw-message-assistant');
    const asst = asstRows[asstRows.length - 1] as HTMLElement; // after welcome
    expect(user.getAttribute('dir')).toBe('rtl');
    expect(asst.getAttribute('dir')).toBe('rtl');
  });

  it('Arabic chips flow RTL even on an English welcome row', () => {
    const w = mount('en');
    w.toggle();
    const msg = w.addMessage({ role: 'assistant', content: 'Hi! What brings you here today?' });
    const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
    w.renderMessageChips(msgEl, [
      { label: 'عرض الأسعار', payload: 'عرض الأسعار', category: 'pricing' },
      { label: 'احجز عرضًا', payload: 'احجز عرضًا', category: 'demo' },
    ], []);
    const chips = msgEl.querySelector('.cw-message-chips') as HTMLElement;
    expect(chips.getAttribute('dir')).toBe('rtl');
    chips.querySelectorAll('.cw-chip').forEach((chip) => {
      expect(chip.getAttribute('dir')).toBe('auto');
    });
  });

  it('streaming Arabic reply flips its row to RTL once text arrives', () => {
    const w = mount('en');
    w.toggle();
    const msg = w.addMessage({ role: 'assistant', content: '', streaming: true });
    const row = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLElement;
    expect(row.getAttribute('dir')).toBe('ltr'); // empty: locale fallback
    msg.content = 'خطة Starter هي $29 شهريًا';
    msg.streaming = false;
    w.updateMessageContent(msg);
    expect(row.getAttribute('dir')).toBe('rtl');
  });

  it('English content stays LTR; neutral content falls back to locale', () => {
    const w = mount('en');
    w.toggle();
    w.addMessage({ role: 'assistant', content: 'Starter is $29/month' });
    w.addMessage({ role: 'user', content: '👍' });
    const rows = document.querySelectorAll('.cw-message');
    expect(rows[rows.length - 2].getAttribute('dir')).toBe('ltr');
    expect(rows[rows.length - 1].getAttribute('dir')).toBe('ltr');
  });

  it('Arabic-locale widget keeps RTL rows for neutral/Arabic content (no regression)', () => {
    const w = mount('ar');
    w.toggle();
    w.addMessage({ role: 'assistant', content: '👍' });
    const rows = document.querySelectorAll('.cw-message-assistant');
    const row = rows[rows.length - 1] as HTMLElement;
    expect(row.getAttribute('dir')).toBe('rtl');
    expect(document.querySelector('.cw-container')?.getAttribute('dir')).toBe('rtl');
  });
});
