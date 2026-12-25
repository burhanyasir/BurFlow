import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain182 (12:12 PKT 2026-12-25, demo-stores live probe): EU
 * language product-noun binding failed on NEW verticals — Spanish
 * "chaqueta vaquera" (Denim Jacket EUR 79.95), French "clavier
 * mécanique" (Mechanical Keyboard USD 119.99) and German
 * "Eichentisch" (Oak Dining Table GBP 349) all declined, while
 * WagBreeze nouns (chaleco/gilet/Kühlweste) bound. Root cause:
 * the EU lexicon only carried pet-store nouns and the EU price
 * parser did not read EUR/GBP listed prices. Class fix,
 * core-generic: a common EU product-noun translation lexicon
 * (fashion/electronics/furniture heads + ES/FR/DE forms, German
 * compounds included) binds to THIS tenant's KB product titles,
 * qualifiers (vaquera/mécanique/Eichen-) pick the exact sibling,
 * a bare ambiguous EU noun lists the tied options, reply stays
 * in the visitor's language with the listed price. No WagBreeze
 * hardcode, no cross-tenant leak. Typo "fabric soaf" (Fabric
 * Sofa GBP 799, same probe) binds via the same head-noun path.
 */
const FASHION_KB = [
  '[DEMO Modehaus Test Fashion Store] Demo store, not a real shop. Europe shipping EUR 4.95, free over EUR 75. Size exchange within 30 days.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nVariant: Default | Price: EUR 149.95',
  '[Wool Coat] Product: Wool Coat\nPrice: EUR 129.95\nVariant: Default | Price: EUR 129.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 39.95\nVariant: Default | Price: EUR 39.95',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 69.95\nVariant: Default | Price: EUR 69.95',
  '[Running Shoes] Product: Running Shoes\nPrice: EUR 89.95\nVariant: Default | Price: EUR 89.95',
].join('\n\n');
const ELECTRONICS_KB = [
  '[DEMO VoltEdge Test Electronics Store] Demo store, not a real shop. Shipping USD 6.99 flat, free over USD 100. 2-year warranty.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 149.99\nVariant: Default | Price: USD 149.99',
  '[Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 119.99\nVariant: Default | Price: USD 119.99',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 59.99\nVariant: Default | Price: USD 59.99',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 99.99\nVariant: Default | Price: USD 99.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99\nVariant: 3-Pack | Price: USD 29.99',
].join('\n\n');
const FURNITURE_KB = [
  '[DEMO CasaLiving Test Furniture Store] Demo store, not a real shop. UK delivery GBP 29, 7-10 working days. Assembly GBP 49.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349\nVariant: Default | Price: GBP 349',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 399\nVariant: Default | Price: GBP 399',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 59\nVariant: Default | Price: GBP 59',
  '[Floor Lamp] Product: Floor Lamp\nPrice: GBP 89\nVariant: Default | Price: GBP 89',
  '[Dining Chair] Product: Dining Chair\nPrice: GBP 79\nVariant: Single | Price: GBP 79\nVariant: 4-Pack | Price: GBP 279',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799\nVariant: Default | Price: GBP 799',
].join('\n\n');
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
].join('\n\n');
const FASHION: any = { companyName: 'DEMO Modehaus', businessType: 'fashion', industry: 'E-commerce' };
const ELECTRONICS: any = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'E-commerce' };
const FURNITURE: any = { companyName: 'DEMO CasaLiving', businessType: 'furniture', industry: 'E-commerce' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = FASHION_KB, profile: any = FASHION) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const EN_DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess/i;

