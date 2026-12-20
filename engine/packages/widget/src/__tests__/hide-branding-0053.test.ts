// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// P1-3 (frontend-public hunt 2026-12-19): Advanced white-label must
// actually hide the "Powered by BurFlow" footer. The server computes
// hideBranding from plan + stored flag; the widget honours the
// boolean, including flips arriving via the 30s config poll.
let widget: ChatWidget | undefined;

function mount(extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({ apiUrl: 'http://test', sessionId: `s-${Math.random()}`, greeting: 'Hi!', ...extra } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function footer(): HTMLElement | null {
  return document.querySelector('.cw-footer');
}

beforeEach(() => {
  document.body.innerHTML = '';
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});

afterEach(() => {
  widget?.destroy();
  widget = undefined;
  vi.unstubAllGlobals();
});

describe('white-label footer (hideBranding)', () => {
  it('shows the attribution footer by default (non-Advanced unchanged)', () => {
    mount();
    expect(footer()).toBeTruthy();
    expect(footer()!.style.display).not.toBe('none');
    expect(footer()!.textContent).toContain('BurFlow');
  });

  it('hides the footer when hideBranding is set at mount', () => {
    mount({ hideBranding: true });
    expect(footer()).toBeTruthy();
    expect(footer()!.style.display).toBe('none');
  });

  it('hides and restores the footer when remote config flips the flag', () => {
    const w = mount();
    expect(footer()!.style.display).not.toBe('none');
    (w as any).applyRemoteConfig({ hideBranding: true });
    expect(footer()!.style.display).toBe('none');
    (w as any).applyRemoteConfig({ hideBranding: false });
    expect(footer()!.style.display).not.toBe('none');
  });
});
