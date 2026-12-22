// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Team4 2026-12-21 22:32 PKT — background/async updates must not drop
// keyboard focus to <body> or pass silently for screen-reader users.
// Paths covered: config-poll re-renders (pre-open options, starter
// chips), action-panel wipes, human-takeover banner + chip removal,
// conversation reset. jsdom evidence only — no real SR/device claim.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  return widget;
}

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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a11y focus preservation on background re-renders (2232)', () => {
  it('config-poll re-render of pre-open options keeps focus on the same option', () => {
    const w = mount();
    const panel = document.querySelector('.cw-preopen-panel') as HTMLElement;
    panel.style.display = 'block';
    const before = [...panel.querySelectorAll('.cw-preopen-option')] as HTMLElement[];
    expect(before.length).toBeGreaterThan(1);
    before[1].focus();
    expect(document.activeElement).toBe(before[1]);

    // applyRemoteConfig() calls this on every poll where the welcome
    // signature changed — it wipes and rebuilds the option buttons.
    (w as any).renderPreOpenOptions();

    const after = [...panel.querySelectorAll('.cw-preopen-option')] as HTMLElement[];
    expect(after.length).toBe(before.length);
    expect(document.activeElement).toBe(after[1]);
  });

  it('config-poll re-render of starter chips keeps focus on the same chip', () => {
    const w = mount();
    w.toggle();
    const before = [...document.querySelectorAll('.cw-message-chips .cw-chip')] as HTMLElement[];
    expect(before.length).toBeGreaterThan(1);
    before[1].focus();
    expect(document.activeElement).toBe(before[1]);

    // applyRemoteConfig() -> renderInitialActions() before the first
    // user message rebuilds the starter chips under the welcome bubble.
    (w as any).renderInitialActions();

    const after = [...document.querySelectorAll('.cw-message-chips .cw-chip')] as HTMLElement[];
    expect(after.length).toBe(before.length);
    expect(document.activeElement).toBe(after[1]);
  });

  it('wiping the action panel moves focus to the input, not <body>', () => {
    const w = mount();
    w.toggle();
    (w as any).cta = { label: 'Book a demo', link: 'https://example.com/demo' };
    (w as any).renderUiState();
    const cta = document.querySelector('.cw-action-panel .cw-cta') as HTMLElement;
    expect(cta).toBeTruthy();
    cta.focus();
    expect(document.activeElement).toBe(cta);

    (w as any).clearUiState();

    expect(document.activeElement).toBe(document.querySelector('.cw-input'));
  });

  it('human takeover is announced, removes the chips, and keeps focus in the widget', () => {
    vi.useFakeTimers();
    const w = mount();
    w.toggle();
    const chip = document.querySelector('.cw-message-chips .cw-chip') as HTMLElement;
    expect(chip).toBeTruthy();
    chip.focus();

    (w as any).humanTakeoverRequested = true;
    (w as any).handleTakeoverEvent({ type: 'TAKEOVER_STARTED' });

    // Banner is a live status region, not silent visual-only chrome.
    const banner = document.querySelector('.cw-takeover [role="status"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('Human agent joined');
    // The body-level announcer speaks it too (banner container starts
    // display:none, so a status region alone may never fire).
    vi.advanceTimersByTime(100);
    const announcer = document.querySelector('.cw-sr-announcer');
    expect(announcer?.textContent).toContain('Human agent joined');
    // Starter chips are actually gone (legacy selectors matched nothing
    // since chips moved to .cw-message-chips) and focus lands on input.
    expect(document.querySelector('.cw-message-chips')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('.cw-input'));
  });

  it('reset with focus inside the transcript moves focus to the input', () => {
    const w = mount();
    w.toggle();
    const chip = document.querySelector('.cw-message-chips .cw-chip') as HTMLElement;
    chip.focus();
    expect(document.activeElement).toBe(chip);

    w.resetConversation();

    expect(document.activeElement).toBe(document.querySelector('.cw-input'));
  });

  it('background re-renders never steal focus from outside the widget', () => {
    const w = mount();
    const hostBtn = document.createElement('button');
    hostBtn.textContent = 'Host checkout';
    document.body.appendChild(hostBtn);
    hostBtn.focus();

    (w as any).renderPreOpenOptions();
    (w as any).clearUiState();
    (w as any).humanTakeoverRequested = true;
    (w as any).handleTakeoverEvent({ type: 'TAKEOVER_STARTED' });

    expect(document.activeElement).toBe(hostBtn);
  });
});
