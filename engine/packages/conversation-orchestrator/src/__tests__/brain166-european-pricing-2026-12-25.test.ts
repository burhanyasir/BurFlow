import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain166 (hunt 03:53 PKT 2026-12-25) — European-language pricing
 * asks. The widget claims 26 locales and Europe is the targeting
 * priority, but typed fr/de/es plan-price asks answered in English,
 * nl/it/pt and fr "tarifs" canned-declined despite pricing in the
 * KB, and fr/de/es store-product price asks declined (de even
 * hijacked to feedback-connect). Prices must come from the tenant
 * KB only, reply in the visitor's language, never convert currency.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const EN_DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess/i;

describe('brain166 fr pricing', () => {
  it('fr named plan in French', async () => {
    const out = await ask('Combien coûte le plan Pro ?', HOME_KB, SAAS);
    console.log('FR1 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/coûte|par mois|mois/i);
    expect(out.responseText).not.toMatch(/Here are the plans|Want help choosing/i);
  });
  it('fr tarifs generic lists plans in French, no decline', async () => {
    const out = await ask('Quels sont vos tarifs ?', HOME_KB, SAAS);
    console.log('FR2 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('fr store vest binds product price in French', async () => {
    const out = await ask('Quel est le prix du gilet rafraîchissant pour chien ?');
    console.log('FR3 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/prix|coûte/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('fr negation: pas le gilet, le tapis -> mat price', async () => {
    const out = await ask('Pas le gilet, quel est le prix du tapis rafraîchissant ?');
    console.log('FR4 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('fr euros: listed price + conversion not listed, no invented euro amount', async () => {
    const out = await ask('Combien coûte le plan Pro en euros ?', HOME_KB, SAAS);
    console.log('FR5 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/euro/i);
    expect(out.responseText).toMatch(/pas|non|aucune/i);
    expect(out.responseText).not.toMatch(/€\s*\d|\d+\s*€/);
  });
  it('fr unknown plan: French decline, no invented price', async () => {
    const out = await ask('Combien coûte le plan Enterprise ?', HOME_KB, SAAS);
    console.log('FR6 =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$\d/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
    expect(out.responseText).toMatch(/pas|non|détails|informations/i);
  });
});

describe('brain166 de/es pricing', () => {
  it('de named plan in German', async () => {
    const out = await ask('Was kostet der Pro-Plan?', HOME_KB, SAAS);
    console.log('DE1 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/kostet|Monat/i);
    expect(out.responseText).not.toMatch(/Here are the plans/i);
  });
  it('de store vest binds, no feedback hijack', async () => {
    const out = await ask('Wie viel kostet die Kühlweste für Hunde?');
    console.log('DE2 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/feedback|team member/i);
  });
  it('de Preise generic lists plans', async () => {
    const out = await ask('Welche Preise haben Sie?', HOME_KB, SAAS);
    console.log('DE3 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/99/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es named plan in Spanish', async () => {
    const out = await ask('¿Cuánto cuesta el plan Pro?', HOME_KB, SAAS);
    console.log('ES1 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/cuesta|mes/i);
    expect(out.responseText).not.toMatch(/Here are the plans/i);
  });
  it('es store vest binds', async () => {
    const out = await ask('¿Cuánto cuesta el chaleco refrigerante para perros?');
    console.log('ES2 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es precios generic lists plans', async () => {
    const out = await ask('¿Cuáles son sus precios?', HOME_KB, SAAS);
    console.log('ES3 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});

describe('brain166 nl/it/pt pricing', () => {
  it('nl named plan, no canned decline', async () => {
    const out = await ask('Wat kost het Pro-abonnement?', HOME_KB, SAAS);
    console.log('NL1 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/kost|maand/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('nl store mat binds', async () => {
    const out = await ask('Hoeveel kost de koelmat voor honden?');
    console.log('NL2 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('it named plan, no canned decline', async () => {
    const out = await ask('Quanto costa il piano Pro?', HOME_KB, SAAS);
    console.log('IT1 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/costa|mese/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('it store fountain binds', async () => {
    const out = await ask('Quanto costa la fontana per gatti?');
    console.log('IT2 =>', out.responseText);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('pt named plan, no canned decline', async () => {
    const out = await ask('Quanto custa o plano Pro?', HOME_KB, SAAS);
    console.log('PT1 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/custa|mês|mes/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('pt store mat binds', async () => {
    const out = await ask('Quanto custa o tapete refrescante para cães?');
    console.log('PT2 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});

describe('brain166 unseen variants', () => {
  it('de negation: nicht die Weste, die Matte', async () => {
    const out = await ask('Nicht die Weste — was kostet die Kühlmatte?');
    console.log('U1 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('es hammock binds', async () => {
    const out = await ask('¿Cuánto cuesta la hamaca para el coche?');
    console.log('U2 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('fr Starter named plan', async () => {
    const out = await ask('Combien coûte le forfait Starter ?', HOME_KB, SAAS);
    console.log('U3 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/coûte|mois/i);
  });
  it('nl prijzen generic lists plans', async () => {
    const out = await ask('Wat zijn uw prijzen?', HOME_KB, SAAS);
    console.log('U4 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});

describe('brain166 guards', () => {
  it('guard English Pro price unchanged', async () => {
    const out = await ask('What is the Pro plan price?', HOME_KB, SAAS);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
  });
  it('guard English vest price unchanged', async () => {
    const out = await ask('How much is the cooling vest?');
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('guard French greeting not pricing-hijacked', async () => {
    const out = await ask('Bonjour, comment allez-vous ?', HOME_KB, SAAS);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$29|\$49|tarifs/i);
  });
  it('guard SaaS French vest ask: no store price leak', async () => {
    const out = await ask('Quel est le prix du gilet pour chien ?', HOME_KB, SAAS);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('guard store generic tarifs lists store products, no plan leak', async () => {
    const out = await ask('Quels sont vos tarifs ?');
    console.log('G5 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/\$49|\$29/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});
