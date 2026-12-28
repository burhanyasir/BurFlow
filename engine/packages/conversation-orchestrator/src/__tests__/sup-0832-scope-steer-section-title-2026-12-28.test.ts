import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup 0832 (2026-12-28): scope steer named a bare section
 * title. Hunt-0353/0753 residual (b): on section-headed
 * scanner KBs ("[Products] Product: Dog Cooling Vest …") an
 * unlisted service-scope ask ("Do you do dog grooming?")
 * answered honest + "Listed services here are: Products." —
 * the steer list was the bracket heading, not the tenant's
 * listed records, because scopeRecords took the [Section]
 * title before the typed Product:/Service:/Dish: line and
 * deduped every record under that heading into one
 * "Products" record. Same shape [Menu]/[Services]/
 * [Treatments]. Fix: a typed record line is the record
 * title; a bare generic section heading is never a listed
 * service/product name (heading-shape records like
 * "[Dog Cooling Vest] Price: …" keep their heading title).
 * Candidate (a) pet RU card double honest-decline probed
 * alongside; see guard below.
 */
const T: any = {
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nHand wash cold and air dry. Free shipping Australia-wide.\n[Products] Product: Lick Mat\nPrice: AUD 19.95\nWash after each use with warm soapy water.' },
  restaurant: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Dish: Butter Chicken\nPrice: AUD 24.95\nCreamy tomato curry.\n[Menu] Dish: Garlic Naan\nPrice: AUD 6.95\nBaked fresh.' },
  dentist: { profile: { companyName: 'BrightSmile', businessType: 'dentist' },
    kb: '[Services] Service: Teeth Cleaning\nPrice: AUD 120\nCheckup and clean.\n[Services] Service: Teeth Whitening\nPrice: AUD 299\nIn-chair whitening.' },
  fashion: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nMachine wash cold.\n[Products] Product: Silk Scarf\nPrice: EUR 39.95\nDry clean only.' },
  petHeading: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Dog Cooling Vest] Price: AUD 59.95. Hand wash cold and air dry. Free shipping Australia-wide.\n[Lick Mat] Price: AUD 19.95. Wash after each use.' },
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas' },
    kb: '[Features] Features: AI sales agent, visitor tracking, lead capture. Integrations: Shopify, WhatsApp.\n[Payments] We accept Visa, Mastercard and PayPal.' },
  consultant: { profile: { companyName: 'NorthPeak', businessType: 'consultant' },
    kb: '[Services] Service: Discovery Call\nPrice: AUD 0\nFree 30 minutes introductory consultation.\n[Services] Service: Tax Filing\nPrice: AUD 499\nCompany tax filing handled end to end.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'sup0832', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

const BARE = /Listed (services|features) here are: (Products|Menu|Services|Treatments|Items|Courses)\b|listed services ye hain: (Products|Menu|Services)\b/i;
const CANNED = /temporarily unavailable/i;

describe('0832 scope steer names listed records, never bare section title', () => {
  it('unlisted scope ask steers to real records EN + RU, chip-shape typed', async () => {
    const cases: [string, string, RegExp][] = [
      ['pet', 'Do you do dog grooming?', /Dog Cooling Vest/],
      ['pet', 'Kya aap dog grooming karte hain?', /Dog Cooling Vest/],
      ['restaurant', 'Do you do catering?', /Butter Chicken/],
      ['dentist', 'Do you offer laser surgery?', /Teeth Cleaning/],
      ['fashion', 'Do you do tailoring?', /Summer Dress/],
    ];
    for (const [k, q, want] of cases) {
      const text = await ask(T[k], q);
      console.log(`PROBE ${k} ${q} => ${text}`);
      expect(text, `${k}: ${q} bare title`).not.toMatch(BARE);
      expect(text, `${k}: ${q} steer record`).toMatch(want);
      expect(text, `${k}: ${q} honest`).toMatch(/not in the listed|listed nahi/i);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('candidate (a) probed: pet RU card stays honest (double decline = next candidate)', async () => {
    const text = await ask(T.pet, 'Card se payment kar sakte hain?');
    console.log(`PROBE pet RU card => ${text}`);
    expect(text).toMatch(/listed nahi/i);
    expect(text).not.toMatch(BARE);
    expect(text).not.toMatch(CANNED);
  }, 90000);

  it('several typed records under one section heading all steer', async () => {
    const t = { profile: T.pet.profile,
      kb: '[Products]\nProduct: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide.\nProduct: Lick Mat\nPrice: AUD 19.95\nWash after each use.' };
    const text = await ask(t, 'Do you do dog grooming?');
    console.log(`PROBE one-block => ${text}`);
    expect(text).toMatch(/Dog Cooling Vest/);
    expect(text).toMatch(/Lick Mat/);
    expect(text).not.toMatch(BARE);
  }, 90000);
});

describe('0832 guards: heading-shape, features, listed scope unchanged', () => {
  it('heading-shape records and SaaS features steer unchanged', async () => {
    const heading = await ask(T.petHeading, 'Do you do dog grooming?');
    console.log(`PROBE heading => ${heading}`);
    expect(heading).toMatch(/Dog Cooling Vest/);
    expect(heading).not.toMatch(BARE);
    const tax = await ask(T.saas, 'Do you do tax filing?');
    console.log(`PROBE saas tax => ${tax}`);
    expect(tax).toMatch(/Listed features here are: AI sales agent/);
    expect(tax).not.toMatch(CANNED);
  }, 90000);

  it('listed scope still confirms the record, no steer dump', async () => {
    const listed = await ask(T.consultant, 'Do you do tax filing?');
    console.log(`PROBE consultant listed => ${listed}`);
    expect(listed).toMatch(/Tax Filing/);
    expect(listed).not.toMatch(/not in the listed|listed nahi/i);
    expect(listed).not.toMatch(BARE);
    const first = await ask(T.consultant, 'Is the first meeting free or paid?');
    console.log(`PROBE first meeting => ${first}`);
    expect(first).toMatch(/Discovery Call/);
    expect(first).toMatch(/free/i);
  }, 90000);
});
