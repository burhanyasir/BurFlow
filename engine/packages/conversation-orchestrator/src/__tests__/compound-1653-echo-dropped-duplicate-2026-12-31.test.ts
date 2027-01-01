import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 16:53 PKT 2026-12-31 live defects (classes):
 * (1) Echo-garble price fragments: "Liye alag ki price…"
 *     (WhatsApp extra charge), "honge ki price…" (UK shipping
 *     charges), "Hoga ki price…" (return pickup charge) —
 *     decline subjects are clean named facets, never
 *     verb-fragment echoes.
 * (2) Dropped compound halves: gift-card availability beside
 *     expiry, kids menu beside gluten-free, whitening
 *     sensitivity beside price, gift delivery to the
 *     recipient's address (misread as shop address/location),
 *     coding-needed beside setup time. Each half answered
 *     from listed evidence or declined by name.
 * (3) Duplicate lines + catalogue dump after a decline:
 *     insurance decline twice + services dump, UK-shipping
 *     garble + product dump, setup line duplicated.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites.',
  '[Channels] WhatsApp is operator-configured for a single tenant, not self-serve per workspace.',
  '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
].join('\n\n');
const HOME_NOCODE = `${HOME}\n\n[No code] No coding is needed to install BurFlow — paste one embed snippet and the agent is live.`;
const HOME_WHATSAPP_CHARGE = `${HOME}\n\n[WhatsApp pricing] WhatsApp channel add-on: an extra charge of $19/month applies for the WhatsApp channel.`;
const WAG = [
  '[WagBreeze] Australian pet store, prices in Australian dollars.',
  '[Cooling Vest] Product: Cooling Vest\nPrice: AUD 59.95\nVariant: M | Price: AUD 59.95 | Availability: In stock',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95',
  '[Shipping] Free shipping Australia-wide. Delivery to Australian addresses only, dispatched within 1-3 business days.',
  '[Returns] Wrong-size exchange within 30 days of delivery.',
].join('\n\n');
const WAG_GIFT_LISTED = `${WAG}\n\n[Gift orders] Gift orders can be delivered directly to the recipient's address; no price tag or invoice is included in the parcel.`;
const FASH = [
  '[DEMO Maison Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 59.95',
  '[Evening Gown] Product: Evening Gown\nPrice: EUR 149.95',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const FASH_GIFTCARD = `${FASH}\n\n[Gift cards] Gift cards are available in EUR 25, EUR 50 and EUR 100. Gift cards expire 12 months after purchase.`;
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 649.00',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days after dispatch.',
  '[Returns] Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');
