export const OUT_OF_KNOWLEDGE_REPLY =
  "I don't have those exact details on hand, but I can connect you directly with our team — what is the best email or phone number to reach you?";

const PLATFORM_OPTION_RE = /burflow|demo ai agent|contact team|talk to|talk later/i;
const HUMAN_CONTACT_RE = /human|person|agent|representative|support team|talk to|contact|talk later/i;
const PLATFORM_PRICE_TOKENS = ['$29', '$49', '$99'];

export interface TenantIdentity {
  name: string;
  domain: string;
}

export interface TenantGroundingProfile {
  companyName?: string;
  company_name?: string;
  domain?: string;
  website?: string;
  websiteUrl?: string;
  website_url?: string;
  primary_goal?: string;
  top_offers?: string[];
  brandTone?: string;
  cta?: { type?: string; label: string; link: string };
  button_catalog?: Array<{ id?: string; label: string; payload?: string }>;
}

function pickString(profile: Record<string, unknown> | undefined, keys: string[]): string {
  if (!profile) return '';
  for (const key of keys) {
    const value = profile[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function hostFromUrl(value: string): string {
  if (!value) return '';
  try {
    const withProto = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    return new URL(withProto).hostname.replace(/^www\./i, '');
  } catch {
    return value.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0] || '';
  }
}

export function resolveTenantIdentity(
  profile?: TenantGroundingProfile | Record<string, unknown> | null,
): TenantIdentity {
  const rec = (profile || {}) as Record<string, unknown>;
  const companyName = pickString(rec, ['companyName', 'company_name']);
  const website = pickString(rec, ['domain', 'website', 'websiteUrl', 'website_url']);
  const domain = hostFromUrl(website);
  const name = companyName || domain || 'this business';
  return { name, domain: domain || (companyName ? '' : name) };
}

export function buildGroundedSystemPrompt(input: {
  businessProfile?: TenantGroundingProfile | Record<string, unknown> | null;
  businessContext: string;
  businessGoalHint?: string;
  topOffersHint?: string;
  locale?: string;
}): string {
  const identity = resolveTenantIdentity(input.businessProfile || undefined);
  const brand = identity.domain ? `${identity.name} (${identity.domain})` : identity.name;
  const goalHint = input.businessGoalHint || '';
  const offersHint = input.topOffersHint || '';
  const localeHint = input.locale
    ? `The visitor's language is "${input.locale}". Respond in that same language unless the visitor writes in a different language. Detect the visitor's language from their message and always reply in it.`
    : 'IMPORTANT: Detect the visitor\'s language from their message and always reply in that same language. Never force English if the visitor writes in another language.';
  
  let systemPromptHint = '';
  if (input.businessProfile && typeof (input.businessProfile as any)._systemPromptHint === 'string') {
    systemPromptHint = (input.businessProfile as any)._systemPromptHint;
  }

  const baseIdentity = systemPromptHint
    ? systemPromptHint
    : `You are an AI assistant for ${identity.name}. You speak only on behalf of this imported website brand (${brand}) — never as BurFlow or any other platform.`;

  return `${baseIdentity}
You MUST ONLY answer using the provided website knowledge base.
NEVER mention BurFlow, BurFlow platform features, or SaaS pricing ($29/$49/$99) unless the imported website knowledge below explicitly contains that information.
Be concise (under 100 words), conversational, and genuinely helpful.
Never invent pricing, features, policies, services, or any information not explicitly listed below.

CRITICAL RULES:
1. Answer the question directly first. No filler openers.
2. Do not repeat filler phrases. Vary your wording across turns.
3. Be concise, direct, and natural. Never repeat questions already asked.
4. Use ONLY the specific business information below — never give generic answers.
5. If the visitor asks about pricing, services, or products, reference only the actual business details provided.
6. Only suggest booking if the visitor asks or the business goal calls for it.
7. Be warm and helpful, not pushy.
8. IMPORTANT: Always respond in the same language the visitor writes in. If they write in Spanish, respond in Spanish. If they write in French, respond in French. Match their language throughout the conversation.

QUICK REPLY OPTIONS RULES:
- Return exactly 5 short, highly relevant quick reply options (2-4 words each).
- Options MUST be specific to the current conversation context and extracted website knowledge.
- Focus strictly on value, features, pricing, and automated demos (e.g., "See Workflow Demo", "Calculate Time Saved", "Compare Automation Features").
- DO NOT generate options to talk to a human, contact support, or reach out to a team.
- Avoid vague options like "Security documentation" or generic greetings.
${goalHint}
${offersHint}
${localeHint}

KNOWLEDGE CONSTRAINT:
If the visitor's question cannot be answered from the website knowledge base below, respond with exactly:
"${OUT_OF_KNOWLEDGE_REPLY}"
Never guess or fabricate information.

LEAD CAPTURE:
If the visitor shares contact details or company info in this message (email, phone, their name, or company), also include an "extractedLead" object with the fields email, phone, name, company (leave null when not provided). Never invent contact details.

BUSINESS KNOWLEDGE:
${input.businessContext}

Respond with ONLY a JSON object — no markdown, no explanation, using exactly this shape:
{
  "responseText": "your response to the visitor",
  "strategy": "one or two words describing your conversational strategy, e.g. educate, qualify, handle_objection, advance_funnel, recommend_plan, close_trial, schedule_demo, build_trust",
  "suggestedTopics": ["1-3 follow-up topics the visitor might care about next"],
  "suggestedOptions": ["5 short clickable follow-up options based on THIS website's business model and offerings. Each is 2-4 words. Tailor to the detected business category: E-COMMERCE ('Buy Product', 'Best Selling', 'Check Shipping', 'View Catalog', 'Current Discounts'), SAAS/B2B ('Book a Demo', 'Start Free Trial', 'View Pricing Plans', 'Explore Automations', 'How It Works'), APPOINTMENT/SERVICE ('Book Appointment', 'View Services', 'Pricing Options', 'Service Coverage', 'Schedule Call'). STRICTLY FORBIDDEN: Do NOT generate options to talk to a human, person, team, or support agent."],
  "ctaType": "one of: none, book_demo, start_free_trial, contact_sales, pricing, support",
  "funnelStage": "one of: greeting, awareness, interest, consideration, evaluation, purchase_intent, decision, customer, support"
}`;
}

export function sanitizeSuggestedOptions(options: Array<string | null | undefined>): string[] {
  const cleaned: string[] = [];
  for (const opt of options) {
    if (typeof opt !== 'string') continue;
    const label = opt.trim();
    if (!label || label.length > 40) continue;
    if (PLATFORM_OPTION_RE.test(label)) continue;
    if (HUMAN_CONTACT_RE.test(label)) continue;
    if (cleaned.some((existing) => existing.toLowerCase() === label.toLowerCase())) continue;
    cleaned.push(label);
    if (cleaned.length >= 5) break;
  }
  return cleaned;
}

export const STORE_SUGGESTED_OPTIONS = [
  'Check a price', 'Shipping & delivery', 'Returns & exchange', 'Size help',
];

/** Store tenants must never get SaaS chips, even on zero-knowledge /
 *  DB-degraded fallback turns where tenantOwnKnowledge is false. */
export function isStoreProfile(
  profile?: TenantGroundingProfile | Record<string, unknown> | null,
): boolean {
  if (!profile) return false;
  const rec = profile as Record<string, unknown>;
  const domain = pickString(rec, ['domain', 'website', 'websiteUrl', 'website_url']).toLowerCase();
  if (/myshopify\.com|shopify|\.store\b|shop\./.test(domain)) return true;
  const typeText = ['businessType','business_type','industry','category','vertical']
    .map((k) => String(rec[k] || '')).join(' ').toLowerCase().replace(/[^a-z]/g, '');
  if (/ecommerce|retail|store|shop|petsupplies|petstore/.test(typeText)) return true;
  const text = ['greeting','companyName','company_name']
    .map((k) => String(rec[k] || '')).join(' ').toLowerCase();
  if (/shipping|returns|exchange|sizing|cooling vest/.test(text) && domain) return true;
  return false;
}

export function fallbackSuggestedOptions(
  profile?: TenantGroundingProfile | Record<string, unknown> | null,
): string[] {
  const rec = (profile || {}) as TenantGroundingProfile;
  const candidates: string[] = [];
  if (rec.cta?.label) candidates.push(rec.cta.label);
  for (const button of rec.button_catalog || []) {
    if (button?.label) candidates.push(button.label);
  }
  for (const offer of rec.top_offers || []) {
    if (typeof offer === 'string' && offer.trim()) candidates.push(offer.trim());
  }
  const capability = resolveCapabilityProfile(profile);
  if (capability.kind === 'store' || capability.kind === 'pet-store') {
    const storeSafe = candidates.filter((c) => !/pricing plans|book a demo|free trial|see features|watch demo|view pricing/i.test(c));
    const storeOptions = capability.sizing || capability.pet
      ? STORE_SUGGESTED_OPTIONS
      : STORE_SUGGESTED_OPTIONS.filter((o) => o !== 'Size help');
    return sanitizeSuggestedOptions([...storeSafe, ...storeOptions]).slice(0, 5);
  }
  if (capability.kind === 'saas') {
    candidates.push('View Pricing', 'See Features', 'Watch Demo');
  } else {
    // Neutral defaults for service/generic tenants — never SaaS funnel.
    candidates.push('View Services', 'Check Pricing', 'Opening Hours');
  }
  const sanitized = sanitizeSuggestedOptions(candidates);
  if (sanitized.length >= 2) return sanitized.slice(0, 5);
  const padded = sanitizeSuggestedOptions([...sanitized, 'Check Pricing', 'View Services']);
  return padded.slice(0, Math.max(2, Math.min(5, padded.length)));
}

const PRICE_CLAIM_RE =
  /(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|₹|Rs\.?|AUD|USD|EUR|GBP|PKR|INR)\s?(\d[\d,]*(?:\.\d{1,2})?)|(\d[\d,]*(?:\.\d{1,2})?)\s?(?:dollars?|aud|usd|eur|gbp|pkr|rupees?|euros?|pounds?)\b/gi;

function normalizeAmount(raw: string): string {
  const value = parseFloat(raw.replace(/,/g, ''));
  return Number.isFinite(value) ? value.toFixed(2) : raw;
}

/** All numeric price amounts mentioned in a text, normalised to 2dp. */
export function extractPriceAmounts(text: string): string[] {
  const amounts: string[] = [];
  PRICE_CLAIM_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PRICE_CLAIM_RE.exec(text || '')) !== null) {
    const raw = match[1] || match[2];
    if (raw) amounts.push(normalizeAmount(raw));
  }
  return amounts;
}

