import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 17:53 PKT 2026-12-31 live-probe defects (classes):
 * (1) Agent-training misparse: "agent ko apni PDF/documents
 *     se train kar sakta hoon, website update ho to agent
 *     khud refresh ho jata hai kya?" answered as team
 *     training / AI training data, both halves dropped.
 *     Knowledge-training + knowledge-refresh are typed
 *     facets, quoted or declined by name; team-training
 *     sentence stripped beside an agent-training ask.
 * (2) Size-chart dropped: chest 55cm which-size answered
 *     only between-sizes decline + wrong-size exchange
 *     policy dump. Size-by-measurement quotes the listed
 *     chart + between guidance, else declines by name
 *     asking the measurement; exchange policy stripped
 *     beside a which-size ask (genuine exchange keeps it).
 * (3) Sedation dropped beside child first-checkup age
 *     (base queue: anxious-dog/muzzle framing). Sedation/
 *     anxiety answered/declined by name beside the age
 *     half; listed first-checkup age replaces a false age
 *     decline.
 * (4) Assembly false decline + catalogue dump beside the
 *     listed GBP 49 assembly quote, old-sofa removal half
 *     dropped. Old-item removal/disposal is its own facet.
 * (5) Stray prices beside declines: private-dining
 *     capacity+deposit declines + "Listed price €12.50";
 *     price-match decline + Laptop Stand US$39.99 +
 *     shipping USD 6.99 + duration garble, claim window
 *     dropped. Price-match is a policy facet (never a
 *     named-item price ask); capacity/deposit declines
 *     carry no item price; unasked shipping charge and
 *     duration-echo garble never ship beside them.
 */
