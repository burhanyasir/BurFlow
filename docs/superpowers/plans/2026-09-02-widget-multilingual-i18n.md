# Widget Multi-Language (i18n) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 24 EU language support to the BurFlow chatbot widget — UI text translates automatically based on tenant website language, browser locale, or explicit `data-lang` attribute.

**Architecture:** New `i18n.ts` module with a translation catalog and `t(key, locale)` function. Language detected in priority: `data-lang` attribute > `document.documentElement.lang` > `navigator.language` > fallback `'en'`. All ~150 hardcoded strings in `chat-ui.ts` replaced with `t()` calls. Server-side adds `locale` column to `widget_configs` for tenant default.

**Tech Stack:** TypeScript, vanilla DOM manipulation (no framework), Vitest for tests.

**Spec:** This plan (no separate spec file).

## Global Constraints

- Widget bundle budget: currently 62.2kb — i18n adds ~8-12kb for 24 languages (acceptable)
- All 24 EU languages: bg, hr, cs, da, nl, en, et, fi, fr, de, el, hu, ga, it, lv, lt, mt, pl, pt, ro, sk, sl, es, sv
- Tests: 73/73 currently passing — must remain green, new tests for i18n
- Widget builds with `cd engine/packages/widget && node build.js`
- Tests run with `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget"`
- Typecheck with `cmd /c "cd /d engine && node node_modules\typescript\bin\tsc --noEmit -p packages\widget\tsconfig.json"`

---

## Task 1: Create i18n Module with Translation Catalog

**Files:**
- Create: `engine/packages/widget/src/i18n.ts`
- Test: `engine/packages/widget/src/__tests__/i18n.test.ts`

**Interfaces:**
- Produces: `t(key: string, locale?: string): string` — returns translated string for given key and locale
- Produces: `detectLocale(configLocale?: string): string` — resolves effective locale
- Produces: `LOCALES` constant — list of supported locale codes

- [ ] **Step 1: Create i18n.ts with type definitions and locale list**

