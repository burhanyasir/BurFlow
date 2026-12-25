import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Facet2353 (live PR #229 94b8158 probe 22:53 PKT 2026-12-25):
// compound facet asks — each facet answered from its own typed
// record or facet-named honest not-listed, never wrong-facet
// chunk, never silent drop, never repeat.
// Verified seeded demo KBs (demo-stores/tenants-create-probe):
// ELEC has NO laptop/RAM (only Laptop Stand), warranty 2-year
// listed. DENT has NO braces; 30-min chunk is Dental Checkup
// examination. CONS Marketing Audit US$499, delivered in 7 days.

const ELEC = [
  '[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. Consumer electronics, prices in US dollars, shipping within the United States.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Black | Price: USD 89.99 | Availability: In stock',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 149.99\nVariant: Black | Price: USD 149.99 | Availability: In stock',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 49.99\nVariant: Default | Price: USD 49.99 | Availability: In stock',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 79.99\nVariant: Default | Price: USD 79.99 | Availability: In stock',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99 | Availability: In stock\nVariant: 3-Pack | Price: USD 29.99 | Availability: In stock',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99\nVariant: Default | Price: USD 39.99 | Availability: In stock',
  '[Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 119.99\nVariant: Default | Price: USD 119.99 | Availability: In stock',
  '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.',
].join('\n\n');

const DENT = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: In-chair whitening, one session.',
  '[White Filling] Service: White Filling\nPrice: GBP 120.00\nDetails: Tooth-coloured composite filling, price per tooth.',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450.00\nDetails: Single-root tooth, may need two visits.',
  '[Implant Consultation] Service: Implant Consultation\nPrice: GBP 75.00\nDetails: Assessment and treatment plan for dental implants.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time.',
  '[Emergency guidance] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot.',
].join('\n\n');

const CONS = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Operations Review] Service: Operations Review\nPrice: USD 899.00\nDetails: Two week review of business operations and processes with recommendations.',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200.00\nDetails: Four consultation hours per month plus email support, billed monthly.',
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.',
].join('\n\n');

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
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
  console.log(`F2353 "${message}" =>`, out.responseText);
  return out.responseText as string;
}

