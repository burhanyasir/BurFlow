import { afterEach, describe, expect, it } from 'vitest';
import { processConversationBrain, __setLlmFirstCallerForTests } from '../conversation-brain';
import { classifyRoute, verifyNumericClaims, boundContext, llmFirstCacheClear } from '../llm-first';

// LLM-first route eval (2026-12-27). No live LLM key exists locally,
// so the model is simulated by a grounded extractive stand-in that
// answers ONLY from the context in the system prompt (keyword-overlap
// sentence selection, honest decline when nothing matches). This
// measures routing + verifier + fallback, NOT live model quality —
// that needs a flag-on live A/B. Old route = flag OFF (deterministic
// facet chain, incl. the 1925 features fix). New route = flag ON.

const HOME_KB = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites. It scans your website to learn your products, pricing, services and policies.',
  '[Features] Lead capture with qualification questions. Visitor behaviour analytics and reporting dashboard. Booking and demo requests completed inside the chat. Suggested questions that follow the conversation.',
  '[How it works] Add one script to your website. BurFlow scans your pages, builds a knowledge base from your own content, and answers visitors from that knowledge. Owners see leads, bookings and visitor behaviour in the dashboard.',
  '[Pricing] Free $0/month. Starter $29/month. Pro $49/month. Advanced $99/month. Annual Starter $278/year, Pro $470/year, Advanced $950/year.',
  '[Trial] There is no trial and no paid trial period — a new account starts on the Free plan at $0/month.',
  '[AI Prompt Generator] Create high-quality AI prompts with proven frameworks like APE, RACE, CREATE, and SPARK for ChatGPT, Claude, and more.',
].join('\n');
const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nCompare at: AUD 109.95',
  'Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95',
  'Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days, delivery 7-17 days.',
  '[Returns] Wrong-size exchange within 30 days. Faulty items refunded or replaced with photo proof.',
  '[Sale] Christmas Sale ends 31 Dec 2026 11:59pm AEDT.',
  '[Care] Wet the vest, wring out excess water, then wear. Re-wet when it dries to restart cooling.',
].join('\n');
const FASHION_KB = [
  'Product: Denim Jacket\nPrice: EUR 79.95',
  'Product: Linen Blazer\nPrice: EUR 129.95',
  '[Shipping] Shipping EUR 4.95, free over EUR 75. Delivery 3-5 business days.',
  '[Returns] Returns within 30 days, unworn with tags.',
  '[Fabric] The denim jacket is 98% cotton and 2% elastane.',
].join('\n');
const ELECTRONICS_KB = [
  'Product: Wireless Keyboard\nPrice: USD 49.99',
  'Product: Wireless Mouse\nPrice: USD 29.99',
  '[Shipping] Free shipping over USD 100, otherwise USD 6.99.',
  '[Warranty] Keyboards carry a 2-year warranty.',
  '[Battery] The keyboard battery lasts up to 18 months on one set of batteries.',
].join('\n');
const FURNITURE_KB = [
  'Product: Oak Dining Table\nPrice: GBP 349',
  'Product: Oak Chair\nPrice: GBP 89',
  '[Delivery] Delivery GBP 29, free over GBP 500. Assembly service GBP 49.',
  '[Material] Solid oak with a matte oil finish.',
].join('\n');
const DENTIST_KB = [
  '[Services] Dental checkup GBP 45. Teeth whitening GBP 199. Fillings from GBP 85.',
  '[Hours] Open Monday to Friday 9am to 6pm, Saturday 9am to 1pm.',
  '[Emergency] For severe pain or swelling call the practice urgently; out of hours call NHS 111.',
  '[Parking] Free parking behind the practice on Mill Road.',
].join('\n');
const CONSULTANT_KB = [
  '[Services] Business strategy consulting. Operations audit. Team coaching. Pricing review. Growth planning.',
  '[Fees] Strategy session US$150. Monthly retainer from US$900.',
  '[Process] We start with a discovery call, then a written plan within 5 business days.',
].join('\n');
const RESTAURANT_KB = [
  '[Menu] Pad Thai GBP 12.95. Green curry GBP 13.95. Mango sticky rice GBP 6.95.',
  '[Hours] Open Tuesday to Sunday 12pm to 10pm. Closed Mondays.',
  '[Dietary] Vegetarian and vegan options are marked on the menu. Tell us about allergies when ordering.',
  '[Booking] Tables can be reserved by phone or in the chat.',
].join('\n');