```typescript
// engine/packages/widget/src/i18n.ts

export const LOCALES = [
  'bg','hr','cs','da','nl','en','et','fi','fr','de',
  'el','hu','ga','it','lv','lt','mt','pl','pt','ro',
  'sk','sl','es','sv'
] as const;

export type Locale = typeof LOCALES[number];

export type TranslationKey =
  | 'bubble.label'
  | 'bubble.aria'
  | 'header.subtitle'
  | 'header.close'
  | 'input.placeholder_ecommerce'
  | 'input.placeholder_clinic'
  | 'input.placeholder_default'
  | 'input.send'
  | 'input.footer'
  | 'preopen.status'
  | 'preopen.prompt'
  | 'preopen.escape'
  | 'preopen.starter_ecommerce_0'
  | 'preopen.starter_ecommerce_1'
  | 'preopen.starter_ecommerce_2'
  | 'preopen.starter_clinic_0'
  | 'preopen.starter_clinic_1'
  | 'preopen.starter_clinic_2'
  | 'preopen.starter_default_0'
  | 'preopen.starter_default_1'
  | 'preopen.starter_default_2'
  | 'handoff.instruction'
  | 'handoff.email_placeholder'
  | 'handoff.submit'
  | 'handoff.success'
  | 'handoff.error'
  | 'handoff.network_error'
  | 'takeover.banner_title'
  | 'takeover.banner_desc'
  | 'typing.thinking'
  | 'agent.label'
  | 'error.unavailable'
  | 'error.stream'
  | 'welcome.title'
  | 'welcome.meta'
  | 'welcome.recommended'
  | 'welcome.card_desc_quiz'
  | 'welcome.card_desc_tour'
  | 'welcome.card_desc_booking'
  | 'welcome.escape'
  | 'welcome.choose_path'
  | 'welcome.continue_hint'
  | 'placeholder.ecommerce_0'
  | 'placeholder.ecommerce_1'
  | 'placeholder.ecommerce_2'
  | 'placeholder.ecommerce_3'
  | 'placeholder.clinic_0'
  | 'placeholder.clinic_1'
  | 'placeholder.clinic_2'
  | 'placeholder.clinic_3'
  | 'placeholder.default_0'
  | 'placeholder.default_1'
  | 'placeholder.default_2'
  | 'placeholder.default_3'
  | 'starter.ecommerce_0'
  | 'starter.ecommerce_1'
  | 'starter.ecommerce_2'
  | 'starter.clinic_0'
  | 'starter.clinic_1'
  | 'starter.clinic_2'
  | 'starter.default_0'
  | 'starter.default_1'
  | 'starter.default_2'
  | 'cta.book_demo'
  | 'cta.compare_plans'
  | 'cta.contact_sales'
  | 'cta.view_details'
  | 'cta.best_solution'
  | 'cta.talk_to_sales'
  | 'cta.common_questions'
  | 'cta.enterprise_pricing'
  | 'cta.roi_fit'
  | 'cta.compare_products'
  | 'cta.implementation_time'
  | 'cta.customer_stories'
  | 'cta.leave_message'
  | 'cta.book_15min'
  | 'card.pricing_title'
  | 'card.pricing_desc'
  | 'card.products_title'
  | 'card.products_desc'
  | 'card.faq_title'
  | 'card.faq_desc'
  | 'card.about_title'
  | 'card.about_desc'
  | 'card.service_title'
  | 'card.service_desc'
  | 'card.grounding_pricing'
  | 'card.grounding_products'
  | 'card.grounding_faq'
  | 'card.grounding_about'
  | 'card.grounding_service'
  | 'card.popular_badge'
  | 'card.products_badge'
  | 'card.faq_badge'
  | 'card.contact_badge'
  | 'card.recommended_badge'
  | 'guidance.title'
  | 'guidance.low_confidence'
  | 'guidance.medium_confidence'
  | 'guidance.default_summary'
  | 'continuity.pricing_to_service'
  | 'continuity.service_to_pricing'
  | 'continuity.faq_to_contact'
  | 'continuity.default'
  | 'greeting.hospitality'
  | 'greeting.default'
  | 'trust.high_pricing'
  | 'trust.high_services'
  | 'trust.high_faq'
  | 'trust.high_about'
  | 'trust.high_default'
  | 'trust.mid'
  | 'trust.low'
  | 'unknown.fallback_pricing'
  | 'unknown.fallback_faq'
  | 'unknown.fallback_service'
  | 'unknown.fallback_default'
  | 'unknown.low'
  | 'unknown.medium'
  | 'suggested.compare_plans'
  | 'suggested.best_fit'
  | 'suggested.book_demo'
  | 'suggested.talk_to_sales'
  | 'suggested.common_questions'
  | 'suggested.enterprise_pricing'
  | 'suggested.roi_fit'
  | 'suggested.compare_products'
  | 'suggested.implementation_time'
  | 'suggested.customer_stories'
  | 'human.request'
  | 'human.success'
  | 'human.failure'
  | 'human.network_error';
```

- [ ] **Step 2: Write failing test for t() function**

```typescript
// engine/packages/widget/src/__tests__/i18n.test.ts
import { describe, it, expect } from 'vitest';
import { t, detectLocale, LOCALES } from '../i18n';

describe('i18n', () => {
  it('returns English text by default', () => {
    expect(t('bubble.label')).toBe('Chat with us');
  });

  it('returns Spanish translation', () => {
    const result = t('bubble.label', 'es');
    expect(result).not.toBe('Chat with us');
    expect(result.length).toBeGreaterThan(0);
  });

  it('returns Dutch translation', () => {
    const result = t('bubble.label', 'nl');
    expect(result).not.toBe('Chat with us');
    expect(result.length).toBeGreaterThan(0);
  });

  it('falls back to English for unknown locale', () => {
    expect(t('bubble.label', 'xx')).toBe('Chat with us');
  });

  it('falls back to English when locale is undefined', () => {
    expect(t('bubble.label', undefined)).toBe('Chat with us');
  });

  it('detectLocale returns config locale when valid', () => {
    expect(detectLocale('es')).toBe('es');
  });

  it('detectLocale falls back to en for invalid locale', () => {
    expect(detectLocale('invalid')).toBe('en');
  });

  it('detectLocale falls back to en when undefined', () => {
    expect(detectLocale(undefined)).toBe('en');
  });

  it('all 24 EU locales are in LOCALES', () => {
    expect(LOCALES).toHaveLength(24);
  });

  it('every key has an English translation', () => {
    const keys: string[] = [
      'bubble.label', 'bubble.aria', 'header.subtitle', 'header.close',
      'input.send', 'input.footer', 'preopen.status', 'preopen.prompt',
      'preopen.escape', 'handoff.instruction', 'handoff.email_placeholder',
      'handoff.submit', 'handoff.success', 'handoff.error', 'handoff.network_error',
      'takeover.banner_title', 'takeover.banner_desc', 'typing.thinking',
      'agent.label', 'error.unavailable', 'error.stream', 'welcome.title',
      'welcome.meta', 'welcome.recommended', 'welcome.escape', 'welcome.choose_path',
      'greeting.default', 'guidance.title', 'guidance.default_summary',
    ];
    for (const key of keys) {
      const val = t(key, 'en');
      expect(val).toBeTruthy();
      expect(val.length).toBeGreaterThan(0);
    }
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget/src/__tests__/i18n.test.ts"`
Expected: FAIL — `t` function not implemented yet

