import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1253b (12:53 PKT 2026-12-26 live probe+visual, PR #231
 * 1ba1560, base local tip 3879f8c8): homepage plan-fit/facet.
 *  #1 "3 websites + 4000 conversations, sab se sasta konsa
 *     plan chalega, price bhi batao?" recommended Starter
 *     $29 (3,000 limit < 4,000 need) — wrong-fit verdict,
 *     volume re-asked, websites facet ignored. Constraint-fit
 *     must never recommend a plan whose listed limit is below
 *     the stated need; every stated constraint (conversations
 *     + websites/team/KB) addressed or honestly not-listed.
 *  #2 compound plan-facet compare (Free team+KB vs Starter
 *     farq; visual Free vs Starter team+KB+price) answered
 *     only "Free team=1" of 6 facts. ALL asked facets for
 *     BOTH named plans from listed records.
 *  #3 Spanish Pro price+conversations: $49 in Spanish,
 *     10,000 facet dropped. Both facets, reply in Spanish.
 * Class-generic any SaaS plan table, not BurFlow-hardcoded.
 * Guards: single-facet unchanged, wrong-premise correction,
 * no invented limits, negated-demo capture suppression.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Free features: 100 conversations / mo, 5 documents, 1 knowledge base, 1 team member. Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
  '[Setup and install] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site. The embed script works on any website including WordPress, WooCommerce, Shopify, Wix and custom sites.',
].join('\n\n');
// Generic other-SaaS plan table: different names/prices/limits.
const PILOT_KB = [
  '[ChatPilot] ChatPilot — AI support agent for online stores.',
  '[Pricing] ChatPilot pricing: Basic $19/month (2,000 conversations/month), Growth $39/month (8,000 conversations/month), and Scale $79/month (30,000 conversations/month). Billed monthly, cancel anytime.',
  '[Plan features] Basic features: 2,000 conversations / mo, 20 documents, 3 knowledge bases, 2 team members. Growth features: 8,000 conversations / mo, 100 documents, 10 knowledge bases, 10 team members. Scale features: 30,000 conversations / mo, 500 documents, 40 knowledge bases, 40 team members.',
].join('\n\n');
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const PILOT: any = { companyName: 'ChatPilot', businessType: 'saas', industry: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const count = (t: string, re: RegExp) => (t.match(re) || []).length;

describe('brain1253b #1 constraint-fit cheapest plan', () => {
  it('exact #1 3 websites + 4000 conv cheapest: Pro $49/10,000, websites addressed, no volume re-ask, Starter never verdict', async () => {
    const out = await ask('meri 3 websites hain aur mahine mein 4000 conversations aati hain, sab se sasta konsa plan chalega, price bhi batao?', HOME_KB, HOME);
    console.log('F1 =>', out.responseText);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/10,?000/);
    expect(out.responseText).toMatch(/website/i);
    expect(out.responseText).not.toMatch(/kitni (chats|conversations) aati/i);
    expect(out.responseText).not.toMatch(/Starter[^.]{0,60}(chalega|recommended|sab se sasta|best fit)/i);
  });
  it('variant 2500 conv + team 8 cheapest: Starter team 5 too small, Pro $49 verdict', async () => {
    const out = await ask('mahine mein 2500 conversations aati hain aur team 8 logon ki hai, sab se sasta konsa plan chalega, price bhi batao?', HOME_KB, HOME);
    console.log('F2 =>', out.responseText);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).not.toMatch(/Starter[^.]{0,60}(chalega|recommended|sab se sasta|best fit)/i);
  });
  it('variant generic SaaS 5000 conv cheapest: Growth $39/8,000, Basic never verdict', async () => {
    const out = await ask('mahine mein 5000 conversations aati hain, sab se sasta konsa plan chalega, price bhi batao?', PILOT_KB, PILOT);
    console.log('F3 =>', out.responseText);
    expect(out.responseText).toMatch(/Growth/);
    expect(out.responseText).toMatch(/\$39/);
    expect(out.responseText).toMatch(/8,?000/);
    expect(out.responseText).not.toMatch(/Basic[^.]{0,60}(chalega|recommended|sab se sasta|best fit)/i);
  });
  it('variant fits Starter 2000 conv cheapest: Starter $29 verdict (not always-Pro)', async () => {
    const out = await ask('mahine mein 2000 conversations aati hain, sab se sasta konsa plan chalega, price bhi batao?', HOME_KB, HOME);
    console.log('F4 =>', out.responseText);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/3,?000/);
  });
  it('variant no plan fits 40000 conv: honest, Advanced 25,000 insufficient, no fitting verdict', async () => {
    const out = await ask('mahine mein 40000 conversations aati hain, sab se sasta konsa plan chalega, price bhi batao?', HOME_KB, HOME);
    console.log('F5 =>', out.responseText);
    expect(out.responseText).toMatch(/25,?000/);
    expect(out.responseText).toMatch(/nahi|not|koi plan|no plan|insufficient|kam/i);
    expect(out.responseText).not.toMatch(/Advanced[^.]{0,60}(chalega|best fit|recommended hai)/i);
  });
  it('variant EN 4000 conv cheapest plan: Pro $49', async () => {
    const out = await ask('We get 4000 conversations a month across 3 websites. What is the cheapest plan that works, and what does it cost?', HOME_KB, HOME);
    console.log('F6 =>', out.responseText);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/website/i);
  });
});

