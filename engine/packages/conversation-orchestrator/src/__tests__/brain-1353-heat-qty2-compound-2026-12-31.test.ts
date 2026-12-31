import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { parseRequestedQuantity, temperatureLimitAskOf } from '../advanced-sales';

/**
 * Brain1353 (13:53 PKT 2026-12-31 live-probe defects, classes):
 * (1) Heat/temperature-limit ask ("vest kitni garmi tak kaam
 *     karega, 40 degree…") bound the 2-pack at a wrong price
 *     with garbled facet lines / effectiveness-proof garble;
 *     the degree numeral also parsed as quantity 40.
 * (2) Qty-2 same product in different sizes bound the 2-pack
 *     then refused total/link ("different siz, where is not
 *     listed… cannot give a combined total") or totalled
 *     2-pack + single for three units, plus a blocking
 *     pet-weight question.
 * (3) Compound facets dropped: restaurant kids-menu beside
 *     parking, fashion fabric beside dry-clean — each half
 *     must be answered from its own listed line or honestly
 *     declined by name, in either order.
 */
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars. Free shipping Australia-wide.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cooling Mat] Product: Cooling Mat\nPrice: AUD 39.95\nVariant: XL | Price: AUD 39.95',
].join('\n\n');
const WAG_HEAT_LISTED = WAG.replace(
  'URL: https://wagbreeze.store/products/dog-cooling-vest',
  'Details: Tested to help dogs stay cool in temperatures up to 35 degrees Celsius.\nURL: https://wagbreeze.store/products/dog-cooling-vest');
const WAG_PACK_FIRST = [
  '[Edit 2-pack value Dog Cooling Vest] Edit 2-pack value Dog Cooling Vest A$99.95 — two vests, better value.',
  '[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze.store/products/dog-cooling-vest',
].join('\n\n');
const WAG_NO_URL = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S | Price: AUD 59.95\nVariant: M | Price: AUD 59.95',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: Default | Price: AUD 99.95',
].join('\n\n');
const REST = [
  '[DEMO Bella Italia Test Restaurant] Italian restaurant in London, prices in pounds sterling.',
  '[Menu] Product: Margherita Pizza\nPrice: GBP 12.95\nVariant: Default | Price: GBP 12.95',
  '[Parking] Free parking is available behind the restaurant for guests.',
].join('\n\n');
const REST_KIDS = `${REST}\n\n[Kids menu] A kids menu is available with smaller portions for children under 12.`;
const FASH = [
  '[DEMO StyleHub Test Fashion Store] Fashion store, prices in US dollars.',
  '[Silk Dress] Product: Silk Dress\nPrice: USD 129.99\nVariant: M | Price: USD 129.99 | Availability: In stock',
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: USD 49.99\nVariant: M | Price: USD 49.99\nDetails: Made from 100% cotton fabric.',
  '[Care] Dry clean only for delicate items. Returns within 30 days.',
].join('\n\n');
const FASH_FABRIC = FASH.replace(
  'Variant: M | Price: USD 129.99 | Availability: In stock',
  'Variant: M | Price: USD 129.99 | Availability: In stock\nDetails: Made from 100% mulberry silk fabric.');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const REST_P = { companyName: 'DEMO Bella Italia Test Restaurant', businessType: 'restaurant' };