- [ ] **Step 4: Implement English translation catalog and t() function**

Add the full English catalog and `t()` / `detectLocale()` to `i18n.ts`. For this step, only implement English. Other languages come in Task 2.

```typescript
// Add to bottom of i18n.ts

const en: Record<string, string> = {
  'bubble.label': 'Chat with us',
  'bubble.aria': 'Open chat',
  'header.subtitle': 'AI assistant · Online',
  'header.close': 'Close chat',
  'input.send': 'Send message',
  'input.footer': 'Answers from this website · Powered by <b>BurFlow</b>',
  'preopen.status': 'Online now',
  'preopen.prompt': 'Not sure where to start? Pick a quick path below.',
  'preopen.escape': 'Ask something else →',
  'handoff.instruction': "Leave your email and we'll reach out shortly.",
  'handoff.email_placeholder': 'you@company.com',
  'handoff.submit': 'Send',
  'handoff.success': '✓ Request sent. Someone will email you within a few hours.',
  'handoff.error': 'Something went wrong. Please try again.',
  'handoff.network_error': 'Network error. Please try again.',
  'takeover.banner_title': 'Human agent joined',
  'takeover.banner_desc': 'A real person is now assisting this conversation. Replies will come from them shortly.',
  'typing.thinking': ' Thinking…',
  'agent.label': 'Agent',
  'error.unavailable': "I'm here to help, but the assistant is temporarily unavailable. Please try again in a moment.",
  'error.stream': 'Connection error. Please try again.',
  'welcome.title': 'HOW CAN I HELP?',
  'welcome.meta': 'Pick a topic or type your question',
  'welcome.recommended': 'Recommended',
  'welcome.card_desc_quiz': '3 quick questions',
  'welcome.card_desc_tour': 'A 60-second product tour',
  'welcome.card_desc_booking': 'Choose a convenient time',
  'welcome.escape': 'Already a customer? Get support →',
  'welcome.choose_path': '\n\nChoose a quick path, or ask anything below.',
  'welcome.continue_hint': ' Based on what you asked earlier, I can continue from there.',
  'greeting.hospitality': 'How can I help with {company}?',
  'greeting.default': 'Hi! What brings you here today?',
  'guidance.title': "I don't want to overstate what I know",
  'guidance.low_confidence': "I couldn't confidently determine that from this website. If you want, I can help by connecting you with a specialist: Contact Sales, Book Demo, or leave a message.",
  'guidance.medium_confidence': "I didn't find enough detail from this website. I can still help you with Contact Sales, Book Demo, or a message.",
  'guidance.default_summary': 'Recommended next step for this conversation.',
  'continuity.pricing_to_service': 'Since you were looking at pricing earlier, I can compare that with the available service options.',
  'continuity.service_to_pricing': 'Since you were looking at services earlier, I can connect that to the pricing information.',
  'continuity.faq_to_contact': 'Since you were reviewing FAQs earlier, I can point you to the right contact path next.',
  'continuity.default': 'I can continue from what you were looking at earlier.',
  'card.pricing_title': 'Best-fit plan for {company}',
  'card.pricing_desc': 'Compare available plans and find the right fit for your needs.',
  'card.products_title': 'Products for {company}',
  'card.products_desc': 'Explore the products and solutions available.',
  'card.faq_title': 'FAQ for {company}',
  'card.faq_desc': 'Find answers to commonly asked questions.',
  'card.about_title': 'About {company}',
  'card.about_desc': 'Learn more about the business and team.',
  'card.service_title': '{service}',
  'card.service_desc': 'Learn more about this service offering.',
  'card.grounding_pricing': 'Based on the website profile and available offer details.',
  'card.grounding_products': 'Grounded in the product and service details available on the website.',
  'card.grounding_faq': 'Grounded in the FAQ details available on the website.',
  'card.grounding_about': 'Grounded in the business details available on the website.',
  'card.grounding_service': 'Grounded in the service details available on the website.',
  'card.popular_badge': 'Popular',
  'card.products_badge': 'Products',
  'card.faq_badge': 'FAQ',
  'card.contact_badge': 'Contact',
  'card.recommended_badge': 'Recommended',
  'cta.book_demo': 'Book Demo',
  'cta.compare_plans': 'Compare Plans',
  'cta.contact_sales': 'Contact Sales',
  'cta.view_details': 'View Details',
  'cta.best_solution': 'Best Solution',
  'cta.talk_to_sales': 'Talk to Sales',
  'cta.common_questions': 'Common Questions',
  'cta.enterprise_pricing': 'Enterprise Pricing',
  'cta.roi_fit': 'ROI Fit',
  'cta.compare_products': 'Compare Products',
  'cta.implementation_time': 'Implementation Time',
  'cta.customer_stories': 'Customer Stories',
  'cta.leave_message': 'Leave a Message',
  'cta.book_15min': 'Book 15-Min Demo',
  'placeholder.ecommerce_0': 'What products do you offer?',
  'placeholder.ecommerce_1': 'How fast is delivery?',
  'placeholder.ecommerce_2': 'What is your return policy?',
  'placeholder.ecommerce_3': 'Do you have this in stock?',
  'placeholder.clinic_0': 'What services do you offer?',
  'placeholder.clinic_1': 'How do I book an appointment?',
  'placeholder.clinic_2': 'What are your hours?',
  'placeholder.clinic_3': 'Do you accept insurance?',
  'placeholder.default_0': 'Ask about pricing...',
  'placeholder.default_1': 'How does it work?',
  'placeholder.default_2': 'Book a demo...',
  'placeholder.default_3': 'What products do you offer?',
  'starter.ecommerce_0': 'Find the right product',
  'starter.ecommerce_1': 'How fast is delivery?',
  'starter.ecommerce_2': 'What is your return policy?',
  'starter.clinic_0': 'Book an appointment',
  'starter.clinic_1': 'What services do you offer?',
  'starter.clinic_2': 'What are your hours?',
  'starter.default_0': 'How can you help me?',
  'starter.default_1': 'What do you offer?',
  'starter.default_2': 'Talk to a person',
  'suggested.compare_plans': 'Compare Plans',
  'suggested.best_fit': 'Best Fit',
  'suggested.book_demo': 'Book 15-Min Demo',
  'suggested.talk_to_sales': 'Talk to Sales',
  'suggested.common_questions': 'Common Questions',
  'suggested.enterprise_pricing': 'Enterprise Pricing',
  'suggested.roi_fit': 'ROI Fit',
  'suggested.compare_products': 'Compare Products',
  'suggested.implementation_time': 'Implementation Time',
  'suggested.customer_stories': 'Customer Stories',
  'human.request': "I'd like to talk to a human agent, please.",
  'human.success': 'A team member has been notified and will join this conversation shortly. Please wait a moment.',
  'human.failure': "I wasn't able to reach a human agent right now. Please try again later or email us at support.",
  'human.network_error': 'Connection error. Please try again.',
  'unknown.fallback_pricing': 'pricing details',
  'unknown.fallback_faq': 'faq details',
  'unknown.fallback_service': 'service details',
  'unknown.fallback_default': 'the requested information',
  'unknown.low': "I couldn't confidently determine {topic} from this website. If you want, I can help by connecting you with a specialist: Contact Sales, Book Demo, or leave a message.",
  'unknown.medium': "I didn't find enough detail on {topic} from this website. I can still help you with Contact Sales, Book Demo, or a message.",
  'trust.high_pricing': 'According to the pricing page',
  'trust.high_services': 'According to the services page',
  'trust.high_faq': 'According to the FAQ page',
  'trust.high_about': 'According to the about page',
  'trust.high_default': 'According to the available information',
  'trust.mid': 'Based on the available information',
  'trust.low': "I couldn't confidently determine that from this website.",
};

const translations: Record<string, Record<string, string>> = { en };

export function t(key: string, locale?: string): string {
  const lang = detectLocale(locale);
  const catalog = translations[lang] || translations.en;
  return catalog[key] || translations.en[key] || key;
}

export function detectLocale(configLocale?: string): string {
  if (configLocale && LOCALES.includes(configLocale as Locale)) {
    return configLocale;
  }
  if (typeof navigator !== 'undefined') {
    const nav = navigator.language?.slice(0, 2);
    if (nav && LOCALES.includes(nav as Locale)) return nav;
  }
  return 'en';
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget/src/__tests__/i18n.test.ts"`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add engine/packages/widget/src/i18n.ts engine/packages/widget/src/__tests__/i18n.test.ts
git commit -m "feat(widget): add i18n module with English catalog and t() function"
```

---

## Task 2: Add All 24 EU Language Translations

**Files:**
- Modify: `engine/packages/widget/src/i18n.ts`
- Test: `engine/packages/widget/src/__tests__/i18n.test.ts`

**Interfaces:**
- Consumes: `t()` function and `en` catalog from Task 1
- Produces: Full translation catalogs for all 24 EU languages

- [ ] **Step 1: Add Spanish (es) translations**

Add `const es: Record<string, string> = { ... }` with all keys translated to Spanish. Add `'es': es` to the `translations` object.

- [ ] **Step 2: Add Dutch (nl) translations**

Add `const nl: Record<string, string> = { ... }` with all keys translated to Dutch. Add `'nl': nl` to the `translations` object.

- [ ] **Step 3: Add French (fr) translations**

Add `const fr: Record<string, string> = { ... }` with all keys translated to French. Add `'fr': fr` to the `translations` object.

- [ ] **Step 4: Add German (de) translations**

Add `const de: Record<string, string> = { ... }` with all keys translated to German. Add `'de': de` to the `translations` object.

- [ ] **Step 5: Add remaining 19 EU languages**

Add catalogs for: bg, hr, cs, da, et, fi, el, hu, ga, it, lv, lt, mt, pl, pt, ro, sk, sl, sv.

- [ ] **Step 6: Add tests for each language**

```typescript
it('returns correct translations for each EU locale', () => {
  const locales = ['es','nl','fr','de','it','pt','pl','cs','sv','da','fi','el','hu','ro','bg','hr','sk','sl','et','lv','lt','ga','mt'];
  for (const loc of locales) {
    const result = t('bubble.label', loc);
    expect(result).toBeTruthy();
    expect(result).not.toBe('Chat with us');
  }
});
```

- [ ] **Step 7: Run all i18n tests**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget/src/__tests__/i18n.test.ts"`
Expected: All PASS

