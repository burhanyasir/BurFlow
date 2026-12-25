import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { sizeChartReply } from '../advanced-sales';

// LeakDump 2353 (live PR #229 94b8158, probe 2026-12-25 22:53 PKT):
// 1. FASH "blazer ka size chart hai aapke paas?" -> sizes M + honest
//    no-chart, BUT appended pet-sizing steer ("Pet ka weight (kg)
//    aur chest measure bata dein") on a fashion tenant.
//    Cross-vertical leak: pet steer must gate on capability.pet.
// 2. ELEC "wireless headphones ki battery kitni dair chalti hai?"
//    -> raw KB dump (6 products + shipping policy verbatim) +
//    price append, battery honest only at the end. Own-record
//    binding split on blank lines only, so a single-newline
//    retrieval chunk made the whole catalogue one "own record"
//    and a sibling's USB word matched the power quote.
// Fix the classes: vertical-gated steer, headed-record binding,
// quotable-sentence guard (no record furniture, length cap).

// Live retrieval shape: headed records joined by SINGLE newlines.
const ELEC = [
  '[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Black | Price: USD 89.99 | Availability: In stock',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 149.99\nVariant: Black | Price: USD 149.99 | Availability: In stock',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 49.99\nVariant: Red | Price: USD 49.99 | Availability: In stock',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99 | Availability: In stock',
  '[Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 119.99\nVariant: Default | Price: USD 119.99 | Availability: In stock',
  '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n');

// Same catalogue, but the named record DOES list battery substance.
const ELEC_BATTERY = ELEC.replace(
  'Variant: Black | Price: USD 89.99 | Availability: In stock',
  'Variant: Black | Price: USD 89.99 | Availability: In stock\nDetails: Battery life is 30 hours per charge, USB-C charging.');

const FASH = [
  '[DEMO Modehaus Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.',
  '[Wool Blazer] Product: Wool Blazer\nPrice: EUR 129.95\nVariant: M | Price: EUR 129.95 | Availability: In stock\nVariant: L | Price: EUR 129.95 | Availability: In stock',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: M | Price: EUR 79.95 | Availability: In stock',
  '[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days.',
].join('\n');

const FASH_CHART = `${FASH}\n[Size chart] Size chart: M chest 102 cm, L chest 108 cm.`;

const WAG = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: A$59.95\nVariant: XS / Single | Price: A$59.95\nVariant: S / Single | Price: A$59.95\nVariant: M / Single | Price: A$59.95\nVariant: L / Single | Price: A$59.95\nVariant: XL / Single | Price: A$59.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: A$94.95\nVariant: Default | Price: A$94.95\nDetails: Runs on a 220-240V AU plug, 4.2L tank.',
  '[Shipping policy] Free shipping Australia-wide. Dispatch 1-3 business days, delivery 7-17 days.',
].join('\n');

function provider(kb: string): any {
  // Live shape: relevant retrieval returns headed records joined by
  // single newlines starting at a product record; the business dump
  // is blank-line separated. Chain knowledge concatenates both.
  const records = kb.split('\n[').map((r, i) => (i ? `[${r}` : r));
  const relevant = records.slice(1).join('\n');
  const dump = records.join('\n\n');
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => relevant,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, company: string, businessType = 'E-commerce') {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb),
    businessProfile: { companyName: company, businessType, domain: 'example.com' },
  } as any);
  console.log(`LD2353 "${message}" =>`, out.responseText);
  return out.responseText as string;
}

const DUMP = /Product:|Variant:|Availability:|\[Shipping policy\]|\[Warranty policy\]/;
const PET_STEER = /\bpet\b|kutte|billi/i;

