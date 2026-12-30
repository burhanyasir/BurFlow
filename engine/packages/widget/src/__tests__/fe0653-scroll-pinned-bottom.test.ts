// @vitest-environment jsdom
// fe0653: every passive transcript update (each streamed token,
// operator/takeover message, cross-tab sync, completion) called
// scrollToBottom() unconditionally. A visitor who scrolled up to
// re-read an earlier price/policy while a long answer streamed was
// yanked back to the bottom on the next token — reading history
// during a stream was impossible. Passive updates must only follow
// the bottom while the visitor is already pinned near it; the
// visitor's own send / opening the widget still forces the bottom.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('passive updates respect a scrolled-up visitor (fe0653)', () => {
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

  function mount() {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme' } as any);
    widget.mount();
    (widget as any).toggle();
    const el = document.querySelector('.cw-messages') as HTMLDivElement;
    Object.defineProperty(el, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: 400, configurable: true });
    el.scrollTop = 1600; // pinned at bottom (2000-400)
    return { w: widget as any, el };
  }
  const userScrollsTo = (el: HTMLDivElement, top: number) => {
    el.scrollTop = top;
    el.dispatchEvent(new Event('scroll'));
  };

  it('streamed-token scroll does not yank a visitor who scrolled up', () => {
    const { w, el } = mount();
    userScrollsTo(el, 200); // reading history, far from bottom
    w.scrollToBottom(); // onToken / operator / sync passive path
    expect(el.scrollTop).toBe(200);
  });

  it('passive scroll still follows while pinned near the bottom', () => {
    const { w, el } = mount();
    userScrollsTo(el, 1550); // within pin threshold of bottom (1600)
    w.scrollToBottom();
    expect(el.scrollTop).toBe(2000);
  });

  it('scrolling back to the bottom re-pins passive following', () => {
    const { w, el } = mount();
    userScrollsTo(el, 200);
    w.scrollToBottom();
    expect(el.scrollTop).toBe(200);
    userScrollsTo(el, 1600);
    el.scrollTop = 1500; // new content grew below; still pinned
    w.scrollToBottom();
    expect(el.scrollTop).toBe(2000);
  });

  it('forced scroll (own send / open) always lands at the bottom', () => {
    const { w, el } = mount();
    userScrollsTo(el, 200);
    w.scrollToBottom(true);
    expect(el.scrollTop).toBe(2000);
    // …and re-pins, so the reply stream that follows is followed.
    el.scrollTop = 1500;
    w.scrollToBottom();
    expect(el.scrollTop).toBe(2000);
  });
});