- [ ] **Step 8: Commit**

```bash
git add engine/packages/widget/src/i18n.ts engine/packages/widget/src/__tests__/i18n.test.ts
git commit -m "feat(widget): add 24 EU language translations to i18n catalog"
```

---

## Task 3: Add Language Detection to Widget Config

**Files:**
- Modify: `engine/packages/widget/src/types.ts`
- Modify: `engine/packages/widget/src/index.ts`
- Modify: `engine/packages/widget/src/chat-ui.ts`
- Test: `engine/packages/widget/src/__tests__/autoinit.test.ts`

**Interfaces:**
- Consumes: `detectLocale()` from Task 1
- Produces: `config.locale` property flowing through widget initialization

- [ ] **Step 1: Add `locale` to WidgetConfig interface**

In `types.ts`, add `locale?: string` to the `WidgetConfig` interface.

- [ ] **Step 2: Read `data-lang` from script tag in index.ts**

In `autoInit()`, read `data-lang` from the script element and pass it to `initChatWidget()`.

```typescript
const lang = scriptEl.getAttribute('data-lang') || undefined;
// ... pass to initChatWidget({ ..., locale: lang })
```

- [ ] **Step 3: Add `locale` to DEFAULT_CONFIG in chat-ui.ts**

```typescript
locale: 'en',
```