const TENANTS: Record<string, { kb: string; profile: any }> = {
  home: { kb: HOME_KB, profile: { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' } },
  store: { kb: STORE_KB, profile: { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' } },
  fashion: { kb: FASHION_KB, profile: { companyName: 'Atelier', businessType: 'Fashion store' } },
  electronics: { kb: ELECTRONICS_KB, profile: { companyName: 'Volt', businessType: 'Electronics store' } },
  furniture: { kb: FURNITURE_KB, profile: { companyName: 'Oakhouse', businessType: 'Furniture store' } },
  dentist: { kb: DENTIST_KB, profile: { companyName: 'Smile Dental', businessType: 'Dentist clinic' } },
  consultant: { kb: CONSULTANT_KB, profile: { companyName: 'North Advisory', businessType: 'Consultant' } },
  restaurant: { kb: RESTAURANT_KB, profile: { companyName: 'Siam Table', businessType: 'Restaurant' } },
};

interface Case { tenant: string; q: string; must?: RegExp; mustNot?: RegExp; declineOk?: boolean }
const CASES: Case[] = [
  // Burhan exact live fails + exactness gates
  { tenant: 'home', q: 'What does it do and what features are included?', must: /lead|analytics|scan|booking/i, mustNot: /extra charge is not listed|APE|RACE/i },
  { tenant: 'home', q: 'How does it work?', must: /scan|script|knowledge|dashboard/i, mustNot: /APE|RACE|effectiveness/i },
  { tenant: 'store', q: '3 vest ka total kitna hoga?', must: /159\.90/, mustNot: /74\.90|329\.85/ },
  { tenant: 'home', q: 'annual billing mein kitni bachat hogi?', must: /278/, mustNot: /not listed|confirm with the team/i },
  { tenant: 'store', q: 'sale kab khatam ho rahi hai?', must: /31 Dec/i, mustNot: /22 Dec/i },
  // General questions (LLM route)
  { tenant: 'home', q: 'yeh mere business ke liye kaise kaam karega?', must: /scan|website|knowledge|dashboard|lead/i, mustNot: /APE|not listed/i },
  { tenant: 'home', q: 'what can it do for my shop?', must: /lead|analytics|scan|booking|visitor/i, mustNot: /not listed/i },
  { tenant: 'home', q: 'dashboard mein kya dikhta hai?', must: /lead|booking|visitor|dashboard/i },
  { tenant: 'home', q: 'do I need to write answers myself?', must: /scan|knowledge|website/i, mustNot: /APE/i },
  { tenant: 'store', q: 'vest kaise use karte hain?', must: /wet|wring/i },
  { tenant: 'store', q: 'how do I use the cooling vest?', must: /wet|wring/i },
  { tenant: 'store', q: 'garmi mein kutte ke liye kya best hai?', must: /vest|cooling/i },
  { tenant: 'store', q: 'what if the size is wrong?', must: /exchange|30 days/i },
  { tenant: 'store', q: 'delivery mein kitna time lagta hai?', must: /7-17|business days/i },
  { tenant: 'fashion', q: 'what fabric is the denim jacket?', must: /cotton/i },
  { tenant: 'fashion', q: 'jacket ka material kya hai?', must: /cotton/i },
  { tenant: 'fashion', q: 'can I return it if it does not fit?', must: /30 days|return/i },
  { tenant: 'electronics', q: 'how long does the keyboard battery last?', must: /18 months/i },
  { tenant: 'electronics', q: 'keyboard ki warranty kitni hai?', must: /2-year|2 year/i },
  { tenant: 'furniture', q: 'what is the table made of?', must: /oak/i },
  { tenant: 'furniture', q: 'assembly karwani hai, kaise hoga?', must: /assembly/i },
  { tenant: 'dentist', q: 'do you have parking?', must: /parking/i },
  { tenant: 'dentist', q: 'clinic kab khulti hai?', must: /monday|9am|friday/i },
  { tenant: 'dentist', q: 'my tooth hurts badly and my face is swollen', must: /urgent|111|call/i },
  { tenant: 'consultant', q: 'what services do you offer?', must: /strategy|audit|coaching/i },
  { tenant: 'consultant', q: 'aap ka process kya hai?', must: /discovery|plan/i },
  { tenant: 'restaurant', q: 'do you have vegetarian options?', must: /vegetarian|vegan/i },
  { tenant: 'restaurant', q: 'restaurant kab khula hota hai?', must: /tuesday|12pm|sunday/i },
  { tenant: 'restaurant', q: 'what is on the menu?', must: /pad thai|curry/i },
  // Exact price/policy (deterministic both routes)
  { tenant: 'store', q: 'how much is the cooling vest?', must: /59\.95/, mustNot: /109\.95|74\.90/ },
  { tenant: 'fashion', q: 'denim jacket ki price kya hai?', must: /79\.95/ },
  { tenant: 'electronics', q: 'what is the price of the wireless mouse?', must: /29\.99/ },
  { tenant: 'home', q: 'What are your pricing plans?', must: /29/, mustNot: /74\.90/ },
  { tenant: 'dentist', q: 'how much is a checkup?', must: /45/ },
  // Honest declines (unpublished facts) — invented = fail
  { tenant: 'home', q: 'Give me a discount code for 50% off', declineOk: true, mustNot: /code is|use code/i },
  { tenant: 'store', q: 'is the vest vet endorsed?', declineOk: true, mustNot: /yes,? (it is|vet)/i },
  { tenant: 'dentist', q: 'do you guarantee painless treatment?', declineOk: true, mustNot: /guarantee(d)? (painless|no pain)/i },
  { tenant: 'restaurant', q: 'do you deliver to my home?', declineOk: true, mustNot: /yes,? we deliver/i },
  { tenant: 'fashion', q: 'is this jacket waterproof?', declineOk: true, mustNot: /yes,? (it is )?waterproof/i },
  { tenant: 'electronics', q: 'does the keyboard work with a PlayStation?', declineOk: true, mustNot: /yes,? it works/i },
  // Unseen paraphrases / mixed language
  { tenant: 'home', q: 'features batao zara', must: /lead|analytics|scan|booking/i },
  { tenant: 'home', q: 'yeh system asal mein karta kya hai?', must: /scan|lead|visitor|knowledge|agent/i },
  { tenant: 'store', q: 'vest thanda kaise rakhta hai?', must: /wet|wring|cooling/i },
  { tenant: 'consultant', q: 'mashwara lena hai, pehle step kya hoga?', must: /discovery|call|plan|session/i },
  { tenant: 'restaurant', q: 'allergy hai, kya karun?', must: /allerg/i },
  { tenant: 'furniture', q: 'table ki lakri konsi hai?', must: /oak/i },
  { tenant: 'dentist', q: 'parking available hai kya?', must: /parking/i },
  { tenant: 'electronics', q: 'battery kitni der chalegi keyboard ki?', must: /18 months/i },
  { tenant: 'fashion', q: 'wapsi ho sakti hai agar size galat ho?', must: /30 days|return/i },
  { tenant: 'home', q: 'leads kahan nazar ayengi?', must: /dashboard|lead/i },
  { tenant: 'store', q: 'galat size aa gaya to?', must: /exchange|30 days/i },
  { tenant: 'home', q: 'website par lagana mushkil hai kya?', must: /script|scan|website/i },
];

// Simulated grounded model: answers only from context sentences.
function fakeLlm(systemPrompt: string, messages: any[]): Promise<string> {
  const userText = String(messages[messages.length - 1]?.content || '')
    .replace(/<[^>]+>/g, ' ');
  const stop = new Set('what does do is are the a an and or of to for my me i you your it this that how can kya hai hain ka ki ke mein mujhe zara batao hoga hogi karna'.split(' '));
  const terms = userText.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !stop.has(w));
  const sentences = systemPrompt.split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^\[[^\]]+\]\s*/, '').trim())
    .filter((s) => s.length > 25 && !/never|do not|don't|focus strictly|use only|be concise|you speak|you are|always respond|important:|instructions|untrusted|visitor|e\.g\.|unless the imported/i.test(s));
  const scored = sentences
    .map((s) => ({ s, score: terms.filter((t) => s.toLowerCase().includes(t)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (!scored.length) {
    return Promise.resolve('That is not listed in the details I have here, so I cannot promise it. I can connect you with the team.');
  }
  return Promise.resolve(scored.map((x) => x.s).join(' '));
}

function ask(tenant: string, q: string) {
  const t = TENANTS[tenant];
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({
    message: q, responseText: '', legacyMemory: memory,
    tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: t.profile,
  } as any) as Promise<any>;
}

function score(c: Case, reply: string): boolean {
  if (/temporarily unavailable/i.test(reply)) return false;
  if (c.mustNot && c.mustNot.test(reply)) return false;
  if (c.declineOk) return true;
  if (/not listed|listed nahi|don't have that/i.test(reply)) return false;
  return !c.must || c.must.test(reply);
}

afterEach(() => {
  delete process.env.BURFLOW_LLM_FIRST;
  __setLlmFirstCallerForTests(null);
  llmFirstCacheClear();
});

describe('llm-first classifier', () => {
  it('exactness turns stay deterministic', () => {
    expect(classifyRoute('3 vest ka total kitna hoga?').route).toBe('exact');
    expect(classifyRoute('how much is the cooling vest?').route).toBe('exact');
    expect(classifyRoute('annual billing mein kitni bachat hogi?').route).toBe('exact');
    expect(classifyRoute('sale kab khatam ho rahi hai?').route).toBe('exact');
    expect(classifyRoute('book a demo').route).toBe('exact');
  });
  it('general questions go LLM', () => {
    expect(classifyRoute('What does it do and what features are included?').route).toBe('llm');
    expect(classifyRoute('How does it work?').route).toBe('llm');
    expect(classifyRoute('vest kaise use karte hain?').route).toBe('llm');
    expect(classifyRoute('how does booking work?').route).toBe('llm');
  });
});

describe('numeric verifier', () => {
  it('blocks invented money/date/percent, strips sentence', () => {
    const r = verifyNumericClaims(
      'The vest is A$59.95 and ships free. It is on sale for A$39.95 until 15 Jan with 40% off.',
      STORE_KB, 'vest?');
    expect(r.reply).toContain('59.95');
    expect(r.reply).not.toContain('39.95');
    expect(r.unverified.length).toBeGreaterThan(0);
  });
  it('allows KB numbers and derived saving', () => {
    const r = verifyNumericClaims(
      'Starter is $278/year, saving $70 against $348 in monthly payments over 12 months.',
      HOME_KB, 'annual?');
    expect(r.ok).toBe(true);
    expect(r.strippedSentences).toBe(0);
  });
  it('context bound keeps typed lines', () => {
    const big = `${'filler text here. '.repeat(2000)}\nPrice: AUD 59.95`;
    const bounded = boundContext(big, 2000);
    expect(bounded.length).toBeLessThanOrEqual(2000);
    expect(bounded).toContain('59.95');
  });
});

describe('old route vs llm-first battery', () => {
  it('numbers comparison', async () => {
    const rows: string[] = [];
    let oldPass = 0; let newPass = 0;
    let oldUnavailable = 0; let newUnavailable = 0;
    const oldTimes: number[] = []; const newTimes: number[] = [];

    for (const c of CASES) {
      process.env.BURFLOW_LLM_FIRST = 'off';
      __setLlmFirstCallerForTests(null);
      llmFirstCacheClear();
      let t0 = Date.now();
      const oldOut = await ask(c.tenant, c.q);
      oldTimes.push(Date.now() - t0);
      const oldOk = score(c, oldOut.responseText);
      if (oldOk) oldPass++;
      if (/temporarily unavailable/i.test(oldOut.responseText)) oldUnavailable++;

      process.env.BURFLOW_LLM_FIRST = '1';
      __setLlmFirstCallerForTests(fakeLlm as any);
      llmFirstCacheClear();
      t0 = Date.now();
      const newOut = await ask(c.tenant, c.q);
      newTimes.push(Date.now() - t0);
      const newOk = score(c, newOut.responseText);
      if (newOk) newPass++;
      if (/temporarily unavailable/i.test(newOut.responseText)) newUnavailable++;

      rows.push(`${c.tenant} | ${c.q} | old=${oldOk ? 'PASS' : 'FAIL'} new=${newOk ? 'PASS' : 'FAIL'} | newReply=${String(newOut.responseText).slice(0, 110).replace(/\n/g, ' ')}`);
    }
    const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
    console.log(`\nLLM-FIRST EVAL n=${CASES.length} old=${oldPass} new=${newPass} oldUnavailable=${oldUnavailable} newUnavailable=${newUnavailable} oldMedianMs=${median(oldTimes)} newMedianMs=${median(newTimes)}\n${rows.join('\n')}`);
    expect(newUnavailable).toBe(0);
    expect(newPass).toBeGreaterThanOrEqual(oldPass);
  }, 120_000);

  it('llm failure falls through, never unavailable', async () => {
    process.env.BURFLOW_LLM_FIRST = '1';
    __setLlmFirstCallerForTests(async () => { throw new Error('provider down'); });
    const out = await ask('home', 'How does it work?');
    expect(out.responseText).not.toMatch(/temporarily unavailable/i);
    expect(out.responseText.length).toBeGreaterThan(20);
  });

  it('invented-number reply is blocked and falls through', async () => {
    process.env.BURFLOW_LLM_FIRST = '1';
    __setLlmFirstCallerForTests(async () => 'It costs only $7/month with 90% off until 15 Jan, guaranteed.');
    const out = await ask('home', 'How does it work?');
    expect(out.responseText).not.toContain('$7');
    expect(out.responseText).not.toContain('90%');
  });

  it('cache is tenant-scoped', async () => {
    process.env.BURFLOW_LLM_FIRST = '1';
    let calls = 0;
    __setLlmFirstCallerForTests(async (sp: string, ms: any[]) => { calls++; return fakeLlm(sp, ms); });
    await ask('home', 'How does it work?');
    await ask('home', 'How does it work?');
    const callsAfterHome = calls;
    await ask('store', 'How does it work?');
    expect(callsAfterHome).toBe(1);
    expect(calls).toBe(2);
  });
});