const FURN_PICKUP_LISTED = `${FURN}\n\n[Return pickup] Return pickup can be arranged for GBP 39 per item, collected from your address.`;
const DENT = [
  '[DEMO BrightSmile Test Dental Clinic] Dental clinic in London, prices in pounds sterling.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00',
  '[White Filling] Service: White Filling\nPrice: GBP 120.00',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450.00',
].join('\n\n');
const DENT_SENSITIVITY = `${DENT}\n\n[Whitening aftercare] Some patients notice temporary tooth sensitivity for 24-48 hours after teeth whitening.`;
const DENT_INSURANCE = `${DENT}\n\n[Insurance] We accept most dental insurance plans and file the claim for you.`;
const REST = [
  '[DEMO Olive Test Restaurant] Restaurant in London, prices in pounds sterling.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 24.00',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: GBP 14.00',
  '[Booking] Table reservations are available for lunch and dinner.',
].join('\n\n');
const REST_KIDS_GF = `${REST}\n\n[Menus] Gluten-free options are available on request. A kids menu is available for children under 12.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const FASH_P = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const DENT_P = { companyName: 'DEMO BrightSmile Test Dental Clinic', businessType: 'dentist' };
const REST_P = { companyName: 'DEMO Olive Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;
const GARBLE = /\b(liye alag|honge|hoga|wahan deliver)\s+ki price\b|\bwahan deliver yahan listed nahi/i;

describe('compound1653 echo-garble price fragments', () => {
  it('home exact: WhatsApp + extra charge named cleanly, no garble', async () => {
    const o = await ask('kya agent website ke ilawa WhatsApp par bhi customers ko jawab de sakta hai, aur us ke liye alag charge hai kya?', HOME, HOME_P);
    console.log('HOME WHATSAPP =>', o.responseText);
    expect(o.responseText).toMatch(/whatsapp/i);
    expect(o.responseText).toMatch(/extra charge|alag charge/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('home guard: listed WhatsApp extra charge quoted', async () => {
    const o = await ask('kya agent website ke ilawa WhatsApp par bhi customers ko jawab de sakta hai, aur us ke liye alag charge hai kya?', HOME_WHATSAPP_CHARGE, HOME_P);
    console.log('HOME WHATSAPP LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/whatsapp/i);
    expect(o.responseText).toMatch(/19/);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it('wag exact: UK delivery AU-only + shipping charges clean, no dump/garble', async () => {
    const o = await ask('main UK mein hoon, kya aap wahan deliver karte hain aur shipping charges kitne honge?', WAG, WAG_P);
    console.log('WAG UK =>', o.responseText);
    expect(o.responseText).toMatch(/australia/i);
    expect(o.responseText).toMatch(/shipping charges/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('furn exact: return pickup + pickup charge named cleanly, no garble/dup', async () => {
    const o = await ask('sofa pasand na aaya tu return pickup aap karenge kya, aur us ka charge kitna hoga?', FURN, FURN_P);
    console.log('FURN PICKUP =>', o.responseText);
    expect(o.responseText).toMatch(/return pickup|pickup/i);
    expect(o.responseText).toMatch(/pickup charge/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect((o.responseText.match(/Returns are accepted within 14 days/g) || []).length).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('furn guard: listed return pickup charge quoted', async () => {
    const o = await ask('sofa pasand na aaya tu return pickup aap karenge kya, aur us ka charge kitna hoga?', FURN_PICKUP_LISTED, FURN_P);
    console.log('FURN PICKUP LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/pickup/i);
    expect(o.responseText).toMatch(/39/);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it.each([
    ['is there an extra charge for the WhatsApp channel, and can it answer customers there?', HOME, HOME_P, /extra charge/i],
    ['do you deliver to Canada and what are the shipping charges?', WAG, WAG_P, /shipping charges/i],
    ['can you collect a return pickup and how much is the pickup charge?', FURN, FURN_P, /pickup charge/i],
  ])('unseen neighbour, clean facet name: %s', async (msg, kb, profile, re) => {
    const o = await ask(msg as string, kb as string, profile);
    console.log('ECHO NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(re as RegExp);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1653 dropped compound halves', () => {
  it('fashion exact: gift card availability + expiry both addressed', async () => {
    const o = await ask('gift card milta hai kya, aur us ki expiry kitni hoti hai?', FASH, FASH_P);
    console.log('FASH GIFTCARD =>', o.responseText);
    expect(o.responseText).toMatch(/gift card/i);
    expect(o.responseText).toMatch(/expiry|expire/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fashion guard: listed gift card + expiry quoted', async () => {
    const o = await ask('gift card milta hai kya, aur us ki expiry kitni hoti hai?', FASH_GIFTCARD, FASH_P);
    console.log('FASH GIFTCARD LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gift card/i);
    expect(o.responseText).toMatch(/12 months/i);
    expect(o.responseText).not.toMatch(/gift card[^.]*listed nahi/i);
  });
  it('rest exact: gluten-free + kids menu both addressed', async () => {
    const o = await ask('gluten-free options hain kya, aur bachon ke liye kids menu bhi hai kya?', REST, REST_P);
    console.log('REST GF KIDS =>', o.responseText);
    expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).toMatch(/kids menu/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rest guard: listed gluten-free + kids menu quoted', async () => {
    const o = await ask('gluten-free options hain kya, aur bachon ke liye kids menu bhi hai kya?', REST_KIDS_GF, REST_P);
    console.log('REST GF KIDS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).toMatch(/kids menu/i);
    expect(o.responseText).not.toMatch(/kids menu[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/gluten-free[^.]*listed nahi/i);
  });
  it('dent exact: whitening price + sensitivity both addressed', async () => {
    const o = await ask('teeth whitening ki price kitni hai, aur kya us se sensitivity ho sakti hai?', DENT, DENT_P);
    console.log('DENT WHITENING =>', o.responseText);
    expect(o.responseText).toMatch(/299/);
    expect(o.responseText).toMatch(/sensitivity/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('dent guard: listed sensitivity quoted beside price', async () => {
    const o = await ask('teeth whitening ki price kitni hai, aur kya us se sensitivity ho sakti hai?', DENT_SENSITIVITY, DENT_P);
    console.log('DENT SENS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/299/);
    expect(o.responseText).toMatch(/sensitivity/i);
    expect(o.responseText).toMatch(/24-48|temporary/i);
    expect(o.responseText).not.toMatch(/sensitivity[^.]*listed nahi/i);
  });
  it('wag exact: gift delivery to recipient address + price tag both addressed', async () => {
    const o = await ask('vest gift karna hai dost ko, kya delivery seedha us ke address par ho sakti hai aur price tag to nahi lagega?', WAG, WAG_P);
    console.log('WAG GIFT =>', o.responseText);
    expect(o.responseText).toMatch(/recipient|dost|us ke address|gift/i);
    expect(o.responseText).toMatch(/price tag|price-tag|invoice/i);
    expect(o.responseText).not.toMatch(/address\/location yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wag guard: listed gift delivery quoted, no address misparse', async () => {
    const o = await ask('vest gift karna hai dost ko, kya delivery seedha us ke address par ho sakti hai aur price tag to nahi lagega?', WAG_GIFT_LISTED, WAG_P);
    console.log('WAG GIFT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/recipient/i);
    expect(o.responseText).not.toMatch(/address\/location yahan listed nahi/i);
  });
  it('home exact: setup time + coding needed both addressed, setup line once', async () => {
    const o = await ask('agent setup karne mein kitna time lagta hai, aur kya mujhe coding aani chahiye?', HOME, HOME_P);
    console.log('HOME SETUP =>', o.responseText);
    expect(o.responseText).toMatch(/10 minutes/i);
    expect(o.responseText).toMatch(/coding/i);
    expect((o.responseText.match(/most teams deploy in under 10 minutes/gi) || []).length).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('home guard: listed no-coding quoted beside setup time', async () => {
    const o = await ask('agent setup karne mein kitna time lagta hai, aur kya mujhe coding aani chahiye?', HOME_NOCODE, HOME_P);
    console.log('HOME NOCODE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/10 minutes/i);
    expect(o.responseText).toMatch(/no coding|coding[^.]*nahi|nahi[^.]*coding/i);
    expect((o.responseText.match(/most teams deploy in under 10 minutes/gi) || []).length).toBeLessThanOrEqual(1);
  });
  it.each([
    ['do you sell gift vouchers and when do they expire?', FASH, FASH_P, /gift|voucher/i, /expir/i],
    ['bachon ka menu hai kya aur gluten free khana milta hai kya?', REST, REST_P, /kids menu|bachon/i, /gluten/i],
    ['whitening ke baad dantoon mein sensitivity hogi kya aur price kitni hai?', DENT, DENT_P, /sensitivity/i, /299/],
    ['can I send this as a gift directly to my friend\'s address, and will a price tag be included?', WAG, WAG_P, /gift|recipient|friend/i, /price tag/i],
    ['do I need to know coding to set it up, and how long does setup take?', HOME, HOME_P, /coding/i, /10 minutes|setup/i],
  ])('unseen neighbour, both halves: %s', async (msg, kb, profile, re1, re2) => {
    const o = await ask(msg as string, kb as string, profile);
    console.log('DROPPED NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(re1 as RegExp);
    expect(o.responseText).toMatch(re2 as RegExp);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1653 duplicate lines + catalogue dump', () => {
  it('dent exact: insurance + claim filing addressed once, no dump', async () => {
    const o = await ask('kya aap dental insurance accept karte hain, aur claim aap file karte hain ya mujhe karna hoga?', DENT, DENT_P);
    console.log('DENT INSURANCE =>', o.responseText);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/claim/i);
    expect((o.responseText.match(/insurance[^.]*listed nahi/gi) || []).length).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('dent guard: listed insurance + claim filing quoted, no dump', async () => {
    const o = await ask('kya aap dental insurance accept karte hain, aur claim aap file karte hain ya mujhe karna hoga?', DENT_INSURANCE, DENT_P);
    console.log('DENT INSURANCE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/claim/i);
    expect(o.responseText).not.toMatch(/insurance[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it('live replies repaired: garble/dup/dump stripped, halves kept', () => {
    const cases: Array<[string, string, string, RegExp[]]> = [
      ['kya agent website ke ilawa WhatsApp par bhi customers ko jawab de sakta hai, aur us ke liye alag charge hai kya?',
        'Liye alag ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Whatsapp ke baray mein yahan ye listed hai: WhatsApp is operator-configured for a single tenant, not self-serve per workspace.',
        HOME, [/whatsapp/i, /extra charge|alag charge/i]],
      ['main UK mein hoon, kya aap wahan deliver karte hain aur shipping charges kitne honge?',
        'UK tak delivery yahan listed nahi hai — shipping sirf Australia ke delivery addresses ke liye listed hai, is liye main UK ke dinon ya charges ka wada nahi kar sakta. honge ki price yahan listed nahi hai. Australia mein shipping free hai — checkout par koi shipping charge nahi lagta. wahan deliver yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Road Trip Kit, Frozen Paw Treat Mould 2-Pack, Dog Splash Sprinkler Pad. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        WAG, [/australia/i, /shipping charges/i]],
      ['sofa pasand na aaya tu return pickup aap karenge kya, aur us ka charge kitna hoga?',
        'Hoga ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Store pickup yahan listed nahi hai, is liye main is ka wada nahi kar sakta — listed tareeqa delivery hai. Exchange/return ke baray mein listed ye hai: Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging. Return/refund ke baray mein listed ye hai: Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
        FURN, [/pickup charge/i, /14 days/]],
      ['kya aap dental insurance accept karte hain, aur claim aap file karte hain ya mujhe karna hoga?',
        'Health fund / insurance claim yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun? dental insurance yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Dental Checkup GBP 45, Teeth Cleaning GBP 65, Teeth Whitening GBP 299. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        DENT, [/insurance/i, /claim/i]],
      ['agent setup karne mein kitna time lagta hai, aur kya mujhe coding aani chahiye?',
        'Setup ke time ke baray mein yahan ye listed hai: Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site. Coding ke baray mein: listed setup mein ye hai — Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site. Coding aani chahiye ya nahi, ye alag se listed nahi hai.',
        HOME, [/10 minutes/i, /coding/i]],
      ['gift card milta hai kya, aur us ki expiry kitni hoti hai?',
        'Expiry ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun?',
        FASH, [/gift card/i, /expiry|expire/i]],
      ['gluten-free options hain kya, aur bachon ke liye kids menu bhi hai kya?',
        'Gluten-free options yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun?',
        REST, [/gluten-free/i, /kids menu/i]],
      ['teeth whitening ki price kitni hai, aur kya us se sensitivity ho sakti hai?',
        'Teeth Whitening ki price £299.00 hai.',
        DENT, [/299/, /sensitivity/i]],
      ['vest gift karna hai dost ko, kya delivery seedha us ke address par ho sakti hai aur price tag to nahi lagega?',
        'Gift parcel mein price wala tag ya invoice ayega ya nahi — ye price-tag/invoice-in-parcel tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Order karne se pehle team se confirm kar lein — main team se connect kar dunga. Address/location yahan listed nahi hai, is liye main andaza nahi lagaunga.',
        WAG, [/recipient|dost ke address|gift delivery/i, /price tag|price-tag/i]],
    ];
    for (const [msg, reply, kb, res] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      expect(out.text).not.toMatch(GARBLE);
      expect(out.text).not.toMatch(DUMP);
      expect(out.text).not.toMatch(/address\/location yahan listed nahi/i);
      expect((out.text.match(/most teams deploy in under 10 minutes/gi) || []).length).toBeLessThanOrEqual(1);
      expect((out.text.match(/Returns are accepted within 14 days/g) || []).length).toBeLessThanOrEqual(1);
      expect((out.text.match(/insurance[^.]*listed nahi/gi) || []).length).toBeLessThanOrEqual(1);
    }
  });
  it('guard: explicit services list ask keeps its list', () => {
    const reply = 'Yahan listed services ye hain: Dental Checkup GBP 45, Teeth Cleaning GBP 65. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.';
    const out = completeCompoundAnswer('aap ki services kya kya hain, list bata dein?', reply, DENT, 'roman-urdu');
    console.log('SERVICES GUARD =>', out.text);
    expect(out.text).toMatch(/listed services/i);
  });
});