const FASH_P = { companyName: 'DEMO StyleHub Test Fashion Store', businessType: 'fashion' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain1353 heat/temperature-limit facet binds single, honest, no price dump', () => {
  it.each([
    'cooling vest kitni garmi tak kaam karega, 40 degree mein bhi chalega kya?',
    'vest kitni garmi tak kaam karega, 40 degree tak theek hai kya?',
  ])('RU exact live shape: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('HEAT RU =>', o.responseText);
    expect(o.responseText).toMatch(/temperature\/garmi ki had/i);
    expect(o.responseText).toMatch(/listed nahi hai/i);
    expect(o.responseText).toMatch(/vet/i);
    expect(o.responseText).not.toMatch(/49\.98|99\.95|59\.95|1999/);
    expect(o.responseText).not.toMatch(/effective hai is ka proof|mazbooti|kitne arse/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('EN heat limit', async () => {
    const o = await ask('how hot can it be for the cooling vest to work, up to 40 degrees?', WAG, WAG_P);
    console.log('HEAT EN =>', o.responseText);
    expect(o.responseText).toMatch(/temperature\/heat limit/i);
    expect(o.responseText).toMatch(/not listed/i);
    expect(o.responseText).toMatch(/vet/i);
    expect(o.responseText).not.toMatch(/59\.95|99\.95|1999/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed temperature line quotes, still no price', async () => {
    const o = await ask('cooling vest kitni garmi tak kaam karega, 40 degree mein bhi chalega kya?', WAG_HEAT_LISTED, WAG_P);
    console.log('HEAT LISTED =>', o.responseText);
    expect(o.responseText).toContain('35 degrees');
    expect(o.responseText).not.toMatch(/59\.95|99\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('heat + price asked: single price only, never pack/per-unit', async () => {
    const o = await ask('vest kitni garmi tak kaam karega aur price kya hai?', WAG, WAG_P);
    console.log('HEAT+PRICE =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).not.toMatch(/49\.98|99\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('degree numeral is never a purchase quantity', () => {
    expect(parseRequestedQuantity('vest 40 degree mein chalega kya')).toBeNull();
    expect(parseRequestedQuantity('2 vest 40 degree mein chalenge, total batao')).toBe(2);
    expect(temperatureLimitAskOf('kal temperature kitna hoga')).toBe(false);
  });
  it('guard: genuine efficacy proof ask still binds efficacy', async () => {
    const o = await ask('cooling vest kitna effective hai, koi proof hai kya?', WAG, WAG_P);
    console.log('EFFICACY GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/proof|effective/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain1353 qty-2 different sizes: total + link stated, size noted not blocking', () => {
  it.each([
    'mujhe 2 cooling vest chahiye alag alag sizes mein, total aur buy link batao',
    '2 cooling vest alag sizes mein lene hain, total kitna hoga aur buy link do',
    'mujhe 2 cooling vest chahiye, ek S size ek M size, total kitna hoga aur buy link do',
  ])('RU different sizes: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('QTY2 RU =>', o.responseText);
    expect(o.responseText).toContain('A$119.90');
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toMatch(/alag sizes|size choice/i);
    expect(o.responseText).not.toMatch(/159\.90|pet ka weight|total nahi|combined total/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'I want 2 cooling vests in different sizes, total and buy link please',
    'I need two cooling vests in different sizes, one small one medium, total and buy link',
    '2 cooling vests, different sizes please, what is the total and where do I buy?',
  ])('EN different sizes: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('QTY2 EN =>', o.responseText);
    expect(o.responseText).toContain('A$119.90');
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).not.toMatch(/different siz,|small medium is not listed|cannot give a combined total/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('pack-first KB: same honest total + link', async () => {
    const o = await ask('2 cooling vest alag alag sizes mein chahiye, total aur buy link batao', WAG_PACK_FIRST, WAG_P);
    console.log('QTY2 PACK-FIRST =>', o.responseText);
    expect(o.responseText).toContain('A$119.90');
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).not.toMatch(/159\.90/);
  });
  it('no listed URL: total stated + honest no-link', async () => {
    const o = await ask('2 cooling vest alag sizes mein chahiye, total aur buy link batao', WAG_NO_URL, WAG_P);
    console.log('QTY2 NO-URL =>', o.responseText);
    expect(o.responseText).toContain('A$119.90');
    expect(o.responseText).toMatch(/link yahan listed nahi/i);
    expect(o.responseText).not.toMatch(/https?:\/\//);
  });
  it('guard: qty-2 with no size split still prices the cheaper pack', async () => {
    const o = await ask('mujhe 2 cooling vest khareedna hai, total aur buy link batao', WAG, WAG_P);
    console.log('QTY2 GUARD =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
  });
  it('guard: pack size-mixing composition ask stays honest, not a total', async () => {
    const o = await ask('vest 2 pack mein dono size alag alag le sakte hain?', WAG, WAG_P);
    console.log('PACK MIX GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/mixed pack|alag size/i);
    expect(o.responseText).not.toContain('119.90');
  });
});

describe('brain1353 compound facets: both halves answered or honestly declined', () => {
  it('restaurant kids-menu unlisted + parking listed', async () => {
    const o = await ask('bachon ke liye kids menu hai kya aur parking available hai kya?', REST, REST_P);
    console.log('REST KIDS UNLISTED =>', o.responseText);
    expect(o.responseText).toMatch(/kids menu yahan listed nahi/i);
    expect(o.responseText).toMatch(/free parking/i);
    expect(o.responseText).not.toMatch(/options ki tafseel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant kids-menu listed + parking, EN and reversed order', async () => {
    const en = await ask('do you have a kids menu and is parking available?', REST_KIDS, REST_P);
    console.log('REST EN =>', en.responseText);
    expect(en.responseText).toMatch(/kids menu is available/i);
    expect(en.responseText).toMatch(/free parking/i);
    const rev = await ask('parking hai kya aur bachon ka menu bhi hai kya?', REST_KIDS, REST_P);
    console.log('REST REV =>', rev.responseText);
    expect(rev.responseText).toMatch(/free parking/i);
    expect(rev.responseText).toMatch(/kids menu is available/i);
  });
  it('fashion fabric listed + dry-clean listed', async () => {
    const o = await ask('silk dress ka fabric kya hai aur dry clean karna parega kya?', FASH_FABRIC, FASH_P);
    console.log('FASH LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/mulberry silk/i);
    expect(o.responseText).toMatch(/dry clean only/i);
    expect(o.responseText).not.toMatch(/material aur skin safety yahan listed nahi|dry clean ki tafseel yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fashion fabric unlisted (sibling cotton never binds) + dry-clean listed', async () => {
    const o = await ask('silk dress ka fabric kya hai aur dry clean karna parega kya?', FASH, FASH_P);
    console.log('FASH UNLISTED =>', o.responseText);
    expect(o.responseText).toMatch(/fabric\/material ki tafseel yahan listed nahi|material.*listed nahi/i);
    expect(o.responseText).toMatch(/dry clean only/i);
    expect(o.responseText).not.toMatch(/100% cotton/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fashion EN fabric + dry cleaning, and kapre wording without origin garble', async () => {
    const en = await ask('what fabric is the silk dress and does it need dry cleaning?', FASH_FABRIC, FASH_P);
    console.log('FASH EN =>', en.responseText);
    expect(en.responseText).toMatch(/mulberry silk/i);
    expect(en.responseText).toMatch(/dry clean only/i);
    const ru = await ask('dress kis kapre ki bani hai, dry clean chalega kya?', FASH_FABRIC, FASH_P);
    console.log('FASH KAPRE =>', ru.responseText);
    expect(ru.responseText).toMatch(/mulberry silk|fabric\/material/i);
    expect(ru.responseText).toMatch(/dry clean/i);
    expect(ru.responseText).not.toMatch(/kis country|origin/i);
  });
});