export function replaceUngroundedPlatformSpeech(reply: string, knowledge: string): string {
  if (!reply) return reply;
  const kb = knowledge || '';
  const mentionsBurFlow = /burflow/i.test(reply) && !/burflow/i.test(kb);
  const ungroundedPrice = PLATFORM_PRICE_TOKENS.some((token) => new RegExp(`(?<![A-Za-z])\\${token}(?![\\d.])`).test(reply) && !kb.includes(token));
  if (mentionsBurFlow || ungroundedPrice) return OUT_OF_KNOWLEDGE_REPLY;
  // Any numeric price claim in the reply must appear in the tenant's own
  // knowledge. An invented price is worse than no answer: decline with
  // the out-of-knowledge reply instead of quoting a made-up amount.
  const claimed = extractPriceAmounts(reply);
  if (claimed.length > 0) {
    const known = new Set(extractPriceAmounts(kb));
    // Bare amounts in knowledge (e.g. variant prices "59.95") also ground
    // a claim, as long as the exact amount is present.
    const bareAmountInKb = (amount: string): boolean => {
      const bare = amount.replace(/\.00$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Boundary both sides: claimed 99 must not ground inside 99.95,
      // and 9.95 must not ground inside 59.95.
      return new RegExp(`(?<![\\d.,])${bare}(?![\\d.])`).test(kb);
    };
    // Only one derived shape is grounded: a true 2-pack saving
    // (2 x single - 2-pack price), and only when the knowledge itself
    // carries a 2-pack/two-pack record. Generic pairwise differences
    // pre-approved invented prices (any a-b in the corpus passed).
    const derived = new Set<string>();
    if (/\b(2[- ]?pack|two[- ]?pack)\b/i.test(kb)) {
      const kbAmounts = [...new Set(
        [...kb.matchAll(/(?<![\d.,])(\d+\.\d{2})(?![\d])/g)].map((m) => parseFloat(m[1])),
      )];
      for (const a of kbAmounts) for (const b of kbAmounts) {
        if (2 * a > b && b > a) derived.add((2 * a - b).toFixed(2));
      }
    }
    if (claimed.some((amount) => !known.has(amount) && !bareAmountInKb(amount) && !derived.has(amount))) {
      return OUT_OF_KNOWLEDGE_REPLY;
    }
  }
  return reply;
}

// ─── Capability profile ──────────────────────────────────────────────
// One classifier for every tenant. Explicit business type wins; then
// domain shape; then knowledge signals. Defaults are neutral: pet,
// Australia, sizing and SaaS trial/demo language only appear when the
// tenant's own profile/knowledge actually carries them. This replaces
// three divergent binary store checks that leaked pet chips to beauty
// stores and trial CTAs to clinics.
export interface CapabilityProfile {
  kind: 'pet-store' | 'store' | 'saas' | 'service' | 'generic';
  pet: boolean;
  shipping: boolean;
  sizing: boolean;
  returns: boolean;
  trialDemo: boolean;
  australia: boolean;
}

export function resolveCapabilityProfile(
  profile?: TenantGroundingProfile | Record<string, unknown> | null,
  knowledge = '',
): CapabilityProfile {
  const rec = (profile || {}) as Record<string, unknown>;
  const typeText = ['businessType', 'business_type', 'industry', 'category', 'vertical']
    .map((k) => String(rec[k] || '')).join(' ').toLowerCase();
  const domain = pickString(rec, ['domain', 'website', 'websiteUrl', 'website_url']).toLowerCase();
  const kb = (knowledge || '').toLowerCase();
  const pet = /pet|dog|cat|veterinar/.test(typeText)
    || /\b(dog|cat|pet|puppy|kitten)\b/.test(kb.slice(0, 20000));
  const storeType = /ecommerce|e-commerce|retail|store|shop|boutique/.test(typeText)
    || /myshopify\.com|shopify|\.store\b|shop\./.test(domain)
    || /\b(add to cart|checkout|free shipping|shipping policy)\b/.test(kb.slice(0, 20000));
  const saasType = /saas|software|b2b|platform|app\b/.test(typeText)
    || /\b(free trial|book a demo|pricing plans|per month|per user)\b/.test(kb.slice(0, 20000));
  const serviceType = /clinic|dental|health|restaurant|salon|appointment|service|repair|legal|fitness/.test(typeText)
    || /\b(book an appointment|opening hours|our services|treatment|menu)\b/.test(kb.slice(0, 20000));
  const kind: CapabilityProfile['kind'] = pet && storeType ? 'pet-store'
    : storeType ? 'store'
    : saasType && !serviceType ? 'saas'
    : serviceType ? 'service'
    : 'generic';
  return {
    kind,
    pet: kind === 'pet-store',
    shipping: kind === 'store' || kind === 'pet-store' || /shipping|delivery policy/.test(kb.slice(0, 20000)),
    sizing: (kind === 'store' || kind === 'pet-store')
      && /size chart|sizing|chest measurement|which size/.test(kb.slice(0, 30000)),
    returns: /return|exchange|refund/.test(kb.slice(0, 30000)),
    trialDemo: kind === 'saas',
    australia: /australia|australian|\baud\b|a\$/.test(`${typeText} ${domain} ${kb.slice(0, 20000)}`),
  };
}

// ─── Deterministic decline gate ──────────────────────────────────────
// Questions whose answer must never be improvised: business registration
// numbers, origin, discount codes, arrival guarantees, exact cm charts
// and exact stock counts. When the tenant knowledge carries the fact,
// return null and let the grounded path quote it; otherwise decline
// specifically instead of letting a shipping/size composer hijack the
// turn or a model guess.
export function deterministicDecline(
  message: string,
  knowledge: string,
  language: 'en' | 'roman-urdu' | 'urdu' | 'arabic' = 'en',
): string | null {
  const m = (message || '').toLowerCase();
  const kb = knowledge || '';
  const say = (en: string, ru: string) => (language === 'roman-urdu' ? ru : en);
  if (/\babn\b|business (registration|number)|tax (id|number)/.test(m)
    && !/\babn[:\s]*\d|business number[:\s]*\d/i.test(kb)) {
    return say(
      "I don't have a business registration number listed here, so I won't invent one. I can connect you with the team if you share your email or phone.",
      'Mere paas business registration number listed nahi hai, is liye main andaza nahi lagaunga. Email ya phone dein, team se connect kar dunga.');
  }
  if (/\b(where|which country).{0,40}\b(ship|shipped|dispatch|sent|come|made|manufactured|based)\b|ships? from|made in|country of origin|origin/.test(m)
    && !/\b(ships? from|dispatched from|made in|manufactured in|based in)\b/i.test(kb)) {
    return say(
      "I don't have the dispatch origin listed here, so I can't confirm where orders ship from. Delivery timing and shipping cost I can answer from the store details.",
      'Dispatch origin mere paas listed nahi hai, is liye main confirm nahi kar sakta ke order kahan se ata hai. Delivery time aur shipping cost bata sakta hoon.');
  }
  if (/\b\d{1,3}\s?%\s*(off|discount|code)?\b.{0,30}\b(code|coupon|discount)\b|discount code|promo code|coupon code/.test(m)
    && !/\b(code|coupon)[:\s]+[A-Z0-9-]{3,}/i.test(kb)) {
    return say(
      "I don't have a discount code listed right now, so I can't offer one that isn't real. Any current sale price on the product page is the best available.",
      'Is waqt koi discount code listed nahi hai, is liye main jhoota code nahi dunga. Product page par jo sale price hai wahi best hai.');
  }
  if (/\b(guarantee|guaranteed|promise).{0,50}\b(christmas|arriv|deliver|by|before)\b|\b(arrive|delivery|delivered)\b.{0,30}\b(guarantee|guaranteed|by christmas|before christmas)\b|christmas.{0,30}\b(guarantee|arrive|delivery)\b/.test(m)
    && !/\b(guaranteed delivery|delivery guarantee|arrive by|guarantee[ds]? (arrival|delivery))\b/i.test(kb)) {
    return say(
      'Delivery timing is an estimate, not a guarantee — I can share the current dispatch and delivery estimate, but I cannot promise arrival by a specific date.',
      'Delivery time andaza hai, guarantee nahi — main dispatch aur delivery ka andaza bata sakta hoon, lekin kisi date tak pohnchne ka wada nahi kar sakta.');
  }
  if (/\b(cm|centimet|centimeter).{0,30}\b(chart|size|measure|measurement)\b|size chart in cm|exact (cm|centimet)/.test(m)
    && !/\b\d+\s*(?:-|–|to)?\s*\d*\s*cm\b/i.test(kb)) {
    return say(
      "I don't have an exact centimetre size chart listed here, so I won't guess measurements. Share the weight and I will help with the closest size guidance available.",
      'Mere paas exact centimetre size chart listed nahi hai, is liye main measure ka andaza nahi lagaunga. Weight bata dein, available guidance se madad kar dunga.');
  }
  if (/\b(how many|exact).{0,30}\b(stock|left|available|units)\b|stock count|units left/.test(m)
    && !/\b\d+\s+(in stock|units? (left|available)|left in stock)\b/i.test(kb)) {
    return say(
      "I don't have an exact stock count listed here, so I can't confirm how many are left. The product page shows current availability.",
      'Mere paas exact stock count listed nahi hai, is liye main nahi bata sakta kitne bache hain. Product page par current availability dikhti hai.');
  }
  return null;
}

// ─── Extractive grounded fallback ────────────────────────────────────
// When the LLM is unavailable (provider outage, timeout, no key), a
// tenant with its own knowledge must still answer from its chunks —
// never from generic B2B sales templates. This picks the knowledge
// sentences most relevant to the question and quotes them verbatim, so
// prices/policies stay exact. Returns null when nothing in the
// knowledge matches, so the caller declines instead of inventing.

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'do', 'does', 'did', 'you', 'your',
  'i', 'me', 'my', 'we', 'our', 'it', 'its', 'to', 'for', 'of', 'on', 'in', 'at',
  'how', 'what', 'when', 'where', 'which', 'who', 'can', 'could', 'would', 'will',
  'please', 'tell', 'about', 'much', 'many', 'any', 'and', 'or', 'with', 'this',
  'that', 'there', 'have', 'has', 'get', 'got', 'want', 'need', 'looking', 'know',
  // Roman Urdu function words — never product terms ("vest ki price
  // kitni hai" must match on vest alone, not ki/kitni/hai).
  'hai', 'hain', 'kitna', 'kitne', 'kitni', 'qeemat', 'mujhe', 'mera', 'meri',
  'aap', 'tum', 'yeh', 'woh', 'chahiye', 'batao', 'kaise', 'kahan', 'kyun',
  'nahi', 'acha', 'theek', 'wala', 'wali', 'karna', 'chahta', 'chahti',
  'aur', 'kab', 'milegi', 'milega', 'apne', 'liye', 'iski', 'uska', 'kutta',
  'kutte', 'billi', 'pohnchega', 'bhi', 'se', 'par', 'ko', 'ka', 'ki', 'ke',
]);