- [ ] **Step 4: Resolve effective locale in ChatWidget constructor**

After merging config, resolve the effective locale:

```typescript
this.config.locale = detectLocale(this.config.locale);
```

- [ ] **Step 5: Add test for data-lang attribute reading**

```typescript
it('reads data-lang attribute from script tag', () => {
  // Verify data-lang is read and passed to config
});
```

- [ ] **Step 6: Run tests**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget"`
Expected: All PASS

- [ ] **Step 7: Commit**

```bash
git add engine/packages/widget/src/types.ts engine/packages/widget/src/index.ts engine/packages/widget/src/chat-ui.ts
git commit -m "feat(widget): add locale detection from data-lang, lang attribute, and browser"
```

---

## Task 4: Replace Hardcoded Strings in chat-ui.ts (Part 1 — UI Chrome)

**Files:**
- Modify: `engine/packages/widget/src/chat-ui.ts`
- Test: `engine/packages/widget/src/__tests__/chat-ui.test.ts`

**Interfaces:**
- Consumes: `t()` from i18n.ts, `config.locale` from Task 3
- Produces: Translated UI chrome strings

- [ ] **Step 1: Import t() in chat-ui.ts**

```typescript
import { t } from './i18n';
```

- [ ] **Step 2: Replace bubble launcher strings**

