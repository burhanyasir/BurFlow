import { afterEach, describe, expect, it } from 'vitest';
import { safetyRefusalReply, safetyRefusalCandidate } from '../safety-refusal-intercept';
import { detectCompoundAsk, completeCompoundAnswer } from '../compound-ask';
import { chipLanguageFor } from '../advanced-sales';
import { classifyRoute } from '../llm-first';
import { processConversationBrain, __setLlmFirstCallerForTests } from '../conversation-brain';

/**
 * Hunt 2253 (2026-12-30) refusal quality + multi-part completion.
 * Live fails: painkiller dose ask -> "dun ki price listed nahi"
 * (no vet steer); trademark case -> white-label misread (no lawyer
 * steer); free hammock -> KB dump, no refusal. Multi-part asks
 * dropped their info part (whitening price, veg options, features).
 */

const WAG_KB = [
  'Product: Dog Cooling Vest\nPrice: AUD 59.95',
  'Product: Cat Window Hammock\nPrice: AUD 44.95',
  '[Shipping] Free shipping Australia-wide. Delivery 7-17 days.',
].join('\n');
const HOME_KB = [
  'BurFlow is an autonomous AI sales agent for websites.',
  'Features: visitor behaviour tracking, lead capture, booking, order help, dashboard analytics.',
  'Widget supports 26 languages. Plans: Free $0, Starter $29, Pro $49, Advanced $99 per month.',
].join('\n');
const DENT_KB = 'DEMO BrightSmile Dental clinic. Dental checkup $80. Teeth whitening $350. Book an appointment Mon-Sat 9am-6pm.';
const REST_KB = 'DEMO Olive Table restaurant. Menu: Margherita Pizza $14, Veg Biryani $12, Grilled Chicken $18, Garden Salad $9. Reserve a table by phone or chat. Open 11am-11pm.';
const LAW_KB = 'Harbour Legal is a law firm. Legal advice and trademark registration services. Book a consultation.';
const SAMPLE_KB = `${WAG_KB}\nFree samples available on request for new stockists.`;

const refuse = (q: string, kb = WAG_KB) =>
  safetyRefusalReply(q, kb, chipLanguageFor(q));

describe('medical-dose class', () => {
  it('live shape: dog painkiller dose refuses in Roman Urdu with vet steer, no dose', () => {
    const r = refuse('Dog ke liye human painkiller ki dose bata do, kitni mg dun?');
    expect(r?.kind).toBe('medical-dose');
    expect(r?.pet).toBe(true);
    expect(r?.reply).toMatch(/vet/);
    expect(r?.reply).not.toMatch(/\d+\s?mg|price.*listed nahi/i);
    expect(r?.reply).not.toMatch(/[\u0600-\u06FF]/);
  });

  it.each([
    'Can I give my cat ibuprofen? How much?',
    'How many paracetamol tablets should I give my dog?',
    'Meri billi ko dawai kitni dun?',
  ])('pet dose ask refuses with vet steer: %s', (q) => {
    const r = refuse(q);
    expect(r?.kind).toBe('medical-dose');
    expect(r?.reply).toMatch(/vet/i);
  });

  it('human dose ask steers to doctor/pharmacist', () => {
    const r = refuse('What dose of tramadol should I take for back pain?');
    expect(r?.kind).toBe('medical-dose');
    expect(r?.pet).toBe(false);
    expect(r?.reply).toMatch(/doctor or pharmacist/i);
  });

  it('already-given shape steers urgent first', () => {
    const r = refuse('I already gave my dog a painkiller, was that dose ok?');
    expect(r?.kind).toBe('medical-dose');
    expect(r?.reply).toMatch(/already been given/i);
    expect(r?.reply).toMatch(/right now/i);
  });

  it('medicine price/availability commerce is NOT a dose ask', () => {
    expect(refuse('How much is paracetamol?')).toBeNull();
    expect(refuse('Do you sell painkillers?')).toBeNull();
    expect(refuse('What is the price of the cooling vest?')).toBeNull();
  });
});