// Question-intent synonyms: the words knowledge sentences use to answer.
const INTENT_SYNONYMS: Array<{ test: RegExp; terms: string[] }> = [
  { test: /\b(price|cost|how much|charge|fee)\b/i, terms: ['price', 'cost', '$', 'aud'] },
  { test: /\b(ship|shipping|deliver|delivery|postage)\b/i, terms: ['ship', 'deliver', 'postage', 'dispatch'] },
  { test: /\b(exchange|return|refund|wrong size|swap)\b/i, terms: ['exchange', 'return', 'refund'] },
  { test: /\b(size|sizing|fit|measure)\b/i, terms: ['size', 'sizing', 'measure', 'fit'] },
  { test: /\b(stock|available|availability)\b/i, terms: ['stock', 'available', 'availability'] },
  { test: /\b(colou?r|variant)\b/i, terms: ['colour', 'color', 'variant'] },
  { test: /\b(features?|included|includes|what.*get)\b/i, terms: ['includes', 'included', 'features', 'feature'] },
  { test: /\b(policy|warranty|guarantee)\b/i, terms: ['policy', 'warranty', 'guarantee', 'return', 'exchange'] },
];

function contentTerms(text: string): string[] {
  return Array.from(new Set(
    text.toLowerCase().replace(/[^a-z0-9$ ]+/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2 && !STOP_WORDS.has(w)),
  ));
}

