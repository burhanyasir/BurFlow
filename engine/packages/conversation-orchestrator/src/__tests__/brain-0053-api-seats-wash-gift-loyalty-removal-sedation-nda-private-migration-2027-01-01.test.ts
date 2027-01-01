import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain 00:53 PKT 2027-01-01 live defects (classes):
 * (1) HOME API/webhook+CRM: webhook + CRM halves dropped,
 *     "limit ki price" garble tail.
 * (2) HOME team seats: only "total seats including owner"
 *     chunk, no seat count/decline naming seats.
 * (3) WAG wash-care: dry-time half dropped, "Shop the
 *     Cooling Vest" name garble, unasked price.
 * (4) WAG gift-wrap: personal message-card half dropped.
 * (5) FASHION loyalty/student: loyalty-points half dropped.
 * (6) FURN assembly/removal: assembly GBP 49 exact, old-sofa
 *     removal half dropped.
 * (7) DENT sedation/parking: sedation misfired dog/muzzle
 *     cross-type garble.
 * (8) CONS NDA/case-study: "Kaam shuru karne pehle" garble,
 *     NDA unnamed, case-study dropped, services dump.
 * (9) REST private-dining/corkage: private-dining dropped,
 *     corkage duplicate decline, capacity unbound.
 * (10) HOME migration/import: FAQ import + migration-help
 *     halves dropped, only contacts/data decline.
 * Neighbour kept: electronics trade-in + e-waste PASS shape.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Features] Features include API access, visitor analytics, lead capture and a website widget in 26 languages.',
  '[Team] Team-member counts are total seats including the owner.',
  '[Setup time] Setup time: most teams deploy in under 10 minutes.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Webhooks] Webhooks are available for lead and conversation events.\n\n[CRM] CRM integration with HubSpot is supported and syncs leads.\n\n[Rate limit] API rate limit is 600 requests per minute.\n\n[Roles] Team roles and permissions include admin, member and viewer access.\n\n[Import] You can import FAQs and knowledge from CSV documents.\n\n[Migration] Assisted migration help is included when switching from another chatbot.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95',
  '[Shipping] Free shipping Australia-wide. Orders are dispatched within 1-3 business days.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Care] Hand wash cold and air dry in shade. Do not tumble dry.\n\n[Gift] Gift wrapping is available and a personal message card can be added to any gift.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 49.95',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Loyalty] Loyalty points are earned on every purchase: 1 point per euro.\n\n[Student] Student discount is 10% off with a valid student card.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Delivery] Delivery takes 7-10 days after dispatch. Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Removal] Old sofa removal and disposal is available for GBP 35 when we deliver your new sofa.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Sedation] IV sedation is available for anxious dental patients.\n\n[Parking] Free parking is available behind the clinic.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Discovery Call] Service: Discovery Call (free)',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[NDA] We sign an NDA before work begins on request.\n\n[Case studies] Case studies of past client results are available, including a 40% increase in qualified leads for a retail client.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Menu: Grilled Salmon\nPrice: GBP 18.50',
  '[Pasta] Menu: Pasta\nPrice: GBP 14.00',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Private dining] Private dining room is available for up to 20 guests.\n\n[Corkage] Corkage fee is GBP 15 per bottle for your own wine.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in pounds.',
  '[Laptop] Product: Laptop Pro 14\nPrice: GBP 899',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const FASHION_P = { companyName: 'DEMO Test Fashion Store', businessType: 'fashion' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const DENT_P = { companyName: 'DEMO Test Dentist', businessType: 'dentist' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;

describe('brain0053 home api + webhook + crm + rate limit', () => {
  it('exact: API listed, webhook + CRM named, rate limit decline, no limit-price garble', async () => {
    const o = await ask('kya aap ke paas API ya webhook milta hai taake main apne CRM se connect kar sakoon, aur rate limit kitni hai?', HOME, HOME_P);
    console.log('HOME API =>', o.responseText);
    expect(o.responseText).toMatch(/api access/i);
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).toMatch(/crm|hubspot/i);
    expect(o.responseText).toMatch(/rate limit/i);
    expect(o.responseText).toMatch(/rate limit[^.]*listed nahi|listed nahi[^.]*rate limit/i);
    expect(o.responseText).not.toMatch(/limit ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: webhook + CRM + rate limit quoted', async () => {
    const o = await ask('kya aap ke paas API ya webhook milta hai taake main apne CRM se connect kar sakoon, aur rate limit kitni hai?', HOME_LISTED, HOME_P);
    console.log('HOME API LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).toMatch(/hubspot|crm/i);
    expect(o.responseText).toMatch(/600|rate limit/i);
    expect(o.responseText).not.toMatch(/limit ki price/i);
  });
  it.each([
    'Do you offer an API and webhooks so I can connect HubSpot, and what is the rate limit?',
    'salesforce ke saath integration ho jayegi kya, aur webhook events milte hain kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('API NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).toMatch(/crm|hubspot|salesforce/i);
    expect(o.responseText).not.toMatch(/limit ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 home team seats + roles', () => {
  it('exact: seat count or seats-named decline beside chunk, roles decline kept', async () => {
    const o = await ask('ek workspace mein kitne team members add kar sakte hain, aur roles ya permissions milte hain kya?', HOME, HOME_P);
    console.log('HOME SEATS =>', o.responseText);
    expect(o.responseText).toMatch(/seats|team members/i);
    expect(o.responseText).toMatch(/\d+\s*team members?|team seats[^.]*listed nahi|seats[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/roles/i);
    expect(o.responseText).toMatch(/permissions/i);
    expect(o.responseText).not.toMatch(/team\/staff ki tadaad/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: roles quoted', async () => {
    const o = await ask('ek workspace mein kitne team members add kar sakte hain, aur roles ya permissions milte hain kya?', HOME_LISTED, HOME_P);
    console.log('HOME SEATS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/admin/i);
    expect(o.responseText).toMatch(/seats|team members/i);
  });
  it.each([
    'how many seats can I add to a workspace, and are there admin roles?',
    'plan mein kitni seats milti hain, aur permissions alag alag hoti hain kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('SEATS NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/seats|team members/i);
    expect(o.responseText).toMatch(/roles|permissions/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 wag wash + dry time', () => {
  it('exact: wash + dry-time both named, no Shop garble, no unasked price', async () => {
    const o = await ask('cooling vest ko wash kaise karoon, machine wash ho sakti hai kya, aur dry karne mein kitna time lagega?', WAG, WAG_P);
    console.log('WAG WASH =>', o.responseText);
    expect(o.responseText).toMatch(/wash/i);
    expect(o.responseText).toMatch(/dry|sukh/i);
    expect(o.responseText).toMatch(/drying time|dry karne mein kitna time|sukhne/i);
    expect(o.responseText).not.toMatch(/shop the/i);
    expect(o.responseText).not.toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: hand wash + air dry quoted', async () => {
    const o = await ask('cooling vest ko wash kaise karoon, machine wash ho sakti hai kya, aur dry karne mein kitna time lagega?', WAG_LISTED, WAG_P);
    console.log('WAG WASH LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/hand wash/i);
    expect(o.responseText).toMatch(/air dry|dry/i);
    expect(o.responseText).not.toMatch(/shop the/i);
  });
  it.each([
    'how do I wash the cooling vest, can it go in the machine, and how long does it take to dry?',
    'vest dhone ke baad sukhne mein kitni der lagegi, aur machine mein dho sakte hain kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('WASH NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/wash|dho/i);
    expect(o.responseText).toMatch(/dry|sukh/i);
    expect(o.responseText).not.toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 wag gift wrap + message card', () => {
  it('exact: gift-wrap decline kept, message-card half named', async () => {
    const o = await ask('kya gift wrapping milti hai, aur gift par personal message card add ho sakta hai kya?', WAG, WAG_P);
    console.log('WAG GIFT =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrapping/i);
    expect(o.responseText).toMatch(/gift note|gift message|message card/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: message card quoted', async () => {
    const o = await ask('kya gift wrapping milti hai, aur gift par personal message card add ho sakta hai kya?', WAG_LISTED, WAG_P);
    console.log('WAG GIFT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/message card|gift wrapping/i);
  });
  it.each([
    'gift wrap ho jayega kya, aur haath se likha personal note card bhi add ho sakta hai?',
    'can you gift wrap it and add a handwritten message card?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('GIFT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/note|message/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 fashion loyalty + student', () => {
  it('exact: loyalty points + student discount both named', async () => {
    const o = await ask('loyalty points milte hain kya, aur student discount hai to kitna percent hai?', FASHION, FASHION_P);
    console.log('FASHION LOYALTY =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty points/i);
    expect(o.responseText).toMatch(/student/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: loyalty + student quoted', async () => {
    const o = await ask('loyalty points milte hain kya, aur student discount hai to kitna percent hai?', FASHION_LISTED, FASHION_P);
    console.log('FASHION LOYALTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty|points/i);
    expect(o.responseText).toMatch(/student|10%/i);
  });
  it.each([
    'reward points collect hote hain kya har order par, aur students ke liye discount milta hai kya?',
    'do you have a loyalty program, and is there a student discount?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, FASHION, FASHION_P);
    console.log('LOYALTY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/loyalty|reward points|points/i);
    expect(o.responseText).toMatch(/student/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 furniture assembly + removal', () => {
  it('exact: assembly GBP 49 exact kept, removal half named', async () => {
    const o = await ask('furniture ki assembly service milti hai kya, aur purana sofa remove kar ke le jate hain kya?', FURN, FURN_P);
    console.log('FURN ASSEMBLY =>', o.responseText);
    expect(o.responseText).toMatch(/GBP\s*49/);
    expect(o.responseText).toMatch(/removal|purana/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: removal quoted beside assembly', async () => {
    const o = await ask('furniture ki assembly service milti hai kya, aur purana sofa remove kar ke le jate hain kya?', FURN_LISTED, FURN_P);
    console.log('FURN ASSEMBLY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/GBP\s*49/);
    expect(o.responseText).toMatch(/removal|GBP\s*35/i);
  });
  it.each([
    'sofa ki assembly aap karte hain kya, aur purana sofa hata kar le jate hain kya?',
    'do you assemble the furniture, and will you take away my old sofa?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('ASSEMBLY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/removal|purana|old sofa/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 dentist sedation + parking', () => {
  it('exact: human sedation named, no dog/muzzle garble, parking decline kept', async () => {
    const o = await ask('treatment ke liye sedation milti hai kya, aur clinic ke paas parking available hai kya?', DENT, DENT_P);
    console.log('DENT SEDATION =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).not.toMatch(/dog|muzzle/i);
    expect(o.responseText).toMatch(/parking/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: sedation + parking quoted', async () => {
    const o = await ask('treatment ke liye sedation milti hai kya, aur clinic ke paas parking available hai kya?', DENT_LISTED, DENT_P);
    console.log('DENT SEDATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/parking/i);
    expect(o.responseText).not.toMatch(/dog|muzzle/i);
  });
  it.each([
    'mujhe treatment mein sedation chahiye, milti hai kya, aur parking hai kya clinic ke paas?',
    'do you offer sedation for anxious patients, and is there parking nearby?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('SEDATION NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/parking/i);
    expect(o.responseText).not.toMatch(/dog|muzzle/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 consultant nda + case study', () => {
  it('exact: NDA + case study both named, no garble, no services dump', async () => {
    const o = await ask('kaam shuru karne se pehle NDA sign karte hain kya, aur koi case study ya past client results dikha sakte hain?', CONS, CONS_P);
    console.log('CONS NDA =>', o.responseText);
    expect(o.responseText).toMatch(/nda/i);
    expect(o.responseText).toMatch(/case study|past client/i);
    expect(o.responseText).not.toMatch(/kaam shuru karne pehle yahan listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: NDA + case study quoted, no dump', async () => {
    const o = await ask('kaam shuru karne se pehle NDA sign karte hain kya, aur koi case study ya past client results dikha sakte hain?', CONS_LISTED, CONS_P);
    console.log('CONS NDA LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/nda/i);
    expect(o.responseText).toMatch(/case stud|40%/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'will you sign an NDA before we start, and can you show case studies of past client results?',
    'confidentiality agreement sign karte hain kya, aur purane clients ke results ki example dikha sakte hain?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('NDA NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/nda|confidentiality/i);
    expect(o.responseText).toMatch(/case stud|client results|results/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 restaurant private dining + corkage', () => {
  it('exact: private dining + capacity named, corkage decline once', async () => {
    const o = await ask('private dining room book ho sakta hai kya kitne logon ke liye, aur apni bottle lane par corkage charge hai kya?', REST, REST_P);
    console.log('REST PRIVATE =>', o.responseText);
    expect(o.responseText).toMatch(/private dining/i);
    expect(o.responseText).toMatch(/capacity|kitne logon/i);
    expect(o.responseText).toMatch(/corkage/i);
    const corkageDeclines = o.responseText.split(/(?<=[.!?])\s+/)
      .filter((s: string) => /corkage|apni (alcohol|bottle)/i.test(s) && /listed nahi|not listed/i.test(s));
    expect(corkageDeclines.length).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(/team\/staff ki tadaad/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: private dining capacity + corkage quoted', async () => {
    const o = await ask('private dining room book ho sakta hai kya kitne logon ke liye, aur apni bottle lane par corkage charge hai kya?', REST_LISTED, REST_P);
    console.log('REST PRIVATE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/private dining|20 guests/i);
    expect(o.responseText).toMatch(/corkage|GBP\s*15/i);
  });
  it.each([
    'private room mein kitne guests baith sakte hain, aur apni wine lane par corkage kitna hai?',
    'can we book the private dining room, how many people does it seat, and what is the corkage fee?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, REST, REST_P);
    console.log('PRIVATE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/private (dining|room|party)/i);
    expect(o.responseText).toMatch(/corkage/i);
    expect(o.responseText).not.toMatch(/team\/staff ki tadaad/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 home migration + faq import', () => {
  it('exact: FAQ import + migration help both named beside data decline', async () => {
    const o = await ask('main doosre chatbot se aa raha hoon, kya mera purana data ya FAQs import ho sakte hain, aur migration mein help milti hai kya?', HOME, HOME_P);
    console.log('HOME MIGRATION =>', o.responseText);
    expect(o.responseText).toMatch(/faq/i);
    expect(o.responseText).toMatch(/import/i);
    expect(o.responseText).toMatch(/migration/i);
    expect(o.responseText).toMatch(/migration[^.]*help|help[^.]*migration/i);
    expect(o.responseText).not.toMatch(/naye device/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: import + migration help quoted', async () => {
    const o = await ask('main doosre chatbot se aa raha hoon, kya mera purana data ya FAQs import ho sakte hain, aur migration mein help milti hai kya?', HOME_LISTED, HOME_P);
    console.log('HOME MIGRATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/import/i);
    expect(o.responseText).toMatch(/migration/i);
  });
  it.each([
    "I'm switching from another chatbot — can I import my FAQs, and do you help with migration?",
    'purani knowledge base import kar sakte hain kya, aur switch karne mein madad milegi kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('MIGRATION NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/import/i);
    expect(o.responseText).toMatch(/migration|switch/i);
    expect(o.responseText).not.toMatch(/naye device/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0053 neighbour kept: electronics trade-in + recycling', () => {
  it('exact PASS shape: both honest declines', async () => {
    const o = await ask('purana laptop trade-in ho sakta hai kya, aur e-waste recycling service milti hai kya?', ELEC, ELEC_P);
    console.log('ELEC TRADEIN =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).toMatch(/recycl/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
