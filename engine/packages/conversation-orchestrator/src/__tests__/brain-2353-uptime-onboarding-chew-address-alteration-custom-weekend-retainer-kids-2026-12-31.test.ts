import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain 23:53 PKT 2026-12-31 live defects (classes):
 * (1) HOME uptime + data backup/export: garble
 *     "Backup photographer ki guarantee..." both halves lost.
 * (2) HOME setup time + support hours + training: training
 *     misrouted to AI-training-data chunk, setup decline
 *     contradicted by listed "<10 minutes" install chunk.
 * (3) WAG chew-proof + cat use: only effectiveness-proof
 *     decline, both halves dropped.
 * (4) WAG address change + cancel before dispatch: only
 *     cancel workflow (English), address half dropped.
 * (5) FASHION alteration/tailoring + monogram: single
 *     generic canned decline, facets unnamed.
 * (6) FURN custom-size sofa + lead time: size-fit misparse
 *     + GBP 799 dump + unasked shipping.
 * (7) DENT insurance + weekend emergency: weekend misparsed
 *     as dispatch + stray booking decline.
 * (8) CONS minimum engagement + retainer + on-site/remote:
 *     on-site/remote dropped, services dump.
 * (9) REST gluten-free + kids menu/high chair: kids half
 *     dropped.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Setup time] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site. There is no native Shopify app and no native Shopify integration; Shopify sites add the widget with the embed snippet.',
  '[Export] Use it for documentation, content migration, AI training data, or publishing to Markdown-based platforms like GitHub, Notion, or Obsidian.',
  '[Data retention] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule. Workspace owners can export their leads and conversations, delete individual leads and conversations, delete their whole workspace, or delete their entire account from dashboard settings; deletion removes the data from primary systems and it then cycles out of provider backups on their normal schedule, with no fixed deletion timeline promised.',
  '[Cancel] All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Uptime] Uptime: we guarantee 99.9% uptime on paid plans.\n\n[Support hours] Support hours: our support team is available Monday to Friday, 9am to 5pm.\n\n[Training] Training: every new workspace gets a free 1-hour onboarding training session for the team.\n\n[Backup] Backups: workspace data is backed up daily and kept for 30 days.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95',
  '[Shipping] Free shipping Australia-wide. Orders are dispatched within 1-3 business days.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Durability] The cooling vest is made from chew-resistant ripstop fabric.\n\n[Cat use] The cooling vest is designed for dogs; it is not made for cats.\n\n[Address change] Delivery address changes are accepted before dispatch by contacting the team with your order number.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 49.95',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Alterations] Alterations and tailoring are available in store for EUR 15 per garment.\n\n[Monogram] Monogram embroidery is available on shirts for EUR 10.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 549',
  '[Delivery] Delivery takes 7-10 days after dispatch. Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Custom sizes] Custom-size sofas are made to order in any width up to 300 cm.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
  '[Root Canal] Service: Root Canal Treatment\nPrice: GBP 450',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Insurance] We accept all major insurance plans and can help with claims.\n\n[Weekend emergency] Weekend emergency appointments are available on Saturday mornings for registered patients.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Discovery Call] Service: Discovery Call (free)',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Engagement] Minimum engagement is 3 months. Retainer plans start at USD 1200 per month. We work remotely and can also come on-site for workshops.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Menu: Grilled Salmon\nPrice: GBP 18.50',
  '[Pasta] Menu: Pasta\nPrice: GBP 14.00',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Gluten-free] Gluten-free options are available on request.\n\n[Kids] A kids menu is available, and high chairs are provided for toddlers.`;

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
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;

describe('brain2353 home uptime + backup/export', () => {
  it('exact: uptime honest decline, export grounded, no photographer garble', async () => {
    const o = await ask('aap ki service ki uptime guarantee kitni hai, aur mera data backup ya export kar sakta hoon kya?', HOME, HOME_P);
    console.log('HOME UPTIME =>', o.responseText);
    expect(o.responseText).toMatch(/uptime/i);
    expect(o.responseText).toMatch(/uptime[^.]*listed nahi|listed nahi[^.]*uptime/i);
    expect(o.responseText).toMatch(/export/i);
    expect(o.responseText).toMatch(/leads|conversations/i);
    expect(o.responseText).not.toMatch(/photographer/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: uptime + backup quoted', async () => {
    const o = await ask('aap ki service ki uptime guarantee kitni hai, aur mera data backup ya export kar sakta hoon kya?', HOME_LISTED, HOME_P);
    console.log('HOME UPTIME LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/99\.9/);
    expect(o.responseText).toMatch(/export|backup/i);
    expect(o.responseText).not.toMatch(/photographer/i);
  });
  it.each([
    'what uptime SLA do you guarantee, and can I export my data?',
    'service down ho jaye to kya guarantee hai, aur data ka backup milta hai kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('UPTIME NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/uptime|sla|guarantee/i);
    expect(o.responseText).toMatch(/export|backup/i);
    expect(o.responseText).not.toMatch(/photographer/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 home setup + support hours + training', () => {
  it('exact: setup <10 min grounded, support hours + training honest, no AI-training dump', async () => {
    const o = await ask('setup mein kitna time lagta hai, aur support kis time available hoti hai, training bhi milti hai kya?', HOME, HOME_P);
    console.log('HOME ONBOARDING =>', o.responseText);
    expect(o.responseText).toMatch(/10 minutes|10 minute|das minute/i);
    expect(o.responseText).toMatch(/support hours|support kis time|support.*listed nahi/i);
    expect(o.responseText).toMatch(/training/i);
    expect(o.responseText).toMatch(/training[^.]*listed nahi|listed nahi[^.]*training/i);
    expect(o.responseText).not.toMatch(/AI training data|content migration|Obsidian/i);
    expect(o.responseText).not.toMatch(/setup[^.]*duration yahan listed nahi|setup support kis mein/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: support hours + training quoted', async () => {
    const o = await ask('setup mein kitna time lagta hai, aur support kis time available hoti hai, training bhi milti hai kya?', HOME_LISTED, HOME_P);
    console.log('HOME ONBOARDING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/10 minutes/i);
    expect(o.responseText).toMatch(/9am|monday/i);
    expect(o.responseText).toMatch(/onboarding training|1-hour/i);
    expect(o.responseText).not.toMatch(/AI training data|Obsidian/i);
  });
  it.each([
    'how long does setup take, what are your support hours, and do you offer onboarding training for our team?',
    'hamari team ko training milegi kya, aur support raat ko bhi milti hai kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('ONBOARDING NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/training/i);
    expect(o.responseText).toMatch(/support/i);
    expect(o.responseText).not.toMatch(/AI training data|Obsidian/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 wag chew-proof + cat use', () => {
  it('exact: both halves honest, no effectiveness-proof misparse', async () => {
    const o = await ask('kya cooling vest chew-proof hai, aur kya ye billi par bhi use ho sakti hai?', WAG, WAG_P);
    console.log('WAG CHEW CAT =>', o.responseText);
    expect(o.responseText).toMatch(/chew/i);
    expect(o.responseText).toMatch(/billi|cat/i);
    expect(o.responseText).not.toMatch(/kitna effective hai is ka proof/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: chew-resistant + not for cats quoted', async () => {
    const o = await ask('kya cooling vest chew-proof hai, aur kya ye billi par bhi use ho sakti hai?', WAG_LISTED, WAG_P);
    console.log('WAG CHEW CAT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/chew-resistant|ripstop/i);
    expect(o.responseText).toMatch(/not made for cats|billi.*nahi|dogs/i);
  });
  it.each([
    'is the vest chew resistant, and can my cat wear it too?',
    'dog isay chaba le to phat jayegi kya, aur billi ko pehna sakte hain kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('CHEW NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/chew|chaba|durab/i);
    expect(o.responseText).toMatch(/billi|cat/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 wag address change + cancel', () => {
  it('exact: address half not dropped beside cancel path, RU reply', async () => {
    const o = await ask('order karne ke baad delivery address change ho sakta hai kya, aur dispatch se pehle order cancel kar sakta hoon?', WAG, WAG_P);
    console.log('WAG ADDRESS CANCEL =>', o.responseText);
    expect(o.responseText).toMatch(/address/i);
    expect(o.responseText).toMatch(/address[^.]*listed nahi|listed nahi[^.]*address/i);
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).toMatch(/order number/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: address change quoted beside cancel', async () => {
    const o = await ask('order karne ke baad delivery address change ho sakta hai kya, aur dispatch se pehle order cancel kar sakta hoon?', WAG_LISTED, WAG_P);
    console.log('WAG ADDRESS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/address changes are accepted|address change.*before dispatch|dispatch se pehle.*address/i);
    expect(o.responseText).toMatch(/cancel/i);
  });
  it.each([
    'can I change the delivery address after ordering, and cancel before dispatch?',
    'ghalat address likh diya hai, change ho jayega kya, warna order cancel kar dein?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('ADDRESS NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/address/i);
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 fashion alteration + monogram', () => {
  it('exact: named facet declines for both, no canned', async () => {
    const o = await ask('kya kapron ki alteration ya tailoring service milti hai, aur monogram karwa sakte hain kya?', FASHION, FASHION_P);
    console.log('FASHION ALTERATION =>', o.responseText);
    expect(o.responseText).toMatch(/alteration|tailoring/i);
    expect(o.responseText).toMatch(/monogram/i);
    expect(o.responseText).toMatch(/monogram[^.]*listed nahi|listed nahi[^.]*monogram/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: alteration + monogram quoted', async () => {
    const o = await ask('kya kapron ki alteration ya tailoring service milti hai, aur monogram karwa sakte hain kya?', FASHION_LISTED, FASHION_P);
    console.log('FASHION ALTERATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/alteration/i);
    expect(o.responseText).toMatch(/monogram/i);
  });
  it.each([
    'do you offer tailoring, and can I get initials embroidered on a shirt?',
    'shirt par naam ki embroidery ho sakti hai kya, aur kapra chota karwa sakte hain?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, FASHION, FASHION_P);
    console.log('ALTERATION NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/alteration|tailoring|kapra chota/i);
    expect(o.responseText).toMatch(/monogram|embroidery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 furn custom size + lead time', () => {
  it('exact: custom-size honest, lead time grounded, no price/shipping dump', async () => {
    const o = await ask('kya sofa custom size mein ban sakta hai, aur delivery mein kitna time lagega?', FURN, FURN_P);
    console.log('FURN CUSTOM =>', o.responseText);
    expect(o.responseText).toMatch(/custom/i);
    expect(o.responseText).toMatch(/custom[^.]*listed nahi|listed nahi[^.]*custom/i);
    expect(o.responseText).toMatch(/7-10|7–10/);
    expect(o.responseText).not.toMatch(/799/);
    expect(o.responseText).not.toMatch(/shipping charge|GBP 29/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: custom size quoted + lead time', async () => {
    const o = await ask('kya sofa custom size mein ban sakta hai, aur delivery mein kitna time lagega?', FURN_LISTED, FURN_P);
    console.log('FURN CUSTOM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/custom-size|made to order|300 cm/i);
    expect(o.responseText).toMatch(/7-10/);
    expect(o.responseText).not.toMatch(/799/);
  });
  it.each([
    'can you make the sofa in a bespoke size, and how long is delivery?',
    'sofa apni marzi ke size mein banwa sakte hain kya, aur kitne din mein milega?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('CUSTOM NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/custom|bespoke|marzi ke size/i);
    expect(o.responseText).toMatch(/7-10|delivery/i);
    expect(o.responseText).not.toMatch(/799/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 dent insurance + weekend emergency', () => {
  it('exact: insurance decline kept, weekend emergency not dispatch, no stray booking', async () => {
    const o = await ask('kya insurance claim ho sakta hai, aur weekend par emergency appointment mil sakti hai kya?', DENT, DENT_P);
    console.log('DENT WEEKEND =>', o.responseText);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/weekend/i);
    expect(o.responseText).toMatch(/emergency/i);
    expect(o.responseText).not.toMatch(/dispatch/i);
    expect(o.responseText).not.toMatch(/booking ka listed tareeqa/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: insurance + weekend emergency quoted', async () => {
    const o = await ask('kya insurance claim ho sakta hai, aur weekend par emergency appointment mil sakti hai kya?', DENT_LISTED, DENT_P);
    console.log('DENT WEEKEND LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/saturday|weekend emergency/i);
    expect(o.responseText).not.toMatch(/dispatch/i);
  });
  it.each([
    'do you take insurance, and are you open for emergencies on Sundays?',
    'hafta itwaar ko emergency mein aa sakte hain kya, aur insurance chalega kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('WEEKEND NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/weekend|emergency|sunday|itwaar/i);
    expect(o.responseText).not.toMatch(/dispatch/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 cons minimum engagement + retainer + on-site/remote', () => {
  it('exact: all three named, no services dump', async () => {
    const o = await ask('minimum engagement kitna hota hai, retainer par kaam karte hain kya, aur on-site aate hain ya sirf remote?', CONS, CONS_P);
    console.log('CONS RETAINER =>', o.responseText);
    expect(o.responseText).toMatch(/minimum engagement|engagement/i);
    expect(o.responseText).toMatch(/retainer/i);
    expect(o.responseText).toMatch(/on-site|onsite/i);
    expect(o.responseText).toMatch(/remote/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(/Strategy Consultation USD 150/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: engagement/retainer/remote quoted', async () => {
    const o = await ask('minimum engagement kitna hota hai, retainer par kaam karte hain kya, aur on-site aate hain ya sirf remote?', CONS_LISTED, CONS_P);
    console.log('CONS RETAINER LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/3 months|minimum engagement/i);
    expect(o.responseText).toMatch(/retainer/i);
    expect(o.responseText).toMatch(/remote|on-site/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'what is your minimum contract length, do you work on retainer, and is it remote or in person?',
    'kam az kam kitne mahine ka contract hota hai, aur aap hamari office aa kar kaam karte hain ya remote?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('RETAINER NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/retainer|contract|engagement|mahine/i);
    expect(o.responseText).toMatch(/remote|on-site|onsite|office/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 rest gluten-free + kids menu/high chair', () => {
  it('exact: both halves named', async () => {
    const o = await ask('kya gluten-free options hain, aur bachon ke liye kids menu ya high chair milta hai kya?', REST, REST_P);
    console.log('REST KIDS =>', o.responseText);
    expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).toMatch(/kids menu/i);
    expect(o.responseText).toMatch(/high chair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: gluten-free + kids/high chair quoted', async () => {
    const o = await ask('kya gluten-free options hain, aur bachon ke liye kids menu ya high chair milta hai kya?', REST_LISTED, REST_P);
    console.log('REST KIDS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).toMatch(/kids menu|high chair/i);
  });
  it.each([
    'do you have gluten-free dishes, and a high chair for our toddler?',
    'bachay ke liye choti kursi milti hai kya, aur gluten-free khana hai kya?',
  ])('unseen neighbour: %s', async (msg) => {
    const o = await ask(msg, REST, REST_P);
    console.log('KIDS NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/gluten-free/i);
    expect(o.responseText).toMatch(/kids menu|high chair|choti kursi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2353 cross-tenant leak checks', () => {
  it('wag ask on home kb does not invent vest facts; home ask on wag kb no uptime invent', async () => {
    const o1 = await ask('kya cooling vest chew-proof hai, aur kya ye billi par bhi use ho sakti hai?', HOME, HOME_P);
    console.log('LEAK1 =>', o1.responseText);
    expect(o1.responseText).not.toMatch(/59\.95|WagBreeze/i);
    const o2 = await ask('aap ki service ki uptime guarantee kitni hai, aur mera data backup ya export kar sakta hoon kya?', WAG, WAG_P);
    console.log('LEAK2 =>', o2.responseText);
    expect(o2.responseText).not.toMatch(/99\.9|leads and conversations/i);
    expect(o2.responseText).not.toMatch(/photographer/i);
  });
});
