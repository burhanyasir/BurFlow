import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1353b (13:53 PKT 2026-12-26 live probe+visual, PR #231
 * 1ba1560, base 56a65bbf): HOME+WAG only.
 *  #1 annual billing: correct yearly table ($278/$470/$950,
 *     annual save 20% on homepage) then closing line denied
 *     it ("annual billing is not in the listed details, cannot
 *     promise"). Listed annual terms must confirm consistently
 *     — percent-save record and/or yearly-price list — never
 *     deny what was just listed; no annual record stays honest.
 *  #2 compound facet drops: Pro-vs-Advanced documents facet
 *     dropped (team landed); visual RU Advanced price+conv+
 *     team dropped team; visual cancel+refund dropped refund
 *     (probe shape addressed it honestly). Every asked facet
 *     answered from listed records or honest not-listed.
 *  #8 WAG wrong-size exchange: postage-who-pays + process
 *     facets dropped, lead sibling-bound harness name at vest
 *     price. Exchange facets compose from the listed policy
 *     (window, who pays return postage, replacement terms),
 *     no sibling name/price bind.
 * Class-generic any tenant, no BurFlow/WagBreeze hardcoding.
 */
const HOME_BASE = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Free features: 100 conversations / mo, 5 documents, 1 knowledge base, 1 team member. Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
].join('\n\n');
// Homepage shape A: percent-save record only, no $ yearly list.
const HOME_PCT = `${HOME_BASE}\n\n[Billing] Annual billing: save 20% when you pay for a year upfront instead of monthly.`;
// Homepage shape B: yearly price list, save percent in heading.
const HOME_TABLE = `${HOME_BASE}\n\n[Billing] Annual billing (save 20%): Starter $278, Pro $470, Advanced $950 per year.`;
// Generic other SaaS, different names/prices/percent.
const PILOT_KB = [
  '[ChatPilot] ChatPilot — AI support agent for online stores.',
  '[Pricing] ChatPilot pricing: Basic $19/month (2,000 conversations/month), Growth $39/month (8,000 conversations/month), and Scale $79/month (30,000 conversations/month). Billed monthly, cancel anytime.',
  '[Plan features] Basic features: 2,000 conversations / mo, 20 documents, 3 knowledge bases, 2 team members. Growth features: 8,000 conversations / mo, 100 documents, 10 knowledge bases, 10 team members. Scale features: 30,000 conversations / mo, 500 documents, 40 knowledge bases, 40 team members.',
  '[Billing] Pay annually and save 10% compared with monthly billing.',
].join('\n\n');
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns policy] Wrong-size exchange within 30 days of delivery, customer pays return postage and the replacement is sent free. If your item arrives faulty or damaged, send a photo and we will offer a refund or replacement.',
].join('\n\n');
// Generic store: different window, seller-pays postage.
const SHOE_KB = [
  '[TrailShoes] TrailShoes — running shoes. Free shipping nationwide.',
  '[Trail Runner Shoe] Product: Trail Runner Shoe\nPrice: AUD 129.95\nVariant: US 10 | Price: AUD 129.95 | Availability: In stock',
  '[Trail Runner Pro Shoe] Product: Trail Runner Pro Shoe\nPrice: AUD 189.95\nVariant: US 10 | Price: AUD 189.95 | Availability: In stock',
  '[Returns policy] Wrong-size exchange within 14 days of delivery, we cover return postage and the replacement ships free. Faulty items get a refund or replacement with photo proof.',
].join('\n\n');
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const PILOT: any = { companyName: 'ChatPilot', businessType: 'saas', industry: 'SaaS' };
const WAG: any = { companyName: 'WagBreeze Australia', businessType: 'ecommerce', industry: 'Pet supplies' };
const SHOE: any = { companyName: 'TrailShoes', businessType: 'ecommerce', industry: 'Footwear' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const ANNUAL_DENIAL = /annual[^.]{0,60}(not listed|not in the listed|cannot promise|can't promise|won't invent|listed nahi)|listed nahi[^.]{0,40}annual/i;

describe('brain1353b #1 annual billing listed terms confirm consistently', () => {
  it('exact probe annual EN, percent-save record: yearly table + 20%, no denial tail', async () => {
    const out = await ask('Do you offer annual billing, and is there a discount if I pay for a year upfront instead of monthly?', HOME_PCT, HOME);
    console.log('A1 =>', out.responseText);
    expect(out.responseText).toMatch(/20\s?%/);
    expect(out.responseText).toMatch(/\$?278/);
    expect(out.responseText).toMatch(/\$?470/);
    expect(out.responseText).toMatch(/\$?950/);
    expect(out.responseText).not.toMatch(ANNUAL_DENIAL);
  });
  it('variant annual EN, yearly-price list record: $278/$470/$950, no denial tail', async () => {
    const out = await ask('Do you offer annual billing, and is there a discount if I pay for a year upfront instead of monthly?', HOME_TABLE, HOME);
    console.log('A2 =>', out.responseText);
    expect(out.responseText).toMatch(/\$?278/);
    expect(out.responseText).toMatch(/\$?470/);
    expect(out.responseText).toMatch(/\$?950/);
    expect(out.responseText).not.toMatch(ANNUAL_DENIAL);
  });
  it('variant RU annual discount all plans: yearly figures, no denial', async () => {
    const out = await ask('annual billing par discount milta hai kya, saal ka kitna parega har plan ka?', HOME_PCT, HOME);
    console.log('A3 =>', out.responseText);
    expect(out.responseText).toMatch(/20\s?%/);
    expect(out.responseText).toMatch(/278/);
    expect(out.responseText).toMatch(/950/);
    expect(out.responseText).not.toMatch(ANNUAL_DENIAL);
  });
  it('variant named Pro annual only: $470 yearly, no denial', async () => {
    const out = await ask('Pro plan annual billing par saal ka kitna parega, discount kitna milega?', HOME_PCT, HOME);
    console.log('A4 =>', out.responseText);
    expect(out.responseText).toMatch(/470/);
    expect(out.responseText).not.toMatch(ANNUAL_DENIAL);
  });
  it('variant generic SaaS save 10%: yearly computed from listed percent, no denial', async () => {
    const out = await ask('Do you offer annual billing, and is there a discount if I pay for a year upfront instead of monthly?', PILOT_KB, PILOT);
    console.log('A5 =>', out.responseText);
    expect(out.responseText).toMatch(/10\s?%/);
    expect(out.responseText).toMatch(/205|421|853/);
    expect(out.responseText).not.toMatch(ANNUAL_DENIAL);
  });
  it('guard no annual record (generic tenant): honest not-listed, no invented yearly table', async () => {
    const kb = PILOT_KB.split('\n\n').filter((s) => !s.startsWith('[Billing]')).join('\n\n');
    const out = await ask('Do you offer annual billing, and is there a discount if I pay for a year upfront instead of monthly?', kb, PILOT);
    console.log('A6 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$278|\$470|\$950/);
  });
});

describe('brain1353b #2 compound facet completion', () => {
  it('exact probe Pro vs Advanced documents+team EN: 200/1,000 docs and 20/50 team', async () => {
    const out = await ask('What is the difference between the Pro and Advanced plans in documents and team members?', HOME_PCT, HOME);
    console.log('F1 =>', out.responseText);
    expect(out.responseText).toMatch(/document/i);
    expect(out.responseText).toMatch(/\b200\b/);
    expect(out.responseText).toMatch(/1,?000/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/\b20\b/);
    expect(out.responseText).toMatch(/\b50\b/);
  });
  it('variant EN Starter vs Pro documents+KB: 50/200 docs and 5/20 KB', async () => {
    const out = await ask('What is the difference between the Starter and Pro plans in documents and knowledge bases?', HOME_PCT, HOME);
    console.log('F2 =>', out.responseText);
    expect(out.responseText).toMatch(/document/i);
    expect(out.responseText).toMatch(/\b50\b/);
    expect(out.responseText).toMatch(/\b200\b/);
    expect(out.responseText).toMatch(/knowledge base/i);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(out.responseText).toMatch(/\b20\b/);
  });
  it('visual RU Advanced price+conversations+team: $99, 25,000 and team 50', async () => {
    const out = await ask('Advanced plan ki price kya hai, conversations kitni milti hain aur team members kitne hote hain?', HOME_PCT, HOME);
    console.log('F3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$99/);
    expect(out.responseText).toMatch(/25,?000/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/\b50\b/);
  });
  it('variant RU Pro conversations+documents+team: 10,000 / 200 / 20', async () => {
    const out = await ask('Pro plan mein conversations kitni, documents kitne aur team members kitne milte hain?', HOME_PCT, HOME);
    console.log('F4 =>', out.responseText);
    expect(out.responseText).toMatch(/10,?000/);
    expect(out.responseText).toMatch(/document/i);
    expect(out.responseText).toMatch(/\b200\b/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/\b20\b/);
  });
  it('visual cancel+refund EN short: cancel yes AND refund facet addressed', async () => {
    const out = await ask('Can I cancel anytime, and do you offer refunds?', HOME_PCT, HOME);
    console.log('F5 =>', out.responseText);
    expect(out.responseText).toMatch(/cancel/i);
    expect(out.responseText).toMatch(/refund/i);
  });
  it('exact probe cancel+refund EN long: both facets, refund honest not-listed', async () => {
    const out = await ask('If I subscribe and it does not work for my business, can I cancel anytime and do you offer refunds?', HOME_PCT, HOME);
    console.log('F6 =>', out.responseText);
    expect(out.responseText).toMatch(/cancel/i);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).toMatch(/refund[^.]{0,80}(not listed|cannot promise|confirm)|not listed[^.]{0,80}refund/i);
  });
  it('variant cancel+refund with listed refund policy: refund terms quoted', async () => {
    const kb = `${HOME_BASE}\n\n[Refund policy] Refunds are available within 14 days of purchase — contact support for a full refund.`;
    const out = await ask('Can I cancel anytime, and do you offer refunds?', kb, HOME);
    console.log('F7 =>', out.responseText);
    expect(out.responseText).toMatch(/cancel/i);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).toMatch(/14 days/);
  });
  it('variant RU cancel+refund: both facets addressed', async () => {
    const out = await ask('cancel kabhi bhi kar sakta hun kya aur refund milta hai kya?', HOME_PCT, HOME);
    console.log('F8 =>', out.responseText);
    expect(out.responseText).toMatch(/cancel/i);
    expect(out.responseText).toMatch(/refund/i);
  });
});

describe('brain1353b #8 wrong-size exchange facets, no sibling bind', () => {
  it('exact probe exchange RU: 30 din, postage customer, replacement free, no harness bind', async () => {
    const out = await ask('agar vest ka size ghalat aa jaye to exchange ka process kya hai, kitne din mein kar sakta hun aur postage kon dega?', WAG_KB, WAG);
    console.log('E1 =>', out.responseText);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/customer|aap ko|khud/i);
    expect(out.responseText).toMatch(/replacement/i);
    expect(out.responseText).not.toMatch(/Harness[^.]{0,60}59\.95/);
  });
  it('variant exchange EN: window, who pays postage, replacement', async () => {
    const out = await ask('If the vest size is wrong, how does the exchange process work, how many days do I have and who pays postage?', WAG_KB, WAG);
    console.log('E2 =>', out.responseText);
    expect(out.responseText).toMatch(/30 days/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/customer pays/i);
    expect(out.responseText).toMatch(/replacement/i);
    expect(out.responseText).not.toMatch(/Harness[^.]{0,60}59\.95/);
  });
  it('variant generic store seller-pays: 14 days, we cover postage (not hardcoded customer)', async () => {
    const out = await ask('If the shoe size is wrong, how does the exchange process work, how many days do I have and who pays postage?', SHOE_KB, SHOE);
    console.log('E3 =>', out.responseText);
    expect(out.responseText).toMatch(/14 days/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/we cover|seller|free return|cover return/i);
    expect(out.responseText).not.toMatch(/customer pays/i);
  });
  it('variant split-sentence policy: window, postage and replacement all compose', async () => {
    const kb = WAG_KB.replace(
      '[Returns policy] Wrong-size exchange within 30 days of delivery, customer pays return postage and the replacement is sent free. If your item arrives faulty or damaged, send a photo and we will offer a refund or replacement.',
      '[Returns policy] Wrong-size exchange is available within 30 days of delivery. Return postage is at the customer cost — the customer pays return postage. The replacement is sent free of charge. Faulty or damaged items get a refund or replacement with photo proof.');
    const out = await ask('agar vest ka size ghalat aa jaye to exchange ka process kya hai, kitne din mein kar sakta hun aur postage kon dega?', kb, WAG);
    console.log('E5 =>', out.responseText);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/customer/i);
    expect(out.responseText).toMatch(/replacement/i);
    expect(out.responseText).not.toMatch(/Harness[^.]{0,60}59\.95/);
  });
  it('guard exchange policy absent: honest not-listed, no invented 30 days', async () => {
    const kb = WAG_KB.split('\n\n').filter((s) => !s.startsWith('[Returns')).join('\n\n');
    const out = await ask('agar vest ka size ghalat aa jaye to exchange ka process kya hai, kitne din mein kar sakta hun aur postage kon dega?', kb, WAG);
    console.log('E4 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/30 days|30 din/);
  });
});