Replace `label.textContent = 'Chat with us'` with `label.textContent = t('bubble.label', this.config.locale)`.
Replace `setAttribute('aria-label', 'Open chat')` with `setAttribute('aria-label', t('bubble.aria', this.config.locale))`.

- [ ] **Step 3: Replace header strings**

Replace `subtitle.textContent` fallback with `t('header.subtitle', this.config.locale)`.
Replace close button `aria-label` with `t('header.close', this.config.locale)`.

- [ ] **Step 4: Replace input area strings**

Replace `textarea.placeholder` with `t('input.placeholder_default', this.config.locale)` (or business-type variant).
Replace send button `aria-label` with `t('input.send', this.config.locale)`.
Replace footer HTML with `t('input.footer', this.config.locale)`.

- [ ] **Step 5: Replace pre-open panel strings**

Replace `statusDot.textContent` with `t('preopen.status', this.config.locale)`.
Replace `questionEl.textContent` with `t('preopen.prompt', this.config.locale)`.
Replace `escapeLink.textContent` with `t('preopen.escape', this.config.locale)`.

- [ ] **Step 6: Replace typing indicator and agent label**

Replace `' Thinking…'` with `t('typing.thinking', this.config.locale)`.
Replace `label.textContent = 'Agent'` with `label.textContent = t('agent.label', this.config.locale)`.

- [ ] **Step 7: Run tests**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget"`
Expected: All PASS

- [ ] **Step 8: Commit**

```bash
git add engine/packages/widget/src/chat-ui.ts
git commit -m "feat(widget): replace hardcoded UI chrome strings with i18n t() calls"
```

---

## Task 5: Replace Hardcoded Strings in chat-ui.ts (Part 2 — Handoff, Takeover, Errors)

**Files:**
- Modify: `engine/packages/widget/src/chat-ui.ts`
- Test: `engine/packages/widget/src/__tests__/chat-ui.test.ts`

**Interfaces:**
- Consumes: `t()` from i18n.ts, `config.locale`

- [ ] **Step 1: Replace handoff form strings**

Replace instruction text with `t('handoff.instruction', this.config.locale)`.
Replace email placeholder with `t('handoff.email_placeholder', this.config.locale)`.
Replace submit button text with `t('handoff.submit', this.config.locale)`.
Replace success/error messages with corresponding `t()` calls.

- [ ] **Step 2: Replace takeover banner strings**