describe('facet2353 defect1: spec facet beside warranty, spec unlisted', () => {
  it('exact live RU: warranty 2-year + RAM facet named honest, never RAM price', async () => {
    const a = await ask('laptop mein RAM kitni hai aur warranty kitni milti hai?', ELEC, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toMatch(/2-year|2 saal/i);
    expect(a).toMatch(/ram/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).not.toMatch(/ram[^.]*price/i);
    expect(a).not.toMatch(/\b(8|16|32)\s*gb/i);
  });
  it('unseen EN: RAM + warranty', async () => {
    const a = await ask('How much RAM does the laptop have and what warranty do you offer?', ELEC, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toMatch(/2-year|2 saal/i);
    expect(a).toMatch(/ram/i);
    expect(a).toMatch(/not listed|listed nahi/i);
    expect(a).not.toMatch(/ram[^.]*price/i);
  });
  it('unseen RU neighbour spec: keyboard switch type + price (price listed, spec honest)', async () => {
    const a = await ask('mechanical keyboard mein switch konsa hai aur price kitni hai?', ELEC, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toContain('119.99');
    expect(a).toMatch(/switch/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('guard listed spec binds: laptop with 16GB RAM record + warranty', async () => {
    const kb = ELEC + '\n\n[Pro Laptop] Product: Pro Laptop\nPrice: USD 999.99\nDetails: 16GB RAM, 512GB SSD storage.';
    const a = await ask('laptop mein RAM kitni hai aur warranty kitni milti hai?', kb, 'DEMO VoltEdge Test Electronics Store', 'electronics');
    expect(a).toMatch(/16\s*gb/i);
    expect(a).toMatch(/2-year|2 saal/i);
    expect(a).not.toMatch(/ram[^.]*listed nahi/i);
  });
});

describe('facet2353 defect2: absent service price+duration, no wrong-facet chunk', () => {
  it('exact live RU braces: price honest + duration honest, no examination 30-min, no repeat', async () => {
    const a = await ask('braces lagwane ka kharcha kitna hai aur kitna time lagta hai?', DENT, 'DEMO BrightPath Test Dental Clinic', 'dental clinic');
    expect(a).toMatch(/braces/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).toMatch(/time|duration|waqt/i);
    expect(a).not.toMatch(/30 minutes|examination|x-ray/i);
    expect((a.match(/price yahan listed nahi/gi) || []).length).toBeLessThanOrEqual(1);
  });
  it('unseen EN braces cost + how long', async () => {
    const a = await ask('How much do braces cost and how long does the treatment take?', DENT, 'DEMO BrightPath Test Dental Clinic', 'dental clinic');
    expect(a).toMatch(/braces/i);
    expect(a).toMatch(/not listed|listed nahi/i);
    expect(a).not.toMatch(/30 minutes|examination|x-ray/i);
  });
  it('unseen RU absent neighbour: veneers price+time', async () => {
    const a = await ask('veneers ka kharcha kitna hai aur kitna time lagta hai?', DENT, 'DEMO BrightPath Test Dental Clinic', 'dental clinic');
    expect(a).toMatch(/veneer/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).not.toMatch(/30 minutes|45 minutes|examination/i);
  });
  it('guard listed duration binds own record: cleaning price + time = 65 + 45', async () => {
    const a = await ask('teeth cleaning ka kharcha kitna hai aur kitna time lagta hai?', DENT, 'DEMO BrightPath Test Dental Clinic', 'dental clinic');
    expect(a).toContain('65');
    expect(a).toMatch(/45/);
    expect(a).not.toMatch(/30 minutes/i);
  });
  it('guard listed checkup price + time = 45 + 30 own chunk allowed', async () => {
    const a = await ask('dental checkup ka kharcha kitna hai aur kitna time lagta hai?', DENT, 'DEMO BrightPath Test Dental Clinic', 'dental clinic');
    expect(a).toContain('45');
    expect(a).toMatch(/30/);
  });
});

describe('facet2353 defect3: days facet beside fees, listed days never dropped', () => {
  it('exact live RU audit: fees 499 + 7 din', async () => {
    const a = await ask('business audit karwane mein kitne din lagte hain aur fees kitni hai?', CONS, 'DEMO NorthPeak Test Consulting', 'consultant');
    expect(a).toContain('499');
    expect(a).toMatch(/7\s*(din|days)/i);
  });
  it('unseen EN audit days + fees', async () => {
    const a = await ask('How many days does the marketing audit take and what are the fees?', CONS, 'DEMO NorthPeak Test Consulting', 'consultant');
    expect(a).toContain('499');
    expect(a).toMatch(/7\s*(days|din)/i);
  });
  it('unseen RU neighbour: operations review time + fees = two week + 899', async () => {
    const a = await ask('operations review mein kitna time lagta hai aur fees kitni hai?', CONS, 'DEMO NorthPeak Test Consulting', 'consultant');
    expect(a).toContain('899');
    expect(a).toMatch(/two week|2\s*(hafte|weeks)/i);
  });
  it('guard strategy consultation duration + price = one hour + 150', async () => {
    const a = await ask('strategy consultation kitni dair ki hoti hai aur fees kitni hai?', CONS, 'DEMO NorthPeak Test Consulting', 'consultant');
    expect(a).toContain('150');
    expect(a).toMatch(/one hour|1\s*(ghanta|hour)/i);
  });
  it('unseen RU fees-first order: audit fees pehle, din baad mein', async () => {
    const a = await ask('audit ki fees kitni hai aur report kitne din mein milti hai?', CONS, 'DEMO NorthPeak Test Consulting', 'consultant');
    expect(a).toContain('499');
    expect(a).toMatch(/7\s*(din|days)/i);
  });
});
