import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt1453 (2026-12-30): hunt1353 residuals — ambiguous bare head
 * and bare service name both fell to the garbled extractive dump.
 * Narrowed: buildProductOrderFlow owns the bare-named reply, but
 * only when capability.ordering is evidenced (a URL/order signal
 * in the KB). A listed product/service whose record carries no
 * order link — every clinic/salon/consultant service, and store
 * records without URLs — got the raw chunk dump instead
 * ("Cooling Bandana Cooling Bandana — AUD 24.95",
 * "Service: Teeth Whitening Teeth Whitening — AUD 299 ..."),
 * and a bare ambiguous head ("Vest" beside red/blue) dumped the
 * first record instead of the clarifier the price ask gives.
 * Class rule, generic: a bare/detail name ask that binds a
 * listed card answers clean (title + listed price + the
 * vertical's real next step) whether or not ordering is
 * evidenced; a bare head shared by distinct listed cards asks
 * which one, listing each with its price. No invented link,
 * price, or booking promise.
 */
const rec = (t: string, p: string) =>
  `[${t}] Product: ${t}\nPrice: ${p}\nVariant: Default | Price: ${p} | Availability: In stock`;
const svc = (t: string, p: string, d: string) =>
  `[${t}] Service: ${t}\nPrice: ${p}\nDuration: ${d}`;
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
};
const DENTIST: any = { companyName: 'Smile Dental', businessType: 'dentist', business_type: 'dentist' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, kb: string, profile: any = STORE) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('hunt1453: bare name without ordering evidence answers clean', () => {
  it('pet store record without URL: bare head, no dump, no invented link', async () => {
    for (const q of ['bandana', 'bandana please', 'bandana?']) {
      const out = await ask(q, rec('Cooling Bandana', 'AUD 24.95'));
      expect(out.responseText, q).toMatch(/Cooling Bandana/);
      expect(out.responseText, q).toMatch(/24\.95/);
      expect(out.responseText, q).not.toMatch(/Cooling Bandana Cooling Bandana/);
      expect(out.responseText, q).not.toMatch(/https?:\/\//);
      expect(out.responseText, q).not.toMatch(CANNED);
    }
  });
  it('dentist bare service name: price + booking next step, no dump', async () => {
    const kb = [svc('Teeth Whitening', 'AUD 299', '60 minutes'),
      svc('Dental Checkup', 'AUD 80', '30 minutes')].join('\n\n');
    const out = await ask('Teeth Whitening', kb, DENTIST);
    expect(out.responseText).toMatch(/Teeth Whitening/);
    expect(out.responseText).toMatch(/299/);
    expect(out.responseText).not.toMatch(/Service: Teeth Whitening Teeth Whitening/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('salon + consultant bare service names answer clean', async () => {
    const hair = await ask('Haircut', svc('Haircut', 'AUD 45', '30 minutes'),
      { companyName: 'Fade Co', businessType: 'salon', business_type: 'salon' });
    expect(hair.responseText).toMatch(/45/);
    expect(hair.responseText).not.toMatch(/Service: Haircut Haircut/);
    const consult = await ask('Consultation',
      svc('Initial Consultation', 'AUD 150', '45 minutes'),
      { companyName: 'Law Co', businessType: 'consultant', business_type: 'consultant' });
    expect(consult.responseText).toMatch(/150/);
    expect(consult.responseText).not.toMatch(/Service: Initial Consultation Initial/);
  });
  it('ambiguous bare head lists both distinct cards, never dumps first', async () => {
    const kb = [rec('Red Cooling Vest', 'AUD 49.95'),
      rec('Blue Cooling Vest', 'AUD 69.95')].join('\n\n');
    const out = await ask('Vest', kb);
    expect(out.responseText).toMatch(/Red Cooling Vest/);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).toMatch(/Blue Cooling Vest/);
    expect(out.responseText).toMatch(/69\.95/);
    expect(out.responseText).toMatch(/which one/i);
    expect(out.responseText).not.toMatch(/Red Cooling Vest Red Cooling Vest/);
  });
  it('detail ask on a service answers clean', async () => {
    const out = await ask('tell me about teeth whitening',
      svc('Teeth Whitening', 'AUD 299', '60 minutes'), DENTIST);
    expect(out.responseText).toMatch(/299/);
    expect(out.responseText).not.toMatch(/Service: Teeth Whitening Teeth Whitening/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('hunt1453 guards', () => {
  it('price ask unchanged', async () => {
    const kb = [rec('Red Cooling Vest', 'AUD 49.95'),
      rec('Blue Cooling Vest', 'AUD 69.95')].join('\n\n');
    const out = await ask('vest ki price?', kb);
    expect(out.responseText).toMatch(/Red Cooling Vest/);
    expect(out.responseText).toMatch(/Blue Cooling Vest/);
  });
  it('unlisted bare name invents no price or product', async () => {
    const out = await ask('spaceship', rec('Cooling Bandana', 'AUD 24.95'));
    expect(out.responseText).not.toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/Cooling Bandana —/);
  });
  it('bare name with URL keeps the order-link reply', async () => {
    const kb = '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nURL: https://example.com/products/dog-cooling-vest';
    const out = await ask('Cooling Vest', kb);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/example\.com\/products\/dog-cooling-vest/);
    expect(out.responseText).not.toMatch(/Dog Cooling Vest Dog Cooling Vest/);
  });
});