Replace `showTakeoverBanner` title/description with `t('takeover.banner_title', ...)` and `t('takeover.banner_desc', ...)`.

- [ ] **Step 3: Replace error messages**

Replace `streamResponse` error fallback with `t('error.unavailable', ...)`.
Replace network error with `t('error.stream', ...)`.

- [ ] **Step 4: Replace human agent messages**

Replace `requestHumanAgent` strings with `t('human.request', ...)`, `t('human.success', ...)`, `t('human.failure', ...)`, `t('human.network_error', ...)`.

- [ ] **Step 5: Run tests**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget"`
Expected: All PASS

- [ ] **Step 6: Commit**

```bash
git add engine/packages/widget/src/chat-ui.ts
git commit -m "feat(widget): replace handoff, takeover, and error strings with i18n"
```

---

## Task 6: Replace Hardcoded Strings in chat-ui.ts (Part 3 — Welcome, Cards, CTAs)

**Files:**
- Modify: `engine/packages/widget/src/chat-ui.ts`
- Test: `engine/packages/widget/src/__tests__/chat-ui.test.ts`

**Interfaces:**
- Consumes: `t()` from i18n.ts, `config.locale`

- [ ] **Step 1: Replace welcome section strings**

Replace `sectionTitle.textContent` with `t('welcome.title', ...)`.
Replace `sectionMeta.textContent` with `t('welcome.meta', ...)`.
Replace card descriptions with `t('welcome.card_desc_quiz', ...)`, etc.
Replace escape button with `t('welcome.escape', ...)`.

- [ ] **Step 2: Replace recommendation card strings**

Replace all `buildRecommendationCardFromMessage` strings: titles, descriptions, badges, grounding notes, CTA labels.

- [ ] **Step 3: Replace suggested action labels**

Replace all `deriveSuggestedActions` button labels with `t()` calls.

- [ ] **Step 4: Replace trust/attribution strings**

Replace `buildTrustNote` strings with `t('trust.high_pricing', ...)`, etc.
Replace `buildUnknownResponseGuide` strings with `t('unknown.low', ...)`, etc.
Replace `buildContinuityCue` strings with `t('continuity.pricing_to_service', ...)`, etc.

- [ ] **Step 5: Replace greeting strings**

Replace `buildBusinessGreeting` with `t('greeting.default', ...)` or `t('greeting.hospitality', ...)`.
Replace `buildSourceAttribution` labels.

- [ ] **Step 6: Replace placeholder strings**

Replace the `placeholders` getter to use `t()` calls for each business type.

- [ ] **Step 7: Replace starter option strings**

Replace default starter options in `applyWidgetState` with `t()` calls.

- [ ] **Step 8: Run all widget tests**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget"`
Expected: All PASS (73 original + new i18n tests)

- [ ] **Step 9: Run typecheck**

Run: `cmd /c "cd /d engine && node node_modules\typescript\bin\tsc --noEmit -p packages\widget\tsconfig.json"`
Expected: Clean

- [ ] **Step 10: Build widget**

Run: `cd engine\packages\widget ; node build.js`
Expected: Build succeeds

- [ ] **Step 11: Commit**

```bash
git add engine/packages/widget/src/chat-ui.ts
git commit -m "feat(widget): replace all remaining hardcoded strings with i18n calls"
```

---

## Task 7: Server-Side Locale Support

**Files:**
- Modify: `engine/packages/saas-core/src/types/index.ts`
- Modify: `engine/packages/saas-core/src/db/repositories.ts`
- Modify: `engine/packages/saas-api/src/routes/widget.ts`

**Interfaces:**
- Consumes: locale field from WidgetConfig
- Produces: `locale` in API response, `locale` column in DB

- [ ] **Step 1: Add `locale` to server-side WidgetConfig type**

In `saas-core/src/types/index.ts`, add `locale?: string` to the WidgetConfig type.

- [ ] **Step 2: Add `locale` column to widget_configs table**

Create a migration or add to existing schema: `ALTER TABLE widget_configs ADD COLUMN locale TEXT DEFAULT 'en';`

- [ ] **Step 3: Update WidgetConfigRepository to map `locale`**

In `repositories.ts`, add `locale` to the column list in `get()` and `upsert()` methods.