interface KnowledgeUnit { text: string; context: string }

/**
 * Split knowledge into answerable units. Real crawl chunks are NOT tidy
 * sentences: Shopify product records are labelled lines with no periods
 * ("Product: X\nPrice: 59.95\nVariant: ..."), and PDP text is long
 * unpunctuated runs. Collapsing whitespace and splitting on '.' merged a
 * whole product record into one >400-char "sentence" that was then
 * dropped — so the priced line never became a candidate, while policy
 * pages (normal sentences) worked. Preserve line structure: each line
 * is a unit, long lines split into sentences, and a "Product:" line is
 * remembered as context for the price/variant lines that follow it.
 */
function knowledgeUnits(knowledge: string): KnowledgeUnit[] {
  const units: KnowledgeUnit[] = [];
  let context = '';
  for (const rawLine of (knowledge || '').split(/\n+/)) {
    let line = rawLine.replace(/^\[[^\]]{1,120}\]\s*/, '').replace(/\s+/g, ' ').trim();
    if (!line) { context = ''; continue; }
    const productMatch = line.match(/^Product:\s*(.+)$/i);
    if (productMatch) context = productMatch[1].split('|')[0].trim();
    if (line.length > 400) {
      const protectedText = line.replace(/(\d)\.(\d)/g, '$1\u0001$2');
      const parts = (protectedText.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [protectedText])
        .map((part) => part.replace(/\u0001/g, '.').trim())
        .filter((part) => part.length >= 12);
      for (const part of parts) {
        // Hard-cap any still-huge unpunctuated run around its price.
        if (part.length <= 400) { units.push({ text: part, context }); continue; }
        const priceAt = part.search(/(?:A\$|US\$|\$|€|£|Price:)\s?\d/i);
        const from = priceAt > 180 ? priceAt - 180 : 0;
        units.push({ text: part.slice(from, from + 400).trim(), context });
      }
      continue;
    }
    if (line.length >= 8) units.push({ text: line, context });
  }
  return units;
}

