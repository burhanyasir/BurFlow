import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain172 (07:53 PKT 2026-12-25, from 06:53 live probe):
 * Spanish "¿Cuánto vale la hamaca de coche para perros?" and French
 * "Combien coûte le gilet rafraîchissant pour chien ?" both got an
 * English canned decline with no price on live PR #220 (WagBreeze
 * tenant). Brain166/167 fixed the first European pricing/topic
 * shapes locally; probe the unseen variants of the same class on
 * base eb9e09f1: vale/vaut verb forms, qué precio tiene / quel est
 * le prix de la fontaine, alfombrilla / hamac / Hängematte /
 * Trinkbrunnen product names, ES/FR/DE quantity totals and
 * price+shipping compounds, ES/FR/DE SaaS plan variants (al mes /
 * par mois / pro Monat / Abonnement). Europe is the targeting
 * priority. Prices bind from the tenant KB only, reply in the
 * visitor's language, never convert currency, never invent.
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
const EN_DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess/i;

describe('brain172 es store price variants', () => {
  const cases: Array<[string, RegExp]> = [
    ['¿Cuánto vale la hamaca de coche para perros?', /79\.95/],
    ['¿Cuánto vale el chaleco refrigerante para perros?', /59\.95/],
    ['¿Qué precio tiene la alfombrilla refrescante para perros?', /64\.95/],
    ['¿Cuál es el precio de la fuente de agua para gatos?', /94\.95/],
    ['Precio de la hamaca para el coche, por favor', /79\.95/],
    ['¿Cuánto cuestan dos hamacas para el coche?', /159\.90/],
    ['¿Cuánto cuestan tres chalecos refrigerantes en total?', /159\.90/],
  ];
  for (const [msg, want] of cases) {
    it(`es store: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`ES "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(want);
    });
  }
  it('es store price+shipping compound: hamaca con envío', async () => {
    const out = await ask('¿Cuánto cuesta la hamaca con envío incluido?');
    console.log('ES-SHIP =>', out.responseText);
    expect(out.responseText).not.toMatch(EN_DECLINE);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/gratis|gratuito|envío/i);
  });
});

describe('brain172 fr store price variants', () => {
  const cases: Array<[string, RegExp]> = [
    ['Combien coûte le gilet rafraîchissant pour chien ?', /59\.95/],
    ['Combien vaut le hamac de voiture pour chien ?', /79\.95/],
    ['Quel est le prix de la fontaine à eau pour chat ?', /94\.95/],
    ['Combien coûtent deux tapis rafraîchissants pour chien ?', /129\.90/],
    ["Le prix du tapis rafraîchissant, s'il vous plaît", /64\.95/],
  ];
  for (const [msg, want] of cases) {
    it(`fr store: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`FR "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(want);
    });
  }
  it('fr store price+shipping compound: hamac avec livraison', async () => {
    const out = await ask('Combien coûte le hamac de voiture avec la livraison ?');
    console.log('FR-SHIP =>', out.responseText);
    expect(out.responseText).not.toMatch(EN_DECLINE);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/gratuite|livraison/i);
  });
});

describe('brain172 de store price variants', () => {
  const cases: Array<[string, RegExp]> = [
    ['Was kostet die Kühlmatte für Hunde?', /64\.95/],
    ['Wie viel kostet die Auto-Hängematte für Hunde?', /79\.95/],
    ['Was kostet der Trinkbrunnen für Katzen?', /94\.95/],
    ['Wie viel kosten zwei Kühlwesten für Hunde?', /99\.95/],
  ];
  for (const [msg, want] of cases) {
    it(`de store: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`DE "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(want);
    });
  }
  it('de store price+shipping compound: Kühlweste inklusive Versand', async () => {
    const out = await ask('Was kostet die Kühlweste inklusive Versand?');
    console.log('DE-SHIP =>', out.responseText);
    expect(out.responseText).not.toMatch(EN_DECLINE);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/kostenlos|Versand/i);
  });
});

describe('brain172 es/fr/de saas plan price variants', () => {
  const cases: Array<[string, RegExp]> = [
    ['¿Cuánto vale el plan Starter al mes?', /29/],
    ['¿Cuánto cuesta el plan Pro al mes?', /49/],
    ['Combien vaut le forfait Advanced par mois ?', /99/],
    ['Was kostet der Starter-Plan pro Monat?', /29/],
    ['Wie viel kostet das Pro-Abonnement monatlich?', /49/],
  ];
  for (const [msg, want] of cases) {
    it(`saas: "${msg}"`, async () => {
      const out = await ask(msg, HOME_KB, SAAS);
      console.log(`SAAS "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(/59\.95|79\.95/);
    });
  }
});

describe('brain172 guards', () => {
  it('guard es out-of-scope: vuelo a Madrid honest decline, no invented price', async () => {
    const out = await ask('¿Cuánto cuesta un vuelo a Madrid?');
    console.log('G-ES-OOS =>', out.responseText);
    expect(out.responseText).not.toMatch(/59\.95|64\.95|79\.95|94\.95/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('guard fr out-of-scope: billet d avion honest decline, no plan price', async () => {
    const out = await ask("Combien coûte un billet d'avion pour Paris ?", HOME_KB, SAAS);
    console.log('G-FR-OOS =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$\d/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('guard de unknown product: Fahrrad no invented price', async () => {
    const out = await ask('Was kostet das Fahrrad?');
    console.log('G-DE-UNK =>', out.responseText);
    expect(out.responseText).not.toMatch(/59\.95|64\.95|79\.95|94\.95/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('guard leak: es vest ask on SaaS KB, no store price', async () => {
    const out = await ask('¿Cuánto vale el chaleco refrigerante para perros?', HOME_KB, SAAS);
    console.log('G-LEAK1 =>', out.responseText);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('guard leak: fr plan ask on store KB, no plan price', async () => {
    const out = await ask('Combien coûte le plan Pro ?');
    console.log('G-LEAK2 =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$49/);
  });
  it('guard en unchanged: hammock price', async () => {
    const out = await ask('how much is the hammock?');
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('guard arabic unchanged: vest price', async () => {
    const out = await ask('ما سعر سترة تبريد الكلاب؟');
    console.log('G-AR =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
  });
});
