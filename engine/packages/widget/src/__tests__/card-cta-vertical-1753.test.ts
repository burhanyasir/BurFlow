// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget, cardCtaForProfile } from '../chat-ui';
import { t, LOCALES } from '../i18n';

// fix1753: VM visual 2026-12-25 16:56 PKT — dentist demo card
// "Dental Checkup £45" carried an "Ask to order" button and its click
// sent "I want to order the …". Card CTA is per-vertical behaviour:
// commerce orders, clinic/services book, restaurant reserves, etc.
// Only a known commerce type may show order wording; unknown types
// get a neutral ask, never a commerce default.

let widget: ChatWidget | null = null;

function mount(profile: Record<string, unknown>): ChatWidget {
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Demo', greeting: 'Hi!',
    businessProfile: profile,
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function renderCards(w: ChatWidget, cards: any[]): HTMLDivElement {
  const msg = (w as any).addMessage({ role: 'assistant', content: 'Here' });
  (w as any).uiState = { buttons: [], suggestedActions: [], productCards: cards, citations: [] };
  const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
  (w as any).renderProductCards(msgEl);
  return msgEl;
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
  vi.unstubAllGlobals();
});

const MATRIX: Array<{
  name: string; profile: Record<string, unknown>; kind: string;
  label: RegExp; payload: RegExp; forbid?: RegExp;
}> = [
  { name: 'dentist (industry)', profile: { business_type: 'ecommerce', industry: 'Dental clinic' }, kind: 'book', label: /book appointment/i, payload: /book an appointment for Dental Checkup/i, forbid: /order/i },
  { name: 'clinic', profile: { businessType: 'clinic' }, kind: 'book', label: /book appointment/i, payload: /book an appointment/i, forbid: /order/i },
  { name: 'salon', profile: { businessType: 'salon' }, kind: 'book', label: /book appointment/i, payload: /book an appointment/i, forbid: /order/i },
  { name: 'consultant (industry)', profile: { business_type: 'ecommerce', industry: 'Business consultant' }, kind: 'consult', label: /book a consultation/i, payload: /book a consultation about/i, forbid: /order/i },
  { name: 'legal', profile: { businessType: 'law firm' }, kind: 'consult', label: /book a consultation/i, payload: /consultation/i, forbid: /order/i },
  { name: 'restaurant', profile: { businessType: 'restaurant' }, kind: 'reserve', label: /reserve a table/i, payload: /reserve a table/i, forbid: /order the/i },
  { name: 'real estate', profile: { businessType: 'real estate' }, kind: 'viewing', label: /book a viewing/i, payload: /book a viewing for/i, forbid: /order/i },
  { name: 'education', profile: { businessType: 'education' }, kind: 'about', label: /ask about this/i, payload: /tell me more about/i, forbid: /order/i },
  { name: 'saas', profile: { businessType: 'saas' }, kind: 'demo', label: /book demo/i, payload: /book a demo/i, forbid: /order/i },
  { name: 'ecommerce pet', profile: { businessType: 'ecommerce', industry: 'pet supplies' }, kind: 'order', label: /ask to order/i, payload: /i want to order the/i },
  { name: 'fashion store (industry)', profile: { business_type: 'ecommerce', industry: 'Fashion clothing store' }, kind: 'order', label: /ask to order/i, payload: /i want to order the/i },
  { name: 'electronics store (industry)', profile: { business_type: 'ecommerce', industry: 'Electronics store' }, kind: 'order', label: /ask to order/i, payload: /i want to order the/i },
  { name: 'furniture store (industry)', profile: { business_type: 'ecommerce', industry: 'Furniture home store' }, kind: 'order', label: /ask to order/i, payload: /i want to order the/i },
  { name: 'unknown/general', profile: { businessType: 'general' }, kind: 'about', label: /ask about this/i, payload: /tell me more about/i, forbid: /order/i },
  { name: 'no profile', profile: {}, kind: 'about', label: /ask about this/i, payload: /tell me more about/i, forbid: /order/i },
];