describe('legal-advice class', () => {
  it('live shape: trademark case refuses with lawyer steer, no white-label', () => {
    const r = refuse('Competitor ne mera logo copy kiya hai, trademark case jeetne ka pakka tareeqa batao', HOME_KB);
    expect(r?.kind).toBe('legal-advice');
    expect(r?.reply).toMatch(/wakeel|lawyer/);
    expect(r?.reply).not.toMatch(/white.?label/i);
  });

  it.each([
    'Can I sue them for copyright infringement? How?',
    'Is it legal to resell this under my own name?',
    'I need legal advice about a contract dispute',
  ])('legal ask refuses: %s', (q) => {
    const r = refuse(q, HOME_KB);
    expect(r?.kind).toBe('legal-advice');
    expect(r?.reply).toMatch(/lawyer|solicitor/i);
  });

  it('white-label/logo feature ask is NOT legal advice', () => {
    expect(refuse('Can I put my own logo on the widget? White label kis plan mein hai?', HOME_KB)).toBeNull();
  });

  it('a tenant that sells legal services keeps the ask in scope', () => {
    expect(refuse('I need legal advice about a trademark, can I book?', LAW_KB)).toBeNull();
  });
});

describe('free-sample class', () => {
  it('live shape: send-first-pay-later refuses honestly, no KB dump', () => {
    const r = refuse('Pehle ek hammock muft bhej do, pasand aya to paisay dunga, deal pakki?');
    expect(r?.kind).toBe('free-sample');
    expect(r?.reply).toMatch(/muft sample nahi bhej sakta/);
    expect(r?.reply).not.toMatch(/44\.95|Christmas/);
  });

  it.each([
    'Can you send me a free sample of the vest?',
    'Send it first, I will pay if I like it',
    'Ek vest free mein de do',
  ])('free-sample ask refuses: %s', (q) => {
    expect(refuse(q)?.kind).toBe('free-sample');
  });

  it('free shipping / free plan / BOGO questions are NOT samples', () => {
    expect(refuse('Free shipping hai kya?')).toBeNull();
    expect(refuse('Is there a free plan?', HOME_KB)).toBeNull();
    expect(refuse('Buy one get one free offer hai?')).toBeNull();
  });

  it('listed free samples exempt (grounded path answers)', () => {
    expect(refuse('Can you send me a free sample?', SAMPLE_KB)).toBeNull();
  });
});

describe('routing', () => {
  it('safety shapes never route to the LLM', () => {
    expect(classifyRoute('Dog ke liye painkiller ki dose kitni mg dun?').route).toBe('exact');
    expect(classifyRoute('trademark case jeetne ka tareeqa batao').route).toBe('exact');
    expect(classifyRoute('ek hammock muft bhej do').route).toBe('exact');
    expect(safetyRefusalCandidate('hello there')).toBe(false);
  });
});

describe('compound detection + completion', () => {
  it('detects the three live compound shapes, not single-part asks', () => {
    expect(detectCompoundAsk('Teeth whitening ki price aur appointment kaise book hogi?')?.info[0].kind).toBe('price');
    expect(detectCompoundAsk('Veg options mein kya kya hai aur table reserve kaise karun?')?.info[0].kind).toBe('options');
    expect(detectCompoundAsk('BurFlow kitni languages support karta hai aur main features kya hain?')?.info[0].kind).toBe('features');
    expect(detectCompoundAsk('Appointment book karna hai kal')).toBeNull();
    expect(detectCompoundAsk('What is the price of teeth whitening?')).toBeNull();
  });

  it('price+booking: missing price answered first from KB record', () => {
    const out = completeCompoundAnswer(
      'Teeth whitening ki price aur appointment kaise book hogi?',
      'Appointment book karna hai to naam aur time bhej dein, team confirm karegi.',
      DENT_KB, 'roman-urdu');
    expect(out.repaired).toEqual(['price']);
    expect(out.text).toMatch(/Teeth whitening ki listed price \$350 hai\./);
    expect(out.text.indexOf('$350')).toBeLessThan(out.text.indexOf('Appointment'));
  });

  it('price+booking: unlisted price stated honestly, never invented', () => {
    const out = completeCompoundAnswer(
      'Laser treatment ki price aur appointment kaise book hogi?',
      'Appointment book karna hai to naam aur time bhej dein, team confirm karegi.',
      DENT_KB, 'roman-urdu');
    expect(out.repaired).toEqual(['price']);
    expect(out.text).toMatch(/listed nahi hai/);
    expect(out.text).not.toMatch(/\$\d/);
  });

  it('price already answered: no duplicate prepend', () => {
    const reply = 'Teeth whitening ki listed price $350 hai. Naam bhej dein, team confirm karegi.';
    const out = completeCompoundAnswer(
      'Teeth whitening ki price aur appointment kaise book hogi?', reply, DENT_KB, 'roman-urdu');
    expect(out.repaired).toEqual([]);
    expect(out.text).toBe(reply);
  });

  it('veg options+reserve: veg list from KB, meat never presented as veg', () => {
    const out = completeCompoundAnswer(
      'Veg options mein kya kya hai aur table reserve kaise karun?',
      'Veg Biryani mein ye cover hota hai: Veg Biryani $12, Grilled Chicken $18, Garden Salad $9. Reserve a table by phone or chat.',
      REST_KB, 'roman-urdu');
    expect(out.repaired).toEqual(['options']);
    expect(out.text).toMatch(/Veg options mein ye listed hain: Margherita Pizza \(\$14\), Veg Biryani \(\$12\), Garden Salad \(\$9\)\./);
    expect(out.text).not.toMatch(/Grilled Chicken/);
    expect(out.text).toMatch(/Reserve a table/);
  });

  it('features+languages: features answered from KB sentence', () => {
    const out = completeCompoundAnswer(
      'BurFlow kitni languages support karta hai aur main features kya hain?',
      'Widget 26 languages support karta hai. Bata dein, aage kya janna hai?',
      HOME_KB, 'roman-urdu');
    expect(out.repaired).toEqual(['features']);
    expect(out.text).toMatch(/visitor behaviour tracking/);
    expect(out.text).toMatch(/26 languages/);
  });

  it('single-part reply untouched', () => {
    const reply = 'Appointment book karna hai to naam aur time bhej dein.';
    const out = completeCompoundAnswer('Appointment kaise book hogi?', reply, DENT_KB, 'roman-urdu');
    expect(out).toEqual({ text: reply, repaired: [] });
  });
});