const HOME = [
  '[BurFlow] Autonomous AI sales agent.',
  '[Features] Features: website scanning, knowledge base, analytics dashboard.',
  '[Pro Plan] Service: Pro Plan\nPrice: USD 49.00',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Knowledge training] Train the agent on your own PDFs and documents by uploading them to the knowledge base. The agent re-scans your website automatically when pages change, so answers stay up to date.`;
const SAAS = HOME.replace(/BurFlow/g, 'Acme SaaS');
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S | Price: AUD 59.95\nVariant: M | Price: AUD 59.95\nVariant: L | Price: AUD 59.95',
  '[Refund policy] Refund policy — Wrong-size exchange: if you ordered the wrong size, you can request an exchange within 30 days of delivery.',
].join('\n\n');
const WAG_CHART = `${WAG}\n\n[Size chart] Size chart: S chest 35-45cm, M chest 45-60cm, L chest 60-75cm. If between sizes, choose the larger size.`;
const DENT = [
  '[DEMO BrightSmile Test Dentist] Dental clinic.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Examination and x-ray.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Sedation] Sedation is available for anxious patients; ask the team about IV sedation. Children can have their first checkup from age 3.`;
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 649.00',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
].join('\n\n');
const FURN_REMOVAL = `${FURN}\n\n[Old furniture removal] Old sofa removal and disposal is available for GBP 39 when we deliver your new sofa.`;
const REST = [
  '[DEMO Bella Test Restaurant] Restaurant.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50',
  '[Private dining] Private dining room available for events.',
].join('\n\n');
const ELEC = [
  '[DEMO SoundHub Test Electronics] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899.99\nDetails: 16GB RAM.',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99',
  '[Shipping] Shipping charge USD 6.99 — free on orders over USD 100.',
].join('\n\n');
const ELEC_MATCH_LISTED = `${ELEC}\n\n[Price match] Price match is available within 14 days of purchase with proof of the lower price.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const SAAS_P = { companyName: 'Acme SaaS', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const DENT_P = { companyName: 'DEMO BrightSmile Test Dentist', businessType: 'dentist' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const REST_P = { companyName: 'DEMO Bella Test Restaurant', businessType: 'restaurant' };
const ELEC_P = { companyName: 'DEMO SoundHub Test Electronics', businessType: 'electronics' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;

describe('brain1753 (1) knowledge training + refresh, never team training', () => {
  it('exact live shape: both halves named, no team-training sense', async () => {
    const o = await ask('kya main agent ko apni PDF aur documents se train kar sakta hoon, aur website update ho to agent khud refresh ho jata hai kya?', HOME, HOME_P);
    console.log('TRAINING =>', o.responseText);
    expect(o.responseText).toMatch(/knowledge training/i);
    expect(o.responseText).toMatch(/refresh|rescan/i);
    expect(o.responseText).not.toMatch(/team training/i);
    expect(o.responseText).not.toMatch(/data retention/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'can I train the agent on my own PDFs and documents, and does it refresh itself when my website updates?',
    'agent ko apne documents par train karna hai, aur site change ho to knowledge auto-update ho jati hai kya?',
  ])('unseen neighbour, both halves, no team training: %s', async (msg) => {
    const o = await ask(msg, SAAS, SAAS_P);
    console.log('TRAINING NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/knowledge training/i);
    expect(o.responseText).toMatch(/knowledge refresh|refresh/i);
    expect(o.responseText).not.toMatch(/team training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed train-on-docs + auto re-scan quoted', async () => {
    const o = await ask('kya main agent ko apni PDF aur documents se train kar sakta hoon, aur website update ho to agent khud refresh ho jata hai kya?', HOME_LISTED, HOME_P);
    console.log('TRAINING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/train the agent on your own PDFs/i);
    expect(o.responseText).toMatch(/re-scans your website automatically/i);
    expect(o.responseText).not.toMatch(/team training/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: team-training sentence stripped, halves named', () => {
    const reply = 'Team training ke baray mein ye listed hai: Use it for documentation, content migration, AI training data, or publishing to Markdown-based platforms like GitHub, Notion, or Obsidian.';
    const out = completeCompoundAnswer(
      'kya main agent ko apni PDF aur documents se train kar sakta hoon, aur website update ho to agent khud refresh ho jata hai kya?',
      reply, SAAS, 'roman-urdu');
    console.log('TRAINING REPAIR =>', out.text);
    expect(out.text).toMatch(/knowledge training/i);
    expect(out.text).toMatch(/knowledge refresh/i);
    expect(out.text).not.toMatch(/team training/i);
  });
});

describe('brain1753 (2) size-by-measurement, no exchange dump', () => {
  it('exact live shape: size declined by name asking measurement, no exchange policy', async () => {
    const o = await ask('mere dog ka chest 55cm hai, vest ka konsa size loon aur agar do sizes ke beech hoon tu bara loon ya chota?', WAG, WAG_P);
    console.log('SIZE =>', o.responseText);
    expect(o.responseText).toMatch(/size-by-measurement/i);
    expect(o.responseText).toMatch(/measurement/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/wrong-size exchange|exchange within 30 days/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'my dog\'s chest is 55cm, which size vest should I choose and if between sizes should I go larger or smaller?',
    'vest ka size chest measurement se kaise select karun, do sizes ke beech hoon tu konsa loon?',
  ])('unseen neighbour, size named, no exchange dump: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('SIZE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/size-by-measurement|size chart/i);
    expect(o.responseText).not.toMatch(/wrong-size exchange/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed size chart + between guidance quoted', async () => {
    const o = await ask('mere dog ka chest 55cm hai, vest ka konsa size loon aur agar do sizes ke beech hoon tu bara loon ya chota?', WAG_CHART, WAG_P);
    console.log('SIZE CHART =>', o.responseText);
    expect(o.responseText).toMatch(/45-60cm/);
    expect(o.responseText).toMatch(/between sizes, choose the larger/i);
    expect(o.responseText).not.toMatch(/wrong-size exchange/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine wrong-size exchange ask keeps exchange policy', async () => {
    const o = await ask('galat size order ho gaya hai, wrong size exchange ho jayega kya aur kitne din mein?', WAG, WAG_P);
    console.log('EXCHANGE GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: exchange dump stripped, size named once', () => {
    const reply = 'Do sizes ke beech mein hon to konsa size behtar rahega, is ki specific hidayat yahan listed nahi hai, is liye main andaze se size recommend nahi karunga. Jo listed hai woh ye hai: Refund policy — WagBreeze Australia Refund policy Wrong-size exchange If you ordered the wrong size, you can request an exchange within 30 days of delivery. Dog ki chest measurement bhej dein, team size confirm kar degi.';
    const out = completeCompoundAnswer(
      'mere dog ka chest 55cm hai, vest ka konsa size loon aur agar do sizes ke beech hoon tu bara loon ya chota?',
      reply, WAG, 'roman-urdu');
    console.log('SIZE REPAIR =>', out.text);
    expect(out.text).toMatch(/size-by-measurement/i);
    expect(out.text).not.toMatch(/wrong-size exchange/i);
    expect(out.text.match(/bhej dein/g)).toHaveLength(1);
  });
});

describe('brain1753 (3) sedation/anxiety beside child age', () => {
  it('exact live shape: sedation named beside age decline, no dog/muzzle', async () => {
    const o = await ask('mujhe dental treatment se anxiety hoti hai, kya sedation available hai aur bachon ka first checkup kis age se hota hai?', DENT, DENT_P);
    console.log('SEDATION =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).toMatch(/age|umar/i);
    expect(o.responseText).not.toMatch(/muzzle|aggressive dog/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'I get anxious about dental treatment, is sedation available and from what age can children have their first checkup?',
    'treatment se ghabrahat hoti hai, sedation mil sakti hai kya aur bachay ka pehla checkup kis umar se hota hai?',
  ])('unseen neighbour, both halves, no dog framing: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('SEDATION NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).not.toMatch(/muzzle|aggressive dog/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed sedation + first-checkup age quoted', async () => {
    const o = await ask('mujhe dental treatment se anxiety hoti hai, kya sedation available hai aur bachon ka first checkup kis age se hota hai?', DENT_LISTED, DENT_P);
    console.log('SEDATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/sedation is available/i);
    expect(o.responseText).toMatch(/first checkup from age 3/i);
    expect(o.responseText).not.toMatch(/muzzle|aggressive dog/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: age-only decline completed with sedation', () => {
    const out = completeCompoundAnswer(
      'mujhe dental treatment se anxiety hoti hai, kya sedation available hai aur bachon ka first checkup kis age se hota hai?',
      'Umar (age suitability) ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      DENT, 'roman-urdu');
    console.log('SEDATION REPAIR =>', out.text);
    expect(out.text).toMatch(/sedation/i);
    expect(out.text).toMatch(/age|umar/i);
  });
});

describe('brain1753 (4) assembly quote + old-item removal, no false decline/dump', () => {
  it('exact live shape: assembly GBP 49 quoted, removal declined by name', async () => {
    const o = await ask('kya aap furniture ki assembly bhi kar dete hain, aur purana sofa uthane ki service hai kya?', FURN, FURN_P);
    console.log('ASSEMBLY+REMOVAL =>', o.responseText);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).toMatch(/old-item removal/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/assembly[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'do you assemble the furniture, and can you take away my old sofa?',
    'sofa ki assembly aap karenge kya, aur purana sofa dispose karne ki service hai?',
  ])('unseen neighbour, both halves, no dump: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('REMOVAL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/old-item removal|removal\/disposal/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed removal GBP 39 quoted beside assembly', async () => {
    const o = await ask('kya aap furniture ki assembly bhi kar dete hain, aur purana sofa uthane ki service hai kya?', FURN_REMOVAL, FURN_P);
    console.log('REMOVAL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).toMatch(/removal and disposal is available for GBP 39/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: false decline + dump stripped, removal named', () => {
    const reply = 'Assembly ki tafseel yahan listed hai: Optional assembly service costs GBP 49 per item, booked at checkout. furniture assembly yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Oak Dining Table, Walnut Dining Table, Table Lamp, Floor Lamp, Fabric Sofa. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.';
    const out = completeCompoundAnswer(
      'kya aap furniture ki assembly bhi kar dete hain, aur purana sofa uthane ki service hai kya?',
      reply, FURN, 'roman-urdu');
    console.log('ASSEMBLY REPAIR =>', out.text);
    expect(out.text).toMatch(/49/);
    expect(out.text).toMatch(/old-item removal/i);
    expect(out.text).not.toMatch(/assembly[^.]*listed nahi/i);
    expect(out.text).not.toMatch(DUMP);
  });
});

describe('brain1753 (5) no stray price/shipping/duration beside declines', () => {
  it('exact private-dining shape: capacity+deposit declines, no item price, no water capacity', async () => {
    const o = await ask('private dining ke liye kitne logon ki capacity hai, aur booking ke liye deposit kitna dena hota hai?', REST, REST_P);
    console.log('PRIVATE DINING =>', o.responseText);
    expect(o.responseText).toMatch(/capacity/i);
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(/12\.50/);
    expect(o.responseText).not.toMatch(/kitna paani/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('exact price-match shape: match+claim window declined, no sibling price/shipping/duration', async () => {
    const o = await ask('agar yehi laptop kahin aur sasta mil jaye tu kya aap price match karte hain, aur kitne din ke andar claim karna hota hai?', ELEC, ELEC_P);
    console.log('PRICE MATCH =>', o.responseText);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/claim window/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/39\.99|899\.99|6\.99/);
    expect(o.responseText).not.toMatch(/duration/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'if I find this laptop cheaper elsewhere will you price match it, and within how many days must I claim?',
    'price match hota hai kya, claim kitne din ke andar karna parega?',
  ])('unseen neighbour, window named, no stray amounts: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('PRICE MATCH NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/claim/i);
    expect(o.responseText).not.toMatch(/39\.99|899\.99|6\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed price-match policy with window quoted, no sibling price', async () => {
    const o = await ask('agar yehi laptop kahin aur sasta mil jaye tu kya aap price match karte hain, aur kitne din ke andar claim karna hota hai?', ELEC_MATCH_LISTED, ELEC_P);
    console.log('PRICE MATCH LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/price match is available within 14 days/i);
    expect(o.responseText).not.toMatch(/39\.99|6\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: named-item price beside deposit ask keeps its price', async () => {
    const o = await ask('margherita pizza ki price kitni hai aur private dining booking ke liye deposit kitna dena hota hai?', REST, REST_P);
    console.log('PRICE+DEPOSIT GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/12\.50/);
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live private-dining reply repaired: stray €12.50 stripped', () => {
    const reply = 'Bari group booking (kitne log tak, birthday/function) ki capacity yahan listed nahi hai, is liye main group booking confirm nahi kar sakta. Apni date aur logon ki tadaad bhej dein, team confirm kar degi. Booking deposit / book karne ke liye upfront payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price €12.50 hai. Team se confirm kar dein — main team se connect kar dunga.';
    const out = completeCompoundAnswer(
      'private dining ke liye kitne logon ki capacity hai, aur booking ke liye deposit kitna dena hota hai?',
      reply, REST, 'roman-urdu');
    console.log('PRIVATE DINING REPAIR =>', out.text);
    expect(out.text).toMatch(/capacity/i);
    expect(out.text).toMatch(/deposit/i);
    expect(out.text).not.toMatch(/12\.50/);
  });
  it('live price-match reply repaired: sibling price, shipping, duration garble stripped', () => {
    const reply = 'Price match yahan listed nahi hai, is liye main dusri jagah ki price match karne ka wada nahi kar sakta. Laptop Stand ki listed price US$39.99 hai. Shipping charge USD 6.99 hai — USD 100 se zyada ke orders par shipping free hai. Team se confirm kar dein — main team se connect kar dunga. Laptop Stand ki duration (kitna time lagta hai) yahan listed nahi hai, is liye main andaza nahi lagaunga.';
    const out = completeCompoundAnswer(
      'agar yehi laptop kahin aur sasta mil jaye tu kya aap price match karte hain, aur kitne din ke andar claim karna hota hai?',
      reply, ELEC, 'roman-urdu');
    console.log('PRICE MATCH REPAIR =>', out.text);
    expect(out.text).toMatch(/price match/i);
    expect(out.text).toMatch(/claim window/i);
    expect(out.text).not.toMatch(/39\.99|6\.99|duration/i);
  });
});
