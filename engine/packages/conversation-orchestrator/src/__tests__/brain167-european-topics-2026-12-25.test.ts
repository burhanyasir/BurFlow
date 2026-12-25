import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain167 (supervisor 04:32 PKT 2026-12-25, from 03:53 probe
 * partials: French answered in English) — Brain166 fixed European
 * PRICING only. European non-pricing core asks still canned-decline
 * in English on aedd9c77: fr/de/es/nl/it/pt shipping, demo,
 * features, fr exchange; de exchange hijacked to feedback-connect;
 * fr price+shipping compound declined entirely (166 yields the
 * shipping half and nothing picks it up); fr greeting declined.
 * Class fix: answer shipping/exchange/features from THIS tenant's
 * KB only, demo as capture-not-confirm, greeting reply-in-kind —
 * all in the visitor's language, honest decline in that language
 * when the KB does not list it. Never invent policy.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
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

describe('brain167 european shipping (KB-bound, reply in language)', () => {
  it('fr shipping free + dispatch from KB', async () => {
    const out = await ask('La livraison est-elle gratuite en Australie ?');
    console.log('FR-SHIP =>', out.responseText);
    expect(out.responseText).toMatch(/livraison/i);
    expect(out.responseText).toMatch(/gratuite/i);
    expect(out.responseText).toMatch(/1.*3/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('de shipping', async () => {
    const out = await ask('Ist der Versand in Australien kostenlos?');
    console.log('DE-SHIP =>', out.responseText);
    expect(out.responseText).toMatch(/versand/i);
    expect(out.responseText).toMatch(/kostenlos/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es shipping', async () => {
    const out = await ask('¿El envío es gratis en Australia?');
    console.log('ES-SHIP =>', out.responseText);
    expect(out.responseText).toMatch(/envío|envio/i);
    expect(out.responseText).toMatch(/gratis/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('nl shipping', async () => {
    const out = await ask('Is verzending gratis in Australië?');
    console.log('NL-SHIP =>', out.responseText);
    expect(out.responseText).toMatch(/verzending/i);
    expect(out.responseText).toMatch(/gratis/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('it shipping', async () => {
    const out = await ask('La spedizione è gratuita in Australia?');
    console.log('IT-SHIP =>', out.responseText);
    expect(out.responseText).toMatch(/spedizione/i);
    expect(out.responseText).toMatch(/gratuita/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('pt shipping', async () => {
    const out = await ask('O envio é gratuito na Austrália?');
    console.log('PT-SHIP =>', out.responseText);
    expect(out.responseText).toMatch(/envio/i);
    expect(out.responseText).toMatch(/gratuito/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('guard: fr shipping on SaaS KB without shipping policy -> French honest decline, no invented free shipping', async () => {
    const out = await ask('La livraison est-elle gratuite ?', HOME_KB, SAAS);
    console.log('FR-SHIP-GUARD =>', out.responseText);
    expect(out.responseText).not.toMatch(/livraison est gratuite/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
    expect(out.responseText).toMatch(/pas|informations/i);
  });
  it('fr price+shipping compound: both halves answered', async () => {
    const out = await ask('Combien coûte le gilet et la livraison est-elle gratuite ?');
    console.log('FR-COMPOUND =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/livraison/i);
    expect(out.responseText).toMatch(/gratuite/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});

describe('brain167 european demo capture-not-confirm', () => {
  it('fr demo demain matin', async () => {
    const out = await ask('Je voudrais une démo demain matin', HOME_KB, SAAS);
    console.log('FR-DEMO =>', out.responseText);
    expect(out.responseText).toMatch(/démo|demo/i);
    expect(out.responseText).toMatch(/nom/i);
    expect(out.responseText).toMatch(/pas encore confirmé|non confirmé|à confirmer/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('de demo buchen', async () => {
    const out = await ask('Ich möchte morgen eine Demo buchen', HOME_KB, SAAS);
    console.log('DE-DEMO =>', out.responseText);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es demostración', async () => {
    const out = await ask('Quiero reservar una demostración mañana', HOME_KB, SAAS);
    console.log('ES-DEMO =>', out.responseText);
    expect(out.responseText).toMatch(/demostración|demostracion/i);
    expect(out.responseText).toMatch(/nombre/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('nl demo boeken', async () => {
    const out = await ask('Ik wil morgen een demo boeken', HOME_KB, SAAS);
    console.log('NL-DEMO =>', out.responseText);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/naam/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('it demo prenotare', async () => {
    const out = await ask('Vorrei prenotare una demo domani', HOME_KB, SAAS);
    console.log('IT-DEMO =>', out.responseText);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/nome/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('pt demonstração marcar', async () => {
    const out = await ask('Quero marcar uma demonstração amanhã', HOME_KB, SAAS);
    console.log('PT-DEMO =>', out.responseText);
    expect(out.responseText).toMatch(/demonstração|demonstracao/i);
    expect(out.responseText).toMatch(/nome/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});

describe('brain167 european features + exchange + greeting', () => {
  it('fr features from KB', async () => {
    const out = await ask('Quelles fonctionnalités proposez-vous ?', HOME_KB, SAAS);
    console.log('FR-FEAT =>', out.responseText);
    expect(out.responseText).toMatch(/fonctionnalités/i);
    expect(out.responseText).toMatch(/Analytics|chat widget/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('de features from KB', async () => {
    const out = await ask('Welche Funktionen bieten Sie?', HOME_KB, SAAS);
    console.log('DE-FEAT =>', out.responseText);
    expect(out.responseText).toMatch(/funktionen/i);
    expect(out.responseText).toMatch(/Analytics|chat widget/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es features from KB', async () => {
    const out = await ask('¿Qué funciones ofrece?', HOME_KB, SAAS);
    console.log('ES-FEAT =>', out.responseText);
    expect(out.responseText).toMatch(/funciones/i);
    expect(out.responseText).toMatch(/Analytics|chat widget/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('fr exchange wrong size: 30 days from KB', async () => {
    const out = await ask('Puis-je échanger si la taille ne convient pas ?');
    console.log('FR-EXCH =>', out.responseText);
    expect(out.responseText).toMatch(/échang/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('de exchange: no feedback hijack, 30 days from KB', async () => {
    const out = await ask('Kann ich umtauschen, wenn die Größe nicht passt?');
    console.log('DE-EXCH =>', out.responseText);
    expect(out.responseText).toMatch(/umtausch/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(/feedback/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('fr greeting reply in French, no decline, no pricing dump', async () => {
    const out = await ask('Bonjour, comment allez-vous ?', HOME_KB, SAAS);
    console.log('FR-GREET =>', out.responseText);
    expect(out.responseText).toMatch(/bonjour/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
    expect(out.responseText).not.toMatch(/\$29|\$49/);
  });
  it('de greeting reply in German', async () => {
    const out = await ask('Guten Tag, wie geht es Ihnen?', HOME_KB, SAAS);
    console.log('DE-GREET =>', out.responseText);
    expect(out.responseText).toMatch(/guten tag|hallo/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});

describe('brain167 guards', () => {
  it('guard English shipping unchanged', async () => {
    const out = await ask('Is shipping free in Australia?');
    console.log('G-EN-SHIP =>', out.responseText);
    expect(out.responseText).toMatch(/free/i);
  });
  it('guard English demo unchanged (capture, not EU-hijacked)', async () => {
    const out = await ask('I want to book a demo tomorrow morning', HOME_KB, SAAS);
    console.log('G-EN-DEMO =>', out.responseText);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('guard fr pricing still Brain166', async () => {
    const out = await ask('Combien coûte le plan Pro ?', HOME_KB, SAAS);
    console.log('G-FR-PRICE =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/coûte|mois/i);
  });
  it('guard store fr features ask: no SaaS feature leak', async () => {
    const out = await ask('Quelles fonctionnalités proposez-vous ?');
    console.log('G-STORE-FEAT =>', out.responseText);
    expect(out.responseText).not.toMatch(/Analytics and reporting/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});