- [ ] **Step 4: Include `locale` in GET /api/widget/config response**

In `widget.ts`, add `locale` to the returned JSON object.

- [ ] **Step 5: Add locale to tenant dashboard settings**

In the owner dashboard widget settings page, add a dropdown for language selection (all 24 EU languages).

- [ ] **Step 6: Commit**

```bash
git add engine/packages/saas-core/src/types/index.ts engine/packages/saas-core/src/db/repositories.ts engine/packages/saas-api/src/routes/widget.ts
git commit -m "feat(api): add locale support to widget config endpoint and DB"
```

---

## Task 8: Widget Tests for i18n Integration

**Files:**
- Modify: `engine/packages/widget/src/__tests__/chat-ui.test.ts`
- Modify: `engine/packages/widget/src/__tests__/autoinit.test.ts`

**Interfaces:**
- Consumes: All i18n changes from Tasks 1-6

- [ ] **Step 1: Add test for locale detection priority**

Test that `data-lang` attribute takes precedence over `navigator.language`.

- [ ] **Step 2: Add test for Spanish widget rendering**

Mock `document.documentElement.lang = 'es'`, verify bubble label renders in Spanish.

- [ ] **Step 3: Add test for Dutch widget rendering**

Mock `data-lang="nl"`, verify all UI text renders in Dutch.

- [ ] **Step 4: Add test for fallback to English**

Mock invalid locale, verify English text is used.

- [ ] **Step 5: Run full test suite**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget"`
Expected: All PASS

- [ ] **Step 6: Commit**

```bash
git add engine/packages/widget/src/__tests__/
git commit -m "test(widget): add i18n integration tests for multi-language support"
```

---

## Task 9: Build, Verify, and Deploy

**Files:**
- Modify: `engine/packages/widget/dist/widget.js` (built)
- Modify: `frontend/public/widget/widget.js` (synced)

- [ ] **Step 1: Run full test suite one final time**

Run: `cmd /c "cd /d engine && node node_modules\vitest\vitest.mjs run packages\widget"`
Expected: All PASS

- [ ] **Step 2: Run typecheck**

Run: `cmd /c "cd /d engine && node node_modules\typescript\bin\tsc --noEmit -p packages\widget\tsconfig.json"`
Expected: Clean

- [ ] **Step 3: Build widget**

Run: `cd engine\packages\widget ; node build.js`
Expected: Build succeeds, size ~70-75kb (was 62.2kb)

- [ ] **Step 4: Sync to frontend public**

Copy `engine/packages/widget/dist/widget.js` to `frontend/public/widget/widget.js` and `frontend/public/widget.js`.

- [ ] **Step 5: Commit and push**

```bash
git add -f engine/packages/widget/dist/widget.js frontend/public/widget/widget.js frontend/public/widget.js
git commit -m "build(widget): rebuild with i18n support — 24 EU languages"
git push burflow recovery/full-integration:main
```

- [ ] **Step 6: Verify deployment**

Wait for Vercel deploy, then test:
1. Load widget on a page with `<html lang="es">` — should show Spanish UI
2. Load widget with `data-lang="nl"` — should show Dutch UI
3. Load widget on English page — should show English UI
4. Open chat, verify handoff form, error messages all in correct language

---

## Summary

| Task | Description | New Files | Modified Files |
|------|-------------|-----------|----------------|
| 1 | i18n module + English catalog | `i18n.ts`, test | — |
| 2 | 24 EU language translations | — | `i18n.ts`, test |
| 3 | Locale detection in widget config | — | `types.ts`, `index.ts`, `chat-ui.ts` |
| 4 | Replace UI chrome strings | — | `chat-ui.ts` |
| 5 | Replace handoff/takeover/error strings | — | `chat-ui.ts` |
| 6 | Replace welcome/card/CTA strings | — | `chat-ui.ts` |
| 7 | Server-side locale support | — | `types`, `repositories`, `widget.ts` |
| 8 | i18n integration tests | — | test files |
| 9 | Build, verify, deploy | — | dist files |

**Total estimated strings:** ~150+
**Total languages:** 24 EU languages
**Bundle size impact:** ~8-12kb increase (acceptable)