describe('brain1253b #2 compound plan-facet compare both plans all facets', () => {
  it('exact probe Free team+KB vs Starter farq: Free 1/1, Starter 5/5', async () => {
    const out = await ask('Free plan mein team members kitne aur knowledge bases kitni milti hain, Starter se farq bhi batao?', HOME_KB, HOME);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/Free/);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/knowledge base/i);
    expect(count(out.responseText, /\b1\b/g)).toBeGreaterThanOrEqual(2);
    expect(count(out.responseText, /\b5\b/g)).toBeGreaterThanOrEqual(2);
  });
  it('exact visual Free vs Starter team+KB+price: all 6 facts $0/$29, 1/1, 5/5', async () => {
    const out = await ask('Free aur Starter plan mein team members aur knowledge bases ka kya farq hai, price bhi batao?', HOME_KB, HOME);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/\$0/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/knowledge base/i);
    expect(count(out.responseText, /\b1\b/g)).toBeGreaterThanOrEqual(2);
    expect(count(out.responseText, /\b5\b/g)).toBeGreaterThanOrEqual(2);
  });
  it('variant Pro vs Advanced team+KB+price: 20/20/$49 vs 50/50/$99', async () => {
    const out = await ask('Pro aur Advanced plan mein team members aur knowledge bases ka kya farq hai, price bhi batao?', HOME_KB, HOME);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/\$99/);
    expect(count(out.responseText, /\b20\b/g)).toBeGreaterThanOrEqual(2);
    expect(count(out.responseText, /\b50\b/g)).toBeGreaterThanOrEqual(2);
  });
  it('variant generic SaaS Basic vs Growth team+KB+price: 2/3/$19 vs 10/10/$39', async () => {
    const out = await ask('Basic aur Growth plan mein team members aur knowledge bases ka kya farq hai, price bhi batao?', PILOT_KB, PILOT);
    console.log('C4 =>', out.responseText);
    expect(out.responseText).toMatch(/19/);
    expect(out.responseText).toMatch(/39/);
    expect(out.responseText).toMatch(/\b2\b/);
    expect(out.responseText).toMatch(/\b3\b/);
    expect(count(out.responseText, /\b10\b/g)).toBeGreaterThanOrEqual(2);
  });
  it('variant EN Free vs Starter team+KB+price compare', async () => {
    const out = await ask('What is the difference between the Free and Starter plans in team members and knowledge bases, and what are their prices?', HOME_KB, HOME);
    console.log('C5 =>', out.responseText);
    expect(out.responseText).toMatch(/\$0/);
    expect(out.responseText).toMatch(/\$29/);
    expect(count(out.responseText, /\b1\b/g)).toBeGreaterThanOrEqual(2);
    expect(count(out.responseText, /\b5\b/g)).toBeGreaterThanOrEqual(2);
  });
});

describe('brain1253b #3 compound single-plan facets incl Spanish', () => {
  it('exact Spanish Pro price+conversations: $49 and 10,000, Spanish reply', async () => {
    const out = await ask('¿Cuánto cuesta el plan Pro al mes y cuántas conversaciones incluye?', HOME_KB, HOME);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49|49/);
    expect(out.responseText).toMatch(/10,?000|10\.000/);
    expect(out.responseText).toMatch(/mes|conversaciones|incluye|cuesta/i);
  });
  it('variant Spanish Starter price+team: $29 and 5, Spanish reply', async () => {
    const out = await ask('¿Cuánto cuesta el plan Starter al mes y cuántos miembros del equipo incluye?', HOME_KB, HOME);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(out.responseText).toMatch(/mes|equipo|miembros|incluye|cuesta/i);
  });
  it('variant French Pro price+conversations: $49 and 10,000, French reply', async () => {
    const out = await ask('Combien coûte le plan Pro par mois et combien de conversations inclut-il ?', HOME_KB, HOME);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/10,?000|10 000|10\.000/);
    expect(out.responseText).toMatch(/mois|conversations|inclut|coûte/i);
  });
  it('variant RU Pro price+conversations both facets', async () => {
    const out = await ask('Pro plan ki price kya hai aur conversations kitni milti hain?', HOME_KB, HOME);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/10,?000/);
  });
  it('variant RU Starter team+KB both facets single plan', async () => {
    const out = await ask('Starter plan mein team members kitne aur knowledge bases kitni milti hain?', HOME_KB, HOME);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/knowledge base/i);
    expect(count(out.responseText, /\b5\b/g)).toBeGreaterThanOrEqual(2);
  });
});

describe('brain1253b guards', () => {
  it('guard single-facet Pro price unchanged $49', async () => {
    const out = await ask('Pro plan ki price kya hai?', HOME_KB, HOME);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/\$29|\$99/);
  });
  it('guard wrong premise Starter $49 corrected to $29', async () => {
    const out = await ask('Starter plan $49 ka hai na?', HOME_KB, HOME);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/\$29/);
  });
  it('guard not-listed websites limit honest, no invented number', async () => {
    const out = await ask('Free plan mein websites kitni milti hain?', HOME_KB, HOME);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi|mention nahi|nahi di|no (website )?limit listed/i);
  });
  it('guard negated demo + setup: info answered, no demo capture push', async () => {
    const out = await ask('mujhe demo booking nahi chahiye, sirf ye batao widget lagane mein kitna time lagta hai aur coding karni parti hai kya?', HOME_KB, HOME);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/10 minutes|10 minute/i);
    expect(out.responseText).not.toMatch(/demo book kar dun|demo book karna|book a demo|demo booking kar/i);
  });
});
