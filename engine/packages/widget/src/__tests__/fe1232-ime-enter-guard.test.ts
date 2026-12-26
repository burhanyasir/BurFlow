// @vitest-environment jsdom
// Team4 2026-12-26 12:32 PKT: IME composition Enter must not send.
// Visitors type in any language (Urdu on the English homepage is proven
// live); CJK visitors compose with an IME where Enter CONFIRMS the
// candidate — it is not "send". All four Enter-to-submit handlers
// (chat input, handoff email/phone/message) checked only key/shiftKey,
// so confirming a Japanese/Chinese/Korean candidate sent the
// half-composed message (and preventDefault broke the composition),
// and submitted the handoff form mid-composition. Fix class: every
// Enter-submit handler ignores composition Enter (isComposing, plus
// legacy keyCode 229 which Safari/older IMEs report instead).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('IME composition Enter does not send/submit', () => {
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

  function mount() {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale: 'en' } as any);
    widget.mount();
    const w = widget as any;
    w.toggle();
    return w;
  }
  const enter = (el: HTMLElement, init: KeyboardEventInit & { keyCode?: number } = {}) => {
    const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
    if (init.keyCode !== undefined) Object.defineProperty(e, 'keyCode', { value: init.keyCode });
    el.dispatchEvent(e);
    return e;
  };

  it('chat input: composing Enter neither sends nor preventDefaults', () => {
    const w = mount();
    const send = vi.spyOn(w, 'send');
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = '価格は';
    const e = enter(input, { isComposing: true });
    expect(send).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
    expect(input.value).toBe('価格は');
  });

  it('chat input: legacy keyCode 229 Enter does not send', () => {
    const w = mount();
    const send = vi.spyOn(w, 'send');
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = '价格';
    enter(input, { keyCode: 229 });
    expect(send).not.toHaveBeenCalled();
  });

  it('chat input: plain Enter still sends, Shift+Enter still does not', () => {
    const w = mount();
    const send = vi.spyOn(w, 'send').mockImplementation(() => {});
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'hello';
    enter(input, { shiftKey: true });
    expect(send).not.toHaveBeenCalled();
    const e = enter(input);
    expect(send).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it('handoff email/phone/message: composing Enter does not submit, plain Enter does', () => {
    const w = mount();
    w.showHandoffForm();
    const submit = vi.spyOn(w, 'submitHandoff').mockImplementation(async () => {});
    for (const sel of ['.cw-handoff-email', '.cw-handoff-phone', '.cw-handoff-message']) {
      const el = document.querySelector(sel) as HTMLElement;
      expect(el, sel).toBeTruthy();
      enter(el, { isComposing: true });
      enter(el, { keyCode: 229 });
    }
    expect(submit).not.toHaveBeenCalled();
    enter(document.querySelector('.cw-handoff-message') as HTMLElement);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
