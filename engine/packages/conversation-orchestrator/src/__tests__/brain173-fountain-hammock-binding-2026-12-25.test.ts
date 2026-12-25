import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain173 (08:53 PKT 2026-12-25 hunt): live WagBreeze answered
 * cat water fountain A$79.95 (the Dog Car Hammock price; correct
 * A$94.95) and a hammock ask bound "Cat Window" A$44.95. Probe
 * with a realistic FULLER store KB (both hammocks present) in
 * EN+ES+FR+DE, plus the same KB in reverse product order:
 * exact product-name binding must beat partial/token overlap and
 * must never depend on KB order. A bare ambiguous "hammock"
 * must name both listed hammocks with prices, never silently
 * bind one. Prices bind from this tenant's KB only.
 */
const BLOCKS = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
  '[Splash Sprinkler Pad] Product: Splash Sprinkler Pad\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
  '[Pet Plush Toy] Product: Pet Plush Toy\nPrice: AUD 39.95\nVariant: Default | Price: AUD 39.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
];
const STORE_KB = BLOCKS.join('\n\n');
// Same tenant, products in reverse order: binding must not flip.
const STORE_KB_REV = [BLOCKS[0], ...BLOCKS.slice(1, -1).reverse(), BLOCKS[BLOCKS.length - 1]].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const EN_DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess/i;

describe('brain173 en fountain/hammock binding', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['how much is the cat water fountain?', /94\.95/, /79\.95/],
    ['how much is the water fountain for cats?', /94\.95/, /79\.95/],
    ['how much is the cat fountain?', /94\.95/, /79\.95|44\.95/],
    ['how much is the fountain?', /94\.95/, /79\.95/],
    ['how much is the dog car hammock?', /79\.95/, /44\.95/],
    ['how much is the car hammock?', /79\.95/, /44\.95/],
    ['how much is the cat window hammock?', /44\.95/, /79\.95/],
    ['how much is the window hammock?', /44\.95/, /79\.95/],
    ['price of the cat water fountain please', /94\.95/, /79\.95/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`en: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`EN "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
    });
  }
  it('en ambiguous bare hammock names both hammocks with prices', async () => {
    const out = await ask('how much is the hammock?');
    console.log('EN-AMB =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
});

describe('brain173 es/fr/de fountain/hammock binding', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['¿Cuál es el precio de la fuente de agua para gatos?', /94\.95/, /79\.95/],
    ['¿Cuánto cuesta la fuente para gatos?', /94\.95/, /79\.95/],
    ['¿Cuánto vale la hamaca de coche para perros?', /79\.95/, /44\.95/],
    ['¿Cuánto cuesta la hamaca de ventana para gatos?', /44\.95/, /79\.95/],
    ['¿Cuánto cuesta la hamaca para gatos?', /44\.95/, /79\.95/],
    ['Quel est le prix de la fontaine à eau pour chat ?', /94\.95/, /79\.95/],
    ['Combien coûte la fontaine pour chat ?', /94\.95/, /79\.95/],
    ['Combien vaut le hamac de voiture pour chien ?', /79\.95/, /44\.95/],
    ['Combien coûte le hamac de fenêtre pour chat ?', /44\.95/, /79\.95/],
    ['Combien coûte le hamac pour chat ?', /44\.95/, /79\.95/],
    ['Was kostet der Trinkbrunnen für Katzen?', /94\.95/, /79\.95/],
    ['Was kostet der Wasserbrunnen für Katzen?', /94\.95/, /79\.95/],
    ['Wie viel kostet die Auto-Hängematte für Hunde?', /79\.95/, /44\.95/],
    ['Was kostet die Fenster-Hängematte für Katzen?', /44\.95/, /79\.95/],
    ['Was kostet die Hängematte für Katzen?', /44\.95/, /79\.95/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`eu: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`EU "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
    });
  }
  const amb: string[] = [
    '¿Cuánto cuesta la hamaca?',
    'Combien coûte le hamac ?',
    'Was kostet die Hängematte?',
  ];
  for (const msg of amb) {
    it(`eu ambiguous bare hammock names both: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`EU-AMB "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(/79\.95/);
      expect(out.responseText).toMatch(/44\.95/);
    });
  }
});

describe('brain173 kb-order independence', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['how much is the cat water fountain?', /94\.95/, /79\.95/],
    ['how much is the dog car hammock?', /79\.95/, /44\.95/],
    ['how much is the cat window hammock?', /44\.95/, /79\.95/],
    ['¿Cuánto vale la hamaca de coche para perros?', /79\.95/, /44\.95/],
    ['¿Cuánto cuesta la hamaca de ventana para gatos?', /44\.95/, /79\.95/],
    ['Combien vaut le hamac de voiture pour chien ?', /79\.95/, /44\.95/],
    ['Combien coûte le hamac de fenêtre pour chat ?', /44\.95/, /79\.95/],
    ['Wie viel kostet die Auto-Hängematte für Hunde?', /79\.95/, /44\.95/],
    ['Was kostet die Fenster-Hängematte für Katzen?', /44\.95/, /79\.95/],
    ['Was kostet der Trinkbrunnen für Katzen?', /94\.95/, /79\.95/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`rev-kb: "${msg}"`, async () => {
      const out = await ask(msg, STORE_KB_REV);
      console.log(`REV "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
    });
  }
});

describe('brain173 quantity + currency binding', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['¿Cuánto cuestan dos hamacas de ventana para gatos?', /89\.90/, /159\.90/],
    ['Combien coûtent deux hamacs de fenêtre pour chat ?', /89\.90/, /159\.90/],
    ['Wie viel kosten zwei Fenster-Hängematten für Katzen?', /89\.90/, /159\.90/],
    ['¿Cuánto cuestan dos hamacas de coche para perros?', /159\.90/, /89\.90/],
    ['how much is the cat window hammock in euros?', /44\.95/, /79\.95/],
    ['how much is the cat hammock in US dollars?', /44\.95/, /79\.95/],
    ['how much is the car hammock in euros?', /79\.95/, /44\.95/],
    ['how much is the cat water fountain in euros?', /94\.95/, /79\.95/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`qty/cur: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`QC "${msg}" =>`, out.responseText);
      // Currency note legitimately says "will not guess" (rate).
      expect(out.responseText).not.toMatch(/don't have that in the details/i);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
    });
  }
  it('currency ambiguous bare hammock names both, no silent bind', async () => {
    const out = await ask('how much is the hammock in euros?');
    console.log('QC-AMB =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
});

describe('brain173 guards', () => {
  it('guard leak: fountain ask on SaaS KB, no store price', async () => {
    const out = await ask('¿Cuánto cuesta la fuente de agua para gatos?', HOME_KB, SAAS);
    console.log('G-LEAK =>', out.responseText);
    expect(out.responseText).not.toMatch(/94\.95|79\.95/);
  });
  it('guard unchanged: vest and mat still bind', async () => {
    expect((await ask('how much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await ask('¿Qué precio tiene la alfombrilla refrescante para perros?')).responseText).toMatch(/64\.95/);
  });
  it('guard unknown eu product still honest decline, no list dump', async () => {
    const out = await ask('Was kostet das Fahrrad?');
    expect(out.responseText).not.toMatch(/59\.95|64\.95|79\.95|94\.95|44\.95/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});
