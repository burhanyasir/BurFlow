// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Team4 2026-12-22 08:32 PKT — keyboard flow / focus order audit, incl.
// the new tab stops from dc338b9 (.cw-messages log, .cw-active-card).
// Audit findings (reproduce-first):
// 1. renderUiState() focus preservation only counted 'button,a[href]'.
//    The new .cw-active-card[tabindex=0] scroll region was invisible to
//    it: a stream ui_state rebuild (or the card disappearing) while a
//    keyboard visitor sat on the card dropped focus to <body>.
// 2. Handoff submit set submitBtn.disabled = true while the button
//    itself held keyboard focus. Browsers drop focus to <body> when the
//    focused control is disabled, and the failure path re-enabled it
//    without restoring focus — keyboard visitor lost their place and
//    had to tab from the top of the host page to retry.
// Fix: (1) count [tabindex="0"] regions in the same-index preservation
// and refocus the composer when the panel empties under focus;
// (2) aria-disabled + the existing handoffSubmitting guard instead of
// the disabled attribute, so focus never leaves the submit button.
// Tab-order lock: header -> messages log -> chips -> active card ->
// card actions -> handoff -> composer -> send -> consent panel ->
// privacy link, no positive tabindex,
// Escape/close returns focus to the launcher.
// jsdom evidence only — no real SR/device claim.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});

afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function showActiveCard(w: ChatWidget): HTMLElement {
  (w as any).uiState = { activeCard: { type: 'pricing', data: { summary: 'Pro plan' } } };
  (w as any).renderUiState();
  return document.querySelector('.cw-active-card') as HTMLElement;
}

describe('keyboard tab order (0832)', () => {
  it('open widget: DOM tab order is header -> messages -> chips -> card -> handoff -> composer -> send', () => {
    const w = mount();
    showActiveCard(w);
    (w as any).maybeShowHandoffForm({ explicit: true });

    const container = document.querySelector('.cw-container') as HTMLElement;
    const tabbables = [...container.querySelectorAll(
      'button:not([disabled]), a[href], textarea, input, [tabindex="0"]',
    )] as HTMLElement[];
    const seq = tabbables.map((el) => el.className.split(' ')[0]);

    expect(seq.slice(0, 4)).toEqual(['cw-human', 'cw-restart', 'cw-close', 'cw-messages']);
    // starter chips live inside the messages log, after the log stop itself
    const chipIdx = seq.indexOf('cw-chip');
    expect(chipIdx).toBeGreaterThan(3);
    const cardIdx = seq.indexOf('cw-active-card');
    expect(cardIdx).toBeGreaterThan(chipIdx);
    // card actions right after the card region stop
    expect(seq[cardIdx + 1]).toBe('cw-action-button');
    const handoffIdx = seq.indexOf('cw-handoff-close');
    expect(handoffIdx).toBeGreaterThan(cardIdx);
    // Lead/booking form (slice A): name/email/phone/preferred
    // date/time/message, then submit + dismiss — fields before the
    // submit stop, no positive tabindex.
    expect(seq.slice(handoffIdx, handoffIdx + 9)).toEqual([
      'cw-handoff-close', 'cw-handoff-name', 'cw-handoff-email',
      'cw-handoff-phone', 'cw-handoff-date', 'cw-handoff-time',
      'cw-handoff-message', 'cw-handoff-submit', 'cw-handoff-dismiss',
    ]);
    // Consent panel (display:none until the privacy link opens it,
    // so its buttons are not tabbable while hidden in a browser)
    // and the footer privacy link close the order after send.
    expect(seq.slice(-5)).toEqual([
      'cw-input', 'cw-send', 'cw-consent-decline', 'cw-consent-accept', 'cw-consent-link',
    ]);
    // no positive tabindex anywhere in the widget (would break host order)
    for (const el of container.querySelectorAll('[tabindex]')) {
      expect(Number(el.getAttribute('tabindex'))).toBeLessThanOrEqual(0);
    }
  });

  it('Escape closes and returns focus to the launcher; closed widget leaves no tab stops behind', () => {
    mount();
    const input = document.querySelector('.cw-input') as HTMLElement;
    input.focus();
    expect(document.activeElement).toBe(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('.cw-container')).toBeNull();
    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    expect(bubble).toBeTruthy();
    expect(document.activeElement).toBe(bubble);
  });
});

describe('active-card tab stop survives ui_state rebuilds (0832)', () => {
  it('stream rebuild while card region focused keeps focus on the new card, not <body>', () => {
    const w = mount();
    const card = showActiveCard(w);
    card.focus();
    expect(document.activeElement).toBe(card);
    // next stream ui_state update rebuilds the whole action panel
    (w as any).uiState = { activeCard: { type: 'pricing', data: { summary: 'Pro plan v2' } } };
    (w as any).renderUiState();
    const newCard = document.querySelector('.cw-active-card') as HTMLElement;
    expect(newCard).toBeTruthy();
    expect(newCard).not.toBe(card);
    expect(document.activeElement).toBe(newCard);
  });

  it('card disappearing while focused lands on the composer, not <body>', () => {
    const w = mount();
    const card = showActiveCard(w);
    card.focus();
    (w as any).uiState = null;
    (w as any).cta = null;
    (w as any).renderUiState();
    expect(document.querySelector('.cw-active-card')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('.cw-input'));
  });
});

describe('handoff submit keeps keyboard focus (0832)', () => {
  it('submit does not disable the focused button; failure keeps focus for retry', async () => {
    const w = mount();
    (w as any).maybeShowHandoffForm({ explicit: true });
    const email = document.querySelector('.cw-handoff-email') as HTMLInputElement;
    email.value = 'visitor@example.com';
    const submit = document.querySelector('.cw-handoff-submit') as HTMLButtonElement;

    let rejectFetch: (e: Error) => void = () => {};
    const fetchMock = vi.fn(() => new Promise((_res, rej) => { rejectFetch = rej; }));
    vi.stubGlobal('fetch', fetchMock);

    submit.focus();
    submit.click();
    // in flight: still focusable/focused, marked aria-disabled, no double-send
    expect(submit.disabled).toBe(false);
    expect(submit.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(submit);
    submit.click();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rejectFetch(new Error('offline'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    // failure: error shown, button usable again, focus never left it
    const err = document.querySelector('.cw-handoff-error') as HTMLElement;
    expect(err.style.display).toBe('block');
    expect(submit.getAttribute('aria-disabled')).not.toBe('true');
    expect(document.activeElement).toBe(submit);
  });
});
