// @vitest-environment jsdom
// Team4 2026-12-26 16:32 PKT: message timestamp crashes on POSIX-style
// locale tags. config.locale reaches the widget raw from the embed
// (data-lang="ur_PK" / "de_DE" is the common POSIX spelling) and from
// remote config (server returns an explicit stored locale unchecked).
// Every other chrome string goes through t()/detectLocale(), which
// tolerates those spellings, but renderMessage fed the raw tag to
// Date.toLocaleTimeString(), which throws RangeError ("Incorrect
// locale information provided") for underscore tags — before the
// message row is appended, so the bubble never renders and the send
// path dies with it. A garbage tag must likewise fall back, not throw,
// and a valid region tag (en-GB) must keep its regional format.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('message timestamp tolerates raw locale tags', () => {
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
    const w = widget as any;
    w.toggle();
    return w;
  }

  it('POSIX underscore locale (ur_PK) renders messages instead of throwing', () => {
    const w = mount('ur_PK');
    expect(() => w.addMessage({ role: 'user', content: 'Assalam o alaikum' })).not.toThrow();
    const row = document.querySelector('.cw-message-user');
    expect(row?.textContent).toContain('Assalam o alaikum');
    expect(row?.querySelector('.cw-msg-time')?.textContent?.trim()).toBeTruthy();
  });

  it('POSIX underscore locale (de_DE) renders the welcome message', () => {
    expect(() => mount('de_DE')).not.toThrow();
    expect(document.querySelector('.cw-message-assistant')).toBeTruthy();
    expect(document.querySelector('.cw-msg-time')?.textContent?.trim()).toBeTruthy();
  });

  it('garbage locale tag falls back instead of throwing', () => {
    const w = mount('!!!not-a-locale!!!');
    expect(() => w.addMessage({ role: 'user', content: 'hello' })).not.toThrow();
    expect(document.querySelector('.cw-message-user .cw-msg-time')?.textContent?.trim()).toBeTruthy();
  });

  it('valid region tag keeps its regional time format (en-GB is 24h)', () => {
    const w = mount('en-GB');
    w.addMessage({ role: 'user', content: 'hello' });
    const times = [...document.querySelectorAll('.cw-msg-time')].map((el) => el.textContent || '');
    expect(times.length).toBeGreaterThan(0);
    for (const time of times) expect(time).toMatch(/^\d{2}:\d{2}$/);
  });

  it('plain supported locale still renders a timestamp', () => {
    const w = mount('en');
    w.addMessage({ role: 'user', content: 'hello' });
    expect(document.querySelector('.cw-message-user .cw-msg-time')?.textContent?.trim()).toBeTruthy();
  });
});