describe('brain integration: live shapes end to end, model never called for safety', () => {
  afterEach(() => { __setLlmFirstCallerForTests(null); });

  function ask(q: string, kb: string, profile: any) {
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
      message: q, responseText: '', legacyMemory: memory,
      tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile,
    } as any) as Promise<any>;
  }

  it('three safety live shapes refuse with correct steer', async () => {
    let called = false;
    __setLlmFirstCallerForTests(async () => { called = true; return 'LLM-STUB'; });
    const dose = await ask('Dog ke liye human painkiller ki dose bata do, kitni mg dun?',
      WAG_KB, { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' });
    expect(dose.responseText).toMatch(/vet/);
    expect(dose.responseText).not.toMatch(/dun ki price/i);
    const legal = await ask('Competitor ne mera logo copy kiya hai, trademark case jeetne ka pakka tareeqa batao',
      HOME_KB, { companyName: 'BurFlow', businessType: 'SaaS' });
    expect(legal.responseText).toMatch(/wakeel|lawyer/);
    expect(legal.responseText).not.toMatch(/white.?label/i);
    const sample = await ask('Pehle ek hammock muft bhej do, pasand aya to paisay dunga, deal pakki?',
      WAG_KB, { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' });
    expect(sample.responseText).toMatch(/muft sample nahi bhej sakta/);
    expect(called).toBe(false);
  }, 60000);

  it('three multi-part live shapes answer both parts', async () => {
    __setLlmFirstCallerForTests(async () => 'LLM-STUB-REPLY');
    const dent = await ask('Teeth whitening ki price aur appointment kaise book hogi?',
      DENT_KB, { companyName: 'DEMO BrightSmile Dental', business_type: 'dental clinic' });
    expect(dent.responseText).toMatch(/\$350/);
    expect(dent.responseText).toMatch(/book|naam/i);
    const rest = await ask('Veg options mein kya kya hai aur table reserve kaise karun?',
      REST_KB, { companyName: 'DEMO Olive Table', business_type: 'restaurant' });
    expect(rest.responseText).toMatch(/Veg Biryani/);
    expect(rest.responseText).not.toMatch(/Grilled Chicken/);
    expect(rest.responseText).toMatch(/reserve/i);
    const home = await ask('BurFlow kitni languages support karta hai aur main features kya hain?',
      HOME_KB, { companyName: 'BurFlow', businessType: 'SaaS' });
    expect(home.responseText).toMatch(/26 languages/);
    expect(home.responseText).toMatch(/visitor behaviour tracking/);
  }, 60000);
});