describe('brain182 live exact EU noun binding (new verticals)', () => {
  it('es chaqueta vaquera -> Denim Jacket EUR 79.95, Spanish reply', async () => {
    const out = await ask('¿Cuánto cuesta la chaqueta vaquera?');
    console.log('ES-DENIM =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/149\.95/);
    expect(out.responseText).toMatch(/precio indicado/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('fr clavier mécanique -> Mechanical Keyboard USD 119.99, French reply', async () => {
    const out = await ask('Combien coûte le clavier mécanique ?', ELECTRONICS_KB, ELECTRONICS);
    console.log('FR-KB =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).toMatch(/prix indiqué/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('de Eichentisch -> Oak Dining Table GBP 349, German reply', async () => {
    const out = await ask('Was kostet der Eichentisch?', FURNITURE_KB, FURNITURE);
    console.log('DE-OAK =>', out.responseText);
    expect(out.responseText).toMatch(/349/);
    expect(out.responseText).not.toMatch(/399/);
    expect(out.responseText).toMatch(/angegebene Preis/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});

describe('brain182 ambiguous EU noun lists options', () => {
  it('es bare chaqueta -> both jackets + which, no silent bind', async () => {
    const out = await ask('¿Cuánto cuesta la chaqueta?');
    console.log('ES-AMB =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/149\.95/);
    expect(out.responseText).toMatch(/cuál/i);
  });
  it('fr bare casque (headphones) -> both + lequel', async () => {
    const out = await ask('Combien coûte le casque ?', ELECTRONICS_KB, ELECTRONICS);
    console.log('FR-AMB =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
    expect(out.responseText).toMatch(/149\.99/);
    expect(out.responseText).toMatch(/lequel/i);
  });
  it('de bare Tisch -> both dining tables, table lamp not silently bound', async () => {
    const out = await ask('Was kostet der Tisch?', FURNITURE_KB, FURNITURE);
    console.log('DE-AMB =>', out.responseText);
    expect(out.responseText).toMatch(/349/);
    expect(out.responseText).toMatch(/399/);
    expect(out.responseText).toMatch(/welches/i);
  });
});

describe('brain182 lexicon breadth ES/FR/DE', () => {
  const cases: Array<[string, string, any, RegExp]> = [
    ['¿Cuánto cuesta el abrigo de lana?', FASHION_KB, FASHION, /129\.95/],
    ['¿Cuánto cuesta la camisa de lino?', FASHION_KB, FASHION, /39\.95/],
    ['¿Cuánto cuesta el vestido de verano?', FASHION_KB, FASHION, /69\.95/],
    ['¿Cuánto cuestan las zapatillas?', FASHION_KB, FASHION, /89\.95/],
    ['Combien coûte le manteau en laine ?', FASHION_KB, FASHION, /129\.95/],
    ['Combien coûte la robe d\'été ?', FASHION_KB, FASHION, /69\.95/],
    ['Was kostet die Lederjacke?', FASHION_KB, FASHION, /149\.95/],
    ['Was kostet das Leinenhemd?', FASHION_KB, FASHION, /39\.95/],
    ['Was kosten die Laufschuhe?', FASHION_KB, FASHION, /89\.95/],
    ['¿Cuánto cuesta el teclado mecánico?', ELECTRONICS_KB, ELECTRONICS, /119\.99/],
    ['¿Cuánto cuesta el altavoz inteligente?', ELECTRONICS_KB, ELECTRONICS, /99\.99/],
    ['Combien coûte le câble USB-C ?', ELECTRONICS_KB, ELECTRONICS, /12\.99/],
    ['Was kostet die mechanische Tastatur?', ELECTRONICS_KB, ELECTRONICS, /119\.99/],
    ['Was kostet der Bluetooth-Lautsprecher?', ELECTRONICS_KB, ELECTRONICS, /59\.99/],
    ['Was kostet das USB-C-Kabel?', ELECTRONICS_KB, ELECTRONICS, /12\.99/],
    ['¿Cuánto cuesta la mesa de roble?', FURNITURE_KB, FURNITURE, /349/],
    ['¿Cuánto cuesta la silla?', FURNITURE_KB, FURNITURE, /79/],
    ['¿Cuánto cuesta el sofá de tela?', FURNITURE_KB, FURNITURE, /799/],
    ['Combien coûte la lampe de table ?', FURNITURE_KB, FURNITURE, /59/],
    ['Combien coûte le canapé en tissu ?', FURNITURE_KB, FURNITURE, /799/],
    ['Was kostet die Stehlampe?', FURNITURE_KB, FURNITURE, /89/],
    ['Was kostet das Stoffsofa?', FURNITURE_KB, FURNITURE, /799/],
    ['Was kostet der Esszimmerstuhl?', FURNITURE_KB, FURNITURE, /79/],
  ];
  for (const [msg, kb, profile, want] of cases) {
    it(`"${msg}"`, async () => {
      const out = await ask(msg, kb, profile);
      console.log(`EU182 "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(EN_DECLINE);
      expect(out.responseText).toMatch(want);
    });
  }
  it('es quantity: dos chaquetas vaqueras total EUR 159.90', async () => {
    const out = await ask('¿Cuánto cuestan dos chaquetas vaqueras?');
    console.log('ES-QTY =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
  });
});

describe('brain182 typo fabric soaf (same probe)', () => {
  it('en fabric soaf price -> Fabric Sofa GBP 799, no material deflection', async () => {
    const out = await ask('how much is the fabric soaf?', FURNITURE_KB, FURNITURE);
    console.log('TYPO-SOAF =>', out.responseText);
    expect(out.responseText).toMatch(/799/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
});

describe('brain182 leak + honesty guards', () => {
  it('SaaS tenant es chaqueta -> no fashion price leak', async () => {
    const out = await ask('¿Cuánto cuesta la chaqueta vaquera?', HOME_KB, SAAS);
    console.log('LEAK1 =>', out.responseText);
    expect(out.responseText).not.toMatch(/79\.95|149\.95/);
  });
  it('fashion tenant fr clavier -> no electronics price leak', async () => {
    const out = await ask('Combien coûte le clavier mécanique ?');
    console.log('LEAK2 =>', out.responseText);
    expect(out.responseText).not.toMatch(/119\.99/);
  });
  it('electronics tenant de Eichentisch -> no furniture price leak', async () => {
    const out = await ask('Was kostet der Eichentisch?', ELECTRONICS_KB, ELECTRONICS);
    console.log('LEAK3 =>', out.responseText);
    expect(out.responseText).not.toMatch(/\b349\b/);
  });
  it('WagBreeze nouns still bind (es chaleco, de Kühlweste path intact)', async () => {
    const out = await ask('¿Cuánto vale el chaleco refrigerante para perros?', STORE_KB, STORE);
    console.log('WB-ES =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('unknown EU noun (bicicleta) honest decline in Spanish, no invented price', async () => {
    const out = await ask('¿Cuánto cuesta la bicicleta?');
    console.log('UNK =>', out.responseText);
    expect(out.responseText).not.toMatch(/79\.95|149\.95|129\.95/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('SaaS es plan unchanged', async () => {
    const out = await ask('¿Cuánto cuesta el plan Pro al mes?', HOME_KB, SAAS);
    console.log('SAAS-ES =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
  });
});
