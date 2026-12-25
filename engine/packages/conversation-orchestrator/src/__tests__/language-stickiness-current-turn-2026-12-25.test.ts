import { describe, it, expect } from 'vitest';
import { detectVisitorLanguage, chipLanguageFor } from '../advanced-sales';

/**
 * Ship batch 2026-12-25 15:03 PKT, fix 3 — language stickiness.
 *
 * Live defect: after a Roman Urdu conversation, the English chip
 * "What are your pricing plans?" and the English typed turn
 * "vest price and shipping charge?" were both answered in Roman
 * Urdu. The reply language must follow the CURRENT message; history
 * is only a fallback when the current message is language-neutral
 * (a bare number / emoji / price amount / acknowledgement).
 * Chip text is a current message too — an English chip is English.
 */

const RU_HISTORY = ['vest ki price kitni hai, mujhe chahiye', 'shipping kitni hai aur delivery kab hogi?'];
const EN_HISTORY = ['How much is the dog cooling vest?', 'What is the shipping cost to Sydney?'];
const ES_HISTORY = ['¿Cuánto cuesta el chaleco para perros?'];

describe('current message language wins over history', () => {
  it('Roman Urdu history + English chip -> English', () => {
    expect(detectVisitorLanguage('What are your pricing plans?', RU_HISTORY)).toBe('en');
    expect(detectVisitorLanguage('What do you offer?', RU_HISTORY)).toBe('en');
    expect(chipLanguageFor('What are your pricing plans?', RU_HISTORY)).toBe('en');
  });

  it('Roman Urdu history + short English typed turn -> English', () => {
    expect(detectVisitorLanguage('vest price and shipping charge?', RU_HISTORY)).toBe('en');
    expect(detectVisitorLanguage('shipping charge?', RU_HISTORY)).toBe('en');
    expect(detectVisitorLanguage('return policy details please', RU_HISTORY)).toBe('en');
  });

  it('English history + Roman Urdu current -> Roman Urdu', () => {
    expect(detectVisitorLanguage('vest ki price kitni hai?', EN_HISTORY)).toBe('roman-urdu');
    expect(detectVisitorLanguage('mujhe yeh chahiye, delivery kab hogi?', EN_HISTORY)).toBe('roman-urdu');
  });

  it('English history + Spanish current -> Spanish', () => {
    expect(chipLanguageFor('¿Cuánto cuesta el chaleco?', EN_HISTORY)).toBe('es');
    // VisitorLanguage has no 'es' (the EU intercept answers in
    // Spanish); it must at least not be hijacked by history.
    expect(detectVisitorLanguage('¿Cuánto cuesta el chaleco?', EN_HISTORY)).toBe('en');
  });

  it('Roman Urdu history + Spanish current -> Spanish, not Roman Urdu', () => {
    expect(chipLanguageFor('¿Cuánto cuesta el chaleco?', RU_HISTORY)).toBe('es');
    expect(detectVisitorLanguage('¿Cuánto cuesta el chaleco?', RU_HISTORY)).toBe('en');
  });

  it('Spanish history + English current -> English chips', () => {
    expect(chipLanguageFor('vest price and shipping charge?', ES_HISTORY)).toBe('en');
  });

  it('Arabic current wins; English after Arabic history is English', () => {
    expect(detectVisitorLanguage('كم سعر هذا المنتج؟', EN_HISTORY)).toBe('arabic');
    expect(detectVisitorLanguage('vest price and shipping charge?', ['كم سعر هذا المنتج؟'])).toBe('en');
  });

  it('Urdu-script current wins over English history', () => {
    expect(detectVisitorLanguage('قیمت کیا ہے؟ مجھے چاہیے', EN_HISTORY)).toBe('urdu');
  });
});

describe('language-neutral current follows history', () => {
  it('bare price amount / number / emoji follow Roman Urdu history', () => {
    expect(detectVisitorLanguage('59.95', RU_HISTORY)).toBe('roman-urdu');
    expect(detectVisitorLanguage('2', RU_HISTORY)).toBe('roman-urdu');
    expect(detectVisitorLanguage('👍', RU_HISTORY)).toBe('roman-urdu');
  });

  it('acknowledgement and bare borrowed noun follow history', () => {
    expect(detectVisitorLanguage('ok', ['اس کی قیمت کیا ہے؟'])).toBe('urdu');
    expect(detectVisitorLanguage('price?', RU_HISTORY)).toBe('roman-urdu');
    expect(chipLanguageFor('ok', ES_HISTORY)).toBe('es');
  });

  it('neutral turn follows the most recent real language, not an older one', () => {
    expect(detectVisitorLanguage('ok', [...RU_HISTORY, 'What is the shipping cost to Sydney please?'])).toBe('en');
    expect(detectVisitorLanguage('ok', [...RU_HISTORY, 'vest price?'])).toBe('en');
    expect(detectVisitorLanguage('ok', [...EN_HISTORY, 'vest ki price kitni hai?'])).toBe('roman-urdu');
  });

  it('neutral with no history defaults to English', () => {
    expect(detectVisitorLanguage('59.95', [])).toBe('en');
    expect(detectVisitorLanguage('👍', [])).toBe('en');
  });
});

describe('single-turn neighbours unchanged', () => {
  it('detects each language on its own', () => {
    expect(detectVisitorLanguage('How much is the dog cooling vest?')).toBe('en');
    expect(detectVisitorLanguage('vest ki price kitni hai, mujhe chahiye')).toBe('roman-urdu');
    expect(detectVisitorLanguage('قیمت کیا ہے؟ مجھے چاہیے')).toBe('urdu');
    expect(detectVisitorLanguage('كم سعر هذا المنتج؟')).toBe('arabic');
    expect(detectVisitorLanguage('इसकी कीमत क्या है?')).toBe('hindi');
    expect(chipLanguageFor('¿Cuánto cuesta el plan Pro al mes?')).toBe('es');
    expect(chipLanguageFor('Combien coûte le plan Pro par mois ?')).toBe('fr');
    expect(chipLanguageFor('Wie viel kostet der Pro-Plan pro Monat?')).toBe('de');
  });
});