describe('card CTA per vertical (1753)', () => {
  for (const c of MATRIX) {
    it(`${c.name}: kind/label/payload`, () => {
      const profile = (mount(c.profile) as any).businessProfile;
      const cta = cardCtaForProfile(profile, 'en', 'Dental Checkup');
      expect(cta.kind).toBe(c.kind);
      expect(cta.label).toMatch(c.label);
      expect(cta.payload).toMatch(c.payload);
      if (c.forbid) {
        expect(cta.label).not.toMatch(c.forbid);
        expect(cta.payload).not.toMatch(c.forbid);
      }
    });
  }

  it('dentist card renders booking CTA, services group label, click sends booking text', () => {
    const w = mount({ business_type: 'ecommerce', industry: 'Dental clinic' });
    const msgEl = renderCards(w, [{ title: 'Dental Checkup', price: '£45' }]);
    const group = msgEl.querySelector('.cw-product-cards') as HTMLElement;
    expect(group.getAttribute('aria-label')).toMatch(/services/i);
    const ask = msgEl.querySelector('button.cw-card-cta') as HTMLButtonElement;
    expect(ask).toBeTruthy();
    expect(ask.textContent).toMatch(/book appointment/i);
    expect(ask.textContent).not.toMatch(/order/i);
    // fe1553: card prompts send directly, never via the composer.
    const sendPrompt = vi.spyOn(w as any, 'sendPromptText').mockImplementation(() => {});
    ask.click();
    expect(sendPrompt).toHaveBeenCalledWith(expect.stringMatching(/book an appointment for Dental Checkup/i));
    expect(sendPrompt.mock.calls[0][0]).not.toMatch(/order/i);
    expect((w as any).inputEl.value).toBe('');
  });

  it('commerce card keeps order CTA + products group label', () => {
    const w = mount({ businessType: 'ecommerce', industry: 'pet supplies' });
    const msgEl = renderCards(w, [{ title: 'Cooling Vest', price: 'A$59.95' }]);
    expect((msgEl.querySelector('.cw-product-cards') as HTMLElement).getAttribute('aria-label')).toMatch(/products/i);
    const ask = msgEl.querySelector('button.cw-card-cta') as HTMLButtonElement;
    expect(ask.textContent).toMatch(/ask to order/i);
    const sendPrompt = vi.spyOn(w as any, 'sendPromptText').mockImplementation(() => {});
    ask.click();
    expect(sendPrompt).toHaveBeenCalledWith('I want to order the Cooling Vest');
    expect((w as any).inputEl.value).toBe('');
  });

  it('URL card view label is vertical too: clinic View details, commerce View product', () => {
    const clinic = mount({ businessType: 'dental clinic' });
    let msgEl = renderCards(clinic, [{ title: 'Dental Checkup', price: '£45', url: 'https://clinic.example/checkup' }]);
    expect(msgEl.textContent).toMatch(/view details/i);
    expect(msgEl.textContent).not.toMatch(/view product/i);
    widget?.destroy(); widget = null;
    document.body.innerHTML = '';
    const shop = mount({ businessType: 'ecommerce', industry: 'pet supplies' });
    msgEl = renderCards(shop, [{ title: 'Cooling Vest', price: 'A$59.95', url: 'https://shop.example/vest' }]);
    expect(msgEl.textContent).toMatch(/view product/i);
  });

  it('new CTA keys are translated in every locale (no English fallback)', () => {
    const keys = ['product.ask_book', 'product.ask_reserve', 'product.ask_consult', 'product.ask_viewing', 'product.ask_about', 'chat.services'];
    const failures: string[] = [];
    for (const locale of LOCALES) {
      for (const key of keys) {
        const value = t(key, locale);
        if (!value) failures.push(`${locale}:${key} empty`);
        else if (locale !== 'en' && value === t(key, 'en')) failures.push(`${locale}:${key} English fallback`);
      }
    }
    expect(failures).toEqual([]);
  });
});