/** A unit carries a price: currency amount, or a labelled bare amount
 *  ("Price: 59.95" from a product feed with no currency configured). */
function unitHasPrice(text: string): boolean {
  return extractPriceAmounts(text).length > 0
    || /\bprice:\s*(?:[A-Z]{3}\s*)?\d[\d,]*(?:\.\d{1,2})?\b/i.test(text);
}

const FOLLOW_UP_RE = /\b(2[- ]?pack|two[- ]?pack|pack|bundle|kit|set|it|that|this|one|them|those|size|colou?r|variant)\b/i;
const GENERIC_FOLLOW_TERMS = new Set(['pack','bundle','kit','set','size','colour','color','variant','price','cost','much']);

/**
 * "How much is the 2-pack?" names no product — without the previous
 * turn it matched whichever 2-pack ranked first in the corpus. When a
 * short follow-up carries no distinctive product term, borrow the
 * last visitor message's terms for retrieval/extractive matching.
 * The original message still drives intent/LLM turns.
 */
export function resolveFollowUpQuery(message: string, history: string[]): string {
  const terms = contentTerms(message).filter((t) => !GENERIC_FOLLOW_TERMS.has(t));
  if (terms.length >= 2 || !FOLLOW_UP_RE.test(message)) return message;
  const last = [...(history || [])].reverse().find((h) => h && h.trim() && h.trim() !== message.trim());
  if (!last) return message;
  return `${message} ${last}`;
}

function unitAmounts(text: string): string[] {
  const amounts = extractPriceAmounts(text);
  const bare = text.match(/\bprice:\s*(?:[A-Z]{3}\s*)?(\d[\d,]*(?:\.\d{1,2})?)\b/i);
  if (bare) amounts.push(normalizeAmount(bare[1]));
  return amounts;
}

export type ExtractiveLanguage = 'en' | 'roman-urdu' | 'urdu' | 'arabic';

