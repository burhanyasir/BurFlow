import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { chipLanguageFor, localizeChipLabel } from '../advanced-sales';

/**
 * Brain178 (11:44 PKT 2026-12-25 VM visual, live PR #221 c0695ed):
 * 1. Arabic Pro price reply rendered "سعر خطة Pro هو$49/month. هل
 *    تريد معرفة شيء آخر — أم أحجز لك عرضًا تجريبيًا؟." — no space
 *    before the price and double terminal punctuation "؟.".
 * 2. Spanish reply carried an English suggested chip ("How It
 *    Works") under it — chip labels must follow the visitor's
 *    language (ES/FR/DE/AR/RU common chips), payloads stay English
 *    routing keys.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nEmbeddable chat widget\nVisitor behaviour tracking',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const chipLabels = (out: any): string[] =>
  (out.quickReplies || out.uiState?.suggestedActions || []).map((c: any) => String(c.label || ''));

describe('brain178 arabic/urdu price polish', () => {
  it('arabic Pro plan price: space before price, single terminal punctuation', async () => {
    const out = await ask('ما سعر خطة برو؟', HOME_KB, SAAS);
    console.log('AR-PRO =>', JSON.stringify(out.responseText), 'CHIPS =>', chipLabels(out));
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(/هو\$/);
    expect(out.responseText).toMatch(/هو \$49/);
    expect(out.responseText).not.toMatch(/؟\./);
    expect(out.responseText.trim()).toMatch(/؟$/);
  });
  it('arabic store vest price: space before price, single punctuation', async () => {
    const out = await ask('كم سعر سترة التبريد للكلاب؟');
    console.log('AR-STORE =>', JSON.stringify(out.responseText), 'CHIPS =>', chipLabels(out));
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/هو[A-Z$]/);
    expect(out.responseText).not.toMatch(/؟\./);
  });
  it('urdu Pro plan price: space before price, single punctuation', async () => {
    const out = await ask('پرو پلان کی قیمت کیا ہے؟', HOME_KB, SAAS);
    console.log('UR-PRO =>', JSON.stringify(out.responseText), 'CHIPS =>', chipLabels(out));
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(/پلان\$/);
    expect(out.responseText).not.toMatch(/؟۔|۔\./);
  });
  it('urdu store vest price: space before price, single punctuation', async () => {
    const out = await ask('کتے کی کولنگ ویسٹ کی قیمت کیا ہے؟');
    console.log('UR-STORE =>', JSON.stringify(out.responseText), 'CHIPS =>', chipLabels(out));
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/قیمت[A-Z$]/);
    expect(out.responseText).not.toMatch(/؟۔|۔\./);
  });
});

describe('brain178 chip language follows visitor', () => {
  const EN_CHIPS = /^(How It Works|See Pricing|View Pricing|Book a Demo|Start Free|See Features|View Features|What does it do\?|See pricing plans|Help me choose|Shipping cost\?|How do I order\?|Check a price)$/;
  // Main-path turns (dynamic/starter chips). EU price turns return
  // no brain chips by design; the pipeline fallback fills them and
  // is covered in saas-api brain178.
  const cases: Array<[string, string, any]> = [
    ['ما سعر خطة برو؟', HOME_KB, SAAS],
    ['كم سعر سترة التبريد للكلاب؟', STORE_KB, STORE],
    ['کتے کی کولنگ ویسٹ کی قیمت کیا ہے؟', STORE_KB, STORE],
    ['پرو پلان کی قیمت کیا ہے؟', HOME_KB, SAAS],
  ];
  for (const [msg, kb, profile] of cases) {
    it(`chips localized: "${msg}"`, async () => {
      const out = await ask(msg, kb, profile);
      const labels = chipLabels(out);
      console.log(`CHIPS "${msg}" =>`, labels, 'OPTS =>', out.suggestedOptions);
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) expect(label).not.toMatch(EN_CHIPS);
      for (const opt of out.suggestedOptions || []) expect(opt).not.toMatch(EN_CHIPS);
    });
  }
  it('chipLanguageFor detects es/fr/de/ru/ar/ur, english stays en', () => {
    expect(chipLanguageFor('¿Cuánto cuesta el plan Pro al mes?')).toBe('es');
    expect(chipLanguageFor('Combien coûte le plan Pro par mois ?')).toBe('fr');
    expect(chipLanguageFor('Wie viel kostet der Pro-Plan pro Monat?')).toBe('de');
    expect(chipLanguageFor('Сколько стоит тариф Pro в месяц?')).toBe('ru');
    expect(chipLanguageFor('ما سعر خطة برو؟')).toBe('arabic');
    expect(chipLanguageFor('کتے کی کولنگ ویسٹ کی قیمت کیا ہے؟')).toBe('urdu');
    expect(chipLanguageFor('How much is the Pro plan?')).toBe('en');
    expect(chipLanguageFor('What was the price of the vest?')).toBe('en');
  });
  it('common chip labels localize, product names untouched', () => {
    expect(localizeChipLabel('How It Works', 'es')).toBe('Cómo funciona');
    expect(localizeChipLabel('Book a Demo', 'fr')).toBe('Réserver une démo');
    expect(localizeChipLabel('Start Free', 'de')).toBe('Kostenlos starten');
    expect(localizeChipLabel('See Pricing', 'ru')).toBe('Посмотреть цены');
    expect(localizeChipLabel('Check a price', 'arabic')).toBe('ما السعر؟');
    expect(localizeChipLabel('Dog Cooling Vest Australia', 'es')).toBe('Dog Cooling Vest Australia');
    expect(localizeChipLabel('How It Works', 'en')).toBe('How It Works');
  });
});