describe('leakdump2353 defect1: pet-sizing steer never leaks off pet tenants', () => {
  it('live FASH RU: blazer size chart -> sizes + honest, NO pet steer', async () => {
    const a = await ask('blazer ka size chart hai aapke paas?', FASH, 'Modehaus');
    expect(a).toMatch(/\bM\b/);
    expect(a).not.toMatch(PET_STEER);
  });
  it('unseen EN: "Do you have a size chart for the denim jacket?" -> no pet', async () => {
    const a = await ask('Do you have a size chart for the denim jacket?', FASH, 'Modehaus');
    expect(a).not.toMatch(PET_STEER);
    expect(a).not.toMatch(/weight \(kg\)/i);
    expect(a).toMatch(/size/i);
  });
  it('unseen RU: "jacket ki sizing guide bhej dein" -> no pet steer', async () => {
    const a = await ask('jacket ki sizing guide bhej dein', FASH, 'Modehaus');
    expect(a).not.toMatch(PET_STEER);
  });
  it('fashion with published chart rows quotes rows, still no pet', async () => {
    const a = await ask('blazer ka size chart dikhao', FASH_CHART, 'Modehaus');
    expect(a).toContain('102 cm');
    expect(a).not.toMatch(PET_STEER);
  });
  it('direct: sizeChartReply non-pet capability has no pet steer', () => {
    const out = sizeChartReply('blazer size chart', { ordering: true, vertical: 'ecommerce' } as any, FASH, 'roman-urdu');
    expect(out).toBeTruthy();
    expect(out).not.toMatch(PET_STEER);
  });
  it('neighbour WAG: vest size chart KEEPS pet weight/chest steer', async () => {
    const a = await ask('vest ka size chart bhejo', WAG, 'WagBreeze Australia');
    expect(a).toMatch(/pet ka weight/i);
  });
  it('neighbour FASH size list: "What sizes does the blazer come in?" no pet', async () => {
    const a = await ask('What sizes does the blazer come in?', FASH, 'Modehaus');
    expect(a).toMatch(/\bM\b/);
    expect(a).not.toMatch(PET_STEER);
  });
});

describe('leakdump2353 defect2: spec ask never dumps the catalogue', () => {
  it('live ELEC RU: headphones battery -> honest, no dump, no siblings', async () => {
    const a = await ask('wireless headphones ki battery kitni dair chalti hai?', ELEC, 'VoltEdge');
    expect(a).not.toMatch(DUMP);
    expect(a).not.toMatch(/Bluetooth Speaker|USB-C Cable|Mechanical Keyboard|Noise-Cancelling/);
    expect(a).toMatch(/battery/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('unseen EN: "How long does the battery last on the wireless headphones?"', async () => {
    const a = await ask('How long does the battery last on the wireless headphones?', ELEC, 'VoltEdge');
    expect(a).not.toMatch(DUMP);
    expect(a).not.toMatch(/Bluetooth Speaker|USB-C Cable|Mechanical Keyboard/);
    expect(a).toMatch(/battery/i);
    expect(a).toMatch(/not listed|listed nahi/i);
  });
  it('unseen RU watt: "bluetooth speaker kitne watt ka hai?" no dump', async () => {
    const a = await ask('bluetooth speaker kitne watt ka hai?', ELEC, 'VoltEdge');
    expect(a).not.toMatch(DUMP);
    expect(a).not.toMatch(/Wireless Headphones|Mechanical Keyboard/);
    expect(a).toMatch(/watt|power/i);
  });
  it('unseen plug: "mechanical keyboard ka plug konsa hai?" no dump', async () => {
    const a = await ask('mechanical keyboard ka plug konsa hai?', ELEC, 'VoltEdge');
    expect(a).not.toMatch(DUMP);
    expect(a).not.toMatch(/Wireless Headphones|Bluetooth Speaker/);
  });
  it('listed battery neighbour: own-record 30 hours quoted clean, no dump', async () => {
    const a = await ask('wireless headphones ki battery kitni dair chalti hai?', ELEC_BATTERY, 'VoltEdge');
    expect(a).toContain('30 hours');
    expect(a).not.toMatch(DUMP);
    expect(a).not.toMatch(/Bluetooth Speaker|Mechanical Keyboard/);
  });
  it('rating neighbour same class: no catalogue dump', async () => {
    const a = await ask('wireless headphones ki rating kitne stars hai?', ELEC, 'VoltEdge');
    expect(a).not.toMatch(DUMP);
    expect(a).not.toMatch(/Bluetooth Speaker|USB-C Cable/);
    expect(a).toMatch(/rating|stars/i);
  });
  it('colour own-record: speaker red never claimed for headphones', async () => {
    const a = await ask('wireless headphones red colour mein milega?', ELEC, 'VoltEdge');
    expect(a).not.toMatch(DUMP);
    expect(a).toMatch(/red/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).not.toMatch(/red un mein listed hai|red is among/i);
  });
  it('WAG neighbour: fountain bijli quotes own plug line, no sibling dump', async () => {
    const a = await ask('cat fountain ki bijli kitni lagti hai, plug konsa hai?', WAG, 'WagBreeze Australia');
    expect(a).toMatch(/220-240V|AU plug/i);
    expect(a).not.toMatch(DUMP);
    expect(a).not.toMatch(/Dog Cooling Vest/);
  });
});