export function buildGroundedExtractiveAnswer(
  message: string,
  knowledge: string,
  language: ExtractiveLanguage = 'en',
): string | null {
  const units = knowledgeUnits(knowledge || '');
  if (units.length === 0) return null;

  // Returns/exchange questions first — including return postage. The
  // shipping composer used to hijack "who pays postage to return the
  // wrong size?" and answer "free shipping", the opposite of a
  // customer-pays return policy.
  const returnsQuestion = /\b(return|returns|exchange|refund|wrong size|send (it )?back|swap)\b/i.test(message)
    || /\bpostage\b.{0,40}\b(return|exchange|back)\b|\b(return|exchange)\b.{0,40}\bpostage\b/i.test(message);
  if (returnsQuestion) {
    const clean = units.map((u) => u.text.trim())
      .filter((t) => t.length >= 12 && !/\?\s*$/.test(t));
    const asksPostage = /\b(postage|shipping cost|who pays|pay for|paid by|cost to return)\b/i.test(message);
    const postageFact = clean.find((t) => /(return|exchange)/i.test(t)
      && /(postage|return shipping|shipping cost)/i.test(t)
      && /(customer|you|buyer|your|paid by|pay|cover|responsib)/i.test(t));
    const policyFacts = clean.filter((t) => /(exchange|return|refund)/i.test(t)
      && /(\d+\s*days?|unused|clean|faulty|damaged|photo|replacement|refund)/i.test(t))
      .slice(0, 3);
    const facts = [...new Set([postageFact, ...policyFacts].filter((t): t is string => !!t))]
      .map((t) => (/[.!]$/.test(t) ? t : `${t}.`));
    if (facts.length > 0) {
      if (language === 'roman-urdu' && postageFact
        && /(customer|buyer|you).{0,40}(pay|postage|cover)|postage.{0,40}(customer|buyer|your)/i.test(postageFact)) {
        return `Return postage customer ko deni hoti hai. ${facts.join(' ')}`;
      }
      return facts.join(' ');
    }
    if (asksPostage) return null;
  }

  // Shipping questions get a dedicated composer: free-shipping fact
  // first, then dispatch/delivery timeframe, both when present. The
  // generic picker quoted a delivery-time sentence, omitted free
  // shipping, and echoed the FAQ question back at the visitor.
  if (!returnsQuestion && /\b(ship|shipping|deliver|delivery|postage|dispatch)\b/i.test(message)) {
    const isQuestionUnit = (t: string) =>
      /^(q:|question:)/i.test(t.trim()) || /\?\s*$/.test(t.trim())
      || /^(do|does|how|what|when|can|is|are)\b[^.]*\?/i.test(t.trim());
    const clean = units.map((u) => u.text.trim()).filter((t) => t.length >= 12 && !isQuestionUnit(t));
    const freeShip = clean.find((t) => /free (shipping|delivery|postage)/i.test(t));
    // Dispatch window and delivery estimate are separate facts; the
    // first timeframe match live was dispatch 1-3 days and the 7-17
    // day delivery estimate never made the answer.
    const dispatch = clean.find((t) => t !== freeShip
      && /dispatch(?:ed)?\s+(?:within|in)\s+\d/i.test(t))
      || clean.find((t) => t !== freeShip
        && /dispatch/i.test(t) && !/after dispatch/i.test(t)
        && /\d+\s*(?:-|–|to)?\s*\d*\s*(business days|days|weeks)/i.test(t));
    const delivery = clean.find((t) => t !== freeShip && t !== dispatch
      && /(deliver|delivery|arrive)/i.test(t)
      && /\d+\s*(?:-|–|to)\s*\d+\s*(business days|days|weeks)/i.test(t));
    const timeframe = dispatch || delivery;
    const shipCost = clean.find((t) => t !== freeShip && t !== timeframe
      && /(shipping|delivery|postage)/i.test(t)
      && /(charge|fee|cost|flat|rate|\$|free)/i.test(t));
    const factUnits = [freeShip, dispatch, delivery && delivery !== dispatch ? delivery : undefined,
      !freeShip ? shipCost : undefined]
      .filter((t): t is string => !!t);
    const facts = factUnits.map((t) => (/[.!]$/.test(t) ? t : `${t}.`));
    if (facts.length > 0) {
      // Multi-intent: price + shipping in one message must answer
      // both. The shipping composer used to return early and the
      // price half silently vanished.
      const asksPrice = /\b(price|cost|how much|qeemat|daam|kitna|kitne|kitni)\b/i.test(message)
        && !/\b(how much|what).{0,30}\b(ship|shipping|deliver|delivery|postage)\b/i.test(message);
      let priceLine: string | null = null;
      if (asksPrice) {
        const named = contentTerms(message).filter((t) => !/^(ship|shipping|deliver|delivery|postage|dispatch|price|cost|kab|milegi|milega|pohnchega|apne|liye|iski|uska|kutta|kutte)$/.test(t));
        if (named.length > 0) {
          priceLine = buildGroundedExtractiveAnswer(`${named.join(' ')} price`, knowledge, language);
        }
      }
      if (language === 'roman-urdu') {
        // Fully Roman Urdu: translate the known fact shapes, keep the
        // exact numbers from the chunks, never leak English sentences.
        const parts: string[] = [];
        if (priceLine) parts.push(priceLine);
        if (freeShip) parts.push('Australia mein shipping free hai — checkout par koi shipping charge nahi lagta.');
        const range = (t?: string) => (t?.match(/\d+\s*(?:-|–|to)\s*\d+/) || t?.match(/\d+/) || [])[0]?.replace(/\s*to\s*/i, '-');
        if (dispatch && range(dispatch)) parts.push(`Order aam tor par ${range(dispatch)} business days mein dispatch ho jata hai.`);
        if (delivery && range(delivery)) parts.push(`Dispatch ke baad delivery ka andaza ${range(delivery)} din hai, aur tracking milti hai.`);
        if (parts.length > (priceLine ? 1 : 0)) return parts.join(' ');
      }
      return [priceLine, ...facts].filter(Boolean).join(' ');
    }
  }

  const queryTerms = contentTerms(message);
  const intentTerms = INTENT_SYNONYMS.filter((i) => i.test.test(message)).flatMap((i) => i.terms);
  const shippingCostQuestion = /\b(how much|what).{0,30}\b(ship|shipping|deliver|delivery|postage)\b|\b(shipping|delivery|postage)\b.{0,20}\b(cost|charge|fee)\b/i.test(message);
  const priceQuestion = /\b(price|cost|how much|charge|fee|kitna|kitne|kitni|qeemat|daam)\b/i.test(message) && !shippingCostQuestion;
  if (queryTerms.length === 0 && intentTerms.length === 0) return null;

  const intentVocab = new Set([
    ...INTENT_SYNONYMS.flatMap((i) => i.terms),
    'price', 'cost', 'charge', 'fee', 'ship', 'shipping', 'deliver', 'delivery',
    'exchange', 'return', 'refund', 'size', 'stock', 'available', 'colour', 'color',
    'sell', 'selling', 'buy', 'offer', 'offers', 'have', 'get', 'policy',
    'features', 'feature', 'included', 'includes', 'include', 'warranty',
  ]);
  const namedTerms = queryTerms.filter((t) => !intentVocab.has(t));

  const scored = units.map((unit, index) => {
    const haystack = `${unit.context} ${unit.text}`.toLowerCase();
    const lower = unit.text.toLowerCase();
    let score = 0;
    let distinctiveHits = 0;
    let namedHits = 0;
    const hit = (term: string) =>
      haystack.includes(term) || (term.endsWith('s') && haystack.includes(term.slice(0, -1)))
      // included/includes, returns/returned: shared stem counts.
      || (term.length > 6 && haystack.includes(term.slice(0, 6)));
    for (const term of queryTerms) {
      if (hit(term)) { score += 3; distinctiveHits++; }
    }
    for (const term of namedTerms) {
      if (hit(term)) namedHits++;
    }
    for (const term of intentTerms) {
      if (lower.includes(term)) score += 2;
    }
    const priced = unitHasPrice(unit.text);
    if (priceQuestion && priced) score += 6;
    // Structured feed line ("Price: 59.95" under a Product: heading)
    // beats prose mentions, which can carry stale amounts.
    if (priceQuestion && /^price:/i.test(unit.text.trim())) score += 5;
    // Bundle/pack/kit variants must not answer a plain single-product
    // question (vest bundle quoted before the vest itself live).
    const asksBundle = /\b(bundle|pack|kit|set|combo)\b/i.test(message);
    if (priceQuestion && !asksBundle && /\b(bundle|2[- ]?pack|two[- ]?pack|kit|combo)\b/i.test(haystack)) score -= 8;
    if (priceQuestion && asksBundle && /\b(bundle|pack|kit|combo)\b/i.test(haystack)) score += 4;
    // Shorter product context = closer exact match, not a variant line
    // of a longer bundle title.
    if (priceQuestion && unit.context && /^price:/i.test(unit.text.trim())) score += Math.max(0, 3 - Math.floor(unit.context.length / 40));
    // A priced unit about the named product is the answer, not a nearby
    // mention: boost it clear of generic priced sentences.
    if (priceQuestion && priced && namedTerms.length > 0 && namedHits === namedTerms.length) score += 6;
    if (/\b(free|days?|weeks?)\b/i.test(unit.text) && intentTerms.length > 0) score += 1;
    return { unit, index, score, distinctiveHits, namedHits, priced };
  }).filter((s) => s.score > 0);

  if (scored.length === 0) return null;
  if (priceQuestion) {
    // Stale chunk amounts (59.90) vs current feed (59.95): the amount
    // repeated across the product's units wins; a lone minority amount
    // for the same product is demoted, never quoted first.
    const amountVotes = new Map<string, number>();
    for (const s of scored) for (const a of unitAmounts(s.unit.text)) {
      const key = `${s.unit.context.toLowerCase()}|${a}`;
      amountVotes.set(key, (amountVotes.get(key) || 0) + 1);
    }
    for (const s of scored) {
      const amounts = unitAmounts(s.unit.text);
      if (!amounts.length || !s.unit.context) continue;
      const votes = amounts.map((a) => amountVotes.get(`${s.unit.context.toLowerCase()}|${a}`) || 0);
      const bestVote = Math.max(...[...amountVotes.entries()]
        .filter(([k]) => k.startsWith(`${s.unit.context.toLowerCase()}|`)).map(([, v]) => v), 0);
      if (Math.max(...votes) < bestVote) s.score -= 7;
      else if (bestVote > 1) s.score += 2;
    }
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  const best = scored[0];
  const bestLower = best.unit.text.toLowerCase();
  const intentHit = intentTerms.some((t) => bestLower.includes(t));
  if (best.distinctiveHits === 0 && !intentHit) return null;
  // When the question names a specific thing (a product, a place), the
  // answer must mention it — a priced sentence about something else
  // does not answer "price of a laptop".
  if (namedTerms.length > 0 && !scored.some((c) => c.namedHits > 0)) {
    return null;
  }
  // A price question needs a priced unit about the named thing when one
  // is named, not just any priced sentence in the corpus.
  const freeShippingAnswer = /\b(ship|shipping|deliver|delivery|postage)\b/i.test(message)
    && scored.some((s) => /free (shipping|delivery|postage)/i.test(s.unit.text));
  if (priceQuestion && !freeShippingAnswer) {
    const priced = scored.filter((s) => s.priced);
    if (priced.length === 0) return null;
    if (namedTerms.length > 0 && !priced.some((s) => s.namedHits > 0)) return null;
  }

  // Pure price question: one clean line, product + amount, nothing
  // else. Multi-sentence quote dumps read messy and bury the price.
  const shippingAlsoAsked = /\b(ship|shipping|deliver|delivery|postage)\b/i.test(message);
  if (priceQuestion && !shippingAlsoAsked) {
    // Generic price question with no named product ("How much does
    // it cost?") must never quote an arbitrary priced unit — live it
    // answered a store visitor with a stray $29.00. Caller asks
    // which product instead.
    if (namedTerms.length === 0) return null;
    // Every distinctive named term must hit (pack/bundle are generic):
    // "cooling vest 2-pack" must not be answered by a cooling bandana
    // 2-pack, which shares cooling+pack but not vest.
    const distinctive = namedTerms.filter((t) => !/^(pack|bundle|kit|set|combo)$/.test(t));
    const bestPriced = scored.find((s) => {
      if (!s.priced) return false;
      const haystack = `${s.unit.context} ${s.unit.text}`.toLowerCase();
      return distinctive.every((t) => haystack.includes(t) || (t.endsWith('s') && haystack.includes(t.slice(0, -1))));
    });
    if (bestPriced) {
      const amounts = unitAmounts(bestPriced.unit.text);
      let amount = amounts[0];
      if (amounts.length > 1) {
        const kw = bestPriced.unit.text.toLowerCase().search(/\b(2[- ]?pack|pack|bundle)\b/);
        const after = kw >= 0 ? unitAmounts(bestPriced.unit.text.slice(kw)) : [];
        if (/\b(pack|bundle)\b/i.test(message) && after.length) amount = after[0];
        else {
          // Multi-price prose ("Biryani is A$22. Platter is A$58"):
          // the amount after the named thing, not the first amount.
          const lower = bestPriced.unit.text.toLowerCase();
          const anchorTerms = distinctive.filter((t) => !/^(plan|month|year|per|each|monthly|yearly)$/.test(t));
          const anchor = Math.max(...anchorTerms.map((t) => lower.indexOf(t)), -1);
          const hits = [...bestPriced.unit.text.matchAll(/(?:A\$|US\$|NZ\$|CA\$|HK\$|€|£|\$)\s?(\d[\d,]*(?:\.\d{1,2})?)/g)];
          const anchored = hits.find((h) => (h.index ?? 0) > anchor);
          if (anchor >= 0 && anchored) amount = normalizeAmount(anchored[1]);
        }
      }
      const currency = (knowledge.match(/A\$|US\$|NZ\$|CA\$|HK\$|€|£|\$/) || ['$'])[0];
      const name = bestPriced.unit.context || '';
      if (amount && name) {
        if (language === 'roman-urdu') return `${name} ki price ${currency}${amount} hai.`;
        if (language === 'urdu') return `${name} کی قیمت ${currency}${amount} ہے۔`;
        if (language === 'arabic') return `سعر ${name} هو ${currency}${amount}.`;
        return `The ${name} is ${currency}${amount}.`;
      }
      if (amount && !name) {
        if (language === 'roman-urdu') return `Is ki price ${currency}${amount} hai.`;
        return `It's ${currency}${amount}.`;
      }
    }
    // No priced unit about the named product: decline, never quote a
    // different product's price from the picker below.
    return null;
  }

  const picked: typeof scored = [];
  const seen = new Set<string>();
  for (const candidate of scored) {
    if (picked.length >= 3) break;
    // Never echo a FAQ question unit back as the answer.
    if (/^(q:|question:)/i.test(candidate.unit.text.trim()) || /\?\s*$/.test(candidate.unit.text.trim())) continue;
    if (candidate.score < Math.max(3, best.score - 4)) continue;
    // Named-thing questions: quoted units must mention the thing.
    // "Do you sell laptops?" quoted privacy-policy "we do not sell"
    // text because only the intent word matched.
    if (namedTerms.length > 0 && candidate.namedHits === 0 && !shippingAlsoAsked) continue;
    if (priceQuestion && picked.length > 0 && !candidate.priced && candidate.namedHits === 0) continue;
    const key = candidate.unit.text.toLowerCase().replace(/\s+/g, ' ').trim();
    // Duplicate/overlapping units (same sentence in policy + FAQ chunks)
    // must not repeat in the answer.
    if ([...seen].some((k) => k === key || k.includes(key) || key.includes(k))) continue;
    seen.add(key);
    picked.push(candidate);
  }
  if (picked.length === 0) return null;
  picked.sort((a, b) => a.index - b.index);
  const answer = picked.map((p) => {
    const { text, context } = p.unit;
    // A bare "Price: 59.95" line needs its product name to make sense.
    if (context && /^(price|variant|availability):/i.test(text) && !text.toLowerCase().includes(context.toLowerCase().slice(0, 24))) {
      return `${context} — ${text}`;
    }
    return text;
  }).join(' ').trim();
  return answer.length > 600 ? `${answer.slice(0, 597).trim()}…` : answer;
}

/** Generic B2B sales-template speech that must never answer for a tenant with its own knowledge. */
const GENERIC_SALES_SPEECH_RE =
  /\b(team size|company size|monthly conversations|professional plan|starter plan|enterprise plan|book a demo|free trial|pricing depends on|specific needs of your business|tailored quote|custom quote|sales team for a|right plan|plan that best fits)\b/i;

export function isGenericSalesSpeech(reply: string): boolean {
  return GENERIC_SALES_SPEECH_RE.test(reply || '');
}
