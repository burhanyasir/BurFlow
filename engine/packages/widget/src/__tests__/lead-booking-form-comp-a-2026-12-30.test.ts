// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget, isHighIntentLeadMessage } from '../chat-ui';
import { formLocaleForVisitorMessage, t } from '../i18n';

/**
 * Competitor-parity slice A: lead/booking form behind the chat.
 * Name + preferred date/time fields, phone-or-email submit, and
 * form labels in the visitor's chat language (Roman Urdu included).
 */

let widget: ChatWidget | undefined;
const handoffBodies: any[] = [];

function streamOf(events: any[]) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  handoffBodies.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, opts?: any) => {
    if (String(url).includes('/api/widget/handoff')) {
      handoffBodies.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }
    if (String(url).includes('/api/chat/stream')) {
      return { ok: true, body: streamOf([{ type: 'complete', fullContent: 'Sure.', turnId: 't' }]) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  vi.unstubAllGlobals();
});

async function openWithForm(sessionId: string, message: string) {
  widget = new ChatWidget({ apiUrl: 'http://test', sessionId, greeting: 'Hi!' });
  widget.mount();
  widget.toggle();
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = message;
  widget.send();
  await vi.waitFor(() => expect(document.querySelector('.cw-handoff-email')).toBeTruthy());
}

describe('lead/booking form (slice A)', () => {
  it('Roman Urdu booking ask opens the form with Roman Urdu labels', async () => {
    expect(isHighIntentLeadMessage('demo book karna hai kal')).toBe(true);
    expect(isHighIntentLeadMessage('appointment chahiye mujhe')).toBe(true);
    expect(isHighIntentLeadMessage('team se baat karni hai')).toBe(true);
    await openWithForm('sess-comp-a-ru', 'demo book karna hai kal, team se baat karni hai');
    const form = document.querySelector('.cw-handoff') as HTMLElement;
    expect(form.textContent).toMatch(/Pasandeeda date/);
    expect(form.textContent).toMatch(/Naam/);
    expect(form.querySelector('.cw-handoff-name')).toBeTruthy();
    expect(form.querySelector('.cw-handoff-date')).toBeTruthy();
    expect(form.querySelector('.cw-handoff-time')).toBeTruthy();
  });

  it('phone-only submit sends name + preferred slot (email optional)', async () => {
    await openWithForm('sess-comp-a-phone', 'Can I book a demo?');
    const set = (sel: string, v: string) => {
      const el = document.querySelector(sel) as HTMLInputElement;
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const future = new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 10);
    set('.cw-handoff-name', 'Ali Raza');
    set('.cw-handoff-phone', '+92 300 1234567');
    set('.cw-handoff-date', future);
    set('.cw-handoff-time', '15:30');
    (document.querySelector('.cw-handoff-submit') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(handoffBodies.length).toBe(1));
    expect(handoffBodies[0]).toMatchObject({
      name: 'Ali Raza',
      phone: '+92 300 1234567',
      preferredDate: future,
      preferredTime: '15:30',
    });
    expect(handoffBodies[0].visitorEmail).toBeUndefined();
    await vi.waitFor(() =>
      expect(document.querySelector('.cw-handoff')?.textContent).toMatch(/Request sent/));
  });

  it('no contact at all keeps the form with an announced error', async () => {
    await openWithForm('sess-comp-a-none', 'Can I book a demo?');
    (document.querySelector('.cw-handoff-submit') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      const err = document.querySelector('.cw-handoff-error') as HTMLElement;
      expect(err.style.display).toBe('block');
      expect(err.textContent).toMatch(/email address or a phone number/);
    });
    expect(handoffBodies.length).toBe(0);
    expect(document.querySelector('.cw-handoff-email')).toBeTruthy();
  });

  it('form locale follows visitor message; neutral keeps config', () => {
    expect(formLocaleForVisitorMessage('demo book karna hai')).toBe('ur-latn');
    expect(formLocaleForVisitorMessage('quiero reservar una demo')).toBe('es');
    expect(formLocaleForVisitorMessage('ali@example.com')).toBeUndefined();
    expect(formLocaleForVisitorMessage('ok')).toBeUndefined();
    expect(t('handoff.date_label', 'ur-latn')).toMatch(/Pasandeeda/);
    expect(t('handoff.date_label', 'en')).toMatch(/Preferred date/);
  });
});
