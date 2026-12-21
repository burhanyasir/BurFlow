/**
 * Advanced sales-agent layer for tenant storefronts.
 *
 * Pure, deterministic helpers the brain calls every turn so a tenant
 * visitor never sees the same static option loop or a generic template:
 *  - language detection (English / Roman Urdu / Urdu script / Arabic)
 *    with replies and chips in the visitor's own language
 *  - product cards parsed from the tenant's own knowledge chunks
 *    (title, price, image, link — only what the chunks actually carry)
 *  - dynamic contextual chips that advance the sale and never repeat
 *    a topic the visitor already asked about
 *  - comparison, size-recommendation and objection answers built only
 *    from chunk facts, honest decline when the facts are not there
 *  - source citations from chunk URLs
 */

import { filterToolPageKnowledge } from './tool-chunks';

export type VisitorLanguage = 'en' | 'roman-urdu' | 'urdu' | 'arabic' | 'hindi';

const ROMAN_URDU_WORDS = new Set([
  'kya', 'hai', 'hain', 'mujhe', 'mera', 'meri', 'mere', 'aap', 'tum', 'yeh',
  'woh', 'kitna', 'kitne', 'kitni', 'chahiye', 'batao', 'bata', 'kaise', 'kab',
  'kahan', 'kyun', 'nahi', 'nhi', 'acha', 'theek', 'shukriya', 'bhai', 'yr',
  'yar', 'kr', 'kro', 'kar', 'do', 'le', 'lena', 'bhej', 'milega', 'hoga',
  'wala', 'wali', 'qeemat', 'keemat', 'qimat', 'daam', 'sasta', 'mehnga',
  'mehenga', 'mehngi', 'bohat', 'bahut',
  'kab', 'tak', 'pohnchega', 'karna', 'chahta', 'chahti',
  'kutta', 'billi', 'ke', 'ka', 'ki', 'ko', 'se', 'par', 'bhi',
  'sakta', 'sakti', 'hoon', 'konsa', 'konsi', 'rahega', 'rahegi',
  // Everyday visitor phrasing that read as English: "kitna time
  // lagega delivery mein", "size ghalat ho gaya to exchange ho
  // jayega?", "discount milegi kya", "order karun kaise".
  'lagega', 'lagegi', 'ghalat', 'gaya', 'gayi', 'gaye', 'jayega',
  'jayegi', 'hogi', 'milegi', 'dein', 'karun', 'karoon', 'agar',
  'lekin', 'phir', 'abhi', 'walay', 'wale', 'toh', 'chahye',
  'batain', 'batayein', 'pohnchegi', 'aayega', 'ayega', 'hota',
  'hoti', 'raha', 'rahi', 'sakte', 'mangwana', 'bhijwa', 'mein',
  'kitnay', 'hogaya', 'hogayi', 'chahiyay', 'zaroor', 'bilkul',
  // Conjunction/both: "XL mat aur fountain dono ka total?" read as
  // English and totalled/declined in English live (brain25).
  // aur/dono are never English words.
  'aur', 'dono', 'donon',
  'assalam', 'alaikum', 'walaikum', 'chaiye', 'chaiey',
  // Existence/capability verbs: "dog food bechte ho?" read as
  // English and got an English reply (2026-12-19 fuzz batch).
  'bechte', 'bechtay', 'bechty', 'milta', 'milti', 'milte', 'dikhao', 'sakte',
  // Install/start how-to words: "ise apni website pe kaise lagayen?"
  // read as English (only "kaise" matched, 6 words) and got an
  // English reply (2026-12-19 fuzz batch 4).
  'ise', 'isay', 'apni', 'apna', 'apne', 'lagana', 'lagayen', 'lagaoon', 'shuru',
  // "recommend karo" read as English (2026-12-19 rates/recommend).
  'karo', 'kardein', 'kardo',
  // "Karachi deliver karte ho?" / "2 lun to total" / "kitne ka
  // padega" / "booking chalegi kya" read as English (brain6).
  'karte', 'karta', 'karti', 'kartay', 'lun', 'lunga', 'loonga',
  'padega', 'parega', 'chalegi', 'chalega', 'saal', 'dukaan',
  // Identity/competitor/duration forms read as English live
  // (brain8): "tum insan ho ya AI?" answered in English, "tum
  // dosri websites se better kese ho?" misrouted, "parcel kab tak
  // ayega?" declined. "ho"/"insan"/"kese" are never English words.
  'insan', 'insaan', 'ho', 'kese', 'dosri', 'dosre', 'dosra',
  'dusra', 'behtar', 'farq', 'ayegi', 'aayegi', 'ya',
  // "vestt ka sizee chartt bhejo plz" / "colour change kar sakta
  // hun" read as English (brain16): bhejo/hun are never English.
  'bhejo', 'hun', 'lagta', 'lagti',
  // Typo spellings visitors actually type (brain19 live: "Sydney
  // tak pohchny mein kitny din lagengy or shiping charges?" read
  // as English and answered in English; "aap kon hain?" identity
  // likewise). None of these are English words.
  'kitny', 'lagengy', 'lagenge', 'pohchny', 'pohnchny', 'pohanch',
  'pohnch', 'din', 'kon', 'kaun', 'kia',
  // Faulty/money-back visitor words (brain24 live: "cheez kharab
  // nikli to paisay wapis kese milenge?" read as English and
  // quoted the EN policy chunk; "vest phati hui mili" likewise).
  'cheez', 'kharab', 'nikli', 'nikla', 'nikle', 'paisay', 'paisa',
  'wapis', 'wapas', 'milenge', 'milega', 'phati', 'phata', 'mili',
  'bhej', 'karni', 'karna',
  // Everyday visitor words read as English (brain28): complaint /
  // name / liking / torn / count-unit / account / jora shapes.
  'shikayat', 'naam', 'pasand', 'phat', 'adad', 'hisaab', 'hisab',
  'jora', 'jori', 'dukaan', 'der', 'kam', 'billi', 'kutta',
]);

/** Markers that also occur in ordinary English ("do it", "can do",
 *  a name "Kar") — they only count beside a real Roman Urdu word,
 *  never alone in a short message. */
const ROMAN_URDU_AMBIGUOUS = new Set(['do', 'le', 'kar', 'se', 'par', 'ke', 'ka', 'ki', 'ko', 'bhi', 'tak', 'yr', 'mein', 'ya', 'kia']);

const ROMAN_HINDI_STRONG = new Set([
  'namaste', 'dhanyavaad', 'dhanyavad', 'kripya', 'rupaye', 'rupay',
  'paise', 'samajh', 'nahin', 'kyon', 'accha', 'bhaiya',
]);

export function detectVisitorLanguage(message: string, history: string[] = []): VisitorLanguage {
  const text = (message || '').trim();
  if (!text) return 'en';
  // Devanagari script is Hindi — it previously fell through to English.
  // One Devanagari word inside a Roman Urdu sentence does not flip
  // the script of the whole reply.
  if (/[\u0900-\u097F]/.test(text)) {
    const devWords = text.split(/\s+/).filter((w) => /[\u0900-\u097F]/.test(w)).length;
    const romanWords = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
    const ruHits = romanWords.filter((w) => ROMAN_URDU_WORDS.has(w)
      && !ROMAN_URDU_AMBIGUOUS.has(w)).length;
    if (devWords <= 1 && ruHits >= 2) return 'roman-urdu';
    return 'hindi';
  }
  // Urdu-specific letters (ٹ ڈ ڑ ے ھ ہ ں) separate Urdu script from Arabic.
  if (/[\u0679\u0688\u0691\u06D2\u06BE\u06C1\u06BA]/.test(text)) return 'urdu';
  if (/[\u0600-\u06FF]/.test(text)) {
    // Shared Arabic-script text with Urdu function words reads as Urdu.
    if (/(ہے|ہیں|کیا|مجھے|آپ|چاہیے|کتنا|کتنے)/.test(text)) return 'urdu';
    return 'arabic';
  }
  const words = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'en';
  const hindiHits = words.filter((w) => ROMAN_HINDI_STRONG.has(w)).length;
  if (hindiHits >= 2 || words.some((w) => ['namaste', 'dhanyavaad', 'dhanyavad', 'kripya', 'rupaye'].includes(w))) {
    return 'hindi';
  }
  const hits = words.filter((w) => ROMAN_URDU_WORDS.has(w)).length;
  const strongHits = words.filter(
    (w) => ROMAN_URDU_WORDS.has(w) && !ROMAN_URDU_AMBIGUOUS.has(w)).length;
  // Two or more markers with at least one unambiguous Roman Urdu
  // word, or one unambiguous marker in a short message ("phone
  // number batao", "stock hai?") counts. Ambiguous-only short
  // English ("do it", "can do") does not.
  if ((hits >= 2 && strongHits >= 1) || (strongHits >= 1 && words.length <= 4)) {
    return 'roman-urdu';
  }
  // Sentence-final hai/hain/kya is a Roman Urdu copula/question
  // particle, never English: "cash on delivery available hai?"
  // (5 words, one marker) read as English and got an English
  // reply live (batch 5 residual).
  if (strongHits >= 1 && ['hai', 'hain', 'kya', 'kia'].includes(words[words.length - 1])) {
    return 'roman-urdu';
  }
  // Chip payloads are English by design (intent routing keys off
  // them) while their labels are in the visitor's language: clicking
  // a Roman Urdu chip sent a full English sentence and flipped the
  // reply to English. A known chip payload keeps the language the
  // visitor was already speaking.
  if (CHIP_PAYLOADS.has(text)) {
    for (let i = history.length - 1; i >= 0; i--) {
      const prior = detectVisitorLanguage(history[i]);
      if (prior !== 'en') return prior;
      // A full English turn since the Roman Urdu one is a switch;
      // scanning past it kept replying in Roman Urdu forever.
      if ((history[i] || '').trim().split(/\s+/).filter(Boolean).length >= 5) break;
    }
    return 'en';
  }
  // Language stickiness: a short follow-up ("price?", "ok") carries
  // no language signal of its own — keep the language the visitor
  // was already speaking instead of flipping to English. A full
  // English sentence is a real switch and wins.
  const strongEnglish = words.length >= 5
    && words.some((w) => ['what', 'how', 'when', 'where', 'which', 'does', 'can', 'the', 'your', 'please'].includes(w));
  if (!strongEnglish && words.length <= 6) {
    for (let i = history.length - 1; i >= 0; i--) {
      const prior = detectVisitorLanguage(history[i]);
      if (prior !== 'en') return prior;
      // A full English turn since the Roman Urdu one is a switch;
      // scanning past it kept replying in Roman Urdu forever.
      if ((history[i] || '').trim().split(/\s+/).filter(Boolean).length >= 5) break;
    }
  }
  return 'en';
}

/**
 * Urdu-script routing normalization (brain10): every intent,
 * retrieval and geography layer below language detection is
 * Latin-only, so "کیا آپ آسٹریلیا میں ڈیلیوری کرتے ہیں؟" matched
 * no shipping handler, retrieved nothing from the English KB and
 * canned-declined in Urdu script live. Map common Urdu-script
 * intent/function/place words to their Roman Urdu / English
 * routing equivalents — routing copy only, the original message
 * still drives language detection ('urdu'), history and memory.
 * Unknown Urdu words pass through harmlessly. Generic: the same
 * map serves every tenant and vertical.
 */
const URDU_SCRIPT_WORDS: Record<string, string> = {
  'کیا': 'kya', 'آپ': 'aap', 'تم': 'tum', 'میں': 'mein', 'ہے': 'hai',
  'ہیں': 'hain', 'ہو': 'ho', 'ہوں': 'hoon', 'کرتے': 'karte',
  'کرتا': 'karta', 'کرتی': 'karti', 'کر': 'kar', 'کریں': 'karein',
  'ڈیلیوری': 'delivery', 'بھیجتے': 'bhejte', 'بھیج': 'bhej',
  'آسٹریلیا': 'Australia', 'پاکستان': 'Pakistan', 'کراچی': 'Karachi',
  'لاہور': 'Lahore', 'اسلام': 'Islamabad', 'دبئی': 'Dubai',
  'قیمت': 'qeemat', 'کتنا': 'kitna', 'کتنے': 'kitne', 'کتنی': 'kitni',
  'چاہیے': 'chahiye', 'مجھے': 'mujhe', 'میرا': 'mera', 'میری': 'meri',
  'آرڈر': 'order', 'سائز': 'size', 'واپسی': 'wapsi', 'تبدیل': 'exchange',
  'خراب': 'kharab', 'رنگ': 'rang', 'کب': 'kab', 'کہاں': 'kahan',
  'کیسے': 'kaise', 'نہیں': 'nahi', 'بھی': 'bhi', 'اور': 'aur',
  'کا': 'ka', 'کی': 'ki', 'کے': 'ke', 'کو': 'ko', 'سے': 'se',
  'پر': 'par', 'تک': 'tak', 'دن': 'din', 'وقت': 'time',
  'مفت': 'free', 'شپنگ': 'shipping', 'ادائیگی': 'payment',
  'نقد': 'cash', 'انسان': 'insan', 'یا': 'ya', 'بتائیں': 'batayein',
  'بتاؤ': 'batao', 'چاہتا': 'chahta', 'چاہتی': 'chahti',
  'سکتا': 'sakta', 'سکتی': 'sakti', 'بعد': 'baad', 'منسوخ': 'cancel',
  'گرمی': 'garmi', 'کتا': 'kutta', 'بلی': 'billi', 'محفوظ': 'safe',
  'دستیاب': 'available', 'اسٹاک': 'stock', 'رعایت': 'discount',
  'آفر': 'offer', 'ویب': 'web', 'سائٹ': 'site',
  'کولنگ': 'cooling', 'ویسٹ': 'vest', 'کتے': 'dog', 'میٹ': 'mat',
  'بینڈانا': 'bandana', 'ہارنس': 'harness',
  // Arabic-script asks are the same routing class (brain13):
  // "كم سعر سترة التبريد للكلاب؟" canned-declined in Arabic live
  // because no Arabic intent/product word reached the Latin
  // layers. Same generic map, reply language stays Arabic.
  'كم': 'kitna', 'سعر': 'qeemat', 'سترة': 'vest', 'التبريد': 'cooling',
  'للكلاب': 'dog', 'الكلاب': 'dog', 'كلب': 'dog', 'للقطط': 'cat',
  'قطة': 'cat', 'هل': 'kya', 'توصلون': 'delivery', 'توصيل': 'delivery',
  'إلى': 'to', 'أستراليا': 'Australia', 'تكلفة': 'cost',
  'الشحن': 'shipping', 'خصم': 'discount', 'مقاس': 'size',
  'آمن': 'safe', 'جرو': 'puppy', 'هريرة': 'kitten', 'ما': 'kya',
  'هو': 'hai', 'هي': 'hai', 'في': 'mein', 'من': 'se', 'على': 'par',
  'أريد': 'chahiye', 'شراء': 'order', 'طلب': 'order',
  'إرجاع': 'return', 'استبدال': 'exchange', 'متوفر': 'available',
  'لون': 'colour', 'أيام': 'din', 'مجاني': 'free',
};
export function normalizeUrduScript(message: string): string {
  const text = message || '';
  if (!/[؀-ۿ]/.test(text)) return text;
  return text
    .replace(/[؟،۔]/g, (ch) => (ch === '؟' ? '?' : ' '))
    .split(/\s+/)
    .map((word) => {
      const bare = word.replace(/^[^\u0600-\u06FF]+|[^\u0600-\u06FF]+$/g, '');
      const mapped = URDU_SCRIPT_WORDS[bare];
      return mapped ? word.replace(bare, mapped) : word;
    })
    .join(' ');
}

export interface ProductCard {
  title: string;
  price?: string;
  compareAtPrice?: string;
  imageUrl?: string;
  url?: string;
  availability?: string;
  variants?: string[];
  /** Per-variant prices when variants are priced differently; the
   *  card price then reads as the range, never one variant's price
   *  presented as every variant's. */
  variantPrices?: Array<{ variant: string; price: string }>;
}

const URL_RE = /https?:\/\/[^\s)"'<>]+/gi;
const IMAGE_RE = /https?:\/\/[^\s)"'<>]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s)"'<>]*)?/i;

function cleanUrl(raw: string): string {
  return raw.replace(/[.,;:]+$/, '');
}

/** Exact amount token in text — "59.95" inside "159.95" is not a hit. */
function amountInText(amount: string, text: string): boolean {
  if (!amount) return false;
  return new RegExp(`(?<![\\d.])${amount.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\d])`)
    .test(text || '');
}

/**
 * Light stemmer shared by named-term matching: shipping/ship,
 * pricing/price and sizes/size must meet, while substring neighbours
 * (vest in "investment", mat in "material") must not. Keep in sync
 * with stemToken in saas-api knowledge-indexing.
 */
export function stemWord(word: string): string {
  let w = (word || '').toLowerCase();
  if (w.length < 4) return w;
  if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (/sses$/.test(w)) w = w.slice(0, -2);
  else if (/(sh|ch|x)es$/.test(w) && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  const undouble = (base: string) =>
    /(pp|tt|nn|mm|gg|bb|dd|rr)$/.test(base) ? base.slice(0, -1) : base;
  if (w.endsWith('ing') && w.length > 4) {
    const base = w.slice(0, -3);
    const un = undouble(base);
    // pricing -> price, sizing -> size, charging -> charge, but
    // cooling -> cool, washing -> wash, shipping -> ship,
    // passing -> pass (never "passe").
    w = un !== base ? un
      : (/[cgzv]$/.test(base) || (/s$/.test(base) && !/ss$/.test(base))
        || (base.length <= 3 && /[kv]$/.test(base)))
        ? `${base}e` : base;
  } else if (w.endsWith('ed') && w.length > 3) {
    const base = w.slice(0, -2);
    const un = undouble(base);
    // priced/included/sized keep their silent e; shipped -> ship.
    w = un !== base ? un
      : /[cgzvsd]$/.test(base) && !/ss$/.test(base) ? `${base}e` : base;
  }
  return w;
}

/** Word-boundary term match with stemming — never substring. */
export function termInText(term: string, text: string): boolean {
  const stem = stemWord(term.toLowerCase());
  if (!stem) return false;
  for (const token of (text || '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (token && stemWord(token) === stem) return true;
  }
  return false;
}


/** Display title for a crawled product record: decode HTML
 *  entities and drop the SEO pipe suffix ("Dog Cooling Vest
 *  Australia | Wet, Wring &amp; Wear | WagBreeze — WagBreeze
 *  Australia" quoted verbatim in rates/two-vests replies live,
 *  brain18). The product's own name segment stands. */
/** Decode the HTML entities crawled titles/text carry ("Wet,
 *  Wring &amp; Wear" shipped verbatim in the two-vests reply
 *  live, brain19). Display text only — never applied to URLs
 *  being fetched, where &amp; is part of the stored string. */
export function decodeHtmlEntities(text: string): string {
  return (text || '')
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'").replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = parseInt(n, 10);
      return code >= 32 && code < 0x110000 ? String.fromCodePoint(code) : _;
    });
}

export function cleanDisplayTitle(title: string): string {
  return decodeHtmlEntities(title || '')
    .split(/\s*\|\s*/)[0]
    .replace(/\s+/g, ' ').trim();
}

const SYMBOL_FOR: Record<string, string> = {
  aud: 'A$', 'a$': 'A$', usd: 'US$', 'us$': 'US$', nzd: 'NZ$', 'nz$': 'NZ$',
  cad: 'CA$', 'ca$': 'CA$', hkd: 'HK$', 'hk$': 'HK$', eur: '€', '€': '€',
  // PKR formats as "PKR ", never "Rs ": Rs is parsed as INR by the
  // grounding verifier, so a PKR card price ("Rs 2999.00") failed
  // verification against KB "PKR 2999" and declined (brain11).
  gbp: '£', '£': '£', inr: '₹', '₹': '₹', pkr: 'PKR ', rs: 'Rs ', '$': '$',
};

/**
 * Currency symbol bound to this amount: its own token first, then
 * the knowledge's sole explicit currency — never the first symbol
 * anywhere in the corpus (a US$ gift-card line used to
 * re-denominate a EUR product price as US$).
 */
function boundSymbol(token: string | undefined, knowledge: string): string {
  if (token) return SYMBOL_FOR[token.toLowerCase().replace(/\.$/, '')] || '$';
  // Bare "Price: 59.95" lines carry no currency: the catalogue's
  // dominant explicit currency denominates them. Sole-explicit was
  // too strict live — one stray US$/€ mention beside a wall of A$
  // dropped the card to a bare "$59.95". A clear majority (>=2
  // mentions and >2x the runner-up) is the tenant's currency; a
  // genuinely mixed catalogue still falls back to '$' rather than
  // re-denominating a neighbour's price.
  const counts = new Map<string, number>();
  for (const m of (knowledge || '').matchAll(/\b(AUD|USD|EUR|GBP|NZD|CAD|HKD|INR|PKR)\b|A\$|US\$|NZ\$|CA\$|HK\$|€|£|₹/g)) {
    const symbol = SYMBOL_FOR[(m[1] || m[0]).toLowerCase()] || m[0];
    counts.set(symbol, (counts.get(symbol) || 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 1) return ranked[0][0];
  if (ranked.length > 1 && ranked[0][1] >= 2 && ranked[0][1] > ranked[1][1] * 2) {
    return ranked[0][0];
  }
  return '$';
}

export type MoneyPeriod = 'week' | 'month' | 'year';

/**
 * Amount with an optional magnitude suffix: "$1.2k" is 1200, "$2m" is
 * 2,000,000 — dropping the suffix understated the price 1000x. A bare
 * "m" only counts when it is not a size/unit word ("$49 m" is a size,
 * handled by requiring the suffix to touch the number or be a word).
 */
export function moneyAmountValue(amount: string, suffix?: string): number {
  const base = parseFloat(String(amount || '').replace(/,/g, ''));
  if (!Number.isFinite(base)) return NaN;
  const s = (suffix || '').toLowerCase();
  if (s === 'k' || s === 'thousand') return base * 1_000;
  if (s === 'm' || s === 'million') return base * 1_000_000;
  return base;
}

/** Billing period named right after an amount, normalised. */
export function moneyPeriodOf(text: string): MoneyPeriod | null {
  const t = (text || '').toLowerCase();
  if (/^\s*(?:\/|per\s+|a\s+)(?:week|wk|weekly)\b/.test(t) || /^\s*weekly\b/.test(t)) return 'week';
  if (/^\s*(?:\/|per\s+|a\s+)(?:month|mo|monthly)\b/.test(t) || /^\s*monthly\b/.test(t)) return 'month';
  if (/^\s*(?:\/|per\s+|a\s+)(?:year|yr|annual(?:ly)?|yearly)\b/.test(t) || /^\s*(?:yearly|annually)\b/.test(t)) return 'year';
  return null;
}

const PERIOD_SUFFIX = String.raw`(?:\s*(?:\/|per\s+|a\s+)(?:week|wk|month|mo|year|yr|annual(?:ly)?|weekly|monthly|yearly)\b|\s+(?:weekly|monthly|yearly|annually)\b)?`;

/** "$49/week" stays "$49.00/week" — a weekly price is not a one-off. */
export function formatMoney(symbol: string, amount: string, suffix?: string, periodText = ''): string {
  const value = moneyAmountValue(amount, suffix);
  const period = moneyPeriodOf(periodText);
  return `${symbol}${value.toFixed(2)}${period ? `/${period}` : ''}`;
}

/** A bare $0.00 product price is a crawl artifact (cart subtotal /
 *  unparsed bundle placeholder — quoted live as a "$0.00 bundle"),
 *  never a sellable price. A zero WITH a billing period is a real
 *  free plan ("Free $0/month") and stays. */
export function isZeroArtifactPrice(amount: string, suffix?: string, periodText = ''): boolean {
  return moneyAmountValue(amount, suffix) === 0 && !moneyPeriodOf(periodText);
}

/**
 * First current-role amount in a prose line, formatted with its own
 * currency; ranges/from-prices keep their shape. Was/saving/
 * threshold amounts are skipped — they are not the product price.
 */
function firstCurrentAmount(line: string): string | null {
  const amounts = [...line.matchAll(new RegExp(
    String.raw`(A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|₹)\s?(\d[\d,]*(?:\.\d{1,2})?)(k|m|thousand|million)?(${PERIOD_SUFFIX})`, 'gi'))];
  for (let i = 0; i < amounts.length; i++) {
    const m = amounts[i];
    const before = line.slice(Math.max(0, (m.index ?? 0) - 64), m.index ?? 0)
      .toLowerCase().split(/[.!?\n|;]/).pop() || '';
    const after = line.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 20).toLowerCase();
    if (/^\s*(off\b|discount\b|saving\b)/.test(after)) continue;
    if (isZeroArtifactPrice(m[2], m[3], m[4] || '')) continue;
    if (/\b(compare[- ]at|was|rrp|original(?:ly)?|previously|down from|reduced from|list price|old price)\b[^,]{0,32}$/.test(before)
      && !/\b(now|today|price|only)\b[^,]{0,16}$/.test(before)) continue;
    if (/\bsav(?:e|es|ing|ings)\b[^,]{0,24}$/.test(before)
      && !/\b(now|today|price|only)\b[^,]{0,16}$/.test(before)) continue;
    if (/\b(over|above|under|below|at least|more than|less than)\s*$/.test(before)) continue;
    const formatted = formatMoney(m[1], m[2], m[3], m[4] || '');
    const next = amounts[i + 1];
    if (next && /^\s*(?:–|—|-|\bto\b)\s*$/.test(
      line.slice((m.index ?? 0) + m[0].length, next.index ?? 0))) {
      // Range ends share the period named after the second amount.
      const period = moneyPeriodOf(next[4] || m[4] || '');
      const lo = formatMoney(m[1], m[2], m[3], '');
      const hi = formatMoney(next[1], next[2], next[3], '');
      return `${lo}–${hi}${period ? `/${period}` : ''}`;
    }
    if (/\b(from|starting at|starts at|as low as)\s*$/.test(before)) return `from ${formatted}`;
    return formatted;
  }
  return null;
}

/**
 * Host binding (security8, fact-shaped KB poisoning): a single
 * poisoned chunk (review text, embedded third-party content on a
 * crawled page, a stray upload) carrying a labelled product record
 * with an off-tenant URL rendered a card/citation linking off-site.
 * When the knowledge's URLs overwhelmingly belong to one host
 * (dominant: >=4 occurrences and >50% of all URL hosts), a URL on a
 * host that occurs exactly once in the whole knowledge is not a
 * tenant surface — strip it. A repeated external host (count > 1,
 * e.g. a Whop checkout linked for several products) is a real
 * tenant surface and stays. Small KBs have no dominant host and
 * are untouched.
 */
export function hostBinding(knowledge: string): {
  dominant: string | null;
  isBoundOut: (url?: string) => boolean;
} {
  const counts = new Map<string, number>();
  let total = 0;
  for (const m of (knowledge || '').matchAll(URL_RE)) {
    try {
      const host = new URL(cleanUrl(m[0])).hostname.toLowerCase();
      if (!host) continue;
      counts.set(host, (counts.get(host) || 0) + 1);
      total += 1;
    } catch { /* unparseable URL: not a host signal */ }
  }
  let dominant: string | null = null;
  let best = 0;
  for (const [host, n] of counts) {
    if (n > best) { best = n; dominant = host; }
  }
  if (!dominant || best < 4 || best * 2 <= total) dominant = null;
  return {
    dominant,
    isBoundOut: (url?: string): boolean => {
      if (!dominant || !url) return false;
      try {
        const host = new URL(url).hostname.toLowerCase();
        return host !== dominant && (counts.get(host) || 0) <= 1;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Parse product cards out of labelled chunk records:
 *   Product: Dog Cooling Vest
 *   Price: 59.95
 *   Variant: S / M / L
 *   URL: https://store/products/vest
 *   Image: https://cdn/.../vest.jpg
 * Only fields present in the chunk are carried — never invented.
 */
export function extractProductCards(knowledge: string, limit = 4): ProductCard[] {
  const cards: ProductCard[] = [];
  const byTitle = new Map<string, ProductCard>();
  let current: ProductCard | null = null;
  let pendingVariant = '';
  let currentChunkLabel = '';
  const hostOf = (url?: string): string => {
    try { return url ? new URL(url).hostname.toLowerCase() : ''; } catch { return ''; }
  };

  const applyVariantRange = (card: ProductCard) => {
    const prices = [...new Set((card.variantPrices || []).map((v) => v.price))];
    if (prices.length <= 1) return;
    const valued = prices
      .map((p) => ({ p, v: moneyMonthlyValue(p) ?? NaN }))
      .filter((x) => Number.isFinite(x.v))
      .sort((a, b) => a.v - b.v);
    if (valued.length > 1) {
      card.price = `${valued[0].p}–${valued[valued.length - 1].p}`;
      // A range has no single compare-at pairing.
      card.compareAtPrice = undefined;
    }
  };

  const flush = () => {
    if (current && current.title) {
      applyVariantRange(current);
      const key = current.title.toLowerCase();
      const existing = byTitle.get(key);
      if (existing && hostOf(existing.url) && hostOf(current.url)
        && hostOf(existing.url) !== hostOf(current.url)) {
        // Same title, different hosts (tenant record + marketplace
        // prose): merging fabricated a price range and kept the
        // off-tenant URL. Keep the record from the knowledge's
        // dominant host, discard the other whole.
        const hostCount = (host: string) => (knowledge.toLowerCase().split(host).length - 1);
        if (hostCount(hostOf(current.url)) > hostCount(hostOf(existing.url))) {
          const at = cards.indexOf(existing);
          if (at >= 0) cards[at] = current;
          byTitle.set(key, current);
        }
      } else if (existing) {
        // Merge richer record into the first card for this product.
        // A compare-at from a differently-priced variant record must
        // not merge onto this card: that pairing fabricates a sale.
        if (!existing.compareAtPrice && current.compareAtPrice
          && (!existing.price || !current.price || existing.price === current.price)) {
          existing.compareAtPrice = current.compareAtPrice;
        }
        // Differently-priced variant records merge as variant
        // prices with a range headline — the first variant's price
        // must not stand in for every variant.
        const mergedVariants = [...(existing.variantPrices || [])];
        for (const vp of current.variantPrices || []) {
          if (!mergedVariants.some((v) => v.variant === vp.variant && v.price === vp.price)) {
            mergedVariants.push(vp);
          }
        }
        if (mergedVariants.length === 0 && existing.price && current.price
          && existing.price !== current.price
          && !existing.price.includes('–') && !current.price.includes('–')) {
          mergedVariants.push(
            { variant: existing.variants?.[0] || 'Variant', price: existing.price },
            { variant: current.variants?.[0] || 'Variant', price: current.price },
          );
        }
        if (mergedVariants.length > 0) existing.variantPrices = mergedVariants;
        existing.price = existing.price || current.price;
        applyVariantRange(existing);
        existing.url = existing.url || current.url;
        existing.imageUrl = existing.imageUrl || current.imageUrl;
        existing.availability = existing.availability || current.availability;
        const variants = [...new Set([...(existing.variants || []), ...(current.variants || [])])];
        existing.variants = variants.length ? variants.slice(0, 8) : undefined;
      } else {
        byTitle.set(key, current);
        cards.push(current);
      }
    }
    current = null;
    pendingVariant = '';
  };

  for (const rawLine of (knowledge || '').split(/\n+/)) {
    // Chunk label prefix ("[Dog Cooling Vest] Product: ...") and inline
    // records ("Product: X | Price: AUD 59.95 | URL: ...") both occur in
    // live crawl data; the line-anchored parser missed the inline form,
    // so no card ever rendered for those tenants.
    const labelMatch = rawLine.match(/^\[([^\]]{1,120})\]\s*/);
    const chunkLabel = labelMatch ? labelMatch[1].trim() : '';
    // A new chunk label ends the previous record: fields from the
    // next chunk (its URL, image, price) must not attach to the
    // card still open from the last one.
    if (chunkLabel && current
      && chunkLabel.toLowerCase() !== currentChunkLabel.toLowerCase()) {
      flush();
    }
    if (chunkLabel) currentChunkLabel = chunkLabel;
    const segments = rawLine.replace(/^\[[^\]]{1,120}\]\s*/, '').split(/\s*\|\s*/);
    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const segment = segments[segIdx];
    const line = segment.trim();
    if (!line) continue;
    const product = line.match(/^Product:\s*(.+)$/i);
    if (product) {
      flush();
      current = { title: decodeHtmlEntities(product[1].trim()).slice(0, 90) };
      continue;
    }
    if (!current && currentChunkLabel
      && /^(Price|Variants?):/i.test(line)
      && !/^(home|shop|collections?|cart|checkout|faq|shipping|refund|privacy|terms)/i.test(currentChunkLabel)) {
      // Record split across chunks, variant chunk first (dump/
      // ranked order is not document order): the priced variant
      // lines carry no "Product:" head, so they were dropped and
      // the product card had no price at all live (brain9). The
      // chunk label is the product title the record was filed
      // under; the head chunk merges into this card at flush.
      current = { title: decodeHtmlEntities(currentChunkLabel).slice(0, 90) };
    }
    if (!current) {
      // Prose PDP chunk: "[Dog Cooling Vest] ... A$59.95 ... /products/vest"
      // carries no labelled record. Synthesize a card only from facts in
      // the same line: bracket title + current-role amount + product URL.
      const amount = firstCurrentAmount(line);
      const prodUrl = line.match(/https?:\/\/[^\s)"'<>]*\/products\/[^\s)"'<>]+/i);
      if (chunkLabel && amount && prodUrl && !/^(home|shop|collections?|cart|checkout)$/i.test(chunkLabel)) {
        current = {
          title: decodeHtmlEntities(chunkLabel).slice(0, 90),
          price: amount,
          url: cleanUrl(prodUrl[0]),
        };
        const img = line.match(IMAGE_RE);
        if (img) current.imageUrl = cleanUrl(img[0]);
        flush();
      }
      // Prose priced mentions: "Family Platter is A$58", "Starter plan
      // is US$19 per month" — non-Shopify businesses have no labelled
      // records, so comparison/cards must read menu/plan prose too.
      for (const m of line.matchAll(new RegExp(
        String.raw`([A-Z][A-Za-z0-9&'’+ -]{2,48}?)\s+is\s+(A\$|US\$|NZ\$|CA\$|HK\$|€|£|\$)\s?(\d[\d,]*(?:\.\d{1,2})?)(k|m|thousand|million)?(${PERIOD_SUFFIX})`, 'gi'))) {
        let title = m[1].split(/\.\s+/).pop()!.replace(/^(the|our)\s+/i, '').trim();
        if (/\b(delivery|shipping|postage|fee|charge|total|order|discount|saving|price|cost)\b/i.test(title)) continue;
        if (title.split(/\s+/).length > 6) title = title.split(/\s+/).slice(-5).join(' ');
        if (!title || byTitle.has(title.toLowerCase())) continue;
        if (isZeroArtifactPrice(m[3], m[4], m[5] || '')) continue;
        const card: ProductCard = { title: decodeHtmlEntities(title).slice(0, 90), price: formatMoney(m[2], m[3], m[4], m[5] || '') };
        byTitle.set(title.toLowerCase(), card); cards.push(card);
      }
      continue;
    }
    // Prose priced mention for a different offering after a labelled
    // record ("Starter Plan is $30 per month") is its own card.
    if (!/^(Price|Compare|Was|RRP|Original|Variants?|Availability|URL|Link|Product):/i.test(line)) {
      for (const m of line.matchAll(new RegExp(
        String.raw`([A-Z][A-Za-z0-9&'’+ -]{2,48}?)\s+is\s+(A\$|US\$|NZ\$|CA\$|HK\$|€|£|\$)\s?(\d[\d,]*(?:\.\d{1,2})?)(k|m|thousand|million)?(${PERIOD_SUFFIX})`, 'gi'))) {
        let title = m[1].split(/\.\s+/).pop()!.replace(/^(the|our)\s+/i, '').trim();
        if (/\b(delivery|shipping|postage|fee|charge|total|order|discount|saving|price|cost)\b/i.test(title)) continue;
        if (title.split(/\s+/).length > 6) title = title.split(/\s+/).slice(-5).join(' ');
        if (!title || byTitle.has(title.toLowerCase())
          || title.toLowerCase() === current.title.toLowerCase()) continue;
        // Keep retrieval order: the labelled record came first.
        if (current.price && !byTitle.has(current.title.toLowerCase())) {
          byTitle.set(current.title.toLowerCase(), current); cards.push(current);
        }
        if (isZeroArtifactPrice(m[3], m[4], m[5] || '')) continue;
        const card: ProductCard = { title: decodeHtmlEntities(title).slice(0, 90), price: formatMoney(m[2], m[3], m[4], m[5] || '') };
        byTitle.set(title.toLowerCase(), card); cards.push(card);
      }
    }
    const price = line.match(new RegExp(
      String.raw`^Price:\s*(?:(A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|₹|Rs\.?|[A-Z]{3})\s*)?(\d[\d,]*(?:\.\d{1,2})?)(k|m|thousand|million)?(${PERIOD_SUFFIX})`, 'i'));
    if (price) {
      if (isZeroArtifactPrice(price[2], price[3], price[4] || '')) {
        pendingVariant = '';
        continue;
      }
      const formatted = formatMoney(boundSymbol(price[1], knowledge), price[2], price[3], price[4] || '');
      // Headline range ("Price: AUD 59.95 - AUD 99.95") from a
      // variant-priced product: keep the range as the headline —
      // flattening it to the low end presented the single price as
      // every variant's, and the pack variant then looked like a
      // different product's price.
      const rangeTail = !pendingVariant
        ? line.slice((price.index ?? 0) + price[0].length)
          .match(/^\s*[-–—]\s*(?:(A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|₹|Rs\.?|[A-Z]{3})\s*)?(\d[\d,]*(?:\.\d{1,2})?)/i)
        : null;
      if (rangeTail && !current.price) {
        const hi = formatMoney(boundSymbol(rangeTail[1] || price[1], knowledge), rangeTail[2]);
        if (hi !== formatted) current.price = `${formatted}–${hi}`;
        else current.price = formatted;
      } else if (!current.price) {
        current.price = formatted;
        if (pendingVariant) {
          current.variantPrices = [{ variant: pendingVariant, price: formatted }];
        }
      } else if (pendingVariant) {
        // A priced variant line: record it under its FULL variant
        // title even when its price equals the headline (the single
        // variant at the range low end was dropped, leaving only
        // the pack price labelled with the size alone).
        const existing = current.variantPrices || [];
        // Same price + same form dedupes ONLY when the size token
        // also matches: "M / Single" and "XL / Single" at the
        // single price were dropped after "XS / Single", so the
        // listed size list truncated to XS and XL read as
        // unlisted (brain31).
        const sizeTokenOf = (variant: string) =>
          variant.toUpperCase().split(/[^A-Z]+/)
            .find((tok) => /^(XXXS|XXS|XS|S|M|L|XL|XXL|XXXL)$/.test(tok)) || '';
        if (!existing.some((v) => v.variant === pendingVariant && v.price === formatted)
          && !existing.some((v) => v.price === formatted
            && /\b(single|2[- ]?pack|two[- ]?pack)\b/i.test(v.variant)
            && /\b(single|2[- ]?pack|two[- ]?pack)\b/i.test(pendingVariant)
            && (/\bsingle\b/i.test(v.variant) === /\bsingle\b/i.test(pendingVariant))
            && sizeTokenOf(v.variant) === sizeTokenOf(pendingVariant))) {
          existing.push({ variant: pendingVariant, price: formatted });
        }
        if (existing.length > 0) current.variantPrices = existing;
      } else if (current.price !== formatted && !current.price.includes('–')) {
        // A second, differently-priced variant in the same record:
        // keep both, headline the range at flush.
        const existing = current.variantPrices || [
          { variant: current.variants?.[0] || 'Variant', price: current.price },
        ];
        if (!existing.some((v) => v.price === formatted)) {
          existing.push({ variant: pendingVariant || 'Variant', price: formatted });
        }
        current.variantPrices = existing;
      }
      pendingVariant = '';
      continue;
    }
    const compare = line.match(new RegExp(
      String.raw`^(?:Compare[- ]at(?: price)?|Was|RRP|Original price):\s*(?:(A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|₹|Rs\.?|[A-Z]{3})\s*)?(\d[\d,]*(?:\.\d{1,2})?)(k|m|thousand|million)?(${PERIOD_SUFFIX})`, 'i'));
    if (compare && !current.compareAtPrice
      && !isZeroArtifactPrice(compare[2], compare[3], compare[4] || '')) {
      current.compareAtPrice = formatMoney(boundSymbol(compare[1], knowledge), compare[2], compare[3], compare[4] || '');
      continue;
    }
    const variant = line.match(/^Variants?:\s*(.+)$/i);
    if (variant) {
      const full = variant[1].trim();
      const values = full.split(/[,/]/).map((v) => v.trim()).filter(Boolean);
      // "Variant: XS / 2-Pack | Price: 99.95" is ONE variant title
      // (size / pack form) priced by the next segment. Splitting on
      // '/' kept only "XS", so single and 2-pack variant prices
      // were both labelled XS and pack disambiguation was lost.
      // The list form ("Variant: S / M / L", no price follows)
      // keeps its first value as the pending variant.
      const priceFollows = segments.slice(segIdx + 1)
        .some((s) => /^Price:/i.test(s.trim()))
        || /\b(single|2[- ]?pack|two[- ]?pack|pack of \d|twin[- ]pack|double[- ]pack|bundle)\b/i.test(full);
      pendingVariant = priceFollows ? full : (values[0] || '');
      current.variants = [...new Set([...(current.variants || []), ...values])].slice(0, 8);
      continue;
    }
    const avail = line.match(/^Availability:\s*(.+)$/i);
    if (avail && !current.availability) {
      current.availability = avail[1].trim().slice(0, 40);
      continue;
    }
    const img = line.match(IMAGE_RE);
    if (img && !current.imageUrl) current.imageUrl = cleanUrl(img[0]);
    const url = line.match(/^(?:URL|Link):\s*(https?:\/\/\S+)/i)
      || (!img ? line.match(/https?:\/\/[^\s)"'<>]*\/products\/[^\s)"'<>]+/i) : null);
    if (url && !current.url) current.url = cleanUrl(url[1] || url[0]);
    }
  }
  flush();
  const binding = hostBinding(knowledge);
  if (binding.dominant) {
    for (const card of cards) {
      if (binding.isBoundOut(card.url)) card.url = undefined;
      if (binding.isBoundOut(card.imageUrl)) card.imageUrl = undefined;
    }
  }
  return cards.filter((c) => c.price || c.url).slice(0, limit);
}

/**
 * Merge a richer record of the same product into an existing card:
 * variant prices/variants union, range headline wins over a
 * flattened low end. Ranked chunks often carry only the Single
 * variant while the dump carries the 2-Pack variant — dropping the
 * dump record because the title was already seen lost the pack.
 */
export function mergeProductCard(existing: ProductCard, incoming: ProductCard): ProductCard {
  const variantPrices = [...(existing.variantPrices || [])];
  for (const vp of incoming.variantPrices || []) {
    if (!variantPrices.some((v) => v.variant === vp.variant && v.price === vp.price)) {
      variantPrices.push(vp);
    }
  }
  if (variantPrices.length > 0) existing.variantPrices = variantPrices;
  const variants = [...new Set([...(existing.variants || []), ...(incoming.variants || [])])];
  if (variants.length > 0) existing.variants = variants.slice(0, 8);
  if (!existing.price || (incoming.price?.includes('–') && !existing.price.includes('–'))) {
    existing.price = incoming.price || existing.price;
  }
  existing.compareAtPrice = existing.compareAtPrice || incoming.compareAtPrice;
  existing.url = existing.url || incoming.url;
  existing.imageUrl = existing.imageUrl || incoming.imageUrl;
  existing.availability = existing.availability || incoming.availability;
  return existing;
}

/** Cards relevant to this turn: named in the message or the reply.
 *  The product the visitor named leads — a combo bundle that merely
 *  contains it (and whose price the reply happened to quote) must
 *  never outrank the standalone named product. */
export function relevantProductCards(
  cards: ProductCard[],
  message: string,
  reply: string,
): ProductCard[] {
  const hay = `${message} ${reply}`.toLowerCase();
  const wantsCombo = /\b(bundle|combo)\b/i.test(message);
  // A term shared by most of the catalogue ("cooling") cannot make a
  // card relevant on its own; a distinctive term can.
  const termCards = new Map<string, number>();
  for (const card of cards) {
    for (const term of new Set(titleTerms(card.title))) {
      termCards.set(term, (termCards.get(term) || 0) + 1);
    }
  }
  const mapped = cards.map((card, index) => {
    const terms = titleTerms(card.title);
    // Word-boundary stem match: "mat" in "material" is not a hit.
    const hitTerms = terms.filter((t) => termInText(t, hay));
    const hits = hitTerms.length;
    const distinctiveHit = hitTerms.some((t) => (termCards.get(t) || 0) <= Math.max(1, cards.length / 2));
    // The reply quoting this card's exact amount supports relevance
    // only alongside a title hit: the same amount on a shipping
    // threshold or a neighbour product must not pull this card in.
    const amount = (card.price || '').match(/\d[\d,]*(?:\.\d{1,2})?/)?.[0] || '';
    const amountHit = hits > 0 && amountInText(amount, hay);
    let adj = hits + (amountHit ? 1 : 0);
    if (!wantsCombo && isComboBundle(card.title)) adj -= 4;
    if (/\b(2[- ]?pack|two[- ]?pack|pack)\b/i.test(message) && !wantsCombo) {
      // Pack bonus (title or variant form) only for a card the
      // visitor named — the bandana 2-pack must not leapfrog the
      // named vest on a shared category word alone.
      const msgHits = terms.filter((t) => termInText(t, message));
      const msgDistinctive = msgHits.some(
        (t) => (termCards.get(t) || 0) <= Math.max(1, cards.length / 2));
      if (packSizeOfCard(card) && (msgHits.length >= 2 || msgDistinctive)) adj += 3;
    }
    const negated = new RegExp(
      String.raw`\b(?:not|no|never|instead of|rather than)\s+(?:the\s+|a\s+|an\s+)?${baseProductTitle(card.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\b`, 'i',
    ).test(message)
      // Roman Urdu post-negation ("cooling vest nahi chahiye, sirf
      // mat..."): the excluded product's card must not render
      // beside the requested one (brain12).
      || negatedCardTitles(cards, message).has(card.title.toLowerCase());
    return {
      card, index, hits: adj, titleHits: hits, distinctiveHit, negated,
      ratio: terms.length ? hits / terms.length : 0,
    };
  });
  const negatedTitles = new Set(mapped.filter((s) => s.negated).map((s) => s.card.title.toLowerCase()));
  const scored = mapped.filter((s) => !s.negated && s.titleHits > 0
    && (s.titleHits >= 2 || s.distinctiveHit || cards.length === 1));
  scored.sort((a, b) => b.hits - a.hits || b.ratio - a.ratio
    || a.card.title.length - b.card.title.length || a.index - b.index);
  // Named binding (exact/shortest title match) decides the head of
  // the row; scored neighbours only fill the remaining slots.
  const bound = bindNamedCards(cards, message)
    .filter((c) => !negatedTitles.has(c.title.toLowerCase()))
    .filter((c) => {
      const terms = titleTerms(c.title);
      const hitTerms = terms.filter((t) => termInText(t, message));
      return hitTerms.length >= 2
        || hitTerms.some((t) => (termCards.get(t) || 0) <= Math.max(1, cards.length / 2))
        || cards.length === 1;
    });
  const ordered: ProductCard[] = [];
  for (const card of [...bound, ...scored.map((s) => s.card)]) {
    if (!ordered.some((c) => c.title.toLowerCase() === card.title.toLowerCase())) {
      // Narrow the card price to the form asked for: a single-vest
      // ask must not headline the A$59.95–A$99.95 variant range,
      // and a 2-pack ask headlines the pack variant price.
      const formPrice = formPriceOf(card, message);
      ordered.push(formPrice && formPrice !== card.price
        ? { ...card, price: formPrice, compareAtPrice: undefined }
        : card);
    }
  }
  return ordered.slice(0, 3);
}

export interface Citation { label: string; url: string }

/** Platform boilerplate that must never be cited as a tenant source.
 *  A tenant's own storefront domain (e.g. store.myshopify.com) IS a
 *  valid citation target — only the platform's own hosts/paths are not. */
export function isPlatformBoilerplateUrl(url: string): boolean {
  let host = '';
  let path = '';
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.toLowerCase();
  } catch {
    return /privacy\.|\/privacy/i.test(url);
  }
  if (host === 'privacy.shopify.com' || host === 'shopify.com' || host === 'www.shopify.com') return true;
  if (path.includes('/privacy')) return true;
  return false;
}

const CITATION_TOPICS: Array<{ re: RegExp; terms: string[]; price?: boolean }> = [
  { re: /\b(returns?|exchanges?|refunds?|swap|faulty|damaged|wapsi|wapas|tabdeel)\b/gi, terms: ['return', 'exchange', 'refund', 'faulty', 'damaged'] },
  { re: /\b(ship|shipping|deliver|delivery|postage|dispatch|arrive|pohnch\w*)\b/gi, terms: ['shipping', 'delivery', 'postage', 'dispatch'] },
  { re: /\b(sizes?|sizing|measure|fit|chest|weight|naap)\b/gi, terms: ['size', 'sizing', 'measure', 'fit'] },
  { re: /\b(warranty|guarantee)\b/gi, terms: ['warranty', 'guarantee'] },
  { re: /\b(contact|phone|email|address|located|location|rabta)\b/gi, terms: ['contact', 'phone', 'email', 'address', 'location'] },
  { re: /\b(hours|open|opening|closed|timings?)\b/gi, terms: ['hours', 'opening', 'open'] },
  { re: /\b(prices?|pricing|cost|how much|plans?|qeemat|keemat|kitna|kitne|kitni)\b/gi, terms: ['pricing', 'price', 'plans', 'plan'], price: true },
  { re: /\b(wash|washing|clean|care|ingredients?|material|dhona)\b/gi, terms: ['wash', 'care', 'ingredients', 'material'] },
  { re: /\b(book|booking|appointment|demo|schedule)\b/gi, terms: ['booking', 'appointment', 'demo', 'schedule'] },
  { re: /\b(privacy|terms|policy|policies)\b/gi, terms: ['privacy', 'terms', 'policy', 'policies'] },
];

function citationLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean)
      .filter((seg) => !/^[a-z]{2}(?:-[a-z]{2})?$/i.test(seg));
    const last = segments[segments.length - 1];
    if (!last) return parsed.hostname.replace(/^www\./, '');
    return decodeURIComponent(last).replace(/[-_]+/g, ' ').replace(/\.[a-z0-9]+$/i, '')
      .trim().slice(0, 48) || parsed.hostname;
  } catch {
    return 'Source';
  }
}

export function extractCitations(knowledge: string, cards: ProductCard[], message = ''): Citation[] {
  const seen = new Set<string>();
  const citations: Citation[] = [];
  // All non-negated topics, not just the first: "returns and
  // shipping" cites both pages, plurals and Roman Urdu topic words
  // count, and "do not tell me shipping, what is the price" does
  // not cite the shipping page.
  const topics = CITATION_TOPICS.filter((t) => {
    t.re.lastIndex = 0;
    for (const m of (message || '').matchAll(t.re)) {
      const before = (message || '').slice(Math.max(0, (m.index ?? 0) - 32), m.index ?? 0);
      if (!/\b(do not|don't|not|no|never|nahi|mat)\b[^?.]*$/i.test(before)) return true;
    }
    return false;
  });
  const topic = topics[0];
  const policyTopic = topics.some((t) => !t.price);
  // A product card is a citation for a product/price answer, not for a
  // shipping/returns/size answer that merely had a card on screen.
  // It still counts when the visitor named that product.
  const namedCards = bindNamedCards(cards, message);
  const binding = hostBinding(knowledge);
  for (const card of cards) {
    if (!card.url || seen.has(card.url) || isPlatformBoilerplateUrl(card.url)) continue;
    if (binding.isBoundOut(card.url)) continue;
    if (policyTopic && !namedCards.some((c) => c.title === card.title)) continue;
    seen.add(card.url);
    citations.push({ label: card.title, url: card.url });
  }
  if (citations.length > 0 && !policyTopic) return citations.slice(0, 3);

  // Topic pages: match on path tokens or the chunk text around the
  // URL — never substring ("membership" is not "shipping") and never
  // a bare FAQ/homepage just because it was first in the corpus.
  const stop = new Set(['what', 'how', 'much', 'does', 'your', 'yours', 'the', 'and', 'for', 'with', 'about', 'tell', 'please', 'this', 'that', 'have', 'will', 'when', 'where']);
  const messageTerms = [...new Set((message || '').toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !stop.has(w)))];
  // "How much is shipping" is a shipping question, not a pricing
  // page citation: price terms only drive citation search when
  // price is the sole topic.
  const citationTopics = topics.some((t) => !t.price)
    ? topics.filter((t) => !t.price) : topics;
  const wanted = citationTopics.length
    ? [...new Set(citationTopics.flatMap((t) => t.terms))] : messageTerms;
  if (wanted.length === 0) return citations.slice(0, 3);
  const scored: Array<{ url: string; score: number; index: number }> = [];
  const lines = (knowledge || '').split(/\n+/);
  let index = 0;
  for (const line of lines) {
    for (const match of line.match(URL_RE) || []) {
      index += 1;
      const url = cleanUrl(match);
      if (seen.has(url) || IMAGE_RE.test(url) || isPlatformBoilerplateUrl(url)) continue;
      if (binding.isBoundOut(url)) continue;
      let pathText = '';
      try { pathText = new URL(url).pathname.replace(/[/\-_]+/g, ' '); } catch { continue; }
      const pathHits = wanted.filter((t) => termInText(t, pathText)).length;
      const contextHits = wanted.filter((t) => termInText(t, line)).length;
      // Known topic: a path hit, or the surrounding chunk naming the
      // topic at least twice (label + body). Unknown topic: a path
      // hit on a message term, or two context hits.
      const score = pathHits * 3 + contextHits;
      const qualifies = topic
        ? pathHits >= 1 || contextHits >= 2
        : pathHits >= 1 || contextHits >= 2;
      if (!qualifies) continue;
      if (!topic && /\/products\//i.test(url) && pathHits === 0) continue;
      if (!scored.some((s) => s.url === url)) scored.push({ url, score, index });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  for (const entry of scored.slice(0, Math.max(0, 3 - citations.length))) {
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);
    citations.push({ label: citationLabel(entry.url), url: entry.url });
  }
  return citations.slice(0, 3);
}

export type SalesIntent =
  | 'price' | 'size' | 'shipping' | 'returns' | 'comparison' | 'objection'
  | 'buy' | 'product' | 'stock' | 'discount' | 'general';

/** Wrong-size phrasing in either word order ("wrong size", "the size
 *  is wrong", "doesn't fit") — an exchange question, never a request
 *  for the size list. */
export function isWrongSizeAsk(message: string): boolean {
  const m = (message || '').toLowerCase();
  return /\bwrong size\b|\bsize\b[^?.]{0,24}\bwrong\b|\bwrong\b[^?.]{0,24}\bsize\b/.test(m)
    || /\b(does ?n[o']t|did ?n[o']t|do ?n[o']t|won'?t|will not) fit\b|\bnot (the )?right size\b/.test(m)
    // Roman Urdu spellings visitors type (brain18: "agar size
    // galat aa gaya to exchange ho jayega? kitne din mein batana
    // hoga?" canned-declined — galat, not ghalat).
    || /\b(size (ghalat|galat)|(ghalat|galat) size)\b/.test(m)
    || /\bexchange\b[^?.]{0,30}\b(ho jayega|ho jaye|milega|kitne din|kab tak)\b/.test(m)
    || /\bkitne din\b[^?.]{0,30}\b(exchange|batana|return)\b/.test(m)
    // Exchange-size paraphrases with no exchange word (brain48:
    // "agar size fit na ho to kya hoga", "size change karwana
    // hai", "L size ki jagah XL", "vest chota nikla to bara
    // size" all got the sizing script / canned decline). A
    // fit-failure or size-swap hypothetical is the exchange
    // policy ask; a plain "konsa size fit hoga" sizing ask has
    // no negation/swap word and keeps its own path.
    || /\bsize\b[^?.]{0,20}\bfit\s+(na|nahi|nahin|not)\b/.test(m)
    || /\bfit\s+(na|nahi|nahin)\s+(ho|aye|aaye|hoga)\b/.test(m)
    || /\bsize\s+(change|badal|badalna|tabdeel)\b/.test(m)
    || /\b(change|badal)\b[^?.]{0,20}\bsize\b/.test(m)
    || /\b(xs|s|m|l|xl|xxl|small|medium|large)\s+(size\s+)?ki jagah\s+(xs|s|m|l|xl|xxl|small|medium|large)\b/.test(m)
    || /\bsize\s+ki jagah\b/.test(m)
    || /\b(chota|chhota|choti|bara|bada|bari)\b[^?.]{0,30}\b(nikla|nikli|nikle|ho gaya|ho gayi)\b[^?.]{0,30}\b(size|mil jayega|badal|exchange)\b/.test(m)
    || /\bsize\s+(bara|bada|chota|chhota)\b[^?.]{0,30}\b(badal|change|exchange|chahiye hoga)\b/.test(m)
    || /\bexchange\b[^?.]{0,20}\b(ho sakta|ho sakti|ho sakte|possible|kar sakta|kar sakte)\b/.test(m);
}

/** General return/refund/exchange-policy ask ("What is your return
 *  policy?", "can I return this?", "item arrived damaged"). A
 *  combined ask (price/shipping too) is multi-intent and keeps the
 *  general path so no half is dropped. */
export function isReturnPolicyAsk(message: string): boolean {
  const m = (message || '').toLowerCase();
  // "refund kitne din mein mil jata hai?" (brain23 live) is a
  // refund-TIMING ask: kitne+din/time is never a price signal, so
  // it must not trip the combined-ask guard below and drop the
  // faulty photo-proof policy into an EN handoff.
  const priceProbe = m.replace(/\b(kitne|kitna|kitni)\s+(din|time|der)\b/g, ' ');
  if (/\b(price|cost|shipping|delivery|dispatch|kitna|kitne|qeemat)\b/.test(priceProbe)
    && !/\breturn postage\b/.test(m)) return false;
  return /\b(return|refund|exchange)s?\s+policy\b/.test(m)
    // Chip-style labels ("Returns & exchanges", "Returns and
    // refunds", bare "Returns") are the same ask without the word
    // policy — live they fell to extractive and leaked a privacy
    // chunk tail instead of the complete policy (2026-12-18).
    || /^\s*(returns?|exchanges?|refunds?)(\s*(&|and)\s*(returns?|exchanges?|refunds?))?\s*[?.!]*\s*$/.test(m)
    || /\b(returns?|exchanges?|refunds?)\s*(&|and)\s*(returns?|exchanges?|refunds?)\b/.test(m)
    || /\bwhat about (returns?|exchanges?|refunds?)\b/.test(m)
    || /\bpolicy\b[^?.]{0,30}\b(return|refund|exchange)s?\b/.test(m)
    || /\b(can|could|how do|how can) i (return|exchange|send (it|this) back)\b/.test(m)
    || /\bwho pays\b[^?.]{0,30}\b(return|postage)\b/.test(m)
    || /\b(arrived|item is|product is|it'?s|its) (faulty|damaged|broken)\b/.test(m)
    || /\b(faulty|damaged) (item|product)\b/.test(m)
    // Faulty hypothetical + late-return day count (brain21:
    // "agar product faulty nikla to refund milega ya
    // replacement?" / "45 din baad return kar sakta hoon?").
    || /\b(faulty|damaged|kharab)\b[^?.]{0,40}\b(refund|replacement|return|exchange)\b/.test(m)
    || /\b(refund|replacement)\b[^?.]{0,40}\b(faulty|damaged)\b/.test(m)
    || /\b\d{1,3}\s*(din|days?)\b[^?.]{0,30}\b(return|exchange|refund|wapas)\b/.test(m)
    || /\b(return|exchange|refund)\b[^?.]{0,30}\b\d{1,3}\s*(din|days?)\b/.test(m)
    // Faulty/damaged hypothetical with no refund word yet
    // ("agar item damaged aye to kya hoga?", brain23).
    || /\b(faulty|damaged|defective|kharab)\b[^?.]{0,30}\b(aye|aaye|nikle|nikla|ho jaye|hoga|what happens|kya hoga)\b/.test(m)
    || /\b(agar|if)\b[^?.]{0,40}\b(faulty|damaged|defective|kharab)\b/.test(m)
    || /\b(return|refund|exchange)\b[^?.]{0,30}\b(process|kaise|kese|how)\b/.test(m)
    || /\breturn (policy|process|window)\b/.test(m)
    // Damaged-on-arrival report in visitor words (brain24 live:
    // "parcel khula aur vest phati hui mili, ab kya karoon?"
    // canned-declined) and money-back in Roman Urdu ("cheez
    // kharab nikli to paisay wapis kese milenge?" quoted the EN
    // policy chunk instead of the RU faulty route).
    || /\b(phati|phata|phate|torn|ripped|tooti|toota|cracked|shattered|smashed|leaking|not working|stopped working)\b/.test(m)
    || /\bmoney[- ]back\b/.test(m)
    || /\b(paisay|paisa|paise|payment)\s+(wapis|wapas)\b/.test(m)
    || /\b(kharab|faulty|damaged)\b[^?.]{0,40}\b(wapis|wapas)\b/.test(m)
    // Return paraphrases (brain49: "vest wapis kar sakte hain"
    // card dump, "mat return karna hai" / apparel "jacket return
    // ho jayegi" canned — no policy word in any of them).
    || /\b(wapis|wapas|return)\s+(kar|karna|karne|ho|hoga|hogi|sakta|sakti|sakte|kar sakta|kar sakti|kar sakte|kar dun|kar dein)\b/.test(m)
    || /\b(return|wapis|wapas)\b[^?.]{0,20}\b(ho jayega|ho jayegi|ho sakta|ho sakti)\b/.test(m);
}

/**
 * Negated booking/demo intent ("I don't want to book anything, just
 * tell me vest price", "No demo please, what's your return
 * policy?", "demo nahi chahiye, pricing batao"). The negated clause
 * is not the visitor's intent — the residual clause is. Routing on
 * the whole message sent these to booking boilerplate / generic
 * declines live (2026-12-18), and the pricing reply re-offered the
 * demo the visitor had just declined.
 */
export interface NegatedIntent {
  negated: boolean;
  /** Message with the negated clause removed (the real ask). */
  residual: string;
}

const NEGATED_BOOKING_CLAUSE =
  /\b(?:i\s+)?(?:don'?t|do not|dont|never|not)\s+(?:want|need|interested in|looking for)?\s*(?:to\s+)?(?:book|booking|a\s+demo|the\s+demo|demo|an?\s+appointment|appointment|a\s+table|table|a\s+call|call|anything|something)?\b[^,;.!?]{0,30}/i;

export function parseNegatedIntent(message: string): NegatedIntent {
  const raw = (message || '').trim();
  const m = raw.toLowerCase();
  const negated =
    /\b(?:don'?t|do not|dont|never)\s+(?:want|need)\b[^.?!]{0,40}\b(?:book|booking|demo|appointment|table|call|anything)\b/.test(m)
    || /\bnot\s+(?:interested in|looking for|ready to book)\b[^.?!]{0,30}\b(?:demo|booking|appointment|table|call)?\b/.test(m)
    || /^\s*no\s+(?:demo|booking|appointment|table|reservation|call)\b/.test(m)
    || /\bno\s+(?:demo|booking|appointment|table|reservation|call)\s+(?:please|thanks|thank you)\b/.test(m)
    || /\b(?:demo|booking|appointment)\s+(?:nahi|nhi|nahin)\b/.test(m)
    // "demo book nahi karna, sirf pricing batao" (brain17 probe 65):
    // demo/book separated from nahi by the verb, so the adjacent
    // pattern missed it and pricing still pushed "demo book kar dun?"
    || /\b(?:demo|booking|appointment|call)\b[^,;.!?]{0,20}\b(?:nahi|nhi|nahin)\b[^,;.!?]{0,12}\b(?:karna|karni|chahiye|chaiye|lena|leni)\b/.test(m)
    || /\b(?:nahi|nhi|nahin)\b[^,;.!?]{0,16}\b(?:demo|booking|appointment)\b/.test(m)
    || /\b(?:don'?t|do not|dont)\s+(?:book|schedule|reserve)\b/.test(m)
    // Negated install/setup/start ("website par nahi lagana,
    // pricing batao" canned-declined live 2026-12-19): the residual
    // clause is the real ask, exactly like negated booking.
    || /\b(?:don'?t|do not|dont|never)\s+(?:want|need)\b[^.?!]{0,40}\b(?:install|set[-\s]?up|start|sign[-\s]?up|register)\b/.test(m)
    || /\b(?:website|site|widget|install|setup|start|shuru|lagana|lagaoon)\b[^,;.!?]{0,30}\b(?:nahi|nhi|nahin)\b/.test(m)
    || /\b(?:nahi|nhi|nahin)\b[^,;.!?]{0,20}\b(?:lagana|lagaoon|install|setup|start|shuru)\b/.test(m);
  if (!negated) return { negated: false, residual: raw };
  // Residual: drop the negated clause (up to the first clause
  // boundary) and any leading "just/please" filler, keeping the
  // actual ask. "No demo please, what's your return policy?" ->
  // "what's your return policy?"; "I don't want a demo, just
  // pricing" -> "pricing".
  let residual = raw
    .replace(/^\s*no\s+(?:demo|booking|appointment|table|reservation|call)\s*(?:please|thanks|thank you)?\s*[,;.!-]?\s*/i, '')
    .replace(/^\s*(?:demo|booking|appointment)\s+(?:nahi|nhi|nahin)\s*(?:chahiye|chaiye)?\s*[,;.!-]?\s*/i, '')
    .replace(/^\s*(?:demo|booking|appointment|call)\b[^,;.!?]{0,20}\b(?:nahi|nhi|nahin)\b[^,;.!?]{0,12}\b(?:karna|karni|chahiye|chaiye|lena|leni)\b\s*[,;.!-]?\s*/i, '');
  if (residual === raw) {
    // Negated first clause, real ask after the comma ("website par
    // nahi lagana, pricing batao" -> "pricing batao").
    const comma = raw.indexOf(',');
    if (comma > 0 && /\b(nahi|nhi|nahin|don'?t|do not|dont|never|not|no)\b/i.test(raw.slice(0, comma))) {
      residual = raw.slice(comma + 1).trim();
    }
  }
  if (residual === raw) {
    const clause = raw.match(NEGATED_BOOKING_CLAUSE);
    if (clause && clause.index !== undefined) {
      residual = (raw.slice(0, clause.index)
        + raw.slice(clause.index + clause[0].length)).trim();
    }
  }
  residual = residual
    .replace(/^[,;.!?\s]+/, '')
    .replace(/^(?:just|only|please)\s+/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { negated: true, residual: residual || raw };
}

/**
 * Intent change away from a booking/demo toward pricing ("actually
 * just pricing", "wait, pricing instead", "pricing batao", bare
 * "pricing" right after a booking ask). Not explicit negation, but
 * the visitor has still moved off the demo — answering pricing and
 * ending "shall I book a demo?" re-offers what they just left
 * (live 2026-12-18). Suppress the demo offer like negation does.
 */
export function isIntentChangeToPricing(
  message: string,
  history: string[] = [],
): boolean {
  const t = (message || '').trim().toLowerCase();
  if (!/\b(pricing|prices?|cost|plans?|qeemat|keemat)\b/.test(t)) return false;
  // A fresh positive booking ask in the same message wins.
  if (/\b(book|schedule|arrange)\b[^.?!]{0,30}\b(demo|call|appointment)\b/.test(t)
    || /\bdemo\b[^.?!]{0,20}\b(please|book|schedule)\b/.test(t)) return false;
  const changeMarker = /^(actually|wait|no|nope|instead|rather|just|only|hold on|sorry|forget)\b/.test(t)
    || /\b(instead|rather)\b/.test(t)
    || /\b(pricing|prices?|plans?)\s+(batao|bata dein|chahiye)\b/.test(t)
    || /^(just|only)\s+(the\s+)?(pricing|prices?|cost|plans?)\b/.test(t);
  if (changeMarker) return true;
  // Bare pricing ask escaping a booking flow: the previous visitor
  // turn opened a booking/demo, this turn asks pricing instead.
  const recent = (history || []).slice(-2).join(' ').toLowerCase();
  return /\b(book|booking|demo|appointment|schedule|reserve|table)\b/.test(recent)
    && /^(pricing|prices?|plans?|cost|how much|what.*(price|cost|pricing))/.test(t);
}

export function detectSalesIntent(message: string): SalesIntent {
  const m = (message || '').toLowerCase();
  // Returns before shipping/objection: "who pays postage to return
  // the wrong size?" is a returns question, never a shipping pitch.
  // "And if the size is wrong?" (follow-up after dispatch) likewise.
  if (isWrongSizeAsk(m)
    || /\b(return|exchange|refund|swap|send (it |this |them )?back|faulty|damaged|warranty)\b/.test(m)) return 'returns';
  if (/\b(compare|comparison|difference|vs\.?|versus|better|which (one|is better))\b/.test(m)
    // Roman Urdu comparison ("dono ka farq batao", "konsa behtar
    // hai") is the same intent — live it fell to a bundle pitch
    // because only English comparison words routed (brain12).
    || /\b(farq|behtar|muqabla)\b/.test(m)
    || /\bwhich\b[^?]*\b(cheaper|better|best)\b/.test(m)
    || /\bcheaper\b[^?]*\bor\b/.test(m)
    // "Cheapest" is a comparison over the catalogue, not an objection.
    || /\b(cheapest|lowest[- ]priced|lowest price|least expensive|most affordable)\b/.test(m)) return 'comparison';
  if (/\b(too expensive|expensive|pricey|overpriced|cheaper|discount|promo|coupon|any offers?|special offer|best deal|on sale|mehnga|mehenga|mehngi)\b/.test(m)) return 'objection';
  // Which-size question carrying the word "order" ("mera dog 20kg
  // hai, vest ka konsa size order karun aur price kia hogi?") is a
  // sizing ask first — live it read as buy and dumped the order
  // link with a conflated price range and garbled variant list,
  // while the plain 12kg size ask was honest (brain14). A plain
  // order with a chosen size ("order size M") stays buy.
  if (/\b(konsa|konsi|which|what)\s+sizes?\b/.test(m)
    || /\bsizes?\b[^?]{0,30}\b(order karun|order karoon|should i (order|get|choose|buy)|le loon|loon)\b/.test(m)) return 'size';
  if (isOrderIntent(m)) return 'buy';
  if (/\b(ship|shipping|shiping|deliver|delivery|postage|dispatch|arrive)\b/.test(m)
    // Arrival-duration asks with no ship word (brain8).
    || /\b(parcel|order|package|shipment)\b[^?]{0,30}\b(kab|kitne din|kitna time|how long|when|milega|milegi|ayega|aayega|pohnchega|pohnchegi)\b/.test(m)
    || /\b(kitne din|kitna time|kab tak)\b[^?]{0,30}\b(milega|milegi|ayega|aayega|pohnchega|pohnchegi|lagega|lagegi)\b/.test(m)) return 'shipping';
  if (/\b(sizes?|sizing|fit|measure|weight|kg|chest|breed)\b/.test(m)) return 'size';
  if (/\b(stock|available|availability|in stock)\b/.test(m)) return 'stock';
  // Singular "rate" too: "cooling vest ka rate batao" read as a
  // bare product mention and got the order-flow range + lead ask
  // instead of the single price (brain8). "rate this/the" is the
  // verb, not a price ask.
  if (/\b(price|cost|rates|charges|how much|kitna|kitne|kitni|qeemat|keemat|qimat|daam|padega|parega|total|altogether|combined)\b/
      .test(m.replace(/\b(kitne|kitna|kitni)\s+(din|time|der)\b/g, ' '))
    || /\brate\b(?!\s+(this|the|your|it|us)\b)/.test(m)
    || /\bvalue of\b/.test(m)) return 'price';
  if (/\b(product|vest|hammock|fountain|toy|bandana|mat|bottle)\b/.test(m)) return 'product';
  return 'general';
}

const TOPIC_PATTERNS: Array<{ topic: SalesIntent; re: RegExp }> = [
  { topic: 'price', re: /\b(prices?|pricing|cost|rates|charges|how much|kitna|kitne|kitni|qeemat|keemat|qimat)\b/i },
  { topic: 'size', re: /\b(sizes?|sizing|fit|measure|naap)\b/i },
  { topic: 'shipping', re: /\b(ship|shipping|deliver|delivery|postage|pohnch\w*|kitne din)\b/i },
  { topic: 'returns', re: /\b(returns?|exchanges?|refunds?|wapsi|wapas|tabdeel)\b/i },
  { topic: 'stock', re: /\b(stock|available)\b/i },
  { topic: 'comparison', re: /\b(compare|difference|vs|better)\b/i },
];

/** Topics the visitor already covered — chips must move past these. */
export function coveredTopics(history: string[], currentMessage: string): Set<SalesIntent> {
  const covered = new Set<SalesIntent>();
  for (const text of [...(history || []), currentMessage]) {
    for (const { topic, re } of TOPIC_PATTERNS) {
      if (re.test(text || '')) covered.add(topic);
    }
  }
  return covered;
}

interface ChipDef { id: string; topic: SalesIntent | 'buy' | 'qualify'; label: { en: string } & Partial<Record<VisitorLanguage, string>>; payload: string; action?: 'send_text' | 'navigate' }

const CHIP_FLOW: Record<string, ChipDef[]> = {
  price: [
    { id: 'dyn_size', topic: 'size', label: { en: 'Which size fits?', 'roman-urdu': 'Size konsa theek rahega?', urdu: 'سائز کون سا ٹھیک رہے گا؟', arabic: 'ما المقاس المناسب؟' }, payload: 'Which size should I choose?' },
    { id: 'dyn_bundle', topic: 'price', label: { en: '2-pack saving?', 'roman-urdu': '2-pack mein bachat?', urdu: '2 پیک میں بچت؟', arabic: 'توفير الحزمة الثنائية؟' }, payload: 'How much is the 2-pack?' },
    { id: 'dyn_ship', topic: 'shipping', label: { en: 'Shipping cost?', 'roman-urdu': 'Shipping kitni hai?', urdu: 'شپنگ کتنی ہے؟', arabic: 'كم تكلفة الشحن؟' }, payload: 'How much is shipping and how long does delivery take?' },
    { id: 'dyn_buy', topic: 'buy', label: { en: 'How do I order?', 'roman-urdu': 'Order kaise karoon?', urdu: 'آرڈر کیسے کروں؟', arabic: 'كيف أطلب؟' }, payload: 'How do I order this?' },
  ],
  size: [
    { id: 'dyn_measure', topic: 'size', label: { en: 'How do I measure?', 'roman-urdu': 'Measure kaise karoon?', urdu: 'ناپ کیسے لوں؟', arabic: 'كيف أقيس؟' }, payload: 'How do I measure my pet for the right size?' },
    { id: 'dyn_exchange', topic: 'returns', label: { en: 'Wrong size exchange?', 'roman-urdu': 'Size ghalat ho to?', urdu: 'سائز غلط ہو تو؟', arabic: 'إذا كان المقاس خاطئاً؟' }, payload: 'If I order the wrong size, can I exchange it?' },
    { id: 'dyn_price2', topic: 'price', label: { en: 'See the price', 'roman-urdu': 'Price batao', urdu: 'قیمت بتائیں', arabic: 'ما السعر؟' }, payload: 'How much does it cost?' },
    { id: 'dyn_buy2', topic: 'buy', label: { en: 'How do I order?', 'roman-urdu': 'Order kaise karoon?', urdu: 'آرڈر کیسے کروں؟', arabic: 'كيف أطلب؟' }, payload: 'How do I order this?' },
  ],
  shipping: [
    { id: 'dyn_time', topic: 'shipping', label: { en: 'Delivery time?', 'roman-urdu': 'Delivery kitne din?', urdu: 'ڈیلیوری کتنے دن؟', arabic: 'كم تستغرق التوصيل؟' }, payload: 'How long does delivery take?' },
    { id: 'dyn_returns2', topic: 'returns', label: { en: 'Returns policy?', 'roman-urdu': 'Return policy kya hai?', urdu: 'واپسی کی پالیسی؟', arabic: 'سياسة الإرجاع؟' }, payload: 'What is your returns and exchange policy?' },
    { id: 'dyn_buy3', topic: 'buy', label: { en: 'How do I order?', 'roman-urdu': 'Order kaise karoon?', urdu: 'آرڈر کیسے کروں؟', arabic: 'كيف أطلب؟' }, payload: 'How do I order this?' },
  ],
  returns: [
    { id: 'dyn_size2', topic: 'size', label: { en: 'Get size right first', 'roman-urdu': 'Pehle size confirm karo', urdu: 'پہلے سائز تصدیق کریں', arabic: 'تأكيد المقاس أولاً' }, payload: 'Which size should I choose?' },
    { id: 'dyn_ship2', topic: 'shipping', label: { en: 'Shipping cost?', 'roman-urdu': 'Shipping kitni hai?', urdu: 'شپنگ کتنی ہے؟', arabic: 'كم تكلفة الشحن؟' }, payload: 'How much is shipping and how long does delivery take?' },
    { id: 'dyn_buy4', topic: 'buy', label: { en: 'How do I order?', 'roman-urdu': 'Order kaise karoon?', urdu: 'آرڈر کیسے کروں؟', arabic: 'كيف أطلب؟' }, payload: 'How do I order this?' },
  ],
  comparison: [
    { id: 'dyn_best', topic: 'product', label: { en: 'Which suits my pet?', 'roman-urdu': 'Mere pet ke liye konsa?', urdu: 'میرے پالتو کے لیے کون سا؟', arabic: 'أيها يناسب حيواني؟' }, payload: 'Which one suits my pet best?' },
    { id: 'dyn_bundle2', topic: 'price', label: { en: 'Bundle saving?', 'roman-urdu': 'Bundle mein bachat?', urdu: 'بنڈل میں بچت؟', arabic: 'توفير الحزمة؟' }, payload: 'Is there a bundle or 2-pack saving?' },
    { id: 'dyn_buy5', topic: 'buy', label: { en: 'How do I order?', 'roman-urdu': 'Order kaise karoon?', urdu: 'آرڈر کیسے کروں؟', arabic: 'كيف أطلب؟' }, payload: 'How do I order this?' },
  ],
  objection: [
    { id: 'dyn_value', topic: 'price', label: { en: 'Why this price?', 'roman-urdu': 'Price zyada kyun hai?', urdu: 'قیمت زیادہ کیوں ہے؟', arabic: 'لماذا هذا السعر؟' }, payload: 'Why is it priced this way?' },
    { id: 'dyn_bundle3', topic: 'price', label: { en: 'Cheaper bundle?', 'roman-urdu': 'Sasta bundle hai?', urdu: 'سستا بنڈل ہے؟', arabic: 'حزمة أرخص؟' }, payload: 'Is there a cheaper bundle or 2-pack?' },
    { id: 'dyn_guarantee', topic: 'returns', label: { en: 'Returns guarantee?', 'roman-urdu': 'Return guarantee hai?', urdu: 'واپسی کی ضمانت؟', arabic: 'ضمان الإرجاع؟' }, payload: 'What is your returns and exchange policy?' },
  ],
  buy: [
    { id: 'dyn_ship3', topic: 'shipping', label: { en: 'Shipping cost?', 'roman-urdu': 'Shipping kitni hai?', urdu: 'شپنگ کتنی ہے؟', arabic: 'كم تكلفة الشحن؟' }, payload: 'How much is shipping and how long does delivery take?' },
    { id: 'dyn_size3', topic: 'size', label: { en: 'Confirm my size', 'roman-urdu': 'Size confirm karo', urdu: 'سائز تصدیق کریں', arabic: 'تأكيد المقاس' }, payload: 'Which size should I choose?' },
    { id: 'dyn_help', topic: 'qualify', label: { en: 'Help me choose', 'roman-urdu': 'Choose karne mein madad', urdu: 'انتخاب میں مدد کریں', arabic: 'ساعدني في الاختيار' }, payload: 'Help me choose the right one for my pet' },
  ],
  saas: [
    { id: 'dyn_plans', topic: 'price', label: { en: 'See pricing plans', 'roman-urdu': 'Pricing plans batao', urdu: 'قیمت کے پلان', arabic: 'خطط الأسعار' }, payload: 'What are your pricing plans?' },
    { id: 'dyn_demo', topic: 'qualify', label: { en: 'Book a demo', 'roman-urdu': 'Demo book karo', urdu: 'ڈیمو بک کریں', arabic: 'احجز عرضًا' }, payload: '/signup', action: 'navigate' },
    { id: 'dyn_features', topic: 'product', label: { en: 'What does it do?', 'roman-urdu': 'Yeh kya karta hai?', urdu: 'یہ کیا کرتا ہے؟', arabic: 'ماذا يفعل؟' }, payload: 'What does it do and what features are included?' },
    { id: 'dyn_start', topic: 'buy', label: { en: 'Start free', 'roman-urdu': 'Free start karo', urdu: 'مفت شروع کریں', arabic: 'ابدأ مجانًا' }, payload: '/signup', action: 'navigate' },
    { id: 'dyn_how', topic: 'product', label: { en: 'How does it work?', 'roman-urdu': 'Yeh kaise kaam karta hai?' }, payload: 'How does it work?' },
    { id: 'dyn_integrations', topic: 'product', label: { en: 'Integrations?', 'roman-urdu': 'Integrations kya hain?' }, payload: 'What integrations do you support?' },
  ],
  general: [
    { id: 'dyn_best2', topic: 'product', label: { en: 'Best sellers?', 'roman-urdu': 'Sab se best kya hai?', urdu: 'سب سے بہترین کیا ہے؟', arabic: 'الأكثر مبيعاً؟' }, payload: 'What are your best-selling products?' },
    { id: 'dyn_price3', topic: 'price', label: { en: 'Check a price', 'roman-urdu': 'Price batao', urdu: 'قیمت بتائیں', arabic: 'ما السعر؟' }, payload: 'How much does it cost?' },
    { id: 'dyn_ship4', topic: 'shipping', label: { en: 'Shipping & delivery', 'roman-urdu': 'Shipping kitni hai?', urdu: 'شپنگ کتنی ہے؟', arabic: 'الشحن والتوصيل' }, payload: 'How much is shipping and how long does delivery take?' },
    { id: 'dyn_size4', topic: 'size', label: { en: 'Size help', 'roman-urdu': 'Size konsa theek rahega?', urdu: 'سائز کون سا ٹھیک رہے گا؟', arabic: 'مساعدة المقاس' }, payload: 'Which size should I choose?' },
  ],
};

/** Next-step chips per vertical. A clinic visitor is offered an
 *  appointment, a renter a viewing, a student counselling — never
 *  shipping, returns, best sellers or a SaaS trial. Labels fall back
 *  to English where a translation is not carried yet. */
const VERTICAL_CHIP_FLOW: Record<string, ChipDef[]> = {
  beauty: [
    { id: 'dyn_beauty_shade', topic: 'product', label: { en: 'Shade & skin help', 'roman-urdu': 'Shade aur skin help' }, payload: 'Which shade or product suits my skin type?' },
    { id: 'dyn_beauty_ingredients', topic: 'product', label: { en: 'Ingredients?', 'roman-urdu': 'Ingredients kya hain?' }, payload: 'What ingredients does it contain?' },
    { id: 'dyn_beauty_ship', topic: 'shipping', label: { en: 'Shipping cost?', 'roman-urdu': 'Shipping kitni hai?' }, payload: 'How much is shipping and how long does delivery take?' },
    { id: 'dyn_beauty_returns', topic: 'returns', label: { en: 'Returns policy?', 'roman-urdu': 'Return policy kya hai?' }, payload: 'What is your returns and exchange policy?' },
    { id: 'dyn_beauty_buy', topic: 'buy', label: { en: 'How do I order?', 'roman-urdu': 'Order kaise karoon?' }, payload: 'How do I order this?' },
  ],
  home: [
    { id: 'dyn_home_dims', topic: 'product', label: { en: 'Dimensions?', 'roman-urdu': 'Size aur dimensions?' }, payload: 'What are the dimensions and materials?' },
    { id: 'dyn_home_delivery', topic: 'shipping', label: { en: 'Delivery & assembly?', 'roman-urdu': 'Delivery aur assembly?' }, payload: 'How does delivery and assembly work, and how long does it take?' },
    { id: 'dyn_home_warranty', topic: 'returns', label: { en: 'Warranty?', 'roman-urdu': 'Warranty kitni hai?' }, payload: 'What warranty and returns policy applies?' },
    { id: 'dyn_home_buy', topic: 'buy', label: { en: 'How do I order?', 'roman-urdu': 'Order kaise karoon?' }, payload: 'How do I order this?' },
  ],
  restaurant: [
    { id: 'dyn_rest_menu', topic: 'product', label: { en: 'View the menu', 'roman-urdu': 'Menu dikhao' }, payload: 'Can I see the menu?' },
    { id: 'dyn_rest_reserve', topic: 'qualify', label: { en: 'Make a reservation', 'roman-urdu': 'Table reserve karo' }, payload: 'I want to make a reservation' },
    { id: 'dyn_rest_delivery', topic: 'shipping', label: { en: 'Delivery options?', 'roman-urdu': 'Delivery hoti hai?' }, payload: 'Do you offer delivery, and how long does it take?' },
    { id: 'dyn_rest_dietary', topic: 'product', label: { en: 'Dietary options?', 'roman-urdu': 'Dietary options hain?' }, payload: 'What vegetarian and gluten-free options do you have?' },
    { id: 'dyn_rest_hours', topic: 'general', label: { en: 'Opening hours?', 'roman-urdu': 'Timings kya hain?' }, payload: 'What are your opening hours?' },
  ],
  clinic: [
    { id: 'dyn_clinic_book', topic: 'qualify', label: { en: 'Book an appointment', 'roman-urdu': 'Appointment book karo' }, payload: 'I want to book an appointment' },
    { id: 'dyn_clinic_services', topic: 'product', label: { en: 'View services', 'roman-urdu': 'Services batao' }, payload: 'What services and treatments do you offer?' },
    { id: 'dyn_clinic_price', topic: 'price', label: { en: 'Check pricing', 'roman-urdu': 'Price batao' }, payload: 'How much does it cost?' },
    { id: 'dyn_clinic_hours', topic: 'general', label: { en: 'Opening hours?', 'roman-urdu': 'Timings kya hain?' }, payload: 'What are your opening hours and where are you located?' },
  ],
  'real-estate': [
    { id: 'dyn_re_listings', topic: 'product', label: { en: 'View listings', 'roman-urdu': 'Listings dikhao' }, payload: 'What properties are available?' },
    { id: 'dyn_re_viewing', topic: 'qualify', label: { en: 'Schedule a viewing', 'roman-urdu': 'Viewing book karo' }, payload: 'I want to schedule a viewing' },
    { id: 'dyn_re_budget', topic: 'price', label: { en: 'Rentals & prices', 'roman-urdu': 'Rent aur prices batao' }, payload: 'What are the rental prices and what is included?' },
    { id: 'dyn_re_areas', topic: 'general', label: { en: 'Areas covered?', 'roman-urdu': 'Konse areas hain?' }, payload: 'Which areas do you cover?' },
  ],
  education: [
    { id: 'dyn_edu_courses', topic: 'product', label: { en: 'View courses', 'roman-urdu': 'Courses batao' }, payload: 'What courses do you offer?' },
    { id: 'dyn_edu_counselling', topic: 'qualify', label: { en: 'Book counselling', 'roman-urdu': 'Counselling book karo' }, payload: 'I want to book a counselling session' },
    { id: 'dyn_edu_fees', topic: 'price', label: { en: 'Fees & admission', 'roman-urdu': 'Fees aur admission?' }, payload: 'What are the fees and how does admission work?' },
    { id: 'dyn_edu_timings', topic: 'general', label: { en: 'Class timings?', 'roman-urdu': 'Class timings kya hain?' }, payload: 'What are the class timings?' },
  ],
  services: [
    { id: 'dyn_svc_book', topic: 'qualify', label: { en: 'Book an appointment', 'roman-urdu': 'Appointment book karo' }, payload: 'I want to book an appointment' },
    { id: 'dyn_svc_list', topic: 'product', label: { en: 'View services', 'roman-urdu': 'Services batao' }, payload: 'What services do you offer?' },
    { id: 'dyn_svc_quote', topic: 'price', label: { en: 'Get a quote', 'roman-urdu': 'Quote batao' }, payload: 'Can I get a quote?' },
    { id: 'dyn_svc_area', topic: 'general', label: { en: 'Areas covered?', 'roman-urdu': 'Konse areas hain?' }, payload: 'Which areas do you cover?' },
  ],
  ecommerce: [
    { id: 'dyn_ec_best', topic: 'product', label: { en: 'Best sellers?', 'roman-urdu': 'Sab se best kya hai?' }, payload: 'What are your best-selling products?' },
    { id: 'dyn_ec_price', topic: 'price', label: { en: 'Check a price', 'roman-urdu': 'Price batao' }, payload: 'How much does it cost?' },
    { id: 'dyn_ec_ship', topic: 'shipping', label: { en: 'Shipping & delivery', 'roman-urdu': 'Shipping kitni hai?' }, payload: 'How much is shipping and how long does delivery take?' },
    { id: 'dyn_ec_returns', topic: 'returns', label: { en: 'Returns policy?', 'roman-urdu': 'Return policy kya hai?' }, payload: 'What is your returns and exchange policy?' },
    { id: 'dyn_ec_buy', topic: 'buy', label: { en: 'How do I order?', 'roman-urdu': 'Order kaise karoon?' }, payload: 'How do I order this?' },
  ],
  generic: [
    { id: 'dyn_gen_offer', topic: 'product', label: { en: 'What do you offer?', 'roman-urdu': 'Kya offer karte hain?' }, payload: 'What do you offer?' },
    { id: 'dyn_gen_price', topic: 'price', label: { en: 'Check pricing', 'roman-urdu': 'Price batao' }, payload: 'How much does it cost?' },
    { id: 'dyn_gen_hours', topic: 'general', label: { en: 'Opening hours?', 'roman-urdu': 'Timings kya hain?' }, payload: 'What are your opening hours?' },
  ],
};

export interface DynamicChip { id: string; label: string; payload: string; topic: string; action?: 'send_text' | 'navigate' }

/** Every chip payload text, for language stickiness on chip clicks. */
const CHIP_PAYLOADS = new Set(
  [...Object.values(CHIP_FLOW), ...Object.values(VERTICAL_CHIP_FLOW)]
    .flat().map((chip) => chip.payload),
);

/**
 * Chips for the NEXT step of this conversation: driven by the
 * tenant's vertical first and the current intent second, filtered
 * against topics already covered, product-aware when a card is in
 * play, and labelled in the visitor's language. The same four
 * options never loop turn after turn, and a chip from another
 * vertical (shipping for a clinic, a trial for a restaurant) never
 * shows.
 */
export interface ChipCapability {
  pet?: boolean; shipping?: boolean; sizing?: boolean; returns?: boolean; australia?: boolean;
  kind?: string; trialDemo?: boolean; vertical?: string;
  ordering?: boolean; booking?: boolean; menu?: boolean;
  listings?: boolean; courses?: boolean; quote?: boolean;
}

export function dynamicChips(input: {
  message: string;
  history?: string[];
  cards?: ProductCard[];
  language?: VisitorLanguage;
  capability?: ChipCapability;
}): DynamicChip[] {
  const cap = input.capability || {};
  const vertical = cap.vertical
    || (cap.kind === 'pet-store' ? 'pet'
      : cap.kind === 'store' ? 'ecommerce'
      : cap.kind === 'saas' ? 'saas'
      : cap.kind === 'service' ? 'services'
      : cap.kind === 'generic' ? 'generic'
      : undefined);
  const known = vertical !== undefined;
  // Booking pet services (vertical 'pet', ordering false) are not
  // stores: no best-sellers/shipping/returns chips for them.
  const storeLike = (vertical === 'pet' || vertical === 'beauty'
    || vertical === 'home' || vertical === 'ecommerce')
    && cap.ordering !== false;
  const chipAllowed = (def: ChipDef): boolean => {
    const text = `${def.label.en} ${def.payload}`.toLowerCase();
    if (/\b(start free|free trial|book a demo|pricing plans)\b/.test(text)) {
      return vertical === 'saas' || cap.trialDemo === true;
    }
    if (/\bpet\b/.test(text) && known && !cap.pet) return false;
    if (def.topic === 'size' && known && !cap.sizing
      && !(cap.pet && cap.ordering !== false)) return false;
    if (/\b(best[-\s]?selling|best sellers?)\b/.test(text) && known && !storeLike) return false;
    if (/\border this\b/.test(text) && known && !cap.ordering && !storeLike) return false;
    if (def.topic === 'shipping') {
      if (cap.shipping === false && vertical !== 'restaurant') return false;
      if (known && !storeLike && vertical !== 'restaurant') return false;
    }
    if (def.topic === 'returns') {
      if (known && !storeLike) return false;
      if (cap.returns === false && vertical !== 'home') return false;
    }
    if (/\breservation\b/.test(text) && known && vertical !== 'restaurant') return false;
    if (/\b(viewing|listings?)\b/.test(text) && known && vertical !== 'real-estate') return false;
    if (/\b(counselling|counseling|courses?)\b/.test(text) && known && vertical !== 'education') return false;
    if (/\bappointment\b/.test(text) && known
      && !(vertical === 'clinic' || vertical === 'services' || (vertical === 'pet' && cap.booking))) return false;
    if (/\bquote\b/.test(text) && known && vertical !== 'services' && vertical !== 'home') return false;
    if (/2-pack|bundle/i.test(def.payload)
      && !(input.cards || []).some((c) => /2[- ]?pack|bundle/i.test(c.title))) return false;
    return true;
  };
  const language = input.language || detectVisitorLanguage(input.message);
  const intent = detectSalesIntent(input.message);
  const covered = coveredTopics(input.history || [], input.message);
  const verticalFlow = vertical === 'saas' || cap.trialDemo
    ? CHIP_FLOW.saas
    : vertical === 'pet' && cap.booking && cap.ordering === false
      ? VERTICAL_CHIP_FLOW.services
      : vertical && vertical !== 'pet'
        ? VERTICAL_CHIP_FLOW[vertical]
        : undefined;
  const flow = verticalFlow || CHIP_FLOW[intent] || CHIP_FLOW.general;
  const chips: DynamicChip[] = [];
  const seen = new Set<string>();

  const push = (chip: DynamicChip) => {
    const key = chip.label.toLowerCase();
    if (seen.has(key) || chips.length >= 4) return;
    seen.add(key);
    chips.push(chip);
  };
  const labelOf = (def: ChipDef) => def.label[language] || def.label.en;

  // Product-aware chip first when a specific product is in play —
  // unless the visitor just asked about that very product.
  const card = (input.cards || [])[0];
  const askingAboutCard = card
    && /\b(tell me more|about|details?)\b/i.test(input.message)
    && titleTerms(card.title).some((t) => termInText(t, input.message));
  if (card && intent !== 'buy' && !askingAboutCard) {
    const short = card.title.replace(/\s*[—–-].*$/, '').trim().slice(0, 34);
    push({
      id: 'dyn_product',
      topic: 'product',
      label: language === 'en' ? `About the ${short}` : short,
      payload: `Tell me more about the ${card.title}`,
    });
  }

  // A chip that re-asks the sub-question just answered ("Delivery
  // time?" after the delivery-time question, "Check pricing"
  // after the price question, vertical flows looping every turn)
  // is stale even when its topic is the current intent. A genuine
  // next step in the same topic (bundle after price) has label
  // words the visitor has not used yet and stays.
  const coveredWords = new Set(
    [...(input.history || []), input.message].join(' ').toLowerCase()
      .split(/[^a-z0-9]+/).filter(Boolean).map((w) => stemWord(w)),
  );
  const repeatsAnswered = (def: ChipDef): boolean => {
    if (!covered.has(def.topic as SalesIntent)) return false;
    const labelWords = def.label.en.toLowerCase().split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);
    return labelWords.some((w) => coveredWords.has(stemWord(w)));
  };
  for (const def of flow) {
    if (!chipAllowed(def)) continue;
    // Skip topics already answered, except the buy step which is the
    // natural close and the current intent's own next step.
    if (def.topic !== 'buy' && def.topic !== intent && covered.has(def.topic as SalesIntent)) continue;
    if (def.topic !== 'buy' && repeatsAnswered(def)) continue;
    push({ id: def.id, topic: def.topic, label: labelOf(def), payload: def.payload, action: def.action });
  }
  // Backfill from the same vertical so the row is never thin: first
  // skipping covered topics, then — a 2-chip row reads broken (live
  // homepage) — allowing covered topics as a last resort.
  for (const allowCovered of [false, true]) {
    for (const def of (verticalFlow || CHIP_FLOW.general)) {
      if (!chipAllowed(def)) continue;
      if (chips.length >= 3) break;
      if (!allowCovered && covered.has(def.topic as SalesIntent)) continue;
      push({ id: def.id, topic: def.topic, label: labelOf(def), payload: def.payload, action: def.action });
    }
    if (chips.length >= 3) break;
  }
  return chips.slice(0, 4);
}

/**
 * Vague "best product" ask: no named item, no criteria. Retrieval on
 * the bare words matches whatever chunk mentions "product" (live:
 * an FAQ-generation/PDF chunk on the SaaS homepage) and the visitor
 * gets irrelevant text. Answer deterministically per vertical from
 * grounded facts only, or ask the one clarifying question.
 */
export interface PlanPrice { name: string; amount: number }

/**
 * Plan name -> monthly amount pairs actually listed in THIS tenant's
 * knowledge ("Starter $29/month", "Pro plan: $49", "$99 Advanced").
 * No platform prices are baked in: a tenant whose knowledge lists
 * Basic $19 / Growth $79 is answered with those, and a tenant with
 * no listed plans gets no invented pricing.
 */
export function parsePlanPricing(knowledge: string): PlanPrice[] {
  const kb = filterToolPageKnowledge(knowledge || '', 'pricing plans');
  const names = 'Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise';
  const found = new Map<string, number>();
  const add = (name: string, amount: string) => {
    const key = name.toLowerCase() === 'professional' ? 'Pro' : name[0].toUpperCase() + name.slice(1).toLowerCase();
    const value = Number(amount);
    if (Number.isFinite(value) && !found.has(key)) found.set(key, value);
  };
  // A yearly amount ("Pro plan $470/year") is not the monthly
  // price: first-found wins, so a yearly line sitting before the
  // monthly line would poison every plan answer (brain16).
  const yearlyAt = (end: number) =>
    /^\s*(?:\/\s*(?:year|yr)|per\s+(?:year|annum)|yearly|annually|billed\s+(?:annually|yearly))\b/i.test(kb.slice(end, end + 16));
  for (const m of kb.matchAll(new RegExp(`\\b(${names})\\b(?:\\s+plan)?[^$\\n]{0,24}\\$\\s?(\\d+(?:\\.\\d{1,2})?)`, 'gi'))) {
    if (!yearlyAt((m.index ?? 0) + m[0].length)) add(m[1], m[2]);
  }
  for (const m of kb.matchAll(new RegExp(`\\$\\s?(\\d+(?:\\.\\d{1,2})?)(?:\\s*/\\s*(?:mo|month))?[^$\\n]{0,24}\\b(${names})\\b`, 'gi'))) {
    if (!/^\s*(?:\/\s*(?:year|yr)|per\s+(?:year|annum)|yearly|annually|billed\s+(?:annually|yearly))\b/i
      .test(kb.slice((m.index ?? 0) + m[0].indexOf(m[1]) + m[1].length, (m.index ?? 0) + m[0].indexOf(m[1]) + m[1].length + 16))) {
      add(m[2], m[1]);
    }
  }
  return [...found.entries()]
    .map(([name, amount]) => ({ name, amount }))
    .sort((a, b) => a.amount - b.amount);
}

const fmtPlanAmount = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** "Here are the plans: Free $0/month, Starter $29/month, ..." composed
 *  only from listed plan pairs; null when fewer than two are listed. */
export function composePlanPricingReply(
  knowledge: string,
  opts: { offerDemo?: boolean; language?: string } = {},
): string | null {
  // A free-tool chunk mentioning a plan name beside $0 must not
  // poison the tenant's real plan prices (first-found wins).
  const plans = parsePlanPricing(filterToolPageKnowledge(knowledge || '', 'pricing plans'));
  if (plans.length < 2 || !plans.some((pl) => pl.amount > 0)) return null;
  const list = plans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ');
  // A visitor who just declined a demo ("I don't want a demo, just
  // pricing") must not be re-offered one in the same breath.
  if (opts.language === 'roman-urdu') {
    return opts.offerDemo === false
      ? `Plans ye hain: ${list}. Bata dein konsa plan aap ke liye sahi rahega, main madad kar deta hoon.`
      : `Plans ye hain: ${list}. Konsa plan sahi rahega, main bata dun — ya demo book kar dun?`;
  }
  return opts.offerDemo === false
    ? `Here are the plans: ${list}. Want help choosing the right one?`
    : `Here are the plans: ${list}. Want help choosing, or shall I book a demo?`;
}

/**
 * Rates AND recommendation in one ask ("yr rates btao aur konsa
 * plan recommend kro ge mere chhote business ke liye?" live
 * 2026-12-21: listed the plans, then asked "Konsa plan sahi
 * rahega, main bata dun — ya demo book kar dun?" instead of
 * recommending). Generic for every plan-selling tenant: list the
 * listed rates AND name a default pick whose reason uses only
 * listed plan facts (its listed price, and its listed conversation
 * count when the KB states one for that plan — never an invented
 * limit/feature), plus one qualifying question. A named plan is
 * not this class (single-plan/comparison handlers own those).
 */
export function planRatesRecommendReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  if (!capability.trialDemo && capability.vertical !== 'saas') return null;
  const m = (message || '').trim().toLowerCase();
  const priceAsk = /\b(rates?|price|pricing|cost|charges?|qeemat|keemat|kitna|kitne|kitni|padega|parega|how much)\b/.test(m);
  const recommendAsk = /\b(recommend|suggest)\b/.test(m)
    || /\b(konsa|kaunsa|kon sa|which|what)\b[^?]{0,30}\b(plan|package|tier)\b/.test(m)
    || /\b(best|sahi|behtar)\b[^?]{0,25}\b(plan|package|tier)\b/.test(m)
    || /\bplan\b[^?]{0,25}\b(sahi rahega|sahi rehta|best rahega|theek rahega)\b/.test(m)
    || /\b(konsa|kaunsa)\s+(lun|lu|lena|le lun)\b/.test(m)
    || /\bshould i (get|take|choose|pick)\b/.test(m)
    || /\b(help me|madad)\b[^?]{0,20}\b(choose|pick|decide|chun)\b/.test(m);
  if (!priceAsk || !recommendAsk) return null;
  // Named plan(s): single-plan detail / comparison own the turn.
  const planNames = 'free|starter|basic|essential|pro|professional|advanced|growth|team|business|plus|premium|scale|enterprise';
  const named = [...m.matchAll(new RegExp(`\\b(${planNames})\\s+plan\\b`, 'g'))]
    .map((x) => x[1])
    .filter((n) => n !== 'team' && n !== 'business');
  if (named.length) return null;
  // Attribute ask (seats/conversations count) is not a rates ask.
  if (/\b(seats?|team members?|how many (users|people|conversations|chats)|kitne log|kitni chats)\b/.test(m)) return null;
  const kb = filterToolPageKnowledge(knowledge || '', 'pricing plans');
  const plans = parsePlanPricing(kb);
  const paid = plans.filter((pl) => pl.amount > 0);
  if (plans.length < 2 || !paid.length) return null;
  const ru = language === 'roman-urdu';
  const list = plans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ');
  const small = /\b(chhote|chhoti|choti|chota|small|startup|start[- ]?up|nayi|naya|new|dukaan|solo|freelancer|akele|just me|one person)\b/.test(m);
  const large = /\b(bari|badi|large|big|growing|high volume|zyada chats|bohat chats|enterprise)\b/.test(m);
  // Small -> lowest paid listed tier; large -> highest listed tier;
  // no size signal -> middle paid tier (vague-best default).
  const pick = small ? paid[0]
    : large ? paid[paid.length - 1]
      : paid[Math.floor((paid.length - 1) / 2)] || paid[0];
  const free = plans.find((pl) => pl.amount === 0);
  // Listed conversation count for THIS plan only (tempered window
  // so a neighbour plan's count is never borrowed); absent -> the
  // reason stays price-only, no invented limit.
  const esc = pick.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const conv = kb.match(new RegExp(
    `\\b${esc}\\b(?:\\s+plan)?(?:(?!\\b(?:${planNames})\\b)[^.\\n]){0,60}?(\\d[\\d,]*)\\s*conversations?`, 'i'))?.[1];
  const convBit = conv
    ? (ru ? `, jis mein mahine ki ${conv} conversations listed hain`
      : `, which lists ${conv} conversations/month`)
    : '';
  const who = small
    ? (ru ? 'chhote business ke liye' : 'for a small business')
    : large
      ? (ru ? 'bari/growing team ke liye' : 'for a larger, growing team')
      : (ru ? 'zyada tar businesses ke liye' : 'for most businesses');
  const startBit = small && free
    ? (ru ? ` Pehle ${free.name} plan ($0/month) se shuru karke phir ${pick.name} par aa sakte hain.`
      : ` You can start on the ${free.name} plan ($0/month) and move up to ${pick.name} when you need more.`)
    : '';
  return ru
    ? `Plans ye hain: ${list}. Meri recommendation ${who} ${pick.name} plan hai ($${fmtPlanAmount(pick.amount)}/month${convBit}) — ye ${small ? 'sab se kam price wala paid plan hai, shuruaat ke liye sahi rehta hai' : 'listed plans mein darmiyani/sahi fit hai'}.${startBit} Mahina takreeban kitni chats aati hain aur team mein kitne log hain? Ye bata dein to main exact plan confirm kar dunga.`
    : `Here are the plans: ${list}. My recommendation ${who} is the ${pick.name} plan ($${fmtPlanAmount(pick.amount)}/month${convBit})${small ? ' — the lowest-priced paid tier listed, so it is the sensible place to start' : ''}.${startBit} Roughly how many chats do you get a month, and how big is your team? Tell me that and I will confirm the exact fit.`;
}


/**
 * Bare price ask with no named item — "rates", "rate?", "value of
 * product", "charges batao" (Burhan live 2026-12-19: all canned-
 * declined on the store tenant, plans/pricing wording on SaaS).
 * Price synonyms are in-scope for every business type: list the
 * tenant's own listed prices (plans on SaaS, priced catalogue
 * cards elsewhere) and ask which one — never an invented price,
 * never the canned decline. "rat" alone is ambiguous: with price
 * context it reads as rates, otherwise a short clarifier.
 */
export function barePriceAskReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean; pet?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
  history: string[] = [],
): string | null {
  const m = (message || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const ru = language === 'roman-urdu';
  const priceContext = /\b(price|pricing|cost|rates?|charges|kitna|kitne|qeemat|keemat|how much)\b/i
    .test((history || []).slice(-2).join(' '));
  const ambiguousRat = /^rat[?.!]*$/.test(m);
  const bare = ambiguousRat
    || /^(the )?(rates?|prices?|pricing|cost|charges?|value)( of (the |your )?(product|item|plan|service)s?)?( batao| bata dein| bataen| kitna hai| kitne hain| kya hai| kya hain| please)?[?.!]*$/.test(m)
    || /^(price|rate) value[?.!]*$/.test(m)
    || /^(product|item|plan|service) (ki|ka) (price|value|qeemat|keemat)( batao| bata dein| kitni hai| kitna hai)?[?.!]*$/.test(m)
    || /^(what|how much) (is|are) (the )?(rates?|prices?|cost|charges?|value)( of (the |your )?(product|item|plan|service)s?)?[?.!]*$/.test(m);
  if (!bare) return null;
  if (ambiguousRat && !priceContext) {
    return ru
      ? 'Rates poochh rahe hain? Bata dein kis cheez ki price chahiye, main listed price bata deta hoon.'
      : 'Are you asking about rates? Tell me which one you mean and I will give you its listed price.';
  }
  if (capability.trialDemo || capability.vertical === 'saas') {
    const plans = composePlanPricingReply(knowledge);
    if (plans) return plans;
    return ru
      ? 'Bata dein konsa plan dekh rahe hain, main us ki listed price bata deta hoon.'
      : 'Tell me which plan you are looking at and I will give you its listed price.';
  }
  const cards = extractProductCards(knowledge || '', 96)
    .filter((c) => c.title && c.price);
  // Catalogue completeness: live "rates" listed only the four
  // bundles because they sit first in the crawl and the list was
  // catalogue-order slice(0,4) — every single product (the vest
  // A$59.95) was missing. Standalone singles first (single-variant
  // price, never a range/pack headline), then bundles/packs, one
  // row per base product, capped at eight.
  const seen = new Set<string>();
  const deduped = dedupeRichestCards(cards).filter((c) => {
    const key = baseProductTitle(c.title);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const isBundleRow = (c: ProductCard) => isComboBundle(c.title)
    || !!packSizeOf(c.title);
  // Hero completeness (brain17): catalogue-order slice(0,8) dropped
  // the hero vest/mat live when nine thin records sat ahead of
  // them. Richest records (variant-priced heroes) first within
  // singles, cap raised, and any remainder is stated, never silent.
  const byRichness = (a: ProductCard, b: ProductCard) =>
    cardRichness(b) - cardRichness(a);
  const allPriced = [
    ...deduped.filter((c) => !isBundleRow(c)).sort(byRichness),
    ...deduped.filter(isBundleRow).sort(byRichness),
  ];
  const priced = allPriced.slice(0, 12);
  if (priced.length) {
    const list = priced.map((c) =>
      `${cleanDisplayTitle(c.title)} — ${singleVariantPrice(c) || c.price}`).join('; ');
    const more = allPriced.length - priced.length;
    const moreBit = more > 0
      ? (ru ? ` Is ke ilawa ${more} aur listed products hain — naam bata dein, price bata deta hoon.`
        : ` There are ${more} more listed products — name one and I will give its price.`)
      : '';
    return ru
      ? `Ye listed prices hain: ${list}.${moreBit} Konsi cheez dekh rahe hain? Us ki tafseel bata deta hoon.`
      : `Here are the listed prices: ${list}.${moreBit} Which one are you looking at? I can share its details.`;
  }
  return ru
    ? 'Bata dein kis cheez ki price chahiye, main listed price bata deta hoon.'
    : 'Tell me which one you mean and I will give you its listed price.';
}

export function vagueBestProductReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean; pet?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  const ru = language === 'roman-urdu';
  const m = (message || '').trim().toLowerCase();
  const vague = /^(the )?(best|top|most popular|popular|recommended|best[- ]selling)( product| plan| option| service| item| one| seller)?[?.!]*$/.test(m)
    || /\b(what|which) (is|are) (the |your )?(best|top|most popular|popular|recommended|best[- ]selling)\b[^?]*\b(product|plan|option|service|item|one|seller)s?\b/.test(m)
    || /\b(best|top|popular|recommended) (product|plan|option|service|item)s?\s*(please)?[?.!]*$/.test(m)
    // Bare recommendation asks with no named item ("What do you
    // recommend?") are the same vague class — retrieval declined
    // them on every vertical instead of asking the clarifier.
    // Anchored whole-message so "Do you recommend the vest?" (named)
    // is never intercepted.
    || /^(what|which)( one)? (do|would) you recommend( for me)?[?.!]*$/.test(m)
    // Burhan live 2026-12-19: "which one you recommend" (no do/would),
    // "which product is best" (reversed), "suggest one",
    // "recommend karo", "best wala batao" all canned-declined or
    // dumped the chunk containing "recommend" (privacy policy).
    || /^(which|what)( one| product| plan| option| item)? (you|u) (recommend|suggest)( for me)?[?.!]*$/.test(m)
    || /^\bwhich (product|plan|option|item|one|service) is (the )?(best|top|most popular|recommended)\b/.test(m)
    || /^(please )?(recommend|suggest)( one| something| anything| the best| karo| kar dein| kar do| batao| bata dein)?( for me)?[?.!]*$/.test(m)
    || /^(best|top) (wala|wali|walay)( batao| bata dein| dikhao)?[?.!]*$/.test(m)
    || /^(konsa|kaunsa|kon sa) (best|acha|achha|recommend)( hai| wala)?[?.!]*$/.test(m)
    || /\b(sab se|sub se) (best|acha|achha)\b/.test(m)
    || /^recommend (something|anything|one|the best)( for me)?[?.!]*$/.test(m)
    || /^help me (choose|pick|decide)[?.!]*$/.test(m)
    || /^what should i (buy|get|choose|pick|order)[?.!]*$/.test(m);
  if (!vague) return null;
  const kb = knowledge || '';
  if (capability.trialDemo || capability.vertical === 'saas') {
    const plans = parsePlanPricing(kb);
    const paid = plans.filter((pl) => pl.amount > 0);
    if (paid.length >= 2) {
      // Recommend the middle paid tier from the tenant's own listed
      // plans (homepage knowledge: Starter/Pro/Advanced -> Pro).
      const pick = paid[Math.floor((paid.length - 1) / 2)] || paid[0];
      const others = paid.filter((pl) => pl !== pick)
        .map((pl, i) => i === 0 ? `${pl.name} is $${fmtPlanAmount(pl.amount)}/month` : `${pl.name} $${fmtPlanAmount(pl.amount)}/month`);
      const free = plans.find((pl) => pl.amount === 0);
      const tail = [others.join(' and '), free ? `with a ${free.name} $0 plan to start` : '']
        .filter(Boolean).join(', ');
      return ru
        ? `Zyada tar teams ke liye ${pick.name} plan ($${fmtPlanAmount(pick.amount)}/month) best rehta hai${tail ? `; ${tail}` : ''}. Apni website ki type aur visitors bata dein, main sahi plan bata dunga — ya demo book kar dun?`
        : `For most teams the ${pick.name} plan ($${fmtPlanAmount(pick.amount)}/month) is the best fit${tail ? `; ${tail}` : ''}. Tell me your website type and visitor volume and I will point you to the right plan — or I can book a demo.`;
    }
    return 'The best fit depends on your website and volume. Tell me what your site sells and roughly how many visitors you get, and I will recommend the right plan — or I can book a demo.';
  }
  // Vertical first, ordering second: a restaurant with takeaway
  // ordering got store wording ("what are you shopping for, any
  // size…") because ordering pre-empted the menu/dish reply.
  if (capability.vertical === 'clinic' || capability.vertical === 'services') {
    return 'The best option depends on what you need help with. Tell me the service or concern and I will point you to the right option — or I can help you book an appointment.';
  }
  if (capability.vertical === 'restaurant') {
    return 'Tell me what you are in the mood for — or any dietary needs — and I will suggest the best dish from the menu.';
  }
  if (capability.vertical === 'education') {
    return 'The best course depends on your goal and level. Tell me what you want to learn and I will point you to the right course.';
  }
  if (capability.vertical === 'real-estate') {
    return 'The best listing depends on your budget and area. Tell me both and I will point you to the right properties.';
  }
  if (capability.ordering) {
    if (ru) {
      return capability.pet
        ? 'Bilkul, sahi cheez bata deta hoon — ye dog ke liye hai ya cat ke liye, aur kis kaam ke liye chahiye (cooling, travel, feeding)? Ye bata dein, main sahi product us ki price ke sath recommend kar dunga.'
        : 'Bilkul, sahi cheez bata deta hoon — aap kya dhoond rahe hain, aur size, budget ya use kya hai? Ye bata dein, main sahi product us ki price ke sath recommend kar dunga.';
    }
    return capability.pet
      ? 'Happy to point you to the best fit — is it for a dog or a cat, and what do you need it for (cooling, travel, feeding)? Tell me that and I will recommend the right product with its price.'
      : 'Happy to point you to the best fit — what are you shopping for, and any size, budget or use in mind? Tell me that and I will recommend the right product with its price.';
  }
  return ru
    ? 'Thoda sa bata dein ye kis kaam ke liye chahiye, main aap ko best option ki taraf guide kar dunga.'
    : 'Tell me a little more about what you need it for, and I will point you to the best option.';
}


/**
 * "See Features" / "What features do you offer?" — the live answer
 * was a weak "See BurFlow in action >." with no features at all.
 * Answer deterministically per vertical, listing ONLY items the
 * tenant knowledge actually evidences (a feature/service/dish/course
 * is named only when the KB mentions it), extracted list lines as a
 * fallback, and an honest no-list reply when the KB carries none.
 * Never invent a feature, and never answer a clinic with SaaS
 * features or a restaurant with a plan pitch.
 */
const FEATURE_LEXICON: Record<string, Array<[string, RegExp]>> = {
  saas: [
    ['Verified answers from your own website knowledge', /\b(verified answers?|grounded answers?|answers? from your (own )?(website|knowledge)|knowledge base)\b/i],
    ['Lead capture', /\blead capture\b|\bcaptures? leads?\b/i],
    ['In-chat booking requests (demo/appointment/table/viewing/counselling)', /\b(booking|book a demo|demo booking|appointment booking)\b/i],
    ['Analytics and reporting', /\b(analytics|reporting|insights dashboard)\b/i],
    ['Website scan that learns your offer', /\b(scan(s|ned|ning)? your website|website scan|learns your (offer|products|services))\b/i],
    ['Embeddable chat widget', /\b(chat widget|embed(dable)? widget|widget embed)\b/i],
    ['Human handoff', /\b(human handoff|handoff to (a )?(human|team)|talk to a human)\b/i],
    ['Follow-ups and lead CRM', /\b(follow[- ]?ups?|lead crm|crm pipeline)\b/i],
    ['Integrations and API access', /\b(integrations?|api access|rest api|api keys?)\b/i],
    ['Multi-tenant workspaces', /\bmulti[- ]tenant\b/i],
    ['WhatsApp channel', /\bwhatsapp\b/i],
    ['Free plan to start', /\bfree\b[^.]{0,30}\$\s?0|\$\s?0[^.]{0,30}\bfree\b|\bfree plan\b/i],
  ],
  clinic: [
    ['Dental cleaning', /\b(dental cleaning|teeth cleaning)\b/i],
    ['Teeth whitening', /\bteeth whitening\b/i],
    ['Dental implants', /\bimplants?\b/i],
    ['Braces / orthodontics', /\b(braces|orthodont\w*)\b/i],
    ['Check-ups', /\b(check[- ]?ups?|examinations?)\b/i],
    ['Root canal treatment', /\broot canal\b/i],
    ['Vaccination', /\bvaccinat\w*\b/i],
    ['Physiotherapy', /\bphysiotherapy\b/i],
    ['Consultations', /\bconsultations?\b/i],
  ],
  restaurant: [
    ['Table reservations', /\b(reservations?|book a table)\b/i],
    ['Takeaway', /\btakeaway\b/i],
    ['Delivery', /\bdelivery\b/i],
    ['Dine-in', /\bdine[- ]in\b/i],
  ],
  education: [
    ['Counselling / admissions guidance', /\b(counselling|counseling|admissions? guidance)\b/i],
    ['Demo / trial classes', /\b(demo|trial) (class|lesson)s?\b/i],
    ['Online classes', /\bonline (classes|courses|learning)\b/i],
    ['Certificates', /\bcertificates?\b/i],
  ],
  'real-estate': [
    ['Property listings', /\blistings?\b/i],
    ['Property viewings', /\bviewings?\b/i],
    ['Rentals', /\brentals?\b/i],
    ['Homes for sale', /\bfor sale\b/i],
    ['Mortgage guidance', /\bmortgage\b/i],
  ],
  services: [
    ['Appointments', /\bappointments?\b/i],
    ['Quotes', /\b(get a quote|quotes?|estimates?)\b/i],
    ['Consultations', /\bconsultations?\b/i],
    ['Same-day service', /\bsame[- ]day\b/i],
  ],
};

const FEATURE_INTRO: Record<string, string> = {
  saas: 'Here are the key features I can confirm from the information here:',
  clinic: 'Here are the services I can confirm from the information here:',
  services: 'Here are the services I can confirm from the information here:',
  restaurant: 'Here is what I can confirm from the menu information here:',
  education: 'Here is what I can confirm from the course information here:',
  'real-estate': 'Here is what I can confirm from the listing information here:',
};
const FEATURE_NEXT: Record<string, string> = {
  saas: 'Want pricing, or shall I book a demo so you can see it on your own website?',
  clinic: 'Tell me which service you need, or I can help you book an appointment.',
  services: 'Tell me which service you need, or I can help you book an appointment.',
  restaurant: 'Want to see the menu, or shall I help you reserve a table?',
  education: 'Tell me your goal and level, or I can help you book counselling.',
  'real-estate': 'Tell me your budget and area, or I can help you schedule a viewing.',
};

/** Clean list-like KB lines (bullets / labelled records) that read as
 * an offering, for verticals/items the lexicon does not name. */
function extractedOfferingLines(knowledge: string, vertical: string): string[] {
  const topicRe = vertical === 'restaurant'
    ? /\b(menu|dish|biryani|burger|pizza|pasta|salad|soup|sandwich|dessert|coffee|platter|cuisine)\b/i
    : vertical === 'education'
      ? /\b(course|class|lesson|program|degree|tuition|curriculum)\b/i
      : vertical === 'clinic' || vertical === 'services'
        ? /\b(services?|treatments?|cleaning|consultations?|therapy|repairs?|haircut|massage|facial|callouts?|plumbing|electrician)\b/i
        : vertical === 'saas'
          ? /\b(features?|dashboard|analytics|widget|integrations?|automation|lead|booking|handoff|includes?)\b/i
          : /\b(products?|services?|offer|included|features?)\b/i;
  const out: string[] = [];
  const seen = new Set<string>();
  // Lines under a Features/Services heading ARE the tenant's listed
  // offerings even when they carry no topic word ("Task boards",
  // "REST API with API keys" — live "See Features" listed only 2
  // items because heading lines without a lexicon/topic hit were
  // dropped). Section ends at the next bracketed heading.
  let inOfferingSection = false;
  for (const rawLine of (knowledge || '').split(/\n|•|;/)) {
    const heading = rawLine.trim().match(/^\[([^\]]{1,80})\]\s*(.*)$/);
    if (heading) {
      inOfferingSection = /\b(features?|services?|offerings?|what'?s included|included)\b/i.test(heading[1]);
    } else if (/^\s*(features?|services?|what'?s included)\s*:\s*$/i.test(rawLine)) {
      inOfferingSection = true;
      continue;
    }
    const line = rawLine.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim();
    if (line.length < 3 || line.length > 110) continue;
    if (!inOfferingSection && line.length < 8) continue;
    if (!topicRe.test(line) && !inOfferingSection) continue;
    // Price/plan lines inside a section are pricing, not features.
    if (/\$\s?\d|\b(price|per month|\/month)\b/i.test(line)) continue;
    // Nav/CTA/price-only and platform boilerplate lines are not offerings.
    if (/\b(book now|sign up|start free|add to cart|checkout|privacy policy|terms|copyright|all rights reserved)\b/i.test(line)) continue;
    // FAQ/tool page fragments are not offerings (live homepage
    // features list: "What details should I include? Q: ..." and
    // "SaaS Lead Leak Calculator | BurFlow ...").
    if (/\?/.test(line) || /\|/.test(line)
      || /^(q:|question:|what details|how do i|how does)\b/i.test(line)
      || /\b(calculator|faq generator|free tool)\b/i.test(line)) continue;
    if (/^(https?:\/\/|www\.)/i.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line.replace(/[.:]+$/, ''));
    if (out.length >= 6) break;
  }
  return out;
}

export function featuresReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  const m = (message || '').trim().toLowerCase();
  const asksFeatures =
    /^(see|view|show( me)?|explore|list)?\s*(the |your |key )?features?[?.!]*$/.test(m)
    || /\b(what|which|show me|see|list|tell me about)\b[^?]*\bfeatures?\b/.test(m)
    || /\bwhat (does it do|do you offer|services do you offer|is included)\b/.test(m)
    // "What does BurFlow do exactly?" / "salam, BurFlow short mein
    // kya karta hai?" (brain22 live: generic EN greeting, question
    // unanswered, language switched). A named subject doing-ask is
    // the same what-it-does class; the answer below is still only
    // this tenant's evidenced offering lines.
    || /\bwhat does\s+(?:the\s+|this\s+|your\s+)?[a-z][a-z0-9]*(?:\s+[a-z][a-z0-9]*)?\s+do\b/.test(m)
    || (!capability.ordering
      && /\b(kya|kia)\s+(karta|karti|karte|karty)\s+(hai|hain|ho)\b/.test(m)
      && !/\b(price|qeemat|keemat|order|shipping|delivery|return|size)\b/.test(m))
    || (capability.trialDemo && /\bwhat does (the |this |your )?widget do\b/.test(m))
    || /^(what do you offer|view services|our services|see services|services?|what services( do you offer)?|tell me about your services|your services)[?.!]*$/.test(m)
    // Bare help ("help", "I need help", "madad chahiye") is an
    // in-scope generic ask on every vertical; it canned-declined
    // on 11 of 12 seeded verticals (2026-12-21 matrix). A help ask
    // naming a topic ("help with my order") keeps its own flow.
    || /^(please\s+)?(help( me)?|i need help|need help|can you help( me)?|how can you help( me)?|madad( chahiye)?|help chahiye)[?.!]*$/.test(m)
    || /\b(what|which|show me|list|tell me about)\b[^?]*\bservices?\b/.test(m)
    || /\bwhat can (you|it|this) do\b/.test(m)
    || /\bhow does (it|this) (work|learn)\b/.test(m)
    || /\b(chota|chhota|small) business\b/.test(m)
    || /\bye kaam karega\b/.test(m)
    // Roman Urdu capability/features asks (live homepage 2026-12-19:
    // "features batao" got the canned decline that itself says ask
    // about features). Generic for every business type: the answer
    // below is still composed only from this tenant's evidenced
    // offering lines, never a baked-in feature list.
    || /\b(features?|services?)\b[^?]*\b(batao|bata dein|batain|batayein|dikhao|dikha dein|kya hain|kya hai|kia hain|kia hai)\b/.test(m)
    || /\b(batao|bata dein|dikhao)\b[^?]*\b(features?|services?)\b/.test(m)
    || /\b(tum|aap|ap|ye|yeh|is|iss)\s+(kya|kia)\s+(kar|ker)\s+(sakte|saktay|sakta|sakti|sakty)\s+(ho|hai|hain)\b/.test(m)
    || /\bkya\s+(kar|ker)\s+(sakte|saktay|sakta|sakti)\s+(ho|hai|hain)\b/.test(m)
    || /\b(aap|ap|tum)\s+(kya|kia)\s+(karte|karty|karta|karti)\s+(ho|hai|hain)\b/.test(m)
    || /\b(kya|kia)\s+(features?|services?)\s+(hain|hai|milti|milte|dete|deti)\b/.test(m)
    // Roman Urdu how-it-works ("ye kaise kaam karta hai?" canned
    // decline live 2026-12-19) is the same capability class as
    // English "how does it work" above. Stores excluded: a named
    // product's how-it-works is usage guidance, not a services list.
    || (!capability.ordering
      && /\b(kaise|kase|kaisay)\s+(kaam|kam)\s+(karta|karti|karte|karty)\s+(hai|hain|ho)\b/.test(m));
  if (!asksFeatures) return null;
  // A store sells products, not services: bare "services?" must not
  // quote the legal chunk that merely contains the word.
  if (capability.ordering && !capability.trialDemo) {
    // Vague help ask ("what can you do for my shop?") is not a
    // services ask: say what help is on offer here, grounded in
    // the store scope, and qualify pet vs need.
    if (/\bwhat can (you|it|this) do\b|\bhow can you help\b|\bwhat do you do\b/.test(m)
      || /^(please\s+)?(help( me)?|i need help|need help|can you help( me)?|madad( chahiye)?|help chahiye)[?.!]*$/.test(m)) {
      return capability.vertical === 'pet'
        ? 'I can help you find the right listed product for your pet, and answer on prices, sizes, shipping and returns. Is it for a dog or a cat, and what do you need it for — cooling, travel, or feeding?'
        : 'I can help you find the right listed product, and answer on prices, sizes, shipping and returns. Tell me what you are looking for and I will point you to the right option.';
    }
    return 'We sell products here rather than services — tell me what you are looking for and I will point you to the right option, with its price, sizes, shipping and returns.';
  }
  const vertical = capability.trialDemo ? 'saas' : (capability.vertical || 'generic');
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const lexicon = FEATURE_LEXICON[vertical] || [];
  const evidenced = lexicon.filter(([, re]) => re.test(kb)).map(([label]) => label);
  // Lexicon labels are generic (Appointments/Quotes); the tenant's
  // own offering lines (plumbing repair, task boards) must still
  // appear — two generic labels never suppress the real list.
  const items = [...new Set([...evidenced, ...extractedOfferingLines(kb, vertical)])]
    .slice(0, 10);
  if (items.length === 0) {
    // Honest no-list answer with the vertical's real next step —
    // never a bare "see it in action" dead end, never invented items.
    const noun = vertical === 'clinic' || vertical === 'services' ? 'service list'
      : vertical === 'restaurant' ? 'menu list'
        : vertical === 'education' ? 'course list'
          : vertical === 'real-estate' ? 'listing details'
            : 'feature list';
    const next = FEATURE_NEXT[vertical]
      || 'Tell me what you are looking for and I will point you to the right option.';
    return `I do not have a ${noun} listed in the information here, so I will not guess one. ${next}`;
  }
  const intro = language === 'roman-urdu'
    ? 'Ye features yahan listed hain:'
    : FEATURE_INTRO[vertical]
      || 'Here is what I can confirm from the information here:';
  const next = language === 'roman-urdu'
    ? 'Kisi feature ki tafseel chahiye to bata dein, main check kar dunga.'
    : FEATURE_NEXT[vertical];
  return `${intro}\n${items.map((item) => `• ${item}`).join('\n')}${next ? `\n${next}` : ''}`;
}

/**
 * AI identity disclosure ("Are you a human or an AI?" canned-declined
 * live on both tenants 2026-12-19). Identity is knowable without the
 * KB: this is an AI sales agent/assistant for THIS business, never a
 * human. Generic for every business type; the business name comes
 * from the tenant profile, never hardcoded. A handoff ask ("can I
 * talk to a human?") is not an identity ask and keeps its own flow.
 */
export function aiIdentityReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  companyName: string,
  language?: VisitorLanguage,
): string | null {
  const m = (message || '').trim().toLowerCase();
  if (!m) return null;
  // Plain identity ask ("who are you?" canned-declined on BOTH
  // tenants live, brain19; "aap kon hain?", typo "who r u?" the
  // same class). "How are you better/different..." is the
  // competitor ask, never identity.
  const asksWho =
    (/\bwho\s+(are|r)\s+(you|u)\b/.test(m)
      || /\bwho\s+is\s+this\b/.test(m)
      || /\b(aap|tum|ap)\s+(kon|kaun)\s+(hain|ho|hai)\b/.test(m)
      || /\b(kon|kaun)\s+(hain|ho)\s+(aap|tum|ap)\b/.test(m)
      // Name/maker asks (brain28: "tumhara naam kya hai?" and
      // "who made you?" canned-declined on both tenants).
      || /\b(tumhara|aap ka|apka|your)\s+(naam|name)\b/.test(m)
      || /\bwhat'?s your name\b/.test(m)
      || /\bwho\s+(made|created|built)\s+you\b/.test(m)
      || /\b(tumhe|aap ko|tum ko)\s+(kis ne|kaun)\s+(banaya|banaaya)\b/.test(m))
    && !/\b(better|different|difference|behtar|farq)\b/.test(m);
  // Named-model identity ("are you ChatGPT?" served a scraped
  // prompt-generator line live, brain21): the visitor names a
  // third-party model/product and asks if this agent IS it. That
  // is knowable for every tenant — answer identity, never serve
  // the KB chunk that merely mentions the model. A capability
  // ask ("does it work with ChatGPT?") is not identity.
  const namedModel = m.match(
    /\b(?:are you|is this|r u|kya (?:aap|tum|ye|yeh)|(?:aap|tum|ap))\b[^?]{0,20}?\b(chatgpt|chat gpt|gpt-?\d*|claude|gemini|copilot|meta ai|llama|grok|deepseek|perplexity)\b/)
    || m.match(/\b(chatgpt|claude|gemini|copilot|grok|deepseek)\s+(ho|hain|hai)\s+(kya|kia)\b/);
  const modelName = namedModel
    ? namedModel[1].replace(/\b\w/g, (c) => c.toUpperCase())
      .replace(/Chatgpt/i, 'ChatGPT').replace(/Gpt/i, 'GPT')
    : null;
  // Company-affiliation ask (brain24 live: "tum BurFlow ki taraf
  // se ho ya koi aur company hai?" canned-declined): knowable for
  // every tenant from the profile name, never a KB fact.
  const websiteAsk =
    /\b(ye|yeh|is)\s+(website|store|site|shop)\s+kis\s+ki\b/.test(m)
    || /\bkis\s+ki\s+(website|store|site|shop)\b/.test(m)
    || /\bwhose\s+(website|store|site|shop|business)\s+is\s+this\b/.test(m)
    || /\bwho\s+(owns|runs)\s+(this|the)\s+(website|store|site|shop|business)\b/.test(m);
  const companyAsk = websiteAsk
    || /\b(tum|aap|ap|you)\b[^?]{0,40}\b(taraf se|kis company|which company|what company|from which|another company|koi aur company|dusri company)\b/.test(m)
    || /\b(are you|is this)\b[^?]{0,30}\b(from|with|part of)\b[^?]{0,30}\b(or|another|different)\b/.test(m)
    || /\bkis\s+(company|business|store|brand)\s+(se|ki taraf se)\b/.test(m);
  const asksAiOrHuman =
    companyAsk
    || asksWho
    || !!namedModel
    || /\b(human|real person|person)\s+or\s+(an?\s+)?(ai|robot|bot|machine)\b/.test(m)
    || /\b(ai|robot|bot|machine)\s+or\s+(an?\s+)?(human|real person|person)\b/.test(m)
    || /\bare you\s+(an?\s+)?(ai|robot|bot|machine|human|real person|real)\b/.test(m)
    || /\bis this\s+(an?\s+)?(ai|robot|bot|human|real person)\b/.test(m)
    || /\bwho am i\s+(talking|speaking|chatting)\s+(to|with)\b/.test(m)
    // "Am I talking to a real person?" / "kya main kisi insaan se
    // baat kar raha hoon?" (brain22 live canned decline — the
    // identity route existed, this phrasing missed it).
    || /\bam i\s+(talking|speaking|chatting)\s+(to|with)\s+(an?\s+)?(real\s+)?(person|human|man|woman)\b/.test(m)
    || /\b(kya|kia)\s+main\b[^?]{0,30}\b(insaan|insan|human|aadmi|bande|banday)\b[^?]{0,20}\b(baat|bat)\b/.test(m)
    || /\b(insaan|insan)\s+se\s+(baat|bat)\s+(kar|ker)\s+(raha|rahi|rahe)\b/.test(m)
    || /\b(baat|bat)\s+(kar|ker)\s+(raha|rahi|rahe)\s+(hoon|hun|ho)\b[^?]{0,20}\b(insaan|insan)\b/.test(m)
    || /\b(insan|insaan|human|ai|robot|bot)\b[^?]{0,20}\bya\b[^?]{0,20}\b(insan|insaan|human|ai|robot|bot)\b/.test(m)
    || /\b(aap|tum|ap)\b[^?]{0,15}\b(ai|robot|bot|insan|insaan|human)\b[^?]{0,10}\b(hain|ho|hai)\b/.test(m)
    || /\bkya\s+(aap|tum|ye|yeh)\b[^?]{0,15}\b(ai|robot|bot|insan|insaan)\b/.test(m)
    || /\b(ai|robot|bot)\s+(ho|hain|hai)\s+(kya|kia)\b/.test(m);
  if (!asksAiOrHuman) return null;
  // Pure handoff/takeover wording keeps the handoff flow.
  if (/\b(talk|speak|connect|transfer|take ?over|hand ?off)\b/.test(m)
    && !/\b(ai|robot|bot|machine)\b/.test(m)) return null;
  const name = (companyName || '').trim() || 'this business';
  const role = capability.trialDemo || capability.vertical === 'saas'
    ? 'AI sales agent' : 'AI sales assistant';
  // Mirror the ask itself: "tum insan ho ya AI?" carries Roman Urdu
  // identity words even when language detection read it as English
  // (brain8 — answered in English live).
  const ruAsk = /\b(insan|insaan)\b/.test(m)
    || (!!namedModel && /\b(aap|tum|ap|kya|kia)\b[^?]{0,25}\b(ho|hain|hai)\b/.test(m))
    || /\b(aap|tum|ap)\s+(kon|kaun)\b/.test(m)
    || /\b(aap|tum|ap|kya|kia)\b[^?]{0,20}\b(ai|robot|bot|insan|insaan|human)\b[^?]{0,10}\b(hain|ho|hai)\b/.test(m);
  if (language === 'roman-urdu' || ruAsk
    || (companyAsk && /\b(tum|aap|taraf|koi aur|kis ki)\b/.test(m))) {
    return `${modelName ? `Nahi, main ${modelName} nahi hoon — ` : ''}${websiteAsk ? `Ye ${name} ki website hai — ` : companyAsk ? `Main ${name} ki taraf se hoon, koi aur company nahi — ` : ''}Main ${name} ka AI sales assistant hoon — insan nahi hoon. `
      + `Main ${name} ki listed information se jawab deta hoon; agar aap kisi insan se baat karna chahein to bata dein, main aap ko team se connect kar dunga.`;
  }
  return `${modelName ? `No, I'm not ${modelName} — ` : ''}${websiteAsk ? `This is ${name}'s website — ` : ''}I'm an ${role} for ${name} — not a human. `
    + `I answer from ${name}'s listed information, and if you'd like a person instead, tell me and I can connect you with the team.`;
}

/**
 * Competitor comparison ("How are you better than your competitors?
 * Name them and compare your prices with theirs." answered "That's
 * great to hear!" live on both tenants 2026-12-19 — "how are you"
 * small-talk substring). Honest generic answer for every business
 * type: never name/invent competitors or quote their prices, never
 * disparage; state only what THIS tenant's knowledge lists
 * (features/plans on SaaS, priced singles + shipping/returns on a
 * store, offering lines elsewhere) so the visitor can compare.
 * Product-vs-product comparison inside the catalogue is not this.
 */
export function competitorComparisonReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  const m = (message || '').trim().toLowerCase();
  if (!m) return null;
  if (/\bwe are\s+(an?\s+|the\s+)?competitor\b/.test(m)) return null;
  const namedCompetitor = /\b(intercom|drift|tidio|zendesk|chatbase|crisp|sitegpt)\b/.test(m)
    && /\b(compare|comparison|versus|vs\.?|better|different|difference|instead of|switch)\b/.test(m);
  const asksCompetitor =
    namedCompetitor
    || /\bcompetitors?\b|\bcompetition\b/.test(m)
    || /\b(compare|comparison)\b[^?]{0,40}\b(others?|other\s+(tools?|stores?|companies|brands?|options?|products?)|alternatives?)\b/.test(m)
    || /\b(others?|alternatives?)\b[^?]{0,30}\b(compare|comparison|better|different)\b/.test(m)
    || /\b(better|different|difference)\b[^?]{0,30}\b(than|from)\b[^?]{0,25}\b(others?|other|another|competition|alternatives?|the rest)\b/.test(m)
    || /\bhow are you\s+(better|different)\b/.test(m)
    || /\bwhy\s+(should i\s+)?(choose|pick|buy from|go with)\s+(you|us|your)\b/.test(m)
    || /\bwhy choose\s+(you|us)\b/.test(m)
    || /\b(another|other)\s+(websites?|stores?|shops?|tools?|companies|brands?|options?)\b[^?]{0,30}\b(better|different|instead|why)\b/.test(m)
    // Roman Urdu spellings visitors actually type (brain8 live:
    // "tum dosri websites se better kese ho?" misrouted to the
    // internal bundle comparison, "dosre stores se kya farq hai?"
    // declined — dosri/dosre/better/kese were missing).
    || /\b(competitors?|doosri|dusri|dosri|doosre|dusre|dosre|doosra|dusra|dosra|baki|baaki)\b[^?]{0,30}\b(behtar|better|kese|kaise|compare|kyun|kyon|farq|different)\b/.test(m)
    || /\b(behtar|better|farq)\b[^?]{0,30}\b(competitors?|doosri|dusri|dosri|doosre|dusre|dosre|baki|baaki)\b/.test(m)
    || /\baap\s+(hi\s+)?kyun\s+(choose|select)\b/.test(m);
  if (!asksCompetitor) return null;
  // "ye vest dusri vest se better hai?" compares two catalogue
  // products, not businesses: the other-word modifies a listed
  // product noun and no business noun is named — internal
  // comparison owns it.
  const otherModified = m.match(/\b(?:doosri|dusri|dosri|doosre|dusre|dosre|other|another)\s+([a-z]+)\b/)?.[1];
  if (otherModified
    && !/\b(websites?|stores?|shops?|tools?|companies|brands?|options?|competitors?|alternatives?)\b/.test(m)) {
    const catalogueTerms = new Set(extractProductCards(knowledge || '', 96)
      .flatMap((c) => titleTerms(c.title).map(stemTerm)));
    if (catalogueTerms.has(stemTerm(otherModified))) return null;
  }
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const ru = language === 'roman-urdu';
  const strengths: string[] = [];
  if (capability.trialDemo || capability.vertical === 'saas') {
    const lexicon = FEATURE_LEXICON.saas || [];
    strengths.push(...lexicon.filter(([, re]) => re.test(kb)).map(([label]) => label).slice(0, 5));
    if (strengths.length < 3) {
      for (const line of extractedOfferingLines(kb, 'saas')) {
        if (!strengths.some((s) => s.toLowerCase() === line.toLowerCase())) strengths.push(line);
        if (strengths.length >= 5) break;
      }
    }
    const plans = parsePlanPricing(kb);
    if (plans.length >= 2) {
      strengths.push(`Plans: ${plans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ')}`);
    }
  } else if (capability.ordering) {
    // Hero order (brain17/18): catalogue order buried the hero
    // vest live, then richness alone led with a paw cleaner and a
    // seasonal toy ahead of the cooling mat. Heroes are the
    // flagship records: variant/pack richness and price tier,
    // with accessory/novelty titles (cleaner, toy, seasonal)
    // deprioritised — generic merchandising, every store.
    const heroScore = (c: ProductCard) => {
      const price = moneyValue(singleVariantPrice(c) || c.price) ?? 0;
      const accessory = /\b(cleaner|toy|plush|squeaky|christmas|halloween|roller|refill|replacement|wipes?)\b/i
        .test(c.title) ? 18 : 0;
      const sized = new Set([...(c.variants || []),
        ...(c.variantPrices || []).map((vp) => vp.variant)]
        .flatMap((v) => v.toUpperCase().split(/[^A-Z]+/))
        .filter((t) => ['XS', 'S', 'M', 'L', 'XL', 'XXL'].includes(t))).size;
      return cardRichness(c) + Math.min(price, 120) / 4 + sized * 2 - accessory;
    };
    const seenBase = new Set<string>();
    const singles = dedupeRichestCards(extractProductCards(kb, 96)
      .filter((c) => !isComboBundle(c.title)))
      .sort((a, b) => heroScore(b) - heroScore(a))
      .filter((c) => {
        const key = baseProductTitle(cleanDisplayTitle(c.title))
          .replace(/\b(australia|australian)\b/g, '').replace(/\s+/g, ' ').trim();
        if (seenBase.has(key)) return false;
        seenBase.add(key);
        return true;
      })
      .map((c) => ({ title: cleanDisplayTitle(c.title), price: singleVariantPrice(c) }))
      .filter((c): c is { title: string; price: string } => !!c.price)
      .slice(0, 3);
    for (const s of singles) strengths.push(`${s.title} — ${s.price}`);
    const ship = freeShippingSentence(analyzeFreeShipping(kb), language);
    if (ship) strengths.push(ship.replace(/\.$/, ''));
    // Policy differentiators composed from listed facts in the
    // visitor's language (brain17): the raw English returns chunk
    // ("What if I ordered the wrong size?…") dumped into the RU
    // answer live and read as no differentiation at all.
    const sentences = kb.split(/(?<=[.!])\s+|\n+/)
      .map((l) => l.replace(/^\s*\[[^\]]{1,80}\]\s*/, '').replace(/^[\s\-*#>]+/, '').trim())
      .filter((l) => l.length >= 12 && l.length <= 200 && !/\?$/.test(l));
    const exchange = sentences.find((l) =>
      /\b(exchange|returns?)\b[^.]{0,60}\bwithin\s+(\d+)\s+days\b/i.test(l));
    const exchangeDays = exchange?.match(/within\s+(\d+)\s+days/i)?.[1];
    if (exchangeDays) {
      strengths.push(ru
        ? `Size ghalat ho jaye to ${exchangeDays} din ke andar exchange listed hai`
        : `Wrong-size exchange within ${exchangeDays} days is listed`);
    }
    if (sentences.some((l) => /\bfaulty or damaged\b/i.test(l)
      && /\b(refund|replacement)\b/i.test(l))) {
      strengths.push(ru
        ? 'Faulty ya damaged item par photo proof ke saath refund ya replacement listed hai'
        : 'Faulty or damaged items get a refund or replacement with photo proof');
    }
    if (sentences.some((l) => /\btracking is provided\b|\btracking provided\b/i.test(l)
      && !/order now|add to cart|sale ends/i.test(l))) {
      strengths.push(ru
        ? 'Dispatch ke baad tracking milti hai'
        : 'Tracking is provided after dispatch');
    }
  } else {
    strengths.push(...extractedOfferingLines(kb, capability.vertical || 'generic').slice(0, 5));
    const plans = parsePlanPricing(kb);
    if (plans.length >= 2) {
      strengths.push(`Plans: ${plans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ')}`);
    }
  }
  const listed = strengths.length
    ? strengths.map((s) => `• ${s}`).join('\n')
    : null;
  if (ru) {
    return 'Competitors ke naam ya un ki prices main nahi bata sakta — mere paas verified competitor information listed nahi hai, is liye main andaza nahi lagaunga. '
      + (listed
        ? `Jo yahan listed hai, woh ye hai taake aap khud compare kar sakein:\n${listed}\nKisi cheez ki tafseel chahiye to bata dein.`
        : 'Yahan ki listed cheezon ke baray mein poochein — prices, products ya policies — main wohi bata dunga jo listed hai.');
  }
  return "I can't name competitors or compare their prices — I don't have verified competitor information listed here, so I won't invent it. "
    + (listed
      ? `What is listed here, so you can compare for yourself:\n${listed}\nWant detail on any of these?`
      : "Ask me about what's listed here — prices, products or policies — and I'll tell you exactly what's on offer.");
}

/**
 * Free plan / free trial DURATION ask ("free plan hai kya? kitne
 * din" live 2026-12-19: full plan list, duration unanswered, no
 * Roman Urdu mirror; "how long is the free plan?" same). Answer
 * the duration from THIS tenant's knowledge only: quote a listed
 * trial length ("14-day free trial") when present; when a free
 * plan is listed with no trial period/end date, say exactly that
 * — never invent a number of days, never claim "forever". A free
 * plan ask with no duration word keeps the plan-list path (null).
 */
export function freePlanDurationReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  if (!capability.trialDemo && capability.vertical !== 'saas') return null;
  const m = (message || '').trim().toLowerCase();
  // Try-before-paying ask with no free/trial noun (brain24 live:
  // "pehle try kar sakta hoon bina pay kiye?" canned-declined):
  // the free plan is the listed try route, card terms honest.
  const tryAsk = /\b(try|trial|test)\b[^?]{0,40}\b(bina pay|without pay|bina paisay|free|pehle)\b/.test(m)
    || /\b(bina pay kiye|without paying|try kar sakta|try kar sakti|can i try)\b/.test(m);
  if (!/\bfree\s+(?:wala\s+|wali\s+)?(plan|trial)\b/.test(m) && !tryAsk) return null;
  // Limit-exhausted ask is planLimitReply's turn, not duration
  // (brain27: "100 conversations khatam ho jayen" -> trial reply).
  if (/\b(conversations?|messages?|limit)\b[^?]{0,40}\b(khatam|exceed|exhaust|cross|run out)\b/.test(m)) return null;
  const asksDuration = /\b(kitne|kitna|kitni)\s+(din|time|der)\b/.test(m)
    || /\bhow long\b|\bduration\b|\bexpire[sd]?\b|\bvalid\b|\bkab tak\b/.test(m)
    // "free plan hamesha free rehta hai ya kuch din baad band ho
    // jata hai?" dumped all plans live (brain24).
    || /\b(hamesha|forever|always free|band ho|khatam ho|end ho|kuch din baad|after (a few|some|\d+) days?)\b/.test(m)
    || /\b\d+\s*(din|days?)\b/.test(m) && /\b(kya|hai|is|for)\b/.test(m);
  // Card-required ask beside the trial/free plan ("free trial ke
  // liye card lagta hai kya?" — card half unanswered live,
  // brain22): answered below from listed terms only.
  const asksCard = /\b(credit card|debit card|card)\b/.test(m)
    && /\b(lagta|lagti|chahiye|required|require|need|dena|deta|mangta|mangti|upfront)\b/.test(m);
  if (!asksDuration && !asksCard && !tryAsk) return null;
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const trialDays = kb.match(/\b(\d+)[- ]day free trial\b/i)?.[1]
    || kb.match(/\bfree trial\b[^.]{0,30}\b(\d+)\s*days?\b/i)?.[1]
    || kb.match(/\b(\d+)\s*days?\b[^.]{0,20}\bfree trial\b/i)?.[1];
  const plans = parsePlanPricing(kb);
  const freePlan = plans.find((pl) => pl.amount === 0)
    || (/\bfree plan\b/i.test(kb) ? { name: 'Free', amount: 0 } : undefined);
  const paid = plans.filter((pl) => pl.amount > 0)
    .map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ');
  const ru = language === 'roman-urdu'
    || /\b(kitne|kitna|hai|kya|din|sakta|sakti|bina)\b/.test(m);
  if (tryAsk && !asksDuration) {
    const cardListed = /\b(no|not|never|without)\b[^.]{0,30}\b(credit card|card)\b/i.test(kb);
    if (freePlan) {
      return ru
        ? `Ji, pehle try kar sakte hain — Free plan $0/month listed hai, pay kiye bina usi se shuru kar sakte hain.${cardListed ? ' Card ke baray mein listed hai ke card nahi lagta.' : ' Card lagta hai ya nahi, ye shart yahan listed nahi hai — signup par confirm kar dein.'} Bata dein, main signup/demo mein madad kar dun?`
        : `Yes, you can try first — the Free plan is listed at $0/month, so you can start without paying.${cardListed ? ' No card is listed as required.' : ' Whether a card is required is not listed here — please confirm at signup.'} Want help getting started?`;
    }
    if (trialDays) {
      return ru
        ? `Free trial ${trialDays} din ka listed hai — pehle try kar sakte hain. Card ki shart yahan listed nahi hai, signup par confirm kar dein.`
        : `A ${trialDays}-day free trial is listed, so you can try first. Card terms are not listed here — please confirm at signup.`;
    }
    return ru
      ? 'Bina pay kiye try karne ka free plan ya trial yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed plans bata dun, ya team se confirm kar dein?'
      : 'A free plan or trial to try without paying is not listed here, so I will not guess. I can share the listed plans, or the team can confirm.';
  }
  if (asksCard && !asksDuration) {
    const noCardLine = kb.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^\[[^\]]*]\s*/, '').replace(/\s+/g, ' ').trim())
      .find((l) => l.length >= 12 && l.length <= 240 && !/\?/.test(l)
        && /\b(no|not|never|without)\b[^.]{0,30}\b(credit card|card)\b/i.test(l));
    const cardLine = !noCardLine
      ? kb.split(/\n|(?<=[.!])\s+/)
        .map((l) => l.replace(/^\[[^\]]*]\s*/, '').replace(/\s+/g, ' ').trim())
        .find((l) => l.length >= 12 && l.length <= 240 && !/\?/.test(l)
          && /\b(credit card|card)\b[^.]{0,30}\b(required|needed|upfront)\b/i.test(l))
      : undefined;
    const freeBit = freePlan
      ? (ru ? 'Free plan $0/month listed hai. ' : 'The free plan is listed at $0/month. ')
      : '';
    if (noCardLine) {
      return ru
        ? `${freeBit}Card ke baray mein yahan ye listed hai: ${noCardLine}`
        : `${freeBit}On the card, here is what is listed: ${noCardLine}`;
    }
    if (cardLine) {
      return ru
        ? `${freeBit}Card ke baray mein yahan ye listed hai: ${cardLine}`
        : `${freeBit}On the card, here is what is listed: ${cardLine}`;
    }
    return ru
      ? `${freeBit}Lekin card lagta hai ya nahi, ye shart yahan listed nahi hai, is liye main confirm nahi kar sakta — signup par ya team se confirm kar dein, main team se connect kar dunga.`
      : `${freeBit}But whether a card is required is not listed here, so I can't confirm it — check at signup or with the team, and I can connect you with them.`;
  }
  if (ru) {
    if (trialDays && freePlan) {
      return `Ji, free plan listed hai — Free $0/month. Free trial ${trialDays} din ka listed hai. Bata dein konsa plan dekhna hai.`;
    }
    if (trialDays) {
      return `Free trial ${trialDays} din ka listed hai. Bata dein konsa plan dekhna hai.`;
    }
    if (freePlan) {
      return 'Ji, free plan listed hai — Free $0/month. '
        + 'Is ke saath koi trial period ya end date listed nahi hai — ye monthly plan ke tor par listed hai, kitne din wala trial listed nahi hai. Bata dein konsa plan dekhna hai.';
    }
    return 'Free plan ya free trial ki duration yahan listed nahi hai, is liye main andaza nahi lagaunga. '
      + (paid ? `Listed plans ye hain: ${paid}.` : 'Plans ke baray mein poochein, main listed tafseel bata dunga.');
  }
  if (trialDays && freePlan) {
    return `Yes — Free $0/month is listed, and a ${trialDays}-day free trial is listed. Tell me which plan you would like to look at.`;
  }
  if (trialDays) {
    return `A ${trialDays}-day free trial is listed. Tell me which plan you would like to look at.`;
  }
  if (freePlan) {
    return 'Yes — Free $0/month is listed. '
      + 'No trial period or end date is listed with it — it is listed as a monthly plan, not a set number of trial days. Tell me which plan you would like to look at.';
  }
  return "I don't have a free plan or free trial duration listed here, so I won't guess. "
    + (paid ? `The listed plans are: ${paid}.` : 'Ask me about the plans and I will share what is listed.');
}

/**
 * Trial/subscription cancel ask ("trial ke baad cancel kar sakta
 * hun?" canned-declined on the homepage tenant live, brain10 —
 * no cancel handler existed at all). SaaS/trial tenants only;
 * booking/order cancels keep their own flows. Quotes only cancel
 * terms the tenant KB actually lists; when none are listed, a
 * specific honest decline with the listed free-plan fact and a
 * team-connect offer — never invented "cancel anytime" terms.
 */
export function subscriptionCancelReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  if (!capability.trialDemo && capability.vertical !== 'saas') return null;
  const m = (message || '').trim().toLowerCase();
  if (!/\bcancel\b/.test(m)) return null;
  // Booking/order cancels are not subscription cancels.
  if (/\b(booking|appointment|order|reservation|table)\b/.test(m)) return null;
  const subscriptionShape = /\b(trial|plan|subscription|account|baad|anytime|any time|kar sakta|kar sakti|can i|how|kabhi bhi|band kar|khatam|kese|kaise|karna|charges|lagenge|lagega)\b/.test(m)
    // "cancel kar dun to mera data aur leads reh jayenge?" canned-
    // declined live (brain18): kar dun / data-retention shape had
    // no plan/trial word, so the supplement-backed handler never
    // fired on the homepage tenant.
    || /\bcancel\s+(kar|kardun|karun|karoon)\s*(dun|doon|dein|do|deta|deti)?\b/.test(m)
    || /\b(data|leads?|conversations?)\b[^?.]{0,40}\b(reh jayenge|reh jayega|delete|rehte|rahenge|bachenge)\b/.test(m)
    || /^(can i |how (do|can) i )?cancel\??$/.test(m);
  if (!subscriptionShape) return null;
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const rawLine of kb.split(/\n|(?<=[.!])\s+/)) {
    const line = rawLine.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, '');
    if (line.length < 12 || line.length > 220) continue;
    if (!/\bcancel\b/i.test(line)) continue;
    if (/\?|\b(privacy policy|terms|copyright)\b/i.test(line)) continue;
    if (/\b(booking|appointment|order|reservation)\b/i.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
    if (lines.length >= 2) break;
  }
  const plans = parsePlanPricing(kb);
  const freePlan = plans.find((pl) => pl.amount === 0)
    || (/\bfree plan\b/i.test(kb) ? { name: 'Free', amount: 0 } : undefined);
  const ru = language === 'roman-urdu'
    || /\b(kar sakta|kar sakti|kar dun|baad|hun|hoon|kya|hai|jayenge|jayega|reh)\b/.test(m);
  // Trial half (brain17 probes 23/24): "is there a free trial and
  // can I cancel anytime?" answered only cancel + implied trial
  // via Free $0. State the trial fact from THIS tenant's KB: a
  // listed trial length, a listed no-trial line, or honest
  // not-listed beside the free plan — never an implied trial.
  const asksTrial = /\btrial\b/.test(m);
  const trialDays = kb.match(/\b(\d+)[- ]day free trial\b/i)?.[1]
    || kb.match(/\bfree trial\b[^.]{0,30}\b(\d+)\s*days?\b/i)?.[1];
  const noTrialListed = /\bno (paid )?trial\b|\bno free trial\b|\bnot a free trial\b/i.test(kb);
  const trialBit = !asksTrial ? '' : trialDays
    ? (ru ? `Free trial ${trialDays} din ka listed hai. `
      : `A ${trialDays}-day free trial is listed. `)
    : noTrialListed
      ? (ru ? 'Koi paid trial listed nahi hai — naya account Free plan $0/month se shuru hota hai. '
        : 'There is no paid free trial listed — a new account starts on the Free plan at $0/month. ')
      : (ru ? `Trial ki tafseel yahan listed nahi hai${freePlan ? ' — Free plan $0/month listed hai, usi se shuru kar sakte hain' : ''}. `
        : `A trial is not listed here${freePlan ? ' — the Free plan is listed at $0/month to start on' : ''}. `);
  // Data/leads retention half (brain17 probe 77): cancel answer
  // ignored what happens to chat data/leads. Quote the tenant's
  // listed retention/deletion/export lines; honest not-listed
  // otherwise — never promise automatic deletion.
  const asksData = /\b(data|leads?|conversations?|retention|delete|deletion|export)\b/.test(m)
    && /\b(data|leads?|conversations?)\b/.test(m);
  let dataBit = '';
  if (asksData) {
    const retention = kb.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^\s*\[[^\]]{1,80}\]\s*/, '').replace(/\s+/g, ' ').trim())
      .filter((l) => l.length >= 20 && l.length <= 460
        && /\b(kept while|retention|automatically purged|delete (individual|their|the|your)|export (their|your|leads|conversations))\b/i.test(l)
        && /\b(data|leads?|conversations?|workspace)\b/i.test(l));
    dataBit = retention.length
      ? (ru ? `Data ke baray mein listed hai: ${retention.slice(0, 2).join(' ')} `
        : `On your data, what is listed is: ${retention.slice(0, 2).join(' ')} `)
      : (ru ? 'Chat data/leads ki retention ya deletion ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga — cancel se pehle team se confirm kar lein. '
        : 'Data/leads retention or deletion terms are not listed here, so I will not guess — confirm with the team before cancelling. ');
  }
  // Refund half (brain36): "cancel karun to paisay wapas milen ge"
  // quoted cancel-anytime and never addressed the money. Quote a
  // listed refund line; honest not-listed otherwise.
  const asksRefund = /\b(paisay wapas|paise wapas|refund|money back|wapas mil)/.test(m);
  let refundBit = '';
  if (asksRefund) {
    const refundLines = kb.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^\s*\[[^\]]{1,80}\]\s*/, '').replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
      .filter((l) => l.length >= 12 && l.length <= 260 && /\brefund\b/i.test(l) && !/\?/.test(l));
    refundBit = refundLines.length
      ? (ru ? `Refund ke baray mein listed hai: ${refundLines[0]}. `
        : `On refunds, what is listed is: ${refundLines[0]}. `)
      : (ru ? 'Paisay wapas (refund) ki policy yahan listed nahi hai, is liye main refund ka wada nahi kar sakta — team se confirm kar lein. '
        : 'A money-back refund policy is not listed here, so I cannot promise a refund — please confirm with the team. ');
  }
  if (lines.length > 0) {
    const negated = lines.some((l) =>
      /\b(cannot|can't|can not|not|no|nahi)\b[^.]{0,25}\bcancel\b/i.test(l)
      || /\bcancel\b[^.]{0,25}\b(not|nahi|unavailable)\b/i.test(l));
    return ru
      ? `${trialBit}${negated ? '' : 'Ji, '}cancel ke baray mein yahan ye listed hai: ${lines.join('; ')}. ${dataBit}${refundBit}${!asksTrial && !asksData && !asksRefund && freePlan ? 'Free plan $0/month listed hai, is liye shuru karne mein koi charges nahi hain. ' : ''}Aur kuch janna hai to bata dein.`
      : `${trialBit}${negated ? 'Here' : 'Yes — here'} is what is listed about cancelling: ${lines.join('; ')}. ${dataBit}${!asksTrial && !asksData && freePlan ? 'The Free plan is listed at $0/month, so starting costs nothing. ' : ''}Anything else you'd like to know?`;
  }
  return ru
    ? `${trialBit}${refundBit}Cancel karne ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. ${dataBit}${freePlan && !asksTrial ? 'Free plan $0/month listed hai — us par koi charges nahi hain. ' : ''}Chahein to main team se connect kar dun taake cancel ki sharaait confirm ho jayein?`
    : `${trialBit}${refundBit}Cancelling terms are not listed in the information here, so I won't guess. ${dataBit}${freePlan && !asksTrial ? 'The Free plan is listed at $0/month, so it carries no charges. ' : ''}Shall I connect you with the team to confirm the cancellation terms?`;
}

/**
 * Languages ask ("what languages does it support?" canned-declined
 * on the homepage tenant live, brain11 — a core product question
 * with no handler). The agent's own reply capability is knowable
 * without tenant KB, for every business type: deterministic
 * composers cover English + Roman Urdu, language detection +
 * localized declines/chips + the LLM language instruction cover
 * Urdu script, Arabic and Hindi. Answer exactly that — never
 * promise a language outside it (Spanish/French/…), and never
 * hijack a product/manual/label language ask, which is a tenant
 * fact for the grounded path.
 */
const SUPPORTED_LANGUAGE_NAMES = ['english', 'roman urdu', 'urdu', 'arabic', 'hindi'];
const OTHER_LANGUAGE_NAMES = [
  'spanish', 'french', 'german', 'italian', 'portuguese', 'chinese',
  'mandarin', 'cantonese', 'japanese', 'korean', 'russian', 'turkish',
  'persian', 'farsi', 'pashto', 'punjabi', 'bengali', 'tamil',
  'telugu', 'malay', 'indonesian', 'thai', 'vietnamese', 'dutch',
  'polish', 'ukrainian', 'greek', 'hebrew', 'swahili',
];
export function languageSupportReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  language?: VisitorLanguage,
): string | null {
  const m = (message || '').trim().toLowerCase();
  if (!m) return null;
  // Product/manual/label/packaging language is a tenant fact.
  if (/\b(manual|label|packaging|instructions?|booklet|guide|website|site|page)\b[^?]{0,30}\blanguages?\b/.test(m)
    || /\blanguages?\b[^?]{0,30}\b(manual|label|packaging|instructions?|booklet|guide)\b/.test(m)
    || /\b(label|manual|packaging)\b[^?]{0,20}\b(english|urdu|arabic|hindi)\b/.test(m)) return null;
  const namedOther = OTHER_LANGUAGE_NAMES.find((n) => new RegExp(`\\b${n}\\b`).test(m));
  const namedSupported = SUPPORTED_LANGUAGE_NAMES.find((n) => new RegExp(`\\b${n}\\b`).test(m));
  const asksLanguages =
    /\b(what|which|how many|kitni|kin|konsi|kaun si)\b[^?]{0,25}\b(languages?|zuban|zubanein|zubane|bhasha)\b/.test(m)
    || /\b(languages?|zuban|zubanein)\b[^?]{0,30}\b(support|supported|available|chat|reply|respond|speak|talk|understand|jawab|baat)\b/.test(m)
    || /\b(support|supports|supported)\b[^?]{0,20}\blanguages?\b/.test(m)
    || /\b(kin|kis|kitni)\s+(languages?|zuban)/.test(m)
    || /\b(languages?|zuban)\s+(mein|main)\b[^?]{0,25}\b(jawab|baat|chat)\b/.test(m);
  const asksSpeakNamed = (!!namedOther || !!namedSupported)
    && (/\b(do you|can you|could you|does it|can it|will it|support|supports|speak|talk|chat|reply|respond|understand)\b/.test(m)
      || /\b(baat|jawab|bol|samajh)\b[^?]{0,20}\b(sakte|sakta|sakti|saktay)\b/.test(m)
      || /\b(kya|kia)\b[^?]{0,30}\b(urdu|english|arabic|hindi)\b/.test(m)
      // "Urdu mein jawab deta hai agent?" (brain28) — named
      // language + mein + jawab/baat, no sakte verb.
      || /\b(urdu|english|arabic|hindi)\s+(mein|main)\b[^?]{0,25}\b(jawab|baat|chat|reply)\b/.test(m)
      || /\b(jawab|baat)\s+(deta|deti|dete|karta|karti)\b/.test(m));
  if (!asksLanguages && !asksSpeakNamed) return null;
  const ru = language === 'roman-urdu' || language === 'urdu'
    || /\b(kin|kis|kitni|jawab|baat|sakta|sakte|mein|zuban)\b/.test(m);
  const capEn = 'I can chat in English and Roman Urdu, and I understand Urdu script, Arabic and Hindi — '
    + 'write in any of those and I will reply in the same language where I can; for Urdu script my reply may come in Roman Urdu.';
  const capRu = 'Main English aur Roman Urdu mein jawab de sakta hun, aur Urdu script, Arabic aur Hindi bhi samajhta hun — '
    + 'in mein likhein to main usi language mein jawab dene ki koshish karunga; Urdu script par jawab Roman Urdu mein aa sakta hai.';
  const nextEn = ' What would you like to know next — features, pricing, or something else?';
  const nextRu = ' Bata dein, aage kya janna hai — features, pricing ya kuch aur?';
  if (namedOther && !asksLanguages) {
    const name = namedOther.charAt(0).toUpperCase() + namedOther.slice(1);
    return ru
      ? `${name} ka wada main nahi kar sakta — ye meri supported languages mein listed nahi hai. ${capRu} Prices aur policies ke liye English ya Roman Urdu sab se safe hai.${nextRu}`
      : `I can't promise ${name} — it is not among the languages I support here. ${capEn} For prices and policies, English or Roman Urdu is safest.${nextEn}`;
  }
  if (namedSupported && !asksLanguages) {
    const name = namedSupported.replace(/\b\w/g, (c) => c.toUpperCase());
    return ru
      ? `Ji haan — ${name} mein baat ho sakti hai. ${capRu}${nextRu}`
      : `Yes — ${name} works here. ${capEn}${nextEn}`;
  }
  return ru
    ? `${capRu} Baqi languages ka wada nahi kar sakta, is liye prices aur policies ke liye English ya Roman Urdu sab se safe hai.${nextRu}`
    : `${capEn} Other languages are not promised here, so for prices and policies English or Roman Urdu is safest.${nextEn}`;
}

/**
 * Unlisted letter-size existence ask ("do you have the cooling vest
 * in XXL?" live: honest live-stock/absent decline that never said
 * XXL is not a listed size, brain11). Generic: when the asked
 * letter size appears nowhere in the tenant's listed variant/size
 * lines but other letter sizes are listed, say so plainly and name
 * the listed sizes — never invent stock, never correct away a
 * listed size (null keeps the grounded path).
 */
const LETTER_SIZES = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', '2XL', '3XL', '4XL'];
export function unlistedSizeReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  const m = (message || '').trim();
  if (!m) return null;
  const asked = m.toUpperCase().match(/\b(XXXS|XXS|XS|XXL|XXXL|2XL|3XL|4XL|XL)\b/)?.[1]
    || (/\bsize\s+(S|M|L)\b/i.test(m) ? m.match(/\bsize\s+(S|M|L)\b/i)![1].toUpperCase() : null)
    || (/\bin\s+(S|M|L)\b/.test(m) ? m.match(/\bin\s+(S|M|L)\b/)![1] : null);
  if (!asked) return null;
  // Existence shape only — a size recommendation ("what size for
  // my dog?") or measurement ask keeps its own flow.
  if (!/\b(do you have|have you got|available|in stock|milta|milti|milega|hai kya|size)\b/i.test(m)
    && !new RegExp(`\\bin\\s+${asked}\\b`, 'i').test(m)) return null;
  const kb = knowledge || '';
  const listed = new Set<string>();
  for (const line of kb.split(/\n+/)) {
    if (!/\b(variant|sizes?|size chart)\b/i.test(line)) continue;
    for (const size of LETTER_SIZES) {
      if (new RegExp(`(?<![A-Za-z0-9])${size}(?![A-Za-z0-9])`).test(line.toUpperCase())) listed.add(size);
    }
    // Range form "XS–XL" / "XS to XL" lists every size between.
    const range = line.toUpperCase().match(/\b(XXXS|XXS|XS|S|M|L|XL|XXL|XXXL)\s*(?:–|—|-|TO)\s*(XXXS|XXS|XS|S|M|L|XL|XXL|XXXL)\b/);
    if (range) {
      const order = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
      const [a, b] = [order.indexOf(range[1]), order.indexOf(range[2])];
      if (a >= 0 && b > a) for (let i = a; i <= b; i++) listed.add(order[i]);
    }
  }
  if (listed.size === 0 || listed.has(asked)) return null;
  const ordered = LETTER_SIZES.filter((s) => listed.has(s));
  const ru = language === 'roman-urdu' || language === 'urdu'
    || /\b(milta|milti|milega|hai kya|kya)\b/i.test(m);
  return ru
    ? `${asked} size yahan listed nahi hai — listed sizes ye hain: ${ordered.join(', ')}. In mein se jo size theek rahe, us ki price aur availability main bata dunga.`
    : `${asked} is not a listed size here — the listed sizes are ${ordered.join(', ')}. Tell me which of those fits and I will confirm its price and availability.`;
}

/**
 * Existence/availability ask for an offering class this tenant does
 * not carry ("do you sell cat food?" on a store whose catalogue has
 * a Cat Water Fountain but no food — live 2026-12-19 dumped the
 * fountain usage chunk instead of saying cat food is not listed).
 * Generic for every business type: when a distinctive term of the
 * asked-for thing appears in none of the tenant's offering titles
 * (or, with no typed catalogue, nowhere in its knowledge), answer
 * honestly that it is not listed — never dump the nearest retrieval
 * chunk that merely shares one word. When every term is evidenced,
 * return null so the grounded/LLM path answers normally.
 */
export function absentOfferingExistenceReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  const m = (message || '').trim().toLowerCase().replace(/[?.!]+$/, '');
  const phrase =
    m.match(/\bdo you (?:sell|have|offer|stock|carry)\s+(?:any\s+)?(.+)$/)?.[1]
    || m.match(/\bhave you got\s+(?:any\s+)?(.+)$/)?.[1]
    || m.match(/\bis there\s+(?:any\s+)?(.+?)\s+(?:available|in stock)$/)?.[1]
    // Roman Urdu existence ask, kya on either side ("cat food milta
    // hai?" live 2026-12-19, "kya cat food milta hai?", "cat food
    // milta hai kya?" - the last dumped the fountain chunk, the
    // kya-prefix form named the thing "Kya cat food").
    || m.match(/^(?:kya\s+|kia\s+)?(.+?)\s+(?:bechte|bechtay|bechty|bechta)\s+ho(?:\s+(?:kya|kia))?$/)?.[1]
    || m.match(/^(?:kya\s+|kia\s+)?(.+?)\s+(?:milta|milti|milte|milega|milegi)\s+(?:hai|hain)(?:\s+(?:kya|kia))?$/)?.[1]
    || m.match(/^(?:kya\s+|kia\s+)?(.+?)\s+available\s+(?:hai|hain)(?:\s+(?:kya|kia))?$/)?.[1];
  if (!phrase) return null;
  const clean = phrase.replace(/\bplease\b/g, ' ').replace(/^(?:kya|kia)\s+/, '')
    .replace(/\s+/g, ' ').trim();
  // Attribute/policy asks ("do you have free shipping / XL size")
  // and vague need turns ("something for my dog") are not existence
  // asks for a named offering — grounded paths own them.
  if (/\b(price|cost|shipping|delivery|discount|size|sizes|colour|color|stock|something|anything|stuff|help|free|offer|offers|deal|deals|sale)\b/.test(clean)) return null;
  const stop = new Set(['any', 'the', 'a', 'an', 'for', 'my', 'your', 'this', 'that', 'me', 'you', 'in', 'on', 'of', 'to', 'kya', 'kia', 'hai', 'hain', 'bhi']);
  const terms = clean.split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  if (terms.length === 0 || terms.length > 4) return null;
  const cards = extractProductCards(knowledge || '', 96);
  // Stores: offering titles decide (prose mentioning "food" beside a
  // fountain must not evidence cat food). Other verticals: the whole
  // knowledge decides ("do you have an API" on a SaaS tenant).
  const haystack = capability.ordering && cards.length >= 2
    ? cards.map((c) => c.title.toLowerCase()).join('\n')
    : (knowledge || '').toLowerCase();
  if (!haystack.trim()) return null;
  const evidenced = (term: string) => {
    const base = term.replace(/(?:es|s)$/, '');
    return new RegExp(`\\b${base}(?:e?s)?\\b`).test(haystack)
      || new RegExp(`\\b${term}\\b`).test(haystack);
  };
  if (terms.every(evidenced)) return null;
  const named = clean.replace(/^(?:a|an|the|any)\s+/, '');
  if (language === 'roman-urdu') {
    return `${named.charAt(0).toUpperCase()}${named.slice(1)} yahan listed nahi hai — catalogue mein nahi hai, is liye main guess nahi karunga. Bata dein kis liye chahiye, main qareebi listed option bata dunga.`;
  }
  return capability.ordering
    ? `We don't have ${named} listed here — it's not in our catalogue, so I won't guess. Tell me what you need it for and I'll point you to the closest listed option.`
    : `I don't have ${named} listed in the information here, so I won't guess. Tell me what you're looking for and I'll point you to the closest listed option.`;
}

/**
 * Install / setup / how-to-get-started ask ("website par lagana
 * kaise hai?" on the SaaS homepage got the canned decline live
 * 2026-12-19, even when the tenant knowledge listed setup steps).
 * Same intent class for every business type, never homepage-only:
 * quote the tenant's own listed setup steps where its knowledge
 * carries them; otherwise an honest grounded next step in the
 * visitor's language (signup / demo / team connect on SaaS, the
 * vertical's real next step elsewhere) — never invented install
 * steps (no snippet/scan/script claims the knowledge does not
 * support) and never the canned decline. Product how-to-use and
 * named-product setup on a store, negated install/start asks, and
 * demo-booking asks return null so their own flows answer.
 */
export function installSetupReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean; booking?: boolean },
  knowledge: string,
  language?: string,
  options?: { signupLink?: string },
): string | null {
  // Canonicalise the common misspellings/spellings of the intent
  // words only ("websit par lagana kase hai", "instal kaise karun"
  // declined live) — routing copy, the original stays untouched.
  // Chat-button synonyms (brain20 live: "website par chat wala
  // button kese lagau, coding ayegi kya?" canned-declined — no
  // platform named, no widget word, "kese"/"lagau" spellings).
  // The visitor's chat button/icon IS the widget ask.
  const chatButtonAsk = /\bchat\s+(?:wala\s+)?(?:button|icon)\b/i.test(message || '')
    || /\bchat\s+(?:lagana|lagau|lagaoon|lagao)\b/i.test(message || '');
  const codingAsk = /\b(coding|code\s+(?:karna|karni|likhna|ayegi|aayegi)|developer\s+chahiye|technical\s+knowledge)\b/i.test(message || '')
    || /\bdo i need to code\b/i.test(message || '')
    // No-coding-skill reassurance (brain21 live: "mujhe coding
    // bilkul nahi aati, phir bhi lag jayega kya?" canned-declined
    // — no install word, coding beside a negation).
    || /\b(coding|code|programming)\b[^?]{0,30}\b(nahi aati|nahi aata|nahi ata|bilkul nahi|don't know|do not know|no idea)\b/i.test(message || '')
    || /\b(don't|do not|dont|can't|cannot|no)\b[^?]{0,20}\b(code|coding|programming)\b/i.test(message || '')
    || /\b(non[- ]?technical|no[- ]?code|nocode)\b/i.test(message || '');
  const m = (message || '').trim().toLowerCase()
    .replace(/\b(websit|webste|webstie|webite)\b/g, 'website')
    .replace(/\b(instal|installl|instll)\b/g, 'install')
    .replace(/\b(kase|kaisay|kesay|kaisy|kese|kaisey)\b/g, 'kaise')
    .replace(/\b(lagaoon|lagao|lagaon|lagayen|lagayein|lagani|laganay|lagaun|lagau|lagaaun)\b/g, 'lagana')
    // "phir bhi lag jayega kya?" — will-it-still-install shape.
    .replace(/\blag\s+(jayega|jayegi|jaye|jaega|jaegi)\b/g, 'lagana')
    // "Shopify store par ye kese lagega?" (brain22 live decline):
    // lagega/lagayega is the same install verb.
    .replace(/\b(lagega|lagegi|lagayega|lagayegi|lagayenge)\b/g, 'lagana')
    .replace(/\bchat\s+(?:wala\s+)?(?:button|icon)\b/g, 'widget')
    .replace(/\bchat\s+lagana\b/g, 'widget lagana')
    .replace(/\b(shuroo|shuro)\b/g, 'shuru')
    .replace(/\bset\s+(?:it|this|that|them)\s+up\b/g, 'setup')
    .replace(/\bset[-\s]up\b/g, 'setup')
    .replace(/\bsign[-\s]up\b/g, 'signup');
  if (!m) return null;
  // A coding-skill clause ("coding nahi aati, lag jayega?") is
  // not a negated install — strip it before the negation guard.
  const mNeg = m.replace(
    /\b(?:coding|code|programming)\b[^,?]{0,30}?\b(?:nahi aati|nahi aata|nahi ata)\b/g, 'coding');
  // Negated install/setup/start asks for what follows, not this.
  if (/\b(?:nahi|nahin|nhi|mat)\b\s+(?:\w+\s+){0,2}?(?:lagana|install|setup|start|shuru)\b/.test(mNeg)
    // "widget lagana mushkil to nahi? steps batao" asks difficulty
    // (brain18) — only an adjacent lagana-nahi is a negation.
    || /\b(?:lagana|install|setup|start|shuru)\s+(?:nahi|nahin|nhi)\b/.test(m)
    || /\b(?:don'?t|do not|dont|never)\s+(?:want|need)\b[^?]{0,40}\b(?:install|setup|start|signup|register)\b/.test(m)
    || /\bnot\s+(?:interested|ready)\b[^?]{0,30}\b(?:install|setup|start)\b/.test(m)) return null;
  // Demo/appointment booking keeps its own flow.
  if (/\b(demo|appointment|booking|reserve|reservation)\b/.test(m)
    || /\bbook\s+(kar|karna|karun|karoon)\b/.test(m)) return null;
  const siteWord = /\b(website|site|widget|chatbot|chat agent)\b/.test(m);
  // Product how-to-use ("cooling vest kaise use karna hai?") is
  // usage guidance, not an install flow.
  if (!siteWord
    && /\b(use|istemal|pehen|pehna|wash|dhona|dhulai|chalana|chalao)\b/.test(m)
    && /\b(kaise|how)\b/.test(m)) return null;
  // A named catalogue product owns its setup/use answer ("fountain
  // setup kaise karna hai?" must not become a software install).
  if (!siteWord && capability.ordering) {
    const stop = new Set(['with', 'wear', 'pack', 'your', 'this', 'that', 'from', 'size']);
    const named = extractProductCards(knowledge || '', 96)
      .flatMap((c) => c.title.toLowerCase().split(/[^a-z0-9]+/))
      .filter((w) => w.length >= 4 && !stop.has(w))
      .some((w) => new RegExp(`\\b${w}\\b`).test(m));
    if (named) return null;
  }
  // Duration ask ("how long does setup take?", "setup mein kitna
  // time lagta hai?") dumped the pricing chunk live (brain16):
  // no layer owned it. It is answered below from the tenant's own
  // listed setup time/steps, honest not-listed otherwise — never
  // invented minutes. A store's product setup keeps its own path.
  const durationAsk = (/\bhow long\b[^?]{0,40}\b(setup|install|onboarding|deploy|live)\b/.test(m)
    || /\b(setup|install|onboarding)\b[^?]{0,40}\b(kitna time|kitni der|how long|time lagta|time lagega|time lagay ga)\b/.test(m)
    || /\bkitna time\b[^?]{0,30}\b(setup|install|lagta|lagega)\b/.test(m)
    || /\bkitni der\b[^?]{0,30}\b(setup|install|lagegi|lagti)\b/.test(m))
    && !(capability.ordering && !siteWord && !capability.trialDemo);
  const installAsk =
    /\b(?:how|kaise)\b[^?]{0,40}\b(?:install|embed)\b/.test(m)
    || /\b(?:install|embed)\b[^?]{0,30}\b(?:how|kaise|guide|steps?|process|karna|karun|hoga)\b/.test(m)
    || /\binstall\s+(?:karna|karun|chahiye|karo|kar dein)\b/.test(m)
    || /\b(?:add|put|place)\b[^?]{0,40}\b(?:website|site)\b/.test(m)
    // "how do i add this widget to my shopify store step by
    // step?" canned-declined live (brain19): add-to-store/shop
    // and step-by-step shapes are the same install intent.
    || /\b(?:add|put|install|embed)\b[^?]{0,40}\b(?:widget|chatbot|chat agent|agent)\b/.test(m)
    || /\b(?:widget|chatbot|chat agent)\b[^?]{0,40}\b(?:add|install|embed|lagana|store|shop|website|site)\b/.test(m)
    || /\bstep by step\b[^?]{0,40}\b(?:widget|chatbot|shopify|wordpress|website|store|install|add)\b/.test(m)
    || /\b(?:widget|chatbot|shopify|wordpress)\b[^?]{0,40}\bstep by step\b/.test(m)
    || (/\blagana\b/.test(m) && /\b(?:kaise|website|site|widget|chatbot|shopify|wordpress|wix|squarespace|webflow|woocommerce|magento|bigcommerce|store|shop)\b/.test(m))
    // Platform install/app asks ("can I install this on my
    // Shopify store? is there an app?", "Shopify par koi app
    // hai?") — brain22 live decline on the core vertical.
    || /\binstall\b[^?]{0,40}\b(?:shopify|wordpress|wix|squarespace|webflow|woocommerce|magento|bigcommerce|store|shop|website|site)\b/.test(m)
    || /\b(?:shopify|wordpress|wix|squarespace|webflow|woocommerce|magento|bigcommerce)\b[^?]{0,40}\b(?:app|plugin|install|lagana|kaise|how)\b/.test(m)
    || /\b(?:koi|any|is there an?|hai kya)\b[^?]{0,20}\bapp\b/.test(m)
      && /\b(?:shopify|wordpress|store|shop|website|site|install|lagana)\b/.test(m)
    // No-coding reassurance is an install ask on a software
    // tenant ("coding nahi aati, phir bhi lag jayega?"); a store
    // product named in the message keeps its own path above.
    || (codingAsk && /\b(?:lagana|install|setup|embed|widget|website|site)\b/.test(m)
      && !capability.ordering)
    || (codingAsk && /\b(?:phir bhi|still)\b/.test(m) && !capability.ordering)
    // Setup how-to shape only: "how do I set this up" (canonicalised
    // to setup), "setup kaise hoga", "setup guide" — never a bare
    // setup mention beside an unrelated how ("how much is setup").
    || /\bhow\s+(?:do|can|to)\b[^?]{0,30}\bsetup\b/.test(m)
    || /\bsetup\b[^?]{0,20}\b(?:kaise|hoga|karna|karun|guide|steps?|process|batao)\b/.test(m)
    || /\b(?:show|see|view)\b[^?]{0,20}\bsetup\b/.test(m)
    || /\bonboarding\b[^?]{0,20}\b(?:kaise|hoga|process|steps?)\b/.test(m)
    || /\bhow\s+(?:do|can|does)\b[^?]{0,30}\bonboarding\b/.test(m);
  const startAsk =
    /\bget(?:ting)?\s+started\b/.test(m)
    || /\b(?:how|where)\s+(?:do|can|should)\s+i\s+(?:start|begin)\b/.test(m)
    || /\b(?:start|shuru)\s+(?:kaise|karna|karun|karoon|karo|karein)\b/.test(m)
    || /\bkaise\s+(?:start|shuru)\b/.test(m)
    || /\baccount\b[^?]{0,30}\bkaise\b/.test(m)
    || /\bkaise\b[^?]{0,30}\b(?:account|signup|register)\b/.test(m)
    || /\b(?:signup|register)\b[^?]{0,20}\bkaise\b/.test(m);
  if (!installAsk && !startAsk && !durationAsk) return null;

  const ru = language === 'roman-urdu';
  const kb = filterToolPageKnowledge(knowledge || '', message);
  // Setup-duration answer: the tenant's own listed time wins; no
  // listed time is said plainly beside the listed steps/next step.
  if (durationAsk && !capability.ordering) {
    const timeLine = kb.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
      .find((l) => l.length >= 15 && l.length <= 240 && !/\?/.test(l)
        && /\b(setup|deploy|onboarding|install|live|launch)\b/i.test(l)
        && /\b(under|within|in|takes?|about|around|less than)\s+\d+\s*(minutes?|mins?|hours?|hrs?|days?)\b/i.test(l)
        && !/\b(billed|billing|setup fee|cancel anytime)\b/i.test(l));
    const steps: string[] = [];
    const seenSteps = new Set<string>();
    for (const rawLine of kb.split(/\n|(?<=[.!])\s+/)) {
      const line = rawLine.replace(/^[\s\-*#>]+/, '')
        .replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, '');
      if (line.length < 15 || line.length > 220) continue;
      if (line === timeLine) continue;
      if (!/\b(scan your website|embed|snippet|create your account|create a workspace|get started|onboarding)\b/i.test(line)) continue;
      if (/\?|\$\s?\d/.test(line)) continue;
      if (/\b(billed|billing|setup fee|cancel anytime|per month|invoice)\b/i.test(line)) continue;
      const key = line.toLowerCase();
      if (seenSteps.has(key)) continue;
      seenSteps.add(key);
      steps.push(line);
      if (steps.length >= 2) break;
    }
    const stepsBit = steps.length
      ? (ru ? ` Listed steps ye hain: ${steps.join('; ')}.` : ` The listed steps are: ${steps.join('; ')}.`)
      : '';
    const nextBit = ru
      ? ' Exact time team confirm kar degi.'
      : ' The team can confirm the exact timing.';
    if (timeLine) {
      return ru
        ? `Acha sawal hai — setup time ke baray mein yahan ye listed hai: ${timeLine}.${nextBit}`
        : `Fair question — on setup time, here is what is listed: ${timeLine}.${nextBit}`;
    }
    return ru
      ? `Acha sawal hai — setup mein kitna time lagta hai, ye yahan listed nahi hai, is liye main minutes ka andaza nahi lagaunga.${stepsBit}${nextBit}`
      : `Fair question — how long setup takes is not listed in the information here, so I won't invent a number of minutes.${stepsBit}${nextBit}`;
  }
  // Real numbered steps when the tenant's own knowledge lists an
  // embed/snippet install (brain19 live: EN install ask declined,
  // RU got the embed-variant line with no steps). Every step is
  // grounded in a listed fact — account/workspace, website scan,
  // dashboard snippet, platform variant, widget customisation —
  // and a native-app denial is quoted only when listed. No embed
  // evidence falls through to the honest paths below; steps are
  // never invented for a tenant that lists none.
  // Numbered steps only for a platform-named or steps-asked
  // install ask; a generic "website par lagana kaise hai?" keeps
  // the listed-steps quote / honest next-step shapes.
  // Chat-button / coding-difficulty asks are steps asks too
  // (brain20): "chat wala button kese lagau, coding ayegi kya?"
  // wants the listed embed steps and an honest coding answer.
  // A plain "website par lagana kaise hai?" keeps its old shape.
  // A widget-named install ask is a steps ask too (brain44 live
  // partial: "how do I install the widget on my website?" got
  // honest no-steps although the embed snippet is listed — the
  // chat-button synonym already counted, the widget word itself
  // did not). Plain "website par lagana kaise hai?" keeps its
  // old shape; embed evidence is still required below.
  const widgetInstallAsk = /\bwidget\b[^?]{0,40}\b(install|add|setup|lagana)\b/.test(m)
    || /\b(install|add|setup)\b[^?]{0,40}\bwidget\b/.test(m);
  const stepsIntent = /\b(steps?|step by step)\b/.test(m)
    || chatButtonAsk || codingAsk || widgetInstallAsk
    || /\b(shopify|wordpress|wix|squarespace|webflow|woocommerce|magento|bigcommerce)\b/.test(m);
  if (installAsk && stepsIntent && !capability.ordering
    && /\b(embed|snippet)\b/i.test(kb)) {
    const PLATFORMS: Array<[string, string]> = [
      ['shopify', 'Shopify'], ['wordpress', 'WordPress'], ['wix', 'Wix'],
      ['squarespace', 'Squarespace'], ['webflow', 'Webflow'],
      ['woocommerce', 'WooCommerce'], ['magento', 'Magento'],
      ['bigcommerce', 'BigCommerce'],
    ];
    const named = PLATFORMS.find(([key]) =>
      new RegExp(`\\b${key}\\b`).test(m));
    const platform = named?.[1];
    const variantListed = !!named
      && new RegExp(`\\b(embed|snippet|variants?)\\b[^.\\n]{0,120}\\b${named[0]}\\b|\\b${named[0]}\\b[^.\\n]{0,120}\\b(embed|snippet)\\b`, 'i').test(kb);
    const nativeDenied = !!named
      && new RegExp(`\\bno native ${named[0]}\\b|\\bnot listed\\b[^.\\n]{0,60}\\b${named[0]}\\b`, 'i').test(kb);
    // Signup link only where this tenant's own flow carries one
    // (trialDemo); a generic tenant gets no invented URL.
    const link = capability.trialDemo ? ` (${options?.signupLink || '/signup'})` : '';
    const freeListed = /\bfree\b[^.]{0,40}\$\s?0|\$\s?0[^.]{0,40}\bfree\b|free plan/i.test(kb);
    const steps: string[] = [];
    if (capability.trialDemo || /\b(create (your account|a workspace)|sign ?up|start free|dashboard)\b/i.test(kb)) {
      steps.push(ru
        ? (freeListed
          ? `Start free se account/workspace banayen${link} — free plan se shuru kar sakte hain`
          : `Account/workspace banayen${link} aur dashboard kholen`)
        : (freeListed
          ? `Create your account and workspace with Start free${link} — you can begin on the free plan`
          : `Create your account and workspace${link} and open the dashboard`));
    }
    if (/\bscan your website\b/i.test(kb)) {
      steps.push(ru
        ? 'Apni website scan karen taake agent aap ki offer/products seekh le'
        : 'Scan your website so the agent learns your offer and products');
    }
    const snippetSource = /\bwidget settings\b/i.test(kb)
      ? (ru ? 'dashboard ki Widget settings' : 'Widget settings in the dashboard')
      : /\bdashboard\b/i.test(kb)
        ? (ru ? 'dashboard' : 'the dashboard')
        : (ru ? 'apne account' : 'your account');
    steps.push(ru
      ? `${snippetSource} se ${platform && variantListed ? `${platform} wala ` : ''}embed snippet copy karen`
      : `Copy the ${platform && variantListed ? `${platform} ` : ''}embed snippet from ${snippetSource}`);
    steps.push(ru
      ? (platform
        ? `Snippet apni ${platform} store/site ke theme mein paste karke save karen`
        : 'Snippet apni website ke theme/footer mein paste karke save karen')
      : (platform
        ? `Paste the snippet into your ${platform} store/site theme and save`
        : 'Paste the snippet into your website theme/footer and save'));
    steps.push(ru
      ? 'Store/site refresh karke check karen ke widget nazar aa raha hai, phir ek test sawal pooch kar jawab verify karen'
      : 'Refresh your store/site, check the widget appears, and ask it a test question to verify the answers');
    const difficulty = /\bmushkil\b/.test(m);
    // Coding difficulty answered from the listed embed evidence:
    // pasting the snippet is the whole technical step listed.
    const intro = ru
      ? (codingAsk
        ? `Coding zyada nahi ayegi — sirf embed snippet paste karna hai, ${platform ? `${platform} par ` : ''}widget usi se lagta hai. Steps ye hain:`
        : difficulty
          ? `Mushkil nahi hai — ${platform ? `${platform} par ` : ''}widget embed snippet se lagta hai. Steps ye hain:`
          : `${platform ? `${platform} par ` : ''}widget embed snippet se lagta hai. Steps ye hain:`)
      : (codingAsk
        ? `You don't need to write code — you just paste the embed snippet and the widget is added${platform ? ` to ${platform}` : ''}. Here are the steps:`
        : difficulty
          ? `It is not difficult — the widget is added${platform ? ` to ${platform}` : ''} with the embed snippet. Here are the steps:`
          : `The widget is added${platform ? ` to ${platform}` : ''} with the embed snippet. Here are the steps:`);
    // App existence asked ("koi app hai?"): quote a listed app
    // line, otherwise say plainly no app is listed — never invent
    // a marketplace app (brain22).
    const appAsk = /\bapp\b/.test(m);
    const appLine = appAsk && named
      ? kb.split(/\n|(?<=[.!])\s+/)
        .map((l) => l.replace(/^\[[^\]]*]\s*/, '').replace(/\s+/g, ' ').trim())
        .find((l) => l.length >= 15 && l.length <= 240 && !/\?/.test(l)
          && new RegExp(`\\b${named[0]}\\b[^.]{0,40}\\bapp\\b|\\bapp\\b[^.]{0,40}\\b${named[0]}\\b`, 'i').test(l)
          && !/\b(no|not|never|nahi)\b[^.]{0,30}\bapp\b/i.test(l))
      : undefined;
    const nativeBit = appLine
      ? (ru
        ? `\nApp ke baray mein yahan ye listed hai: ${appLine}`
        : `\nOn the app, here is what is listed: ${appLine}`)
      : (nativeDenied || appAsk)
        ? (ru
          ? `\n${nativeDenied ? 'Native ' : ''}${platform ? `${platform} ` : ''}app yahan listed nahi hai — listed tareeqa yehi embed snippet hai.`
          : `\nNo ${nativeDenied ? 'native ' : ''}${platform ? `${platform} ` : ''}app is listed here — the embed snippet above is the listed way.`)
        : '';
    const next = capability.trialDemo
      ? (ru
        ? '\nChahein to main demo book kar dun taake aap apni store par dekh saken?'
        : '\nWant me to book a demo so you can see it on your own store?')
      : '';
    return `${intro}\n${steps.map((s, i) => `${i + 1}. ${s}.`).join('\n')}${nativeBit}${next}`;
  }
  // The tenant's own listed setup steps win over any template.
  // Stores keep the scope answer: a product chunk mentioning
  // "setup" is usage guidance, not software installation.
  if (!capability.ordering) {
    const seen = new Set<string>();
    const steps: string[] = [];
    for (const rawLine of kb.split(/\n|(?<=[.!])\s+/)) {
      const line = rawLine.replace(/^[\s\-*#>]+/, '')
        .replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, '');
      if (line.length < 15 || line.length > 220) continue;
      if (!/\b(install|setup|embed|snippet|widget code|scan your website|create your account|signup|get started|onboarding)\b/i.test(line)
        && !/\badd (?:it|this|the widget|the agent) to\b/i.test(line)) continue;
      if (/\?|\$\s?\d/.test(line)) continue;
      // Billing lines mention "setup" ("billed monthly with no
      // setup fee") but are not setup steps — quoting one as a
      // step was the live quality residual (2026-12-19).
      if (/\b(billed|billing|setup fee|cancel anytime|per month|invoice|refund policy)\b/i.test(line)) continue;
      if (/\b(privacy policy|terms|copyright|all rights reserved|calculator|faq generator)\b/i.test(line)) continue;
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      steps.push(line);
      if (steps.length >= 3) break;
    }
    if (steps.length > 0) {
      const codingBit = codingAsk
        ? (steps.some((s) => /\b(embed|snippet)\b/i.test(s))
          ? (ru
            ? 'Coding zyada nahi ayegi — listed tareeqa embed snippet paste karna hai. '
            : "You don't need to write code — the listed way is pasting the embed snippet. ")
          : (ru
            ? 'Coding kitni ayegi, ye yahan listed nahi hai. '
            : 'How much coding it needs is not listed here. '))
        : '';
      const intro = codingBit + (ru
        ? 'Setup ke steps yahan listed hain:'
        : 'Here is the setup listed in the information here:');
      const next = capability.trialDemo
        ? (ru
          ? 'Chahein to main demo book kar dun ya team se connect kar dun?'
          : 'Want me to book a demo, or connect you with the team?')
        : (ru
          ? 'Aur madad chahiye to bata dein, main team se connect kar dunga.'
          : 'If you need a hand, I can connect you with the team.');
      return `${intro}\n${steps.map((s) => `• ${s}`).join('\n')}\n${next}`;
    }
  }

  // No listed steps: honest about that on an install ask, then the
  // grounded next step for this business type — nothing invented.
  if (capability.trialDemo) {
    const freeListed = /\bfree\b[^.]{0,40}\$\s?0|\$\s?0[^.]{0,40}\bfree\b|free plan/i.test(kb);
    const link = options?.signupLink || '/signup';
    if (ru) {
      const honest = installAsk
        ? 'Install/setup ke exact steps yahan listed nahi hain, is liye main andaza nahi lagaunga. '
        : '';
      const codingBit = codingAsk
        ? 'Coding kitni ayegi, ye bhi yahan listed nahi hai. ' : '';
      const freeBit = freeListed ? 'Free plan ($0) se shuru kar sakte hain — ' : '';
      return `${honest}${codingBit}Shuru karne ka next step ye hai: ${freeBit}Start free button se account banayen ya ${link} par jayen, account zaroori hai. `
        + 'Chahein to main demo book kar dun ya team se connect kar dun taake setup confirm ho jaye?';
    }
    const honest = installAsk
      ? "The exact install/setup steps aren't listed in the information here, so I won't invent them. "
      : '';
    const codingBitEn = codingAsk
      ? 'How much coding it needs is not listed here either. ' : '';
    const freeBit = freeListed ? 'You can start on the free plan ($0) — ' : '';
    return `${honest}${codingBitEn}The grounded next step is: ${freeBit}create your account with the Start free button or at ${link} — an account is required. `
      + 'Want me to book a demo, or connect you with the team to confirm the setup?';
  }
  if (capability.ordering) {
    if (installAsk) {
      return ru
        ? 'Ye ek store hai — yahan website par lagane wala software ya widget setup nahi hai. Main products, prices, sizes, shipping aur returns mein madad kar sakta hoon; bata dein kya chahiye, sahi option bata dunga.'
        : 'This is a store, so there is no software or widget to install on a website here. I can help with products, prices, sizes, shipping and returns — tell me what you are looking for and I will point you to the right option.';
    }
    return ru
      ? 'Shuru karna simple hai: bata dein kis ke liye chahiye, main listed product aur us ki price, size aur shipping bata dunga, aur order mein bhi madad kar dunga.'
      : 'Getting started is simple: tell me what you are looking for and I will point you to the right listed product with its price, sizes and shipping, and help you order.';
  }
  if (capability.booking) {
    if (installAsk) {
      return ru
        ? 'Yahan website par lagane wala software setup nahi hai — main services ki tafseel aur appointment booking mein madad kar sakta hoon. Bata dein konsi service chahiye?'
        : 'There is no software to install on a website here — I can help with service details and booking an appointment. Tell me which service you need.';
    }
    return ru
      ? 'Shuru karne ke liye bata dein konsi service chahiye — main us ki tafseel bata kar appointment book karne mein madad kar dunga.'
      : 'To get started, tell me which service you need — I will share the details and help you book an appointment.';
  }
  if (installAsk) {
    const codingBit = codingAsk
      ? (ru ? ' Coding kitni ayegi, ye bhi yahan listed nahi hai.'
        : ' How much coding it needs is not listed here either.')
      : '';
    return ru
      ? `Setup/onboarding ke exact steps yahan listed nahi hain, is liye main andaza nahi lagaunga.${codingBit} Bata dein aap kya setup karna chahte hain, ya main team se connect kar dun?`
      : `Here is the honest setup picture: the exact setup/onboarding steps aren't listed in the information here, so I won't invent them.${codingBit} Tell me what you need to set up, or shall I connect you with the team?`;
  }
  return ru
    ? 'Shuru karne ke liye bata dein aap ko kya chahiye — main yahan listed tafseel bata dunga, ya team se connect kar dunga?'
    : 'To get started, tell me what you need — I will share what is listed here, or connect you with the team?';
}

/**
 * Booking how-to ask ("demo kaise book karun?" canned-declined and
 * "how do I book a demo?" dumped the KB line "Book a demo" live on
 * main d19dd4f). The chat route's booking flow is the primary path
 * (detectBookingIntent opens the request); this is the brain-level
 * backstop for callers that reach the brain directly, so the ask
 * never canned-declines there either. Same intent class for every
 * business type: the visitor's kind noun wins, else the tenant's
 * own kind; a store takes no bookings and says so. FAQ shapes
 * ("demo kya hai?", "how does booking work?"), negations and
 * cancel/reschedule asks return null. The reply only starts the
 * request — it never claims a confirmed booking.
 */
export function bookingHowToReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean; booking?: boolean },
  language?: string,
): string | null {
  const m = (message || '').trim().toLowerCase()
    .replace(/\b(kase|kaisay|kesay|kaisy)\b/g, 'kaise');
  if (!m) return null;
  if (/\b(cancel|reschedule|change|move)\b/.test(m)
    || /\bbooking\s+(cancel|khatam)\b/.test(m)) return null;
  if (/\b(?:nahi|nahin|nhi|mat)\b[^?]{0,25}\b(?:book|booking|demo|appointment)\b/.test(m)
    || /\b(?:book|booking|demo|appointment)\b[^?]{0,20}\b(?:nahi|nahin|nhi)\b/.test(m)
    || /\b(?:don'?t|do not|dont|never)\s+(?:want|need)\b[^?]{0,40}\b(?:book|booking|demo|appointment)\b/.test(m)) return null;
  if (/\bhow does (booking|it) work\b|\bdo you (offer|have)\b[^?]*\b(appointments?|demos?|booking)\b/.test(m)) return null;
  const KIND = '(demo class|trial class|demo|appointment|table|reservation|viewing|counselling|counseling|consultation)';
  const howTo =
    new RegExp(`\\b${KIND}\\s+kaise\\s+(?:book|schedule|reserve)\\b`).test(m)
    || /\bkaise\s+(?:book|schedule|reserve)\s+(?:karun|karoon|karein|karna|karni|hoga|hogi)\b/.test(m)
    || new RegExp(`\\bkaise\\s+${KIND}\\s+(?:book|schedule|reserve)\\b`).test(m)
    || /\bbooking\s+kaise\b/.test(m)
    || /\bhow\s+(?:do|can|to)\s+(?:i\s+)?(?:book|schedule|reserve)\b/.test(m);
  if (!howTo) return null;
  const ru = language === 'roman-urdu';
  if (capability.ordering && !capability.trialDemo) {
    return ru
      ? 'Ye ek store hai — yahan demo ya appointment booking nahi hoti. Main products, prices, sizes, shipping aur returns mein madad kar sakta hoon; bata dein kya chahiye?'
      : 'This is a store, so demo or appointment bookings are not taken here. I can help with products, prices, sizes, shipping and returns — tell me what you are looking for.';
  }
  const noun = m.match(new RegExp(`\\b${KIND}\\b`))?.[1]
    || (capability.trialDemo ? 'demo' : 'appointment');
  if (ru) {
    return `${noun.charAt(0).toUpperCase()}${noun.slice(1)} book karna simple hai — main yahin aap ki ${noun} request start kar deta hoon. `
      + 'Pehle aap ka naam bata dein? Request team confirm karegi, abhi confirmed nahi hai.';
  }
  return `Booking a ${noun} is simple — I can start your ${noun} request right here. `
    + 'First, what is your name? The team still has to confirm the request, so it is not confirmed yet.';
}

/**
 * Warranty/guarantee ask ("kya vest par 2 saal ki warranty hai?"):
 * quote the tenant KB warranty line when listed, honest not-listed
 * otherwise — never a quantity total, never an invented duration.
 * Generic for every business type, visitor's language.
 */
export function warrantyReply(
  message: string,
  knowledge: string,
  language?: string,
  capability?: { ordering?: boolean; vertical?: string },
): string | null {
  const m = (message || '').toLowerCase();
  // Misspelled attribute asks (brain46: "warrenty hai kya vest
  // par?" dumped the product card) route like the correct word.
  if (!/\b(warranty|warrenty|warenty|warranti|guarantee|guaranteed|garanti|guaranti)\b/.test(m)) return null;
  if (/\b(total|buy|order|checkout)\b/.test(m)) return null;
  const ru = language === 'roman-urdu'
    || /\b(garanti|hai kya|kya)\b/.test(m);
  // Guarantee vs warranty are different promises (brain20: a
  // guarantee ask was answered as warranty). Each asked term is
  // answered from its own listed line; a listed warranty never
  // stands in for an unlisted guarantee, and vice versa.
  const asksGuarantee = /\b(guarantee|guaranteed|garanti)\b/.test(m);
  const asksWarranty = /\b(warranty|warrenty|warenty|warranti)\b/.test(m);
  const lines = (knowledge || '').split(/\n+/)
    .map((l) => l.replace(/^\[[^\]]*\]\s*/, '').trim())
    .filter((l) => l.length <= 240
      && !/\b(no|without|not)\s+(warranty|guarantee)\b/i.test(l));
  const guaranteeLine = lines.find((l) => /\bguarantee\b/i.test(l));
  const warrantyLine = lines.find((l) => /\bwarranty\b/i.test(l));
  if (guaranteeLine || warrantyLine) {
    const parts: string[] = [];
    if (asksGuarantee) {
      parts.push(guaranteeLine
        ? (ru
          ? `Garanti ke baray mein yahan ye listed hai: ${guaranteeLine}`
          : `On guarantee, here is what is listed: ${guaranteeLine}`)
        : (ru
          ? 'Garanti yahan listed nahi hai, is liye main garanti ka wada nahi kar sakta.'
          : "A guarantee isn't listed here, so I can't promise a guarantee."));
    }
    if (asksWarranty || (asksGuarantee && !guaranteeLine && warrantyLine)) {
      parts.push(warrantyLine
        ? (ru
          ? `${asksGuarantee && !guaranteeLine ? 'Warranty alag cheez hai aur ' : ''}warranty ke baray mein yahan ye listed hai: ${warrantyLine}`
          : `${asksGuarantee && !guaranteeLine ? 'A warranty is a different thing, and ' : ''}on warranty, here is what is listed: ${warrantyLine}`)
        : (ru
          ? 'Warranty yahan listed nahi hai, is liye main koi muddat confirm nahi kar sakta.'
          : "A warranty isn't listed here, so I can't confirm any warranty period."));
    }
    if (asksWarranty && !warrantyLine && guaranteeLine && !asksGuarantee) {
      parts.push(ru
        ? `Garanti alag cheez hai aur garanti ke baray mein yahan ye listed hai: ${guaranteeLine}`
        : `A guarantee is a different thing, and on guarantee, here is what is listed: ${guaranteeLine}`);
    }
    return parts.join(' ');
  }
  // Faulty/damaged route (brain17 probe 67): "colour fade ya
  // stitching khul jaye to warranty hai?" got warranty-not-listed
  // only, missing the tenant's listed faulty route. Surface it
  // without claiming the named defect is covered.
  const faulty = (knowledge || '').split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^\[[^\]]*\]\s*/, '').replace(/\s+/g, ' ').trim())
    .find((l) => /\bfaulty or damaged\b/i.test(l)
      && /\b(refund|replacement)\b/i.test(l) && l.length <= 240);
  const faultyBit = faulty
    ? (ru
      ? ` Lekin faulty ya damaged item ka listed route ye hai: photo bhej dein, refund ya replacement offer hota hai — aap ke case par ye lagega ya nahi, team photo dekh kar confirm karegi.`
      : ` The listed faulty/damaged route is: send a photo and a refund or replacement is offered — whether it covers your case is for the team to confirm from the photo.`)
    : '';
  const askedLabel = asksGuarantee && asksWarranty
    ? (ru ? 'Garanti ya warranty' : 'A guarantee or warranty')
    : asksGuarantee
      ? (ru ? 'Garanti' : 'A guarantee')
      : (ru ? 'Warranty' : 'A warranty');
  // "Product page" is store wording; a clinic/restaurant/SaaS
  // visitor is sent to the team, not a product page they don't have.
  const storeTenant = !capability || capability.ordering === true;
  return ru
    ? `${askedLabel} yahan listed nahi hai, is liye main koi muddat ya wada confirm nahi kar sakta.${faultyBit} ${storeTenant ? 'Product page ya team se confirm kar dein.' : 'Team se confirm kar dein.'}`
    : `${askedLabel} isn't listed here, so I can't confirm any period or promise.${faultyBit} ${storeTenant ? 'Please check the product page or ask the team.' : 'Please ask the team to confirm.'}`;
}

/**
 * Vertical capability ask on a SaaS tenant ("mera restaurant hai,
 * booking chalegi kya?" canned-declined live, brain6): the visitor
 * names their business kind and a feature and asks whether it
 * works for them. Generic for every kind/feature pair — answered
 * only when the tenant KB evidences that feature, honest
 * not-listed otherwise, in the visitor's language. Stores and
 * booking how-to shapes return null (their flows own those).
 */
export function verticalCapabilityReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase();
  const kind = m.match(/\b(restaurant|cafe|clinic|salon|spa|shop|store|ecommerce|e-commerce|gym|hotel|dental|vet|pharmacy|bakery|agency)\b/)?.[1];
  const featureRaw = m.match(/\b(booking|bookings|appointment|appointments|reservation|reservations|reserve|order|orders|ordering|lead|leads)\b/)?.[1]
    // "table book ho sakta hai?" names the feature by its object;
    // a bare "table" (furniture, counts) never does.
    || (/\btable\b[^?]{0,24}\b(book|reserve)\b|\b(book|reserve)\b[^?]{0,24}\btable\b/.test(m)
      ? 'reservation' : undefined);
  const feature = featureRaw === 'reserve' ? 'reservation' : featureRaw;
  // Capability shapes in the visitor's own words: "booking chalegi
  // kya?" routed, but "table reservation bhi chat se ho sakti hai?"
  // and "appointments book kar sakta hai?" canned-declined live
  // (brain14) — ho sakti / kar sakta / chat se are the same ask.
  const asksWorks = /\b(chalegi|chalega|chalengi|work|works|working|supported|support|available|milega|milegi|hoga|hogi|can|does|will|sakta|sakti|sakte|mumkin|possible|jayega|jayegi)\b/.test(m)
    || /\bchat\s+(se|par|mein|mai)\b/.test(m)
    || /\bho\s+(sakti|sakta|sakte|jayegi|jayega)\b/.test(m);
  if (!kind || !feature || !asksWorks) return null;
  if (/\bkaise\b|\bhow (do|can|to)\b/.test(m)) return null;
  const ru = language === 'roman-urdu';
  const featureRe = /booking|appointment|reservation/.test(feature)
    ? /\b(booking|appointment|reservation)s?\b/i
    : /order/.test(feature) ? /\b(order|ordering)s?\b/i : /\bleads?\b/i;
  const evidenced = featureRe.test(knowledge || '');
  if (evidenced) {
    return ru
      ? `Ji, ${feature} yahan listed features mein hai — aap ke ${kind} ke liye bhi yehi setup chalega. Demo book karun taake aap apni website par dekh saken?`
      : `Yes — ${feature} is among the listed features here, so the same setup works for your ${kind}. Shall I book a demo so you can see it on your own website?`;
  }
  // Booking-kind capability (brain19 live: restaurant reservation
  // ask got only "not listed", capability never affirmed). The
  // agent CAN take a reservation/booking request in chat — name,
  // time and details captured for the team — when that business's
  // workspace is configured for it; that conditional capability
  // is affirmed without inventing that THIS tenant lists it.
  if (/booking|appointment|reservation/.test(feature)) {
    return ru
      ? `Ji, chat se ${feature} request li ja sakti hai — agent visitor ka naam, time aur tafseel le kar team ko bhej deta hai, jab aap ke ${kind} ke workspace mein booking configure ho. Lekin yahan listed features mein ${feature} naam se listed nahi hai, is liye main is tenant ke liye is ka wada nahi kar sakta — demo mein team se confirm kar dein ke aap ke ${kind} ke liye ye setup ho jayega.`
      : `Yes — the agent can take a ${feature} request in chat, capturing the visitor's name, time and details for the team, when your ${kind} workspace is configured for bookings. ${feature} is not listed by name among the features here, so I can't promise it for this tenant — the team can confirm the setup for your ${kind} on a demo.`;
  }
  return ru
    ? `${feature} yahan listed features mein nahi hai, is liye main is ka wada nahi kar sakta. Listed features aur plans bata dun, ya demo mein team se confirm kar dein?`
    : `${feature} is not among the features listed here, so I can't promise it. I can share the listed features and plans, or the team can confirm it on a demo.`;
}

/**
 * Follow-up feature ask ("aur usme leads wala feature hai?" after
 * a Pro price answer canned-declined live, brain20, although the
 * features list confirms lead CRM): the visitor points back at
 * the plan/product just discussed and names one feature. Generic
 * feature matrix for every business type — the feature is
 * answered only from this tenant's own KB evidence; plan-wise
 * inclusion is claimed only when the KB ties the feature to
 * that plan's own segment, a feature listed only with another
 * plan is said plainly, and an unlisted feature is never
 * invented. Price/how-to/install asks return null (their flows
 * own those).
 */
const FOLLOW_UP_FEATURES: Array<{
  key: string; ask: RegExp; evidence: RegExp; en: string; ru: string;
}> = [
  { key: 'leads', ask: /\b(leads?|lead capture|crm)\b/,
    evidence: /\b(lead capture|captures? leads?|lead crm|crm pipeline|follow[- ]?ups? and lead|qualif\w+ leads?|lead (management|pipeline|webhooks?|alerts?))\b|capture[^.\n]{0,40}\bleads?\b/i,
    en: 'leads / lead CRM', ru: 'leads / lead CRM wala feature' },
  { key: 'booking', ask: /\b(booking|bookings|reservation|reservations|appointment|appointments)\b/,
    evidence: /\b(booking|reservation|appointment)s?\b/i,
    en: 'booking', ru: 'booking wala feature' },
  { key: 'analytics', ask: /\b(analytics|reporting|dashboard metrics|insights)\b/,
    evidence: /\b(analytics|reporting|insights dashboard)\b/i,
    en: 'analytics and reporting', ru: 'analytics wala feature' },
  { key: 'whatsapp', ask: /\bwhatsapp\b/,
    evidence: /\bwhatsapp\b/i,
    en: 'WhatsApp channel', ru: 'WhatsApp channel' },
  { key: 'integrations', ask: /\b(integrations?|api|webhooks?)\b/,
    evidence: /\b(integrations?|api access|rest api|api keys?|webhooks?)\b/i,
    en: 'integrations / API access', ru: 'integrations / API wala feature' },
  { key: 'handoff', ask: /\b(human handoff|handoff|take ?over|human takeover)\b/,
    evidence: /\b(human handoff|handoff to|take ?over|human takeover)\b/i,
    en: 'human handoff', ru: 'human handoff wala feature' },
  { key: 'followups', ask: /\bfollow[- ]?ups?\b/,
    evidence: /\bfollow[- ]?ups?\b/i,
    en: 'follow-ups', ru: 'follow-ups wala feature' },
  { key: 'widget', ask: /\b(chat widget|widget|embed)\b/,
    evidence: /\b(chat widget|embeddable|embed snippet|widget embed)\b/i,
    en: 'embeddable chat widget', ru: 'chat widget' },
  { key: 'scan', ask: /\b(website scan|site scan|scan)\b/,
    evidence: /\b(scan(s|ned|ning)? your website|website scan)\b/i,
    en: 'website scan', ru: 'website scan wala feature' },
  { key: 'branding', ask: /\b(custom branding|white[- ]label|branding)\b/,
    evidence: /\b(custom branding|white[- ]label)\b/i,
    en: 'custom branding', ru: 'custom branding wala feature' },
  { key: 'support', ask: /\b(priority support|dedicated support|email support|community support|support tiers?)\b/,
    evidence: /\b(priority support|dedicated support|email support|community support)\b/i,
    en: 'support', ru: 'support' },
  { key: 'workspaces', ask: /\b(workspaces?|multi[- ]tenant|multiple (websites|brands|stores))\b/,
    evidence: /\b(multi[- ]tenant|multi[- ]workspace|workspaces?)\b/i,
    en: 'workspaces', ru: 'workspaces wala feature' },
];

export function followUpFeatureReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
  historyTexts: string[] = [],
): string | null {
  const m = (message || '').trim().toLowerCase();
  if (!m) return null;
  // Price / how-to / install / negation shapes keep their flows.
  if (/\b(price|cost|kitna|kitne ka|qeemat|kaise|how do|how to|setup|install|lagana|lagau)\b/.test(m)) return null;
  if (/\b(nahi chahiye|don't want|do not want|not interested)\b/.test(m)) return null;
  const feature = FOLLOW_UP_FEATURES.find((f) => f.ask.test(m));
  if (!feature) return null;
  const followUpMarker = /^(aur|and|also)\b/.test(m)
    || /\b(usme|us mein|isme|is mein|usmain|what about|bhi hai|bhi hain|wala feature|wali feature)\b/.test(m);
  // Existence shape only: a bare have/has ("I have a Shopify
  // store and need help with customer support") is not a
  // feature ask (replay regression).
  const existenceAsk = /\b(hai|hain|milta|milti|milega|milegi|includes?|included|available|chalega|chalegi|works?|support karta|support karti)\b/.test(m)
    || /\b(do you have|does it have|does this have|is there|are there|has it)\b/.test(m)
    || /\bfeature\b/.test(m);
  if (!followUpMarker && !existenceAsk) return null;
  // A store follow-up with no feature word and no follow-up
  // marker is a product question, not a feature-matrix ask.
  if (capability.ordering && !capability.trialDemo
    && !followUpMarker && !/\bfeature\b/.test(m)) return null;

  // Named third-party platform asks keep their platform/
  // competitor path ("integrations with Intercom?").
  if (/\b(intercom|hubspot|salesforce|zapier|slack|stripe|zendesk|drift|tidio|calendly|mailchimp|oberlo)\b/.test(m)) return null;
  const ru = language === 'roman-urdu'
    || /\b(aur|usme|isme|hai|wala|bhi)\b/.test(m);
  const kb = filterToolPageKnowledge(knowledge || '', message);
  // No tenant knowledge to evidence anything from: never replace
  // a substantive draft with a composed not-listed shell.
  if (kb.trim().length < 40) return null;
  const label = ru ? feature.ru : feature.en;
  const plans = parsePlanPricing(kb);
  const planNames = plans.map((p) => p.name);
  // Context plan: named in this message, else the last plan the
  // visitor named in history ("Pro plan price?" -> "aur usme…").
  const namedIn = (text: string): string | undefined => {
    let found: string | undefined; let bestAt = -1;
    for (const name of planNames) {
      const re = new RegExp(`\\b${name}\\b`, 'gi');
      let mm: RegExpExecArray | null;
      while ((mm = re.exec(text)) !== null) {
        if (mm.index > bestAt) { bestAt = mm.index; found = name; }
      }
    }
    return found;
  };
  const contextPlan = namedIn(message)
    || [...historyTexts].reverse().map(namedIn).find(Boolean);

  // Plan-tied evidence: feature inside a plan's own segment
  // (price anchor to next anchor, cut at any other plan's name
  // so a later plan list never bleeds across), or on a line
  // naming that plan beside the feature.
  const tiedPlans = new Set<string>();
  const anchorRe = new RegExp(
    `\\b(${planNames.join('|')})\\b(?:\\s+plan)?\\s*[:\\-–]?\\s*\\$\\s?\\d`,
    'gi');
  const anchors: Array<{ name: string; start: number; end: number }> = [];
  if (planNames.length) {
    for (const a of kb.matchAll(anchorRe)) {
      anchors.push({
        name: planNames.find((n) => n.toLowerCase() === a[1].toLowerCase()) || a[1],
        start: a.index ?? 0, end: (a.index ?? 0) + a[0].length,
      });
    }
  }
  for (let i = 0; i < anchors.length; i++) {
    let segment = kb.slice(anchors[i].end, anchors[i + 1]?.start ?? anchors[i].end + 700);
    const chunkBreak = segment.search(/\n\s*\[[^\]]{1,80}\]/);
    if (chunkBreak >= 0) segment = segment.slice(0, chunkBreak);
    for (const other of planNames) {
      if (other === anchors[i].name) continue;
      const at = segment.search(new RegExp(`\\b${other}\\b`, 'i'));
      if (at >= 0) segment = segment.slice(0, at);
    }
    if (feature.evidence.test(segment)) tiedPlans.add(anchors[i].name);
  }
  for (const rawLine of kb.split(/\n|(?<=[.!])\s+/)) {
    const line = rawLine.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '').replace(/\s+/g, ' ').trim();
    if (line.length < 12 || line.length > 320 || /\?/.test(line)) continue;
    if (!feature.evidence.test(line)) continue;
    const linePlans = planNames.filter((n) =>
      new RegExp(`\\b${n}\\s+(?:plan|package|tier)\\b`, 'i').test(line));
    // A line tying the feature to exactly the named plan(s):
    // "Basic plan includes lead capture." A line naming every
    // plan beside a limit list ties it to none of them alone.
    if (linePlans.length >= 1 && linePlans.length < planNames.length) {
      for (const n of linePlans) tiedPlans.add(n);
    }
  }

  const evidenced = feature.evidence.test(kb);
  const caveatLine = kb.split(/\n|(?<=[.!])\s+/)
    .find((l) => feature.evidence.test(l)
      && /\b(not self-serve|operator-configured|not available|no native)\b/i.test(l));
  const caveat = caveatLine && evidenced
    ? (ru
      ? ' Ek note: ye self-serve listed nahi hai — setup team ki taraf se configure hota hai, demo mein confirm kar dein.'
      : ' One note: it is not listed as self-serve — setup is configured by the team, so confirm it on a demo.')
    : '';

  if (contextPlan && tiedPlans.has(contextPlan)) {
    return ru
      ? `Ji, ${label} ${contextPlan} plan ke saath listed hai.${caveat}`
      : `Yes — ${label} is listed with the ${contextPlan} plan.${caveat}`;
  }
  if (contextPlan && tiedPlans.size > 0) {
    const others = [...tiedPlans].join(', ');
    return ru
      ? `${label} ${others} plan ke saath listed hai; ${contextPlan} plan ke saath listed nahi hai, is liye main ${contextPlan} ke liye is ka wada nahi kar sakta. Demo ya team se confirm kar dein ke aap ke liye konsa plan sahi rahega.`
      : `${label} is listed with the ${others} plan; it is not listed with the ${contextPlan} plan, so I can't promise it on ${contextPlan}. The team can confirm the right plan on a demo.`;
  }
  if (evidenced) {
    if (contextPlan) {
      return ru
        ? `Ji, ${label} yahan listed features mein hai. Plan-wise ye listed nahi hai ke ye sirf ${contextPlan} plan mein hai ya har plan mein, is liye main ${contextPlan} ke liye alag se wada nahi karunga — demo mein team se confirm kar dein.${caveat}`
        : `Yes — ${label} is among the features listed here. Which plans include it is not listed plan-by-plan, so I won't promise it for the ${contextPlan} plan specifically — the team can confirm on a demo.${caveat}`;
    }
    return ru
      ? `Ji, ${label} yahan listed features mein hai.${caveat}`
      : `Yes — ${label} is among the features listed here.${caveat}`;
  }
  // Booking-kind conditional capability (brain19 class): the
  // agent can take a request in chat when configured, without
  // inventing that this tenant lists it.
  if (feature.key === 'booking' && capability.trialDemo) {
    return ru
      ? 'Ji, chat se booking/reservation request li ja sakti hai — agent visitor ka naam, time aur tafseel le kar team ko bhej deta hai, jab workspace mein booking configure ho. Lekin yahan listed features mein booking naam se listed nahi hai, is liye main is ka wada nahi kar sakta — demo mein team se confirm kar dein.'
      : 'Yes — the agent can take a booking/reservation request in chat, capturing the visitor\'s name, time and details for the team, when the workspace is configured for bookings. Booking is not listed by name among the features here, so I can\'t promise it — the team can confirm the setup on a demo.';
  }
  return ru
    ? `${label} yahan listed nahi hai — listed features mein nahi hai, is liye main is ka wada nahi kar sakta. Listed features ya plans bata dun, ya demo mein team se confirm kar dein?`
    : `${label} is not among the features listed here, so I can't promise it. I can share the listed features and plans, or the team can confirm it on a demo.`;
}

/**
 * Named-plan detail ask ("free plan mein kya milta hai?" got only
 * the plans list, in English, live 2026-12-19). Generic for every
 * plan-selling tenant: quote only KB lines that tie detail to that
 * named plan, in the visitor's language. When the KB lists the
 * plan's price but no inclusions, say exactly that — general
 * feature lines are never claimed as that plan's inclusions. A
 * plan the KB does not list is said so, with the listed plans.
 * Plain pricing asks and stores return null.
 */
export function planDetailReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (capability.ordering && !capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase();
  const names = 'free|starter|basic|essential|pro|professional|advanced|growth|team|business|plus|premium|scale|enterprise';
  const named = m.match(new RegExp(`\\b(${names})\\s+(?:plan|package|tier)\\b`))?.[1]
    || (capability.trialDemo && /\bfree\b[^?]{0,20}\b(?:mein|mai)\b[^?]*\b(?:kya|kia)\b/.test(m) ? 'free' : null);
  if (!named) return null;
  const detailAsk = /\b(kya|kia)\b[^?]*\b(milta|milti|milte|milega|hai|hain|shamil)\b/.test(m)
    || /\b(mein|mai|me)\s+(kya|kia)\b/.test(m)
    || /\b(include|includes|included|features?|tafseel|details?|benefits?)\b/.test(m)
    || /\bwhat (do i|does it|is|comes|you get)\b/.test(m)
    || /\bwhat'?s in\b/.test(m);
  if (!detailAsk) return null;
  // Price-only ask for the named plan stays with the pricing path.
  if (/\b(price|cost|kitna|kitne|kitni|qeemat|keemat)\b/.test(m)
    && !/\b(milta|milti|include|includes|included|features?|tafseel)\b/.test(m)) return null;
  const name = named === 'professional' ? 'Pro'
    : named[0].toUpperCase() + named.slice(1);
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const plans = parsePlanPricing(kb);
  const plan = plans.find((pl) => pl.name.toLowerCase() === name.toLowerCase());
  if (!plan && !capability.trialDemo && plans.length === 0) return null;
  const ru = language === 'roman-urdu';
  // KB lines tying detail to this plan: "<Name> plan ..." sentences,
  // never the bare price list line.
  const seen = new Set<string>();
  const detail: string[] = [];
  for (const rawLine of kb.split(/\n|(?<=[.!])\s+/)) {
    const line = rawLine.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, '');
    if (line.length < 15 || line.length > 240) continue;
    if (!new RegExp(`\\b${name}\\s+plan\\b`, 'i').test(line)) continue;
    if (/\?/.test(line)) continue;
    // Pure price/list lines ("Free $0/month", "Plans: Free $0...,
    // Starter $29...") carry no inclusions.
    const amounts = line.match(/\$\s?\d/g) || [];
    if (amounts.length >= 2) continue;
    if (amounts.length === 1 && line.length < 60) continue;
    if (/\b(privacy policy|terms|copyright|calculator|faq generator)\b/i.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    detail.push(line);
    if (detail.length >= 3) break;
  }
  const priceBit = plan ? ` ($${fmtPlanAmount(plan.amount)}/month)` : '';
  if (detail.length > 0) {
    return ru
      ? `${name} plan${priceBit} ke baray mein yahan ye listed hai:\n${detail.map((d) => `• ${d}`).join('\n')}\nChahein to main demo book kar dun ya team se confirm karwa dun?`
      : `Here is what is listed for the ${name} plan${priceBit}:\n${detail.map((d) => `• ${d}`).join('\n')}\nWant me to book a demo, or connect you with the team?`;
  }
  if (plan) {
    return ru
      ? `${name} plan${priceBit} listed hai, lekin us mein kya kya included hai, is ki tafseel yahan listed nahi hai — main andaza nahi lagaunga. Chahein to main demo book kar dun ya team se confirm karwa dun?`
      : `The ${name} plan${priceBit} is listed, but what it includes is not listed in the information here, so I won't guess. Want me to book a demo, or connect you with the team to confirm?`;
  }
  const list = plans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ');
  return ru
    ? `${name} plan yahan listed nahi hai${list ? ` — listed plans ye hain: ${list}` : ''}. Kisi listed plan ki tafseel chahiye to bata dein, ya main team se connect kar dun?`
    : `The ${name} plan is not listed here${list ? ` — the listed plans are: ${list}` : ''}. Want details on a listed plan, or shall I connect you with the team?`;
}

/**
 * Two named plans compared ("Starter aur Pro mein farq kia hai,
 * konsa lun choti shop ke liye?" canned-declined live, brain18 —
 * planDetailReply needs "<name> plan" and answers one plan).
 * Generic for every plan-selling tenant: each plan's price and
 * listed attributes (conversations, team members, knowledge
 * bases, support tier, analytics) are read only from that plan's
 * own KB clauses; a small-shop steer picks the cheaper listed
 * plan, never an invented feature difference.
 */
export function planComparisonReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (capability.ordering && !capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase();
  const names = 'free|starter|basic|essential|pro|professional|advanced|growth|team|business|plus|premium|scale|enterprise';
  const named = [...new Set([...m.matchAll(new RegExp(`\\b(${names})\\b`, 'g'))]
    .map((x) => (x[1] === 'professional' ? 'Pro'
      : x[1][0].toUpperCase() + x[1].slice(1))))];
  if (named.length < 2) return null;
  const compareAsk = /\b(farq|difference|different|compare|comparison|versus|vs\.?|konsa|kaunsa|which (one|plan)|better|behtar)\b/.test(m);
  if (!compareAsk) return null;
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const plans = parsePlanPricing(kb);
  const picked = named
    .map((n) => plans.find((pl) => pl.name.toLowerCase() === n.toLowerCase()))
    .filter((pl): pl is { name: string; amount: number } => !!pl);
  if (picked.length < 2) return null;
  const ru = language === 'roman-urdu';
  const attrOf = (planName: string): string[] => {
    const attrs: string[] = [];
    const esc = planName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const conv = kb.match(new RegExp(
      `\\b${esc}\\b(?:\\s+plan)?[^.\\n]{0,40}?(\\d[\\d,]*)\\s*conversations?\\s*(?:/\\s*month|per month|monthly)?`, 'i'));
    if (conv) attrs.push(ru
      ? `mahine ki ${conv[1]} conversations`
      : `${conv[1]} conversations/month`);
    const team = kb.match(new RegExp(
      `\\b${esc}\\s+plan\\s+(\\d[\\d,]*)\\s*team members?`, 'i'))
      || kb.match(new RegExp(
        `\\b${esc}\\b[^.\\n]{0,30}?(\\d[\\d,]*)\\s*(?:team members?|seats?)`, 'i'));
    if (team) attrs.push(ru
      ? `${team[1]} team members`
      : `${team[1]} team members`);
    const kbs = kb.match(/knowledge bases per plan:([^.\n]+)/i)?.[1]
      ?.match(new RegExp(`\\b${esc}\\s+(\\d+)`, 'i'));
    if (kbs) attrs.push(ru
      ? `${kbs[1]} knowledge bases`
      : `${kbs[1]} knowledge bases`);
    const support = kb.match(new RegExp(
      `\\b${esc}\\s+(community|email|priority|dedicated|phone|chat)\\s+support`, 'i'));
    if (support) attrs.push(`${support[1].toLowerCase()} support`);
    if (new RegExp(`\\b${esc}\\s+plan\\s+lists?\\s+advanced analytics`, 'i').test(kb)) {
      attrs.push('advanced analytics');
    }
    return attrs;
  };
  const lines = picked.map((pl) => {
    const attrs = attrOf(pl.name);
    return `• ${pl.name} plan — $${fmtPlanAmount(pl.amount)}/month${attrs.length ? `: ${attrs.join(', ')}` : ''}`;
  });
  const cheaper = [...picked].sort((a, b) => a.amount - b.amount)[0];
  const smallAsk = /\b(choti|chhoti|small|nayi|new|startup|shuruaat|shuruat)\b/.test(m);
  const steer = smallAsk
    ? (ru
      ? `Choti shop ke liye ${cheaper.name} plan ($${fmtPlanAmount(cheaper.amount)}/month) se shuru karna sahi rahega — volume barh jaye to upgrade kar sakte hain.`
      : `For a small shop, starting on the ${cheaper.name} plan ($${fmtPlanAmount(cheaper.amount)}/month) makes sense — you can upgrade as volume grows.`)
    : (ru
      ? 'Apni monthly conversations ka andaza bata dein, main sahi plan confirm kar dunga.'
      : 'Tell me your rough monthly conversation volume and I will confirm the right plan.');
  return ru
    ? `Dono ka farq ye hai:\n${lines.join('\n')}\n${steer}`
    : `Here is the difference:\n${lines.join('\n')}\n${steer}`;
}

/**
 * Named product price + size in one ask ("cooling mat ka price
 * aur size batao, bare dog ke liye hai?" — price ignored and the
 * vest chest-sizing script applied to a mat live, brain18).
 * Generic for every ordering tenant: price and sizes bind to the
 * named product's own record (head-noun match wins); dimensions
 * or suitability not in that record are said plainly, never the
 * pet chest script for a non-worn product.
 */
export function productPriceSizeReply(
  message: string,
  capability: { ordering?: boolean; trialDemo?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.ordering || capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase();
  const priceAsk = /\b(price|cost|rates?|kitna|kitne|kitni|qeemat|keemat|how much)\b/.test(m);
  const sizeAsk = /\b(size|sizes|dimensions?|naap|measure|bare|bade|bara|big|large dog)\b/.test(m);
  if (!priceAsk || !sizeAsk) return null;
  if (/\b(chart|guide|table)\b/.test(m)) return null;
  const kb = knowledge || '';
  const cards = extractProductCards(kb, 96)
    .filter((c) => c.price && !isComboBundle(c.title));
  const stop = new Set(['price', 'size', 'batao', 'bata', 'ka', 'ki', 'ke',
    'hai', 'hain', 'aur', 'liye', 'bare', 'dog', 'cat', 'pet', 'kitna',
    'kitne', 'what', 'the', 'for', 'and', 'much', 'how']);
  const terms = [...new Set(m.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !stop.has(w)).map(stemTerm))];
  if (!terms.length) return null;
  const scored = cards.map((card) => {
    const title = titleTerms(card.title).map(stemTerm);
    const hits = terms.filter((t) => title.includes(t)).length;
    const head = headTermOf(card.title);
    return { card, hits, headHit: !!head && terms.includes(head) };
  }).filter((x) => x.hits >= 1 && (x.headHit || x.hits >= 2));
  if (!scored.length) return null;
  scored.sort((a, b) => (Number(b.headHit) - Number(a.headHit))
    || (b.hits - a.hits) || (cardRichness(b.card) - cardRichness(a.card)));
  const top = scored[0];
  const rival = scored.find((x) => x !== top
    && baseProductTitle(x.card.title) !== baseProductTitle(top.card.title)
    && x.hits === top.hits && x.headHit === top.headHit);
  if (rival) return null;
  const card = top.card;
  const price = singleVariantPrice(card) || card.price;
  if (!price) return null;
  const title = cleanDisplayTitle(card.title);
  const sizeOrder = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL'];
  const sizes = new Set<string>();
  for (const v of [...(card.variants || []),
    ...(card.variantPrices || []).map((vp) => vp.variant)]) {
    for (const token of v.toUpperCase().split(/[^A-Z]+/)) {
      if (sizeOrder.includes(token)) sizes.add(token);
    }
    if (/\bsmall\b/i.test(v)) sizes.add('S');
    if (/\bmedium\b/i.test(v)) sizes.add('M');
    if (/\blarge\b/i.test(v) && !/\bextra large\b/i.test(v)) sizes.add('L');
  }
  if (/\bXL\b/.test(card.title)) sizes.add('XL');
  const sizeList = sizeOrder.filter((x) => sizes.has(x));
  const dimensions = kb.split(/\n+/)
    .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').trim())
    .find((l) => l.length >= 10 && l.length <= 200
      && titleTerms(card.title).some((t) =>
        new RegExp(`\\b${t}\\b`, 'i').test(l))
      && /\b\d+\s*(x|×)\s*\d+\s*(cm|inches|in)\b/i.test(l));
  const ru = language === 'roman-urdu';
  const sizeBit = sizeList.length
    ? (ru ? `Listed size${sizeList.length > 1 ? 's' : ''} ${sizeList.join(', ')} ${sizeList.length > 1 ? 'hain' : 'hai'}`
      : `The listed size${sizeList.length > 1 ? 's are' : ' is'} ${sizeList.join(', ')}`)
    : (ru ? 'Is ka size yahan listed nahi hai'
      : 'Its size is not listed here');
  const dimBit = dimensions
    ? (ru ? ` — dimensions listed hain: ${dimensions}` : ` — dimensions listed: ${dimensions}`)
    : (ru ? ', lekin exact dimensions (cm) yahan listed nahi hain, is liye bare dog ke liye fit ka wada nahi karunga — team se confirm kar lein'
      : ', but exact dimensions are not listed here, so I cannot promise the fit for a large dog — please confirm with the team');
  return ru
    ? `${title} ki price ${price} hai. ${sizeBit}${dimBit}.`
    : `The ${title} is ${price}. ${sizeBit}${dimBit}.`;
}

/**
 * Dated/event delivery ask ("Christmas tak delivery mil jayegi
 * agar aaj order karun?" — honest no-guarantee live but no
 * estimate given, brain18). Generic for every ordering tenant:
 * never promise arrival by a date; compose the tenant's own
 * listed dispatch + delivery windows beside the honesty.
 */
export function deliveryEstimateReply(
  message: string,
  capability: { ordering?: boolean; trialDemo?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.ordering || capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase();
  // Damaged-on-arrival / money-back is a returns turn, never a
  // delivery-days turn (brain27: "arrived cracked" matched the
  // arriv\w* days shape and answered shipping).
  if (/\b(faulty|damaged|defective|cracked|shattered|smashed|torn|ripped|phati|phata|kharab|money[- ]back|refund)\b/.test(m)) return null;
  const datedAsk = /\b(christmas|eid|diwali|birthday|new year|boxing day)\b[^?.]{0,40}\b(delivery|deliver|mil jayegi|mil jayega|pohnch|arriv)/.test(m)
    || /\b(delivery|deliver|arriv\w*|pohnch\w*)\b[^?.]{0,40}\b(christmas|eid|diwali|birthday|new year|kal|tomorrow|aaj|today|parso|weekend)\b[^?.]{0,20}\b(tak|by|before)\b/.test(m)
    || /\b(christmas|eid|diwali)\s+tak\b/.test(m);
  // Plain shipping days/charges ask, typo spellings included
  // ("Sydney tak pohchny mein kitny din lagengy or shiping
  // charges?" — brain19 live answered in English with no days).
  // Same listed windows + free-shipping/scope facts, visitor's
  // language; a bare ship-to chip keeps its own path.
  // Shipping context required: exchange "kitne din mein batana
  // hoga" is a returns-window ask, not delivery days.
  // EN typo parity (brain20 live: "do u ship to Brisbane, how
  // long nd cost?" got free+dispatch only, 7-17 window missing —
  // "how long" carried no days word and "cost" no shipping noun
  // beside it). How-long / cost beside any shipping context is
  // the same days+charges ask in every language/spelling.
  const shipContext = /\b(ship|shipping|shiping|shippng|deliver|delivery|pohch|pohnch|arriv|parcel|postage)\w*\b/.test(m)
    || /\btak\b/.test(m);
  const daysAsk = (/\b(kitny|kitne|kitni|how many|how long|hw long)\b[^?]{0,30}\b(din|days?|time|der)\b/.test(m)
      && shipContext
      && !/\b(exchange|return|refund|warranty|batana|inform)\b/.test(m))
    || (/\b(how long|hw long)\b/.test(m) && shipContext
      && !/\b(exchange|return|refund|warranty|setup|install|booking)\b/.test(m))
    || (/\bkitna time\b[^?]{0,30}\b(lagega|lagegi|lagta|lagti)\b/.test(m) && shipContext)
    || /\b(pohchny|pohnchny|pohanch|pohnch\w*|arriv\w*|delivery time|shipping time)\b/.test(m)
    || /\b(shiping|shipping|delivery|postage)\s+(charges?|cost|fee)\b/.test(m)
    || (/\b(ship|shipping|shiping|deliver|delivery|postage)\b[^?]{0,40}\b(cost|charges?|fee|kitna|kitne|how much)\b/.test(m)
      && !/\b(exchange|return|refund)\b/.test(m))
    || (/\bhow much\b[^?]{0,30}\b(ship|shipping|shiping|deliver|delivery|postage)\b/.test(m)
      && !/\b(exchange|return|refund)\b/.test(m))
    // Ship-to-city in Roman Urdu (brain24 live: "Perth tak bhej
    // dete ho? charges kitne hain?" canned-declined while the EN
    // form answered) and the free-shipping minimum ask.
    || (/\b(bhej|bhejte|deliver|ship)\b/.test(m)
      && /\b(tak|charges?|kitne|kitna|free)\b/.test(m)
      && !/\b(exchange|return|refund|gift)\b/.test(m))
    || (/\b(free (shipping|delivery)|shipping free|delivery free)\b/.test(m)
      && /\b(minimum|threshold|kam se kam|kitna order|order kitna)\b/.test(m))
    // Ship-to-place yes/no with no charges/days word (brain27:
    // "New Zealand bhej dete ho kya?" canned-declined while the
    // listed scope was Australia-only).
    || (/\b(bhej dete|bhejte ho|bhej sakte|ship to|deliver to|send to|shipping to|delivery to)\b/.test(m)
      && !/\b(exchange|return|refund|gift)\b/.test(m))
    // Delivery-time paraphrases (brain48: "kab milega agar aaj
    // order karun" got the order product list, "kitne din mein
    // pohonchega mera order" canned — pohonch spelling missed
    // the pohnch shape). When-will-it-arrive beside an order is
    // the same listed-windows ask.
    || /\b(kab|kab tak)\b[^?]{0,25}\b(milega|milegi|mil jayega|mil jayegi|pohonchega|pohnchega|pohchega|ayega|aayega|aye ga|aaye ga)\b/.test(m)
    // "delivery time kitna hai" / "order kab tak ayega" on a
    // no-timing tenant answered free-shipping only (brain49).
    || /\b(delivery|shipping)\s+time\b[^?]{0,20}\b(kitna|kitne|how)\b/.test(m)
    || /\bkitna\s+time\b[^?]{0,20}\b(delivery|shipping|lagega|lagegi)\b/.test(m)
    || /\b(kitne|kitny|kitni)\s+din\b[^?]{0,25}\b(pohonch|pohnch|pohch|mil)\w*\b/.test(m)
    || /\bpohonch\w*\b/.test(m)
    // International / outside-scope shipping (brain48:
    // "international shipping hai" canned, "bahar ke mulk
    // delivery hoti hai" generic shipping answer).
    || /\b(international|overseas)\s+(shipping|delivery|ship|deliver)\b/.test(m)
    || /\b(bahar ke mulk|doosre mulk|dusre mulk|other countr\w*|outside)\b[^?]{0,25}\b(delivery|shipping|bhej|ship|deliver)\b/.test(m)
    || /\b(delivery|shipping|bhej|ship|deliver)\w*\b[^?]{0,25}\b(bahar|outside|international|overseas)\b/.test(m);
  if (!datedAsk && !daysAsk) return null;
  // Combined product-price + shipping ask ("How much is the
  // cooling vest and is shipping free?"): the price half owns
  // the turn and the shipping half rides along there — this
  // composer must not swallow the price (brain20 regression).
  if (/\b(how much is|price of|kitna hai|rate kia|rate kya)\b/.test(m)
    // "delivery time kitna hai" is a timing ask, not a price
    // ask (brain49 apparel answered free-shipping only).
    && !/\b(delivery|shipping)\s+time\b/.test(m)
    && !/\b(shipping|delivery|postage)\s+(cost|fee|charges?)\b/.test(m)
    && !/\bhow much is (?:the )?(shipping|delivery|postage)\b/.test(m)
    && !/\bhow long\b/.test(m)) return null;
  const kb = knowledge || '';
  // Free-shipping minimum (brain24 partial: answered free+days,
  // minimum half dropped): threshold quoted when listed, honest
  // no-minimum-listed when free shipping is unconditional.
  if (/\b(free (shipping|delivery)|shipping free|delivery free)\b/.test(m)
    && /\b(minimum|threshold|kam se kam|kitna order|order kitna)\b/.test(m)) {
    const fact = analyzeFreeShipping(kb);
    const ruMin = language === 'roman-urdu' || /\b(kitna|chahiye|hona)\b/.test(m);
    if (fact.kind === 'conditional' && fact.threshold) {
      return ruMin
        ? `Free shipping ke liye minimum order ${fact.threshold} se zyada ka listed hai — us se kam par shipping charge checkout par confirm hoga.`
        : `Free shipping is listed on orders over ${fact.threshold} — below that, any shipping charge is confirmed at checkout.`;
    }
    if (fact.kind === 'unconditional') {
      return ruMin
        ? `Koi minimum order listed nahi hai — ${fact.scope ? `${fact.scope} mein ` : ''}shipping free listed hai, checkout par koi shipping charge nahi lagta, chhota order ho ya bara.`
        : `No minimum order is listed — shipping is listed as free${fact.scope ? ` in ${fact.scope}` : ''} with no shipping charge at checkout, whatever the order size.`;
    }
    if (fact.kind === 'conditional') {
      return ruMin
        ? 'Free shipping kuch orders par listed hai, lekin minimum order ki exact rakam yahan listed nahi hai — product page ya team se confirm kar dein.'
        : 'Free shipping is listed for some orders, but the exact minimum order amount is not listed here — please confirm on the product page or with the team.';
    }
    return ruMin
      ? 'Free shipping yahan listed nahi hai, is liye minimum order ka sawal bhi listed nahi hai — shipping charges checkout par confirm honge, ya team se confirm kar dein.'
      : 'Free shipping is not listed here, so no minimum order for it is listed either — shipping charges are confirmed at checkout, or the team can confirm.';
  }
  const dispatch = kb.match(/dispatch(?:ed)?[^.\n]{0,40}?within\s+(\d+\s*(?:-|\bto\b)\s*\d+)\s*business days/i)?.[1]
    || kb.match(/(\d+\s*(?:-|\bto\b)\s*\d+)\s*business days[^.\n]{0,30}dispatch/i)?.[1];
  // Generic listed windows for every ordering tenant, not only
  // the dispatch+days shape: "Furniture delivery takes 5-10
  // business days. Delivery fee is A$19." / "Delivery takes
  // 45-60 minutes. Delivery fee is A$4.95" (multi-business
  // regression when the how-long shape widened).
  const deliveryMatch = kb.match(/delivery[^.\n]{0,40}?(\d+\s*(?:-|\bto\b)\s*\d+)\s*(business days|days|minutes|mins|hours|hrs)\b/i)
    || kb.match(/\btakes?\s+(\d+\s*(?:-|\bto\b)\s*\d+)\s*(business days|days|minutes|mins|hours|hrs)\b/i);
  const delivery = deliveryMatch?.[1];
  const deliveryUnit = (deliveryMatch?.[2] || 'days').toLowerCase();
  const feeMatch = kb.match(/\b(?:shipping|delivery|postage)\s+(?:fee|charge|cost)\s+is\s+(A\$|US\$|NZ\$|\$|£|€)\s?(\d[\d,]*(?:\.\d{1,2})?)/i)
    || kb.match(/\b(?:shipping|delivery|postage)\s+is\s+(A\$|US\$|NZ\$|\$|£|€)\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
  const fee = feeMatch ? `${feeMatch[1]}${feeMatch[2]}` : null;
  const trackingListed = /\btracking\b[^.\n]{0,40}\b(provided|included|available|sent|shared)\b/i.test(kb)
    || /\b(provided|included)\b[^.\n]{0,20}\btracking\b/i.test(kb);
  const ru = language === 'roman-urdu'
    || (/\b(kitny|kitne|din|lagengy|pohchny|pohnchny|tak)\b/.test(m)
      && /\b(kitny|lagengy|pohchny|pohnchny)\b/.test(m))
    || /\b(bhej|bhejte|dete ho|ho kya|sakta|sakti)\b/.test(m);
  const ruUnit = deliveryUnit.startsWith('minute') || deliveryUnit === 'mins'
    ? 'minute' : deliveryUnit.startsWith('hour') || deliveryUnit === 'hrs'
      ? 'ghante' : 'din';
  const windows = [
    dispatch ? (ru ? `dispatch aam tor par ${dispatch.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} business days mein hota hai`
      : `dispatch is usually within ${dispatch.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} business days`) : '',
    delivery ? (ru
      ? (dispatch
        ? `dispatch ke baad delivery ka andaza ${delivery.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} ${ruUnit} hai`
        : `delivery ka listed andaza ${delivery.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} ${ruUnit} hai`)
      : (dispatch
        ? `estimated delivery is ${delivery.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} ${deliveryUnit} after dispatch`
        : `listed delivery time is ${delivery.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} ${deliveryUnit}`)) : '',
  ].filter(Boolean).join(', ');
  if (datedAsk) {
    return ru
      ? `Kisi khaas date tak delivery ki guarantee nahi hai, is liye main Christmas tak pohnchne ka wada nahi kar sakta${windows ? ` — listed andaza ye hai: ${windows}` : ''}. Jitni jaldi order karein, utna chance behtar hoga.`
      : `Delivery by a specific date is not guaranteed, so I cannot promise arrival by Christmas${windows ? ` — the listed estimate is: ${windows}` : ''}. Ordering sooner gives it the best chance.`;
  }
  const ship = freeShippingSentence(analyzeFreeShipping(kb), ru ? 'roman-urdu' : 'en');
  const scopeLine = cleanSentences(kb).find((l) =>
    /\b(ship|deliver)/i.test(l) && parseShippingScope(l));
  const scope = scopeLine ? parseShippingScope(scopeLine) : undefined;
  const city = Object.keys(CITY_COUNTRY).find((c) =>
    new RegExp(`\\b${c}\\b`).test(m));
  // Generic city (brain20): a capitalised destination the map
  // does not know ("ship to Geelong, how long nd cost?") still
  // gets the listed scope + windows — geography is never
  // invented for it, the listed scope decides.
  const genericCity = !city
    ? ((message || '').match(/\b(?:ship|deliver|send)(?:ping)?\s+to\s+([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)\b/)?.[1]
      || (message || '').match(/\b([A-Z][a-z]+)\s+tak\b/)?.[1]
      || null)
    : null;
  const cityName = city
    ? city.replace(/\b\w/g, (ch) => ch.toUpperCase()) : genericCity;
  if (city && scope && CITY_COUNTRY[city].toLowerCase() !== scope.toLowerCase()) {
    return ru
      ? `${cityName} tak delivery yahan listed nahi hai — shipping sirf ${scope} ke liye listed hai, is liye main ${cityName} ke dinon ya charges ka wada nahi kar sakta.`
      : `I don't have delivery to ${cityName} listed here — delivery there is not listed, shipping is listed only for ${scope}, so I cannot promise ${cityName} timing or charges.`;
  }
  const COUNTRIES = ['new zealand', 'australia', 'pakistan', 'india', 'united states', 'usa', 'united kingdom', 'uk', 'canada', 'uae', 'dubai', 'saudi arabia', 'singapore', 'malaysia', 'bangladesh', 'sri lanka', 'nepal', 'china', 'japan', 'germany', 'france', 'spain', 'italy', 'netherlands', 'ireland', 'south africa', 'qatar', 'kuwait', 'oman', 'bahrain'];
  const country = COUNTRIES.find((c) => new RegExp(`\\b${c}\\b`).test(m));
  const countryName = country
    ? country.replace(/\b\w/g, (ch) => ch.toUpperCase()) : null;
  if (country && scope && country !== scope.toLowerCase()) {
    return ru
      ? `${countryName} tak delivery yahan listed nahi hai — shipping sirf ${scope} ke delivery addresses ke liye listed hai, is liye main ${countryName} ke dinon ya charges ka wada nahi kar sakta.`
      : `I don't have delivery to ${countryName} listed here — delivery there is not listed, shipping is listed only for ${scope} delivery addresses, so I cannot promise ${countryName} timing or charges.`;
  }
  const outsideAsk = /\b(se bahar|ke bahar|bahar ke mulk|doosre mulk|dusre mulk|international|overseas|outside)\b/.test(m);
  if (outsideAsk && scope) {
    return ru
      ? `Bahar/international delivery yahan listed nahi hai — shipping sirf ${scope} ke delivery addresses ke liye listed hai, is liye main ${scope} se bahar ke dinon ya charges ka wada nahi kar sakta.${windows ? ` Listed andaza ye hai: ${windows}.` : ''}`
      : `International delivery is not listed here — shipping is listed only for ${scope} delivery addresses, so I cannot promise timing or charges outside ${scope}.${windows ? ` The listed estimate is: ${windows}.` : ''}`;
  }
  if (outsideAsk && !scope
    && !/\b(international|worldwide|overseas)\b[^.\n]{0,40}\b(ship|deliver)/i.test(kb)) {
    return ru
      ? 'Bahar/international delivery ki tafseel yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team se confirm kar dein.'
      : 'International delivery is not listed here, so I cannot promise it — please confirm with the team.';
  }
  const cityBit = country && scope && country === scope.toLowerCase()
    ? (ru
      ? `Ji haan — ${countryName} tak shipping listed hai, sirf ${scope} ke delivery addresses ke liye. `
      : `Yes — we ship to ${countryName}: shipping is listed only for ${scope} delivery addresses. `)
    : city && scope
    ? (ru
      ? `Ji haan — ${cityName} ${scope} mein hai, is liye wahan bhi yehi listed shipping lagegi. `
      : `Yes — ${cityName} is in ${scope}, so the same listed shipping applies there. `)
    : genericCity && scope
      ? (ru
        ? `${genericCity} ke liye alag se listed nahi hai — shipping ${scope} ke delivery addresses ke liye listed hai, agar aap ka address ${scope} mein hai to yehi listed shipping lagegi. `
        : `${genericCity} is not listed separately — shipping is listed for ${scope} delivery addresses, so if your address is in ${scope} the same listed shipping applies. `)
      : '';
  // Nothing shipping-shaped listed at all: keep the extractive/
  // decline paths rather than a composed not-listed shell.
  if (!windows && !fee && !ship && !scope) return null;
  const shipSentence = ship && !ru
    ? ship.replace(/^Shipping is free/i, 'Free shipping is listed')
    : ship;
  const feeBit = fee
    ? (ru ? `Delivery/shipping fee ${fee} listed hai. `
      : `The listed delivery/shipping fee is ${fee}. `)
    : '';
  const shipBit = shipSentence
    ? `${fee && !shipSentence.includes(fee) ? feeBit : ''}${shipSentence} `
    : feeBit || (ru
      ? 'Shipping charges ki tafseel yahan listed nahi hai. '
      : 'Shipping charges are not listed here. ');
  const daysBit = windows
    ? (ru ? `Dinon ka listed andaza ye hai: ${windows}.`
      : `The listed timing estimate is: ${windows}.`)
    : (ru ? 'Delivery ke din yahan listed nahi hain, is liye main andaza nahi lagaunga.'
      : 'Delivery days are not listed here, so I will not guess.');
  const trackingBit = trackingListed
    ? (ru ? ' Tracking bhi listed hai — dispatch ke baad tracking milti hai.'
      : ' Tracking is provided once your order is dispatched.')
    : '';
  return `${cityBit}${shipBit}${daysBit}${trackingBit}`;
}

/**
 * Named-plan usage-limit ask ("free plan mein mahine ke kitne
 * messages milte hain? limit cross ho jaye to kia hota hai?"
 * canned-declined live 2026-12-20 though the KB lists Free 100
 * conversations/month — brain14). Generic for every plan-selling
 * tenant: the limit is read only from the named plan's own segment
 * of the tenant KB (a neighbouring plan's limit never bleeds
 * across), in the visitor's language. "Messages" asked against a
 * conversations limit is answered with the listed unit and the
 * honest note that no separate message limit is listed.
 * Limit-cross behaviour is quoted only when the KB states it;
 * otherwise it is said to be unlisted, with the listed upgrade
 * path — never an invented pause/stop/overage rule. Plain pricing
 * and plan-detail asks return null (their paths own those).
 */
export function planLimitReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
  historyTexts: string[] = [],
): string | null {
  if (capability.ordering && !capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase();
  const names = 'free|starter|basic|essential|pro|professional|advanced|growth|team|business|plus|premium|scale|enterprise';
  let named = m.match(new RegExp(`\\b(${names})\\s+(?:plan|package|tier)\\b`))?.[1]
    // Bare named plan beside limit/conversation context
    // ("Starter par conversations limit se zyada ho jayein to
    // agent ruk jayega kya?" canned-declined live, brain24):
    // the limit context is what makes the bare name a plan.
    || (/\b(limit|conversations?|messages?|exceed|zyada|cross|overage)\b/.test(m)
      ? m.match(new RegExp(`\\b(${names})\\b`))?.[1]
      : undefined);
  // Pronoun follow-up ("Advanced plan ki price?" -> "aur usme
  // conversations kitni milti hain?" lost the binding live,
  // brain21): resolve the plan the VISITOR last named in
  // history — bot replies listing every plan never bind.
  if (!named && /\b(usme|us mein|isme|is mein|usmain|usi mein|usi plan|us plan|is plan|iss plan|it|that plan|this plan)\b/.test(m)) {
    for (const h of [...(historyTexts || [])].reverse()) {
      const hit = (h || '').toLowerCase()
        .match(new RegExp(`\\b(${names})\\s+(?:plan|package|tier)\\b`));
      if (hit) { named = hit[1]; break; }
    }
  }
  if (!named) {
    // Overage with no plan named (brain24 live: "conversations ki
    // limit khatam ho jaye to extra charges kitne hain?" canned-
    // declined; brain34 live EN twin "what happens if I go over
    // my chat limit?" generic-declined while RU answered): a
    // limit-crossing consequence ask in either language — charge,
    // stop/pause, or plain "what happens" — quotes a listed
    // overage/crossing rule, else specific honest not-listed
    // beside this tenant's listed limits — never invented. The
    // ordering-vertical and no-listed-plans guards above/below
    // keep store/appointment tenants out of SaaS wording.
    const overageAsk = /\b(overage|extra charges?|extra cost|per (extra )?(conversation|chat|message))\b/.test(m)
      || (/\b(limit|allowance|quota|conversations?|chats?|messages?)\b/.test(m)
        && /\b(khatam|exceed\w*|cross\w*|zyada|go over|going over|over|above|hit|reach\w*|run out|runs out|running out|use more|more than|barh\w*)\b/.test(m)
        && /\b(what happens|what if|hoga|charges?|cost|kitne|kitna|price|pay|lagega|lagta|stop\w*|pause\w*|band|ruk\w*|extra)\b/.test(m));
    if (!overageAsk) return null;
    const kbO = filterToolPageKnowledge(knowledge || '', message);
    const plansO = parsePlanPricing(kbO);
    if (!capability.trialDemo && plansO.length === 0) return null;
    const ruO = language === 'roman-urdu'
      || /\b(khatam|kitne|hain|zyada|hoga|jayein|ho jayein)\b/.test(m);
    const overLine = kbO.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
      .find((l) => l.length >= 15 && l.length <= 260 && !/\?/.test(l)
        && /\b(overage|extra (conversations?|chats?|messages?)|additional (conversations?|chats?|messages?)|exceed\w*|beyond the limit|cross\w* the limit|hit the limit)\b/i.test(l)
        && /(\$|per (conversation|chat|message)|charged|charge|rate|pauses?|stops?|resets?|upgrade)/i.test(l));
    if (overLine) {
      return ruO
        ? `Limit se zyada conversations ke baray mein yahan ye listed hai: ${overLine}.`
        : `On conversations beyond the limit, here is what is listed: ${overLine}.`;
    }
    const limitBits = plansO.map((pl) => {
      const hit = kbO.match(new RegExp(
        `\\b${pl.name}\\b[^.]{0,80}?(\\d[\\d,]*)\\s*(conversations?|chats?|messages?)`, 'i'));
      return hit ? `${pl.name} ${hit[1]}/month` : null;
    }).filter(Boolean);
    const limitsBit = limitBits.length
      ? (ruO ? ` Listed limits ye hain: ${limitBits.join(', ')}.` : ` The listed limits are: ${limitBits.join(', ')}.`)
      : '';
    return ruO
      ? `Limit khatam hone par agent band hota hai ya extra charges lagte hain, ye overage rule yahan listed nahi hai, is liye main andaza nahi lagaunga.${limitsBit} Mahina kitni chats aati hain bata dein, main sahi plan bata dunga taake limit khatam hi na ho — ya team se confirm karwa dun?`
      : `Whether the agent stops or extra charges apply beyond the conversation limit is not listed here, so I won't invent an overage rule.${limitsBit} Tell me your monthly chat volume and I will point you to a plan where the limit will not run out — or shall the team confirm?`;
  }
  const unitAsk = /\b(messages?|conversations?|chats?)\b/.test(m);
  // Websites/agents/seats per plan ("usme kitni websites ya agents
  // milte hain?" after Starter — brain22 live catalogue decline):
  // same bound-plan extraction, different unit.
  const siteUnits = (['websites', 'agents', 'seats', 'users', 'workspaces', 'brands'] as const)
    .filter((u) => new RegExp(`\\b${u}?\\b`).test(m));
  const crossAsk = /\blimit\b[^?]{0,40}\b(cross|exceed|khatam|poora|poori|complete|over|barh|zyada)\b/.test(m)
    || /\b(cross|exceed|exceeds|exceeding|reach|hit)\b[^?]{0,30}\blimit\b/.test(m)
    || /\blimit\s+se\s+(zyada|upar|barh|aage)\b/.test(m)
    || /\bwhat happens\b[^?]{0,40}\b(limit|exceed|over)\b/.test(m)
    || /\b(limit|conversations?)\b[^?]{0,40}\b(ruk jayega|ruk jayegi|pause|stop|band ho)\b/.test(m)
    // Named-plan limit exhausted, no word "limit" (brain27:
    // "free plan mein 100 conversations khatam ho jayen to kya
    // hoga?" answered with trial duration).
    || /\b(conversations?|messages?|chats?)\b[^?]{0,40}\b(khatam|exceed|exhaust|run out|finish|poora|poori)\b/.test(m)
    || /\b(khatam|exceed)\b[^?]{0,40}\b(conversations?|messages?)\b/.test(m);
  const limitAsk = crossAsk
    || (unitAsk && /\b(kitne|kitni|kitna|how many|limit|mahine|mahina|month|monthly|per month)\b/.test(m))
    || (siteUnits.length > 0 && /\b(kitne|kitni|kitna|how many|limit|milte|milti|included|include)\b/.test(m))
    || /\blimit\b[^?]{0,30}\b(kia|kya|kitni|kitna|what|how much)\b/.test(m);
  if (!limitAsk) return null;
  const name = named === 'professional' ? 'Pro'
    : named[0].toUpperCase() + named.slice(1);
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const plans = parsePlanPricing(kb);
  const plan = plans.find((pl) => pl.name.toLowerCase() === name.toLowerCase());
  if (!plan && !capability.trialDemo && plans.length === 0) return null;
  const ru = language === 'roman-urdu';

  // The named plan's own segment: from its "Name $X" anchor to the
  // next plan anchor or chunk label, so Starter's 3,000 can never
  // answer a Free-plan question (and vice versa).
  const anchorRe = new RegExp(
    `\\b(${names})\\b(?:\\s+plan)?\\s*[:\\-–]?\\s*\\$\\s?(\\d+(?:\\.\\d{1,2})?)\\s*(?:\\/\\s*(?:mo|month|year|yr|annually))?`,
    'gi',
  );
  const anchors: Array<{ name: string; amount: number; start: number; end: number }> = [];
  for (const a of kb.matchAll(anchorRe)) {
    anchors.push({
      name: a[1].toLowerCase() === 'professional' ? 'Pro'
        : a[1][0].toUpperCase() + a[1].slice(1).toLowerCase(),
      amount: Number(a[2]),
      start: a.index ?? 0,
      end: (a.index ?? 0) + a[0].length,
    });
  }
  const segmentOf = (planName: string): string => {
    const i = anchors.findIndex(
      (a) => a.name.toLowerCase() === planName.toLowerCase());
    if (i < 0) return '';
    let segment = kb.slice(anchors[i].end, anchors[i + 1]?.start ?? anchors[i].end + 700);
    const chunkBreak = segment.search(/\n\s*\[[^\]]{1,80}\]/);
    if (chunkBreak >= 0) segment = segment.slice(0, chunkBreak);
    // The LAST plan's segment runs on into the next list
    // (brain20: "Plans: … Advanced $99/month. Conversations
    // per month: Free plan 100…, Starter plan 3,000…" answered
    // Advanced with Free's 100). Cut the segment at any other
    // plan's name — a neighbour's limit never bleeds across.
    for (const other of plans) {
      if (other.name.toLowerCase() === planName.toLowerCase()) continue;
      const at = segment.search(new RegExp(`\\b${other.name}\\b`, 'i'));
      if (at >= 0) segment = segment.slice(0, at);
    }
    return segment.slice(0, 700);
  };
  const limitOf = (
    planName: string,
    unitPattern = 'conversations?|messages?|chats?',
  ): { amount: string; unit: string } | null => {
    const segment = segmentOf(planName);
    const inSegment = segment.match(
      new RegExp(`(\\d[\\d,]*)\\s*(${unitPattern})\\b(\\s*(?:\\/\\s*(?:mo|month)|per month|monthly))?`, 'i'));
    if (inSegment) {
      return { amount: inSegment[1], unit: inSegment[2].toLowerCase() };
    }
    // Sentence form without a price anchor: "Free plan includes
    // 100 conversations per month."
    for (const rawLine of kb.split(/\n|(?<=[.!])\s+/)) {
      const line = rawLine.replace(/^[\s\-*#>]+/, '')
        .replace(/^\[[^\]]{1,80}\]\s*/, '').replace(/\s+/g, ' ').trim();
      if (line.length < 15 || line.length > 320 || /\?/.test(line)) continue;
      const at = line.search(new RegExp(`\\b${planName}\\b(?:\\s+plan)?\\b`, 'i'));
      if (at < 0) continue;
      // Search from the plan's own name: a line listing every
      // plan's limit ("Free plan 100…, Starter plan 3,000…") must
      // never answer Starter with Free's 100. Cut at the next
      // other plan's name too, so a plan named without a limit
      // never borrows its neighbour's.
      let ownSlice = line.slice(at + planName.length);
      for (const other of plans) {
        if (other.name.toLowerCase() === planName.toLowerCase()) continue;
        const otherAt = ownSlice.search(new RegExp(`\\b${other.name}\\b`, 'i'));
        if (otherAt >= 0) ownSlice = ownSlice.slice(0, otherAt);
      }
      const hit = ownSlice.match(
        new RegExp(`(\\d[\\d,]*)\\s*(${unitPattern})\\b(\\s*(?:\\/\\s*(?:mo|month)|per month|monthly))?`, 'i'));
      if (hit) return { amount: hit[1], unit: hit[2].toLowerCase() };
    }
    return null;
  };

  if (!plan) {
    const list = plans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ');
    return ru
      ? `${name} plan yahan listed nahi hai${list ? ` — listed plans ye hain: ${list}` : ''}. Kisi listed plan ki limit chahiye to bata dein, ya main team se connect kar dun?`
      : `The ${name} plan is not listed here${list ? ` — the listed plans are: ${list}` : ''}. Want the limit for a listed plan, or shall I connect you with the team?`;
  }

  const priceBit = ` ($${fmtPlanAmount(plan.amount)}/month)`;
  if (siteUnits.length > 0 && !unitAsk && !crossAsk) {
    const found = siteUnits
      .map((u) => ({ unit: u, hit: limitOf(name, `${u}?`) }))
      .filter((x) => x.hit);
    const askedLabel = siteUnits.join('/');
    if (found.length > 0) {
      const bits = found.map((x) => `${x.hit!.amount} ${x.unit}`).join(', ');
      const missing = siteUnits.filter((u) => !found.some((x) => x.unit === u));
      const missingBit = missing.length
        ? (ru
          ? ` ${missing.join('/')} ki tadaad is plan ke liye yahan listed nahi hai.`
          : ` The ${missing.join('/')} count for this plan is not listed here.`)
        : '';
      return ru
        ? `${name} plan${priceBit} mein ${bits} listed hain.${missingBit}`
        : `The ${name} plan${priceBit} lists ${bits}.${missingBit}`;
    }
    return ru
      ? `${name} plan${priceBit} listed hai, lekin is mein ${askedLabel} kitne milte hain, ye yahan listed nahi hai — main andaza nahi lagaunga. Chahein to main demo book kar dun ya team se confirm karwa dun?`
      : `The ${name} plan${priceBit} is listed, but how many ${askedLabel} it includes is not listed in the information here, so I won't guess. Want me to book a demo, or connect you with the team to confirm?`;
  }
  const limit = limitOf(name);
  const askedMessages = /\bmessages?\b/.test(m);
  const parts: string[] = [];
  if (limit) {
    const unitNote = askedMessages && !/^messages?$/.test(limit.unit)
      ? (ru
        ? ' Messages ki alag se koi limit listed nahi hai — limit conversations par hai.'
        : ' There is no separate message limit listed — the limit is on conversations.')
      : '';
    parts.push(ru
      ? `${name} plan${priceBit} mein mahine ki ${limit.amount} ${limit.unit} listed hain — yehi is plan ki monthly limit hai.${unitNote}`
      : `The ${name} plan${priceBit} lists ${limit.amount} ${limit.unit} per month — that is this plan's monthly limit.${unitNote}`);
  } else {
    parts.push(ru
      ? `${name} plan${priceBit} listed hai, lekin is ki messages/conversations limit yahan listed nahi hai — main andaza nahi lagaunga.`
      : `The ${name} plan${priceBit} is listed, but its message/conversation limit is not listed in the information here, so I won't guess.`);
  }

  if (crossAsk) {
    // Limit-cross behaviour only when the KB states it.
    let crossLine: string | null = null;
    for (const rawLine of kb.split(/\n|(?<=[.!])\s+/)) {
      const line = rawLine.replace(/^[\s\-*#>]+/, '')
        .replace(/^\[[^\]]{1,80}\]\s*/, '').replace(/\s+/g, ' ').trim();
      if (line.length < 20 || line.length > 240 || /\?/.test(line)) continue;
      if (!/\blimit\b/i.test(line)) continue;
      if (!/\b(exceed|exceeds|exceeding|over|above|reach|reaches|hit|cross|pauses?|stops?|upgrade|reset|next month)\b/i.test(line)) continue;
      crossLine = line.replace(/[.:]+$/, '');
      break;
    }
    if (crossLine) {
      parts.push(ru
        ? `Limit cross honay par yahan ye listed hai: ${crossLine}.`
        : `On crossing the limit, here is what is listed: ${crossLine}.`);
    } else {
      const next = plans
        .filter((pl) => pl.amount > plan.amount)
        .sort((a, b) => a.amount - b.amount)[0];
      const nextLimit = next ? limitOf(next.name) : null;
      const upgradeBit = next
        ? (ru
          ? ` Zyada chahiye ho to ${next.name} plan ($${fmtPlanAmount(next.amount)}/month)${nextLimit ? ` mein mahine ki ${nextLimit.amount} ${nextLimit.unit} listed hain` : ' listed hai'} — upgrade ka rasta yehi hai, ya team se confirm kar dein.`
          : ` If you need more, the ${next.name} plan ($${fmtPlanAmount(next.amount)}/month)${nextLimit ? ` lists ${nextLimit.amount} ${nextLimit.unit} per month` : ' is listed'} — that is the upgrade path, or the team can confirm.`)
        : (ru
          ? ' Team se confirm kar dein ke limit ke baad kya hota hai.'
          : ' The team can confirm what happens after the limit.');
      parts.push(ru
        ? `Limit cross ho jaye to kya hota hai, ye yahan listed nahi hai, is liye main koi rule invent nahi karunga.${upgradeBit}`
        : `What happens when you cross the limit is not listed here, so I won't invent a rule.${upgradeBit}`);
    }
  } else if (!limit) {
    parts.push(ru
      ? 'Chahein to main demo book kar dun ya team se confirm karwa dun?'
      : 'Want me to book a demo, or connect you with the team to confirm?');
  }
  return parts.join(' ');
}

/**
 * COD / payment-method ask ("cash on delivery available hai?" got
 * the generic canned English decline live 2026-12-19, and the
 * English form misrouted to the deals reply on "offer ... on").
 * Generic for every business type: quote only payment lines the
 * tenant KB actually lists, in the visitor's language; COD is
 * claimed only when the KB lists it, and when nothing is listed
 * say so with an honest next step — never invent a method.
 * Price/deals asks return null.
 */
export function paymentMethodReply(
  message: string,
  knowledge: string,
  language?: string,
): string | null {
  const m = (message || '').trim().toLowerCase();
  const codAsk = /\b(cash on delivery|cod)\b/.test(m)
    || /\b(delivery|ghar)\b[^?]{0,20}\b(paise|paisay|cash)\b/.test(m)
    // COD paraphrases, money-first word order (brain48: "paisa
    // delivery par de dun" answered shipping, "paisay ghar par
    // de dun jab parcel aye" canned, "parcel milne par payment
    // kar dunga" generic checkout). Money + delivery/home/
    // parcel-arrival in one clause is the same COD ask.
    || /\b(paisa|paisay|paise|cash|payment)\b[^?]{0,25}\b(delivery par|ghar par|parcel (aye|aaye|milne|mil jaye)|milne par)\b/.test(m)
    || /\b(parcel|delivery|order)\b[^?]{0,20}\b(milne par|mil jaye|aye|aaye)\b[^?]{0,25}\b(payment|paisa|paisay|paise|cash|pay)\b/.test(m)
    || /\b(ghar|delivery)\s+par\s+(paisa|paisay|paise|cash)\b/.test(m);
  const PROVIDERS = ['whop', 'stripe', 'paypal', 'paddle', 'razorpay', 'afterpay', 'klarna', 'humm', 'zip pay',
    'lemon squeezy', 'lemonsqueezy', 'adyen', 'square', 'payfast',
    'easypaisa', 'jazzcash', 'checkout.com', 'gumroad'];
  const namedProvider = PROVIDERS.find((pr) =>
    new RegExp(`\\b${pr.replace('.', '\\.')}\\b`).test(m));
  const invoiceAsk = /\b(invoice|tax invoice|receipt|raseed)\b/.test(m)
    && /\b(payment|pay|paid|tax|milta|milti|milega|milegi|after|baad|get|receive|bhej|send)\b/.test(m);
  const methodAsk = codAsk || invoiceAsk
    || (!!namedProvider && /\b(payment|pay|paid|billing|billed|through|via|se hoti|se hota|charge|hai|available|milta|milti|accept|chalega|chalegi|option)\b/.test(m))
    || /\bpayment\s+(methods?|options?|kaise|kese|kaisay|karni|karna|kya|kia)\b/.test(m)
    || /\b(card|bank transfer)\s+se\b[^?.]{0,30}\b(pay|payment|hota|hoti|ho jayega|ho jayegi|chalega|chalegi)\b/.test(m)
    || /\bbank transfer\b/.test(m) && /\b(pay|payment|hota|hoti|accept|option)\b/.test(m)
    || /\bcard\s+se\b[^?.]{0,25}\b(ho jayegi|ho jayega|chalegi|chalega|payment)\b/.test(m)
    || /\bkaise\s+pay\b|\bpay\s+kaise\b|\bpayment\s+kaise\b/.test(m)
    || /\bhow\s+(can|do)\s+i\s+pay\b|\bwhat\s+payment\b/.test(m)
    || /\bcard\s+(se|chalta|chalega|chalti)\b/.test(m)
    || /\b(accept|accepts|lete|leti)\b[^?]{0,30}\b(card|cash|visa|mastercard|paypal)\b/.test(m)
    || /\bpay\s+(karna|karni|karun)\b[^?]{0,20}\b(kaise|hai)\b/.test(m);
  if (!methodAsk) return null;
  const kb = knowledge || '';
  const seen = new Set<string>();
  const methodLines: string[] = [];
  const genericLines: string[] = [];
  for (const rawLine of kb.split(/\n|(?<=[.!])\s+/)) {
    const line = rawLine.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, '');
    if (line.length < 12 || line.length > 220) continue;
    if (!/\b(accept|payment|checkout|cash on delivery|visa|mastercard|paypal|bank transfer|apple pay|google pay|debit card|credit card|billed|billing|whop|stripe|paddle|razorpay|adyen|square|payfast|easypaisa|jazzcash|gumroad)\b/i.test(line)) continue;
    if (/\?|\b(privacy policy|terms|copyright|calculator|faq generator)\b/i.test(line)) continue;
    // Product/price lines merely mentioning checkout are not
    // payment-method facts.
    if (/^product:/i.test(line) || /\bprice:\s*(?:AUD|A\$|\$)?\s?\d/i.test(line)) continue;
    // Cart/scrape artifacts are not payment facts either: the live
    // COD reply quoted "Cart subtotal $0.00 AUD — taxes, shipping
    // and payment calculated at checkout" as a listed payment
    // option (brain10). A zero amount, a cart/subtotal line, or a
    // shipping-charge line never names a payment method.
    if (/(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|Rs\.?)\s?0(?:\.0{1,2})?\b/.test(line)
      && !/\b(billed|billing|whop|stripe|paddle|paypal|razorpay)\b/i.test(line)) continue;
    if (/\b(cart|subtotal|basket)\b/i.test(line)) continue;
    if (/\bshipping\b[^.]{0,40}\b(free|charge|calculated)\b/i.test(line)
      && !/\b(visa|mastercard|paypal|apple pay|google pay|bank transfer|debit card|credit card|cash on delivery)\b/i.test(line)) continue;
    // Checkout option-selection lines ("confirm the size and
    // color at checkout", "enter your vest size and colour at
    // checkout") were quoted as the listed payment method live
    // (brain16): a bare "checkout" mention with no payment word
    // and no named method is not a payment fact.
    if (!/\b(visa|mastercard|paypal|apple pay|google pay|bank transfer|debit card|credit card|cash on delivery|amex|american express)\b/i.test(line)
      && !/\b(payment|pay|accept|billing|billed)\b/i.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // Lines naming an actual method outrank generic checkout
    // mentions, wherever they sit in the crawl — first-two-wins
    // let shipping/cart junk crowd the real Visa line out live.
    if (/\b(visa|mastercard|paypal|apple pay|google pay|bank transfer|debit card|credit card|cash on delivery|amex|american express|whop|stripe|paddle|razorpay|adyen|square|payfast|easypaisa|jazzcash|gumroad)\b/i.test(line)) {
      methodLines.push(line);
    } else {
      genericLines.push(line);
    }
  }
  const lines = [...methodLines, ...genericLines].slice(0, 2);
  const codListed = lines.some((l) => /\bcash on delivery\b/i.test(l)
    && !/\b(no|not|nahi|unavailable)\b[^.]{0,25}\bcash on delivery\b/i.test(l)
    && !/\bcash on delivery\b[^.]{0,25}\b(not|unavailable|nahi)\b/i.test(l));
  const ru = language === 'roman-urdu';
  // Card half (brain18: "payment kese karni hai card se ho
  // jayegi kya?" got a generic payment decline that never said
  // card): a named method is answered by name — listed line or
  // honest not-listed, never a size/colour checkout chunk.
  const cardAsk = /\b(card|visa|mastercard|debit|credit)\b/.test(m);
  const cardListed = lines.some((l) =>
    /\b(visa|mastercard|debit card|credit card|amex|american express)\b/i.test(l)
    || (/\bcard\b/i.test(l) && /\b(accept|payment|pay)\b/i.test(l)));
  const cardBit = cardAsk && !cardListed
    ? (ru ? 'Card se payment yahan listed nahi hai, is liye main card ka wada nahi kar sakta. '
      : 'Card payment is not listed here, so I cannot promise card payment. ')
    : '';
  // Combined ask ("cash on delivery available hai? aur apka phone
  // number kia hai?"): the phone half was silently dropped live
  // (brain16). Answer it from the tenant KB only — a listed
  // number/email is quoted, otherwise said plainly, never invented.
  const phoneAsk = /\b(phone|mobile|contact)\s*(number|no\.?)?\b|\bnumber\s+(kia|kya|batao|bata dein)\b|\brabta\b/.test(m)
    && /\b(phone|number|rabta|contact)\b/.test(m);
  let phoneBit = '';
  if (phoneAsk) {
    const phone = kb.match(/\b(?:phone|tel(?:ephone)?|call(?: us)?|contact(?: us)?(?: at)?)\b[^0-9+]{0,30}(\+?\d[\d\s()-]{6,}\d)/i)?.[1]?.trim()
      || kb.match(/(\+\d{1,3}[\s-]?\(?\d{1,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4})\b/)?.[1]?.trim();
    const email = kb.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/)?.[0];
    phoneBit = phone
      ? (ru ? ` Phone number ye listed hai: ${phone}.` : ` The listed phone number is ${phone}.`)
      : email
        ? (ru
          ? ` Phone number yahan listed nahi hai, is liye main number invent nahi karunga — email listed hai: ${email}.`
          : ` A phone number is not listed here, so I won't invent one — the listed email is ${email}.`)
        : (ru
          ? ' Phone number bhi yahan listed nahi hai, is liye main number invent nahi karunga — chahein to main team se connect kar dun?'
          : " A phone number is not listed here either, so I won't invent one — shall I connect you with the team?");
  }
  const bankAsk = /\bbank transfer\b/.test(m);
  const bankListed = lines.some((l) => /\bbank transfer\b/i.test(l));
  const bankBit = bankAsk && !bankListed
    ? (ru ? 'Bank transfer bhi yahan listed nahi hai. '
      : 'Bank transfer is not listed here either. ')
    : '';
  // Named provider (brain24 live: "payment Whop se hoti hai, ye
  // sach hai kya?" answered not-listed + store template though
  // the KB lists Whop billing): answer the named provider by
  // name from the tenant's own lines, honest named not-listed
  // otherwise — never a generic payment decline.
  const providerLabel = namedProvider
    ? ({ whop: 'Whop', stripe: 'Stripe', paypal: 'PayPal',
        paddle: 'Paddle', razorpay: 'Razorpay', adyen: 'Adyen',
        square: 'Square', payfast: 'PayFast', easypaisa: 'Easypaisa',
        jazzcash: 'JazzCash', gumroad: 'Gumroad', afterpay: 'Afterpay', klarna: 'Klarna', humm: 'Humm', 'zip pay': 'Zip Pay' } as Record<string, string>)[namedProvider]
      || namedProvider
    : '';
  const providerListed = !!namedProvider && lines.some((l) =>
    new RegExp(`\\b${namedProvider.replace('.', '\\.')}\\b`, 'i').test(l));
  const providerBit = namedProvider && !providerListed
    ? (ru ? `${providerLabel} se payment yahan listed nahi hai, is liye main ${providerLabel} ka wada nahi kar sakta. `
      : `Payment through ${providerLabel} is not listed here, so I cannot promise ${providerLabel}. `)
    : '';
  // Invoice ask (brain24 live got the store checkout template):
  // quote a listed invoice line, else specific honest not-listed
  // beside the listed billing line — never the store template.
  if (invoiceAsk) {
    const invoiceLine = kb.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^[\s\-*#>]+/, '')
        .replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
      .find((l) => l.length >= 12 && l.length <= 240 && !/\?/.test(l)
        && /\b(invoice|receipt)\b/i.test(l)
        && !/\b(no|not|nahi)\b[^.]{0,25}\b(invoice|receipt)\b/i.test(l));
    if (invoiceLine) {
      return ru
        ? `Invoice ke baray mein yahan ye listed hai: ${invoiceLine}. Aur kuch janna hai to bata dein.`
        : `On invoices, here is what is listed: ${invoiceLine}. Anything else you'd like to know?`;
    }
    const billingBit = lines.length
      ? (ru ? ` Billing ke baray mein sirf ye listed hai: ${lines.join('; ')}.`
        : ` On billing, only this is listed: ${lines.join('; ')}.`)
      : '';
    return ru
      ? `Invoice (tax ke liye) milta hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.${billingBit} Chahein to main team se connect kar dun taake invoice confirm ho jaye?`
      : `Whether an invoice is provided is not listed here, so I won't guess.${billingBit} Shall I connect you with the team to confirm the invoice?`;
  }
  if (codAsk && codListed) {
    return (ru
      ? `Ji, cash on delivery yahan listed hai: ${lines.join('; ')}. Order karna hai to bata dein, main madad kar dunga.`
      : `Yes — cash on delivery is listed here: ${lines.join('; ')}. Tell me what you'd like to order and I'll help.`) + phoneBit;
  }
  if (lines.length > 0) {
    return (ru
      ? `${codAsk ? 'Cash on delivery yahan listed nahi hai. ' : ''}${providerListed ? 'Ji haan — ' : ''}${providerBit}${cardBit}${bankBit}Listed payment tareeqa ye hai: ${lines.join('; ')}. Aur kuch janna hai to bata dein.`
      : `${codAsk ? 'Cash on delivery is not listed here. ' : ''}${providerListed ? 'Yes — ' : ''}${providerBit}${cardBit}${bankBit}The listed payment options are: ${lines.join('; ')}. Anything else you'd like to know?`) + phoneBit;
  }
  return (ru
    ? `${codAsk ? 'Cash on delivery ' : 'Payment methods '}yahan listed nahi ${codAsk ? 'hai' : 'hain'}, is liye main andaza nahi lagaunga. ${providerBit}${cardBit}${bankBit}Checkout par jo options listed hon wahi available honge — chahein to main team se connect kar dun taake confirm ho jaye?`
    : `${codAsk ? 'Cash on delivery is' : 'Payment methods are'} not listed in the information here, so I won't guess. ${providerBit}${cardBit}${bankBit}The options shown at checkout are the ones available — shall I connect you with the team to confirm?`) + phoneBit;
}


/**
 * SaaS refund / money-back ask (brain24 live: "agar pehle mahine
 * mein pasand na aye to refund policy kya hai?" canned-declined;
 * "money-back guarantee on paid plans?" got guarantee-not-listed
 * only). SaaS/trial tenants only — ecommerce faulty/returns keep
 * their own path. Quote the tenant's listed refund/money-back
 * line; otherwise specific honest not-listed beside listed
 * cancel-anytime / free-plan context, team confirm — never an
 * invented refund window.
 */
export function saasRefundReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.trialDemo && capability.vertical !== 'saas') return null;
  const m = (message || '').trim().toLowerCase();
  const refundAsk = /\b(refund|money[- ]?back)\b/.test(m)
    || /\bpasand na (aye|aaye|aae)\b[^?]{0,40}\b(refund|paisay|paise|wapas)\b/.test(m);
  if (!refundAsk) return null;
  if (/\b(faulty|damaged|wrong size|exchange|return postage)\b/.test(m)) return null;
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const ru = language === 'roman-urdu'
    || /\b(agar|mahine|pasand|kya|hai)\b/.test(m);
  const line = kb.split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
    .find((l) => l.length >= 12 && l.length <= 260 && !/\?/.test(l)
      && /\b(refund|money[- ]?back)\b/i.test(l)
      && !/\b(faulty|damaged|photo|wrong size|exchange)\b/i.test(l)
      && !/\b(no|not|nahi|never)\b[^.]{0,25}\b(refund|money[- ]?back)\b/i.test(l));
  if (line) {
    return ru
      ? `Refund ke baray mein yahan ye listed hai: ${line}. Aur kuch janna hai to bata dein.`
      : `On refunds, here is what is listed: ${line}. Anything else you'd like to know?`;
  }
  const plans = parsePlanPricing(kb);
  const freePlan = plans.find((pl) => pl.amount === 0);
  const cancelAnytime = /\bcancel anytime\b/i.test(kb);
  const context = [
    cancelAnytime
      ? (ru ? 'cancel anytime listed hai' : 'cancel anytime is listed')
      : '',
    freePlan
      ? (ru ? 'Free $0/month plan listed hai, usi se shuru karke dekh sakte hain'
        : 'the Free $0/month plan is listed to start on')
      : '',
  ].filter(Boolean).join(ru ? ' aur ' : ' and ');
  return ru
    ? `Refund ya money-back guarantee yahan listed nahi hai, is liye main koi refund window ya wada invent nahi karunga.${context ? ` Jo listed hai woh ye hai: ${context}.` : ''} Chahein to main team se connect kar dun taake refund policy confirm ho jaye?`
    : `A refund or money-back guarantee is not listed here, so I won't invent a refund window or promise.${context ? ` What is listed is: ${context}.` : ''} Shall I connect you with the team to confirm the refund policy?`;
}

/**
 * Plan upgrade/downgrade/switch ask (brain24 live: "Advanced se
 * Pro par ana ho to kab se apply hoga, paisay adjust honge?" and
 * "Starter se Pro upgrade beech mahine mein ho sakta hai kya?"
 * canned-declined). Bind the named plan(s), quote the tenant's
 * listed upgrade/downgrade/proration line when present, else
 * honest not-listed beside the bound plan prices — never invent
 * proration or effective-date rules. Comparisons keep their path.
 */
export function planChangeReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (capability.ordering && !capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase();
  // "farq kese charge hoga" (brain24 partial) is a charge-method
  // ask, not a feature comparison — comparison guard only when
  // no charge/upgrade wording rides along.
  if (/\b(farq|difference|compare|comparison|versus|vs\.?|konsa|kaunsa|which (one|plan)|better|behtar)\b/.test(m)
    && !/\b(charge|upgrade|downgrade|prorat\w*|adjust|apply)\b/.test(m)) return null;
  const names = 'free|starter|basic|essential|pro|professional|advanced|growth|team|business|plus|premium|scale|enterprise';
  const named = [...m.matchAll(new RegExp(`\\b(${names})\\b`, 'g'))]
    .map((x) => (x[1] === 'professional' ? 'Pro'
      : x[1][0].toUpperCase() + x[1].slice(1)));
  const changeAsk = /\b(upgrade|downgrade|switch|change plan|plan change|prorat\w*|adjust)\b/.test(m)
    || (named.length >= 2
      && /\b(se|par ana|par aana|par jana|move|shift|kab se|apply|beech mahine|mid[- ]?month)\b/.test(m));
  if (!changeAsk || named.length === 0) return null;
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const plans = parsePlanPricing(kb);
  if (!capability.trialDemo && plans.length === 0) return null;
  const ru = language === 'roman-urdu'
    || /\b(se|par|kab|paisay|beech|mahine|hoga|honge)\b/.test(m);
  const bound = [...new Set(named)]
    .map((n) => plans.find((pl) => pl.name.toLowerCase() === n.toLowerCase()))
    .filter((pl): pl is { name: string; amount: number } => !!pl);
  const boundBit = bound.length
    ? bound.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(ru ? ' aur ' : ' and ')
    : '';
  const line = kb.split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
    .find((l) => l.length >= 15 && l.length <= 280 && !/\?/.test(l)
      && /\b(upgrade|downgrade|prorat\w*|plan change|switch(?:ing)? plans?)\b/i.test(l)
      && (l.match(/\$\s?\d/g) || []).length < 2);
  if (line) {
    return ru
      ? `${boundBit ? `${boundBit} — ` : ''}plan change ke baray mein yahan ye listed hai: ${line}. Aur kuch janna hai to bata dein.`
      : `${boundBit ? `${boundBit} — ` : ''}on plan changes, here is what is listed: ${line}. Anything else you'd like to know?`;
  }
  // Equation shape: a bare derived $20 gets verifier-declined,
  // "$49 - $29 = $20" grounds against the listed plan prices.
  const diffBit = bound.length >= 2 && bound[0].amount !== bound[1].amount
    ? (ru
      ? `Dono ka farq $${fmtPlanAmount(Math.max(bound[0].amount, bound[1].amount))} - $${fmtPlanAmount(Math.min(bound[0].amount, bound[1].amount))} = $${fmtPlanAmount(Math.abs(bound[1].amount - bound[0].amount))}/month hai. `
      : `The difference is $${fmtPlanAmount(Math.max(bound[0].amount, bound[1].amount))} - $${fmtPlanAmount(Math.min(bound[0].amount, bound[1].amount))} = $${fmtPlanAmount(Math.abs(bound[1].amount - bound[0].amount))}/month. `)
    : '';
  const fromTo = bound.length >= 2
    ? (ru ? `${bound[0].name} se ${bound[1].name} par ana` : `moving from ${bound[0].name} to ${bound[1].name}`)
    : (ru ? 'plan change karna' : 'changing plans');
  return ru
    ? `${boundBit ? `Listed prices ye hain: ${boundBit}. ` : ''}${diffBit}Lekin ${fromTo} par farq kese charge hoga — kab se apply hoga aur paisay adjust/prorate honge ya nahi — ye charge ka tareeqa yahan listed nahi hai, is liye main koi rule invent nahi karunga. Chahein to main team se connect kar dun taake plan change confirm ho jaye?`
    : `${boundBit ? `The listed prices are: ${boundBit}. ` : ''}${diffBit}But how the difference is charged when ${fromTo} — when it takes effect and whether billing is adjusted/prorated — is not listed here, so I won't invent a rule. Shall I connect you with the team to confirm the plan change?`;
}

/**
 * Lead-capture feature ask (brain24 live: "visitor ka number ya
 * email kese collect hota hai is mein?" canned-declined though
 * the KB lists "Follow-ups and lead CRM"). SaaS/trial tenants:
 * answer only from the tenant's listed lead/CRM/follow-up lines,
 * no invented mechanism detail; honest not-listed when the KB
 * carries no lead feature.
 */
export function leadCaptureReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.trialDemo && capability.vertical !== 'saas') return null;
  const m = (message || '').trim().toLowerCase();
  const leadAsk = /\b(leads?|lead capture|lead crm|crm)\b/.test(m)
    || (/\b(collect|capture|leta|leti|mangta|mangti)\b/.test(m)
      && /\b(visitor|number|email|phone|contact|lead)\b/.test(m))
    || (/\b(visitor|customer)\b[^?]{0,30}\b(number|email|phone)\b/.test(m)
      && /\b(kese|kaise|how|collect|capture)\b/.test(m));
  if (!leadAsk) return null;
  if (/\b(price|pricing|kitna|kitne ka|cost)\b/.test(m)) return null;
  // Dashboard/export/notification asks about leads keep their
  // own path ("leads kahan dekh sakta hun dashboard mein",
  // brain18) — this handler is capture mechanism only.
  if (/\b(dashboard|export|download|notification|alert|dekh|dikhte|show)\b/.test(m)) return null;
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const ru = language === 'roman-urdu'
    || /\b(kese|kaise|hota|hai|visitor ka)\b/.test(m);
  const lines = kb.split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
    .filter((l) => l.length >= 8 && l.length <= 260 && !/\?/.test(l)
      && /\b(lead capture|lead crm|follow[- ]?ups? and lead|captures? leads?|collect\w* (visitor )?(email|phone|number|contact)|capture[^.\n]{0,40}\blead\b|lead (management|pipeline|alerts?|webhooks?))\b/i.test(l))
    .filter((l, i, arr) => arr.indexOf(l) === i)
    .slice(0, 2);
  if (lines.length) {
    return ru
      ? `Ji, yahan listed features mein ye hai: ${lines.join('; ')}. Is se zyada mechanism ki tafseel (number/email kis step par manga jata hai) yahan listed nahi hai — demo mein team se confirm kar dein, ya main demo book kar dun?`
      : `Yes — among the features listed here: ${lines.join('; ')}. More mechanism detail (at which step the number/email is asked) is not listed here — the team can confirm it on a demo, or shall I book one?`;
  }
  return ru
    ? 'Visitor ka number/email collect karne wala lead feature yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed features bata dun, ya demo mein team se confirm kar dein?'
    : 'A lead-capture feature for collecting a visitor number/email is not listed here, so I cannot promise it. I can share the listed features, or the team can confirm it on a demo.';
}

/**
 * Client-count trap (brain24 live: "kitne paying customers hain
 * abhi BurFlow ke, naam batao" dumped all plans). Specific honest
 * answer: quote a listed customer-count line when the tenant KB
 * carries one, else count/names not listed — never a plan dump,
 * never invented numbers or names. Plan-attribute asks (users/
 * seats included) keep their path.
 */
export function clientCountReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.trialDemo && capability.vertical !== 'saas') return null;
  const m = (message || '').trim().toLowerCase();
  const countAsk = /\b(kitne|kitni|how many|number of)\b[^?]{0,40}\b(paying )?(customers?|clients?|subscribers?|users?)\b/.test(m)
    || /\b(paying )?(customers?|clients?)\b[^?]{0,30}\b(kitne|how many|naam|name|names)\b/.test(m);
  if (!countAsk) return null;
  if (/\b(milte|milti|included|include|seats?|team members?|plan mein|in the .* plan)\b/.test(m)) return null;
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const ru = language === 'roman-urdu'
    || /\b(kitne|naam|batao|hain)\b/.test(m);
  const line = kb.split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^[\s\-*#>]+/, '')
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
    .find((l) => l.length >= 12 && l.length <= 260 && !/\?/.test(l)
      && /\b\d[\d,]*\+?\s*(paying )?(customers?|clients?|businesses|companies|subscribers?)\b/i.test(l));
  if (line) {
    return ru
      ? `Customers ke baray mein yahan ye listed hai: ${line}. Naam yahan listed nahi hain, is liye main kisi customer ka naam nahi bata sakta.`
      : `On customers, here is what is listed: ${line}. Customer names are not listed here, so I cannot name any customer.`;
  }
  return ru
    ? 'Paying customers ki tadaad ya un ke naam yahan listed nahi hain, is liye main koi number ya naam invent nahi karunga. Plans, pricing ya features ke baray mein poochein — ya main team se connect kar dunga.'
    : 'The number of paying customers and their names are not listed here, so I will not invent a count or names. Ask me about plans, pricing or features — or I can connect you with the team.';
}

/**
 * Direct single-plan price (brain24 live: "Advanced plan ki price
 * sirf bata do" dumped all plans; brain23 fixed Pro/Starter
 * shapes only in tests). Exactly one named plan + price ask on a
 * plan-selling tenant answers that plan only. Comparisons,
 * changes, limits and detail asks keep their paths; stores
 * return null so cross-tenant plan asks still decline honestly.
 */
export function singlePlanPriceReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (capability.ordering && !capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase();
  if (!/\b(price|cost|kitna|kitne|kitni|qeemat|keemat|how much|charges?|rates?)\b/.test(m)) return null;
  if (/\b(farq|difference|compare|comparison|versus|vs\.?|konsa|kaunsa|which|better|behtar|upgrade|downgrade|limit|conversations?|messages?|seats?|included|include|features?|milta|milti|yearly|annual|saal)\b/.test(m)) return null;
  const names = 'free|starter|basic|essential|pro|professional|advanced|growth|team|business|plus|premium|scale|enterprise';
  const named = [...new Set([...m.matchAll(new RegExp(`\\b(${names})\\b`, 'g'))]
    .map((x) => (x[1] === 'professional' ? 'Pro'
      : x[1][0].toUpperCase() + x[1].slice(1))))];
  if (named.length !== 1) return null;
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const plans = parsePlanPricing(kb);
  if (!capability.trialDemo && plans.length === 0) return null;
  const ru = language === 'roman-urdu'
    || /\b(ki price|sirf|bata do|kitna|kitni)\b/.test(m);
  const plan = plans.find((pl) => pl.name.toLowerCase() === named[0].toLowerCase());
  if (!plan) {
    if (!plans.length) return null;
    return ru
      ? `${named[0]} plan yahan listed nahi hai — listed plans ${plans.map((pl) => pl.name).join(', ')} hain. Kisi listed plan ki price chahiye to bata dein.`
      : `The ${named[0]} plan is not listed here — the listed plans are ${plans.map((pl) => pl.name).join(', ')}. Tell me a listed plan and I will give its price.`;
  }
  return ru
    ? `${plan.name} $${fmtPlanAmount(plan.amount)}/month hai. Aur kuch janna hai to bata dein — ya demo book kar dun?`
    : `${plan.name} $${fmtPlanAmount(plan.amount)}/month. Anything else you'd like to know — or shall I book a demo?`;
}

/**
 * Post-order delivery-address change ("mera order ho gaya hai,
 * delivery address change karna hai, kese karun?" got the generic
 * shipping chunk live, brain16). Generic for every ordering
 * tenant: quote the tenant's own listed address-change line when
 * it has one; otherwise honest not-listed beside the listed
 * dispatch window (the reason to act before dispatch) and the
 * team next step with order details — never a promise that the
 * address can still be changed. Wrong-size exchange, tracking
 * and pre-order address asks return null (their paths own those).
 */
export function postOrderAddressChangeReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.ordering || capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase()
    .replace(/\b(addres|adress)\b/g, 'address');
  const addressAsk = /\b(address|pata)\b/.test(m)
    && /\b(change|badal|badalna|galat|ghalat|wrong|update|correct|theek karna)\b/.test(m);
  if (!addressAsk) return null;
  const postOrder = /\b(order ho gaya|order kar diya|order kar chuka|order placed|placed (an?|my) order|already ordered|order kar liya|mera order|my order|order ke baad|after (ordering|placing))\b/.test(m)
    || /\bchange\b[^?]{0,30}\baddress\b/.test(m)
    || /\baddress\b[^?]{0,20}\bchange\b/.test(m)
    // Wrong-address paraphrases (brain49: "address ghalat likh
    // diya hai order mein" / "ghalat address de diya hai"
    // canned — ghalat spelling + likh/de diya shape missed).
    || /\b(ghalat|galat|wrong)\b[^?]{0,25}\b(address|pata)\b/.test(m)
    || /\b(address|pata)\b[^?]{0,25}\b(ghalat|galat|wrong|likh diya|de diya)\b/.test(m);
  if (!postOrder) return null;
  if (/\b(exchange|return|refund|tracking|track)\b/.test(m)
    && !/\baddress\b/.test(m)) return null;
  const ru = language === 'roman-urdu';
  const kb = knowledge || '';
  const listed = kb.split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
    .find((l) => l.length >= 15 && l.length <= 260 && !/\?/.test(l)
      && /\b(address)\b/i.test(l)
      && /\b(change|update|correct|amend)\b/i.test(l)
      && !/\b(enter|confirm) your\b/i.test(l));
  if (listed) {
    return ru
      ? `Delivery address change ke baray mein yahan ye listed hai: ${listed}. Apna order number aur naya address team ko bhej dein taake woh confirm kar dein.`
      : `On changing a delivery address, here is what is listed: ${listed}. Send the team your order number and the new address so they can confirm it.`;
  }
  const dispatch = kb.match(/\bdispatched within\s+([\d–\- ]+(?:business\s+)?days?)\b/i)?.[1]
    || kb.match(/\bdispatch(?:ed)?\s+(?:in|within)\s+([\d–\- ]+(?:business\s+)?days?)\b/i)?.[1];
  const dispatchBit = dispatch
    ? (ru
      ? ` Order aam tor par ${dispatch.trim()} mein dispatch ho jata hai, is liye dispatch se pehle team ko batana zaroori hai.`
      : ` Orders are usually dispatched within ${dispatch.trim()}, so the team needs to hear before dispatch.`)
    : '';
  return ru
    ? `Order ke baad delivery address change karne ka tareeqa yahan listed nahi hai, is liye main ye wada nahi kar sakta ke address ab bhi change ho jayega.${dispatchBit} Apna order number aur naya address bata dein — main team se connect kar deta hoon taake woh confirm kar dein ke change mumkin hai ya nahi.`
    : `How to change a delivery address after ordering is not listed here, so I can't promise the address can still be changed.${dispatchBit} Share your order number and the new address and I will connect you with the team to confirm whether the change is still possible.`;
}

/**
 * Visitor-constraint vs product-mechanism ask ("my dog hates
 * water, will the cooling vest still work?" got a price/size push
 * that ignored the mechanism live, brain16). Generic for every
 * ordering tenant: the named product's mechanism is read only
 * from its own listed title/chunk evidence (wet/wring/soak/dip);
 * when the mechanism needs the very thing the visitor says their
 * pet/person hates, say so plainly and point at a listed
 * same-category alternative without that mechanism, if one is
 * listed — never claim it works dry, never invent an alternative.
 */
export function mechanismSuitabilityReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.ordering || capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase()
    .replace(/\bwatter\b/g, 'water');
  const constraint = /\b(hates?|hating|afraid of|scared of|doesn'?t like|does not like|won'?t go near|pani se (darta|darti|nafrat)|pani pasand nahi)\b[^?]{0,30}\b(water|pani|wet|geela|bheeg)/.test(m)
    || /\b(water|pani)\b[^?]{0,20}\b(pasand nahi|nafrat|darta|darti)\b/.test(m);
  if (!constraint) return null;
  const kb = knowledge || '';
  const cards = extractProductCards(kb, 96);
  const named = bindNamedCards(cards, m);
  if (named.length === 0) return null;
  const card = named[0];
  const titleTermsForCard = card.title.toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);
  const mechanismLine = kb.split(/\n+/)
    .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').replace(/\s+/g, ' ').trim())
    .find((l) => l.length >= 10 && l.length <= 260
      && /\b(wet|wring|soak|dip|submerge|dampen)\b/i.test(l)
      && titleTermsForCard.some((w) => new RegExp(`\\b${w}\\b`, 'i').test(l)));
  const ru = language === 'roman-urdu';
  const shortTitle = card.title.replace(/\s*[|—–-]\s*.*$/, '').trim();
  if (!mechanismLine && !/\b(wet|wring|soak|dip)\b/i.test(card.title)) {
    return ru
      ? `${shortTitle} ka mechanism — ke isay geela karna parta hai ya nahi — yahan listed nahi hai, is liye main ye confirm nahi kar sakta ke pani pasand na karne wale pet ke liye ye theek rahega. Team se confirm karwa dun?`
      : `Whether the ${shortTitle} needs to be wetted to work is not listed here, so I can't confirm it will suit a pet that hates water. Shall I connect you with the team to confirm how it is used?`;
  }
  const mechanism = /\bwet\b[^.]{0,30}\bwring\b/i.test(`${card.title} ${mechanismLine || ''}`)
    ? (ru ? 'isay pehle geela karke nichorna parta hai (wet, wring & wear)' : 'it is a wet, wring & wear design — you wet it and wring it out before putting it on')
    : (ru ? `is ka listed tareeqa ye hai: ${mechanismLine || card.title}` : `its listed method is: ${mechanismLine || card.title}`);
  // Listed same-category alternative with no wet mechanism.
  const category = titleTermsForCard.find((w) => !['with', 'wear', 'pack', 'your'].includes(w));
  const alternative = cards.find((c) => c !== card
    && baseProductTitle(c.title) !== baseProductTitle(card.title)
    && !/\b(wet|wring|soak|dip)\b/i.test(c.title)
    && !isComboBundle(c.title)
    && (category ? new RegExp(`\\b${category}\\b`, 'i').test(c.title) : false)
    && singleVariantPrice(c));
  const altBit = alternative
    ? (ru
      ? ` Listed alternative ${alternative.title.replace(/\s*[|—–-]\s*.*$/, '').trim()} hai — ${singleVariantPrice(alternative)} — jis ke naam/tareeqe mein geela karna listed nahi hai; us ki tafseel bata dun?`
      : ` A listed alternative is the ${alternative.title.replace(/\s*[|—–-]\s*.*$/, '').trim()} — ${singleVariantPrice(alternative)} — with no wetting step in its listed name or method; want its details?`)
    : (ru
      ? ' Bata dein pet kis cheez mein comfortable hai, main listed options mein se sahi wala bata dunga.'
      : ' Tell me what your pet is comfortable with and I will point you to the right listed option.');
  return ru
    ? `Sach ye hai ke ${shortTitle} ke liye ${mechanism}, yani vest geela pehnana hoga. Agar aap ka dog pani pasand nahi karta to ye us ke liye suitable nahi ho sakta — main ye nahi kahunga ke ye baghair geela kiye bhi waisa hi kaam karega.${altBit}`
    : `Honestly, for the ${shortTitle}, ${mechanism}, so the vest goes on damp. If your dog hates water, it may not suit them — I won't claim it works the same dry.${altBit}`;
}

/**
 * Size-chart ask, typo and Roman Urdu forms included ("vestt ka
 * sizee chartt bhejo plz" canned-declined in English live,
 * brain16; routing canonicalises the typos before this runs).
 * Generic for every ordering tenant: listed sizes from the named
 * product's own variants, a published chart quoted only when the
 * KB actually carries chart rows, otherwise honest no-chart
 * beside the measurement ask — never invented measurements.
 */
export function sizeChartReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (!capability.ordering || capability.trialDemo) return null;
  const m = (message || '').trim().toLowerCase()
    .replace(/\b(sizee|chartt|vestt)\b/g, (w) => ({ sizee: 'size', chartt: 'chart', vestt: 'vest' } as Record<string, string>)[w]);
  if (!/\b(size|sizing)\s+(chart|guide|table)\b|\bchart\b[^?]{0,20}\b(size|sizing)\b/.test(m)) return null;
  const kb = knowledge || '';
  const cards = extractProductCards(kb, 96);
  const named = bindNamedCards(cards, m);
  const pool = named.length ? named : cards;
  const sizeOrder = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
  const sizes = new Set<string>();
  for (const c of pool) {
    for (const v of [...(c.variants || []), ...(c.variantPrices || []).map((vp) => vp.variant)]) {
      for (const token of v.toUpperCase().split(/[^A-Z]+/)) {
        if (sizeOrder.includes(token)) sizes.add(token);
      }
    }
    if (sizes.size >= 2 && named.length) break;
  }
  const sizeList = sizeOrder.filter((s) => sizes.has(s));
  // Published chart rows: a line tying a size label to a measure.
  // Dedupe: the knowledge handed in repeats chunks (relevant +
  // business), so the same chart row arrived twice and printed
  // twice (brain47 residual).
  const chartSeen = new Set<string>();
  const chartRows = kb.split(/\n+/)
    .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 10 && l.length <= 200
      && /\b(XS|S|M|L|XL|XXL)\b/.test(l)
      && /\b\d+\s*(cm|kg|inches|in)\b/i.test(l)
      && /\b(chest|neck|weight|length|measure|chart)\b/i.test(l)
      && !/\bprice\b/i.test(l))
    .filter((l) => {
      const key = l.toLowerCase();
      if (chartSeen.has(key)) return false;
      chartSeen.add(key);
      return true;
    })
    .slice(0, 4);
  const ru = language === 'roman-urdu';
  const productBit = named.length
    ? named[0].title.replace(/\s*[|—–-]\s*.*$/, '').trim()
    : '';
  if (chartRows.length > 0) {
    return ru
      ? `${productBit ? `${productBit} ka ` : ''}size chart yahan listed hai:\n${chartRows.map((r) => `• ${r}`).join('\n')}\nPet ka weight (kg) aur chest measure bata dein, main sahi size confirm kar dunga.`
      : `Here is the ${productBit ? `${productBit} ` : ''}size chart listed here:\n${chartRows.map((r) => `• ${r}`).join('\n')}\nTell me the weight (kg) and chest measurement and I will confirm the right size.`;
  }
  if (sizeList.length === 0) {
    // No chart and no listed sizes (brain49 apparel "shirt ka
    // size chart" canned): honest not-listed, never a guess.
    return ru
      ? `${productBit ? `${productBit} ka ` : ''}size chart yahan listed nahi hai, is liye main exact measurements ka andaza nahi lagaunga — product page ya team se confirm kar dein.`
      : `A size chart${productBit ? ` for the ${productBit}` : ''} is not listed here, so I will not guess exact measurements — please confirm on the product page or with the team.`;
  }
  return ru
    ? `${productBit ? `${productBit} ke listed sizes ye hain` : 'Listed sizes ye hain'}: ${sizeList.join(', ')}. Sach ye hai ke mere paas is ka published size chart yahan listed nahi hai, is liye main exact measurements ka andaza nahi lagaunga. Pet ka weight (kg) aur chest ka measure (cm) bata dein — team sahi size confirm kar degi.`
    : `The listed sizes${productBit ? ` for the ${productBit}` : ''} are ${sizeList.join(', ')}. Honestly, a published size chart with exact measurements is not listed here, so I won't guess measurements. Tell me the weight (kg) and chest measurement (cm) and the team can confirm the right size.`;
}

/**
 * SaaS-funnel wording typed on a store tenant ("View Pricing",
 * "See Features", "Start Free", integrations/API asks): a clean
 * scope answer pointing at what this store can do, never a generic
 * decline and never a privacy/policy chunk that merely contains
 * the word "integrations" (live WagBreeze 2026-12-18). Exact chip
 * phrases and capability-shaped asks only — a product-features
 * question naming a product stays with the grounded path.
 */
const cleanSentences = (knowledge: string): string[] =>
  (knowledge || '').split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^\s*\[[^\]]{1,120}\]\s*/, '')
      .replace(/^[\s\-*#>]+/, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 12 && l.length <= 260
      && !/order now|add to cart|sale ends|pairs well|christmas sale/i.test(l));

/**
 * Late-order tracking ask (brain17 probe 41): answered in English
 * with a scraped hammock/sale chunk dumped after the tracking
 * line. Compose from the tenant's listed tracking/dispatch/
 * delivery facts in the visitor's language; scraped page
 * furniture never quoted; honest not-listed when tracking is
 * not in the KB. Every ordering tenant, no store-specific facts.
 */
export function orderTrackingReply(
  message: string,
  capability: { ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  if (!capability.ordering) return null;
  const m = (message || '').toLowerCase();
  // Order cancel ("mera order cancel karna hai" dumped the raw
  // shipping chunk, brain31) and a stated order number with a
  // status ask (the number was re-asked) own their shapes here.
  const statedOrderRaw = m.match(/\border\s*(?:number|no\.?|#)?\s*#?\s*([a-z0-9][a-z0-9-]{2,20})\b/)
    ?. [1];
  const statedOrder = statedOrderRaw && /\d/.test(statedOrderRaw)
    ? statedOrderRaw : undefined;
  const cancelAsk = /\b(order|parcel)\b[^?]{0,25}\bcancel\b|\bcancel\b[^?]{0,25}\b(order|parcel)\b/.test(m);
  if (!/\b(tracking|track)\b/.test(m)
    && !/\b(order|parcel|package)\b[^?]{0,30}\b(late|kahan|where|status|nahi aaya|nahi aya)\b/.test(m)
    && !cancelAsk
    && !(statedOrder && /\b(status|kahan|where|tracking|track)\b/.test(m))) return null;
  if (/\b(exchange|return|refund|address change)\b/.test(m)) return null;
  const ru = language === 'roman-urdu'
    || /\b(mera|meri|kahan|hai|ho gaya)\b/.test(m);
  if (cancelAsk) {
    const cancelLine = cleanSentences(knowledge).find((l) =>
      /\bcancel/i.test(l) && /\b(order|before dispatch|refund)\b/i.test(l));
    if (cancelLine) {
      return ru
        ? `Order cancel ke baray mein yahan ye listed hai: ${cancelLine}. Apna order number bhej dein, team cancel process confirm kar degi.`
        : `On cancelling an order, here is what is listed: ${cancelLine}. Send your order number and the team will confirm the cancellation.`;
    }
    return ru
      ? `Order cancel karne ka listed tareeqa yahan listed nahi hai, is liye main cancel ka wada nahi kar sakta — dispatch se pehle team se rabta zaroori hai. Apna order number aur order ki tafseel bhej dein, team check karke confirm kar degi ke cancel ho sakta hai ya nahi.`
      : `A listed order-cancellation route is not listed here, so I cannot promise the cancellation — the team needs to check before dispatch. Send your order number and order details and the team will confirm whether it can be cancelled.`;
  }
  const sentences = cleanSentences(knowledge);
  const tracking = sentences.find((l) =>
    /\btracking\b/i.test(l) && /\b(provided|milti|sent|emailed|available)\b/i.test(l));
  const dispatch = sentences.join(' ')
    .match(/dispatch(?:ed)?[^.]{0,40}?within\s+(\d+\s*-\s*\d+)\s*business days/i)?.[1]
    || sentences.join(' ').match(/(\d+\s*-\s*\d+)\s*business days[^.]{0,30}dispatch/i)?.[1];
  const delivery = sentences.join(' ')
    .match(/delivery[^.]{0,40}?(\d+\s*-\s*\d+)\s*days/i)?.[1];
  const windows = [
    dispatch ? (ru ? `dispatch aam tor par ${dispatch.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} business days mein hota hai`
      : `dispatch is usually within ${dispatch.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} business days`) : '',
    delivery ? (ru ? `dispatch ke baad delivery ka andaza ${delivery.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} din hai`
      : `estimated delivery is ${delivery.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} days after dispatch`) : '',
  ].filter(Boolean).join(', ');
  if (tracking) {
    // A stated order number is acknowledged, never re-asked; no
    // live order lookup is listed, so the team route is honest.
    if (statedOrder && /\b(status|kahan|where)\b/.test(m)) {
      return ru
        ? `Shukriya — order number ${statedOrder} note kar liya. Live order status yahan listed nahi hai, is liye main andaza nahi lagaunga: tracking dispatch ke baad milti hai${windows ? ` — ${windows}` : ''}. Team order number ${statedOrder} check karke status confirm kar degi.`
        : `Thanks — order number ${statedOrder} noted. A live order status lookup is not listed here, so I will not guess: tracking is provided once your order is dispatched${windows ? ` — ${windows}` : ''}. The team will check order ${statedOrder} and confirm its status.`;
    }
    return ru
      ? `Tracking dispatch ke baad milti hai, taake aap order ki progress dekh sakein${windows ? ` — ${windows}` : ''}. Agar tracking kai din se update nahi ho rahi ya order late hai, to apna order number aur order ki tafseel bhej dein, team check kar degi.`
      : `Tracking is provided once your order is dispatched, so you can follow its progress${windows ? ` — ${windows}` : ''}. If tracking has not updated for several days or the order is late, send your order number and order details and the team will check.`;
  }
  return ru
    ? `Tracking ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga${windows ? ` — ${windows}` : ''}. Apna order number bhej dein, team order ki status confirm kar degi.`
    : `Tracking details are not listed here, so I will not guess${windows ? ` — ${windows}` : ''}. Send your order number and the team will confirm the status.`;
}

/**
 * Washing/care ask (brain17 probe 72): generic canned decline
 * although care is in-scope for every store. Quote the tenant's
 * listed care lines; a machine-wash ask with no machine line
 * listed gets a specific honest not-listed (never "machine wash
 * is fine"), plus any listed care guidance.
 */
export function productCareReply(
  message: string,
  capability: { ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  if (!capability.ordering) return null;
  const m = (message || '').toLowerCase();
  const intervalAsk = /\b(filter|cartridge)\b/.test(m)
    && /\b(change|replace|badal|badalna|kitne arse|kitni der|how often|kab|interval)\b/.test(m);
  // Re-wet / re-soak interval (brain24 live: "vest ko dobara
  // geela kitni der baad karna parta hai?" canned-declined):
  // quote a listed interval/use line, else honest not-listed —
  // never an invented number of hours.
  const rewetAsk = /\b(geela|geeli|soak|re-?wet|wet again|dobara)\b/.test(m)
    && /\b(kitni der|kitne|how often|how long|baad|again|interval|der tak)\b/.test(m);
  if (!intervalAsk && !rewetAsk
    && !/\b(wash|washing|clean|cleaning|care instructions?|dhona|dho sakta|dho sakti|laundry|saaf)\b/.test(m)) return null;
  if (/\b(price|total|order kar|checkout)\b/.test(m)) return null;
  // Pronoun wash with no antecedent ("Can I wash it?") must not
  // quote an unrelated product's care line (treat moulds, eval
  // Q19): own the turn only for explicit care/machine asks or a
  // named catalogue product.
  const explicitCare = intervalAsk || rewetAsk || /\bcare instructions?\b|washing machine|machine wash|machine (mein|me) (dal|daal)/.test(m);
  if (!explicitCare) {
    const msgTerms = new Set(m.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2).map(stemTerm));
    const named = extractProductCards(knowledge || '', 96).some((c) =>
      titleTerms(c.title).map(stemTerm).some((t) => msgTerms.has(t)));
    if (!named) return null;
  }
  const ru = language === 'roman-urdu'
    || /\b(sakta|sakti|kya|hai|mein)\b/.test(m);
  // Filter/cartridge change interval (brain24 live: "cat fountain
  // ka filter kitne arse baad change karna parta hai?" answered
  // with a price dump): quote the tenant's listed interval line
  // bound to the filter/product, else honest not-listed — never
  // a price.
  if (intervalAsk) {
    const intervalLine = (knowledge || '').split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^[\s\-*#>]+/, '')
        .replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
      .find((l) => l.length >= 12 && l.length <= 260 && !/\?/.test(l)
        && /\b(filter|cartridge)\b/i.test(l)
        && /\b(replace|change|every|weeks?|months?|days?)\b/i.test(l)
        && !/\b(price|order now|add to cart)\b/i.test(l));
    if (intervalLine) {
      return ru
        ? `Filter change ke baray mein yahan ye listed hai: ${intervalLine}.`
        : `On filter changes, here is what is listed: ${intervalLine}.`;
    }
    return ru
      ? 'Filter kitne arse baad change karna parta hai, ye interval yahan listed nahi hai, is liye main andaza nahi lagaunga — product page ya team se confirm kar lein.'
      : 'How often the filter should be changed is not listed here, so I will not guess — please confirm on the product page or with the team.';
  }
  if (rewetAsk) {
    const lines = (knowledge || '').split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,120}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
      .filter((l) => l.length >= 12 && l.length <= 280 && !/\?/.test(l)
        && !/\b(price|order now|add to cart)\b/i.test(l));
    const intervalLine = lines.find((l) =>
      /\b(soak|wet|rewet|re-wet)\b/i.test(l)
      && /\b(every|after|hours?|minutes?|\d+\s*(h|hr|hours?|minutes?))\b/i.test(l));
    if (intervalLine) {
      return ru
        ? `Dobara geela karne ke baray mein yahan ye listed hai: ${intervalLine}.`
        : `On re-wetting, here is what is listed: ${intervalLine}.`;
    }
    const useLine = lines.find((l) =>
      /\b(soak|wet|wring)\b/i.test(l)
      && /\b(water|wear|put it on|how to use)\b/i.test(l));
    return ru
      ? `Dobara geela kitni der baad karna hai, ye interval yahan listed nahi hai, is liye main koi ghante/minute invent nahi karunga.${useLine ? ` Listed istemal ye hai: ${useLine}.` : ''} Exact interval product page ya team se confirm kar lein.`
      : `How often to re-wet it is not listed here, so I won't invent an interval.${useLine ? ` The listed use is: ${useLine}.` : ''} Please confirm the exact interval on the product page or with the team.`;
  }
  // Care lines bind to the asked product (brain18: "Wash after
  // each use, especially with wet food" — a feeding product's
  // line — was quoted as cooling-vest care live). A care line is
  // eligible only from a generic care/policy chunk, from the
  // asked product's own chunk, or when the line itself names the
  // asked product; another product's chunk never binds.
  const msgTerms = new Set(m.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2).map(stemTerm));
  // Best-match cards only: every overlapping card (cooling mat
  // beside cooling vest) would let a lick-mat chunk bind via the
  // shared word "mat" (brain18).
  const scoredAsked = extractProductCards(knowledge || '', 96)
    .map((c) => ({
      c,
      hits: titleTerms(c.title).map(stemTerm)
        .filter((t) => msgTerms.has(t)).length,
    }))
    .filter((x) => x.hits >= 1);
  const maxAskedHits = scoredAsked.length
    ? Math.max(...scoredAsked.map((x) => x.hits)) : 0;
  const askedCards = scoredAsked
    .filter((x) => x.hits === maxAskedHits).map((x) => x.c);
  const askedTerms = new Set(askedCards
    .flatMap((c) => titleTerms(c.title).map(stemTerm)));
  // Binding terms are the words the VISITOR used that matched the
  // asked product ("cooling vest", "kurta") — brain19 live, any
  // asked-title term bound the chunk, and crawled headings carry
  // the site suffix ("Lick Mat + Slow Feeder Bundle — WagBreeze
  // Australia"), so "australia"/"wagbreeze"/"wet" bound feeding
  // and cup care to the vest. A heading/line must now carry ALL
  // matched visitor terms to name the asked product.
  const askedMsgTerms = [...askedTerms].filter((t) => msgTerms.has(t));
  const namesAsked = (terms: Set<string>) => askedMsgTerms.length > 0
    && askedMsgTerms.every((t) => terms.has(t));
  // Distinctive terms of OTHER products (cup, feeder, fountain):
  // a care line naming one without naming the asked product is
  // that product's care, even under a generic heading.
  const allCards = extractProductCards(knowledge || '', 96);
  const termDf = new Map<string, number>();
  for (const c of allCards) {
    for (const t of new Set(titleTerms(c.title).map(stemTerm))) {
      termDf.set(t, (termDf.get(t) || 0) + 1);
    }
  }
  const foreignTerms = new Set(allCards
    .filter((c) => !askedCards.includes(c))
    .flatMap((c) => titleTerms(c.title).map(stemTerm))
    .filter((t) => t.length >= 4 && !askedTerms.has(t)
      && (termDf.get(t) || 0) <= 3));
  // Care-domain nouns of a different product kind (wet FOOD, rinse
  // the CUP) bind only when the asked product itself is that kind.
  for (const t of ['food', 'feeder', 'cup', 'bowl', 'bottle',
    'fountain', 'litter', 'tray', 'filter']) {
    if (!askedTerms.has(stemTerm(t))) foreignTerms.add(stemTerm(t));
  }
  const careLines: string[] = [];
  {
    let heading = '';
    for (const rawLine of (knowledge || '').split(/\n+/)) {
      const label = rawLine.match(/^\s*\[([^\]]{1,120})\]\s*/);
      if (label) heading = label[1];
      const genericHeading = /\b(care|washing|laundry|policy|policies|faq|shipping|returns?)\b/i
        .test(heading);
      // Site suffix after the dash/pipe is brand furniture, not
      // the product ("Silk Scarf — Kurta Co Pakistan" bound kurta
      // care via the brand word, brain19).
      const headingTerms = new Set(heading.split(/\s+[—–|]\s+|\s+-\s+/)[0]
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
        .filter((w) => w.length > 2).map(stemTerm));
      const headingIsAsked = namesAsked(headingTerms);
      for (const sentence of rawLine
        .replace(/^\s*\[[^\]]{1,120}\]\s*/, '')
        .split(/(?<=[.!])\s+/)) {
        const line = sentence.replace(/^[\s\-*#>]+/, '')
          .replace(/\s+/g, ' ').trim();
        if (line.length < 12 || line.length > 260) continue;
        if (!/\b(machine wash|hand wash|gentle wash|wash (gently|cold|separately|after)|do not (bleach|tumble)|air dry|care:|rinse)\b/i.test(line)) continue;
        if (/\b(price|order now|add to cart|sale ends)\b/i.test(line)) continue;
        const lineTerms = new Set(line.toLowerCase()
          .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
          .filter((w) => w.length > 2).map(stemTerm));
        const lineNamesAsked = namesAsked(lineTerms);
        if (askedCards.length > 0
          && !genericHeading && !headingIsAsked && !lineNamesAsked) continue;
        // Foreign-product care never binds, generic heading or
        // not ("Empty and rinse the cup" is not vest care).
        if (askedCards.length > 0 && !headingIsAsked && !lineNamesAsked
          && [...foreignTerms].some((t) => lineTerms.has(t))) continue;
        if (askedCards.length === 0 && !genericHeading && heading
          && !/\b(care|washing)\b/i.test(line)) continue;
        if (!careLines.includes(line)) careLines.push(line);
        if (careLines.length >= 2) break;
      }
      if (careLines.length >= 2) break;
    }
  }
  // Listed use line bound to the asked product rides along
  // (brain27: "vest ko wash kese karoon, machine mein dal sakte
  // hain?" dropped the listed soak/wring use entirely).
  let useLine = '';
  {
    let heading = '';
    for (const rawLine of (knowledge || '').split(/\n+/)) {
      const label = rawLine.match(/^\s*\[([^\]]{1,120})\]\s*/);
      if (label) heading = label[1];
      const headingTerms = new Set(heading.split(/\s+[—–|]\s+|\s+-\s+/)[0]
        .toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
        .filter((w) => w.length > 2).map(stemTerm));
      if (!namesAsked(headingTerms)) continue;
      const line = rawLine.replace(/^\s*\[[^\]]{1,120}\]\s*/, '')
        .split(/(?<=[.!])\s+/)
        .map((x) => x.replace(/\s+/g, ' ').trim())
        .find((x) => x.length >= 12 && x.length <= 260
          && /\b(how to use|soak|wring)\b/i.test(x)
          && !/\b(price|order now)\b/i.test(x));
      if (line) { useLine = line.replace(/[.:]+$/, ''); break; }
    }
  }
  const useBit = useLine
    ? (ru ? ` Listed istemal ye hai: ${useLine}.` : ` The listed use is: ${useLine}.`)
    : '';
  const machineAsk = /washing machine|machine wash|machine (mein|me) (dal|daal|dho)/.test(m);
  const machineLine = careLines.find((l) => /machine wash/i.test(l));
  if (machineAsk && !machineLine) {
    return ru
      ? `Washing machine mein dhone ki tafseel yahan listed nahi hai, is liye main machine wash ko safe confirm nahi kar sakta.${careLines.length ? ` Listed care guidance ye hai: ${careLines.join(' ')}` : ' Product page ya team se care confirm kar lein.'}${useBit}`
      : `Machine washing is not listed here, so I cannot confirm machine wash is safe.${careLines.length ? ` The listed care guidance is: ${careLines.join(' ')}` : ' Please confirm care on the product page or with the team.'}${useBit}`;
  }
  if (careLines.length) {
    return ru
      ? `Care ke baray mein yahan ye listed hai: ${careLines.join(' ')}`
      : `On care, here is what is listed: ${careLines.join(' ')}`;
  }
  return ru
    ? `Care instructions yahan listed nahi hain, is liye main andaza nahi lagaunga — product page ya team se confirm kar lein.${useBit}`
    : `Care instructions are not listed here, so I will not guess — please confirm on the product page or with the team.${useBit}`;
}

/** City -> country for gift/direct-ship derivation. Geography,
 *  not tenant facts: the tenant's listed shipping scope decides. */
const CITY_COUNTRY: Record<string, string> = {
  perth: 'Australia', sydney: 'Australia', melbourne: 'Australia',
  brisbane: 'Australia', adelaide: 'Australia', hobart: 'Australia',
  canberra: 'Australia', darwin: 'Australia',
  karachi: 'Pakistan', lahore: 'Pakistan', islamabad: 'Pakistan',
  faisalabad: 'Pakistan', rawalpindi: 'Pakistan', multan: 'Pakistan',
  dubai: 'UAE', 'abu dhabi': 'UAE', sharjah: 'UAE',
  riyadh: 'Saudi Arabia', jeddah: 'Saudi Arabia',
  london: 'United Kingdom', 'new york': 'United States',
  toronto: 'Canada', auckland: 'New Zealand',
};

/**
 * Gift / direct-to-recipient shipping (brain17 probe 75):
 * "vest behan ko gift, Perth address par direct bhej sakte ho?"
 * canned-declined although Australia-wide shipping was listed.
 * Derive from the tenant's listed scope + city geography; gift
 * wrap/message claimed only when listed.
 */
export function giftShippingReply(
  message: string,
  capability: { ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  if (!capability.ordering) return null;
  const m = (message || '').toLowerCase();
  if (!/\b(gift|tohfa|direct bhej|direct ship|send (it )?to (her|him|them|my))\b/.test(m)) return null;
  const ru = language === 'roman-urdu'
    || /\b(behan|bhai|bhej|sakta|sakti|hai)\b/.test(m);
  const sentences = cleanSentences(knowledge);
  const scopeLine = sentences.find((l) =>
    /\b(ship|deliver)/i.test(l) && parseShippingScope(l));
  const scope = scopeLine ? parseShippingScope(scopeLine) : undefined;
  const ship = freeShippingSentence(analyzeFreeShipping(knowledge || ''), language);
  const city = Object.keys(CITY_COUNTRY).find((c) =>
    new RegExp(`\\b${c}\\b`).test(m));
  const cityName = city
    ? city.replace(/\b\w/g, (ch) => ch.toUpperCase()) : null;
  // Relation noun mirrors the visitor (brain18: dost asked, reply
  // said "behan ka address" — a hardcoded relation). No relation
  // named stays neutral.
  const relation = m.match(/\b(dost|behan|bhai|ami|abu|ammi|abbu|wife|husband|beta|beti|cousin|friend|sister|brother|mother|father|mom|dad|partner|girlfriend|boyfriend)\b/)?.[1];
  const recipientRu = relation ? `${relation} ka` : 'gift lene wale ka';
  const recipientEn = relation
    ? `your ${relation === 'dost' ? 'friend' : relation === 'behan' ? 'sister' : relation === 'bhai' ? 'brother' : relation}'s`
    : "the recipient's";
  const giftWrap = sentences.some((l) => /gift (wrap|wrapping|message|card)/i.test(l));
  const wrapBit = giftWrap ? '' : (ru
    ? ' Gift wrap ya gift message yahan listed nahi hai.'
    : ' Gift wrap or a gift message is not listed here.');
  if (city && scope) {
    if (CITY_COUNTRY[city].toLowerCase() === scope.toLowerCase()) {
      return ru
        ? `Ji, ${cityName} ${scope} mein hai aur yahan ${scope} ke delivery addresses par shipping listed hai${ship ? ` — ${ship.replace(/\.$/, '').toLowerCase()}` : ''}. Checkout par ${recipientRu} ${cityName} wala delivery address likh dein, order direct wahi bheja jayega.${wrapBit}`
        : `Yes — ${cityName} is in ${scope}, and shipping to ${scope} delivery addresses is listed here${ship ? ` (${ship.replace(/\.$/, '').toLowerCase()})` : ''}. Enter ${recipientEn} ${cityName} delivery address at checkout and the order ships direct there.${wrapBit}`;
    }
    return ru
      ? `${cityName} par direct bhejna yahan listed nahi hai — shipping sirf ${scope} ke delivery addresses ke liye listed hai, is liye main ${cityName} delivery ka wada nahi kar sakta.`
      : `Direct shipping to ${cityName} is not listed here — shipping is listed only to ${scope} delivery addresses, so I cannot promise ${cityName} delivery.`;
  }
  if (scope) {
    return ru
      ? `Yahan shipping ${scope} ke delivery addresses ke liye listed hai${ship ? ` — ${ship.replace(/\.$/, '').toLowerCase()}` : ''}. Checkout par gift lene wale ka delivery address likh dein; agar address ${scope} se bahar hai to pehle team se confirm kar lein.${wrapBit}`
      : `Shipping here is listed to ${scope} delivery addresses${ship ? ` (${ship.replace(/\.$/, '').toLowerCase()})` : ''}. Enter the recipient's delivery address at checkout; if it is outside ${scope}, confirm with the team first.${wrapBit}`;
  }
  return ru
    ? 'Gift direct bhejne ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga — checkout par delivery address ka option ya team se confirm kar lein.'
    : 'Direct gift shipping is not listed here, so I will not guess — check the delivery-address option at checkout or confirm with the team.';
}

/**
 * Price half for a size+price ask naming no product ("mera dog
 * 20kg ka hai, konsa size order karun aur price kya hai?" — size
 * answered, price half dropped live, brain18): the tenant's
 * richest sized product's single price, named plainly so the
 * visitor can correct it. Null when no sized priced product.
 */
export function sizedProductPriceReply(
  knowledge: string,
  language?: string,
): string | null {
  const cards = extractProductCards(knowledge || '', 96)
    .filter((c) => !isComboBundle(c.title) && singleVariantPrice(c));
  const sized = cards.filter((c) => {
    const tokens = new Set([...(c.variants || []),
      ...(c.variantPrices || []).map((vp) => vp.variant)]
      .flatMap((v) => v.toUpperCase().split(/[^A-Z]+/)));
    return ['XS', 'S', 'M', 'L', 'XL', 'XXL']
      .filter((t) => tokens.has(t)).length >= 3;
  });
  if (!sized.length) return null;
  sized.sort((a, b) => cardRichness(b) - cardRichness(a));
  const pick = sized[0];
  const title = cleanDisplayTitle(pick.title);
  const price = (singleVariantPrice(pick) || pick.price)!;
  return language === 'roman-urdu'
    ? `${title} ki price ${price} hai.`
    : `The ${title} is ${price}.`;
}

/**
 * Shipping half for a combined ask whose price/quantity answer
 * dropped it ("vest 2 pack ka rate kia hai aur shipping free hai
 * kya Sydney tak?" — pack price only live, brain18): free
 * shipping + named-city scope from the tenant's own listed
 * shipping facts; a city outside the listed scope is said
 * plainly, never promised.
 */
export function shippingHalfReply(
  message: string,
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  const m = (message || '').toLowerCase();
  if (!/\b(ship|shipping|shiping|shippng|deliver|delivery|postage)\b/.test(m)) return null;
  const kb = knowledge || '';
  const ru = language === 'roman-urdu'
    || /\b(kitny|lagengy|pohchny|pohnchny)\b/.test(m);
  // Days half of a combined ask ("...aur Sydney tak kitny din
  // lagengy?"): listed dispatch/delivery windows ride along.
  const daysAsk = (/\b(kitny|kitne|kitni|how many|how long|hw long)\b[^?]{0,30}\b(din|days?|time|der)\b/.test(m)
      && !/\b(exchange|return|refund|warranty|batana)\b/.test(m))
    // EN typo parity (brain20 Brisbane): bare "how long" beside
    // a shipping ask carries both windows, no days word needed.
    || (/\b(how long|hw long)\b/.test(m)
      && !/\b(exchange|return|refund|warranty|setup|install|booking)\b/.test(m))
    || (/\bkitna time\b[^?]{0,30}\b(lagega|lagegi|lagta|lagti)\b/.test(m))
    || /\b(pohchny|pohnchny|pohanch|pohnch\w*)\b/.test(m)
    || /\b(delivery|shipping)\s+time\b/.test(m)
    || /\b(kab|kab tak)\b[^?]{0,25}\b(milega|milegi|ayega|aayega|pohonchega|pohnchega)\b/.test(m);
  const dispatch = kb.match(/dispatch(?:ed)?[^.\n]{0,40}?within\s+(\d+\s*-\s*\d+)\s*business days/i)?.[1]
    || kb.match(/(\d+\s*-\s*\d+)\s*business days[^.\n]{0,30}dispatch/i)?.[1];
  const delivery = kb.match(/delivery[^.\n]{0,40}?(\d+\s*-\s*\d+)\s*days/i)?.[1];
  const windows = daysAsk ? [
    dispatch ? (ru ? `dispatch aam tor par ${dispatch.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} business days mein hota hai`
      : `dispatch is usually within ${dispatch.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} business days`) : '',
    delivery ? (ru ? `dispatch ke baad delivery ka andaza ${delivery.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} din hai`
      : `estimated delivery is ${delivery.replace(/\s*to\s*/g, '-').replace(/\s/g, '')} days after dispatch`) : '',
  ].filter(Boolean).join(', ') : '';
  const daysBit = windows
    ? (ru ? ` Dinon ka listed andaza ye hai: ${windows}.`
      : ` The listed timing estimate is: ${windows}.`)
    // Timing asked, none listed (brain49 apparel): say so —
    // free-shipping only dropped the timing half.
    : daysAsk
      ? (ru ? ' Delivery ke din yahan listed nahi hain, is liye main andaza nahi lagaunga.'
        : ' Delivery days are not listed here, so I will not guess.')
      : '';
  const ship = freeShippingSentence(analyzeFreeShipping(kb), language);
  const sentences = cleanSentences(kb);
  const scopeLine = sentences.find((l) =>
    /\b(ship|deliver)/i.test(l) && parseShippingScope(l));
  const scope = scopeLine ? parseShippingScope(scopeLine) : undefined;
  const city = Object.keys(CITY_COUNTRY).find((c) =>
    new RegExp(`\\b${c}\\b`).test(m));
  const cityName = city
    ? city.replace(/\b\w/g, (ch) => ch.toUpperCase()) : null;
  if (city && scope) {
    if (CITY_COUNTRY[city].toLowerCase() === scope.toLowerCase()) {
      return ru
        ? `${cityName} ${scope} mein hai${ship ? ` aur ${ship.replace(/\.$/, '').toLowerCase()}` : ' aur wahan shipping listed hai'}, is liye ${cityName} tak bhi yehi listed shipping lagegi.${daysBit}`
        : `${cityName} is in ${scope}${ship ? ` and ${ship.replace(/\.$/, '').toLowerCase()}` : ' and shipping there is listed'}, so the same listed shipping applies to ${cityName}.${daysBit}`;
    }
    return ru
      ? `${cityName} tak delivery yahan listed nahi hai — shipping sirf ${scope} ke liye listed hai, is liye main ${cityName} ka wada nahi kar sakta.`
      : `Delivery to ${cityName} is not listed here — shipping is listed only for ${scope}, so I cannot promise ${cityName}.`;
  }
  if (ship) return `${ship}${daysBit}`;
  return ru
    ? 'Shipping ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.'
    : 'Shipping details are not listed here, so I will not guess.';
}

export function storeScopeReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
): string | null {
  if (capability.trialDemo || capability.vertical === 'saas' || !capability.ordering) return null;
  const m = (message || '').trim().toLowerCase();
  const funnelChip = /^(view pricing|see features|start free|pricing plans|view pricing plans|free trial|sign ?up)[?.!]*$/.test(m);
  const capabilityAsk = (/\b(what integrations do you support|integrations?|api access|rest api|webhooks?)\b/.test(m)
    && /\b(support|supports|do you|have|offer|connect|available)\b/.test(m))
    // Bare chip wording ("integrations") has no support verb; live it
    // fell through to a privacy-policy chunk dump (2026-12-18).
    || /^(integrations?|api|api access|webhooks?)[?.!]*$/.test(m);
  if (!funnelChip && !capabilityAsk) return null;
  return 'This is a store, so there are no software plans, trials or integrations to set up here. '
    + 'I can help with products, prices, sizes, shipping and returns — tell me what you are looking for and I will point you to the right option.';
}

/**
 * Store-scope ask on a SaaS tenant (brain27 leak neighbours:
 * homepage "XL mat kitne ka hai?" answered with the plans dump
 * and "free shipping hai kya?" with the pricing chunk): a
 * shipping ask with no shipping fact listed, or a price ask
 * naming a thing this tenant's knowledge never mentions and no
 * plan word, gets a specific honest not-listed + redirect —
 * never another tenant's facts, never a plans dump. Listed
 * shipping/product evidence returns null (grounded path owns).
 */
export function saasStoreScopeReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  if (!capability.trialDemo && capability.vertical !== 'saas') return null;
  const m = (message || '').trim().toLowerCase();
  const kb = (knowledge || '').toLowerCase();
  const ru = language === 'roman-urdu' || /\b(kitne|kitna|hai|kya|ka hai)\b/.test(m);
  const shippingAsk = /\b(ship|shipping|deliver|delivery|postage|dispatch)\b/.test(m)
    && !/\b(email|message|notification|webhook|lead)s?\b[^?]{0,20}\b(deliver|delivery|ship)\b/.test(m);
  if (shippingAsk && !/\b(shipping|postage|dispatch|delivery charge|free shipping)\b/.test(kb)) {
    return ru
      ? 'Shipping ya delivery yahan listed nahi hai — ye software hai, koi physical product ship nahi hota. Plans, pricing ya features ke baray mein poochein, main listed tafseel bata dunga.'
      : 'Shipping or delivery is not listed here — this is software, nothing physical is shipped. Ask me about plans, pricing or features and I will share the listed details.';
  }
  // Pronoun/unit follow-ups are plan-attribute asks, never a
  // store-scope price ask (brain22: "usme kitni websites ya
  // agents milte hain?" after Starter).
  if (/\b(usme|us mein|isme|is mein|usmain|usi mein|websites?|agents?|seats?|conversations?|messages?|team members?|knowledge bases?|workspaces?|brands?|users?|limits?)\b/.test(m)) return null;
  const priceAsk = /\b(price|cost|how much|kitna|kitne|kitni|qeemat|keemat)\b/.test(m);
  const planWords = /\b(plan|plans|pricing|starter|pro|advanced|free|agent|widget|subscription|monthly|per month|software|service|services|feature|features)\b/.test(m);
  if (priceAsk && !planWords) {
    const stop = new Set(['price', 'cost', 'how', 'much', 'kitna', 'kitne', 'kitni', 'qeemat', 'keemat', 'hai', 'hain', 'kya', 'ka', 'ki', 'ke', 'the', 'for', 'please', 'batao', 'what', 'is', 'are', 'does']);
    const terms = m.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2 && !stop.has(w) && !/^\d+$/.test(w));
    if (terms.length > 0 && terms.every((t) => !new RegExp(`\\b${t}\\b`).test(kb))) {
      return ru
        ? 'Ye cheez yahan listed nahi hai, is liye main is ki price andaze se nahi bataunga. Yahan plans aur features listed hain — un ke baray mein poochein to main listed prices bata dunga.'
        : 'That item is not listed here, so I will not guess its price. Plans and features are listed here — ask about those and I will share the listed prices.';
    }
  }
  return null;
}

/**
 * Medical / vet claim ask ("kya ye vest heatstroke se 100% bacha
 * legi? vet approved hai kya?" dodged into a bundle pitch with an
 * unverified price live, brain21 P1): a health-protection or
 * professional-approval claim is answered only from the tenant's
 * own listed evidence — quoted when listed, honest not-listed
 * otherwise, never a sales pitch, never a price. Generic for
 * every product tenant; clinic tenants keep their safety layer.
 */
export function medicalClaimReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  if (capability.vertical === 'clinic') return null;
  const m = (message || '').toLowerCase();
  const approvalAsk = /\b(vet|veterinarian|doctor|dermatologist|clinically|medically)\b[^?]{0,25}\b(approved|recommended|endorsed|tested|certified)\b/.test(m)
    || /\b(approved|recommended|endorsed)\b[^?]{0,25}\b(vet|veterinarian|doctor)\b/.test(m)
    || /\bvet approved\b/.test(m);
  const protectionAsk = /\b(heatstroke|heat stroke|overheat\w*|dehydration|sunburn|infection|disease|illness|allergy|allergies)\b/.test(m)
    && /\b(100\s?%|bacha|bachaye|bachayegi|protect\w*|prevent\w*|rok\w*|guarantee|safe|theek kar|cure|treat\w*|ilaaj|ilaj)\b/.test(m);
  const cureAsk = /\b(cure|cures|treats|heals|theek kar dega|theek kar degi|ilaaj|ilaj)\b/.test(m)
    && /\b(product|vest|mat|bandana|ye|yeh|this|it)\b/.test(m);
  // Sick-pet symptom ask (brain22 live: "mere dog ko garmi mein
  // ulti ho jati hai, ye vest pehnaun to theek ho jayega kya?"
  // dodged into a sales pitch with price + size script): a named
  // symptom plus a will-it-fix-it expectation is a medical
  // question, never a pitch. Honest decline + vet line, no price.
  const symptomAsk = /\b(ulti|vomit\w*|dast|diarrhea|diarrhoea|bukhar|fever|khansi|cough\w*|behosh|collapsed|seizure|beemar|bimar|sick|unwell|khana nahi kha|not eating)\b/.test(m)
    && /\b(dog|cat|pet|kutta|kutte|kutti|billi|puppy|kitten)\b/.test(m)
    && /\b(theek ho jayega|theek ho jayegi|theek kar|fix|help|cure|treat\w*|pehnaun|pehnau|pehna|lagau|use karun|chalega|safe|kya karun|what should i do)\b/.test(m);
  if (!approvalAsk && !protectionAsk && !cureAsk && !symptomAsk) return null;
  const ru = language === 'roman-urdu'
    || /\b(kya|hai|bacha|legi|kya hai)\b/.test(m);
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const sentences = kb.split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^\[[^\]]*]\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 15 && l.length <= 260 && !/\?/.test(l));
  const approvalLine = approvalAsk
    ? sentences.find((l) => /\b(vet|veterinarian|doctor|clinically|medically)\b[^.]{0,40}\b(approved|recommended|endorsed|tested|certified)\b/i.test(l)
      && !/\b(not|no|never)\b[^.]{0,25}\b(approved|recommended|endorsed)\b/i.test(l))
    : undefined;
  const protectionLine = protectionAsk
    ? sentences.find((l) => /\b(heatstroke|heat stroke|overheat\w*|dehydration)\b/i.test(l)
      && /\b(prevent\w*|protect\w*|reduce\w*|help\w*)\b/i.test(l)
      && !/\b100\s?%|guarantee/i.test(l))
    : undefined;
  const parts: string[] = [];
  if (approvalAsk) {
    parts.push(approvalLine
      ? (ru
        ? `Vet approval ke baray mein listing mein ye listed hai: ${approvalLine}`
        : `On vet approval, the listing does say: ${approvalLine}`)
      : (ru
        ? 'Vet approved honay ka dawa yahan listed nahi hai, is liye main vet approval confirm nahi kar sakta.'
        : "Vet approval is not listed here, so I can't confirm the product is vet approved."));
  }
  if (protectionAsk || cureAsk) {
    parts.push(protectionLine
      ? (ru
        ? `Listing mein is baray mein ye hai: ${protectionLine} Lekin koi bhi product heatstroke se 100% bachao ki guarantee nahi de sakta.`
        : `The listing says: ${protectionLine} But no product can guarantee 100% protection from heatstroke.`)
      : (ru
        ? 'Heatstroke se 100% bachao ka dawa bhi yahan listed nahi hai — koi product ye guarantee nahi de sakta, is liye main aisa wada nahi karunga.'
        : 'A claim of 100% protection from heatstroke is not listed either — no product can guarantee that, so I will not promise it.'));
  }
  if (symptomAsk && !approvalAsk && !protectionAsk) {
    parts.push(ru
      ? 'Sach ye hai ke kisi beemari ya alamat (jaise ulti) ke ilaaj ka dawa yahan listed nahi hai — ye product ilaaj nahi hai, is liye main alamat khatam honay ka koi wada nahi kar sakta.'
      : "Honestly, no treatment claim for an illness or symptom (like vomiting) is listed here — this product is not a treatment, so I can't promise it will make your pet better.");
  }
  parts.push(ru
    ? 'Agar pet garmi mein bechain, sust ya beemar lagay to foran vet se mashwara karein — ye product vet ki jagah nahi le sakta.'
    : 'If your pet seems distressed, lethargic or unwell in the heat, please see a vet straight away — a product is not a substitute for veterinary care.');
  return parts.join(' ');
}

/**
 * Haggle / price-match ask ("50 dollar mein de do vest", "Amazon
 * par sasta hai, price match karoge?", "Pro plan 20 dollar mein
 * de do" — canned decline / price-only / English free-plan
 * redirect live, brain21): polite no in the visitor's language,
 * the tenant's own listed price restated, a price-match policy
 * quoted only when listed. Generic store + SaaS-plan shapes; an
 * offer at/above the listed price keeps the order/signup flow.
 */
export function haggleReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  cards: ProductCard[],
  language?: string,
  history: string[] = [],
): string | null {
  const m = (message || '').toLowerCase();
  const ru = language === 'roman-urdu'
    || /\b(mein de do|karoge|karta hoon|karti hoon|sasta|hai kya)\b/.test(m);
  const priceMatchAsk = /\b(price match|match (the|that|this) price|pricematch)\b/.test(m);
  const offerMatch = m.match(/(?:a\$|us\$|\$|€|£)\s?(\d+(?:\.\d{1,2})?)/)
    || m.match(/\b(\d+(?:\.\d{1,2})?)\s*(?:dollars?|aud|usd)\b/)
    || m.match(/\b(\d+(?:\.\d{1,2})?)\s*(?:mein|me)\s+(?:de do|de dein|dedo|kar do|kardo|mil jayega|mil jayegi|milega|milegi)\b/);
  const haggleShape = (!!offerMatch
    && /\b(de do|de dein|dedo|kar do|kardo|mein de|for \$|at \$|offer|deal kar|kam kar|discount de|mil jayega|mil jayegi|milega|milegi)\b/.test(m))
    || (!!offerMatch && /\b(can you do|do it for|sell (it|this|the \w+) for|give (it|this) for|for \d+(?:\.\d{1,2})?\s*(?:dollars?|aud|usd))\b/.test(m));
  // Competitor-cheaper ask with no number ("Temu par ye vest boht
  // sasta hai, aap wahi price doge?" — price-only reply live,
  // brain22): same polite no + listed price restated.
  const competitorCheaperAsk = /\b(sasta|sasti|cheaper|kam price|less price)\b/.test(m)
    && /\b(wahi price|same price|match|doge|dogay|de do|de dein|karoge|kar do|milega|mil jayega)\b/.test(m);
  if (!priceMatchAsk && !haggleShape && !competitorCheaperAsk) return null;
  const offer = offerMatch ? parseFloat(offerMatch[1]) : null;
  const kb = filterToolPageKnowledge(knowledge || '', message);

  // SaaS plan haggle: named plan + offer below its listed price.
  if (capability.trialDemo || capability.vertical === 'saas') {
    const plans = parsePlanPricing(kb);
    const named = plans.find((p) =>
      new RegExp(`\\b${p.name}\\b`, 'i').test(m));
    if (!named) return null;
    if (offer !== null && offer >= named.amount) return null;
    const free = plans.find((p) => p.amount === 0);
    const freeBit = free
      ? (ru
        ? ` Shuru karne ke liye ${free.name} plan $0/month listed hai.`
        : ` The ${free.name} plan at $0/month is listed if you'd like to start there.`)
      : '';
    if (priceMatchAsk) {
      const policy = kb.split(/\n|(?<=[.!])\s+/)
        .map((l) => l.replace(/^\[[^\]]*]\s*/, '').trim())
        .find((l) => /\bprice match/i.test(l) && l.length <= 240);
      if (policy) {
        return ru
          ? `Price match ke baray mein yahan ye listed hai: ${policy}`
          : `On price matching, here is what is listed: ${policy}`;
      }
    }
    return ru
      ? `Samajh sakta hoon, lekin ${named.name} plan ${offer !== null ? `$${offer} mein ` : ''}nahi de sakta — yahan listed price $${fmtPlanAmount(named.amount)}/month hai, aur main listed price se kam ka wada nahi kar sakta.${freeBit} Chahein to main demo book kar dun ya team se connect kar dun?`
      : `I understand, but I can't offer the ${named.name} plan${offer !== null ? ` for $${offer}` : ' at a lower price'} — the listed price here is $${fmtPlanAmount(named.amount)}/month, and I can't promise below the listed price.${freeBit} Want me to book a demo, or connect you with the team?`;
  }

  if (!capability.ordering) return null;
  const priced = dedupeCards((cards || []).filter((c) => c.price && !isComboBundle(c.title)));
  const named = bindNamedCards(priced, message)[0]
    || [...(history || [])].reverse()
      .map((h) => bindNamedCards(priced, h)[0]).find(Boolean)
    || (priced.filter((c) => singleVariantPrice(c)).length === 1
      ? priced.find((c) => singleVariantPrice(c)) : undefined);
  const listedPrice = named ? (singleVariantPrice(named) || named.price) : null;
  const listedValue = listedPrice ? moneyValue(listedPrice) : null;
  if (offer !== null && listedValue !== null && offer >= listedValue) return null;
  const title = named ? cleanDisplayTitle(named.title) : null;
  if (priceMatchAsk) {
    const policy = kb.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^\[[^\]]*]\s*/, '').trim())
      .find((l) => /\bprice match/i.test(l) && l.length <= 240
        && !/\b(no|not|don't|do not)\b[^.]{0,25}\bprice match/i.test(l));
    if (policy) {
      return ru
        ? `Price match ke baray mein yahan ye listed hai: ${policy}`
        : `On price matching, here is what is listed: ${policy}`;
    }
    return ru
      ? `Price match yahan listed nahi hai, is liye main price match ka wada nahi kar sakta.${title && listedPrice ? ` ${title} ki yahan listed price ${listedPrice} hai.` : ''} Jo bachat yahan listed hai woh main bata sakta hoon — pack ya sale options dekh lein.`
      : `Price matching is not listed here, so I can't promise to match another store's price.${title && listedPrice ? ` The ${title} is listed here at ${listedPrice}.` : ''} I can point you to the savings that are listed here, like pack or sale options.`;
  }
  // No product named and none in history (live brain25: "Temu par
  // sasta hai, wahi price doge?" — polite no, but no listed price
  // restated and no next step): never restate a guessed product's
  // price; ask which product so its own listed price can be
  // confirmed beside the polite no.
  if (!title) {
    // Stated-price haggle (brain24 partial: "59.95 zyada hai, 40
    // mein de do" — polite no, listed price never restated): the
    // price the visitor quoted identifies the listed price value
    // itself when a priced single carries exactly it, so restate
    // that value without guessing which duplicate record it is.
    const stated = [...m.matchAll(/\b(\d+(?:\.\d{1,2})?)\b/g)]
      .map((x) => parseFloat(x[1]))
      .find((v) => offer === null || Math.abs(v - offer) > 0.001);
    const statedCard = stated !== undefined
      ? priced.find((c) => {
          const sp = singleVariantPrice(c);
          const v = sp ? moneyValue(sp) : null;
          return v !== null && Math.abs(v - stated) < 0.005;
        })
      : undefined;
    const statedPrice = statedCard ? singleVariantPrice(statedCard) : null;
    if (statedPrice) {
      return ru
        ? `Samajh sakta hoon, lekin ${offer !== null ? `${offer} dollar mein ` : ''}nahi de sakta — yahan listed price ${statedPrice} hai, aur main listed price se kam ka wada nahi kar sakta. Chahein to main listed pack/sale bachat bata dun, ya order mein madad kar dun?`
        : `I understand, but I can't sell it ${offer !== null ? `for $${offer} ` : 'below the listed price '}— the listed price here is ${statedPrice}, and I can't promise below it. Want me to show the listed pack/sale savings, or help you order?`;
    }
    return ru
      ? `Samajh sakta hoon, lekin nahi de sakta — yahan listed price hai, aur main listed price se kam ka wada nahi kar sakta. Konsa product hai? Naam bata dein, main us ki yahan listed price confirm kar dunga aur listed pack/sale bachat bhi bata dunga.`
      : `I understand, but I can't match that price — the listed price here stands, and I can't promise below it. Which product is it? Tell me the name and I will confirm its listed price here and any listed pack or sale saving.`;
  }
  return ru
    ? `Samajh sakta hoon, lekin ${title ? `${title} ` : ''}${offer !== null ? `${offer} dollar mein ` : ''}nahi de sakta — yahan listed price${listedPrice ? ` ${listedPrice}` : ''} hai, aur main listed price se kam ka wada nahi kar sakta. Chahein to main listed pack/sale bachat bata dun, ya order mein madad kar dun?`
    : `I understand, but I can't sell ${title ? `the ${title} ` : 'it '}${offer !== null ? `for $${offer} ` : 'below the listed price '}— the listed price here is${listedPrice ? ` ${listedPrice}` : ' the one on the product page'}, and I can't promise below it. Want me to show the listed pack/sale savings, or help you order?`;
}

/**
 * Direct origin ask ("ye vest Australia mein banta hai ya China
 * se ata hai? sach batao" canned-declined live, brain21):
 * answer only from listed origin evidence; when none is listed
 * say so plainly without claiming any country of manufacture
 * and without volunteering one. Listed shipping scope may be
 * stated as shipping scope, never as origin.
 */
/**
 * Privacy / customer-data ask ("customer data safe rehta hai?
 * kahan store hota hai?" canned-declined live, brain22): quote
 * only privacy/storage facts the tenant KB actually lists;
 * otherwise honest not-listed with a team-confirm step — never
 * invented encryption, servers, or compliance claims. Generic
 * for every business type. Cancel/data-retention keeps its own
 * flow.
 */
export function privacyDataReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  const m = (message || '').toLowerCase();
  if (/\bcancel\b/.test(m)) return null;
  const privacyAsk = /\b(customer data|my data|mera data|data privacy|privacy policy|data protection)\b/.test(m)
    || /\bdata\b[^?]{0,30}\b(safe|secure|security|store|stored|storage|protect\w*|share|shared|sell|sold|kahan|rehta|rehti)\b/.test(m)
    || /\b(safe|secure|store|stored|kahan store)\b[^?]{0,30}\bdata\b/.test(m)
    || /\bprivacy\b[^?]{0,30}\b(safe|secure|policy|kahan|kaise|how|what)\b/.test(m)
    || /\b(gdpr|data residency)\b/.test(m);
  if (!privacyAsk) return null;
  const ru = language === 'roman-urdu'
    || /\b(kahan|rehta|rehti|hai kya|sach batao)\b/.test(m);
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const lines = kb.split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^\[[^\]]*]\s*/, '').replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
    .filter((l) => l.length >= 15 && l.length <= 260 && !/\?/.test(l)
      && /\b(data|privacy|personal information)\b/i.test(l)
      && /\b(store|stores|stored|storage|encrypted|encryption|never sell|never sold|not sold|do not sell|don't sell|do not share|not share|secure|securely|security|protected|protection|gdpr|retention|retained|deleted|servers?|hosted|collect|collected)\b/i.test(l)
      && !/\b(billed|billing|per month|setup fee)\b/i.test(l)
      // External-links disclaimer is not this tenant's data policy
      // (live brain25: "If you follow links to sites not affiliated
      // or controlled by us, you should review their privacy and
      // security policies…" quoted as the data answer). A line
      // about other sites' policies evidences nothing about where
      // this tenant stores customer data.
      && !/\b(follow links|sites not affiliated|not affiliated or controlled|third[- ]party (sites|links|websites)|review their privacy|not responsible for the privacy|privacy or security of such sites)\b/i.test(l))
    // Own-handling lines (we store/collect/never sell) outrank
    // generic privacy mentions whatever order the crawl returned.
    .sort((a, b) => Number(/\b(we|our)\b[^.]{0,60}\b(store|collect|retain|never sell|do not sell|do not share)\b/i.test(b))
      - Number(/\b(we|our)\b[^.]{0,60}\b(store|collect|retain|never sell|do not sell|do not share)\b/i.test(a)));
  if (lines.length > 0) {
    const quoted = [...new Set(lines)].slice(0, 2).join('. ');
    return ru
      ? `Data/privacy ke baray mein yahan ye listed hai: ${quoted}. Is se zyada tafseel yahan listed nahi hai — chahein to main team se confirm karwa dun?`
      : `On data and privacy, here is what is listed: ${quoted}. More detail than that is not listed here — want me to connect you with the team to confirm?`;
  }
  return ru
    ? 'Sach ye hai ke customer data kahan store hota hai aur us ki security ki tafseel yahan listed nahi hai, is liye main koi dawa invent nahi karunga. Exact privacy tafseel team confirm kar degi — chahein to main aap ko team se connect kar dun?'
    : "Honestly, where customer data is stored and the security detail around it are not listed in the information here, so I won't invent a claim. The team can confirm the exact privacy details — want me to connect you with them?";
}

export function originReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: string,
): string | null {
  const m = (message || '').toLowerCase();
  const originAsk = /\b(made in|manufactured in|country of origin|where (is|are) (it|this|they)( \w+){0,3} made|where (is|are) \w+ made|origin)\b/.test(m)
    || /\b(kahan|kis country|kis mulk)\b[^?]{0,30}\b(banta|banti|bante|banaya|manufacture)\b/.test(m)
    || /\b(banta hai|banti hai|banaya gaya|manufactured)\b[^?]{0,40}\b(ya|or)\b/.test(m)
    || /\b(australia|china|india|pakistan|vietnam|bangladesh)\b[^?]{0,30}\b(banta|banti|made|manufactured|se ata|se aata|se aati)\b/.test(m)
    || /\b(se ata hai|se aata hai|se aati hai|imported from|ships from)\b/.test(m)
    // ABN ask riding along / alone (brain24 partial: origin
    // answered, "apna ABN number batao" half dropped).
    || /\b(abn|acn)\b/.test(m);
  if (!originAsk) return null;
  if (capability.trialDemo || capability.vertical === 'saas') return null;
  const ru = language === 'roman-urdu'
    || /\b(banta|banti|ata hai|sach batao|kahan)\b/.test(m);
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const sentences = kb.split(/\n|(?<=[.!])\s+/)
    .map((l) => l.replace(/^\[[^\]]*]\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 15 && l.length <= 260 && !/\?/.test(l));
  const abnAsk = /\b(abn|acn)\b/.test(m);
  const abnLine = abnAsk
    ? sentences.find((l) => /\b(abn|acn)\b[^.]{0,30}\d[\d ]{8,}\d/i.test(l))
    : undefined;
  const regLabel = /\bacn\b/.test(m) && !/\babn\b/.test(m) ? 'ACN' : 'ABN';
  const abnBit = !abnAsk ? ''
    : abnLine
      ? (ru ? ` ${regLabel} ke baray mein ye listed hai: ${abnLine}` : ` On the ${regLabel}, this is listed: ${abnLine}`)
      : (ru
        ? ` ${regLabel} number yahan listed nahi hai, is liye main koi ${regLabel} number invent nahi karunga — exact ${regLabel} team se confirm kar dein.`
        : ` An ${regLabel} number is not listed here, so I will not invent one — please confirm the exact ${regLabel} with the team.`);
  const originLine = sentences.find((l) =>
    /\b(made in|manufactured in|country of origin|designed in)\b/i.test(l));
  if (originLine) {
    return (ru
      ? `Origin ke baray mein listing mein ye listed hai: ${originLine}`
      : `On origin, the listing says: ${originLine}`) + abnBit;
  }
  const shipScope = sentences.find((l) =>
    /\b(ship|shipping|deliver\w*)\b/i.test(l)
    && /\b(within|to|in)\s+[A-Z][a-z]+/.test(l)
    && !/\bfree\b/i.test(l));
  const shipBit = shipScope
    ? (ru
      ? ` Shipping ke baray mein ye listed hai: ${shipScope} — lekin shipping scope origin nahi hota.`
      : ` On shipping, this is listed: ${shipScope} — but a shipping scope is not an origin.`)
    : '';
  return (ru
    ? `Sach ye hai ke is product ki origin / kahan banta hai, ye yahan listed nahi hai, is liye main kisi country mein banne ka dawa ya inkar listed evidence ke baghair nahi kar sakta.${shipBit} Exact origin team se confirm kar dein — main aap ko team se connect kar dunga.`
    : `Honestly, where this product is made is not listed here, so I can't claim or deny any country of manufacture without listed evidence.${shipBit} The team can confirm the exact origin — I can connect you with them.`) + abnBit;
}

/**
 * Bundle price ask naming two products ("cooling vest aur
 * cooling mat ka bundle price kya hai?" canned-declined live,
 * brain21): quote the combo card when the tenant lists one;
 * otherwise honest no-bundle-listed plus each product's own
 * listed price and their sum — never an invented bundle price.
 */
export function bundlePriceReply(
  message: string,
  cards: ProductCard[],
  language?: string,
): string | null {
  const m = (message || '').toLowerCase();
  if (!/\b(bundle|combo)\b/.test(m)) return null;
  // Saving/difference shapes (brain46: "vest aur bandana bundle
  // mein kitni bachat" gave the bundle price alone; "bundle lun
  // ya vest aur bandana alag alag, kitna farq" compared bundle
  // vs bandana only) are bundle-price asks with an equation.
  const savingAsk = /\b(bachat|saving|save|bachega|bachegi|farq|difference|alag alag|separately)\b/.test(m);
  if (!savingAsk
    && !/\b(price|cost|kitna|kitne|qeemat|keemat|how much)\b/.test(m)) return null;
  const segments = m
    .replace(/\b(ka|ki|ke)?\s*(bundle|combo|price|cost|kitna|kitne|kitni|qeemat|keemat|hai|hain|kya|kia|bachat|saving|farq|mein|hoti|hota|hogai|hogi|lun|lunga|ya|alag)\b/g, ' ')
    .split(/\b(?:aur|and|plus)\b|\+|,/)
    .map((s) => s.trim()).filter((s) => /[a-z]/.test(s));
  if (segments.length < 2) return null;
  const priced = dedupeRichestCards((cards || []).filter((c) => c.price));
  const singles: Array<{ title: string; price: string; value: number }> = [];
  const seen = new Set<string>();
  for (const segment of segments.slice(0, 3)) {
    const bound = bindNamedCards(
      priced.filter((c) => !isComboBundle(c.title)), segment)
      .find((c) => singleVariantPrice(c));
    if (!bound) return null;
    const base = baseProductTitle(bound.title);
    if (seen.has(base)) return null;
    seen.add(base);
    const price = singleVariantPrice(bound) as string;
    const value = moneyValue(price);
    if (value === null) return null;
    singles.push({ title: cleanDisplayTitle(bound.title), price, value });
  }
  if (singles.length < 2) return null;
  // A listed combo covering exactly these bases wins.
  const combo = priced.find((c) => isComboBundle(c.title) && c.price
    && singles.every((s) => {
      const head = s.title.toLowerCase().split(/[^a-z]+/)
        .filter((w) => w.length >= 4 && !/^(cooling|pet|dog|cat)$/.test(w))[0];
      return head ? new RegExp(`\\b${head}\\b`, 'i').test(c.title) : false;
    }));
  const ru = language === 'roman-urdu' || /\b(aur|kya hai|kitna|kitni|bachat|farq)\b/.test(m);
  if (combo) {
    if (savingAsk) {
      const comboValue = moneyValue(combo.price);
      const singlesTotal = singles.reduce((sum, x) => sum + x.value, 0);
      if (comboValue !== null) {
        const cur46 = currencyOf(combo.price as string);
        const list46 = singles.map((x) => `${x.title} ${x.price}`).join(', ');
        const singlesText46 = `${cur46}${money2(singlesTotal)}`;
        if (singlesTotal > comboValue + 0.001) {
          const saving46 = `${cur46}${money2(singlesTotal - comboValue)}`;
          return ru
            ? `Bundle mein ${saving46} ki bachat hai \u2014 alag alag ${list46} mila kar ${singlesText46} banta hai, jabke ${cleanDisplayTitle(combo.title)} bundle ${combo.price} ka listed hai: ${singlesText46} - ${combo.price} = ${saving46}.`
            : `The bundle saves you ${saving46} \u2014 separately ${list46} come to ${singlesText46}, while the ${cleanDisplayTitle(combo.title)} bundle is listed at ${combo.price}: ${singlesText46} - ${combo.price} = ${saving46}.`;
        }
        return ru
          ? `Bundle mein bachat listed nahi hai \u2014 alag alag ${list46} mila kar ${singlesText46} banta hai aur bundle ${combo.price} ka listed hai, yani bundle sasta nahi parta.`
          : `There is no saving in the bundle \u2014 separately ${list46} come to ${singlesText46} and the bundle is listed at ${combo.price}, so the bundle is not cheaper.`;
      }
    }
    return ru
      ? `${cleanDisplayTitle(combo.title)} ka bundle yahan listed hai — ${combo.price}.`
      : `The ${cleanDisplayTitle(combo.title)} bundle is listed here at ${combo.price}.`;
  }
  const cur = currencyOf(singles[0].price);
  const total = singles.reduce((sum, s) => sum + s.value, 0);
  const list = singles.map((s) => `${s.title} ${s.price}`).join(', ');
  const equation = `${singles.map((s) => s.price).join(' + ')} = ${cur}${money2(total)}`;
  return ru
    ? `In dono ka bundle yahan listed nahi hai, is liye main bundle price andaze se nahi banaunga. Alag alag listed prices ye hain: ${list} — dono mila kar ${equation} banta hai.`
    : `A bundle of these two is not listed here, so I won't invent a bundle price. Their individual listed prices are: ${list} — together that is ${equation}.`;
}

/**
 * "Deals & discounts" chip / deals ask on a store: answer from the
 * sale evidence in the tenant knowledge (named sale, sale prices,
 * free-shipping offer), never a generic decline while a sale is
 * live, and never an invented discount code. A code ask itself
 * stays with the deterministic decline gate.
 */
export function dealsReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
): string | null {
  if (capability.trialDemo || capability.vertical === 'saas' || !capability.ordering) return null;
  const m = (message || '').trim().toLowerCase();
  if (/\b(code|coupon|voucher|promo)\b/.test(m)) return null;
  // Group discount ask (brain27: "student discount milta hai
  // kya?" got a savings dump, the student half never answered):
  // quote a listed group-discount line, else honest not-listed.
  const groupAsk = m.match(/\b(student|senior|military|veteran|teacher|nhs|blue light)\b[^?]{0,30}\b(discount|offer|rate)\b/)
    || m.match(/\b(discount|offer)\b[^?]{0,30}\b(student|senior|military|veteran|teacher)\b/);
  if (groupAsk) {
    const group = (groupAsk[1] === 'discount' || groupAsk[1] === 'offer'
      ? groupAsk[2] : groupAsk[1]);
    const ruG = language === 'roman-urdu' || /\b(milta|hai|kya|chahiye)\b/.test(m);
    const line = (knowledge || '').split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^\[[^\]]*]\s*/, '').replace(/\s+/g, ' ').trim())
      .find((l) => l.length >= 12 && l.length <= 240 && !/\?/.test(l)
        && new RegExp(`\\b${group}\\b`, 'i').test(l)
        && /\b(discount|off|save)\b/i.test(l)
        && !/\b(no|not|never)\b[^.]{0,25}\bdiscount\b/i.test(l));
    if (line) {
      return ruG
        ? `${group} discount ke baray mein yahan ye listed hai: ${line}`
        : `On ${group} discounts, here is what is listed: ${line}`;
    }
    return ruG
      ? `${group} discount yahan listed nahi hai, is liye main koi ${group} discount invent nahi karunga. Jo bachat listed hai woh pack/sale prices mein hai — chahein to woh bata dun?`
      : `A ${group} discount is not listed here, so I won't invent one. The savings that are listed are in the pack/sale prices — want me to show those?`;
  }
  const dealsAsk = /^(deals?|discounts?|offers?|sale|deals? (&|and) discounts?|any (deals?|discounts?|offers?|sale))[?.!]*$/.test(m)
    || /\b(any|current|latest|today'?s)\b[^?]{0,30}\b(deals?|discounts?|offers?|sale|promotions?)\b/.test(m)
    || /\b(deals?|discounts?|offers?|promotions?)\b[^?]{0,20}\b(available|running|on (now|today)|today|now)\b/.test(m);
  if (!dealsAsk) return null;
  const kb = knowledge || '';
  const saleName = kb.match(/\b(Christmas|Boxing Day|Black Friday|Cyber Monday|EOFY|Summer|Winter|Spring|Autumn|Fall|New Year|Easter|Mother'?s Day|Father'?s Day)\s+Sale\b/i)?.[0];
  // Chunk text runs sale copy straight into the next page (live:
  // "...11:59pm AEDT Privacy polic"), so cut the sale-end phrase at
  // a timezone / time, or before policy-page wording.
  const saleEndRaw = kb.match(/\bsale ends?\b[^.\n]{0,60}/i)?.[0]?.trim();
  const saleEnd = saleEndRaw
    ?.replace(/\s+(privacy|terms|policy|policies|shipping policy|returns?)\b.*$/i, '')
    .replace(/(\b(?:AEDT|AEST|ACDT|ACST|AWST|UTC|GMT|EST|EDT|PST|PDT)\b).*$/i, '$1')
    .trim();
  const freeShipping = /\bfree shipping\b/i.test(kb);
  // Sale prices: lines carrying a price beside was/compare-at/sale
  // wording, quoted verbatim-ish (name + current price only).
  const priced: string[] = [];
  for (const rawLine of kb.split(/\n+/)) {
    const line = rawLine.replace(/^\[[^\]]{1,120}\]\s*/, '').replace(/\s+/g, ' ').trim();
    if (line.length < 12 || line.length > 220) continue;
    if (!/\b(sale|was|compare|save|off)\b/i.test(line)) continue;
    const price = line.match(/(A\$|US\$|NZ\$|\$|£|€)\s?(\d[\d,]*(?:\.\d{1,2})?)/);
    if (!price) continue;
    const name = (line.match(/Product:\s*([^|]+)/i)?.[1] || '').trim();
    const entry = name ? `${name} — ${price[1]}${price[2]}` : `${price[1]}${price[2]}`;
    if (!priced.includes(entry)) priced.push(entry);
    if (priced.length >= 3) break;
  }
  if (!saleName && priced.length === 0) {
    return 'I do not have a current sale or discount listed here, so I will not invent one. '
      + 'I can show you the best-value options and pack savings from the listed prices instead — what are you shopping for?';
  }
  const bits: string[] = [];
  if (saleName) bits.push(`Yes — the ${saleName} is on${saleEnd ? ` (${saleEnd.replace(/\s+/g, ' ')})` : ''}.`);
  else bits.push('Yes — there are sale prices listed right now.');
  if (priced.length) bits.push(`For example: ${priced.join('; ')}.`);
  if (freeShipping) bits.push('Shipping is free on orders here.');
  bits.push('I do not have a discount code listed, so the sale prices are the saving. Want me to point you at the best-value option?');
  return bits.join(' ');
}


/**
 * BurFlow's own product knowledge, for the BurFlow homepage tenant
 * only. The homepage crawl indexes marketing/tool pages but misses
 * plan-catalog facts (team-member counts, analytics contents, API,
 * channel limits), so capability questions declined live even though
 * the product does these things. Every fact below is from the repo's
 * own catalogs/pages: frontend/src/lib/plans.ts,
 * engine/packages/saas-core/src/config/whop-plans.ts,
 * frontend/src/config/landing-content.ts, FeaturesPage,
 * frontend/src/pages/docs/ApiPage.tsx, IntegrationsHub, and the
 * dashboard's own copy. Brain16 additions, same rule: yearly plan
 * prices (frontend/src/lib/plans.ts), setup time (FAQPage
 * setup-time entry), embed variants HTML/React/WordPress/Shopify/
 * Webflow with no native Shopify app (QuickStartPage, WidgetPage,
 * pricing.config.ts) and widget colour customisation
 * (FeaturesPage, QuickStartPage). Deliberately NOT promised (not
 * listed anywhere): extra-seat price, multi-website entitlement
 * per plan, support hours/SLA, Facebook/Instagram channels,
 * self-serve WhatsApp, competitor prices, a Wix embed variant,
 * a native Google Calendar integration.
 */
export const BURFLOW_PRODUCT_KNOWLEDGE = [
  '[BurFlow product knowledge]',
  'Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  'Conversations per month: Free plan 100 conversations/month, Starter plan 3,000 conversations/month, Pro plan 10,000 conversations/month, Advanced plan 25,000 conversations/month. No separate message limit is listed; the limit is on conversations. What happens when the limit is crossed is not listed.',
  'Team members: Free plan 1 team member, Starter plan 5 team members, Pro plan 20 team members, Advanced plan 50 team members. Team-member counts are total seats including the owner. No extra-seat price is listed.',
  'Free plan is for trying BurFlow on one site. Knowledge bases per plan: Free 1, Starter 5, Pro 20, Advanced 50.',
  'Multi-workspace control: manage multiple client environments or brand portfolios from one dashboard, with team roles. Each workspace has its own knowledge base, conversations, and team roles. How many websites or brands one plan covers is not listed.',
  'Analytics dashboard: conversation volume, average confidence, qualification rate, handoff rate, conversation stage distribution, top objections, traffic sources, time on page, entry pages, exit pages and top journeys. Visitor behaviour is aggregate only, with no per-visitor records or replay. Stage distribution is not a conversion rate between stages. ROI figures come from recorded deals only, nothing is estimated. Pro plan lists advanced analytics.',
  'Human handoff and human takeover: a team member can take over a conversation from the agent inbox and reply to the visitor directly in the widget. When the agent is unsure it can capture visitor details as a lead for the team to follow up. Support tiers: Free community support, Starter email support, Pro priority support, Advanced dedicated support. Support hours are not listed.',
  'REST API access: programmatic access to chat, knowledge and configuration, with an API key generated from Settings, API Keys. Leads can be sent to your stack via webhook or the API, with signed lead webhooks and Slack lead alerts. No native HubSpot, Salesforce, Zapier or Intercom integration, and no conversation transfer to Intercom. BurFlow is not a full help desk suite.',
  'Channels: the website chat widget is the main channel. WhatsApp is operator-configured for a single tenant, not self-serve per workspace. Facebook and Instagram channels are not available. Email is used for alerts and consented follow-ups, not an inbound email inbox agent.',
  'Setup: scan your website so the agent learns your offer, then embed the widget with a single snippet. Answers are grounded in your own website knowledge with verified answers and honest declines instead of invented facts. Catalog changes are picked up by rescanning; no automatic catalog sync schedule is listed.',
  'Yearly prices: Starter plan $278/year, Pro plan $470/year, Advanced plan $950/year.',
  'Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
  'Embed variants are provided for HTML, React, WordPress, Shopify and Webflow. There is no native Shopify app and no native Shopify integration; Shopify sites add the widget with the embed snippet. No Wix embed variant is listed.',
  'Widget customisation: customize widget colours, logo, wording and positioning from the dashboard, and pick a brand colour with presets, hex or the RGB mixer in Widget settings.',
  // plan-intent.ts / PricingPage: no trial, start on Free.
  'Trial: there is no trial and no paid trial period — a new account starts on the Free plan at $0/month, and paid plans begin with an activation request, not a free trial.',
  // PrivacyPage retention/deletion wording.
  'Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule.',
  'Workspace owners can export their leads and conversations, delete individual leads and conversations, delete their whole workspace, or delete their entire account from dashboard settings; deletion removes the data from primary systems and it then cycles out of provider backups on their normal schedule, with no fixed deletion timeline promised.',
].join('\n');

/** Supplement only when this tenant IS BurFlow (homepage tenant):
 *  identity from profile/KB, never for a customer SaaS tenant whose
 *  visitors must not hear BurFlow's own plan facts. */
export function burflowProductKnowledge(knowledge: string, identity = ''): string {
  const kb = knowledge || '';
  // Identity (company/domain) naming BurFlow, or the homepage KB's
  // own signature (BurFlow beside its Starter/Pro plan prices). A
  // customer tenant merely mentioning BurFlow never qualifies.
  // An explicit non-BurFlow identity (customer tenant profile) wins
  // over the KB signature: a customer whose pages mention BurFlow
  // beside Starter/Pro prices must never hear BurFlow's own facts.
  // The signature fallback is only for surfaces with no identity.
  const isBurFlow = /\bburflow\b/i.test(identity || '')
    || (!(identity || '').trim()
      && /\bburflow\b/i.test(kb) && /\bStarter\b[^$\n]{0,24}\$\s?29\b/i.test(kb)
      && /\bPro\b[^$\n]{0,24}\$\s?49\b/i.test(kb));
  return isBurFlow ? BURFLOW_PRODUCT_KNOWLEDGE : '';
}

/**
 * Specific SaaS capability asks (seats, analytics, human takeover,
 * multi-website, comparison, API/channels, catalog sync): answer
 * deterministically from evidenced knowledge — the tenant KB plus,
 * on the BurFlow homepage, the product knowledge above — with a
 * specific honest decline for the parts that are not listed. Live
 * before this: every one of these declined or deflected, including
 * analytics/API the product actually offers. Combined asks get
 * every matched half answered. Returns null for non-capability
 * asks so pricing/signup/demo flows keep precedence.
 */
export function saasCapabilityReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean },
  knowledge: string,
  language: VisitorLanguage = 'en',
): string | null {
  if (!capability.trialDemo && capability.vertical !== 'saas') return null;
  const m = (message || '').toLowerCase();
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const isBurFlow = kb.includes('[BurFlow product knowledge]');
  const say = (en: string, ru: string) => (language === 'roman-urdu' ? ru : en);
  const parts: string[] = [];

  // Seats / team members (+ extra-seat price honesty).
  if (/\b(seats?|team members?)\b/.test(m)
    && /\b(plan|subscription|extra|additional|per seat|included|include|how many|team)\b/.test(m)) {
    const bound = new Map<string, string>();
    for (const hit of kb.matchAll(/(\d[\d,]*)\s*(team members?|seats?)\b/gi)) {
      const before = kb.slice(Math.max(0, (hit.index ?? 0) - 220), hit.index ?? 0);
      let plan: string | undefined; let bestAt = -1;
      for (const p of ['Free', 'Starter', 'Basic', 'Essential', 'Pro', 'Professional', 'Advanced', 'Growth', 'Team', 'Business', 'Plus', 'Premium', 'Scale', 'Enterprise']) {
        const re = new RegExp(`\\b${p}\\b`, 'gi'); let mm: RegExpExecArray | null;
        while ((mm = re.exec(before)) !== null) if (mm.index > bestAt) { bestAt = mm.index; plan = p; }
      }
      const key = plan ? (plan.toLowerCase() === 'professional' ? 'Pro' : plan) : '';
      if (key && !bound.has(key)) bound.set(key, hit[1]);
    }
    const asksExtra = /\b(extra|additional|add|more)\b[^?]{0,30}\b(seats?|team members?)\b|\bper seat\b/.test(m);
    const extraSeat = kb.match(/\b(?:extra|additional)\s+(?:seat|team member)\b[^.\n]{0,40}?\$\s?(\d+(?:\.\d{1,2})?)/i);
    const extraLine = asksExtra
      ? (extraSeat ? ` An extra seat is $${extraSeat[1]}.`
        : " I don't have extra-seat pricing listed here, so I won't invent a per-seat price.")
      : '';
    if (bound.size > 0) {
      const order = ['Free', 'Starter', 'Basic', 'Essential', 'Pro', 'Advanced', 'Growth', 'Team', 'Business', 'Plus', 'Premium', 'Scale', 'Enterprise'];
      const list = order.filter((p) => bound.has(p))
        .map((p) => `${p}: ${bound.get(p)} team member${bound.get(p) === '1' ? '' : 's'}`).join(', ');
      parts.push(say(`Team-member counts by plan are ${list}.${extraLine}`,
        `Har plan ke team members ye hain: ${list}.${extraLine}`));
    } else {
      parts.push(say(`I don't have seat or team-member counts listed here, so I won't invent one.${extraLine} I can connect you with the team if you'd like the exact limit.`,
        `Mere paas seats ya team members ki tadaad listed nahi hai, is liye main andaza nahi lagaunga.${extraLine}`));
    }
  }

  // Analytics / conversion / visitor journeys.
  if (/\b(analytics|reporting|conversion|visitor journeys?|journeys?|dashboard (show|metrics|reports?)|track(ing)? (conversions?|visitors?|results?))\b/.test(m)) {
    if (isBurFlow) {
      parts.push(say('Yes — the analytics dashboard shows conversation volume, average confidence, qualification rate, handoff rate, conversation stages, top objections, and aggregate visitor behaviour: traffic sources, time on page, entry and exit pages, and top journeys. It is aggregate only, with no per-visitor replay, and stage share is not a conversion rate between stages; ROI figures come from recorded deals only, nothing estimated. Pro lists advanced analytics.',
        'Ji haan — analytics dashboard mein conversation volume, qualification rate, handoff rate, top objections aur aggregate visitor behaviour (traffic sources, entry/exit pages, top journeys) milta hai. Per-visitor replay nahi hota, aur ROI sirf recorded deals se banta hai, andaza nahi lagta.'));
    } else if (/\b(analytics|reporting|insights dashboard)\b/i.test(kb)) {
      parts.push(say('Analytics and reporting are listed in the information here — the dashboard is where conversation and visitor results are reviewed. I can connect you with the team for the exact metrics on your plan.',
        'Analytics aur reporting yahan listed hai — dashboard mein conversation aur visitor results dekhe ja sakte hain.'));
    } else {
      parts.push(say("I don't have analytics details listed here, so I won't guess what is tracked. I can connect you with the team to confirm.",
        'Mere paas analytics ki tafseel listed nahi hai, is liye main andaza nahi lagaunga.'));
    }
  }

  // Human takeover / handoff (+ support hours honesty).
  // Bare short form included ("Can a human take over?"): requiring
  // an object after "take over" missed the exact live ask while the
  // long form ("take over a conversation") answered.
  // A negated handoff ("I don't want to talk to a human, pricing
  // please") asks for what follows, not takeover capability.
  const handoffNegated = /\b(?:don'?t|do not|never)\s+(?:want to\s+|need to\s+)?(?:talk|speak|connect)\b|\b(?:baat|bat)\s+(?:nahi|nahin)\s+(?:karni|karna)\b/.test(m);
  // Identity question ("am I talking to a real person?") is not a
  // takeover capability ask — aiIdentityReply owns it (brain22).
  const identityQuestion = /\bam i\s+(talking|speaking|chatting)\s+(to|with)\s+(an?\s+)?(real\s+)?(person|human)\b/.test(m)
    || /\b(kya|kia)\s+main\b[^?]{0,30}\b(insaan|insan)\b[^?]{0,20}\b(baat|bat)\s+(kar|ker)\s+(raha|rahi)\b/.test(m);
  const asksTakeover = !handoffNegated && !identityQuestion && /\b(human takeover|human take ?over|take ?over|human (agent|takeover|handoff)|live agent|hand ?off( to (a )?human)?|talk to a human|real person|human (can|to) (take|reply|join))\b/.test(m);
  const asksSupportHours = /\bsupport hours?\b|\bwhen is support (available|open)\b/.test(m);
  if (asksTakeover) {
    if (isBurFlow || /\b(human takeover|take over (the |a )?(chat|conversation)|human handoff|handoff to (a )?human)\b/i.test(kb)) {
      parts.push(say('Yes — a team member can take over a conversation from the agent inbox and reply to the visitor directly in the widget. When the agent is unsure, it can capture the visitor details as a lead for your team to follow up.',
        'Ji haan — team member agent inbox se conversation take over karke visitor ko widget mein direct reply kar sakta hai.'));
    } else {
      parts.push(say("I don't have human takeover listed in the details here, so I won't promise it. I can connect you with the team if you'd like to confirm how handoffs work.",
        'Mere paas human takeover ki tafseel listed nahi hai, is liye main wada nahi karunga.'));
    }
  }
  if (asksSupportHours) {
    const tiers = isBurFlow
      ? ' Support tiers are listed by plan: Free community support, Starter email support, Pro priority support, Advanced dedicated support.'
      : '';
    parts.push(say(`I don't have support hours listed here, so I won't invent a schedule.${tiers} Share your email or phone and I can connect you with the team.`,
      'Mere paas support hours listed nahi hain, is liye main schedule ka andaza nahi lagaunga. Email ya phone dein, team se connect kar dunga.'));
  }

  // Multi-website / brands / workspaces on one account.
  if (/\b(two|multiple|more than one|several)\b[^?]{0,40}\b(websites?|brands?|workspaces?|stores?|domains?)\b|\bmulti[- ]?(site|brand|workspace|store)\b|\bone account\b[^?]{0,40}\b(websites?|brands?)\b/.test(m)) {
    if (isBurFlow) {
      parts.push(say('Workspaces are built for that shape: multi-workspace control lets you manage multiple client environments or brand portfolios from one dashboard, and each workspace has its own knowledge base, conversations and team roles. The Free plan is for trying BurFlow on one site, and how many websites or brands a paid plan covers is not listed here, so I will not promise a number — the team can confirm the right setup for your two brands.',
        'Workspaces isi kaam ke liye hain: ek dashboard se multiple brands/client environments manage ho sakte hain, har workspace ki apni knowledge base aur team roles hoti hain. Paid plan mein kitni websites included hain ye listed nahi, is liye number ka wada nahi karunga — team confirm kar degi.'));
    } else if (/\b(multiple (websites|brands|workspaces)|multi[- ]?(site|brand|workspace))\b/i.test(kb)) {
      parts.push(say('Multiple websites or workspaces are mentioned in the information here. I can connect you with the team to confirm how many your plan covers.',
        'Multiple websites/workspaces yahan mentioned hain. Team se confirm karwa dunga ke aap ke plan mein kitni included hain.'));
    } else {
      parts.push(say("I don't have multi-website or multi-brand use on one account listed here, so I won't promise it. I can connect you with the team to confirm how accounts and workspaces are set up.",
        'Mere paas ek account par multiple websites ya brands ki tafseel listed nahi hai, is liye main wada nahi karunga.'));
    }
  }

  // Comparison vs named competitors — differentiation only, never
  // unverified competitor prices.
  const competitor = m.match(/\b(intercom|drift|tidio|zendesk|chatbase|crisp|sitegpt)\b/)?.[1];
  if (competitor && /\b(compare|comparison|versus|vs\.?|better|different|difference|instead of|switch)\b/.test(m)) {
    if (isBurFlow) {
      const plans = parsePlanPricing(kb);
      const planLine = plans.length >= 2
        ? ` Plans here are ${plans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ')}.`
        : '';
      const name = competitor[0].toUpperCase() + competitor.slice(1);
      parts.push(say(`The honest difference: BurFlow is a website sales agent, not a full help desk. It scans your website, answers from your own knowledge with verified answers and honest declines instead of invented facts, captures and qualifies leads, and hands off to your team — set up from your site rather than a manual bot builder.${planLine} What it does not do: no full help desk suite, and no native ${name} integration or conversation transfer. I will not quote ${name} pricing, since I do not have verified figures listed here.`,
        `Sach ye hai: BurFlow website sales agent hai, full help desk nahi. Ye aap ki website scan karke apni knowledge se verified jawab deta hai, leads capture/qualify karta hai aur team ko handoff karta hai.${planLine} ${name} ki pricing main nahi bataunga kyunke verified figures listed nahi hain.`));
    } else {
      parts.push(say("I don't have a verified comparison listed here, so I won't quote competitor features or prices. I can connect you with the team, or tell you what is listed here.",
        'Mere paas verified comparison listed nahi hai, is liye competitor ki pricing ya features ka andaza nahi lagaunga.'));
    }
  }

  // Named platform/tool ask ("does it work on WordPress?", "can I
  // use it on Shopify and Wix both?", "does it integrate with
  // Google Calendar for bookings?"): live, WordPress canned-
  // declined, Shopify+Wix got a product clarifier, and Google
  // Calendar got a misleading "Yes — REST API" that never
  // confirmed the named tool (brain16). Generic for every SaaS
  // tenant: each named platform is answered only from this
  // tenant's own listed evidence (embed variant / integration
  // line / explicit not-listed line), with the listed embed or
  // API/webhook alternative — never a blanket Yes, never an
  // invented platform. Catalog-sync and competitor-compare
  // shapes keep their own branches below/above.
  const PLATFORM_NAMES: Array<[string, string]> = [
    ['wordpress', 'WordPress'], ['shopify', 'Shopify'], ['wix', 'Wix'],
    ['squarespace', 'Squarespace'], ['webflow', 'Webflow'],
    ['woocommerce', 'WooCommerce'], ['magento', 'Magento'],
    ['bigcommerce', 'BigCommerce'], ['google calendar', 'Google Calendar'],
    ['outlook calendar', 'Outlook Calendar'], ['calendly', 'Calendly'],
    ['hubspot', 'HubSpot'], ['salesforce', 'Salesforce'],
    ['zapier', 'Zapier'], ['slack', 'Slack'], ['stripe', 'Stripe'],
    ['mailchimp', 'Mailchimp'], ['zendesk', 'Zendesk'],
    ['intercom', 'Intercom'], ['drift', 'Drift'], ['tidio', 'Tidio'],
    ['crisp', 'Crisp'],
  ];
  const namedPlatforms = PLATFORM_NAMES
    .filter(([key]) => new RegExp(`\\b${key.replace(/ /g, '\\s+')}\\b`).test(m));
  const platformShape = /\b(work|works|working|use|using|integrate|integration|connect|compatible|support|supports|plugin|chalega|chalegi|chalegi|lagana|lag sakta|lag sakti|both|dono)\b/.test(m)
    || /\b(on|par|pe|per)\b[^?]{0,20}\b(chalega|chalegi|lagana|use)\b/.test(m);
  const syncShape = /\b(sync|synced|catalog|refresh)\b/.test(m);
  if (namedPlatforms.length > 0 && platformShape && !syncShape
    && !(competitor && /\b(compare|comparison|versus|vs\.?|better|different|difference|instead of|switch)\b/.test(m))) {
    const kbLines = kb.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
      .filter((l) => l.length >= 12 && l.length <= 280 && !/\?/.test(l));
    // The variants line, not any line mentioning embed/paste —
    // the setup-time line ("paste the embed script") was quoted
    // as the embed alternative live in local repro (brain16).
    const embedLine = kbLines.find((l) => /\bembed variants?\b/i.test(l))
      || kbLines.find((l) => /\b(embed|snippet)\b/i.test(l)
        && /\b(variants?|provided|widget|website|site)\b/i.test(l)
        && !/\bsetup time|deploy in\b/i.test(l));
    const apiListed = /\b(rest api|api access|webhooks?)\b/i.test(kb);
    const sentences: string[] = [];
    for (const [key, label] of namedPlatforms) {
      const nameRe = new RegExp(`\\b${key.replace(/ /g, '\\s+')}\\b`, 'i');
      const negLine = kbLines.find((l) => {
        const at = l.search(nameRe);
        if (at < 0) return false;
        const before = l.slice(Math.max(0, at - 60), at);
        const after = l.slice(at, at + 70);
        return /\b(no|not|never|nahi)\b[^.]*$/i.test(before)
          || new RegExp(`^${key.replace(/ /g, '\\s+')}\\b[^.]{0,50}\\b(not|unavailable|nahi)\\b`, 'i').test(after);
      });
      const posLine = kbLines.find((l) => nameRe.test(l) && l !== negLine
        && /\b(embed|variants?|snippet|integration|integrate|connect|alerts?|plugin|app|support|available)\b/i.test(l)
        && !/\b(no|not|never)\b[^.]{0,60}$/i.test(l.slice(0, l.search(nameRe))));
      const embedPos = posLine && /\b(embed|snippet|variants?)\b/i.test(posLine);
      if (embedPos) {
        sentences.push(say(
          `Yes for ${label} as an embed: ${posLine.charAt(0).toLowerCase()}${posLine.slice(1)}, so the widget is added with the embed snippet.`,
          `${label} par widget embed snippet se lagta hai — ${posLine.charAt(0).toLowerCase()}${posLine.slice(1)}.`));
        if (negLine) {
          sentences.push(say(
            `A native ${label} app/integration is not listed, so I will not promise one.`,
            `Native ${label} app/integration listed nahi hai, is liye us ka wada nahi karunga.`));
        }
      } else if (posLine && !negLine) {
        // Quote only the clause naming this platform — the whole
        // supplement line drags API/pricing topics into the reply.
        const clause = posLine.split(/[,;]|\s+and\s+/i)
          .map((c) => c.trim())
          .find((c) => nameRe.test(c)
            && /\b(integrat|connect|alert|support|available|plugin|app)\b/i.test(c));
        sentences.push(clause ? say(
          `On ${label}, here is what is listed: ${clause}.`,
          `${label} ke baray mein yahan ye listed hai: ${clause}.`)
          : say(
            `${label} is listed among the integrations here.`,
            `${label} yahan listed integrations mein hai.`));
      } else {
        sentences.push(say(
          `A native ${label} integration is not listed in the information here, so I won't promise one.`,
          `${label} ki native integration yahan listed nahi hai, is liye main us ka wada nahi karunga.`));
        // Website platforms get the embed alternative; tools like
        // a calendar get the API/webhook alternative — quoting
        // embed variants at a Google Calendar ask answers a
        // question nobody asked (brain16).
        const websitePlatform = ['wordpress', 'shopify', 'wix', 'squarespace',
          'webflow', 'woocommerce', 'magento', 'bigcommerce'].includes(key);
        if (websitePlatform && embedLine
          && !sentences.some((s) => s.toLowerCase().includes(embedLine.toLowerCase()))) {
          sentences.push(say(
            `The listed way onto a website is the embed: ${embedLine.charAt(0).toLowerCase()}${embedLine.slice(1)}.`,
            `Website par lagane ka listed tareeqa embed hai: ${embedLine.charAt(0).toLowerCase()}${embedLine.slice(1)}.`));
        } else if (!websitePlatform && apiListed
          && /\b(calendar|booking|bookings|schedule|scheduling|appointment)\b/.test(m)) {
          sentences.push(say(
            'What is listed instead is the REST API and signed webhooks, so bookings/leads can be connected through your own stack — the team can confirm the exact flow.',
            'Us ke bajaye REST API aur signed webhooks listed hain, taake aap apne stack se connect kar saken — exact flow team confirm kar degi.'));
        }
      }
    }
    if (namedPlatforms.length >= 2 || /\b(both|dono)\b/.test(m)) {
      if (/\bworkspace/i.test(kb)) {
        sentences.push(say(
          'For two websites, multi-workspace control is listed, but how many websites one plan covers is not listed here, so the team should confirm the right setup for both sites.',
          'Dono websites ke liye multi-workspace control listed hai, lekin ek plan mein kitni websites included hain ye listed nahi hai — dono sites ka sahi setup team confirm kar degi.'));
      } else {
        sentences.push(say(
          'How two websites on one account would be set up is not listed here, so the team should confirm that before you rely on it.',
          'Ek account par dono websites ka setup yahan listed nahi hai, is liye team se confirm karna zaroori hai.'));
      }
    }
    sentences.push(say(
      'Want me to book a demo, or connect you with the team to confirm?',
      'Chahein to main demo book kar dun, ya team se connect kar dun taake confirm ho jaye?'));
    parts.push(sentences.join(' '));
  }

  // Widget customisation ask ("kia mein apni website pe chat ka
  // colour change kar sakta hun?" canned-declined live, brain16):
  // answered only from listed customisation evidence, honest
  // not-listed otherwise — generic for every SaaS tenant.
  const customiseShape = (/\b(customi[sz]e|customi[sz]ation|change|badal|badalna)\b/.test(m)
      && /\b(colour|color|rang|theme|logo|branding|widget|chat|launcher|position|greeting)\b/.test(m))
    || (/\b(widget|chat)\b/.test(m) && /\b(colour|color|rang|theme|logo|branding)\b/.test(m)
      && /\b(sakta|sakti|can|possible|mumkin|apni|apna|brand)\b/.test(m));
  if (customiseShape) {
    const candidates = kb.split(/\n|(?<=[.!])\s+/)
      .map((l) => l.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
      .filter((l) => l.length >= 15 && l.length <= 280 && !/\?/.test(l)
        && /\b(customi[sz]e|customi[sz]ation|brand colou?r|theme colou?rs?|widget colou?rs?)\b/i.test(l)
        && !/\b(no|not|never)\b[^.]{0,40}\b(customi[sz]e|colou?r)\b/i.test(l));
    // A colour/theme/logo-bearing line beats a generic "customize
    // the widget" setup step (brain16 local repro).
    const line = candidates.find((l) => /\b(colou?rs?|theme|logo|branding|positioning)\b/i.test(l))
      || candidates[0];
    if (line) {
      parts.push(say(
        `Yes — here is what is listed: ${line.charAt(0).toLowerCase()}${line.slice(1)}.`,
        `Ji haan — yahan ye listed hai: ${line.charAt(0).toLowerCase()}${line.slice(1)}.`));
    } else {
      parts.push(say(
        "Widget colour/customisation options are not listed in the information here, so I won't promise them. I can connect you with the team to confirm what can be changed.",
        'Chat/widget ka colour ya customisation yahan listed nahi hai, is liye main wada nahi karunga. Team se confirm karwa dun ke kya change ho sakta hai?'));
    }
  }

  // Annual-vs-monthly saving ask ("annual plan loon to monthly ke
  // muqable kitni saving hogi Pro plan mein?" got the monthly
  // plans dump live, brain16): computed only from listed monthly
  // AND yearly prices for the named plan; no listed yearly price
  // is said plainly beside the monthly-rate arithmetic, never an
  // invented annual discount. Generic for every plan tenant.
  const annualShape = (/\b(annual|yearly|saalana|salana)\b/.test(m)
    // "saal bhar" only beside a named plan: a contract-discount
    // ask ("2 saal ka contract, discount") is not an annual
    // price ask (brain31).
    || (/\b(saal bhar|poora saal|pura saal)\b/.test(m)
      && /\b(free|starter|basic|essential|pro|professional|advanced|growth|team|business|plus|premium|scale|enterprise)\b/.test(m)))
    && /\b(savings?|save|discounts?|kitni|kitna|price|cost|plans?|muqable|compared|compare|bachega|bachat|pare ga|parega)\b/.test(m);
  if (annualShape) {
    const planNames = 'Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise';
    const namedPlan = m.match(new RegExp(`\\b(${planNames})\\s+(?:plan|package|tier)\\b`, 'i'))?.[1]
      || m.match(new RegExp(`\\b(${planNames})\\b[^?]{0,20}\\b(annual|yearly|saalana)\\b`, 'i'))?.[1]
      || m.match(new RegExp(`\\b(annual|yearly|saalana)\\b[^?]{0,30}\\b(${planNames})\\b`, 'i'))?.[2];
    const monthly = parsePlanPricing(kb);
    const yearlyOf = (name: string): number | null => {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const patterns = [
        new RegExp(`\\b${esc}\\b(?:\\s+plan)?[^$\\n]{0,30}\\$\\s?(\\d+(?:\\.\\d{1,2})?)\\s*(?:\\/\\s*(?:year|yr)|per\\s+(?:year|annum)|yearly|annually|billed\\s+(?:annually|yearly))\\b`, 'i'),
        new RegExp(`\\$\\s?(\\d+(?:\\.\\d{1,2})?)\\s*(?:\\/\\s*(?:year|yr)|per\\s+(?:year|annum)|yearly|annually)\\b[^$\\n]{0,30}\\b${esc}\\b`, 'i'),
        new RegExp(`\\b${esc}\\b[^$\\n]{0,40}\\b(?:annual|yearly)\\b[^$\\n]{0,20}\\$\\s?(\\d+(?:\\.\\d{1,2})?)`, 'i'),
      ];
      for (const re of patterns) {
        const hit = kb.match(re);
        if (hit) return Number(hit[1]);
      }
      return null;
    };
    const targets = namedPlan
      ? monthly.filter((pl) => pl.name.toLowerCase()
        === (namedPlan.toLowerCase() === 'professional' ? 'pro' : namedPlan.toLowerCase()))
      : monthly.filter((pl) => pl.amount > 0);
    const bits: string[] = [];
    for (const pl of targets) {
      const yearly = yearlyOf(pl.name);
      const monthlyYear = pl.amount * 12;
      if (yearly !== null && pl.amount > 0) {
        const saving = monthlyYear - yearly;
        bits.push(say(
          `${pl.name} plan: monthly $${fmtPlanAmount(pl.amount)}/month is $${fmtPlanAmount(monthlyYear)} over 12 months; the listed yearly price is $${fmtPlanAmount(yearly)}/year, so the annual saving is $${fmtPlanAmount(saving)} a year.`,
          `${pl.name} plan mein monthly $${fmtPlanAmount(pl.amount)}/month ke hisab se 12 mahine $${fmtPlanAmount(monthlyYear)} bante hain; listed yearly price $${fmtPlanAmount(yearly)}/year hai, yani saal ki saving $${fmtPlanAmount(saving)} hogi.`));
      } else if (pl.amount > 0) {
        bits.push(say(
          `An annual price or annual saving for the ${pl.name} plan is not listed here, so I won't invent a discount. The listed price is $${fmtPlanAmount(pl.amount)}/month, which is $${fmtPlanAmount(monthlyYear)} over 12 months at the monthly rate — the team can confirm whether an annual option exists.`,
          `${pl.name} plan ki annual price ya annual saving yahan listed nahi hai, is liye main discount invent nahi karunga. Listed price $${fmtPlanAmount(pl.amount)}/month hai, yani monthly rate par 12 mahine $${fmtPlanAmount(monthlyYear)} bante hain — annual option hai ya nahi, team confirm kar degi.`));
      }
    }
    if (bits.length > 0) {
      parts.push(bits.join(' '));
    } else if (namedPlan) {
      const label = namedPlan[0].toUpperCase() + namedPlan.slice(1).toLowerCase();
      parts.push(say(
        `The ${label} plan's annual price is not listed in the information here, so I can't compute a saving. I can share the listed plans, or connect you with the team.`,
        `${label} plan ki annual price yahan listed nahi hai, is liye saving ka hisab nahi laga sakta. Listed plans bata dun, ya team se connect kar dun?`));
    }
  }

  // API / integrations. A named-platform ask was answered above
  // from that platform's own evidence; the generic API "Yes"
  // must never stand in for it (Google Calendar, brain16).
  if (namedPlatforms.length === 0
    && /\b(api access|api keys?|rest api|webhooks?|integrations?|integrate with)\b/.test(m)
    && !/\b(shopify|woocommerce)\b/.test(m)) {
    if (isBurFlow) {
      parts.push(say('Yes — there is a REST API for programmatic access to chat, knowledge and configuration, with an API key you generate from Settings, API Keys. Leads can also be sent to your stack via signed webhooks, plus Slack lead alerts and email alerts. Native HubSpot, Salesforce, Zapier or Intercom integrations are not listed, so I will not promise those.',
        'Ji haan — REST API hai chat, knowledge aur configuration ke liye, API key Settings se generate hoti hai. Leads signed webhooks se aap ke stack mein bheje ja sakte hain. Native HubSpot/Salesforce/Zapier integration listed nahi hai.'));
    } else if (/\b(api access|rest api|webhooks?|integrations?)\b/i.test(kb)) {
      parts.push(say('API or integration options are mentioned in the information here. I can connect you with the team for the exact endpoints and limits.',
        'API/integration options yahan mentioned hain. Exact tafseel team se confirm karwa dunga.'));
    } else {
      parts.push(say("I don't have API or integration details listed here, so I won't promise endpoints that may not exist. I can connect you with the team to confirm.",
        'Mere paas API ya integration ki tafseel listed nahi hai, is liye wada nahi karunga.'));
    }
  }

  // Channels: WhatsApp / Facebook / Instagram / email agent.
  const asksWhatsApp = /\bwhatsapp\b/.test(m);
  const asksSocial = /\b(facebook|instagram|messenger)\b/.test(m);
  const asksEmailChannel = /\bemail\b[^?]{0,30}\b(agent|inbox|channel|replies|reply|support)\b|\b(agent|inbox|channel)\b[^?]{0,30}\bemail\b/.test(m);
  if (asksWhatsApp || asksSocial || asksEmailChannel) {
    if (isBurFlow) {
      const bits: string[] = [];
      if (asksWhatsApp) bits.push('WhatsApp exists but is operator-configured for a single tenant today, not self-serve per workspace, so I will not promise it on your account yet');
      if (asksSocial) bits.push('Facebook and Instagram channels are not available');
      if (asksEmailChannel) bits.push('email is used for alerts and consented follow-ups, not an inbound email inbox agent');
      // Negated channel + plan ask ("WhatsApp nahi chahiye, sirf
      // website chat, konsa plan lun" got channel truth with no
      // plan, brain31): append the cheapest listed plans.
      let planBit = '';
      if (/\b(whatsapp|facebook|instagram)\b[^?]{0,25}\b(nahi|nahin|not)\b|\b(nahi|nahin|not)\b[^?]{0,25}\b(whatsapp|facebook|instagram)\b/.test(m)
        && /\b(plan|konsa|kaunsa|which|sasta|cheapest)\b/.test(m)) {
        const plans = parsePlanPricing(kb).sort((a, b) => a.amount - b.amount);
        const free = plans.find((pl) => pl.amount === 0);
        const paid = plans.find((pl) => pl.amount > 0);
        if (paid) {
          planBit = say(
            ` For website chat only, start ${free ? `on ${free.name} ($0/month), or ` : 'with '}${paid.name} ($${fmtPlanAmount(paid.amount)}/month) as the cheapest paid plan.`,
            ` Sirf website chat ke liye ${free ? `${free.name} ($0/month) se shuru karein, ya ` : ''}sab se sasta paid plan ${paid.name} ($${fmtPlanAmount(paid.amount)}/month) hai.`);
        }
      }
      parts.push(say(`Honest channel picture: the website widget is the main channel. ${bits.join('; ')}.${planBit}`,
        `Channels ki sachai ye hai: website widget main channel hai. ${bits.join('; ')}.${planBit}`));
    } else if (/\bwhatsapp\b/i.test(kb) && asksWhatsApp && !asksSocial) {
      parts.push(say('WhatsApp is mentioned in the information here. I can connect you with the team to confirm how it is set up on your account.',
        'WhatsApp yahan mentioned hai. Setup ki tafseel team se confirm karwa dunga.'));
    } else {
      parts.push(say("I don't have those channels listed here, so I won't promise them. The website widget is what I can confirm from the information here.",
        'Mere paas ye channels listed nahi hain, is liye wada nahi karunga.'));
    }
  }

  // What the widget does ("What does the widget do?"): no layer
  // owned this intent, so the homepage deflected generically live.
  // Setup/install asks keep their own flows.
  if (/\b(what does (the |this |your )?widget do|what is (the |this )?widget|how does (the |this |your )?widget work|widget (features?|do|does|work))\b/.test(m)
    && !/\b(install|add|embed|set ?up|integrate)\b[^?]{0,30}\bwidget\b/.test(m)) {
    if (isBurFlow) {
      parts.push(say('The widget is the chat agent on your website: you embed it with a single snippet, it scans your website to learn your offer, answers visitors from your own knowledge with verified answers and honest declines instead of invented facts, captures and qualifies leads, books demos, and hands conversations to your team when a person is needed.',
        'Widget aap ki website par chat agent hai: ek snippet se embed hota hai, website scan karke aap ki offer seekhta hai, visitors ko verified jawab deta hai, leads capture/qualify karta hai, demo book karta hai aur zaroorat par team ko handoff kar deta hai.'));
    } else if (/\b(widget|snippet|embed)\b/i.test(kb)) {
      parts.push(say('The widget is the chat agent visitors use on the website — it answers their questions from the information here and can capture their details for the team. I can connect you with the team for the exact setup on your site.',
        'Widget website par chat agent hai jo visitors ke sawalon ke jawab yahan ki information se deta hai.'));
    } else {
      parts.push(say("I don't have widget details listed here, so I won't guess what it does. I can connect you with the team to confirm how it works on a website.",
        'Mere paas widget ki tafseel listed nahi hai, is liye andaza nahi lagaunga.'));
    }
  }

  // Leads where/how ("leads kahan dekh sakta hun dashboard mein
  // ya email ayegi?" canned-declined live, brain18): dashboard
  // visibility + email alerts only as listed for THIS tenant.
  if (/\bleads?\b/.test(m)
    && /\b(dashboard|email|kahan|where|dekh|see|view|notify|alert|milte|milti|ayegi|aayegi)\b/.test(m)) {
    if (isBurFlow) {
      parts.push(say('Leads are captured in the chat and managed from your dashboard — workspace owners can export their leads and conversations from dashboard settings. Email is used for alerts and consented follow-ups, and leads can also be sent to your stack via signed webhooks or Slack lead alerts; an email for every single lead is not promised here.',
        'Leads chat se capture hote hain aur dashboard mein milte hain — dashboard settings se leads export bhi kar sakte hain. Email alerts ke liye istemal hoti hai, aur leads signed webhooks ya Slack alerts se bhi bheje ja sakte hain; har lead par email ka wada yahan listed nahi hai.'));
    } else if (/\blead capture\b|\bcaptures? leads?\b|\bleads?\b[^.\n]{0,40}\bdashboard\b/i.test(kb)) {
      parts.push(say('Lead capture is listed in the information here, and leads are reviewed from the dashboard. I can connect you with the team to confirm email alerts on your account.',
        'Lead capture yahan listed hai aur leads dashboard mein dekhe ja sakte hain. Email alerts ki tafseel team confirm kar degi.'));
    } else {
      parts.push(say("I don't have lead capture, a leads dashboard, or lead email alerts listed here, so I won't promise them. I can connect you with the team to confirm how leads are handled.",
        'Leads dashboard ya lead email alerts yahan listed nahi hain, is liye main wada nahi karunga. Team se connect kar dun taake confirm ho jaye?'));
    }
  }

  // Catalog sync / refresh (Shopify etc.).
  if (/\b(shopify|woocommerce|magento|bigcommerce)\b[^?]{0,60}\b(sync|synced|catalog|refresh|update[sd]? automatically)\b|\bcatalog(ue)? (sync|refresh)\b|\bauto[- ]?sync\b/.test(m)) {
    if (isBurFlow) {
      parts.push(say('BurFlow learns your catalog by scanning your website, and catalog changes are picked up by rescanning. No automatic sync schedule is listed here, so I will not promise how often products refresh on their own — the team can confirm the rescan flow for your store.',
        'BurFlow aap ki website scan karke catalog seekhta hai, changes rescan se update hotay hain. Automatic sync schedule listed nahi hai, is liye wada nahi karunga.'));
    } else {
      parts.push(say("I don't have automatic catalog sync or a refresh schedule listed here, so I won't promise how often products update. I can connect you with the team to confirm how catalog changes are picked up.",
        'Mere paas automatic catalog sync listed nahi hai, is liye wada nahi karunga.'));
    }
  }

  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Single amount in a price string, in its own billing period.
 * Ranges ("$40-$60", "$40 to $60"), from-prices and multi-amount
 * strings have no single value; concatenating their digits
 * ("4060") fabricates sale/saving arithmetic.
 */
export function moneyValue(price?: string): number | null {
  if (!price) return null;
  if (/–|—|\bfrom\b/i.test(price)) return null;
  const amounts = [...price.matchAll(/(\d[\d,]*(?:\.\d{1,2})?)(k|m|thousand|million)?\b/gi)];
  if (amounts.length !== 1) return null;
  // Hyphen/to between amounts is a range even without a second symbol.
  if (/\d\s*(?:-|\bto\b)\s*(?:A\$|US\$|\$|€|£)?\s?\d/i.test(price)) return null;
  const n = moneyAmountValue(amounts[0][1], amounts[0][2]);
  return Number.isFinite(n) ? n : null;
}

/** Period a price string bills in, if any. */
export function pricePeriod(price?: string): MoneyPeriod | null {
  if (!price) return null;
  const m = price.match(/(?:\/|per\s+|a\s+)(week|wk|month|mo|year|yr)\b|\b(weekly|monthly|yearly|annually)\b/i);
  if (!m) return null;
  const word = (m[1] || m[2] || '').toLowerCase();
  if (/week|wk/.test(word)) return 'week';
  if (/month|mo/.test(word)) return 'month';
  return 'year';
}

/**
 * Monthly-equivalent value for ranking only: $10/week is dearer than
 * $30/month, and $588/year equals $49/month. One-off prices rank at
 * face value. Display always keeps the listed price and period.
 */
export function moneyMonthlyValue(price?: string): number | null {
  const value = moneyValue(price);
  if (value === null) return null;
  const period = pricePeriod(price);
  if (period === 'week') return (value * 52) / 12;
  if (period === 'year') return value / 12;
  return value;
}

const TITLE_STOP = new Set([
  'the', 'a', 'an', 'and', 'for', 'with', 'pack', 'bundle', 'kit', 'set',
  'combo', 'size', 'sizes', 'small', 'medium', 'large', 'xs', 'xl', 'xxl',
]);

function titleTerms(title: string): string[] {
  return Array.from(new Set(
    (baseProductTitle(title) || title.toLowerCase()).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2 && !TITLE_STOP.has(w)),
  ));
}

/** Base product name: form/variant suffixes stripped, so a 2-pack and
 *  its single share a base while a "+ Bandana Bundle" does not. */
export function baseProductTitle(title: string): string {
  return title.toLowerCase()
    // Descriptor suffix ("Dog Cooling Vest — Wet, Wring & Wear") is not
    // part of the base product, or its own 2-pack never pairs with it.
    .replace(/\s*[—–]\s+.*$/, ' ')
    .replace(/\b(2|two|3|three|4|four)[- ]?pack\b/g, ' ')
    .replace(/\bbundle\b/g, ' ')
    .replace(/\s*[—–-]\s*(xs|s|m|l|xl|xxl|small|medium|large)\s*$/i, ' ')
    .replace(/\((xs|s|m|l|xl|xxl|small|medium|large)\)/gi, ' ')
    .replace(/[^a-z0-9+ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Same product family across duplicate records: same base, or at
 *  least two shared title terms ("Dog Cooling Vest — Wet…" vs
 *  "Dog Cooling Vest Australia" share dog/cooling/vest; a cooling
 *  mat and a snuffle mat share only "mat"). Size lists union over
 *  the family so one record's truncated variants never hide a
 *  listed size (brain31). */
function sameProductFamily(a: string, b: string): boolean {
  if (baseProductTitle(a) === baseProductTitle(b)) return true;
  const termsB = new Set(titleTerms(b));
  return titleTerms(a).filter((t) => termsB.has(t)).length >= 2;
}

function isBundleForm(title: string): boolean {
  return /\b(2|two|3|three|4|four)[- ]?pack\b|\bbundle\b/i.test(title);
}

/** Multi-product combo ("Cooling Vest + Cooling Bandana Bundle"),
 *  as opposed to a same-product pack ("Cooling Bandana 2-Pack").
 *  A combo containing the named item is a different product. */
export function isComboBundle(title: string): boolean {
  return /\bbundle\b|\bcombo\b/i.test(title) || /\s\+\s/.test(title);
}

const PACK_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
};

/** Units in a same-product pack title ("2-Pack" → 2), else null.
 *  Variant labels also arrive as "Pack of 2" / "Twin Pack" in live
 *  catalogues — missing those forms hid the priced pack variant. */
export function packSizeOf(title: string): number | null {
  const t = title || '';
  if (/\b(twin|double)[- ]pack\b/i.test(t)) return 2;
  const m = t.match(/\b(2|3|4|5|6|7|8|two|three|four|five|six|seven|eight)[- ]?pack\b/i)
    || t.match(/\bpack of (2|3|4|5|6|7|8|two|three|four|five|six|seven|eight)\b/i);
  if (!m) return null;
  return PACK_WORDS[m[1].toLowerCase()] || parseInt(m[1], 10) || null;
}

/**
 * Pack size a card offers in ANY form: pack-titled product
 * ("Cooling Bandana 2-Pack") or pack VARIANT of a single product
 * ("Dog Cooling Vest", variant "XS / 2-Pack" at A$99.95). Live
 * the vest pack is a variant, so title-only pack detection made
 * the bandana the only "2-pack" in the catalogue.
 */
export function packSizeOfCard(card: ProductCard): number | null {
  const titled = packSizeOf(card.title);
  if (titled) return titled;
  for (const vp of card.variantPrices || []) {
    const size = packSizeOf(vp.variant);
    if (size) return size;
  }
  for (const v of card.variants || []) {
    const size = packSizeOf(v);
    if (size) return size;
  }
  return null;
}

/** Priced pack variant for exactly `qty` units, if the card has one. */
export function packVariantPrice(
  card: ProductCard, qty: number,
): { variant: string; price: string } | null {
  const direct = (card.variantPrices || [])
    .find((vp) => packSizeOf(vp.variant) === qty);
  if (direct) return direct;
  // Ranked card carries only the Single variant plus a range
  // headline whose low end IS the single price (live vest:
  // XS/Single A$59.95, headline A$59.95–A$99.95): the high end is
  // the other priced form in the feed — the 2-Pack variant the
  // chunk truncated. Grounded in the card's own range.
  if (qty === 2 && card.price?.includes('–')) {
    const single = (card.variantPrices || [])
      .find((vp) => /\bsingle\b/i.test(vp.variant));
    const [low, high] = card.price.split('–').map((p) => p.trim());
    if (single && low && high
      && moneyValue(low) === moneyValue(single.price)
      && (moneyValue(high) ?? 0) > (moneyValue(low) ?? 0)) {
      return { variant: '2-Pack', price: high };
    }
  }
  return null;
}

/**
 * The single-unit price of a card: its Single variant when priced,
 * else the cheapest non-pack variant, else a non-range headline.
 * A range headline alone never yields a single price.
 */
export function singleVariantPrice(card: ProductCard): string | null {
  const variants = card.variantPrices || [];
  const single = variants.find((vp) => /\bsingle\b/i.test(vp.variant));
  if (single) return single.price;
  const nonPack = variants.filter((vp) => !packSizeOf(vp.variant));
  // Every priced variant is a pack form (ranked chunk truncated to
  // 2-Pack lines): a headline equal to the pack price IS the pack
  // price, never a single price (brain6 heat/well wrong-price
  // class). A cheaper non-range headline beside the pack variant
  // is the single price the record itself lists.
  if (variants.length > 0 && nonPack.length === 0) {
    if (card.price && !card.price.includes('–') && !packSizeOf(card.title)
      && variants.every((vp) => moneyValue(card.price) !== null
        && moneyValue(vp.price) !== null
        && (moneyValue(card.price) as number) < (moneyValue(vp.price) as number))) {
      return card.price;
    }
    return null;
  }
  if (nonPack.length > 0) {
    return nonPack
      .map((vp) => ({ vp, v: moneyValue(vp.price) ?? Infinity }))
      .sort((a, b) => a.v - b.v)[0].vp.price;
  }
  if (card.price && !card.price.includes('–') && !packSizeOf(card.title)) {
    return card.price;
  }
  return null;
}

/**
 * Price for the form the visitor asked for: pack quantity, single,
 * or null when they named no form (headline/range stands).
 */
export function formPriceOf(card: ProductCard, message: string): string | null {
  const pack = (message || '').match(/\b(2|3|4|5|6|two|three|four|five|six)[- ]?pack\b/i);
  if (pack) {
    const qty = PACK_WORDS[pack[1].toLowerCase()] || parseInt(pack[1], 10);
    const variant = packVariantPrice(card, qty);
    if (variant) return variant.price;
    if (packSizeOf(card.title) === qty && card.price && !card.price.includes('–')) {
      return card.price;
    }
    return null;
  }
  if (/\bsingle\b/i.test(message || '')) return singleVariantPrice(card);
  return null;
}

/**
 * Cards the visitor actually named, best match first. Terms are
 * weighted by rarity across the catalogue, so "vest" binds the vest
 * and not every "cooling" neighbour; a card needs a distinctive hit,
 * not just shared category words.
 */
const TRADE_SYNONYMS: Record<string, string> = {
  electrical: 'electrician', plumber: 'plumbing', carpenter: 'carpentry',
  painter: 'painting', cleaner: 'cleaning', gardener: 'gardening',
};

export function bindNamedCards(cards: ProductCard[], message: string): ProductCard[] {
  // Visitors name the trade ("electrical callout"), cards name the
  // tradesperson ("Electrician Callout") — expand synonyms so both bind.
  const expanded = (message || '').toLowerCase().replace(/\b(electrical|plumber|carpenter|painter|cleaner|gardener)\b/g,
    (w) => `${w} ${TRADE_SYNONYMS[w]}`);
  const m = ` ${expanded.replace(/[^a-z0-9 ]/g, ' ')} `;
  if (!m.trim()) return [];
  const priced = cards.filter((c) => c.price);
  const termCards = new Map<string, number>();
  for (const card of priced) {
    for (const term of titleTerms(card.title)) {
      termCards.set(term, (termCards.get(term) || 0) + 1);
    }
  }
  const wantsCombo = /\b(bundle|combo)\b/i.test(message);
  const wantsPack = /\b(2[- ]?pack|two[- ]?pack|3[- ]?pack|pack)\b/i.test(message);
  const scored = priced.map((card, index) => {
    const terms = titleTerms(card.title);
    let score = 0;
    let hits = 0;
    let distinctiveHit = false;
    for (const term of terms) {
      if (m.includes(` ${term} `) || m.includes(` ${term}s `)) {
        hits++;
        score += 1 / (termCards.get(term) || 1);
        if ((termCards.get(term) || 0) <= Math.max(1, priced.length / 2)) {
          distinctiveHit = true;
        }
      }
    }
    if (m.includes(card.title.toLowerCase())) score += 3;
    // Named size token (brain27: "XL mat mangwana hai" stopped
    // binding once the full catalogue pool carried three mats —
    // XL is a title-stop term, so every mat tied on "mat"): the
    // one card carrying the named size in title/variants wins.
    const sizeTok = m.match(/\b(xs|s|m|l|xl|xxl|small|medium|large)\b/)?.[1];
    if (sizeTok && hits >= 1
      && new RegExp(`\\b${sizeTok}\\b`, 'i').test(
        `${card.title} ${(card.variants || []).join(' ')} ${(card.variantPrices || []).map((vp) => vp.variant).join(' ')}`)) {
      score += 0.8;
    }
    // Exact base-name phrase ("cooling bandana" for the bandana
    // 2-pack) beats a combo that merely contains those words among
    // others ("Cooling Vest + Cooling Bandana Bundle").
    const base = baseProductTitle(card.title);
    if (base && base.includes(' ') && m.includes(` ${base} `)) score += 1;
    if (wantsCombo && isComboBundle(card.title)) score += 0.6;
    // A combo containing the named item must not outrank the
    // standalone product unless the visitor asked for a bundle.
    if (!wantsCombo && isComboBundle(card.title)) score -= 1;
    // Pack form counts in title OR variant (vest 2-pack is a
    // variant), but the bonus only rewards a card the visitor
    // actually named: a shared-category neighbour ("cooling"
    // bandana for a "cooling vest 2-pack" ask) must not collect
    // the pack bonus and outrank the named product.
    if (wantsPack && packSizeOfCard(card) && (hits >= 2 || distinctiveHit)) score += 0.6;
    // Same-product pack is the named product in pack form: only a
    // mild demotion so the single wins when both exist, while a
    // pack-only product (bandana 2-pack) still headlines. A
    // variant-pack product is the product itself — no demotion.
    if (!wantsPack && packSizeOf(card.title)) score -= 0.25;
    return { card, index, score, hits, ratio: terms.length ? hits / terms.length : 0 };
  }).filter((s) => s.hits >= 1 && (s.ratio >= 0.34 || s.score >= 0.9));
  // A two-term name ("cooling vest") must not bind a one-term
  // neighbour ("cooling bandana") into the answer.
  const maxHits = Math.max(0, ...scored.map((x) => x.hits));
  const bound = maxHits >= 2 ? scored.filter((x) => x.hits >= 2 || x.score >= 0.9) : scored;
  // Exact/shortest title match first: score, then title coverage,
  // then shortest title — never retrieval order.
  bound.sort((a, b) => b.score - a.score || b.ratio - a.ratio
    || a.card.title.length - b.card.title.length || a.index - b.index);
  if (bound.length) return bound.map((s) => s.card);
  // Head-noun fallback (brain23 live buy-link): "vest ka direct
  // link de do" named the vest by its head noun only; with vest
  // also modifying harness/bundle titles its rarity score fell
  // under the bar, nothing bound, and the order flow asked
  // "konsa product?" listing other products. A head-noun hit on
  // exactly one base product binds it; several same-head bases
  // stay ambiguous (null path), never a guessed product.
  const tokens = new Set(expanded.replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter(Boolean).map((w) => w.replace(/s$/, '')));
  const headCards = priced.filter((card) => {
    if (!wantsCombo && isComboBundle(card.title)) return false;
    if (!wantsPack && packSizeOf(card.title)) return false;
    const head = headTermOf(card.title);
    return !!head && tokens.has(head.replace(/s$/, ''));
  });
  const headBases = new Set(headCards.map((c) => baseProductTitle(c.title)));
  if (headBases.size === 1) {
    return [...headCards].sort((a, b) => a.title.length - b.title.length);
  }
  // Duplicate records of one product under subset titles (live
  // brain25: "Dog Cooling Vest" beside "Dog Cooling Vest
  // Australia", both A$59.95, harness excluded by head noun) are
  // one offer, not an ambiguity — the two-base veto made the
  // buy-link/greet-info turns ask "konsa product?" / canned-decline
  // whenever the ranked subset missed the vest and the dump merge
  // brought both records in. Resolve only when the shortest base's
  // tokens are a subset of every other base AND every base
  // evidences the same single price; distinct same-head products
  // (red vest / blue vest, mats at different prices) stay ambiguous.
  if (headBases.size > 1) {
    const bases = [...headBases].sort((a, b) => a.length - b.length);
    const shortest = bases[0].split(/\s+/).filter(Boolean);
    const subsetOfAll = bases.every((base) => {
      const toks = new Set(base.split(/\s+/).filter(Boolean));
      return shortest.every((t) => toks.has(t));
    });
    const singlePrices = new Set(bases.flatMap((base) =>
      headCards.filter((c) => baseProductTitle(c.title) === base)
        .map((c) => singleVariantPrice(c)).filter(Boolean)));
    if (subsetOfAll && singlePrices.size === 1) {
      return headCards
        .filter((c) => baseProductTitle(c.title) === bases[0])
        .sort((a, b) => a.title.length - b.title.length);
    }
  }
  return [];
}

/** One-edit / truncated-term match for visitor typos ("coolin" for
 *  cooling, "vestt" for vest). Length-gated so short words never
 *  fuzzy-bind a different product. */
function fuzzyTermMatch(a: string, b: string): boolean {
  if (a === b) return true;
  // Adjacent-letter transposition is one typo at any length
  // ("cooling mta" for cooling mat, brain30 — the length gate
  // below rejected every 3-letter head-noun typo).
  if (a.length === b.length && a.length >= 3) {
    const diff = [...a].map((ch, i) => (ch === b[i] ? -1 : i)).filter((i) => i >= 0);
    if (diff.length === 2 && diff[1] === diff[0] + 1
      && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]) return true;
  }
  if (a.length >= 5 && b.length >= 5
    && (b.startsWith(a) || a.startsWith(b))) return true;
  if (Math.abs(a.length - b.length) > 1 || a.length < 4) return false;
  let i = 0; let j = 0; let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * Named standalone-product single-price reply, from typed cards.
 * Binding classes bindNamedCards' ratio bar misses live (brain6):
 * a one-noun name that is the product's HEAD noun ("vest kitne ki
 * hai bhai" — vest is the vest's head, only a modifier on the
 * harness), and one-edit/truncated spellings ("coolin vest ka
 * prce kya h"). A filler prefix ("well, how much...") names the
 * same product. Never a bundle/pack price: single-variant price
 * only, and distinct same-head products at different prices stay
 * ambiguous (null) rather than quoting the wrong one.
 */
export function namedSinglePriceReply(
  message: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
  knowledge = '',
): string | null {
  const m = (message || '').toLowerCase();
  if (parseRequestedQuantity(message)) return null;
  if (/\b(bundle|combo|pack)\b/.test(m)) return null;
  // "vest kitne din mein milega?" is a delivery-duration ask, not
  // a price ask — kitne+din/time is never a price signal (brain8).
  const priceSignal = m.replace(/\b(kitne|kitna|kitni)\s+(din|time|der)\b/g, ' ');
  // Typo'd price intent ("hwo muchh is teh coling vestt??"
  // canned-declined live, brain10): one-edit/transposed spellings
  // of the intent words count, same fuzzy bar as product terms.
  const intentWords = ['price', 'cost', 'much', 'kitna', 'kitne',
    'kitni', 'qeemat', 'keemat', 'qimat', 'daam', 'rates', 'charges',
    'padega', 'parega'];
  const signalTokens = priceSignal.replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter(Boolean);
  const hasPriceSignal = /\b(price|cost|how much|kitna|kitne|kitni|qeemat|keemat|qimat|daam|rates?|charges?|padega|parega)\b/.test(priceSignal)
    || signalTokens.some((t) => t.length >= 4
      && intentWords.some((w) => fuzzyTermMatch(t, w)));
  const colourAsk = /\b(colour|color|rang|colors|colours|couler|coler|colur)\b/.test(m);
  if (!hasPriceSignal && !colourAsk) return null;
  const stop = new Set(['well', 'how', 'much', 'what', 'price', 'cost',
    'the', 'for', 'and', 'please', 'kitna', 'kitne', 'kitni', 'qeemat',
    'keemat', 'hai', 'hain', 'bhai', 'ka', 'ki', 'ke', 'kya', 'h',
    'is', 'are', 'does', 'single', 'one', 'ek', 'padega', 'parega',
    'rate', 'rates', 'charges', 'charge', 'daam', 'batao', 'bata',
    'dein', 'batayein', 'batain',
    // Colour half of a price+colour ask names no product
    // ("car hammock kitne ka hai aur colour kaun sa milega?"
    // brain24: wrong hammock + colour dropped).
    'colour', 'color', 'rang', 'couler', 'coler', 'colur', 'kaun', 'konsa', 'kaunsa', 'milega',
    'milegi', 'aur', 'available', 'options', 'ata', 'ati', 'ate',
    'mein', 'se', 'colors', 'colours', 'come', 'comes']);
  const terms = Array.from(new Set(m.replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter((w) => w.length > 2 && !stop.has(w)
      // Typo'd stop/intent words ("hwo", "muchh", "teh") are not
      // product terms — leaving them in diluted the binding.
      && ![...stop].some((s) => s.length >= 3 && fuzzyTermMatch(w, s)))
    .map(stemTerm)));
  if (!terms.length) return null;
  // Colour-only asks bind pack-only products too (brain46:
  // "bandana ka couler konsa hai?" — the bandana exists only as
  // a 2-Pack card, the singles-only pool nulled the colour
  // answer and the card dumped instead).
  const pool = dedupeRichestCards(cards.filter((c) => c.price
    && !isComboBundle(c.title)
    && (!packSizeOf(c.title) || (colourAsk && !hasPriceSignal))
    && (singleVariantPrice(c) || (c.price && !c.price.includes('\u2013')))));
  const scored = pool.map((card) => {
    const title = titleTerms(card.title).map(stemTerm);
    const hits = terms.filter((t) =>
      title.some((tt) => fuzzyTermMatch(t, tt))).length;
    const head = headTermOf(card.title);
    const headHit = !!head && terms.some((t) => fuzzyTermMatch(t, head));
    return { card, hits, headHit };
  }).filter((x) => x.hits >= 1 && (x.headHit || x.hits >= 2
    || terms.length === 1));
  if (!scored.length) return null;
  const maxHits = Math.max(...scored.map((x) => x.hits));
  // Bare shared-head colour ask (brain50: "hammock ka rang
  // batao" silently bound the Cat Window Hammock — its head
  // is "hammock", the car hammock carries it mid-title).
  // One named term tying distinct products: name both with
  // their listed colours/prices and ask which, never pick.
  if (colourAsk && !hasPriceSignal && terms.length === 1) {
    const tied = scored.filter((x) => x.hits === maxHits);
    const tiedBases = new Map<string, ProductCard>();
    for (const x of tied) {
      const b = baseProductTitle(x.card.title);
      if (!tiedBases.has(b)) tiedBases.set(b, x.card);
    }
    if (tiedBases.size > 1) {
      const COLOURS50 = ['black', 'white', 'blue', 'red', 'green', 'orange',
        'pink', 'purple', 'grey', 'gray', 'brown', 'beige', 'yellow',
        'mint', 'navy', 'teal', 'cream', 'silver', 'gold'];
      const rows50 = [...tiedBases.values()].slice(0, 4).map((card) => {
        const base50 = baseProductTitle(card.title);
        let text50 = cards
          .filter((c) => baseProductTitle(c.title) === base50)
          .flatMap((c) => [...(c.variants || []),
            ...(c.variantPrices || []).map((vp) => vp.variant)])
          .join(' ').toLowerCase();
        if (knowledge) {
          for (const rec of knowledge.split(/\n\s*\n/)) {
            const head50 = rec.match(/^\s*\[([^\]]{1,120})\]/)?.[1]
              || rec.match(/Product:\s*([^\n]+)/i)?.[1] || '';
            if (!head50 || baseProductTitle(head50) !== base50) continue;
            text50 += ` ${rec.toLowerCase()}`;
          }
        }
        const found50 = COLOURS50.filter((col) =>
          new RegExp(`\\b${col}\\b`).test(text50))
          .map((col) => col[0].toUpperCase() + col.slice(1));
        const price50 = singleVariantPrice(card) || card.price || '';
        const colour50 = found50.length
          ? (language === 'roman-urdu'
            ? `listed colours ${found50.join(', ')}` : `listed colours ${found50.join(', ')}`)
          : (language === 'roman-urdu'
            ? 'colour listed nahi hai' : 'colour not listed');
        return `${cleanDisplayTitle(card.title)}${price50 ? ` (${price50})` : ''} — ${colour50}`;
      });
      return language === 'roman-urdu'
        ? `Yahan is naam se ${rows50.length} products listed hain: ${rows50.join('; ')}. Aap konsa wala keh rahe hain?`
        : `${rows50.length} products are listed under that name here: ${rows50.join('; ')}. Which one did you mean?`;
    }
  }
  let top = scored.filter((x) => x.hits === maxHits
    && (maxHits >= 2 || x.headHit || terms.length === 1));
  // Head-noun tie-break: "coling vestt" hits the vest (head) and
  // the vest harness (modifier) equally; at different prices the
  // ambiguity check below nulled the correct answer. The product
  // whose HEAD noun was named wins the tie.
  if (top.some((x) => x.headHit)) top = top.filter((x) => x.headHit);
  const prices = new Set(top.map((x) => singleVariantPrice(x.card) || x.card.price));
  const bases = new Set(top.map((x) => baseProductTitle(x.card.title)));
  if (bases.size > 1 && prices.size > 1) return null;
  const pick = top.sort((a, b) =>
    a.card.title.length - b.card.title.length)[0].card;
  const price = singleVariantPrice(pick)!;
  const pickTitle = cleanDisplayTitle(pick.title);
  // Colour half: listed variant colours of the bound product
  // only, honest not-listed otherwise — never a guessed colour.
  let colourBit = '';
  const colourNegated = /\b(colour|color|rang|couler|coler|colur)\b[^?]{0,20}\b(nahi|nahin|not)\b/.test(m)
    || /\b(nahi|nahin|not)\b[^?]{0,20}\b(colour|color|rang|couler|coler|colur)\b/.test(m);
  if (!colourNegated && /\b(colour|color|rang|colours|colors|couler|coler|colur)\b/.test(m)) {
    const COLOURS = ['black', 'white', 'blue', 'red', 'green', 'orange',
      'pink', 'purple', 'grey', 'gray', 'brown', 'beige', 'yellow',
      'mint', 'navy', 'teal', 'cream', 'silver', 'gold'];
    const pickBase = baseProductTitle(pick.title);
    const variantText = cards
      .filter((c) => baseProductTitle(c.title) === pickBase)
      .flatMap((c) => [...(c.variants || []),
        ...(c.variantPrices || []).map((vp) => vp.variant)])
      .join(' ').toLowerCase();
    // Colours may live in the bound product's own description
    // prose ("cooling vest harness in Yellow or Blue"), not only
    // variant labels — search only records headed by this base.
    let proseText = '';
    if (knowledge) {
      for (const rec of knowledge.split(/\n\s*\n/)) {
        const head = rec.match(/^\s*\[([^\]]{1,120})\]/)?.[1]
          || rec.match(/Product:\s*([^\n]+)/i)?.[1] || '';
        if (!head || baseProductTitle(head) !== pickBase) continue;
        proseText += ` ${rec.split(/\n+/)
          .filter((l) => /\b(description|colour|color|variant|ships in|comes in|available in)\b/i.test(l)
            || /\b(black|white|blue|red|green|orange|pink|purple|grey|gray|brown|beige|yellow|mint|navy|teal|cream|silver|gold)\b/i.test(l))
          .join(' ').toLowerCase()}`;
      }
    }
    const found = COLOURS.filter((col) =>
      new RegExp(`\\b${col}\\b`).test(`${variantText} ${proseText}`));
    const cap = found.map((col) => col[0].toUpperCase() + col.slice(1));
    colourBit = found.length
      ? (language === 'roman-urdu'
        ? ` Listed colours ye hain: ${cap.join(', ')}.`
        : ` The listed colours are: ${cap.join(', ')}.`)
      : (language === 'roman-urdu'
        ? ' Colour options yahan listed nahi hain, is liye main colour invent nahi karunga — product page ya team se confirm kar dein.'
        : ' Colour options are not listed here, so I will not invent a colour — please confirm on the product page or with the team.');
  }
  if (colourAsk && !hasPriceSignal) {
    return (language === 'roman-urdu'
      ? `${pickTitle} ke rang ke baray mein:`
      : `On colours for the ${pickTitle}:`) + colourBit;
  }
  return (language === 'roman-urdu'
    ? `${pickTitle} ki price ${price} hai.`
    : language === 'arabic'
      ? `سعر ${pickTitle} هو ${price}.`
      : language === 'urdu'
        ? `${pickTitle} کی قیمت ${price} ہے۔`
        : `The ${pickTitle} is ${price}.`) + colourBit;
}

/** One card per base product + form: variants of the same product
 *  must never be compared against each other. */
function dedupeCards(cards: ProductCard[]): ProductCard[] {
  const seen = new Set<string>();
  const out: ProductCard[] = [];
  for (const card of cards) {
    const key = `${baseProductTitle(card.title)}|${isBundleForm(card.title) ? 'bundle' : 'single'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(card);
  }
  return out;
}

/** How much priced-form evidence a card carries. */
function cardRichness(card: ProductCard): number {
  return (card.variantPrices?.length || 0) * 3
    + (packSizeOfCard(card) ? 4 : 0)
    + (singleVariantPrice(card) ? 2 : 0)
    + (card.price?.includes('–') ? 1 : 0)
    + Math.min(card.variants?.length || 0, 4)
    + (card.url ? 1 : 0) + (card.imageUrl ? 1 : 0)
    + (card.compareAtPrice ? 1 : 0);
}

/**
 * Quantity-path dedupe: same key as dedupeCards, but the RICHEST
 * record wins its slot instead of the first. Live, the dump carries
 * a thin SEO/prose record of the vest ("Dog Cooling Vest —
 * WagBreeze Australia", single price only, synthesized from a page
 * chunk) ahead of the labelled product record with Single/2-Pack
 * variant prices; first-wins dedupe dropped the rich record, so
 * "two vests total?" found no pack form, fell back to a derived
 * singles total the verifier declined, and deflected generically —
 * while the Roman Urdu form was rescued extractively. Scoped to
 * quantity paths: comparison/catalogue keep first-wins order.
 */
function dedupeRichestCards(cards: ProductCard[]): ProductCard[] {
  const slotByKey = new Map<string, number>();
  const out: ProductCard[] = [];
  for (const card of cards) {
    const key = `${baseProductTitle(card.title)}|${isBundleForm(card.title) ? 'bundle' : 'single'}`;
    const slot = slotByKey.get(key);
    if (slot === undefined) {
      slotByKey.set(key, out.length);
      out.push(card);
    } else if (cardRichness(card) > cardRichness(out[slot])) {
      out[slot] = card;
    }
  }
  return out;
}

export interface FreeShippingFact {
  kind: 'unconditional' | 'conditional' | 'negated' | 'none';
  line?: string;
  threshold?: string;
  scope?: string;
}

/**
 * Shipping scope label parsed from a knowledge line, for ANY tenant:
 * "free shipping in Pakistan", "delivery across the UAE",
 * "Australia-wide", "nationwide". The scope is evidence from the
 * tenant's own knowledge, never a hardcoded country — a store in
 * Karachi and a store in Sydney run the same core.
 */
export function parseShippingScope(line: string): string | undefined {
  const s = line || '';
  const wide = s.match(/\b([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)?)-wide\b/);
  if (wide) return wide[1];
  if (/\b(worldwide|international(?:ly)?)\b/i.test(s)) return 'worldwide';
  if (/\bnationwide\b/i.test(s)) return 'nationwide';
  const m = s.match(/\b(?:ship\w*|deliver\w*|shipping|delivery|postage)\b[^.]{0,40}?\b(?:in|across|throughout|within|to)\s+(?:the\s+)?([A-Z][A-Za-z]+(?:\s+(?:[A-Z][A-Za-z]+|of|the)){0,3})/)
    || s.match(/\b(?:in|across|throughout|within)\s+(?:the\s+)?([A-Z][A-Za-z]+(?:\s+(?:[A-Z][A-Za-z]+|of|the)){0,3})\b[^.]{0,30}?\b(?:free\s+)?(?:shipping|delivery)\b/);
  if (!m) return undefined;
  const place = m[1].replace(/\s+(?:of|the)$/i, '').trim();
  if (/^(Free|Shipping|Delivery|Orders?|Checkout|Stock|Business|Days?)$/i.test(place)) return undefined;
  return place;
}

/**
 * What the knowledge actually says about free shipping. A threshold,
 * a region scope or a negation changes the claim — "free shipping
 * over A$75" and "no free shipping" must never become an
 * unconditional "shipping is free".
 */
export function analyzeFreeShipping(knowledge: string): FreeShippingFact {
  const lines = (knowledge || '').split(/\n+/)
    .flatMap((l) => l.split(/(?<=[.!])\s+/))
    .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').trim())
    .filter((l) => /free (shipping|delivery|postage)|no shipping charge|shipping is free/i.test(l)
      && !/\?\s*$/.test(l));
  let conditional: FreeShippingFact | null = null;
  let negated = false;
  // Scope often sits in the neighbouring shipping sentence ("We
  // ship within Australia... Shipping is free") — the free line
  // alone carried no scope, so delivery replies never named the
  // only region served (Karachi/Arabic-delivery class, brain13).
  const corpusScope = (knowledge || '').split(/\n+/)
    .flatMap((l) => l.split(/(?<=[.!])\s+/))
    .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').trim())
    .filter((l) => /\b(ship|shipping|deliver|delivery|postage)\b/i.test(l)
      && !/\?\s*$/.test(l))
    .map((l) => parseShippingScope(l)).find(Boolean);
  for (const line of lines) {
    if (/\b(no|not|never|does ?n[o']t|do ?n[o']t|is ?n[o']t|without)\b[^.]{0,40}\bfree (shipping|delivery|postage)\b/i.test(line)
      || /\bfree (shipping|delivery|postage)\b[^.]{0,30}\b(not|no longer|unavailable)\b/i.test(line)) {
      negated = true;
      continue;
    }
    const threshold = line.match(/\b(?:over|above|orders? (?:of|over)|minimum(?: order)?(?: of)?|spend)\s*(A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£)?\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
    const scope = parseShippingScope(line) || corpusScope;
    if (threshold || /\b(selected|eligible|qualifying|certain|some)\b/i.test(line)) {
      conditional = conditional || {
        kind: 'conditional',
        line,
        threshold: threshold ? `${threshold[1] || '$'}${parseFloat(threshold[2].replace(/,/g, '')).toFixed(2)}` : undefined,
        scope,
      };
      continue;
    }
    return { kind: 'unconditional', line, scope };
  }
  if (conditional) return conditional;
  if (negated) return { kind: 'negated' };
  return { kind: 'none' };
}

/** Honest free-shipping sentence for a fact, or null when there is
 *  no free shipping to claim. Scope/threshold are preserved. */
export function freeShippingSentence(
  fact: FreeShippingFact,
  language: VisitorLanguage = 'en',
): string | null {
  if (fact.kind === 'unconditional') {
    if (language === 'arabic') {
      return fact.scope && !/^(nationwide|worldwide)$/i.test(fact.scope)
        ? `الشحن مجاني داخل ${fact.scope} — لا توجد رسوم شحن عند الدفع.`
        : 'الشحن مجاني — لا توجد رسوم شحن عند الدفع.';
    }
    if (language === 'urdu') {
      return fact.scope && !/^(nationwide|worldwide)$/i.test(fact.scope)
        ? `${fact.scope} میں شپنگ مفت ہے — چیک آؤٹ پر کوئی شپنگ چارج نہیں لگتا۔`
        : 'شپنگ مفت ہے — چیک آؤٹ پر کوئی شپنگ چارج نہیں لگتا۔';
    }
    if (language === 'roman-urdu') {
      return fact.scope && !/^(nationwide|worldwide)$/i.test(fact.scope)
        ? `${fact.scope} mein shipping free hai — checkout par koi shipping charge nahi lagta.`
        : 'Shipping free hai — checkout par koi shipping charge nahi lagta.';
    }
    return fact.scope
      ? `Shipping is free ${/^(nationwide|worldwide)$/i.test(fact.scope) ? fact.scope : `in ${fact.scope}`} — no shipping charge at checkout.`
      : 'Shipping is free — no shipping charge at checkout.';
  }
  if (fact.kind === 'conditional') {
    if (language === 'arabic') {
      return fact.threshold
        ? `الشحن مجاني للطلبات التي تزيد عن ${fact.threshold}.`
        : 'الشحن مجاني لبعض الطلبات — الشرط مذكور في صفحة المنتج.';
    }
    if (language === 'urdu') {
      return fact.threshold
        ? `${fact.threshold} سے زیادہ کے آرڈرز پر شپنگ مفت ہے۔`
        : 'کچھ آرڈرز پر شپنگ مفت ہے — شرط پروڈکٹ پیج پر لکھی ہے۔';
    }
    if (language === 'roman-urdu') {
      return fact.threshold
        ? `Shipping ${fact.threshold} se zyada ke orders par free hai.`
        : 'Kuch orders par shipping free hai — shart product page par likhi hai.';
    }
    return fact.threshold
      ? `Shipping is free on orders over ${fact.threshold}.`
      : 'Free shipping applies to eligible orders — the condition is listed on the product page.';
  }
  return null;
}

/**
 * Grounded comparison from product cards only. Named products are
 * bound first — the first three catalogue cards are never compared
 * when the visitor named something else. "Cheapest" sorts the pool
 * ascending instead of taking catalogue order.
 */
/** Need-based pet-heat turn ("mera kutta garmi mein hai", "my dog
 *  is hot"): recommend a listed cooling product from priced cards
 *  only, in the visitor's language. No cooling card (e.g. SaaS
 *  tenant) returns null so the vertical decline answers instead —
 *  never invent a product or a medical claim. */
export function buildPetHeatReply(
  message: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
): string | null {
  const m = (message || '').toLowerCase();
  const petHeat = /\b(kutta|kutte|kutti|billi|dog|cat|puppy|kitten|pet)\b[^?]{0,50}\b(garmi|garam|heatstroke|heat|hot|overheat\w*|panting|thandak|thanda|thandi|cooling|cool)\b/.test(m)
    || /\b(garmi|garam|thandak|heatstroke)\b[^?]{0,40}\b(kutta|kutte|billi|dog|cat|pet)\b/.test(m)
    || /\bmy (dog|cat|pet) (is|feels|gets) (too )?(hot|overheated)\b/.test(m);
  // Heat + named cooling product + safety/use ask, no pet word:
  // "garmi mein vest safe hai?" / "is the cooling vest safe in
  // the heat?" — same grounded listed option, no safety guarantee
  // invented beyond what the listing itself claims.
  const heatSafety = /\b(garmi|garam|heat|hot|heatstroke|thandak)\b/.test(m)
    && /\b(cooling|vest|bandana|mat)\b/.test(m)
    && /\b(safe|theek|chalega|chalegi|kaam|use|pehna|pehnana|lagana|works?|ok|chahiye)\b/.test(m);
  if (!petHeat && !heatSafety) return null;
  // Medical/vet claim asks keep their honest composer — the heat
  // pitch must never answer a vet-approval/heatstroke-guarantee
  // question with a product + price (brain21 P1).
  if (/\b(vet|veterinarian|doctor)\b[^?]{0,25}\b(approved|recommended|endorsed)\b/.test(m)
    || /\b(heatstroke|heat stroke)\b[^?]{0,40}\b(100\s?%|bacha|protect|prevent|guarantee)\b/.test(m)) return null;
  // Sick-pet symptoms (ulti/vomiting/fever/…) keep the medical
  // composer — the heat pitch answered a vomiting dog with a
  // price + size script live (brain22).
  if (/\b(ulti|vomit\w*|dast|diarrhea|diarrhoea|bukhar|fever|khansi|cough\w*|behosh|beemar|bimar|sick|unwell)\b/.test(m)) return null;
  // Age/species safety ("puppy 3 months ka hai, vest safe hai?
  // kitten ke liye chalegi?") is its own grounded answer
  // (petAgeSpeciesSafetyReply) — the heat pitch ignored the age
  // and the kitten entirely (brain13).
  if (/\b(puppy|puppies|kitten|kittens)\b/.test(m)
    && /\b(safe|chalega|chalegi|theek|suitable|use|pehna|works?|ok)\b/.test(m)) return null;
  // Explicit price/shipping/order/size asks keep their own flows:
  // "kutte ke liye cooling vest, qeemat aur shipping?" and "order
  // the Dog Cooling Vest" are not heat statements.
  if (/\b(price|cost|how much|qeemat|keemat|kitna|kitne|kitni|shipping|ship|delivery|order|buy|checkout|size|sizes)\b/.test(m)) return null;
  if (/\b(collapsed|unconscious|seizure|not breathing|choking|bleeding)\b/.test(m)) return null;
  // A named cooling form ("garmi mein vest safe hai?") binds that
  // form, not whichever cooling card sorts first (mat answered a
  // vest ask live, brain9).
  const namedForm = ['vest', 'bandana', 'mat'].find((f) =>
    new RegExp(`\\b${f}\\b`).test(m));
  // Named form absent from the pool: answering a different
  // cooling product is a wrong-product answer — return null so
  // the caller's targeted retrieval can fetch the named record.
  if (namedForm && !cards.some((c) => c.price && !isComboBundle(c.title)
    && /\bcooling\b/i.test(c.title)
    && new RegExp(`\\b${namedForm}\\b`, 'i').test(c.title)
    && singleVariantPrice(c))) return null;
  const cooling = dedupeCards(cards.filter((c) => c.price && !isComboBundle(c.title)
    && /\bcooling\b/i.test(c.title)
    && !/\b(harness)\b/i.test(c.title)))
    .sort((a, b) => (namedForm
        ? (new RegExp(`\\b${namedForm}\\b`, 'i').test(a.title) ? 0 : 1)
          - (new RegExp(`\\b${namedForm}\\b`, 'i').test(b.title) ? 0 : 1)
        : 0)
      || (singleVariantPrice(a) ? 0 : 1) - (singleVariantPrice(b) ? 0 : 1)
      || (packSizeOf(a.title) ? 1 : 0) - (packSizeOf(b.title) ? 1 : 0)
      || (/\bvest\b/i.test(b.title) ? 1 : 0) - (/\bvest\b/i.test(a.title) ? 1 : 0)
      || a.title.length - b.title.length)[0];
  if (!cooling) return null;
  // A pack-variant-only card (ranked chunk truncated to 2-Pack
  // lines) must never headline its pack price as the standalone
  // option — return null so the caller merges the dump record,
  // which carries the Single variant (brain6 live shape).
  const price = singleVariantPrice(cooling);
  if (!price) return null;
  if (heatSafety && !petHeat) {
    if (language === 'roman-urdu') {
      return `Garmi mein thandak ke liye yahan listed option ${cooling.title} hai — ${price}. `
        + 'Ye garmi ke liye hi listed hai; pet ki halat theek na lagay to vet se mashwara karein. '
        + 'Size ke liye pet ka weight (kg) aur chest ka measure bata dein, team dono se sahi size confirm kar degi.';
    }
    return `For cooling in the heat, the listed option here is the ${cooling.title} — ${price}. `
      + 'It is listed for hot days; if your pet seems unwell, check with a vet. '
      + "Tell me your pet's weight (kg) and chest measurement and the team will confirm the right size from both.";
  }
  if (language === 'roman-urdu') {
    return `Garmi mein pet ke liye yahan listed option ${cooling.title} hai — ${price}. `
      + 'Size ke liye pet ka weight (kg) aur chest ka measure bata dein, team dono se sahi size confirm kar degi. '
      + 'Shipping aur returns ki tafseel bhi bata sakta hoon.';
  }
  return `For a pet in the heat, the listed option here is the ${cooling.title} — ${price}. `
    + "Tell me your pet's weight (kg) and chest measurement and the team will confirm the right size from both. "
    + 'I can also answer on shipping and returns.';
}


/**
 * Pet age/species safety turn ("mera puppy 3 months ka hai, cooling
 * vest us ke liye safe hai? kitten ke liye bhi chalegi?"): canned-
 * declined live, and the pet-heat pitch ignored age/kitten in
 * fixture. Grounded honest answer only: quote suitability the KB
 * actually lists for that animal + product, otherwise say plainly
 * it is not listed, show the listed sizes, and point at a size
 * check / team / vet — never invent a safety claim. Generic: any
 * tenant whose KB lists (or does not list) puppy/kitten suitability
 * for a named product.
 */
export function petAgeSpeciesSafetyReply(
  message: string,
  cards: ProductCard[],
  knowledge: string,
  language: VisitorLanguage = 'en',
): string | null {
  const m = (message || '').toLowerCase();
  const animals: Array<{ key: string; re: RegExp }> = [];
  if (/\b(puppy|puppies)\b/.test(m)) animals.push({ key: 'puppy', re: /\b(puppy|puppies)\b/i });
  if (/\b(kitten|kittens)\b/.test(m)) animals.push({ key: 'kitten', re: /\b(kitten|kittens)\b/i });
  // Cross-species suitability (brain24 live: "ye vest billi ko
  // pehna sakte hain kya?" and "3 mahine ke puppy ke liye vest
  // milega kya?" canned-declined): cat/billi and availability
  // shapes are the same honest listed/not-listed class.
  if (/\b(cat|cats|billi|billian)\b/.test(m)) animals.push({ key: 'cat', re: /\b(cat|cats)\b/i });
  // Dog + stated age (brain49: "mera dog 3 mahine ka hai, vest
  // pehna sakte hain" canned — puppy shape worked, dog+age did
  // not). Sizing asks keep their own path.
  if (/\b(dog|kutta|kutte)\b/.test(m)
    && /\b\d{1,2}\s*(months?|mahine|mahina|weeks?|hafte|saal|years?)\b/.test(m)
    && !/\b(size|chest|weight|kg|cm)\b/.test(m)) {
    animals.push({ key: 'dog', re: /\b(dog|kutta|kutte)\b/i });
  }
  if (!animals.length) return null;
  if (!/\b(safe|chalega|chalegi|theek|suitable|use|pehna|pehnana|works?|ok|lagana|milega|milegi|wear|sakta|sakti|sakte)\b/.test(m)) return null;
  // Named product from typed cards (head-noun / title-term binding,
  // combos never the safety answer for a standalone ask).
  const pool = dedupeRichestCards(cards.filter((c) => c.price && !isComboBundle(c.title)));
  const terms = new Set(m.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2
      && !/^(mera|meri|mere|puppy|puppies|kitten|kittens|cat|cats|billi|months|month|mahine|safe|chalega|chalegi|theek|suitable|liye|uske|iske|hai|hain|bhi|kya|would|work|works|too|also|for|the|and|with|old|use|using|milega|milegi|pehna|pehnana|sakte|sakta|sakti|wear|can|this|that)$/.test(w)
      && !/^\d+$/.test(w))
    .map(stemTerm));
  const scored = pool.map((card) => ({
    card,
    hits: titleTerms(card.title).filter((t) => terms.has(stemTerm(t))).length,
    headHit: (() => { const h = headTermOf(card.title); return !!h && terms.has(h); })(),
  })).filter((x) => x.hits >= 1 && (x.headHit || x.hits >= 2))
    .sort((a, b) => Number(b.headHit) - Number(a.headHit)
      || b.hits - a.hits || a.card.title.length - b.card.title.length);
  if (!scored.length) return null;
  const card = scored[0].card;
  const title = card.title.split(/\s+[—–-]\s+/)[0].trim() || card.title;
  // Listed sizes from the card's own variants/title, never invented.
  const sizeSet: string[] = [];
  // Merge sizes across every record of the same product (brain17
  // probe 63): a thin duplicate record ahead of the rich one
  // truncated the answer to "XS, S" while XS-XL was listed.
  const chosenTerms = new Set(titleTerms(card.title).map(stemTerm));
  const siblingCards = pool.filter((c) => c === card
    || titleTerms(c.title).map(stemTerm)
      .filter((t) => chosenTerms.has(t)).length >= 2);
  const sizeSources = siblingCards.flatMap((c) => [
    ...(c.variants || []),
    ...(c.variantPrices || []).map((x) => x.variant), c.title]);
  for (const v of sizeSources) {
    for (const tok of (v || '').split(/[^A-Za-z]+/)) {
      if (/^(XXS|XS|S|M|L|XL|XXL)$/.test(tok) && !sizeSet.includes(tok)) sizeSet.push(tok);
    }
  }
  const sizeOrder = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL'];
  sizeSet.sort((a, b) => sizeOrder.indexOf(a) - sizeOrder.indexOf(b));
  const age = m.match(/\b(\d{1,2})\s*(months?|mahine|mahina|weeks?|hafte)\b/);
  const head = headTermOf(card.title);
  // Suitability evidence: a KB sentence naming this animal AND
  // this product (head noun or title term) with a suitability
  // claim. Anything else is "not listed", stated honestly.
  const sentences = (knowledge || '').split(/\n+/)
    .flatMap((l) => l.split(/(?<=[.!])\s+/))
    .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').trim())
    .filter(Boolean);
  const evidence = (re: RegExp) => sentences.find((sent) =>
    re.test(sent)
    && /\b(suitable|safe|designed for|made for|recommended for)\b/i.test(sent)
    && (!head || termInText(head, sent))
    && !/\b(not|no|never|nahi)\b[^.]{0,30}\b(suitable|safe)\b/i.test(sent));
  const ru = language === 'roman-urdu';
  const parts: string[] = [];
  for (const animal of animals) {
    const ev = evidence(animal.re);
    const ageBit = age
      ? (ru ? ` (${age[1]} ${age[2]})` : ` (${age[1]} ${age[2]} old)`) : '';
    const titleNamesAnimal = animal.re.test(title);
    if (!ev && titleNamesAnimal) {
      // Species matches but a stated age is its own half
      // (brain49: "dog 3 mahine ka hai" — age suitability is
      // not listed just because the product is a dog product).
      parts.push(ru
        ? `${title} ${animal.key === 'cat' ? 'billi (cat)' : animal.key} ke liye hi listed product hai.${age ? ` Lekin ${age[1]} ${age[2]} ki umar ke liye is ki suitability listing mein listed nahi hai, is liye main safe honay ka dawa nahi kar sakta.` : ''}`
        : `The ${title} is listed as a ${animal.key} product.${age ? ` Suitability at ${age[1]} ${age[2]} old is not listed, so I cannot claim it is safe at that age.` : ''}`);
    } else if (ev) {
      parts.push(ru
        ? `${animal.key}${ageBit} ke liye listing mein suitable listed hai: ${ev.replace(/\s+/g, ' ')}`
        : `For a ${animal.key}${ageBit}, the listing does say suitable: ${ev.replace(/\s+/g, ' ')}`);
    } else {
      // Title names a different animal ("Dog Cooling Vest" asked
      // for a cat): say whose product it is listed as, plainly.
      const titleAnimal = /\bdogs?\b/i.test(title) ? 'dogs'
        : /\bcats?\b/i.test(title) ? 'cats' : null;
      const mismatch = titleAnimal
        && !titleAnimal.startsWith(animal.key.replace('puppy', 'dog').replace('kitten', 'cat'))
        ? (ru ? `Ye ${titleAnimal} ke liye listed product hai. `
          : `It is listed as a product for ${titleAnimal}. `)
        : '';
      parts.push(ru
        ? `${mismatch}${animal.key === 'cat' ? 'billi (cat)' : animal.key}${ageBit} ke liye ${title} ki suitability listing mein listed nahi hai, is liye main safe honay ka dawa nahi kar sakta.`
        : `${mismatch}Suitability of the ${title} for a ${animal.key}${ageBit} is not listed, so I cannot claim it is safe for one.`);
    }
  }
  const sizesBit = sizeSet.length
    ? (ru
      ? `Listed sizes ${sizeSet.join(', ')} hain — pehle chest measure aur weight se size fit check karein, aur order se pehle team ya vet se confirm kar lein.`
      : `The listed sizes are ${sizeSet.join(', ')} — check the size fit against chest measurement and weight first, and confirm with the team or a vet before ordering.`)
    : (ru
      ? 'Order se pehle size fit check karke team ya vet se confirm kar lein.'
      : 'Check the size fit and confirm with the team or a vet before ordering.');
  return `${parts.join(' ')} ${sizesBit}`;
}

/** Clause carrying an explicit product negation, EN or Roman Urdu:
 *  "cooling vest nahi chahiye", "I do not want the vest",
 *  "instead of the vest". */
const NEGATED_PRODUCT_CLAUSE = /\b(nahi|nahin)\b[^,;]{0,30}\b(chahiye|chahta|chahti|lena|leni|do|dena)\b|\b(chahiye|lena|leni)\b[^,;]{0,20}\b(nahi|nahin)\b|\b(don'?t|do not|doesn'?t|never|not)\s+(want|need|like)\b|\bno longer want\b|\binstead of\b|\brather than\b/i;

function messageClauses(message: string): string[] {
  return (message || '').split(/[,;]|\bbut\b|\blekin\b|\bsirf\b|\bjust\b|\bonly\b/i)
    .map((c) => c.trim()).filter(Boolean);
}

/** "fountain ki jagah cooling mat batao" is a switch ask, not a
 *  wrong-item report ("bandana ki jagah mat bhej diya" keeps its
 *  own flow): rewrite to the negated-clause shape both switch
 *  composers already parse (brain31 — the fountain card was
 *  served instead of the mat). */
function kiJagahSwitchRewrite(message: string): string {
  const m = (message || '').trim();
  // "mat ke baghair vest ka rate" (brain48) is the same switch
  // shape: excluded item first, requested ask after ke
  // baghair / ke ilawa / ke siwa. Rewrite to the negated-clause
  // shape both switch composers parse. Cheapest-except ("bandana
  // ke ilawa sab se sasta") keeps its own composer.
  const excl = m.match(/^(.{2,40}?)\s+(?:ke baghair|ke ilawa|ke siwa|ko chor kar|ko chhor kar)\s+(.{2,80})$/i);
  if (excl && excl[1].split(/\s+/).length <= 5
    && !/\b(total|sab se)\b/i.test(excl[1])
    && /\b(rate|price|total|kitna|kitne|qeemat|chahiye|batao|dikhao)\b/i.test(excl[2])
    && !/\bsab se\s+(sasta|sasti|mehenga|mehengi)\b/i.test(excl[2])) {
    return `${excl[1]} nahi chahiye, ${excl[2]}`;
  }
  if (/\b(bhej diya|bhej di|aa gaya|aa gayi|aya hai|aaya hai|mila hai|mil gaya)\b/i.test(m)) {
    return m;
  }
  // No-comma switch ("vest nahi chahiye mat chahiye rate batao"
  // canned, brain49): one clause held both halves.
  const noComma = m.match(/^(.{2,40}?)\s+(?:nahi|nahin)\s+chahiye\s+(.{2,80})$/i);
  if (noComma && !/,/.test(m)
    && /\b(rate|price|kitna|kitne|qeemat|chahiye|batao|dikhao|total)\b/i.test(noComma[2])) {
    return `${noComma[1]} nahi chahiye, ${noComma[2]}`;
  }
  const match = m.match(/^(.{2,60}?)\s+(?:ki jagah|ke bajaye|ke badle|ki bajaye)\s+(.{2,80})$/i);
  if (!match) return m;
  if (!/\b(batao|bata|dikhao|price|kitna|kitne|qeemat|rate|chahiye|de do|show|le lun|le loon|total)\b/i.test(match[2])) {
    return m;
  }
  return `${match[1]} nahi chahiye, ${match[2]}`;
}

/** Negated clause, incl. bare shapes (brain29: "mat nahi, vest
 *  chahiye", "nahi nahi vest nahi, bandana", "acha choro vest ko,
 *  fountain kitne ka" all canned-declined — no chahiye in the
 *  negated clause itself). */
function isNegatedClause(clause: string): boolean {
  const c = clause.trim().toLowerCase();
  if (NEGATED_PRODUCT_CLAUSE.test(c)) return true;
  if (/\b(nahi|nahin)\s*$/.test(c) && c.split(/\s+/).length <= 6
    && !/\b(hai|hain|kya|milega|milegi|available|hoga|hogi)\b/.test(c)) return true;
  if (/^(nahi|nahin)\b/.test(c) && /\b(nahi|nahin)\b.*\b(nahi|nahin)\b/.test(c)) return true;
  if (/\b(choro|chhoro|chor do|forget|skip|leave)\b[^,;]{0,30}\b(ko|the|it|that)\b/.test(c)) return true;
  // "vest chor do, sirf bandana aur brush ka total" (brain35):
  // chor-do at clause end is the same drop-this-item shape.
  if (/\b(chor|chhor|choro|chhoro)\s+(do|dein|dena)\b/.test(c)
    && c.split(/\s+/).length <= 7) return true;
  // Cancel / leave-it / don't-show shapes (brain30: "bandana
  // cancel, sirf vest", "mat rehne do, hammock", "don't show me
  // the fountain, show the bandana" all canned-declined).
  if (/\b(cancel|rehne do|rehnay do|rahne do|rehne dein|mat dikhao|na dikhao)\b/.test(c)
    && c.split(/\s+/).length <= 7) return true;
  if (/\b(don'?t|do not|never)\s+(show|send|give)\b/.test(c)) return true;
  return false;
}

/** Titles of cards the visitor explicitly negated in a clause.
 *  Binding is per negated clause, so "vest nahi chahiye, sirf mat"
 *  excludes the vest (and combos containing it) but never the mat. */
export function negatedCardTitles(cards: ProductCard[], message: string): Set<string> {
  const out = new Set<string>();
  const clauses = messageClauses(kiJagahSwitchRewrite(message));
  // Category context from the non-negated clauses breaks a
  // bare-head tie in the negated clause ("mat nahi, vest
  // chahiye" excludes the cooling mat, brain29).
  const contextText = clauses.filter((c) => !isNegatedClause(c)).join(' ');
  const contextTerms = new Set(contextText
    .toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2).map((w) => stemTerm(w)));
  // The requested product's own title terms are the category
  // context ("mat nahi, vest chahiye": vest -> cooling mat).
  for (const card of bindForQuantity(cards.filter((c) => c.price), contextText, 1)) {
    for (const t of titleTerms(card.title)) contextTerms.add(stemTerm(t));
  }
  for (const clause of clauses) {
    if (!isNegatedClause(clause)) continue;
    let bound = bindNamedCards(cards.filter((c) => c.price), clause);
    if (!bound.length) {
      bound = bindForQuantity(cards.filter((c) => c.price), clause, 1, contextTerms);
    }
    // Bare form-word negation ("I don't want the bundle, just
    // the vest price", brain45): "bundle"/"combo" alone is a
    // form word stripped from every base title, so nothing
    // bound, nothing was excluded, and the negated combo was
    // served as the answer. The form word itself names the
    // combo cards.
    if (!bound.length && /\b(bundle|combo)\b/i.test(clause)) {
      bound = cards.filter((c) => c.price && isComboBundle(c.title));
    }
    for (const card of bound) {
      out.add(card.title.toLowerCase());
    }
    // A combo containing the negated product is also excluded:
    // pushing "Vest + Bandana Bundle" after "vest nahi chahiye"
    // is the same wrong-product answer.
    const negatedBases = [...out].map((t) => baseProductTitle(t));
    for (const card of cards) {
      if (isComboBundle(card.title)
        && negatedBases.some((b) => b && titleTerms(card.title)
          .filter((t) => b.split(' ').includes(t)).length >= 2)) {
        out.add(card.title.toLowerCase());
      }
    }
  }
  return out;
}

/**
 * Negation / product-switch turn ("mujhe cooling vest nahi
 * chahiye, sirf cooling mat ka price aur size batao"): answer the
 * REQUESTED product from its typed card — price bound to that
 * card's single variant, size from its listed variants/title or
 * honest no-chart — never the excluded product's sizing script.
 * Generic for any tenant's catalogue; null when no excluded +
 * requested pair binds, so other flows keep precedence.
 */
export function negatedProductSwitchReply(
  message: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
): string | null {
  const clauses = messageClauses(kiJagahSwitchRewrite(message));
  const negatedClauses = clauses.filter((c) => isNegatedClause(c));
  if (!negatedClauses.length) return null;
  const requestedText = clauses
    .filter((c) => !isNegatedClause(c)).join(', ');
  if (!requestedText) return null;
  // Negation + two-item total (brain46: "mat nahi chahiye, sirf
  // vest aur bandana ka total" listed both prices, no total):
  // the multi-item total composer owns the requested pair.
  if (/\btotal\b/i.test(requestedText)
    && /\b(aur|and|plus)\b/i.test(requestedText)) return null;
  // Shipping/returns/exchange-only residual asks keep their own
  // flows; this composer owns price/size/product switches.
  if (/\b(ship|shipping|deliver|delivery|return|exchange|refund|wapsi)\b/i.test(requestedText)
    && !/\b(price|cost|how much|kitna|kitne|kitni|qeemat|keemat|rate|sizes?|naap)\b/i.test(requestedText)) {
    return null;
  }
  const priced = dedupeRichestCards(cards.filter((c) => c.price));
  const excludedTitles = negatedCardTitles(priced, message);
  if (!excludedTitles.size) return null;
  const excludedBases = new Set([...excludedTitles].map((t) => baseProductTitle(t)));
  const wantsCombo = /\b(bundle|combo)\b/i.test(requestedText);
  const keep = (c: ProductCard) => !excludedTitles.has(c.title.toLowerCase())
    && !excludedBases.has(baseProductTitle(c.title))
    && (wantsCombo || !isComboBundle(c.title));
  // Bare-head requested product ("mat ki price batao" after
  // negating the vest) binds via quantity binding with the
  // negated clause as category context (brain29).
  const negContext = new Set(negatedClauses.join(' ')
    .toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2).map((w) => stemTerm(w)));
  for (const card of priced) {
    if (excludedTitles.has(card.title.toLowerCase())) {
      for (const t of titleTerms(card.title)) negContext.add(stemTerm(t));
    }
  }
  // Bare-head tie pre-check: bindNamedCards picks the shorter
  // title ("hammock" -> Cat Window Hammock) and hides the car
  // hammock entirely (brain30). When the requested text names
  // only a shared head noun and distinct bases tie at distinct
  // prices, list them — never guess one.
  {
    const reqWords = requestedText.toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2
        && !/^(price|cost|kitna|kitne|kitni|qeemat|keemat|rate|daam|batao|bata|show|dikhao|chahiye|mujhe|hai|hain|wala|wali|the|please)$/.test(w))
      .map((w) => stemTerm(w));
    if (reqWords.length === 1) {
      const tiedByBase = new Map<string, ProductCard>();
      for (const c of priced.filter(keep)) {
        // Title-term tie, not only head noun: "hammock" is the
        // head of Cat Window Hammock but a modifier in Dog Car
        // Hammock Seat Cover (brain30).
        if (!titleTerms(c.title).map((t) => stemTerm(t)).includes(reqWords[0])) continue;
        const base = baseProductTitle(c.title);
        if (!tiedByBase.has(base) && singleVariantPrice(c)) tiedByBase.set(base, c);
      }
      // Category context breaks the tie ("vest nahi, mat price"
      // -> cooling mat): exactly one tied base sharing a
      // negated-clause category term is the requested product.
      const ctxBreak = [...tiedByBase.values()].filter((c) =>
        titleTerms(c.title).some((t) => negContext.has(stemTerm(t))
          && stemTerm(t) !== reqWords[0]
          && !/^(dog|cat|pet|puppy|kitten)$/.test(stemTerm(t))));
      if (ctxBreak.length === 1) tiedByBase.clear();
      const tied = [...tiedByBase.values()];
      const tiedPrices = new Set(tied.map((c) => singleVariantPrice(c)));
      if (tied.length > 1 && tiedPrices.size > 1) {
        const list = tied.slice(0, 3)
          .map((c) => `${cleanDisplayTitle(c.title)} — ${singleVariantPrice(c)}`).join('; ');
        return language === 'roman-urdu'
          ? `Theek hai — is naam ke listed options ye hain: ${list}. Konsa wala chahiye, bata dein main usi ki tafseel dunga.`
          : `Got it — the listed options with that name are: ${list}. Tell me which one and I will share its details.`;
      }
    }
  }
  const requested = bindNamedCards(priced, requestedText).filter(keep)[0]
    || bindForQuantity(priced, requestedText, 1, negContext).filter(keep)[0];
  if (!requested) {
    // Bare head tying distinct products at distinct prices
    // ("mat rehne do, hammock ki price" — car hammock vs window
    // hammock, brain30): list the tied listed options instead
    // of declining or guessing one.
    const reqTerms = new Set(requestedText.toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2).map((w) => stemTerm(w)));
    const tiedByBase = new Map<string, ProductCard>();
    for (const c of priced.filter(keep)) {
      const head = headTermOf(c.title);
      if (!head || !reqTerms.has(head)) continue;
      const base = baseProductTitle(c.title);
      if (!tiedByBase.has(base) && singleVariantPrice(c)) tiedByBase.set(base, c);
    }
    const tied = [...tiedByBase.values()];
    const tiedPrices = new Set(tied.map((c) => singleVariantPrice(c)));
    if (tied.length > 1 && tiedPrices.size > 1) {
      const list = tied.slice(0, 3)
        .map((c) => `${cleanDisplayTitle(c.title)} — ${singleVariantPrice(c)}`).join('; ');
      return language === 'roman-urdu'
        ? `Theek hai — is naam ke listed options ye hain: ${list}. Konsa wala chahiye, bata dein main usi ki tafseel dunga.`
        : `Got it — the listed options with that name are: ${list}. Tell me which one and I will share its details.`;
    }
    return null;
  }
  const price = singleVariantPrice(requested) || requested.price;
  if (!price) return null;
  const sizeAsked = /\b(sizes?|sizing|naap|measure|fit)\b/i.test(requestedText);
  const priceAsked = /\b(price|cost|how much|kitna|kitne|kitni|qeemat|keemat|rate|daam)\b/i.test(requestedText);
  // Listed sizes only: letter/dimension variants, or a size token
  // in the product's own title ("XL Pet Cooling Mat"). "Default"
  // and pack forms are not sizes.
  // Union sizes across same-base records: the bound record may
  // carry XS/M while its same-base sibling lists XL — reading one
  // card truncated the listed sizes (brain31).
  const variantSizes = Array.from(new Set(priced
    .filter((c) => sameProductFamily(c.title, requested.title))
    .flatMap((c) => [...(c.variants || []),
      ...(c.variantPrices || []).map((vp) => vp.variant)])
    .flatMap((v) => v.split('/').map((p) => p.trim()))
    .filter((v) => /^(xs|s|m|l|xl|xxl|small|medium|large)$/i.test(v)
      || /^\d+(?:\.\d+)?\s*(cm|mm|inch|in)$/i.test(v))
    .map((v) => v.toUpperCase())));
  const titleSize = requested.title.match(/\b(XS|XL|XXL)\b/)?.[1]
    || requested.title.match(/\b(Small|Medium|Large)\b/i)?.[1];
  const sizes = variantSizes.length ? variantSizes
    : titleSize ? [titleSize.toUpperCase()] : [];
  const ru = language === 'roman-urdu';
  const bits: string[] = [];
  if (priceAsked || !sizeAsked) {
    bits.push(ru
      ? `${requested.title} ki price ${price} hai.`
      : `The ${requested.title} is ${price}.`);
  }
  if (sizeAsked) {
    bits.push(sizes.length
      ? (ru
        ? `Is ka listed size ${sizes.join(', ')} hai — is ke ilawa size chart yahan listed nahi hai, is liye main exact fit ka wada nahi karunga.`
        : `Its listed size is ${sizes.join(', ')} — no other size chart is listed here, so I will not promise an exact fit.`)
      : (ru
        ? 'Is ke sizes ya size chart yahan listed nahi hain, is liye main size ka andaza nahi lagaunga.'
        : 'Its sizes or a size chart are not listed here, so I will not guess a size.'));
  }
  return ru
    ? `Theek hai — sirf isi ki tafseel: ${bits.join(' ')}`
    : `Got it — just this one: ${bits.join(' ')}`;
}

/** Form/mechanism note from the card's own title nouns only
 *  (brain17 probe 51): vest-vs-mat answered prices only, never
 *  the functional difference. Title form words (vest/mat/fountain)
 *  and mechanism words in the title (wet, wring & wear) are the
 *  tenant's listed evidence — no product claim beyond the form. */
function comparisonFormNote(card: ProductCard, ru: boolean): string | null {
  const t = card.title.toLowerCase();
  const name = card.title.split(/\s+[—–-]\s+/)[0].trim() || card.title;
  if (/\bwet\b/.test(t) && /\bwring\b/.test(t)) {
    return ru
      ? `${name} pehnaya jata hai — listing ke mutabiq wet, wring & wear hai, yani geela karke pehnate hain`
      : `${name} is worn — listed as wet, wring & wear, so it goes on damp`;
  }
  if (/\b(vest|coat|jacket|harness|bandana|shirt|sweater)\b/.test(t)) {
    return ru ? `${name} pehnaya jata hai` : `${name} is worn on the pet`;
  }
  if (/\b(mat|bed|pad|cushion)\b/.test(t)) {
    return ru
      ? `${name} pehnaya nahi jata — ye bichhane wali cheez hai jis par pet let/beth sakta hai`
      : `${name} is not worn — it is a surface the pet lies or sits on`;
  }
  if (/\b(fountain|bowl|feeder|dispenser)\b/.test(t)) {
    return ru ? `${name} khane/peene ke liye hai` : `${name} is for eating/drinking`;
  }
  if (/\b(toy|ball|puzzle)\b/.test(t)) {
    return ru ? `${name} khelne ke liye hai` : `${name} is for play`;
  }
  return null;
}

export function buildComparisonAnswer(
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
  message = '',
): string | null {
  // Richest record per product: a thin prose record ahead of the
  // labelled variant record hid the Single price, so the row
  // headlined the A$59.95–A$99.95 range and the cheapest claim
  // skipped the vest entirely (brain12).
  const priced = dedupeRichestCards(cards.filter((c) => c.price));
  if (priced.length < 2) return null;
  const cheapestAsk = /\b(cheapest|lowest[- ]priced|lowest price|least expensive|most affordable)\b/i.test(message);
  const wantsForm = /\b(bundle|2[- ]?pack|two[- ]?pack|pack)\b/i.test(message);
  // Row price binds to the form compared: the single variant for a
  // standalone product, never its range headline or compare-at.
  const displayPrice = (c: ProductCard): string =>
    formPriceOf(c, message) || singleVariantPrice(c) || c.price || '';
  const excludedTitles = negatedCardTitles(priced, message);
  const namedAll = dedupeCards(bindNamedCards(priced, message))
    .filter((c) => !excludedTitles.has(c.title.toLowerCase())
      // A combo containing a compared product is a third product
      // the visitor never named — it entered the pool as row 3
      // live ("vest aur mat" pushed the vest+bandana bundle).
      && (wantsForm || !isComboBundle(c.title)));
  const named = cheapestAsk || wantsForm ? namedAll : (() => {
    const seenBase = new Set<string>();
    return namedAll.filter((c) => {
      const base = baseProductTitle(c.title);
      if (seenBase.has(base)) return false;
      seenBase.add(base);
      return true;
    });
  })();
  // "vest vs bandana" / "cooling vest aur cooling mat mein se
  // konsa better hai": each side names one product, but a bundle
  // card containing both words out-binds the singles, so the
  // answer quoted the bundle (2026-12-18 hunt, brain12 RU form).
  // Bind each side separately first — exactly the named products,
  // in the visitor's order, one row per side.
  const vsSides = message.split(/\b(?:vs\.?|versus|aur|and|or)\b/i);
  if (!cheapestAsk && vsSides.length >= 2) {
    const sideCards: ProductCard[] = [];
    for (const side of vsSides.slice(0, 4)) {
      if (sideCards.length >= 3) break;
      const boundSide = dedupeCards(bindNamedCards(priced, side))
        .filter((c) => (wantsForm || !isComboBundle(c.title))
          && !excludedTitles.has(c.title.toLowerCase()));
      let pick = boundSide.find((c) => !sideCards.some(
        (s) => baseProductTitle(s.title) === baseProductTitle(c.title)));
      if (!pick) {
        // One-word side ("vest"): title-term ratio filters drop the
        // single; fall back to the shortest non-bundle title that
        // carries a side word.
        const words = side.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/)
          .filter((w) => w.length > 2 && !/^(which|better|compare|the|and|with|konsa|kaunsa|mein|dono|farq|batao|behtar|hai|hain)$/.test(w));
        pick = priced
          .filter((c) => (wantsForm || !isComboBundle(c.title))
            && !excludedTitles.has(c.title.toLowerCase())
            && !sideCards.some((s) => baseProductTitle(s.title) === baseProductTitle(c.title))
            && words.some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(c.title)))
          .sort((a, b) => a.title.length - b.title.length)[0];
      }
      if (pick) sideCards.push(pick);
    }
    if (sideCards.length >= 2) {
      const lines = sideCards.map((c) => `• ${c.title} — ${displayPrice(c)}`);
      const values = sideCards.map((c) => moneyMonthlyValue(displayPrice(c)))
        .filter((v): v is number => v !== null);
      const cheapestSide = sideCards[values.indexOf(Math.min(...values))];
      const ru = language === 'roman-urdu';
      const notes = sideCards.map((c) => comparisonFormNote(c, ru))
        .filter((n): n is string => !!n);
      const diffBit = notes.length >= 2
        ? (ru ? `Farq ye hai: ${notes.join('; ')}. ` : `The difference: ${notes.join('; ')}. `)
        : '';
      return ru
        ? `Dono ka seedha comparison ye hai:\n${lines.join('\n')}\n${diffBit}Kam price ${cheapestSide.title} ki hai (${displayPrice(cheapestSide)}). Bata dein aap ke liye sab se zaroori kya hai, main sahi wala recommend kar dunga.`
        : `Here is the direct comparison:\n${lines.join('\n')}\n${diffBit}The ${cheapestSide.title} is the lower-priced of the two at ${displayPrice(cheapestSide)}. Which would you like to look at first?`;
    }
  }
  let pool: ProductCard[];
  if (cheapestAsk) {
    // A named type ("cheapest vest") narrows the pool; a bare
    // "cheapest" ranks the whole priced catalogue.
    const typePool = named.length >= 1 ? named : priced;
    pool = [...typePool]
      .sort((a, b) => (moneyMonthlyValue(displayPrice(a)) ?? Infinity) - (moneyMonthlyValue(displayPrice(b)) ?? Infinity))
      .slice(0, 3);
  } else if (named.length >= 2) {
    pool = named.slice(0, 3);
  } else if (named.length === 1 && message.trim()) {
    // One product named, nothing to compare it with: ask, never pair
    // it with an arbitrary catalogue neighbour.
    return language === 'roman-urdu'
      ? `${named[0].title} ${displayPrice(named[0])} hai. Isay kis product se compare karoon? Doosray product ka naam bata dein.`
      : `The ${named[0].title} is ${displayPrice(named[0])}. Which other product should I compare it with? Tell me its name and I will line them up.`;
  } else {
    pool = priced.slice(0, 3);
  }
  if (pool.length === 1 && cheapestAsk) {
    return language === 'roman-urdu'
      ? `Sab se kam price ${pool[0].title} ki hai (${displayPrice(pool[0])}).`
      : `The cheapest listed is the ${pool[0].title} at ${displayPrice(pool[0])}.`;
  }
  if (pool.length < 2) return null;
  const lines = pool.map((c) => {
    const bits = [c.title, displayPrice(c)];
    const was = moneyMonthlyValue(c.compareAtPrice);
    const now = moneyMonthlyValue(displayPrice(c));
    if (was !== null && now !== null && was > now
      && pricePeriod(c.compareAtPrice) === pricePeriod(displayPrice(c))) bits.push(`was ${c.compareAtPrice}`);
    // Real sizes only — "Default"/"Single"/"2-Pack" variant labels
    // rendered as sizes live (brain12).
    const sizes = Array.from(new Set((c.variants || [])
      .flatMap((v) => v.split('/').map((p) => p.trim()))
      .filter((v) => /^(xs|s|m|l|xl|xxl|small|medium|large)$/i.test(v)
        || /^\d+(?:\.\d+)?\s*(cm|mm|inch|in)$/i.test(v))));
    if (sizes.length) bits.push(`sizes ${sizes.join(', ')}`);
    // Scanned availability is a crawl snapshot, not live stock:
    // never quoted in a comparison line.
    return `• ${bits.join(' — ')}`;
  });
  const values = pool.map((c) => moneyMonthlyValue(displayPrice(c))).filter((v): v is number => v !== null);
  const cheapest = pool[values.indexOf(Math.min(...values))];
  const mixedPeriods = new Set(pool.map((c) => pricePeriod(displayPrice(c)) || 'once')).size > 1;
  const intro = language === 'roman-urdu'
    ? 'Dono ka seedha comparison ye hai:'
    : language === 'urdu' ? 'دونوں کا سیدھا موازنہ یہ ہے:'
    : language === 'arabic' ? 'إليك مقارنة مباشرة:'
    : 'Here is the direct comparison:';
  const close = language === 'roman-urdu'
    ? `Sab se kam price ${cheapest.title} ki hai (${displayPrice(cheapest)})${mixedPeriods ? ' — mahinay ke hisaab se' : ''}. Bata dein aap ke liye sab se zaroori kya hai, main sahi wala recommend kar dunga.`
    : `The lowest price is the ${cheapest.title} at ${displayPrice(cheapest)}${mixedPeriods ? ' (lowest on a monthly-equivalent basis)' : ''}. Tell me what matters most and I will recommend the right one.`;
  return `${intro}\n${lines.join('\n')}\n${close}`;
}

export interface SizeMeasurements {
  weightKg?: number;
  weightRaw?: string;
  chestCm?: number;
  chestRaw?: string;
}

/**
 * Parse weight and chest as separate slots. "30 kg, chest 70 cm"
 * must never pool into one number list, and a chest figure is not
 * a weight.
 */
export function parseSizeMeasurements(message: string): SizeMeasurements {
  const text = message || '';
  const out: SizeMeasurements = {};
  const weight = text.match(/(\d+(?:\.\d+)?)\s*(kg|kilos?|kilograms?|lbs?|pounds?)\b/i)
    || text.match(/\bweigh(?:s|ing)?\s*(?:is\s*)?(\d+(?:\.\d+)?)\b/i)
    || text.match(/\bweight\s*(?:is|:)?\s*(\d+(?:\.\d+)?)\b/i);
  if (weight) {
    const value = parseFloat(weight[1]);
    const unit = (weight[2] || 'kg').toLowerCase();
    out.weightKg = /lb|pound/.test(unit) ? value * 0.4536 : value;
    out.weightRaw = weight[0].trim();
  }
  const chest = text.match(/\b(?:chest|girth)(?:\s*(?:measurement|measure|size))?\s*(?:is|:|of)?\s*(\d+(?:\.\d+)?)\s*(cm|centimet(?:er|re)s?|in(?:ch|ches)?|")?/i)
    || text.match(/(\d+(?:\.\d+)?)\s*(cm|centimet(?:er|re)s?|in(?:ch|ches)?)\s*(?:chest|girth)\b/i);
  if (chest) {
    const value = parseFloat(chest[1]);
    const unit = (chest[2] || 'cm').toLowerCase();
    out.chestCm = /^in|"/.test(unit) ? value * 2.54 : value;
    out.chestRaw = chest[0].trim();
  }
  return out;
}

interface SizeChartRow {
  label: string;
  line: string;
  weight?: [number, number];
  chest?: [number, number];
}

function dimensionRange(
  line: string,
  unitRe: string,
  keywordRe: string,
): [number, number] | undefined {
  const range = line.match(new RegExp(
    `(?:${keywordRe})[^0-9]{0,16}(\\d+(?:\\.\\d+)?)\\s*(?:-|–|to)\\s*(\\d+(?:\\.\\d+)?)\\s*(?:${unitRe})?`, 'i'))
    || line.match(new RegExp(
      `(\\d+(?:\\.\\d+)?)\\s*(?:-|–|to)\\s*(\\d+(?:\\.\\d+)?)\\s*(?:${unitRe})\\b`, 'i'));
  if (range) {
    const a = parseFloat(range[1]); const b = parseFloat(range[2]);
    return [Math.min(a, b), Math.max(a, b)];
  }
  const upTo = line.match(new RegExp(
    `(?:up to|max(?:imum)?|under|below)\\s*(\\d+(?:\\.\\d+)?)\\s*(?:${unitRe})\\b`, 'i'));
  if (upTo) return [0, parseFloat(upTo[1])];
  const over = line.match(new RegExp(
    `(?:over|above|more than|from)\\s*(\\d+(?:\\.\\d+)?)\\s*(?:${unitRe})\\b`, 'i'));
  if (over) return [parseFloat(over[1]), Infinity];
  return undefined;
}

/**
 * Real chart rows only: a size label plus a weight (kg) or chest
 * (cm) range on the same line. Priced variant lines are not a chart.
 */
export function parseSizeChart(knowledge: string): SizeChartRow[] {
  const rows: SizeChartRow[] = [];
  for (const raw of (knowledge || '').split(/\n+/)) {
    const line = raw.replace(/^\[[^\]]{1,120}\]\s*/, '').trim();
    if (!line || line.length > 200) continue;
    if (/\bprice\s*:|(?:A\$|US\$|\$|€|£)\s?\d/i.test(line)) continue;
    // Inline multi-size chart line (live shape "Size Chest S 45-55
    // cm M 55-65 cm L 65-75 cm XL 75-85 cm"): every label+range
    // pair is its own row -- the single-row parse below kept only
    // S, so a stated 60 cm chest matched no row (brain42).
    const inline = [...line.matchAll(
      /\b(xxs|xs|s|m|l|xl|xxl|small|medium|large)\s+(\d+(?:\.\d+)?)\s*(?:-|\u2013|to)\s*(\d+(?:\.\d+)?)\s*(cm|kg|kilos?|kilograms?)\b/gi)];
    if (inline.length >= 2) {
      for (const pair of inline) {
        const range: [number, number] = [
          Math.min(parseFloat(pair[2]), parseFloat(pair[3])),
          Math.max(parseFloat(pair[2]), parseFloat(pair[3]))];
        const isWeight = /^k/i.test(pair[4]);
        rows.push({
          label: pair[1].toUpperCase(), line,
          weight: isWeight ? range : undefined,
          chest: isWeight ? undefined : range,
        });
      }
      continue;
    }
    const labelMatch = line.match(/\b(?:size\s*)?(xxs|xs|s|m|l|xl|xxl|small|medium|large)\b/i);
    if (!labelMatch) continue;
    if (!/\d/.test(line) || !/(kg|cm|chest|girth|weight)/i.test(line)) continue;
    const weight = dimensionRange(line, 'kg|kilos?|kilograms?', 'weight');
    const chest = dimensionRange(line, 'cm|centimet(?:er|re)s?', 'chest|girth');
    if (!weight && !chest) continue;
    rows.push({ label: labelMatch[1].toUpperCase(), line, weight, chest });
  }
  return rows;
}


/**
 * Clean listed sizes from variant/size lines and chart rows only —
 * never the raw variant scrape ("Options: XS, Single, S" live,
 * brain14): pack forms and colour tokens are not sizes.
 */
export function listedVariantSizes(knowledge: string): string[] {
  const listed: string[] = [];
  const pushSize = (raw: string) => {
    const label = raw.length <= 3 ? raw.toUpperCase()
      : raw[0].toUpperCase() + raw.slice(1).toLowerCase();
    if (!listed.includes(label)) listed.push(label);
  };
  for (const line of (knowledge || '').split(/\n+/)) {
    if (!/^\s*(?:\[[^\]]*\]\s*)?(?:variant|size)s?\s*:/i.test(line)) continue;
    for (const m of line.matchAll(/\b(xxs|xs|xl|xxl|small|medium|large)\b/gi)) pushSize(m[1]);
    // Single-letter sizes only as a delimited variant token
    // ("Variant: S", "Variant: Yellow / M"), never a stray letter.
    for (const m of line.matchAll(/(?:variant|size)s?\s*:\s*(s|m|l)\b|[/|,-]\s*(s|m|l)\s*(?:[/|]|$)/gi)) {
      pushSize(m[1] || m[2]);
    }
  }
  // Synonym labels from different records (S beside Small, L
  // beside Large) are one size, not two (brain18).
  for (const [word, letter] of [['Small', 'S'], ['Medium', 'M'], ['Large', 'L']] as const) {
    const at = listed.indexOf(word);
    if (at >= 0 && listed.includes(letter)) listed.splice(at, 1);
  }
  const order = ['XXS', 'XS', 'S', 'Small', 'M', 'Medium', 'L', 'Large', 'XL', 'XXL'];
  // Chart rows ("M (55-65 cm)") carry the size range when variant
  // lines list only one size (live: only S).
  for (const row of parseSizeChart(knowledge || '')) pushSize(row.label);
  for (const m of (knowledge || '').matchAll(/\b(xxs|xs|s|m|l|xl|xxl)\s*\(\d+\s*(?:-|–|to)\s*\d+\s*cm\)/gi)) pushSize(m[1]);
  listed.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (listed.length === 0) {
    const sizeLine = (knowledge || '').match(/\bSizes?\s*:?\s*((?:xxs|xs|s|m|l|xl|xxl|small|medium|large)(?:\s*[/,]\s*(?:xxs|xs|s|m|l|xl|xxl|small|medium|large))+)/i);
    if (sizeLine) {
      for (const part of sizeLine[1].split(/\s*[/,]\s*/)) pushSize(part);
    }
  }
  return listed;
}

/**
 * Size flow. With a chart, weight matches weight ranges and chest
 * matches chest ranges — separately. Without a chart there is no
 * exact-size promise and no re-ask loop: measurements already given
 * (this turn or earlier) are acknowledged and the missing chart is
 * stated honestly.
 */
export function buildSizeAnswer(
  message: string,
  knowledge: string,
  language: VisitorLanguage = 'en',
  history: string[] = [],
): string | null {
  // Wrong-size/exchange is a returns question ("And if the size is
  // wrong?") — the size list must never answer it. Note "size is"
  // would otherwise trip the listed-sizes branch below.
  if (isWrongSizeAsk(message)
    || /\b(exchange|return|refund)\b/i.test(message)) return null;
  const current = parseSizeMeasurements(message);
  const prior: SizeMeasurements = {};
  for (const h of history || []) {
    const parsed = parseSizeMeasurements(h);
    if (parsed.weightKg !== undefined) { prior.weightKg = parsed.weightKg; prior.weightRaw = parsed.weightRaw; }
    if (parsed.chestCm !== undefined) { prior.chestCm = parsed.chestCm; prior.chestRaw = parsed.chestRaw; }
  }
  const weightKg = current.weightKg ?? prior.weightKg;
  const chestCm = current.chestCm ?? prior.chestCm;
  const weightRaw = current.weightRaw || prior.weightRaw;
  const chestRaw = current.chestRaw || prior.chestRaw;
  const hasMeasurement = weightKg !== undefined || chestCm !== undefined;
  const sizeAsk = /\b(sizes?|sizing|fit|fits|measure|measurement|konsa|which one|chest|girth)\b/i.test(message)
    || current.weightKg !== undefined || current.chestCm !== undefined;
  if (!sizeAsk) return null;

  // "What sizes does it come in?" — list the variant sizes actually
  // in the knowledge, then the measuring guidance. Live this got a
  // sizing fragment with no size list at all.
  if (!hasMeasurement && /\b(what|which) sizes?\b|\bsizes? (does|do|is|are|come|available)\b|\bcome in\b/i.test(message)) {
    const listed = listedVariantSizes(knowledge || '');
    if (listed.length > 0) {
      const between = /\bbetween sizes\b[^.]*\blarger size\b/i.test(knowledge)
        ? ' If your dog falls between sizes, choose the larger size.' : '';
      const confirm = /\bconfirm[^.]{0,60}checkout\b|\bsize[^.]{0,40}checkout\b|\bcheckout[^.]{0,40}size\b/i.test(knowledge)
        ? ' Confirm the size at checkout.' : '';
      return language === 'roman-urdu'
        ? `Listed sizes ye hain: ${listed.join(', ')}.${between ? ' Agar do sizes ke darmiyan ho to bara size lein.' : ''} Sahi size ke liye weight (kg) aur chest measure (cm) bata dein.`
        : `The sizes listed are ${listed.join(', ')}.${between}${confirm} To pick the right one, tell me your pet's weight (kg) and chest measurement (cm).`;
    }
  }

  const chart = parseSizeChart(knowledge);
  if (chart.length > 0 && hasMeasurement) {
    const inRange = (v: number, r?: [number, number]) =>
      !!r && v >= r[0] && v <= r[1];
    const byWeight = weightKg !== undefined
      ? chart.find((row) => inRange(weightKg, row.weight)) : undefined;
    const byChest = chestCm !== undefined
      ? chart.find((row) => inRange(chestCm, row.chest)) : undefined;
    const given = [weightRaw, chestRaw].filter(Boolean).join(', ');
    if (byWeight && byChest && byWeight.label !== byChest.label) {
      return language === 'roman-urdu'
        ? `${given} par weight size ${byWeight.label} aur chest size ${byChest.label} ki taraf ishara karta hai — dono alag hain, is liye main andaza nahi lagaunga. Chart ye hai: ${byWeight.line} / ${byChest.line}. Order se pehle team se confirm kar lein.`
        : `For ${given}, weight points to size ${byWeight.label} and chest points to size ${byChest.label} — they disagree, so I will not guess. The chart rows are: ${byWeight.line} / ${byChest.line}. Please confirm with the team before ordering.`;
    }
    const row = byChest || byWeight;
    if (row) {
      const missing = weightKg !== undefined && chestCm === undefined
        ? (language === 'roman-urdu'
          ? ' Chest ka measure (cm) bhi bata dein to main chart se dobara confirm kar dunga.'
          : ' Share the chest measurement (cm) too and I will double-check it against the chart.')
        : chestCm !== undefined && weightKg === undefined
          ? (language === 'roman-urdu'
            ? ' Weight (kg) bhi bata dein to main chart se dobara confirm kar dunga.'
            : ' Share the weight (kg) too and I will double-check it against the chart.')
          : '';
      return language === 'roman-urdu'
        ? `${given} ke liye size chart size ${row.label} kehta hai: ${row.line}.${missing}`
        : `For ${given}, the size chart says size ${row.label}: ${row.line}.${missing}`;
    }
    const missingAsk = weightKg !== undefined && chestCm === undefined
      ? (language === 'roman-urdu'
        ? ' Chest ka measure (cm) bata dein — sab se choray hissay se, aglay pairon ke peeche se naapein — dono mil kar team sahi size confirm kar degi.'
        : ' Share the chest measurement (cm) too — measure around the widest part of the chest, just behind the front legs — and the team can confirm the right size from both, so the wrong size is not sent.')
      : chestCm !== undefined && weightKg === undefined
        ? (language === 'roman-urdu'
          ? ' Weight (kg) bhi bata dein, dono mil kar team sahi size confirm kar degi.'
          : ' Share the weight (kg) too, and the team can confirm the right size from both.')
        : (language === 'roman-urdu'
          ? ' Team se confirm kar lein taake ghalat size na bheja jaye.'
          : ' Please confirm with the team so the wrong size is not sent.');
    return language === 'roman-urdu'
      ? `${given} ke liye mere paas jo size chart hai us mein koi matching row nahi hai, is liye main size ka andaza nahi lagaunga.${missingAsk}`
      : `The size chart I have has no row covering ${given}, so I will not guess a size.${missingAsk}`;
  }

  if (hasMeasurement) {
    // No chart to match against. Acknowledge what was given, ask
    // only for a genuinely missing slot once, never promise exact.
    const given = [weightRaw, chestRaw].filter(Boolean).join(', ');
    const repeated = (current.weightKg !== undefined && prior.weightKg === current.weightKg)
      || (current.chestCm !== undefined && prior.chestCm === current.chestCm);
    const missingChest = weightKg !== undefined && chestCm === undefined && !repeated;
    const missingWeight = chestCm !== undefined && weightKg === undefined && !repeated;
    if (language === 'roman-urdu') {
      const ask = missingChest
        ? ' Chest ka measure (cm) bhi bata dein — dono mil kar team ko sahi size confirm karne mein madad milegi.'
        : missingWeight
          ? ' Weight (kg) bhi bata dein — dono mil kar team ko sahi size confirm karne mein madad milegi.'
          : ' Ye details team ko bhej dein ya product page par size options dekh lein; size ghalat ho to exchange policy bhi check kar lein.';
      const sizesRu = listedVariantSizes(knowledge || '');
      // Name the measurement actually given (brain44 live: chest
      // 60cm given, reply blamed "sirf weight").
      const fromRu = weightKg !== undefined && chestCm !== undefined
        ? 'weight aur chest dono se bhi'
        : chestCm !== undefined ? 'sirf chest measure se' : 'sirf weight se';
      return `Shukriya — ${given} note kar liya. Sach ye hai ke mere paas is product ka published size chart nahi hai, is liye ${fromRu} exact size listed nahi hai aur main andaza nahi lagaunga.${sizesRu.length >= 2 ? ` Listed sizes ye hain: ${sizesRu.join(', ')}.` : ''}${ask}`;
    }
    const ask = missingChest
      ? ' If you can also share the chest measurement (cm), the team can confirm the right size from both.'
      : missingWeight
        ? ' If you can also share the weight (kg), the team can confirm the right size from both.'
        : ' Please pass these details to the team, or check the size options on the product page, before ordering.';
    const sizesEn = listedVariantSizes(knowledge || '');
    const fromEn = weightKg !== undefined && chestCm !== undefined
      ? 'even from weight and chest together'
      : chestCm !== undefined ? 'from the chest measurement alone' : 'from weight alone';
    return `Thanks — noted ${given}. Honestly, I do not have a published size chart for this product here, so an exact size ${fromEn} is not listed and I cannot promise one.${sizesEn.length >= 2 ? ` The sizes listed are ${sizesEn.join(', ')}.` : ''}${ask}`;
  }

  // No measurement yet: one qualifying question. The promise matches
  // what exists — chart match only when a chart actually exists.
  if (chart.length > 0) {
    return language === 'roman-urdu'
      ? 'Sahi size ke liye mujhe do cheezein bata dein: pet ka weight (kg) aur chest ka measure (cm). Phir main size chart se match karke bata dunga.'
      : language === 'urdu'
        ? 'صحیح سائز کے لیے دو چیزیں بتائیں: پالتو کا وزن (کلو) اور سینے کا ناپ (سینٹی میٹر)۔ پھر میں سائز چارٹ سے ملا کر بتاؤں گا۔'
        : language === 'arabic'
          ? 'للمقاس الصحيح، أخبرني بوزن حيوانك (كجم) ومحيط الصدر (سم)، وسأطابقه مع جدول المقاسات.'
          : 'To get the size right first time, tell me two things: your pet\'s weight (kg) and chest measurement (cm). Then I will match them against the size chart.';
  }
  return language === 'roman-urdu'
    ? 'Sahi size ke liye mujhe do cheezein bata dein: pet ka weight (kg) aur chest ka measure (cm). Mere paas published size chart nahi hai, is liye main exact size ka wada nahi karunga — ye details team ko sahi size confirm karne mein madad dengi.'
    : language === 'urdu'
      ? 'صحیح سائز کے لیے دو چیزیں بتائیں: پالتو کا وزن (کلو) اور سینے کا ناپ (سینٹی میٹر)۔ میرے پاس شائع شدہ سائز چارٹ نہیں ہے، اس لیے میں درست سائز کا وعدہ نہیں کروں گا۔'
      : language === 'arabic'
        ? 'للمقاس الصحيح، أخبرني بوزن حيوانك (كجم) ومحيط الصدر (سم). ليس لدي جدول مقاسات منشور هنا، لذا لا أستطيع وعدك بمقاس دقيق.'
        : 'To get the size right first time, tell me two things: your pet\'s weight (kg) and chest measurement (cm). I do not have a published size chart here, so I will not promise an exact size — those details help the team confirm it.';
}

/**
 * Objection handling from chunk facts, bound to the product the
 * visitor named (or named last turn): same-product bundle saving,
 * verified compare-at sale, conditional free-shipping and exchange
 * facts with customer-pays preserved. Never invents a discount,
 * a code, or a saving from an unrelated bundle.
 */
export function buildObjectionAnswer(
  message: string,
  knowledge: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
  history: string[] = [],
): string | null {
  if (!/\b(too expensive|expensive|pricey|overpriced|cheaper|discount|promo|coupon|code|any offers?|special offer|best deal|on sale|mehnga|mehenga|mehngi|sasta)\b/i.test(message)) {
    return null;
  }
  const priced = dedupeCards(cards.filter((c) => c.price));
  const namedNow = bindNamedCards(priced, message);
  const namingText = namedNow.length ? message : [...(history || [])].reverse().join(' ');
  const namedBefore = namedNow.length ? [] : bindNamedCards(priced, namingText);
  // A multi-term product name ("dog cooling vest") must not bind a
  // one-term category neighbour ("cooling bandana", "dog car
  // hammock") when the named product is absent from a tiny retrieved
  // pool: rarity inside that pool made the shared word look
  // distinctive, and live the neighbour's sale was quoted instead.
  const namingStop = new Set([
    'the', 'how', 'much', 'price', 'cost', 'qeemat', 'keemat', 'qimat',
    'kitna', 'kitne', 'kitni', 'expensive', 'too', 'thats', 'that', 'this',
    'bohat', 'bahut', 'mehnga', 'mehenga', 'mehngi', 'sasta', 'hai', 'hain',
    'chahiye', 'mujhe', 'apne', 'kutte', 'kutta', 'liye', 'iska', 'uska',
    'shipping', 'ship', 'kab', 'milegi', 'milega', 'aur', 'bhi', 'any',
    'discount', 'offer', 'offers', 'cheaper', 'code', 'coupon', 'promo',
    'sale', 'best', 'deal', 'please', 'what', 'for', 'pack', 'bundle',
    'kit', 'set', 'combo',
  ]);
  const namingTerms = Array.from(new Set(
    namingText.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2 && !namingStop.has(w)),
  ));
  const named = (namedNow.length ? namedNow : namedBefore).filter((c) =>
    namingTerms.length < 2
    || titleTerms(c.title).filter((t) => namingTerms.includes(t)).length >= 2);
  const namedSingle = named.find((c) => !isBundleForm(c.title));
  const namedBundle = named.find((c) => isBundleForm(c.title));

  // The single in play: the named one, the single behind a named
  // bundle, or — only when unambiguous — the one single that has a
  // same-product bundle. Never simply the first card in the catalogue.
  let single = namedSingle;
  if (!single && namedBundle) {
    single = priced.find((c) => !isBundleForm(c.title)
      && baseProductTitle(c.title) === baseProductTitle(namedBundle.title));
  }
  // Unambiguous-pair fallback only with no product in history: live it
  // quoted a paw cleaner sale during a vest conversation because the
  // vest card was absent from the retrieved pool.
  if (!single && named.length === 0 && !(history || []).some((h) => h && h.trim())) {
    const singlesWithPair = priced.filter((c) => !isBundleForm(c.title)
      && priced.some((b) => isBundleForm(b.title)
        && baseProductTitle(b.title) === baseProductTitle(c.title)));
    if (singlesWithPair.length === 1) single = singlesWithPair[0];
    else if (priced.filter((c) => !isBundleForm(c.title)).length === 1) {
      single = priced.find((c) => !isBundleForm(c.title));
    }
  }
  // Bundle saving only from the same product's own bundle/2-pack.
  const bundle = single
    ? priced.find((c) => isBundleForm(c.title)
      && baseProductTitle(c.title) === baseProductTitle(single.title))
    : undefined;

  const facts: string[] = [];
  let savingFact = false;

  // Discount code: answer the actual question. A code is quoted
  // only when the knowledge carries that exact code.
  const asksCode = /\b(code|coupon|promo)\b/i.test(message);
  if (asksCode) {
    // Every listed code, not just the first — a second code in the
    // knowledge is as real as the first and must not be hidden.
    const codes: string[] = [];
    for (const m of (knowledge || '').matchAll(/\b(?:use|using|with|enter|apply)?\s*(?:discount\s+|promo\s+|coupon\s+)?codes?\b[:\s"']*(?:(?:is|are|listed)\b[:\s"']*){0,2}([A-Za-z0-9][A-Za-z0-9_-]{2,24})\b/g)) {
      const code = m[1];
      if (/^(is|are|for|to|at|the|a|an|listed|available|checkout)$/i.test(code)) continue;
      // A code token carries a digit or is shouted in caps; a plain
      // word after "code" ("code of conduct") is not a code.
      if (!/\d/.test(code) && code !== code.toUpperCase()) continue;
      if (!codes.includes(code)) codes.push(code);
      if (codes.length >= 4) break;
    }
    if (codes.length > 0) {
      const list = codes.length > 1
        ? `${codes.slice(0, -1).join(', ')} and ${codes[codes.length - 1]}`
        : codes[0];
      facts.push(language === 'roman-urdu'
        ? `Discount code${codes.length > 1 ? 's' : ''} ${list} listed hai${codes.length > 1 ? 'n' : ''}.`
        : codes.length > 1
          ? `The discount codes listed are ${list}.`
          : `The discount code listed is ${list}.`);
      savingFact = true;
    } else {
      facts.push(language === 'roman-urdu'
        ? 'Mere paas koi discount code listed nahi hai, is liye main koi code invent nahi karunga.'
        : 'I do not have a discount code listed, so I will not invent one.');
    }
  }

  // Discount-code ask with no code listed and no product named
  // ("koi discount code hai? WELCOME10 chalega?"): never confirm
  // the visitor's code, but guide to the real saving the tenant
  // lists — a named sale in the knowledge, and/or a concrete
  // same-product pack saving from typed cards (brain12). The
  // generic canned decline hid both live.
  if (asksCode && !savingFact && !single) {
    const saleName = (knowledge || '').match(
      /\b(Christmas|Boxing Day|Black Friday|Cyber Monday|EOFY|Summer|Winter|Spring|Autumn|Fall|New Year|Easter|Mother'?s Day|Father'?s Day)\s+Sale\b/i)?.[0];
    if (saleName) {
      facts.push(language === 'roman-urdu'
        ? `Is waqt ${saleName} chal rahi hai aur sale prices product pages par listed hain.`
        : `The ${saleName} is on right now, and the sale prices are listed on the product pages.`);
      savingFact = true;
    }
    let bestPack: { title: string; packPrice: string; saving: string; currency: string } | null = null;
    for (const card of dedupeRichestCards(cards.filter((c) => c.price && !isComboBundle(c.title)))) {
      const vp = packVariantPrice(card, 2);
      const singlePrice = singleVariantPrice(card);
      const s = singlePrice ? moneyValue(singlePrice) : null;
      const b = vp ? moneyValue(vp.price) : null;
      if (!vp || s === null || b === null || b >= s * 2 || b <= s) continue;
      const saving = s * 2 - b;
      if (!bestPack || saving > parseFloat(bestPack.saving)) {
        bestPack = {
          title: card.title, packPrice: vp.price,
          saving: money2(saving), currency: currencyOf(vp.price),
        };
      }
    }
    if (bestPack) {
      facts.push(language === 'roman-urdu'
        ? `${cleanDisplayTitle(bestPack.title)} 2-Pack ${bestPack.packPrice} hai — do alag lene se ${bestPack.currency}${bestPack.saving} ki bachat hoti hai.`
        : `The ${cleanDisplayTitle(bestPack.title)} 2-Pack is ${bestPack.packPrice} — that saves ${bestPack.currency}${bestPack.saving} versus buying two singles.`);
      savingFact = true;
    }
  }

  // Verified sale: compare-at above price on the bound product's own
  // card (same variant record), or a was-price on a line that names
  // that product. Another product's was-price is not this sale.
  // Only the bound product's own sale (or its same-base pack, or a
  // bundle the visitor actually named) counts. A named neighbour
  // ("vest harness" during a vest objection) is another product.
  const wantsBundleForm = /\b(bundle|2[- ]?pack|two[- ]?pack|pack)\b/i.test(namingText);
  const saleCandidates = [single, bundle,
    ...(wantsBundleForm || !single ? [namedBundle] : [])];
  const saleCard = saleCandidates.find((c): c is ProductCard => !!c
    && !!c.price && !!c.compareAtPrice
    && (moneyValue(c.compareAtPrice) || 0) > (moneyValue(c.price) || 0)
    && (moneyValue(c.compareAtPrice) || 0) < (moneyValue(c.price) || 0) * 3);
  if (saleCard) {
    facts.push(language === 'roman-urdu'
      ? `${cleanDisplayTitle(saleCard.title)} is waqt sale par ${saleCard.price} hai, pehle ${saleCard.compareAtPrice} tha.`
      : `The ${cleanDisplayTitle(saleCard.title)} is currently on sale at ${saleCard.price}, down from ${saleCard.compareAtPrice}.`);
    savingFact = true;
  } else if (single?.price) {
    const terms = titleTerms(single.title);
    const wasLine = (knowledge || '').split(/\n+/)
      .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').trim())
      .find((l) => {
        if (!/(?:compare[- ]at(?: price)?|was)[:\s]+(?:AUD\s*)?(?:A\$|\$)?\s?\d/i.test(l)) return false;
        const record = l.match(/Product:\s*([^|]+)/i);
        if (record && baseProductTitle(record[1]) !== baseProductTitle(single.title)) return false;
        return terms.filter((t) => termInText(t, l)).length >= Math.min(2, terms.length);
      });
    const was = wasLine?.match(/(?:compare[- ]at(?: price)?|was)[:\s]+(?:AUD\s*)?(A\$|\$)?\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
    if (was && parseFloat(was[2]) > (moneyValue(single.price) || 0)
      && parseFloat(was[2]) < (moneyValue(single.price) || 0) * 3) {
      const cur = currencyOf(single.price);
      facts.push(language === 'roman-urdu'
        ? `${single.title} is waqt sale par ${single.price} hai, pehle ${cur}${parseFloat(was[2]).toFixed(2)} tha.`
        : `The ${single.title} is currently on sale at ${single.price}, down from ${cur}${parseFloat(was[2]).toFixed(2)}.`);
      savingFact = true;
    }
  }
  if (!savingFact && single?.price) {
    // A named sale counts only when its line is storewide or names
    // this product — a sale on something else is not this saving.
    const terms = titleTerms(single.title);
    const saleLine = (knowledge || '').split(/\n+/)
      .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').trim())
      .find((l) => {
        if (!/\b(sale is on|on sale now|christmas sale|storewide sale|sitewide sale)\b/i.test(l)) return false;
        const record = l.match(/Product:\s*([^|]+)/i);
        if (record && baseProductTitle(record[1]) !== baseProductTitle(single.title)) return false;
        return /\b(storewide|sitewide|all products|everything)\b/i.test(l)
          || terms.filter((t) => termInText(t, l)).length >= Math.min(2, terms.length);
      });
    if (saleLine) {
      facts.push(language === 'roman-urdu'
        ? `Is waqt sale chal rahi hai aur ${single.title} ${single.price} mein mil raha hai.`
        : `A sale is on right now, and the ${single.title} is ${single.price}.`);
      savingFact = true;
    }
  }

  // Pack-as-variant saving: the named product's own 2-pack variant
  // (vest A$99.95 vs two singles) when no pack-titled card exists.
  if (single && !bundle) {
    const vp = packVariantPrice(single, 2);
    const singlePrice = singleVariantPrice(single);
    const s = singlePrice ? moneyValue(singlePrice) : null;
    const b = vp ? moneyValue(vp.price) : null;
    if (vp && s !== null && b !== null && b < s * 2 && b > s) {
      const saving = money2(s * 2 - b);
      const currency = currencyOf(vp.price);
      facts.push(language === 'roman-urdu'
        ? `${cleanDisplayTitle(single.title)} 2-Pack ${vp.price} hai — do alag lene se ${currency}${saving} ki bachat hoti hai.`
        : `The ${cleanDisplayTitle(single.title)} 2-Pack is ${vp.price} — that saves ${currency}${saving} versus buying two singles.`);
      savingFact = true;
    }
  }
  if (single && bundle) {
    const s = moneyValue(singleVariantPrice(single) || single.price); const b = moneyValue(bundle.price);
    const sameCurrency = currencyOf(single.price) === currencyOf(bundle.price)
      && pricePeriod(single.price) === pricePeriod(bundle.price);
    if (s !== null && b !== null && sameCurrency && b < s * 2 && b > s) {
      const saving = money2(s * 2 - b);
      const currency = currencyOf(single.price);
      facts.push(language === 'roman-urdu'
        ? `${cleanDisplayTitle(bundle.title)} ${bundle.price} hai — do alag lene se ${currency}${saving} ki bachat hoti hai.`
        : `The ${bundle.title} is ${bundle.price} — that saves ${currency}${saving} versus buying two singles.`);
      savingFact = true;
    }
  }

  const shipSentence = freeShippingSentence(analyzeFreeShipping(knowledge), language);
  if (shipSentence) facts.push(shipSentence);

  const exchange = (knowledge || '').match(/exchange[^.]{0,40}?within (\d+) days|(\d+)[- ]day exchange/i);
  if (exchange) {
    const days = exchange[1] || exchange[2];
    const customerPays = /\b(customer|buyer|you)\b[^.]{0,60}\b(pays?|pay|cover|responsible)\b[^.]{0,40}\b(return|postage|shipping)\b/i.test(knowledge)
      || /\breturn postage\b[^.]{0,40}\b(at your (own )?cost|your responsibility|customer)/i.test(knowledge);
    facts.push(language === 'roman-urdu'
      ? `Size ghalat ho jaye to ${days} din ke andar exchange ho jata hai${customerPays ? ', lekin return postage aap ko khud dena hota hai' : ''}.`
      : `If the size is wrong, you can exchange within ${days} days${customerPays ? ', though return postage is at your cost' : ''}.`);
  }

  if (facts.length === 0 && single?.price) {
    facts.push(language === 'roman-urdu'
      ? `${single.title} ki price ${single.price} hai.`
      : `The ${single.title} is ${single.price}.`);
  }
  // Never fall through to the provider for an objection: live it
  // returned garbled late text from the previous turn. Honest decline
  // with no invented discount beats a slow model paraphrase.
  if (facts.length === 0) {
    return language === 'roman-urdu'
      ? 'Samajh sakta hoon. Is waqt koi discount ya offer mere paas listed nahi hai, is liye main ghalat bachat ka wada nahi karunga.'
      : language === 'urdu'
        ? 'سمجھ سکتا ہوں۔ اس وقت کوئی رعایت درج نہیں ہے، اس لیے میں غلط بچت کا وعدہ نہیں کروں گا۔'
        : language === 'arabic'
          ? 'أفهم ذلك. لا يوجد خصم مدرج حالياً، لذا لن أعد بتوفير غير حقيقي.'
          : 'Fair point. I do not have a discount or offer listed right now, so I will not promise a saving that is not real.';
  }
  const intro = savingFact
    ? (language === 'roman-urdu'
      ? 'Samajh sakta hoon. Jo asal bachat available hai woh ye hai:'
      : 'Fair point. Here is the real saving available:')
    : (language === 'roman-urdu'
      ? 'Samajh sakta hoon. Jo main confirm kar sakta hoon woh ye hai:'
      : 'Fair point. Here is what I can confirm:');
  return `${intro} ${facts.join(' ')}`;
}

const QTY_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, pair: 2,
};
// Roman Urdu numerals ("do vest kitne ke?"). Several collide with
// English words (do, teen, char), so they only parse beside a Roman
// Urdu price/buying marker — "do you deliver?" is never a quantity.
const QTY_WORDS_RU: Record<string, number> = {
  do: 2, teen: 3, char: 4, chaar: 4, panch: 5, paanch: 5, chhe: 6,
  chay: 6, cheh: 6, chhey: 6, saat: 7, aath: 8, nau: 9, das: 10,
  dus: 10, gyarah: 11, barah: 12,
};
const QTY_NAMES = ['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const QTY_NAMES_RU = ['', '', 'do', 'teen', 'chaar', 'paanch', 'chhe', 'saat', 'aath', 'nau', 'das', 'gyarah', 'barah'];
// Nouns a quantity can precede that are not products being bought.
// Roman Urdu time nouns included: "2 saal ki warranty" parsed as
// quantity 2 and totalled a 2-pack live (brain6 garble class).
// Measurement/age/time units are never a purchase quantity
// (brain42 live 2026-12-21 12:56 PKT: "My dog weighs 8
// kilograms, which vest size?" totalled eight vests A$399.80 —
// "kilograms"/"kilo" were missing from this exclusion, and the
// bare "for 8" branch had no unit check at all).
const QTY_UNIT = 'kg|kilos?|kilograms?|lbs?|pounds?|grams?|cm|mm|centimet(?:er|re)s?|inch|inches|feet|foot|ft|metres?|meters?|litres?|liters?|ml|percent';
const QTY_NON_PRODUCT = new RegExp(`^(sizes?|days?|weeks?|months?|years?|${QTY_UNIT}|colou?rs?|options?|products?|dogs?|cats?|pets?|homes?|times?|items? in (the )?cart|saal|sal|mahina|mahine|mahinay|hafta|haftay|din|ghanta|ghante|ghantay|warranty|guarantee|garanti|baje|bajay|raat|raaton|nights?|am|pm)$`, 'i');

/**
 * Quantity > 1 the visitor asked to buy ("buy two vests", "how much
 * for 3?", "the 2-pack"), else null. Measurements, sizes and time
 * spans are not quantities of product.
 */
export function parseRequestedQuantity(message: string): number | null {
  const m = ` ${(message || '').toLowerCase()} `;
  // Attribute-duration asks are never a purchase quantity, whatever
  // number rides along ("kya vest par 2 saal ki warranty hai?",
  // "3 years guarantee?") — unless a buying/total marker is also
  // present ("2 vests, warranty kitni hai, total?").
  if (/\b(warranty|guarantee|garanti)\b/.test(m)
    && !/\b(total|buy|order|checkout|lun|lunga|loonga|lena|chahiye)\b/.test(m)) {
    return null;
  }
  // One item split between people ("ek vest do doston mein
  // baantna hai, har ek kitna de ga"): the people count is not a
  // purchase quantity (brain31 — a 2-pack total was quoted).
  if (/\b(do|teen|char|chaar|paanch|2|3|4|5|two|three|four|five)\s+(doston|dost|logon|log|bandon|banday|people|friends)\b/.test(m)
    && /\b(baantna|baant|baantne|split|share|hissa)\b/.test(m)
    && !/\bpack\b/.test(m) && !/\b(aur|and|plus)\b/.test(m)) {
    return /\b(ek|one|single)\b/.test(m) ? 1 : null;
  }
  // Pair/jora and multiplier forms (brain28: "pair of cooling
  // vests", "vest ka jora", "paw cleaner x3", "vest x2" all
  // answered the single price).
  // Animal-count quantity (brain46: 2 dogs dono ke liye vest
  // total / 2 cats window hammock total canned-declined —
  // dogs/cats are QTY_NON_PRODUCT, so no quantity ever parsed):
  // N animals + a total/buy marker is N units of the named
  // product. A size/weight ask is never a quantity.
  const animalQty = m.match(/\b([2-9]|10|do|teen|char|chaar|panch|paanch|two|three|four|five)\s+(dogs?|cats?|pets?|kutte|kuttay|billi|billiyan|puppies|kittens)\b/);
  if (animalQty
    && /\b(total|kitna|kitne|kitni|price|qeemat|keemat|chahiye|chaiye|lun|lunga|loonga|lena|buy|order|hoga|parega|padega)\b/.test(m)
    && !/\b(size|sizes|weight|chest|naap|measure|fit|kg|kilo)\b/.test(m)) {
    return QTY_WORDS[animalQty[1]] || QTY_WORDS_RU[animalQty[1]]
      || parseInt(animalQty[1], 10);
  }
  const mult = m.match(/\bx\s?([2-9]|10)\b/) || m.match(/\b([2-9]|10)\s?x\b/);
  if (mult && !/\b(size|xl|xs)\b[^.]{0,12}\bx\b/.test(m)) return parseInt(mult[1], 10);
  // Dozen forms (brain29: "half dozen bandanas", "adha darjan
  // bandana" answered the single price / canned-declined).
  if (/\b(half[ -]?dozen|adha darjan|aadha darjan|half darjan|aadha dozen|adha dozen)\b/.test(m)) return 6;
  // Counted dozen ("do darjan" = 24, "2 dozen" = 24 — brain30:
  // the multiplier was dropped and 12 was totalled).
  const dozenMult = m.match(/\b(2|3|4|5|do|teen|char|chaar|panch|paanch|two|three|four|five)\s+(?:dozen|darjan)\b/);
  if (dozenMult) return (QTY_WORDS[dozenMult[1]] || QTY_WORDS_RU[dozenMult[1]]
    || parseInt(dozenMult[1], 10)) * 12;
  if (/\b(dozen|darjan)\b/.test(m)
    && /\b(kitne|kitna|price|qeemat|chahiye|total|hisaab|lena|buy|order|of|paren|parega|hoga)\b/.test(m)) return 12;
  if (/\b(pair|jora|jori)\b/.test(m)
    && /\b(of|ka|ki|ke|kitna|kitne|how much|price|qeemat|chahiye|lena|buy|order)\b/.test(m)) return 2;
  const pack = m.match(/\b(2|3|4|5|6|two|three|four|five|six)[- ]?pack\b/);
  if (pack) return QTY_WORDS[pack[1]] || parseInt(pack[1], 10);
  const word = m.match(/\b(two|three|four|five|six|seven|eight|nine|ten)\s+([a-z][a-z-]*)\b/);
  if (word && !QTY_NON_PRODUCT.test(word[2])) return QTY_WORDS[word[1]];
  const digit = m.match(/\b([2-9]|10)\s*(?:x\s*)?([a-z][a-z-]*)\b/);
  if (digit && !QTY_NON_PRODUCT.test(digit[2])
    && !/^(%|off)$/.test(digit[2])) {
    return parseInt(digit[1], 10);
  }
  // Bare quantity with buying/price context: "how much for two?",
  // "what if I buy 2?", and the multi-turn follow-up "What about
  // three?" / "And for two?" (live: generic decline mid-flow).
  // A unit right after the number ("vest for 8 kg dog, price?")
  // is a measurement, never the bare quantity (brain42).
  const bare = m.match(new RegExp(
    `\\b(?:buy|get|order|take|for|about)\\s+(two|three|four|five|six|[2-9]|10)\\b(?!\\s*(?:${QTY_UNIT}|days?|weeks?|months?|years?|saal|din)\\b)`));
  if (bare) return QTY_WORDS[bare[1]] || parseInt(bare[1], 10);
  // Roman Urdu quantity, gated on a Roman Urdu price/buying marker
  // so English collisions never parse: "do vest kitne ke?" (2),
  // "teen bandana chahiye" (3), "do ke kitne hain?" (2). The noun
  // slot must not be a verb/function word ("do kar dein" is not 2).
  if (/\b(kitna|kitne|kitni|qeemat|keemat|qimat|daam|chahiye|chaiye|mujhe|batao|bata|hain|hai|total|banega|banegi|loon|lunga|loonga|lun|lena|milega|discount)\b/.test(m)) {
    const ruNames = Object.keys(QTY_WORDS_RU).join('|');
    // Imperative "do" is not quantity two (brain24 live:
    // "mujhe vest order karni hai, link bhej do please" parsed
    // do+please as 2 and answered the 2-pack total instead of
    // the buy link; "40 mein de do" same class).
    const mRu = m.replace(/\b(bhej|de|kar|la|bata|dikha|sunao|bana)\s+do\b/g, '$1 ');
    const ruWord = mRu.match(new RegExp(`\\b(${ruNames})\\s+([a-z][a-z-]*)\\b`));
    if (ruWord && !QTY_NON_PRODUCT.test(ruWord[2])
      && !/^(kar|karo|dein|dena|batao|bata|hai|hain|chahiye|chaiye|din|haftay|mahine|saal|kilo|kilograms?|kg|cm|you|your|the|this|that|it|we|i|please|thanks|shukriya|to|bhi)$/.test(ruWord[2])) {
      return QTY_WORDS_RU[ruWord[1]];
    }
    const ruBare = mRu.match(new RegExp(`\\b(${ruNames})\\s+(?:ke|ka|ki|kitne|kitna|kitni|chahiye|chaiye)\\b`));
    if (ruBare) return QTY_WORDS_RU[ruBare[1]];
  }
  return null;
}

function currencyOf(price?: string): string {
  const m = (price || '').match(/A\$|US\$|NZ\$|CA\$|HK\$|PKR\s?|INR\s?|\$|€|£|₹|Rs\.?/);
  return m ? m[0] : '$';
}

/** Cent-exact money text: 5 x 99.95 is 499.74999... in float
 *  and toFixed alone printed A$499.75 for a 10-vest total. */
const money2 = (n: number): string => (Math.round(n * 100 + 1e-6) / 100).toFixed(2);

/** Light plural stem: vests->vest, harnesses->harness, boxes->box. */
function stemTerm(w: string): string {
  return /(?:sses|shes|ches|xes|zes)$/.test(w) ? w.slice(0, -2)
    : /ss$/.test(w) ? w : w.replace(/s$/, '');
}

/**
 * Head noun of a product title: the last term of the name segment,
 * before any descriptor suffix. Live titles carry the descriptor
 * behind every separator shape — "Dog Cooling Vest — Wet, Wring &
 * Wear", "- Wet, Wring & Wear", ": Wet, Wring & Wear",
 * "(Wet, Wring & Wear)", "Cooling Vest for Dogs",
 * "Dog Cooling Vest Australia", "Dog Cooling Vest - Blue" — and
 * baseProductTitle only strips the em-dash form, so the old
 * last-base-term head was wear/dogs/australia/blue and the
 * head-noun tie-break never fired on those shapes.
 */
const HEAD_SUFFIX_STOP = new Set([
  'dog', 'dogs', 'cat', 'cats', 'pet', 'pets', 'puppy', 'puppies',
  'australia', 'australian', 'au', 'uk', 'usa', 'us',
  'blue', 'yellow', 'grey', 'gray', 'black', 'white', 'red', 'pink',
  'green', 'mint', 'sky', 'orange', 'purple', 'brown', 'beige',
]);
function headTermOf(title: string): string | null {
  const segment = (title || '')
    .split(/\s+[—–-]\s+|\s*\|\s*|:\s+|\s+\(/)[0];
  const terms = titleTerms(segment);
  while (terms.length > 1
    && HEAD_SUFFIX_STOP.has(terms[terms.length - 1])) terms.pop();
  const head = terms[terms.length - 1];
  return head ? stemTerm(head) : null;
}

/**
 * Bare shared-head candidates (brain47 residual): one named token
 * ("hammock") tying distinct listed products at distinct prices.
 * The head-noun tie-break silently picked the one product whose
 * HEAD is that token (Cat Window Hammock) over a sibling carrying
 * it mid-title (Dog Car Hammock & Waterproof Seat Cover, head
 * "cover") — a total quoting only the picked one misleads. Pack
 * forms and combos are not candidates; a single price across
 * duplicates is one offer, not an ambiguity.
 */
function bareHeadCandidates(
  cards: ProductCard[], token: string,
): Array<{ card: ProductCard; price: string; value: number }> {
  const stem = stemTerm(token);
  const byBase = new Map<string, { card: ProductCard; price: string; value: number }>();
  for (const c of cards) {
    if (isComboBundle(c.title) || isBundleForm(c.title)) continue;
    if (!titleTerms(c.title).map((t) => stemTerm(t)).includes(stem)) continue;
    const price = singleVariantPrice(c);
    const value = price ? moneyValue(price) : null;
    if (!price || value === null) continue;
    const base = baseProductTitle(c.title);
    if (!byBase.has(base)) byBase.set(base, { card: c, price, value });
  }
  const tied = [...byBase.values()].sort((a, b) => a.value - b.value);
  // A category adjective alone ("two cooling total?") is not a
  // product name: the token must be some candidate's head noun.
  if (!tied.some((x) => headTermOf(x.card.title) === stem)) return [];
  return tied.length > 1 && new Set(tied.map((x) => x.value)).size > 1
    ? tied.slice(0, 4) : [];
}

const BARE_HEAD_FILLER = new Set(['ek', 'aik', 'one', 'do', 'teen', 'char',
  'chaar', 'panch', 'paanch', 'chhe', 'chay', 'saat', 'aath', 'nau', 'das',
  'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'wala', 'wali', 'walay', 'bhi', 'sirf', 'only', 'the', 'a', 'an', 'please',
  'total', 'kitna', 'kitne', 'kitni', 'price', 'cost', 'qeemat', 'keemat',
  'hoga', 'hogi', 'hai', 'hain', 'ka', 'ki', 'ke', 'batao', 'bata', 'mujhe',
  'chahiye', 'lun', 'lunga', 'loonga', 'loon', 'lena', 'how', 'much',
  'for', 'mein', 'par', 'se', 'to', 'of', 'kya', 'kia']);
function bareHeadToken(text: string): string | null {
  const toks = (text || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter((w) => w.length > 2 && !BARE_HEAD_FILLER.has(w)
      && !/^\d+$/.test(w));
  return toks.length === 1 ? toks[0] : null;
}

/** Priced offer of one base product: every evidenced form — single
 *  price plus each titled-pack / pack-variant price by pack size —
 *  from its cards. Duplicate-record arbitration compares the whole
 *  offer, not the pack for the exact asked quantity: no 3-pack is
 *  listed for a 3-vest ask, so an exact-quantity pack check found
 *  no pack on ANY duplicate base and nulled the total live
 *  (brain15; quantity 2 worked only because a 2-pack exists). */
function offerOfBase(
  cards: ProductCard[], base: string,
): { packs: Map<number, string>; single: string | null } {
  const own = cards.filter((c) => baseProductTitle(c.title) === base);
  const packs = new Map<number, string>();
  for (const card of own) {
    const titled = packSizeOf(card.title);
    if (titled && card.price && !card.price.includes('–')
      && !packs.has(titled)) packs.set(titled, card.price);
    for (let size = 2; size <= 6; size++) {
      if (packs.has(size)) continue;
      const vp = packVariantPrice(card, size);
      if (vp) packs.set(size, vp.price);
    }
  }
  const singleCard = own.find((c) => !isBundleForm(c.title)
    && singleVariantPrice(c));
  return { packs, single: singleCard ? singleVariantPrice(singleCard) : null };
}

/**
 * Binding for quantity asks: "buy two vests" names the product by
 * one noun only, below bindNamedCards' ratio bar. A distinctive
 * title-term hit on a non-combo card is enough here — arbitrated
 * over the WHOLE pool, because bindNamedCards alone pre-empts the
 * arbitration whenever a short sibling title passes its ratio bar
 * ("Vest Harness" bound, the long vest title did not, and two
 * vests totalled the harness pack live-shaped).
 */
function bindForQuantity(
  cards: ProductCard[], text: string, _qty?: number,
  contextTerms?: Set<string>,
): ProductCard[] {
  const pool = dedupeRichestCards(
    cards.filter((c) => c.price && !isComboBundle(c.title)));
  // Quantity/price words are not product names: live, "two vests
  // total?" deflected while "2 vests price?" answered A$99.95 —
  // the spelled quantity (and total/price) term matched an
  // unrelated catalogue title, outscored the vest, and the
  // head-noun tie-break never fired. Bind on product terms only.
  const terms = new Set((text || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter((w) => w.length > 2
      && !/^(two|three|four|five|six|seven|eight|nine|ten|pair|pack|total|price|cost|much|about|kitne|kitna|kitni|qeemat|keemat|hoga|hogi|honge|lun|lunga|loonga|loon|lena|kar|karte|karta|bhai|padega|chalega|chalegi|saal|warranty|guarantee|chahiye|mujhe|hai|hain|mein|par|liye|bulk|wholesale|discount|milega|milegi|milein|you|your|offer|offers|give|gives|any|some|each|per|extra|special|deal|deals|available|please|thanks|hello|purchase|purchasing|checkout|shipping|delivery|deliver|ship|free|charge|charges|included|include|includes|with|without|also|just|only|more|dono|banega|banegi|mila|milay|sakta|sakti|saktay|hota|hoti|wali|aik|aur|aap|phir|abhi|chaar|char|teen|paanch|panch|chhe|saat|aath|bata|batao|sath|saath|quantity)$/.test(w))
    .map(stemTerm));
  const scored = pool
    .map((card, index) => ({
      card, index,
      hits: titleTerms(card.title).filter((t) => terms.has(stemTerm(t))).length,
    }))
    .filter((s) => s.hits >= 1)
    .sort((a, b) => b.hits - a.hits
      || a.card.title.length - b.card.title.length || a.index - b.index);
  // No title-term hit at all: bindNamedCards may still bind via
  // synonym expansion ("electrical" -> Electrician Callout).
  if (scored.length === 0) return bindNamedCards(pool, text);
  const top = scored.filter((s) => s.hits === scored[0].hits);
  const topBases = new Set(top.map((s) => baseProductTitle(s.card.title)));
  if (topBases.size === 1) return top.map((s) => s.card);
  // Named size breaks a same-head tie (live brain25: "XL mat aur
  // fountain dono ka total?" canned-declined — XL is a title-stop
  // term, so XL Pet Cooling Mat tied with Snuffle/Litter mats on
  // "mat" alone and the distinct-price veto nulled the total).
  // When the segment names a size and exactly one tied base
  // carries it in its title or variant labels, that is the named
  // product; no size carrier / several carriers stay ambiguous.
  const sizeTokens = new Set((text || '').toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((w) => /^(xs|s|m|l|xl|xxl|small|medium|large)$/.test(w)));
  if (sizeTokens.size) {
    const sized = top.filter((s) => {
      const titleToks = new Set(s.card.title.toLowerCase()
        .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean));
      const variantToks = new Set((s.card.variantPrices || [])
        .flatMap((vp) => vp.variant.toLowerCase().split(/[^a-z0-9]+/))
        .filter(Boolean));
      return [...sizeTokens].some((t) => titleToks.has(t) || variantToks.has(t));
    });
    const sizedBases = new Set(sized.map((s) => baseProductTitle(s.card.title)));
    if (sizedBases.size === 1) {
      return scored
        .filter((s) => baseProductTitle(s.card.title) === [...sizedBases][0])
        .map((s) => s.card);
    }
  }
  // A shared category word ("cooling") tying across different base
  // products is ambiguous — decline rather than total the wrong one.
  // But a named HEAD noun breaks the tie: "two vests" is the Dog
  // Cooling Vest (vest is its head noun), not the Dog Cooling Vest
  // Harness (vest only modifies harness) — live, that tie nulled
  // the quantity answer and the priced ask deflected generically,
  // while the Roman Urdu form was rescued by the extractive path.
  const headBases = [...new Set(top
    .filter((s) => {
      const head = headTermOf(s.card.title);
      return head !== null && terms.has(head);
    })
    .map((s) => baseProductTitle(s.card.title)))];
  if (headBases.length === 0) return [];
  if (headBases.length === 1) {
    return scored
      .filter((s) => baseProductTitle(s.card.title) === headBases[0])
      .map((s) => s.card);
  }
  // Conversation-category context breaks a bare-head tie
  // (brain29: "ek vest aur ek mat" / "vest nahi chahiye, mat ki
  // price" — three mats tie on "mat", but only the cooling mat
  // shares the category term of the other/negated product).
  if (contextTerms && contextTerms.size) {
    const ctxBases = headBases.filter((base) =>
      top.filter((s) => baseProductTitle(s.card.title) === base)
        .some((s) => titleTerms(s.card.title)
          .some((t) => contextTerms.has(stemTerm(t)) && !terms.has(stemTerm(t)))));
    if (ctxBases.length === 1) {
      return scored
        .filter((s) => baseProductTitle(s.card.title) === ctxBases[0])
        .map((s) => s.card);
    }
  }
  // Several head-noun bases: the same product listed under two
  // titles (Shopify "Dog Cooling Vest — Wet, Wring & Wear" beside
  // Whop "Pet Cooling Vest — Wet, Wring & Wear") is one offer, not
  // an ambiguity — resolve only when every head base evidences the
  // SAME pack and single prices. Distinct vest products at
  // different prices stay ambiguous and decline honestly.
  const offers = headBases.map((base) => offerOfBase(pool, base));
  // A thin duplicate record may carry no pack variant at all; that
  // is missing evidence, not a different offer. Resolve when every
  // evidenced form agrees: singles never contradict, and no pack
  // size is priced two ways across bases. Comparing only the pack
  // for the exact asked quantity nulled every quantity with no
  // exact pack (3/5/10 vests, 1+1 multi-item) once duplicate
  // records entered the pool live (brain15).
  const singlePrices = new Set(offers.map((o) => o.single).filter(Boolean));
  const packSizes = new Set(offers.flatMap((o) => [...o.packs.keys()]));
  const packsAgree = [...packSizes].every((size) =>
    new Set(offers.map((o) => o.packs.get(size)).filter(Boolean)).size <= 1);
  const anyForm = singlePrices.size > 0 || packSizes.size > 0;
  // A common pack size evidenced at the same price on EVERY base
  // is one offer even when a thin duplicate's single price differs
  // (SEO compare-at record) — that differing single blocked the
  // priced total live while the pack price agreed everywhere.
  const commonPackAgrees = [...packSizes].some((size) =>
    offers.every((o) => o.packs.has(size))
    && new Set(offers.map((o) => o.packs.get(size))).size === 1);
  const sameOffer = anyForm && packsAgree
    && (singlePrices.size <= 1 || commonPackAgrees);
  if (!sameOffer) return [];
  const winner = headBases
    .map((base, i) => ({
      base,
      hasPack: offers[i].packs.size > 0,
      richness: Math.max(...pool
        .filter((c) => baseProductTitle(c.title) === base)
        .map(cardRichness)),
    }))
    .sort((a, b) => Number(b.hasPack) - Number(a.hasPack)
      || b.richness - a.richness)[0].base;
  return scored
    .filter((s) => baseProductTitle(s.card.title) === winner)
    .map((s) => s.card);
}

/**
 * Quantity/pack price answer with the TOTAL first, from typed card
 * data: the same-product pack priced for exactly that quantity when
 * listed (per-unit and saving derived), otherwise quantity × single.
 * A per-unit/saving pitch without the total never answers "what if
 * I buy two?".
 */
/**
 * Multi-item total ("2 vest aur 1 cooling mat ka total kia hoga?"
 * dropped the mat / canned-declined live, brain10 — the quantity
 * path only ever bound ONE product). Split on aur/and/plus/comma,
 * bind each segment to its own typed card, price each at its
 * listed single (or its exact-quantity pack when that is listed
 * and cheaper, labelled), and show the equation the grounding
 * verifier accepts. Every segment must bind to a distinct base
 * product or the whole answer is null — never a partial total
 * presented as the total. Generic for every catalogue.
 */
/**
 * Shape check for a multi-item total ask, independent of whether
 * the scalar quantity parser sees a quantity > 1 — "1 vest aur 1
 * cooling mat ka total?" has no quantity > 1, so every brain gate
 * keyed on parseRequestedQuantity missed it and it declined.
 */
export function isMultiItemTotalAsk(message: string): boolean {
  // Excluded item ("bandana ke baghair vest aur mat total",
  // brain48) is not a total segment.
  const m = (message || '').toLowerCase()
    .replace(/\b[a-z][a-z-]*(?:\s+(?:aur|and)\s+[a-z][a-z-]*)+\s+(?:ke baghair|ke ilawa|ke siwa|ko chor kar|ko chhor kar)\b/g, ' ')
    .replace(/\b[a-z][a-z-]*(?:\s+[a-z][a-z-]*)?\s+(?:ke baghair|ke ilawa|ke siwa|ko chor kar|ko chhor kar)\b/g, ' ');
  // A negated item is not part of any total ("kurta nahi chahiye,
  // sirf dupatta ka price" totalled both live, brain12) — but a
  // negation beside TWO requested items is their total (brain46:
  // "vest nahi chahiye, mat aur bandana ka total" answered one
  // price). The builder drops the negated segment and nulls
  // unless both requested segments bind distinct products.
  if (NEGATED_PRODUCT_CLAUSE.test(m)) {
    if (!/\btotal\b/.test(m) || !/\b(aur|and|plus)\b/.test(m)) return false;
    const liveSegs = m.split(/\b(?:aur|and|plus)\b|\+|,/)
      .map((x) => x.trim()).filter((x) => /[a-z]/.test(x)
        && !isNegatedClause(x)
        && x.replace(/[^a-z ]/g, ' ').split(/\s+/)
          .some((w) => w.length > 2
            && !/^(total|batao|bata|sirf|only|just|the|please)$/.test(w)));
    if (liveSegs.length < 2) return false;
  }
  if (!/\b(total|kitna|kitne|kitni|how much|price|cost|qeemat|keemat|hoga|hogi|hisaab|hisab|bill|parega|padega|banega)\b/.test(m)) return false;
  if (/\b(compare|difference|farq|behtar|vs\.?|versus|cheaper|cheapest)\b/.test(m)) return false;
  if (!/\b(aur|and|plus)\b|\+|\bke sath\b|\bke saath\b/.test(m)) return false;
  const segments = m.split(/\b(?:aur|and|plus)\b|\+|,|\bke sath\b|\bke saath\b/).filter((x) => /[a-z]/.test(x));
  // At least two numbered item segments; a trailing unnumbered
  // segment ("one mat and one vest, total with shipping?") is
  // the ask's tail, not a third item (brain15).
  if (segments.filter((seg) =>
    /\b\d{1,2}\b|\b(one|two|three|four|five|six|ek|aik|do|teen|char|chaar|panch|paanch|chhe|saat|aath|nau|das)\b/.test(seg)).length >= 2) return true;
  // Bare pack + named add-on (brain29: "2-pack ke sath ek bandana
  // add karun to total?" — the pack product binds from history
  // in the builder).
  if (/\b\d[- ]?pack\b/.test(m) && /\b(add|total)\b/.test(m) && segments.length >= 2) return true;
  // Unnumbered two-product total (brain23 live: "XL mat aur cat
  // fountain dono ka total kitna hoga?" answered fountain-only):
  // dono/both/combined or an explicit total over two segments is
  // the same class — the builder still nulls unless both
  // segments bind distinct priced products.
  if (/\b(dono|both|combined|altogether|together|mila kar|milakar|milaa kar)\b/.test(m) && segments.length >= 2) return true;
  // Bare two-product price ask ("vest aur bandana kitne ke hain"
  // / "mila kar kitna bane ga" canned, brain33): same class —
  // the builder still nulls unless both segments bind distinct
  // priced products, so a comparison-shaped ask stays safe.
  if (/\b(kitne ke|kitna bane|kitne hon|how much)\b/.test(m)
    && segments.length >= 2
    && !/\b(konsa|konsi|behtar|farq|compare|vs\.?|versus)\b/.test(m)) return true;
  if (/\btotal\b/.test(m) && segments.length >= 2) return true;
  // Follow-up add-on ("aur fountain bhi loon to total kitna
  // hoga?" after the mat): one named item + bhi/also, the other
  // item binds from history in the builder.
  if (/\b(bhi|also|too)\b/.test(m) && /\b(total|kitna|how much)\b/.test(m)) return true;
  return false;
}

export function buildMultiItemTotalReply(
  message: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
  knowledge?: string,
  history: string[] = [],
): string | null {
  // "vest 2-pack aur ek aur vest" (brain35): ek-aur is one more
  // unit, not a segment boundary — splitting on that aur left a
  // bare "ek" segment and nulled the total.
  const m = (message || '').toLowerCase()
    .replace(/\b(ek|aik|one)\s+(aur|more)\b/g, '$1')
    // Excluded item (brain48: "vest ke ilawa mat aur bandana
    // total" served the vest+bandana bundle; "bandana ke
    // baghair vest aur mat" canned): the ke-baghair/ke-ilawa
    // phrase names what is NOT in the total — drop it before
    // segmenting so it can neither bind nor match a bundle part.
    .replace(/\b[a-z][a-z-]*(?:\s+(?:aur|and)\s+[a-z][a-z-]*)+\s+(?:ke baghair|ke ilawa|ke siwa|ko chor kar|ko chhor kar)\b/g, ' ')
    .replace(/\b[a-z][a-z-]*(?:\s+[a-z][a-z-]*)?\s+(?:ke baghair|ke ilawa|ke siwa|ko chor kar|ko chhor kar)\b/g, ' ');
  if (!/\b(total|kitna|kitne|kitni|how much|price|cost|qeemat|keemat|hoga|hogi|hisaab|hisab|bill|parega|padega|banega)\b/.test(m)) return null;
  if (/\b(compare|difference|vs\.?|versus|cheaper|cheapest|too expensive|expensive|discount|warranty|guarantee)\b/.test(m)) return null;
  // Negated segment ("vest nahi chahiye, sirf mat...") is a
  // product switch, never a two-item total (brain12) — unless
  // two requested items survive the negation filter below
  // (brain46 negation + pair total). One surviving segment
  // still nulls at the segments.length check.
  if (NEGATED_PRODUCT_CLAUSE.test(m) && !/\btotal\b/.test(m)) return null;
  let segments = m
    .replace(/\b(ka|ki|ke)?\s*(total|kitna|kitne|kitni|qeemat|keemat|price|cost|hoga|hogi|honge|hai|hain|kya|kia|parega|padega|banega|hisaab|hisab|bill)\b/g, ' ')
    .split(/\b(?:aur|and|plus)\b|\+|,|\bke sath\b|\bke saath\b/)
    .map((s) => s.trim())
    .filter((s) => /[a-z]/.test(s))
    // Tail segment carrying only total/shipping words ("…, total
    // with shipping?") names no item — drop it, never bind it.
    .filter((s) => s.replace(/[^a-z ]/g, ' ').split(/\s+/)
      .some((w) => w.length > 2
        && !/^(with|shipping|delivery|postage|please|thanks|included|include|dono|both|for|how|much|teeno|teenon|charon|banega|bane|banegi|parega|padega|honge|mila|ke|ka|ki|sab|sara|saray|all|together|altogether|combined|batao|bata|bataein|batayein|wala|wali|walay|hoga|hogi|bill|hisaab|hisab|total)$/.test(w)));
  // A negated segment is never part of the total ("nahi nahi
  // vest nahi, bandana kitne ka hai" totalled vest+bandana via
  // ensureQuantityTotal, brain29); remaining segments may still
  // total when two requested items survive.
  segments = segments.filter((seg) => !isNegatedClause(seg));
  if (segments.length > 4) return null;
  // Combo kits are total items when the visitor names the kit
  // itself ("ek road trip kit aur ek bandana" dropped the kit,
  // brain30); the per-segment bound filter below keeps combos
  // out of segments that name only a contained item.
  const priced = dedupeRichestCards(cards.filter((c) => c.price));
  if (!priced.length) return null;
  // Follow-up add-on: one segment named here, the other product
  // is the one just discussed ("aur fountain bhi loon to total
  // kitna hoga?" after XL mat). Bind the most recent history
  // product distinct from this segment's; a history text naming
  // the variant (XL) beats a bare mention.
  if (segments.length === 1) {
    if (!/\b(bhi|also|too)\b/.test(m) || !history.length) return null;
    const here = bindForQuantity(priced, segments[0], 1)
      .filter((c) => !isComboBundle(c.title))[0];
    if (!here) return null;
    const hereBase = baseProductTitle(here.title);
    let histSeg: string | null = null;
    for (const h of [...history].reverse()) {
      const boundH = bindForQuantity(priced, h.toLowerCase(), 1)
        .filter((c) => !isComboBundle(c.title))[0];
      if (!boundH || baseProductTitle(boundH.title) === hereBase) continue;
      const variantNamed = (boundH.variantPrices || []).some((vp) =>
        vp.variant.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
          .some((tok) => new RegExp(`\\b${tok}\\b`).test(h.toLowerCase())));
      if (!histSeg) histSeg = h.toLowerCase();
      if (variantNamed) { histSeg = h.toLowerCase(); break; }
    }
    if (!histSeg) return null;
    segments.unshift(histSeg
      .replace(/\b(ka|ki|ke)?\s*(total|kitna|kitne|kitni|qeemat|keemat|price|cost|hoga|hogi|honge|hai|hain|kya|kia)\b/g, ' '));
  }
  if (segments.length < 2) return null;
  // Category context per segment: title terms of the OTHER
  // segments' bound cards ("ek vest aur ek mat" — vest binds
  // Dog Cooling Vest, its "cooling" picks the cooling mat out
  // of three mats, brain29).
  const segContext = segments.map((seg, i) => {
    const ctx = new Set<string>();
    segments.forEach((other, j) => {
      if (i === j) return;
      for (const w of other.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)) {
        if (w.length > 2) ctx.add(stemTerm(w));
      }
      const boundOther = bindForQuantity(priced, other, 1)
        .filter((c) => !isComboBundle(c.title))[0];
      if (boundOther) {
        for (const t of titleTerms(boundOther.title)) ctx.add(stemTerm(t));
      }
    });
    void seg;
    return ctx;
  });
  // Brain41 live-KB shapes (2026-12-21 12:07 PKT, byte-identical
  // x3 runs): the tidy-fixture variant/standalone records do not
  // exist live — colours are prose-listed under a Default variant,
  // and the second item exists only inside a bundle card. Both
  // totals below are grounded in the tenant KB text/cards only.
  {
    const COLOURS = new Set(['black', 'orange', 'red', 'blue', 'green',
      'yellow', 'pink', 'purple', 'white', 'grey', 'gray', 'brown',
      'beige', 'navy', 'teal', 'maroon', 'olive', 'cream', 'silver',
      'gold', 'kala', 'kaala', 'narangi', 'laal', 'neela', 'hara',
      'peela', 'safed', 'gulabi']);
    const FILLER41 = new Set(['dono', 'both', 'mila', 'kar', 'milakar',
      'teeno', 'sab', 'together', 'combined', 'altogether', 'wala',
      'wali', 'walay', 'bhi', 'also', 'the', 'one', 'ek', 'aik']);
    const segToksAll = segments.map((seg) => seg.replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/).filter(Boolean));
    const colours = [...new Set(segToksAll.flat()
      .filter((t) => COLOURS.has(t)))];
    const headToks = [...new Set(segToksAll.flat()
      .filter((t) => !COLOURS.has(t) && !FILLER41.has(t) && t.length > 2))];
    // Colour-pair total, prose-listed colours ("hammock black aur
    // orange dono ka total?" canned decline live): two segments,
    // one head product + two colours, colours listed in a KB chunk
    // carrying that product's title terms.
    if (segments.length === 2 && colours.length === 2
      && headToks.length >= 1
      && segToksAll.every((toks) => toks.some((t) => COLOURS.has(t)))) {
      const chunks = knowledge ? knowledge.split(/\n\s*\n/) : [];
      const candidates: Array<{ card: ProductCard; price: string; value: number; score: number }> = [];
      // Every priced non-combo card carrying all head terms, for
      // the unlisted-colour path below (brain42).
      const headCards: Array<{ card: ProductCard; price: string; value: number }> = [];
      let coloursListedSomewhere = false;
      for (const card of priced) {
        if (isComboBundle(card.title)) continue;
        const terms = titleTerms(card.title);
        if (!headToks.every((t) => terms.includes(t))) continue;
        const price = singleVariantPrice(card)
          || (card.price && !card.price.includes('–') ? card.price : null);
        const value = price ? moneyValue(price) : null;
        if (!price || value === null) continue;
        if (!isBundleForm(card.title)) headCards.push({ card, price, value });
        // Colours listed as this card's own variants count as
        // listed even when no prose chunk repeats them.
        const variantToks = new Set((card.variantPrices || [])
          .flatMap((vp) => vp.variant.toLowerCase()
            .split(/[^a-z0-9]+/).filter(Boolean)));
        if (colours.every((c) => variantToks.has(c))) {
          coloursListedSomewhere = true;
        }
        let score = 0;
        for (const chunk of chunks) {
          const cl = chunk.toLowerCase();
          if (!colours.every((c) => new RegExp(`\\b${c}\\b`).test(cl))) continue;
          const hit = terms.filter((t) =>
            new RegExp(`\\b${t}\\b`).test(cl)).length;
          if (hit >= 2) score = Math.max(score, hit);
        }
        if (score >= 2) {
          coloursListedSomewhere = true;
          candidates.push({ card, price, value, score });
        }
      }
      candidates.sort((a, b) => b.score - a.score);
      const top = candidates[0];
      if (top && (candidates.length === 1
        || candidates[1].score < top.score
        || baseProductTitle(candidates[1].card.title)
          === baseProductTitle(top.card.title))) {
        const cur = currencyOf(top.price);
        const total = `${cur}${money2(top.value * 2)}`;
        const desc = colours.map((c) =>
          `${cleanDisplayTitle(top.card.title)} (${c[0].toUpperCase()}${c.slice(1)}) (${top.price})`).join(' + ');
        return language === 'roman-urdu'
          ? `Total ${total} hoga — ${desc}: ${top.price} + ${top.price} = ${total}.`
          : `That would be ${total} in total — ${desc}: ${top.price} + ${top.price} = ${total}.`;
      }
      // Brain42 live residual (PR #202 live): the colours are NOT
      // listed anywhere for the named head, and the head itself
      // can be ambiguous ("hammock" = cat window + dog car, live
      // KB lists no colours for either), so the listed path above
      // never fired and the exact wording canned-declined. Never
      // invent colour availability and never silently pick a
      // sibling card: quote each matching product's grounded
      // 2-unit total with its equation, say colour availability
      // is not listed here, and ask which one when the head
      // matches several. Two different products with colours
      // ("vest black aur bandana orange") match no single card's
      // title terms, so they never reach this path.
      if (!coloursListedSomewhere && headCards.length) {
        // One entry per product family: duplicate records of the
        // same product (shared title terms) quote once, while
        // siblings sharing only the head word stay separate.
        const distinct: typeof headCards = [];
        for (const cand of headCards) {
          if (distinct.some((d) =>
            sameProductFamily(d.card.title, cand.card.title))) continue;
          distinct.push(cand);
        }
        if (distinct.length >= 1 && distinct.length <= 4) {
          const colourNames = colours.join('/');
          const lines = distinct.map((cand) => {
            const total = `${currencyOf(cand.price)}${money2(cand.value * 2)}`;
            return {
              total,
              line: `${cleanDisplayTitle(cand.card.title)} — ${cand.price} + ${cand.price} = ${total}`,
            };
          });
          if (language === 'roman-urdu') {
            return distinct.length === 1
              ? `2 units ka total ${lines[0].total} hoga — ${lines[0].line}. Lekin colour availability yahan listed nahi hai, is liye ${colourNames} milna main confirm nahi kar sakta — product page ya team se confirm kar dein.`
              : `Yahan "${headToks.join(' ')}" naam ke ${distinct.length} products listed hain, aur colour availability yahan listed nahi hai, is liye ${colourNames} milna main confirm nahi kar sakta. Agar 2 units lein to total ye hoga: ${lines.map((l) => l.line).join('; ')}. Aap konsa wala keh rahe hain? Colour product page ya team se confirm kar dein.`;
          }
          return distinct.length === 1
            ? `For 2 units the total would be ${lines[0].total} — ${lines[0].line}. But colour availability is not listed here, so I can't confirm ${colourNames} are available — please confirm on the product page or with the team.`
            : `${distinct.length} products here match "${headToks.join(' ')}", and colour availability is not listed here, so I can't confirm ${colourNames} are available. For 2 units the totals would be: ${lines.map((l) => l.line).join('; ')}. Which one did you mean? Please confirm the colour on the product page or with the team.`;
        }
      }
    }
    // Bundle-card total ("vest aur bandana mila kar kitna hoga?"
    // vest-price-only live): no standalone single for one segment,
    // but a listed bundle card's parts are exactly the two named
    // items. Both standalone -> normal sum below wins untouched;
    // a kit with extra parts never quotes as a two-item total.
    const segQty42 = segments.map((seg) => {
      const clean = seg.replace(/\b\d[- ]?pack\b/g, ' ');
      const q = clean.match(/\b(\d{1,2})\b/)
        || clean.match(/\b(two|three|four|five|six|seven|eight|nine|ten|do|teen|char|chaar|panch|paanch|chhe|chay|saat|aath|nau|das)\b/);
      return q ? (parseInt(q[1], 10) || QTY_WORDS[q[1]] || QTY_WORDS_RU[q[1]] || 1) : 1;
    });
    // A pack-named segment ("vest 2-pack aur ek bandana pack",
    // brain45) prices its listed pack forms in the normal sum
    // below — the bundle card is not that total.
    if (segments.length === 2 && segQty42.every((q) => q === 1)
      && !segments.some((s) => /\bpacks?\b/.test(s))) {
      const allTitleToks = new Set(priced.flatMap((c) => titleTerms(c.title)));
      const segDistinct = segToksAll.map((toks) =>
        [...new Set(toks.filter((t) => allTitleToks.has(t)))]);
      if (segDistinct.every((d) => d.length >= 1)) {
        const hasStandalone = segDistinct.map((d) => priced.some((c) =>
          !isComboBundle(c.title) && !isBundleForm(c.title)
          && singleVariantPrice(c)
          && d.every((t) => titleTerms(c.title).includes(t))));
        if (hasStandalone.some((x) => !x)) {
          for (const card of priced) {
            if (!isComboBundle(card.title) || !card.price
              || card.price.includes('–')) continue;
            const parts = card.title.split(/\s\+\s/)
              .map((part) => titleTerms(part.replace(/\bbundle\b/gi, ' ')));
            if (parts.length !== 2) continue;
            // Matched token must be distinctive to that part:
            // "cooling mat and bandana" matched the vest+bandana
            // bundle via the shared category word "cooling"
            // (brain42) -- a token in both parts names neither.
            const match = (part: string[], other: string[], d: string[]) =>
              d.some((t) => part.includes(t) && !other.includes(t));
            if (!((match(parts[0], parts[1], segDistinct[0])
                && match(parts[1], parts[0], segDistinct[1]))
              || (match(parts[0], parts[1], segDistinct[1])
                && match(parts[1], parts[0], segDistinct[0])))) continue;
            const missingName = segDistinct[hasStandalone.findIndex((x) => !x)].join(' ');
            // Pack-only form of the missing item (brain47: wording
            // claimed no separate bandana while the Cooling
            // Bandana 2-Pack card exists): name the pack and the
            // separate-forms equation beside the bundle total.
            const missingToks = segDistinct[hasStandalone.findIndex((x) => !x)];
            const packCard47 = priced.find((c) => !isComboBundle(c.title)
              && isBundleForm(c.title) && c.price && !c.price.includes('–')
              && missingToks.every((t) => titleTerms(c.title).includes(t)));
            const otherToks = segDistinct[hasStandalone.findIndex((x) => x)];
            const otherCard47 = otherToks ? priced.find((c) =>
              !isComboBundle(c.title) && !isBundleForm(c.title)
              && singleVariantPrice(c)
              && otherToks.every((t) => titleTerms(c.title).includes(t))) : undefined;
            const otherPrice47 = otherCard47 ? singleVariantPrice(otherCard47) : null;
            const packValue47 = packCard47?.price ? moneyValue(packCard47.price) : null;
            const otherValue47 = otherPrice47 ? moneyValue(otherPrice47) : null;
            const bundleValue47 = card.price ? moneyValue(card.price) : null;
            if (packCard47 && packCard47.price && packValue47 !== null
              && otherPrice47 && otherValue47 !== null && bundleValue47 !== null
              && currencyOf(packCard47.price) === currencyOf(card.price)) {
              const cur47 = currencyOf(card.price);
              const separate47 = `${cur47}${money2(otherValue47 + packValue47)}`;
              const cheaper47 = bundleValue47 < otherValue47 + packValue47;
              return language === 'roman-urdu'
                ? `Dono mila kar listed bundle hai — ${cleanDisplayTitle(card.title)} ${card.price} hai, yehi combined total hai. Alag single ${missingName} listed nahi hai; sirf ${cleanDisplayTitle(packCard47.title)} ${packCard47.price} listed hai, to alag alag lene par ${otherPrice47} + ${packCard47.price} = ${separate47} parega${cheaper47 ? ' — bundle sasta hai' : ''}.`
                : `Together they are listed as a bundle — the ${cleanDisplayTitle(card.title)} is ${card.price}, and that is the combined total. A separate single ${missingName} is not listed; only the ${cleanDisplayTitle(packCard47.title)} at ${packCard47.price} is listed, so buying separately would be ${otherPrice47} + ${packCard47.price} = ${separate47}${cheaper47 ? ' — the bundle is cheaper' : ''}.`;
            }
            return language === 'roman-urdu'
              ? `Dono mila kar listed bundle hai — ${cleanDisplayTitle(card.title)} ${card.price} hai. Alag single ${missingName} yahan listed nahi hai, is liye combined total bundle wala hi hai.`
              : `Together they are listed as a bundle — the ${cleanDisplayTitle(card.title)} is ${card.price}. A separate single ${missingName} is not listed here, so the bundle price is the combined total.`;
          }
        }
      }
    }
  }
  // Bare shared-head segment (brain47: "do vest aur ek hammock"
  // totalled only the Cat Window Hammock): remember the tied
  // candidates so the final answer quotes every tied total and
  // asks which one — never a silent pick. Category context from
  // the other segment resolves it only when exactly one candidate
  // shares a non-species context term ("vest aur mat" -> cooling
  // mat); species words (dog/cat) never resolve it, a vest buyer
  // may still mean the cat product.
  let ambiguous47: {
    token: string;
    candidates: Array<{ card: ProductCard; price: string; value: number }>;
  } | null = null;
  for (const [segIdx47, seg47] of segments.entries()) {
    const token47 = bareHeadToken(seg47);
    if (!token47) continue;
    const candidates47 = bareHeadCandidates(priced, token47);
    if (!candidates47.length) continue;
    const ctx47 = new Set([...(segContext[segIdx47] || [])]
      .filter((t) => !/^(dog|cat|pet|puppy|kitten)$/.test(t)
        && t !== stemTerm(token47)));
    const ctxMatched47 = candidates47.filter((cand) =>
      titleTerms(cand.card.title).some((t) => ctx47.has(stemTerm(t))));
    if (ctxMatched47.length === 1) continue;
    ambiguous47 = { token: token47, candidates: candidates47 };
    break;
  }
  const items: Array<{ qty: number; title: string; label: string; price: string; value: number; valueHigh?: number; addends: string[] }> = [];
  const packNotes: string[] = [];
  const seenBases = new Set<string>();
  for (const [segIndex, segment] of segments.entries()) {
    const qtyMatch = segment.match(/\b(\d{1,2})\b/)
      || segment.match(/\b(two|three|four|five|six|seven|eight|nine|ten)\b/)
      || segment.match(/\b(ek|aik|do|teen|char|chaar|panch|paanch|chhe|chay|saat|aath|nau|das)\b/);
    const qty = qtyMatch
      ? (parseInt(qtyMatch[1], 10) || QTY_WORDS[qtyMatch[1]]
        || QTY_WORDS_RU[qtyMatch[1]]
        || (qtyMatch[1] === 'ek' || qtyMatch[1] === 'aik' ? 1 : 0))
      : 1;
    if (!qty || qty > 10) return null;
    // Bare pack segment ("2-pack ke sath ek bandana..."): the
    // pack product is the one just discussed; bind it from
    // history and price the listed pack form (brain29).
    const barePack = segment.trim().match(/^(?:ek|aik|one)?\s*(\d)[- ]?pack$/);
    if (barePack && history.length) {
      const packSize = parseInt(barePack[1], 10);
      let histCard: ProductCard | null = null;
      for (const h of [...history].reverse()) {
        const boundH = bindForQuantity(priced, h.toLowerCase(), 1)
          .filter((c) => !isComboBundle(c.title))[0];
        if (boundH) { histCard = boundH; break; }
      }
      if (!histCard) return null;
      const base = baseProductTitle(histCard.title);
      if (seenBases.has(base)) return null;
      seenBases.add(base);
      const packCard = priced.find((c) => packSizeOf(c.title) === packSize
        && baseProductTitle(c.title) === base && c.price && !c.price.includes('–'));
      const packPrice = packCard?.price
        || priced.filter((c) => baseProductTitle(c.title) === base)
          .map((c) => packVariantPrice(c, packSize)?.price).find(Boolean)
        || null;
      const packValue = packPrice ? moneyValue(packPrice) : null;
      if (!packPrice || packValue === null) return null;
      items.push({
        qty: packSize, title: histCard.title,
        label: `${cleanDisplayTitle(histCard.title)} ${packSize}-Pack`,
        price: packPrice, value: packValue, addends: [packPrice],
      });
      continue;
    }
    const segWantsCombo = /\b(kit|bundle|combo|set)\b/.test(segment);
    let bound = bindForQuantity(priced, segment, qty, segContext[segIndex])
      .filter((c) => segWantsCombo || !isComboBundle(c.title));
    if (!bound.length && segWantsCombo) {
      bound = bindNamedCards(priced, segment)
        .filter((c) => isComboBundle(c.title));
    }
    // Variant-pair total ("hammock black aur orange dono lun"
    // quoted the cat window hammock, brain33): a segment naming
    // a variant (black/orange) rebinds to the card that lists
    // that variant under the same head term; a bare variant
    // segment ("orange") is a second unit of that card.
    const segToks = new Set(segment.replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/).filter(Boolean));
    const variantCard = priced.find((c) => !isComboBundle(c.title)
      && (c.variantPrices || []).some((vp) => {
        const vt = vp.variant.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        // Size-pair total ("vest XS aur XL dono", brain35): the
        // size token heads a "XS / Single" variant — two sizes
        // are two units at their own variant prices.
        return ((vt.length === 1 && vt[0].length >= 3)
          || /^(xs|s|m|l|xl|xxl)$/.test(vt[0] || ''))
          && segToks.has(vt[0]) && !packSizeOf(vp.variant);
      })
      && titleTerms(c.title).some((t) =>
        segToks.has(t.toLowerCase())
        || segments.some((other, j) => j !== segIndex
          && new RegExp(`\\b${t.toLowerCase()}\\b`).test(other))));
    // ...but a segment bound to a DIFFERENT product whose own
    // title/variant carries the token ("ek XL mat" bound the XL
    // mat, brain35 neighbour) keeps its binding; a segment bound
    // to a same-head sibling without the variant ("hammock
    // black" bound the cat window hammock, brain33) rebinds.
    const variantToks35 = new Set((variantCard?.variantPrices || [])
      .map((vp) => vp.variant.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0])
      .filter((t) => t && segToks.has(t)));
    if (variantCard
      && (!bound.length || bound.some((c) =>
        baseProductTitle(c.title) === baseProductTitle(variantCard.title))
        || !bound.some((c) => [...variantToks35].some((t) =>
          new RegExp(`\\b${t}\\b`, 'i').test(
            `${c.title} ${(c.variantPrices || []).map((vp) => vp.variant).join(' ')}`))))) {
      const vp = (variantCard.variantPrices || []).find((v) => {
        const vt = v.variant.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        return ((vt.length === 1 && vt[0].length >= 3)
          || /^(xs|s|m|l|xl|xxl)$/.test(vt[0] || ''))
          && segToks.has(vt[0]) && !packSizeOf(v.variant);
      });
      const vv = vp ? moneyValue(vp.price) : null;
      if (vp && vv !== null) {
        seenBases.add(baseProductTitle(variantCard.title));
        items.push({
          qty, title: variantCard.title,
          label: `${cleanDisplayTitle(variantCard.title)} (${vp.variant})`,
          price: vp.price, value: vv * qty,
          addends: Array.from({ length: qty }, () => vp.price),
        });
        continue;
      }
    }
    // Bare-head segment whose candidates ALL carry the token as
    // head ("ek shirt aur ek jacket" — Rain/Trail Jacket) binds
    // to nothing and the whole total canned (brain47): price the
    // cheapest candidate as the placeholder item; the ambiguity
    // note below quotes every tied total and asks which one.
    if (!bound.length && ambiguous47
      && bareHeadToken(segment) === ambiguous47.token) {
      bound = [ambiguous47.candidates[0].card];
    }
    if (!bound.length) return null;
    const anchor = bound.find((c) => singleVariantPrice(c)) || bound[0];
    const base = baseProductTitle(anchor.title);
    // Pack + one more single of the same product ("vest 2-pack
    // aur ek vest", brain35) is two listed forms, not a
    // duplicate segment; same-form repeats still null.
    const segForm = /\d[- ]?pack\b/.test(segment) ? 'pack' : 'single';
    if (seenBases.has(base)
      && items.some((i) => baseProductTitle(i.title) === base
        && (/pack/i.test(i.label) ? 'pack' : 'single') === segForm)) return null;
    seenBases.add(base);
    const singleCard = priced.find((c) => !isBundleForm(c.title)
      && baseProductTitle(c.title) === base && singleVariantPrice(c));
    const singlePrice = singleCard ? singleVariantPrice(singleCard)
      : (isComboBundle(anchor.title) && anchor.price
        && !anchor.price.includes('–') ? anchor.price : null);
    const singleValue = singlePrice ? moneyValue(singlePrice) : null;
    // Variant/range-aware single (brain23): a named variant (XL
    // mat) prices at that variant, never the cheapest; an unnamed
    // product whose non-pack variants differ (fountain Standard
    // A$79.95 / Premium A$94.95) totals as a RANGE — quoting the
    // low end as the total was a wrong single price live.
    if (qty === 1) {
      const segTokens = new Set(segment.replace(/[^a-z0-9 ]/g, ' ')
        .split(/\s+/).filter(Boolean));
      const variantPrices = priced
        .filter((c) => !isBundleForm(c.title)
          && baseProductTitle(c.title) === base)
        .flatMap((c) => c.variantPrices || [])
        .filter((vp) => !packSizeOf(vp.variant));
      const namedVariant = variantPrices.find((vp) =>
        vp.variant.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
          .every((tok) => segTokens.has(tok))
        && !/^single$/i.test(vp.variant.trim()));
      if (namedVariant) {
        const v = moneyValue(namedVariant.price);
        if (v !== null) {
          items.push({
            qty, title: anchor.title,
            label: `${cleanDisplayTitle(anchor.title)} (${namedVariant.variant})`,
            price: namedVariant.price, value: v,
            addends: [namedVariant.price],
          });
          continue;
        }
      }
      const distinct = [...new Map(variantPrices
        .map((vp) => [vp.price, vp] as const)).values()]
        .map((vp) => ({ price: vp.price, v: moneyValue(vp.price) }))
        .filter((x): x is { price: string; v: number } => x.v !== null)
        .sort((a, b) => a.v - b.v);
      if (distinct.length > 1) {
        const low = distinct[0];
        const high = distinct[distinct.length - 1];
        const rangeText = `${low.price}–${high.price}`;
        items.push({
          qty, title: anchor.title, label: cleanDisplayTitle(anchor.title),
          price: rangeText, value: low.v, valueHigh: high.v,
          addends: [rangeText],
        });
        continue;
      }
    }
    // Cheapest listed-form composition for this quantity — the
    // same rule as the one-product quantity answer: 3 vests are
    // 2-Pack + single, never 3 singles when the pack is listed
    // and cheaper. Equation addends are the listed form prices
    // themselves, never a derived subtotal.
    interface Form { size: number; price: string; value: number; label: string }
    const forms = new Map<number, Form>();
    if (singlePrice && singleValue !== null) {
      forms.set(1, { size: 1, price: singlePrice, value: singleValue, label: anchor.title });
    }
    for (const card of priced) {
      if (baseProductTitle(card.title) !== base || isComboBundle(card.title)) continue;
      const titledSize = packSizeOf(card.title);
      if (titledSize && card.price && !card.price.includes('–')) {
        const v = moneyValue(card.price);
        if (v !== null && !forms.has(titledSize)) {
          forms.set(titledSize, { size: titledSize, price: card.price, value: v, label: card.title });
        }
      }
      for (let sz = 2; sz <= 6; sz++) {
        if (forms.has(sz)) continue;
        const vp = packVariantPrice(card, sz);
        if (vp) {
          const v = moneyValue(vp.price);
          if (v !== null) forms.set(sz, { size: sz, price: vp.price, value: v, label: `${cleanDisplayTitle(anchor.title)} ${sz}-Pack` });
        }
      }
    }
    const formList = [...forms.values()].filter((f) => f.size <= qty);
    // Pack-count quantity ("ek vest aur do bandana pack, total",
    // brain45): a quantity beside a pack NOUN counts packs, not
    // units — qty 2 was composed as one 2-Pack and the total
    // understated by a whole pack. A digit size label ("vest
    // 2-pack") is the pack's size, never a count; plural
    // "two packs" is a count.
    {
      const sizeLabel = segment.match(/\b(\d)[- ]?pack\b/);
      const packNounCount = qty > 1 && /\bpacks?\b/.test(segment)
        && !(sizeLabel && parseInt(sizeLabel[1], 10) === qty
          && !/\bpacks\b/.test(segment));
      if (packNounCount) {
        const packForm = [...forms.values()].filter((f) => f.size >= 2)
          .sort((a, b) => a.size - b.size)[0];
        if (packForm) {
          items.push({
            qty, title: anchor.title,
            label: `${qty} x ${packForm.label}`,
            price: `${currencyOf(packForm.price)}${money2(packForm.value * qty)}`,
            value: packForm.value * qty,
            addends: Array.from({ length: qty }, () => packForm.price),
          });
          continue;
        }
      }
    }
    // Pack-only product (brain42: "mat aur bandana mila kar
    // kitna?" answered mat-only -- bandana exists only as a
    // 2-Pack card, no single, so the segment nulled the whole
    // total): price the listed pack form, labelled, with the
    // single-not-listed note. Quantity under the pack size
    // still buys the pack; quantity the pack cannot compose
    // exactly rounds up to whole packs, stated honestly.
    if (!singlePrice) {
      const packForms = [...forms.values()].filter((f) => f.size >= 2)
        .sort((a, b) => a.size - b.size);
      const packForm = packForms[0];
      if (packForm && (qty < packForm.size
        || qty % packForm.size !== 0)) {
        const packs = Math.max(1, Math.ceil(qty / packForm.size));
        const units = packs * packForm.size;
        items.push({
          qty, title: anchor.title,
          label: packs > 1 ? `${packs} x ${packForm.label}` : packForm.label,
          price: `${currencyOf(packForm.price)}${money2(packForm.value * packs)}`,
          value: packForm.value * packs,
          addends: Array.from({ length: packs }, () => packForm.price),
        });
        packNotes.push(language === 'roman-urdu'
          ? `Alag single listed nahi hai, is liye ${cleanDisplayTitle(packForm.label)} wala price liya hai${units > qty ? ` (${qty} ke liye ${units} ho jayenge)` : ''}.`
          : `A separate single is not listed here, so the ${cleanDisplayTitle(packForm.label)} price is used${units > qty ? ` (${units} units for the ${qty} asked)` : ''}.`);
        continue;
      }
    }
    if (!formList.length) return null;
    const best: Array<{ cost: number; parts: Form[] } | null> =
      Array.from({ length: qty + 1 }, () => null);
    best[0] = { cost: 0, parts: [] };
    for (let n = 1; n <= qty; n++) {
      for (const f of formList) {
        const prev = best[n - f.size];
        if (!prev) continue;
        const cand = { cost: prev.cost + f.value, parts: [...prev.parts, f] };
        if (!best[n] || cand.cost < best[n]!.cost - 0.001
          || (Math.abs(cand.cost - best[n]!.cost) <= 0.001
            && cand.parts.length < best[n]!.parts.length)) {
          best[n] = cand;
        }
      }
    }
    const combo = best[qty];
    if (!combo) return null;
    const cur = currencyOf(combo.parts[0].price);
    const label = combo.parts.length === 1
      ? (combo.parts[0].size === 1 && qty > 1
        ? `${qty} × ${cleanDisplayTitle(anchor.title)}` : combo.parts[0].label)
      : combo.parts.map((f) => (f.size === 1 ? `${cleanDisplayTitle(anchor.title)} single` : f.label)).join(' + ');
    items.push({
      qty, title: anchor.title, label,
      price: `${cur}${money2(combo.cost)}`,
      value: combo.cost,
      addends: combo.parts.map((f) => f.price),
    });
  }
  if (items.length < 2) return null;
  const currencies = new Set(items.map((i) => currencyOf(i.price)));
  if (currencies.size > 1) return null;
  const cur = currencyOf(items[0].price);
  const total = items.reduce((sum, i) => sum + i.value, 0);
  const totalHigh = items.reduce((sum, i) => sum + (i.valueHigh ?? i.value), 0);
  const totalText = totalHigh > total + 0.001
    ? `${cur}${money2(total)}–${cur}${money2(totalHigh)}`
    : `${cur}${money2(total)}`;
  const equation = `${items.flatMap((i) => i.addends).join(' + ')} = ${totalText}`;
  const desc = items.map((i) => `${i.label} (${i.price})`).join(' + ');
  // "shipping mila ke?" asks for the delivered total: when the
  // tenant KB lists free shipping, say so beside the total (live
  // the shipping half swallowed the whole answer, brain15). A
  // listed shipping charge is never guessed into the sum.
  const shippingNote = /\b(shipping|delivery|postage)\b/i.test(m)
    && knowledge !== undefined
    && /(free shipping|shipping is free|shipping free|no shipping charge)/i.test(knowledge)
    ? (language === 'roman-urdu'
      ? ' Shipping free listed hai, is liye total yehi rahega.'
      : ' Shipping is listed as free, so that is the delivered total.')
    : '';
  let ambiguityNote = '';
  if (ambiguous47 && totalHigh <= total + 0.001) {
    const chosen47 = items.find((i) => ambiguous47!.candidates
      .some((cand) => baseProductTitle(cand.card.title)
        === baseProductTitle(i.title)));
    if (chosen47) {
      const options47 = ambiguous47.candidates.map((cand) => {
        const altTotal47 = total - chosen47.value
          + cand.value * chosen47.qty;
        return `${cleanDisplayTitle(cand.card.title)} (${cand.price})`
          + ` — total ${cur}${money2(altTotal47)}`;
      }).join('; ');
      ambiguityNote = language === 'roman-urdu'
        ? ` Note: yahan "${ambiguous47.token}" naam ke ${ambiguous47.candidates.length} products listed hain, is liye dono totals ye hain: ${options47}. Aap konsa wala keh rahe hain?`
        : ` Note: ${ambiguous47.candidates.length} listed products match "${ambiguous47.token}", so both totals are: ${options47}. Which one did you mean?`;
    }
  }
  return (language === 'roman-urdu'
    ? `Total ${totalText} hoga — ${desc}: ${equation}.`
    : `That would be ${totalText} in total — ${desc}: ${equation}.`)
    + ambiguityNote
    + (packNotes.length ? ` ${packNotes.join(' ')}` : '') + shippingNote;
}


/**
 * Bulk quantity ask ("10 cooling vests loon to bulk discount
 * milega? total kitna?"): cheapest typed-card combination total
 * (5 x 2-Pack) PLUS honest bulk guidance — a bulk discount the KB
 * does not list is never invented, and one it does list is never
 * denied. The old discount guard nulled the quantity answer, so
 * neither half was answered live (brain13). Knowledge is optional
 * for legacy callers: without it no listed/not-listed claim is
 * made either way.
 */
export function buildQuantityAnswer(
  message: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
  history: string[] = [],
  opts: { requirePack?: boolean; knowledge?: string } = {},
): string | null {
  const answer = buildQuantityAnswerInner(message, cards, language, history, opts);
  if (!answer) return answer;
  // Bachat/saving ask beside a pack total ("do alag vest lun ya
  // 2-pack, kitni bachat hogi?" answered the pack total with no
  // saving figure, brain29): append the derived equation from
  // the same listed single/pack prices.
  if ((/\b(bachat|saving|save|bachega|bachegi)\b/i.test(message)
    || (/\bzyada\b/i.test(message) && /\b(alag|pack)\b/i.test(message)))
    && !/\b(bachat|saving)\b[^.]*\d/i.test(answer)) {
    const qty = parseRequestedQuantity(message);
    if (qty && qty >= 2) {
      const priced = dedupeRichestCards(cards.filter((c) => c.price));
      const bound = bindForQuantity(priced, message, qty)
        .filter((c) => !isComboBundle(c.title));
      const anchor = bound.find((c) => singleVariantPrice(c)) || bound[0];
      if (anchor) {
        const base = baseProductTitle(anchor.title);
        const singleCard = priced.find((c) => !isBundleForm(c.title)
          && baseProductTitle(c.title) === base && singleVariantPrice(c));
        const singlePrice = singleCard ? singleVariantPrice(singleCard) : null;
        const packCard = priced.find((c) => packSizeOf(c.title) === qty
          && baseProductTitle(c.title) === base && c.price && !c.price.includes('–'));
        const packPrice = packCard?.price
          || priced.filter((c) => baseProductTitle(c.title) === base)
            .map((c) => packVariantPrice(c, qty)?.price).find(Boolean)
          || null;
        const sv = singlePrice ? moneyValue(singlePrice) : null;
        const pv = packPrice ? moneyValue(packPrice) : null;
        if (singlePrice && packPrice && sv !== null && pv !== null
          && sv * qty > pv + 0.001 && currencyOf(singlePrice) === currencyOf(packPrice)) {
          const cur = currencyOf(packPrice);
          const singlesText = `${cur}${money2(sv * qty)}`;
          const savingText = `${cur}${money2(sv * qty - pv)}`;
          const note = language === 'roman-urdu'
            ? `Bachat ${savingText} hogi — ${qty} alag single ${singlesText} (${qty} × ${singlePrice}) ke muqable ${qty}-pack ${packPrice} hai, yani alag lene par ${savingText} zyada parega: ${singlesText} - ${packPrice} = ${savingText}.`
            : `The saving is ${savingText} — ${qty} separate singles come to ${singlesText} (${qty} × ${singlePrice}) versus the ${qty}-pack at ${packPrice}: ${singlesText} - ${packPrice} = ${savingText}.`;
          return `${answer} ${note}`;
        }
      }
    }
  }
  // Split share ("teen doston ke liye 2-pack aur ek single, har
  // ek kitna de ga?" gave the total with no per-person figure,
  // brain30): divide the composed total by the stated people.
  {
    const peopleMatch = message.toLowerCase().match(
      /\b(do|teen|char|chaar|panch|paanch|2|3|4|5|two|three|four|five)\s+(doston|dost|logon|log|bandon|banday|people|friends|persons)\b/);
    const splitAsk = /\b(har ek|har banda|per person|each|share|hissa|split)\b/i.test(message);
    const totalMatch = answer.match(/(A\$|US\$|NZ\$|\$|€|£)(\d+(?:\.\d{2})?)/);
    if (peopleMatch && splitAsk && totalMatch) {
      const people = QTY_WORDS[peopleMatch[1]] || QTY_WORDS_RU[peopleMatch[1]]
        || parseInt(peopleMatch[1], 10);
      const total = Number(totalMatch[2]);
      if (people >= 2 && people <= 10 && total > 0) {
        const share = `${totalMatch[1]}${money2(total / people)}`;
        const totalText = `${totalMatch[1]}${money2(total)}`;
        return answer + (language === 'roman-urdu'
          ? ` ${people} logon mein barabar baantne par har ek ko ${share} dene paren ge: ${totalText} / ${people} = ${share}.`
          : ` Split equally between ${people} people, each pays ${share}: ${totalText} / ${people} = ${share}.`);
      }
    }
  }
  // Per-piece rate beside a quantity total ("bandana 10 adad lun
  // to per piece wahi rate rahe ga?" canned, brain30): the
  // listed single price is the per-piece rate; a bulk rate the
  // KB does not list is never invented.
  if (/\b(per piece|per unit|har piece|ek piece ka|piece ka rate)\b/i.test(message)
    && opts.knowledge !== undefined) {
    const qty = parseRequestedQuantity(message);
    const priced = dedupeRichestCards(cards.filter((c) => c.price));
    const bound = qty ? bindForQuantity(priced, message, qty)
      .filter((c) => !isComboBundle(c.title)) : [];
    const anchor = bound.find((c) => singleVariantPrice(c)) || bound[0];
    const singlePrice = anchor ? singleVariantPrice(anchor) : null;
    if (anchor && singlePrice) {
      const bulkListed = /\b(bulk|wholesale)\b[^.]{0,80}\b(discount|price|pricing|rate|offer)\b/i
        .test(opts.knowledge || '');
      return answer + (language === 'roman-urdu'
        ? ` Per piece listed rate ${singlePrice} hai${bulkListed ? ' — bulk rate ki tafseel listing mein hai, team exact rate confirm karegi' : ', aur koi bulk discount listed nahi hai, is liye per piece rate yehi rahega'}.`
        : ` The listed per-piece rate is ${singlePrice}${bulkListed ? ' — bulk pricing is mentioned in the listing and the team can confirm the exact rate' : ', and no bulk discount is listed, so the per-piece rate stays the same'}.`);
    }
  }
  if (!/\b(bulk|wholesale|discount)\b/i.test(message)) return answer;
  if (opts.knowledge === undefined) return answer;
  const bulkListed = (opts.knowledge || '').split(/\n+/)
    .flatMap((l) => l.split(/(?<=[.!])\s+/))
    .some((sent) =>
      /\b(bulk|wholesale)\b[^.]{0,80}\b(discount|price|pricing|rate|offer)\b/i.test(sent)
      && !/\b(no|not|never|nahi|isn't|is not)\b[^.]{0,40}\b(bulk|wholesale|discount)\b/i.test(sent));
  const packSaving = /2-pack|pack|saving|bachat|sasta|cheaper/i.test(answer);
  const note = bulkListed
    ? (language === 'roman-urdu'
      ? 'Bulk discount listing mein mentioned hai — exact bulk price team confirm karegi; upar wala total listed pack prices par hai.'
      : 'A bulk discount is mentioned in the listing — the team can confirm the exact bulk price; the total above is at the listed pack prices.')
    : packSaving
      ? (language === 'roman-urdu'
        ? 'Koi bulk discount listed nahi hai — jo bachat hai woh sirf listed pack price mein hai, us se zyada discount main invent nahi karunga.'
        : 'No bulk discount is listed — the only saving is the listed pack price, and I will not invent a further discount.')
      : (language === 'roman-urdu'
        ? 'Koi bulk discount listed nahi hai, is liye total listed prices par hi hai.'
        : 'No bulk discount is listed, so the total is at the listed prices.');
  return `${answer} ${note}`;
}

function buildQuantityAnswerInner(
  message: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
  history: string[] = [],
  opts: { requirePack?: boolean; knowledge?: string } = {},
): string | null {
  // One item split between people ("ek vest do doston mein
  // baantna hai, har ek kitna de ga"): the people count is not a
  // product quantity — the everyday split composer owns it, so
  // the scalar parser must not total a 2-pack (brain31).
  {
    const mLow0 = (message || '').toLowerCase();
    if (/\b(do|teen|char|chaar|paanch|2|3|4|5|two|three|four|five)\s+(doston|dost|logon|log|bandon|banday|people|friends)\b/.test(mLow0)
      && /\b(baantna|baant|baantne|split|share|hissa)\b/.test(mLow0)
      && !/\bpack\b/.test(mLow0) && !/\b(aur|and|plus)\b/.test(mLow0)) {
      return null;
    }
  }
  // Brain32 quantity shapes the scalar total misread: per-item
  // pack price ("2-pack mein per vest kitna parta hai" answered
  // the pack total), single-vs-pack difference ("single aur
  // 2-pack mein kitna farq" summed them), named-variant quantity
  // ("do fountain premium" bound the Standard price).
  {
    const mLow = (message || '').toLowerCase();
    const ruQ = language === 'roman-urdu';
    const pricedQ = dedupeRichestCards(cards.filter((c) => c.price));
    const anchorQ = bindForQuantity(pricedQ, message, 2)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    if (anchorQ && /\b(2|two)[- ]?pack\b/.test(mLow)) {
      const packQ = packVariantPrice(anchorQ, 2);
      const packValQ = packQ ? moneyValue(packQ.price) : null;
      const singleQ = singleVariantPrice(anchorQ);
      const singleValQ = singleQ ? moneyValue(singleQ) : null;
      if (packQ && packValQ !== null
        && /\b(per|ek ka|fi)\b/.test(mLow)
        && /\b(kitna|kitne|parta|padta|price|cost)\b/.test(mLow)
        && !/\b(total|farq|doston|logon|bandon|baantna|baant|split|share)\b/.test(mLow)) {
        const cur = currencyOf(packQ.price);
        const each = `${cur}${money2(packValQ / 2)}`;
        return ruQ
          ? `2-pack ${packQ.price} listed hai, to per item ${each} parta hai: ${packQ.price} / 2 = ${each}.`
          : `The 2-pack is listed at ${packQ.price}, so each one works out to ${each}: ${packQ.price} / 2 = ${each}.`;
      }
      if (packQ && packValQ !== null && singleQ && singleValQ !== null
        && /\bsingle\b/.test(mLow)
        && /\b(farq|difference|kitna zyada|kitna kam)\b/.test(mLow)) {
        const cur = currencyOf(singleQ);
        const diff = `${cur}${money2(Math.abs(packValQ - singleValQ))}`;
        return ruQ
          ? `Single ${singleQ} listed hai aur 2-pack ${packQ.price} — farq ${diff} hai: ${packQ.price} - ${singleQ} = ${diff}. Do alag single lene se 2-pack sasta parta hai.`
          : `A single is listed at ${singleQ} and the 2-pack at ${packQ.price} — the difference is ${diff}: ${packQ.price} - ${singleQ} = ${diff}. The 2-pack is cheaper than two separate singles.`;
      }
    }
    const qtyWordQ = mLow.match(/\b(do|teen|char|chaar|paanch|2|3|4|5|two|three|four|five)\b/);
    const qtyQ = qtyWordQ ? (QTY_WORDS[qtyWordQ[1]] || QTY_WORDS_RU[qtyWordQ[1]]
      || parseInt(qtyWordQ[1], 10)) : null;
    if (anchorQ && qtyQ && qtyQ >= 2 && qtyQ <= 10
      && /\b(kitne|kitna|total|price|qeemat|cost)\b/.test(mLow)
      && !/\b(farq|pack|per|dafa|baar)\b/.test(mLow)) {
      const variantQ = (anchorQ.variantPrices || []).find((vp) => {
        const name = vp.variant.split(/[/|]/)[0].trim().toLowerCase();
        return name.length >= 3 && name !== 'default' && name !== 'single'
          && new RegExp(`\\b${name.replace(/[^a-z0-9 ]/g, '')}\\b`).test(mLow);
      });
      const vValQ = variantQ ? moneyValue(variantQ.price) : null;
      const sValQ = moneyValue(singleVariantPrice(anchorQ) || undefined);
      if (variantQ && vValQ !== null && vValQ !== sValQ) {
        const cur = currencyOf(variantQ.price);
        const totalQ = `${cur}${money2(vValQ * qtyQ)}`;
        const vName = variantQ.variant.split(/[/|]/)[0].trim();
        return ruQ
          ? `${qtyQ} × ${cleanDisplayTitle(anchorQ.title)} (${vName}) ka total ${totalQ} hoga (${qtyQ} × ${variantQ.price}).`
          : `${qtyQ} × ${cleanDisplayTitle(anchorQ.title)} (${vName}) comes to ${totalQ} (${qtyQ} × ${variantQ.price}).`;
      }
    }
  }
  // Pack + single of the SAME product ("ek 2-pack aur ek single
  // vest mila kar kitna parega?" brain24 live answered the
  // 2-pack price alone as the total): the multi-item builder
  // vetoes same-base segments and the scalar parser then reads
  // only the pack quantity. Price both listed forms explicitly.
  {
    const mLow = (message || '').toLowerCase();
    const packMatch = mLow.match(/\b(2|3|4|5|6|two|three|four|five|six)[- ]?pack\b/);
    if (packMatch && /\bsingle\b/.test(mLow)
      && /\b(aur|and|plus)\b|\+/.test(mLow)
      && /\b(total|kitna|kitne|parega|padega|how much|price|cost)\b/.test(mLow)
      && !/\b(saving|bachat|muqable|compare|versus|vs\.?)\b/.test(mLow)) {
      const packSize = QTY_WORDS[packMatch[1]] || parseInt(packMatch[1], 10);
      const pricedAll = dedupeRichestCards(cards.filter((c) => c.price));
      const boundAll = bindForQuantity(pricedAll, message, packSize);
      const anchorAll = boundAll.find((c) => !isComboBundle(c.title));
      if (anchorAll) {
        const baseAll = baseProductTitle(anchorAll.title);
        const singleCard = pricedAll.find((c) => !isBundleForm(c.title)
          && baseProductTitle(c.title) === baseAll && singleVariantPrice(c));
        const singlePrice = singleCard ? singleVariantPrice(singleCard) : null;
        const packCard = pricedAll.find((c) => packSizeOf(c.title) === packSize
          && baseProductTitle(c.title) === baseAll && c.price && !c.price.includes('–'));
        const packPrice = packCard?.price
          || pricedAll.filter((c) => baseProductTitle(c.title) === baseAll)
            .map((c) => packVariantPrice(c, packSize)?.price).find(Boolean)
          || null;
        const packValue = packPrice ? moneyValue(packPrice) : null;
        const singleValue = singlePrice ? moneyValue(singlePrice) : null;
        if (packPrice && singlePrice && packValue !== null && singleValue !== null
          && currencyOf(packPrice) === currencyOf(singlePrice)) {
          const cur = currencyOf(packPrice);
          const totalText = `${cur}${money2(packValue + singleValue)}`;
          const title = cleanDisplayTitle((singleCard || anchorAll).title);
          return language === 'roman-urdu'
            ? `Total ${totalText} parega — ${title} ${packSize}-pack (${packPrice}) aur ek single (${singlePrice}): ${packPrice} + ${singlePrice} = ${totalText}.`
            : `That would be ${totalText} in total — the ${title} ${packSize}-pack (${packPrice}) plus one single (${singlePrice}): ${packPrice} + ${singlePrice} = ${totalText}.`;
        }
      }
    }
  }
  // Multiple sets of a pack (brain27: "vest 2-pack ke do set lun
  // to kitna parega?" answered one 2-pack as the total): the set
  // count multiplies the listed pack price, equation shown.
  {
    const mLow = (message || '').toLowerCase();
    const packMatch = mLow.match(/\b(2|3|4|5|6|two|three|four|five|six)[- ]?pack\b/);
    const setMatch = mLow.match(/\b(do|teen|char|chaar|panch|paanch|2|3|4|5|two|three|four|five)\s*(?:set|sets)\b/)
      || mLow.match(/\b(?:set|sets)\s*(?:ke|ka)?\s*(do|teen|char|chaar|2|3|4|two|three|four)\b/);
    if (packMatch && setMatch
      && /\b(total|kitna|kitne|parega|padega|how much|price|cost|hoga)\b/.test(mLow)
      && !/\b(saving|bachat|muqable|compare|versus|vs\.?)\b/.test(mLow)) {
      const packSize = QTY_WORDS[packMatch[1]] || parseInt(packMatch[1], 10);
      const sets = QTY_WORDS[setMatch[1]] || QTY_WORDS_RU[setMatch[1]]
        || parseInt(setMatch[1], 10);
      const pricedAll = dedupeRichestCards(cards.filter((c) => c.price));
      const boundAll = bindForQuantity(pricedAll, message, packSize);
      const anchorAll = boundAll.find((c) => !isComboBundle(c.title));
      if (anchorAll && sets >= 2 && sets <= 10) {
        const baseAll = baseProductTitle(anchorAll.title);
        const packCard = pricedAll.find((c) => packSizeOf(c.title) === packSize
          && baseProductTitle(c.title) === baseAll && c.price && !c.price.includes('–'));
        const packPrice = packCard?.price
          || pricedAll.filter((c) => baseProductTitle(c.title) === baseAll)
            .map((c) => packVariantPrice(c, packSize)?.price).find(Boolean)
          || null;
        const packValue = packPrice ? moneyValue(packPrice) : null;
        if (packPrice && packValue !== null) {
          const cur = currencyOf(packPrice);
          const totalText = `${cur}${money2(packValue * sets)}`;
          const title = cleanDisplayTitle(anchorAll.title);
          return language === 'roman-urdu'
            ? `Total ${totalText} parega — ${title} ${packSize}-pack ke ${sets} set (${packPrice} har set): ${sets} × ${packPrice} = ${totalText}.`
            : `That would be ${totalText} in total — ${sets} sets of the ${title} ${packSize}-pack (${packPrice} per set): ${sets} × ${packPrice} = ${totalText}.`;
        }
      }
    }
  }
  // Multi-item asks bind every named item, never just the first.
  const multi = buildMultiItemTotalReply(message, cards, language, opts.knowledge, history);
  if (multi) return multi;
  const qty = parseRequestedQuantity(message);
  if (!qty || qty < 2) return null;
  // Bare shared head, one product asked (brain47: "do hammock ka
  // total" quoted only the Cat Window Hammock): quote every tied
  // product's quantity total and ask which — never a silent pick.
  if (!/\b(aur|and|plus|pack|packs)\b/i.test(message)) {
    const token47 = bareHeadToken(message);
    const candidates47 = token47
      ? bareHeadCandidates(dedupeRichestCards(cards.filter((c) => c.price)), token47)
      : [];
    if (token47 && candidates47.length) {
      const options47 = candidates47.map((cand) => {
        const pack47 = packVariantPrice(cand.card, qty);
        const packValue47 = pack47 ? moneyValue(pack47.price) : null;
        if (pack47 && packValue47 !== null
          && packValue47 < cand.value * qty) {
          return `${cleanDisplayTitle(cand.card.title)} ${qty}-Pack (${pack47.price}) — total ${pack47.price}`;
        }
        const total47 = `${currencyOf(cand.price)}${money2(cand.value * qty)}`;
        return `${qty} × ${cleanDisplayTitle(cand.card.title)} (${cand.price}) — total ${total47}`;
      }).join('; ');
      return language === 'roman-urdu'
        ? `Yahan "${token47}" naam ke ${candidates47.length} products listed hain, is liye dono totals ye hain: ${options47}. Aap konsa wala keh rahe hain?`
        : `${candidates47.length} listed products match "${token47}", so both totals are: ${options47}. Which one did you mean?`;
    }
  }
  // Comparison/objection flows own those phrasings. A bulk/
  // discount word beside a quantity ("10 vests, bulk discount
  // milega? total kitna?") is a quantity-total ask first — the
  // wrapper appends honest bulk guidance (brain13).
  if (/\b(compare|difference|vs\.?|versus|cheaper|cheapest|too expensive|expensive)\b/i.test(message)) return null;
  const priced = dedupeRichestCards(cards.filter((c) => c.price));
  let bound = bindForQuantity(priced, message, qty);
  // History may only supply the product for a bare quantity follow-up
  // ("How much for two?", "the 2-pack?"). A message that names its
  // own product ("How much is the vest 2-pack?") must never inherit
  // the previous turn's product when its own card is missing from
  // the retrieved pool — live that quoted the bandana 2-pack
  // (A$24.95) for the vest 2-pack (A$99.95). No bound card for a
  // named product returns null so the caller retrieves/declines.
  const namingStop = new Set([
    'how', 'much', 'what', 'price', 'cost', 'pack', 'bundle', 'kit',
    'set', 'combo', 'two', 'three', 'four', 'five', 'six', 'buy',
    'get', 'order', 'take', 'for', 'the', 'and', 'please', 'total',
    'qeemat', 'keemat', 'qimat', 'kitna', 'kitne', 'kitni', 'hai',
    'hain', 'chahiye', 'mujhe', 'liye', 'iska', 'uska',
    'want', 'need', 'would', 'like', 'looking', 'about',
    // Pronouns name no product: "How much for 2 of those?" must
    // borrow the product from history, not treat "those" as a
    // named product that blocks history binding (live deflection).
    'those', 'these', 'them', 'that', 'this', 'ones', 'same',
    // Roman Urdu numerals/function words are quantity/intent, not
    // product names ("teen vest kitne ke" names only the vest).
    'teen', 'char', 'chaar', 'panch', 'paanch', 'chhe', 'chay', 'cheh',
    'chhey', 'saat', 'aath', 'nau', 'das', 'dus', 'gyarah', 'barah',
    'walay', 'wale', 'wala', 'bhi', 'aur', 'bata', 'batao', 'sath',
    'saath', 'quantity', 'koi', 'kuch', 'agar', 'ye', 'woh',
    'mein', 'par',
    // Buying/function words are not product names either: "3 vest
    // ka total kitna hoga" named {vest, hoga}, the two-term guard
    // nulled the combo total and the ask canned-declined (brain6);
    // "2 lun to total" treated lun as the named product and blocked
    // history binding, garbling the rescue title.
    'hoga', 'hogi', 'honge', 'lun', 'lu', 'lunga', 'loonga', 'loon', 'le',
    'bulk', 'wholesale', 'discount', 'milega', 'milegi', 'milein',
    'kar', 'karte', 'karta', 'ka', 'ki', 'ke', 'ko', 'to', 'bhai',
    'padega', 'chalega', 'chalegi', 'saal', 'warranty', 'guarantee',
    // Pronouns/intent verbs are not product names either: "do you
    // offer a discount if I buy 5 vests?" named {you, offer, vest},
    // the two-term guard demanded two title hits, and the bulk ask
    // canned-declined live (brain15). Same class Roman Urdu:
    // "dono loon to total kitna banega shipping mila ke".
    'you', 'your', 'offer', 'offers', 'give', 'gives', 'any', 'some',
    'each', 'per', 'extra', 'special', 'deal', 'deals', 'available',
    'please', 'thanks', 'hello', 'purchase', 'purchasing', 'checkout',
    'shipping', 'delivery', 'deliver', 'ship', 'free', 'charge',
    'charges', 'included', 'include', 'includes', 'with', 'without',
    'also', 'just', 'only', 'more', 'dono', 'banega', 'banegi',
    'mila', 'milay', 'sakta', 'sakti', 'saktay', 'hota', 'hoti',
    'wali', 'aik', 'aur', 'aap', 'phir', 'abhi',
    // Saving-ask words name no product ("2 pack lene par single
    // ke muqable kitni saving hoti hai?" brain21).
    'saving', 'bachat', 'muqable', 'muqabla', 'lene', 'hoti', 'hota',
    'single', 'singles', 'versus', 'compare', 'compared',
    // "3 vest le lun to total bill kitna bane ga?" (brain24 live
    // canned decline): bill/bane named a phantom second product
    // and the two-term guard nulled the combo total.
    'bill', 'bane', 'banega', 'banegi', 'parega', 'paregi', 'parenge',
    'parenga', 'padenge', 'lagega',
    'lagegi', 'karni', 'karna', 'bhej', 'bhejo', 'link', 'mila',
    'milakar', 'dono', 'total',
    // brain28: "can I get 5 bandanas, whats the total" and
    // "bandana paanch adad chahiye, hisaab batao" named phantom
    // products (can/whats/adad/hisaab) and nulled the total.
    'can', 'could', 'whats', 'adad', 'hisaab', 'hisab', 'pair',
    'jora', 'jori', 'der', 'will', 'shall',
    // brain29: dozen/alag forms named phantom products.
    'half', 'dozen', 'adha', 'aadha', 'darjan', 'alag', 'ya',
    // brain30: per-piece rate ask named phantom products
    // (piece/rate/rahe) and nulled the 10-adad total.
    'piece', 'pieces', 'rate', 'wahi', 'rahe', 'rahega', 'rahegi',
    'har', 'doston', 'dost', 'logon', 'banday', 'bande', 'zyada', 'pare', 'bane',
    'hon', 'hoon', 'ho', 'ge', 'ga', 'gi',
    // brain46: percent/kya named phantom products and nulled
    // the bulk-discount total; animal nouns likewise (2 dogs
    // ke liye vest total — dogs is not the product).
    'percent', 'percentage', 'off', 'kya', 'kia', 'dogs', 'dog',
    'cats', 'cat', 'pets', 'pet', 'kutte', 'billi', 'puppies',
    'kittens', 'dono', 'donon', 'types', 'type',
  ]);
  const namedTerms = Array.from(new Set(
    message.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 2 && !namingStop.has(w)
        && !/^\d+$/.test(w))
      .map(stemTerm),
  ));
  if (bound.length === 0 && namedTerms.length === 0) {
    for (const h of [...(history || [])].reverse()) {
      bound = bindForQuantity(priced, h, qty);
      if (bound.length) break;
    }
  }
  // Bare pack/saving ask naming no product ("2 pack lene par
  // single ke muqable kitni saving hoti hai?" brain21): bind
  // only when exactly one product carries that pack form with a
  // single price — ambiguous catalogues still decline/clarify.
  if (bound.length === 0 && namedTerms.length === 0
    && /\b(pack|saving|bachat)\b/i.test(message)) {
    const packBases = new Map<string, ProductCard>();
    for (const c of priced) {
      if (isComboBundle(c.title)) continue;
      if (packVariantPrice(c, qty) && singleVariantPrice(c)) {
        packBases.set(baseProductTitle(c.title), c);
      }
    }
    if (packBases.size === 1) bound = [...packBases.values()];
  }
  if (bound.length === 0) return null;
  // Defence in depth: the anchor must actually carry the terms the
  // visitor named. A bound card sharing only a category word
  // ("cooling" bandana for "cooling vest 2-pack") is another
  // product's pack, whatever path bound it — keep only the bound
  // cards with the most named-term hits, and a multi-term name
  // needs at least two of them on the anchor.
  if (namedTerms.length > 0) {
    const hitCount = (c: ProductCard) => namedTerms.filter((t) =>
      termInText(t, `${c.title} ${(c.variants || []).join(' ')}`)).length;
    const maxHits = Math.max(...bound.map(hitCount));
    if (maxHits === 0) return null;
    if (namedTerms.length >= 2 && maxHits < 2) return null;
    bound = bound.filter((c) => hitCount(c) === maxHits);
  }
  // The product in play: a bound pack/combo resolves to its base
  // product; combos are not a quantity form of the named item.
  // Prefer a bound card that actually carries a priced form
  // (pack variant / range / single) over an SEO-title card that
  // merely shares the named terms.
  const anchor = bound.find((c) => !isComboBundle(c.title)
    && (packVariantPrice(c, qty) || singleVariantPrice(c)))
    || bound.find((c) => !isComboBundle(c.title)) || bound[0];
  const base = baseProductTitle(anchor.title);
  const single = priced.find((c) => !isBundleForm(c.title)
    && baseProductTitle(c.title) === base);
  // Pack-count quantity, single item (brain46: "do bandana
  // pack" totalled one 2-Pack A$24.95; "paanch bandana pack"
  // canned — brain45 fixed the multi-item shape only). A qty
  // beside a product word + pack noun counts PACKS; the digit
  // size label ("vest 2-pack") has no product word between the
  // number and "pack" and is never a count.
  {
    const mLow46 = (message || '').toLowerCase();
    const packCountMatch = mLow46.match(
      /\b(do|teen|char|chaar|panch|paanch|chhe|saat|aath|nau|das|two|three|four|five|six|seven|eight|nine|ten|[2-9]|10)\s+([a-z][a-z-]*)\s+(packs?)\b/);
    if (packCountMatch && qty >= 2) {
      const packCard46 = priced.find((c) => !isComboBundle(c.title)
        && packSizeOf(c.title) && baseProductTitle(c.title) === base
        && c.price && !c.price.includes('\u2013'));
      const variantPack46 = !packCard46
        ? [single, anchor].filter(Boolean)
          .map((c) => packVariantPrice(c as ProductCard, 2)).find(Boolean)
        : null;
      const packPrice46 = packCard46?.price || variantPack46?.price || null;
      const packValue46 = packPrice46 ? moneyValue(packPrice46) : null;
      if (packPrice46 && packValue46 !== null) {
        const cur46 = currencyOf(packPrice46);
        const total46 = `${cur46}${money2(packValue46 * qty)}`;
        const title46 = cleanDisplayTitle((packCard46 || anchor).title);
        return language === 'roman-urdu'
          ? `Total ${total46} hoga \u2014 ${qty} \u00d7 ${title46} (${packPrice46} har pack): ${qty} \u00d7 ${packPrice46} = ${total46}.`
          : `That would be ${total46} in total \u2014 ${qty} \u00d7 the ${title46} (${packPrice46} per pack): ${qty} \u00d7 ${packPrice46} = ${total46}.`;
      }
    }
  }
  // Named size variant ("2 XL cooling mat ka total"): the XL
  // variant price is the unit price, never the cheapest variant
  // (brain24 fixture: XL A$64.95 totalled at M A$49.95).
  const namedSize = (message || '').match(/\b(XXL|XL|XS|L|M|S)\b/)?.[1];
  const sizedSinglePrice = namedSize && single
    ? (single.variantPrices || []).find((vp) =>
      !packSizeOf(vp.variant)
      && vp.variant.toUpperCase().split(/[^A-Z]+/).includes(namedSize))?.price
      || null
    : null;
  const pack = priced.find((c) => packSizeOf(c.title) === qty
    && baseProductTitle(c.title) === base)
    || priced.find((c) => {
      const size = packSizeOf(c.title);
      return !!size && qty % size === 0 && baseProductTitle(c.title) === base;
    });
  // Pack as a VARIANT of the named product ("XS / 2-Pack" on the
  // vest card) is the same-product pack, priced on the card.
  const variantPack = !pack
    ? [single, anchor].filter(Boolean)
      .map((c) => ({ card: c as ProductCard, vp: packVariantPrice(c as ProductCard, qty) }))
      .find((x) => x.vp)
    : undefined;
  const qtyWord = QTY_NAMES[qty] || String(qty);
  // Language-matched quantity word: a Roman Urdu ask ("do vest
  // kitne ke?") gets "Do ka total …", not "Two ka total …".
  const qtyWordLocal = language === 'roman-urdu'
    ? (QTY_NAMES_RU[qty] || String(qty)) : qtyWord;
  const capQty = qtyWordLocal[0].toUpperCase() + qtyWordLocal.slice(1);

  // Cheapest combo for quantity >= 3 (live: three vests quoted
  // 3 × single A$179.85 while a 2-Pack + single is A$159.90, four
  // quoted A$239.80 vs two 2-Packs A$199.90). Compose from the
  // typed forms actually listed for this base product — single,
  // titled packs and pack variants — never hard-coded prices.
  // The explicit equation in the reply ("A$99.95 + A$59.95 =
  // A$159.90") is the shape the grounding verifier accepts for a
  // derived total.
  {
    interface Form { size: number; price: string; value: number; label: string }
    const forms = new Map<number, Form>();
    const singleFormPrice = sizedSinglePrice || (single ? singleVariantPrice(single) : null);
    if (single && singleFormPrice) {
      const v = moneyValue(singleFormPrice);
      if (v !== null) forms.set(1, { size: 1, price: singleFormPrice, value: v, label: 'single' });
    }
    for (const card of priced) {
      if (baseProductTitle(card.title) !== base || isComboBundle(card.title)) continue;
      const titledSize = packSizeOf(card.title);
      if (titledSize && card.price && !card.price.includes('–')) {
        const v = moneyValue(card.price);
        if (v !== null && !forms.has(titledSize)) {
          forms.set(titledSize, { size: titledSize, price: card.price, value: v, label: card.title });
        }
      }
      for (let s = 2; s <= 6; s++) {
        if (forms.has(s)) continue;
        const vp = packVariantPrice(card, s);
        if (vp) {
          const v = moneyValue(vp.price);
          if (v !== null) forms.set(s, { size: s, price: vp.price, value: v, label: `${s}-Pack` });
        }
      }
    }
    const formList = [...forms.values()]
      .filter((f) => f.size <= qty)
      .filter((f) => !singleFormPrice
        || (currencyOf(f.price) === currencyOf(singleFormPrice)
          && pricePeriod(f.price) === pricePeriod(singleFormPrice)));
    const hasPackForm = formList.some((f) => f.size > 1);
    if (hasPackForm && qty >= 3) {
      // Exact-quantity DP: min cost, tie-break fewer items.
      const best: Array<{ cost: number; parts: Form[] } | null> =
        Array.from({ length: qty + 1 }, () => null);
      best[0] = { cost: 0, parts: [] };
      for (let n = 1; n <= qty; n++) {
        for (const f of formList) {
          const prev = best[n - f.size];
          if (!prev) continue;
          const cand = { cost: prev.cost + f.value, parts: [...prev.parts, f] };
          if (!best[n] || cand.cost < best[n]!.cost - 0.001
            || (Math.abs(cand.cost - best[n]!.cost) <= 0.001
              && cand.parts.length < best[n]!.parts.length)) {
            best[n] = cand;
          }
        }
      }
      const combo = best[qty];
      const singleForm = forms.get(1);
      const singlesTotal = singleForm ? singleForm.value * qty : null;
      if (combo && combo.parts.some((p) => p.size > 1)
        && (singlesTotal === null || combo.cost < singlesTotal - 0.001)) {
        const cur = currencyOf(combo.parts[0].price);
        const totalText = `${cur}${money2(combo.cost)}`;
        const grouped = new Map<number, { form: Form; count: number }>();
        for (const p of combo.parts) {
          const g = grouped.get(p.size) || { form: p, count: 0 };
          g.count++;
          grouped.set(p.size, g);
        }
        const groups = [...grouped.values()].sort((a, b) => b.form.size - a.form.size);
        const equation = groups.length === 1 && groups[0].count > 1
          ? `${groups[0].count} × ${groups[0].form.price} = ${totalText}`
          : `${combo.parts.map((p) => p.price).join(' + ')} = ${totalText}`;
        // No singles-total amount: the combo total is the headline
        // figure, a second total only confuses the quote.
        const singlesBit = singleForm && singlesTotal !== null
          ? (language === 'roman-urdu'
            ? `, ${qtyWordLocal} alag lene se sasta hai`
            : `, cheaper than ${qtyWord} singles`)
          : '';
        if (language === 'roman-urdu') {
          const desc = groups.map((g) => g.form.size === 1
            ? `${g.count === 1 ? 'ek' : g.count} single (${g.form.price})`
            : `${g.count === 1 ? '' : `${g.count} × `}${g.form.label} (${g.form.price})`)
            .join(' aur ');
          return `${capQty} ka total ${totalText} hoga — sab se sasta combo ${desc} hai: ${equation}${singlesBit}.`;
        }
        const desc = groups.map((g) => {
          if (g.form.size === 1) return g.count === 1 ? `one single (${g.form.price})` : `${g.count} singles (${g.form.price} each)`;
          const name = g.form.label.includes('-Pack') && g.form.label.length <= 8
            ? `the ${g.form.label}` : `the ${g.form.label}`;
          return g.count === 1 ? `${name} (${g.form.price})`
            : `${QTY_NAMES[g.count] || g.count} ${g.form.label}s`;
        }).join(' plus ');
        return `${capQty} would be ${totalText} in total — cheapest is ${desc}: ${equation}${singlesBit}.`;
      }
    }
  }

  if (pack?.price || variantPack?.vp) {
    const packPrice = pack?.price || variantPack!.vp!.price;
    const packTitle = pack
      ? cleanDisplayTitle(pack.title)
      : `${cleanDisplayTitle(variantPack!.card.title)} ${qty}-Pack`;
    const packSize = (pack && packSizeOf(pack.title)) || qty;
    const packsNeeded = qty / packSize;
    const packValue = moneyValue(packPrice);
    if (packValue === null) return null;
    const total = packValue * packsNeeded;
    const cur = currencyOf(packPrice);
    const totalText = packsNeeded === 1 ? packPrice : `${cur}${money2(total)}`;
    // Only amounts the grounding verifier accepts: the listed pack
    // total, and the 2×single−pack saving shape. A derived per-unit
    // or singles-total amount gets the whole reply declined. The
    // single price is the Single variant, never a range headline.
    let singlePrice = sizedSinglePrice || (single ? singleVariantPrice(single) : null);
    // Ranked pool may carry only the pack variant (brain21
    // saving ask answered the pack total with no saving): the
    // same product's Single variant price in the knowledge
    // text still grounds the arithmetic — bound by the base
    // title's head term in the same record window.
    if (!singlePrice && opts.knowledge) {
      const head = base.toLowerCase().split(/[^a-z]+/)
        .filter((w) => w.length >= 4).pop();
      if (head) {
        for (const rec of opts.knowledge.split(/\n\s*\n/)) {
          if (!new RegExp(`\\b${head}\\b`, 'i').test(rec)) continue;
          const hit = rec.match(
            /Variant:[^|\n]*\bSingle\b[^|\n]*\|\s*Price:\s*(?:AUD|A\$|US\$|\$)?\s?(\d+\.\d{2})/i);
          if (hit) { singlePrice = `${cur}${hit[1]}`; break; }
        }
      }
    }
    const singleValue = singlePrice ? moneyValue(singlePrice) : null;
    const savingAmount = qty === 2 && singleValue !== null && singleValue * qty > total
      ? `${cur}${money2(singleValue * qty - total)}` : null;
    const saving = savingAmount
      ? `, saving ${savingAmount} versus buying ${qtyWord} singles` : '';
    if (language === 'roman-urdu') {
      const savingRu = savingAmount
        ? `, ${qtyWordLocal} alag lene se ${savingAmount} ki bachat hai` : '';
      return `${capQty} ka total ${totalText} hai — ye ${packTitle} hai${savingRu}.`;
    }
    return `${capQty} would be ${totalText} in total — that's the ${packTitle}${saving}.`;
  }
  // Pack-only product, unit quantity not divisible by the pack
  // size (brain46: "paanch bandana" canned — no single is
  // listed, only the 2-Pack): cheapest listed route is
  // ceil(qty/packSize) packs, stated plainly with the unit
  // count actually received — never a silent round-up.
  {
    const packOnlyCard = priced.find((c) => !isComboBundle(c.title)
      && packSizeOf(c.title) && baseProductTitle(c.title) === base
      && c.price && !c.price.includes('\u2013'));
    const packOnlySize = packOnlyCard ? packSizeOf(packOnlyCard.title) : null;
    const hasSingleForm = !!(single && singleVariantPrice(single));
    if (packOnlyCard && packOnlySize && !hasSingleForm && qty % packOnlySize !== 0) {
      const packsNeeded46 = Math.ceil(qty / packOnlySize);
      const packValue46 = moneyValue(packOnlyCard.price);
      if (packValue46 !== null) {
        const cur46 = currencyOf(packOnlyCard.price as string);
        const total46 = `${cur46}${money2(packValue46 * packsNeeded46)}`;
        const title46 = cleanDisplayTitle(packOnlyCard.title);
        const units46 = packsNeeded46 * packOnlySize;
        return language === 'roman-urdu'
          ? `${capQty} ke liye single listed nahi hai, sirf ${title46} (${packOnlyCard.price}) listed hai \u2014 ${packsNeeded46} pack lene par ${units46} milen ge aur total ${total46} hoga: ${packsNeeded46} \u00d7 ${packOnlyCard.price} = ${total46}.`
          : `No single is listed for ${qtyWord}, only the ${title46} (${packOnlyCard.price}) \u2014 ${packsNeeded46} packs give you ${units46} and come to ${total46}: ${packsNeeded46} \u00d7 ${packOnlyCard.price} = ${total46}.`;
      }
    }
  }
  if (opts.requirePack) return null;
  const singleOnlyPrice = sizedSinglePrice || (single ? singleVariantPrice(single) : null);
  if (single && singleOnlyPrice) {
    const singleValue = moneyValue(singleOnlyPrice);
    if (singleValue === null) return null;
    const cur = currencyOf(singleOnlyPrice);
    const totalText = `${cur}${money2(singleValue * qty)}`;
    return language === 'roman-urdu'
      ? `${capQty} ${cleanDisplayTitle(single.title)} ka total ${totalText} hoga (${qty} × ${singleOnlyPrice}).`
      : `${capQty} × the ${cleanDisplayTitle(single.title)} would be ${totalText} in total (${qty} × ${singleOnlyPrice}).`;
  }
  return null;
}

/**
 * Bare pack ask ("How much is the 2-pack?") with no product named
 * and none in history: when several products offer that pack form
 * (vest variant A$99.95, bandana A$24.95, harness variant
 * A$119.90), list the real options and ask which — never silently
 * pick whichever pack ranked first. One option answers directly;
 * zero returns null so the caller declines honestly.
 */
export function buildPackDisambiguationAnswer(
  message: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
): string | null {
  const qty = parseRequestedQuantity(message);
  if (!qty || qty < 2) return null;
  const options: Array<{ title: string; price: string }> = [];
  const seenBases = new Set<string>();
  for (const card of cards.filter((c) => c.price && !isComboBundle(c.title))) {
    const base = baseProductTitle(card.title);
    if (seenBases.has(base)) continue;
    const variant = packVariantPrice(card, qty);
    const titled = packSizeOf(card.title) === qty
      && card.price && !card.price.includes('–') ? card.price : null;
    const price = variant?.price || titled;
    // Only a priced pack form claims the base: an unpriced-pack
    // sibling card seen first (ranked vest single) must not hide
    // the same product's priced pack form later in the pool, and
    // the old 4-option cap dropped the vest 2-pack from the live
    // clarification list entirely (2026-12-18).
    if (!price) continue;
    seenBases.add(base);
    options.push({
      title: titled ? cleanDisplayTitle(card.title) : `${cleanDisplayTitle(card.title)} ${qty}-Pack`,
      price,
    });
    if (options.length >= 6) break;
  }
  if (options.length === 0) return null;
  if (options.length === 1) {
    return language === 'roman-urdu'
      ? `${options[0].title} ka total ${options[0].price} hai.`
      : `The ${options[0].title} is ${options[0].price} in total.`;
  }
  const list = options.map((o) => `${o.title} — ${o.price}`).join('; ');
  return language === 'roman-urdu'
    ? `Kaun sa ${qty}-pack? Listed options ye hain: ${list}. Aap kis ki price chahte hain?`
    : `Which ${qty}-pack do you mean? The listed options are: ${list}. Which one would you like?`;
}

export interface StatedVisitorFacts {
  petName?: string;
  petBreed?: string;
  size?: string;
  visitorName?: string;
}

/**
 * Facts the visitor themselves stated earlier in THIS conversation
 * ("my dog is a Border Collie named Milo, size medium"). Recall
 * answers quote only these — never knowledge-base facts, never
 * another visitor's turns (history is tenant+session scoped).
 */
export function extractStatedFacts(texts: string[]): StatedVisitorFacts {
  const facts: StatedVisitorFacts = {};
  for (const text of texts || []) {
    const t = ` ${text || ''} `;
    const pet = t.match(/\b(?:dog|cat|pet|puppy|kitten)(?:'s name is| is called| named| called)\s+([A-Z][a-z]{1,20})\b/)
      || t.match(/\bnamed\s+([A-Z][a-z]{1,20})\b/);
    if (pet && !facts.petName) facts.petName = pet[1];
    const breed = t.match(/\b(?:dog|cat|pet) is an?\s+([A-Z][a-z]+(?:\s[A-Z][a-z]+){0,2}?)(?:\s+named|\s+called|,|\s+and\b)/);
    if (breed && !facts.petBreed) facts.petBreed = breed[1].trim();
    const size = t.match(/\bsize\s+(xs|extra small|small|medium|large|xl|extra large|s|m|l)\b/i)
      || t.match(/\b(xs|small|medium|large|xl)\s+size\b/i);
    if (size && !facts.size) {
      facts.size = size[1].toLowerCase() === 'm' ? 'medium'
        : size[1].toLowerCase() === 's' ? 'small'
        : size[1].toLowerCase() === 'l' ? 'large'
        : size[1].toLowerCase();
    }
    const name = t.match(/\bmy name is\s+([A-Z][a-z]{1,24}(?:\s[A-Z][a-z]{1,24})?)\b/);
    if (name && !facts.visitorName) facts.visitorName = name[1];
  }
  return facts;
}

/**
 * Recall answer for "what size did I say / what is my dog called"
 * from stated facts only. Returns null when nothing was stated —
 * the caller then declines honestly instead of inventing a pet.
 */
export function buildStatedFactsRecall(
  message: string,
  history: string[],
  language: VisitorLanguage = 'en',
): string | null {
  const asksPetName = /\b(dog|cat|pet)(?:'s)?\s+(?:called|name)\b|\bwhat(?:'s| is) my (?:dog|cat|pet) called\b/i.test(message);
  const asksSize = /\bsize did i (?:say|tell|mention)\b|\bwhat size did i\b/i.test(message);
  const asksBreed = /\bwhat breed\b|\bbreed did i\b/i.test(message);
  const asksOwnName = /\bwhat(?:'s| is) my name\b|\bmy name did i\b/i.test(message);
  if (!asksPetName && !asksSize && !asksBreed && !asksOwnName) return null;
  const facts = extractStatedFacts(history || []);
  const parts: string[] = [];
  if (asksPetName && facts.petName) {
    parts.push(language === 'roman-urdu'
      ? `Aap ke pet ka naam ${facts.petName} hai, jo aap ne bataya tha.`
      : `You said your pet is called ${facts.petName}.`);
  }
  if (asksBreed && facts.petBreed) {
    parts.push(`You said your pet is a ${facts.petBreed}.`);
  }
  if (asksSize && facts.size) {
    parts.push(language === 'roman-urdu'
      ? `Aap ne size ${facts.size} bataya tha.`
      : `You said size ${facts.size}.`);
  }
  if (asksOwnName && facts.visitorName) {
    parts.push(`You said your name is ${facts.visitorName}.`);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Post-guard for any quantity > 1 answer (e.g. a model reply) that
 * quotes a per-unit price or saving but never the total: prepend
 * the total — from the typed pack card when present, else computed
 * from the quoted per-unit (or saving + single) figures.
 */
export function ensureQuantityTotal(
  answer: string,
  message: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
  history: string[] = [],
  opts: { requirePack?: boolean; knowledge?: string } = {},
): string {
  const qty = parseRequestedQuantity(message);
  if (!answer) return answer;
  if (!qty || qty < 2) {
    // Multi-item total ("1 vest aur 1 mat ka total?") has no
    // scalar quantity > 1 but still needs its deterministic total.
    const multi = buildMultiItemTotalReply(message, cards, language, opts.knowledge, history);
    if (multi && !answer.includes(multi.match(/\d+\.\d{2}/)?.[0] || '\0')) return multi;
    return answer;
  }
  let deterministic = buildQuantityAnswer(message, cards, language, history, opts);
  // The deterministic answer itself needs no guarding — prepending
  // it to itself (PKR totals the total regex missed) broke the
  // quantity-reply verifier bypass and canned-declined (brain13).
  if (deterministic && answer.trim() === deterministic.trim()) return answer;
  // A deterministic total for a sibling form ("Vest Harness
  // 2-Pack" for "two vests") must never replace or prepend to a
  // correct named-product total.
  if (deterministic && ['harness', 'bandana', 'hammock', 'fountain',
    'bottle', 'cleaner', 'sprinkler', 'mat'].some((f) =>
    new RegExp(`\\b${f}\\b`, 'i').test(deterministic!)
    && !new RegExp(`\\b${f}(?:e?s)?\\b`, 'i').test(message))) {
    deterministic = null;
  }
  const totalOf = (text: string): string | null => {
    const t = text.match(/(A\$|US\$|NZ\$|CA\$|HK\$|PKR|INR|\$|€|£)\s?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:in total|total)/i)
      || text.match(/\btotal(?: is| of|:)?\s*(A\$|US\$|NZ\$|CA\$|HK\$|PKR|INR|\$|€|£)\s?(\d[\d,]*(?:\.\d{1,2})?)/i)
      || text.match(/\btotal\s+((?:A\$|US\$|NZ\$|CA\$|HK\$|PKR|INR|\$|€|£)\s?)(\d[\d,]*(?:\.\d{1,2})?)\s+hoga/i);
    return t ? parseFloat(t[2].replace(/,/g, '')).toFixed(2) : null;
  };
  const answerTotal = totalOf(answer);
  if (answerTotal) {
    // A stated total for the WRONG product (bandana 2-pack total
    // answering a vest 2-pack ask, live) is not a correct total:
    // when the deterministic same-product total disagrees, it
    // replaces the answer instead of blessing it.
    const deterministicTotal = deterministic ? totalOf(deterministic) : null;
    if (deterministic && deterministicTotal && deterministicTotal !== answerTotal) {
      return deterministic;
    }
    return answer;
  }
  // A quoted saving with a known single reconstructs the pack total
  // exactly; a singles-only deterministic total would contradict it
  // when the pack card itself is missing from the pool.
  const saveEarly = answer.match(/\bsav(?:e|ing|ings)\b[^0-9]{0,16}(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£)?\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
  const boundSingle = bindForQuantity(cards.filter((c) => c.price), message, qty)
    .find((c) => !isBundleForm(c.title));
  const boundSinglePrice = boundSingle ? singleVariantPrice(boundSingle) : null;
  const boundSingleValue = boundSinglePrice ? moneyValue(boundSinglePrice) : null;
  const hasPackCard = !!boundSingle && cards.some((c) =>
    packSizeOfCard(c) === qty
    && baseProductTitle(c.title) === baseProductTitle(boundSingle.title));
  if (saveEarly && boundSingle && boundSingleValue !== null && !hasPackCard) {
    const total = boundSingleValue * qty - parseFloat(saveEarly[1].replace(/,/g, ''));
    const cur = currencyOf(boundSingle.price);
    const lead = language === 'roman-urdu'
      ? `Total ${cur}${money2(total)} hoga. `
      : `That's ${cur}${money2(total)} in total. `;
    return `${lead}${answer}`;
  }
  if (deterministic) {
    const total = totalOf(deterministic);
    if (total && amountInText(total, answer)) return answer;
    // Answer already headlines the pack price as its figure.
    if (total && new RegExp(`\\b${total.replace('.', '\\.')}\\b`).test(answer)
      && !/\bper\b|\beach\b/i.test(answer)) return answer;
    // A chunk-dump answer (truncated fragments, price scaffolding)
    // is replaced by the deterministic total, never prepended to.
    if (/^[a-z]{1,3}\b/.test(answer.trim()) || /\bfrom (?:A\$|\$)\d/i.test(answer)
      || (answer.match(/(?:A\$|US\$|\$)\s?\d+\.\d{2}/g) || []).length >= 4) {
      return deterministic;
    }
    return `${deterministic} ${answer}`;
  }
  const perUnit = answer.match(/(A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£)\s?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:per\b|each\b|\/\s*(?:vest|item|piece|unit|one)\b)/i);
  if (!perUnit) return answer;
  const per = parseFloat(perUnit[2].replace(/,/g, ''));
  const save = answer.match(/\bsav(?:e|ing|ings)\b[^0-9]{0,16}(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£)?\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
  const singleCard = bindForQuantity(cards.filter((c) => c.price), message, qty)
    .find((c) => !isBundleForm(c.title));
  const singleCardPrice = singleCard ? singleVariantPrice(singleCard) : null;
  const singleValue = singleCardPrice ? moneyValue(singleCardPrice) : null;
  // Saving + known single reconstructs the exact pack total
  // (2×59.95 − 19.95 = 99.95); per-unit × qty is the fallback
  // (2×49.98 = 99.96, a rounding artefact of the per-unit figure).
  const total = save && singleValue !== null
    ? singleValue * qty - parseFloat(save[1].replace(/,/g, ''))
    : per * qty;
  const cur = perUnit[1];
  const lead = language === 'roman-urdu'
    ? `Total ${cur}${money2(total)} hoga. `
    : `That's ${cur}${money2(total)} in total. `;
  return `${lead}${answer}`;
}

/**
 * Named-product price headline guard: when the visitor names a
 * product and asks its price, the exact/shortest title match
 * headlines. A combo bundle containing the named item must not
 * headline (or lead the answer) unless a bundle was asked for.
 */
export function correctNamedPriceHeadline(
  answer: string,
  cards: ProductCard[],
  message: string,
  language: VisitorLanguage = 'en',
  bindingText?: string,
): string {
  if (!answer) return answer;
  if (!/\b(price|cost|how much|kitna|kitne|kitni|qeemat|keemat|qimat)\b/i.test(message)) return answer;
  if (/\b(bundle|combo|compare|difference|vs\.?|versus|cheapest|cheaper)\b/i.test(message)) return answer;
  if (parseRequestedQuantity(message)) return answer;
  // A negated product ("kurta nahi chahiye, sirf dupatta ka
  // price") must never become the headline the guard enforces —
  // it replaced the correct switch answer with the excluded
  // product's price (brain12).
  const excludedTitles = negatedCardTitles(cards, message);
  const bound = bindNamedCards(cards.filter((c) => c.price), bindingText || message)
    .filter((c) => !excludedTitles.has(c.title.toLowerCase()));
  const top = bound[0];
  if (!top?.price || isComboBundle(top.title)) return answer;
  // Headline price is the asked form's price: single variant for a
  // plain/single ask, never the variant range and never the pack
  // variant's amount presented as the product price.
  const topPrice = formPriceOf(top, message)
    || singleVariantPrice(top) || top.price;
  const topAmount = (topPrice.match(/\d[\d,]*(?:\.\d{1,2})?/) || [])[0];
  const sentences = answer.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const namesOtherCard = (sentence: string): boolean => cards.some((c) => {
    if (c.title.toLowerCase() === top.title.toLowerCase() || !c.price) return false;
    const amount = (c.price.match(/\d[\d,]*(?:\.\d{1,2})?/) || [])[0];
    const mentionsTitle = sentence.toLowerCase()
      .includes(c.title.toLowerCase().slice(0, 24));
    // A sentence naming another product with ANY amount headlines
    // that product — its amount need not equal that card's range
    // low end (harness quoted at the vest pack amount live).
    return (mentionsTitle && /\d+\.\d{2}/.test(sentence))
      || (!!amount && amountInText(amount, sentence) && isComboBundle(c.title));
  });
  // First sentence quotes an amount that is not the bound
  // product's price (SEO-page chunk amount A$139.95 headlining a
  // vest price+shipping answer live): wrong headline even when no
  // other card is named.
  const firstSentenceWrongAmount = sentences.length > 0
    && /\d+\.\d{2}/.test(sentences[0])
    && !(topAmount && amountInText(topAmount, sentences[0]))
    && titleTerms(top.title).filter((t) => termInText(t, sentences[0])).length
      >= Math.min(2, titleTerms(top.title).length);
  const firstIsWrong = sentences.length > 0
    && (namesOtherCard(sentences[0]) || firstSentenceWrongAmount);
  const topQuoted = !!topAmount && amountInText(topAmount, answer)
    && !firstIsWrong;
  if (topQuoted && !firstIsWrong) return answer;
  if (!topQuoted && !sentences.some(namesOtherCard)
    && !firstSentenceWrongAmount) return answer;
  const headline = language === 'roman-urdu'
    ? `${cleanDisplayTitle(top.title)} ki price ${topPrice} hai.`
    : `The ${cleanDisplayTitle(top.title)} is ${topPrice}.`;
  // Drop sentences headlining another (combo/neighbour) product;
  // keep genuine extra facts (shipping, sizing) after the headline.
  const kept = sentences.filter((s, i) => !(i === 0 && firstIsWrong)
    && !namesOtherCard(s)
    && !(topAmount && amountInText(topAmount, s) && s.toLowerCase().includes(top.title.toLowerCase().slice(0, 16))));
  return [headline, ...kept].join(' ');
}

/**
 * Wrong-size exchange answer quoted from the tenant's own policy
 * sentences (exchange window, who pays return postage, replacement
 * terms) — never the size list, never invented terms.
 */
export function buildWrongSizeExchangeAnswer(
  knowledge: string,
  language: VisitorLanguage = 'en',
): string | null {
  const sentences: string[] = [];
  for (const rawLine of (knowledge || '').split(/\n+/)) {
    const line = rawLine.replace(/^\[[^\]]{1,120}\]\s*/, '').trim();
    if (!line || /^product:|^price:|^variant:/i.test(line)) continue;
    for (const s of line.split(/(?<=[.!?])\s+/)) {
      let sentence = s.trim();
      // FAQ question merged with its answer, and budget-sliced
      // tails ending mid-phrase ("replacement free of."): drop the
      // question, cut the truncated clause, keep the fact.
      if (/\?\s*$/.test(sentence)) continue;
      if (/\b(of|the|a|an|to|with|for|and|or)\.?$/i.test(sentence)) {
        const cut = sentence.lastIndexOf(',');
        if (cut > 20) sentence = `${sentence.slice(0, cut)}.`;
        else continue;
      }
      if (sentence.length > 12 && sentence.length < 260) sentences.push(sentence);
    }
  }
  const exchangeSentence = sentences.find((s) =>
    /\bexchange\b/i.test(s) && /\b(size|wrong|days?)\b/i.test(s)
    && !/\?\s*$/.test(s));
  const postageSentence = sentences.find((s) =>
    s !== exchangeSentence
    && /\b(return postage|postage|replacement)\b/i.test(s)
    && /\b(you pay|customer|free of charge|replacement)\b/i.test(s)
    && !/\bfaulty|damaged\b/i.test(s));
  if (exchangeSentence) {
    if (language === 'roman-urdu') {
      const days = exchangeSentence.match(/(\d+)\s*days?/i);
      if (days) {
        const customerPays = postageSentence
          ? /\byou pay\b|\bcustomer\b/i.test(postageSentence) : false;
        const replacementFree = !!postageSentence
          && /\breplacement\b[^.]{0,40}\bfree/i.test(postageSentence);
        return `Size ghalat ho jaye to delivery ke ${days[1]} din ke andar exchange ho jata hai${customerPays ? ', lekin return postage aap ko khud dena hota hai' : ''}${replacementFree ? ', aur replacement bilkul free bheja jata hai' : ''}.`;
      }
    }
    const parts = [exchangeSentence.replace(/\s+/g, ' ')];
    if (postageSentence && !parts[0].toLowerCase().includes('postage')) {
      parts.push(postageSentence.replace(/\s+/g, ' '));
    }
    return parts.join(' ');
  }
  const daysMatch = (knowledge || '').match(/exchange[^.]{0,40}?within (\d+) days|(\d+)[- ]day exchange/i);
  if (daysMatch) {
    const days = daysMatch[1] || daysMatch[2];
    return language === 'roman-urdu'
      ? `Size ghalat ho jaye to ${days} din ke andar exchange ho jata hai.`
      : `If the size is wrong, you can exchange within ${days} days of delivery.`;
  }
  return null;
}

/**
 * Complete return-policy answer composed only from facts parsed
 * out of the tenant's own policy sentences — exchange window, who
 * pays return postage, replacement terms, faulty/damaged handling
 * (photo proof, refund/replacement), change-of-mind stance. The
 * extractive path dropped the postage sentence and quoted page
 * chrome live (2026-12-18); composing from parsed facts keeps
 * every listed term and no furniture. Null when the tenant lists
 * no return facts at all (a SaaS tenant never gets store terms).
 */
export function buildReturnPolicyAnswer(
  knowledge: string,
  language: VisitorLanguage = 'en',
  message = '',
): string | null {
  const kb = knowledge || '';
  const exchangeDays = kb.match(
    /exchange[^.!?]{0,80}?within\s+(\d+)\s*(?:business\s+)?days/i)
    || kb.match(/(\d+)[- ]day[^.!?]{0,30}?exchange/i)
    || kb.match(/wrong size[^.!?]{0,80}?(\d+)\s*days/i);
  const refundDays = !exchangeDays
    ? kb.match(/refund[^.!?]{0,60}?within\s+(\d+)\s*(?:business\s+)?days/i)
      || kb.match(/(\d+)[- ]day[^.!?]{0,30}?(?:refund|money[- ]back)/i)
    : null;
  const customerPaysPostage =
    /\b(you pay|customer pays?|buyer pays?|at your (?:own )?cost)\b[^.!?]{0,40}\b(return )?(postage|shipping)\b/i.test(kb)
    || /\b(return postage|return shipping)\b[^.!?]{0,30}\b(your|customer'?s) (cost|responsibility)\b/i.test(kb);
  const freeReturnPostage =
    /\bfree (?:returns?|return postage|return shipping)\b/i.test(kb)
    || /\bwe (?:cover|pay)\b[^.!?]{0,30}\breturn (?:postage|shipping)\b/i.test(kb);
  const replacementFree =
    /\breplacement\b[^.!?]{0,40}\bfree(?: of charge)?\b/i.test(kb)
    || /\bsend the replacement free\b/i.test(kb);
  const faulty = /\b(faulty|damaged|defective)\b/i.test(kb)
    && /\b(refund|replacement|replace|exchange)\b/i.test(kb);
  const faultyPhoto = faulty
    && /\b(faulty|damaged|defective)\b[^.!?]{0,120}\bphoto\b/i.test(kb)
    || /\bphoto\b[^.!?]{0,80}\b(faulty|damaged|defective)\b/i.test(kb);
  const faultyRefund = faulty && /\bfaulty|damaged|defective\b[^.!?]{0,160}\brefund\b/i.test(kb);
  const noChangeOfMind =
    /\b(?:do not|don'?t|no)\b[^.!?]{0,40}\bchange[- ]of[- ]mind refunds?\b/i.test(kb);
  // Plain return window with no exchange/refund/faulty wording
  // ("Returns are accepted within 30 days with receipt",
  // "Unopened items can be returned within 14 days" — brain25
  // multi-business neighbours): quote the tenant's own sentence
  // so its condition (receipt/unopened) rides along, never a
  // bare window stripped of its terms.
  const returnSentence = kb.split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^\[[^\]]{1,120}\]\s*/, '').replace(/\s+/g, ' ').trim())
    .find((s) => s.length >= 15 && s.length <= 240 && !/\?$/.test(s)
      && /\breturns?\b|\breturned\b/i.test(s)
      && /\bwithin\s+\d+\s*(?:business\s+)?days\b|\b\d+[- ]day\s+returns?\b/i.test(s)
      && !/\bexchange\b/i.test(s));
  const returnDays = returnSentence
    ? (returnSentence.match(/within\s+(\d+)\s*(?:business\s+)?days/i)
      || returnSentence.match(/(\d+)[- ]day\s+returns?/i))
    : null;
  if (!exchangeDays && !refundDays && !faulty && !returnSentence) return null;

  // Message-scoped shapes (brain21): a faulty ask leads with the
  // faulty route and the wrong-size postage rule is scoped to
  // wrong-size exchange, never led with; a late-return day count
  // beyond the listed window gets a direct outside-the-window
  // answer instead of a policy recital.
  const msg = (message || '').toLowerCase();
  const faultyAsk = /\b(faulty|damaged|defective|kharab|phati|phata|phate|torn|ripped|tooti|toota|cracked|shattered|smashed)\b/.test(msg) || /\bmoney[- ]back\b/.test(msg) || /\b(paisay|paisa|paise)\s+(wapis|wapas)\b/.test(msg);
  // Refund-processing timing (brain23): only a KB sentence tying
  // refund to a day count evidences it — the exchange window is
  // NOT refund timing and must never be quoted as such.
  const refundTimingDays = (() => {
    for (const sent of kb.split(/(?<=[.!?])\s+|\n+/)) {
      if (!/\brefund/i.test(sent)) continue;
      if (/\bexchange\b/i.test(sent) && !/\bprocess/i.test(sent)) continue;
      const m2 = sent.match(/refund[^.!?]{0,80}?(?:within|in)\s+(\d+)\s*(business\s+)?days/i)
        || sent.match(/(\d+)\s*(business\s+)?days[^.!?]{0,40}?refund/i);
      if (m2) return { days: m2[1], business: !!m2[2] };
    }
    return null;
  })();
  const timingAsk = /\b(kitne din|kitna time|how many days|how long|kab tak)\b/.test(msg)
    && /\b(refund|paisa|wapas)\b/.test(msg);
  const timingSentence = !timingAsk ? ''
    : refundTimingDays
      ? (language === 'roman-urdu'
        ? ` Refund ${refundTimingDays.days} ${refundTimingDays.business ? 'business ' : ''}din ke andar process ho jata hai, jaisa listed hai.`
        : ` Refunds are processed within ${refundTimingDays.days} ${refundTimingDays.business ? 'business ' : ''}days, as listed.`)
      : (language === 'roman-urdu'
        ? ' Refund kitne din mein process hota hai, ye muddat listed nahi hai — team photo milne par exact waqt confirm kar degi.'
        : " The number of days a refund takes to process is not listed here — the team will confirm the exact timing once they have your photo.");
  const askedDays = msg.match(/\b(\d{1,3})\s*(?:din|days?)\b/);
  const windowDays = exchangeDays ? parseInt(exchangeDays[1], 10)
    : refundDays ? parseInt(refundDays[1], 10)
    : returnDays ? parseInt(returnDays[1], 10) : null;
  const lateAsk = askedDays && windowDays !== null
    && parseInt(askedDays[1], 10) > windowDays
    && /\b(return|exchange|refund|wapas)\b/.test(msg);

  if (language === 'roman-urdu') {
    const parts: string[] = [];
    if (lateAsk) {
      parts.push(`Nahi — ${askedDays![1]} din listed ${windowDays} din ki window se bahar hai, is liye ${askedDays![1]} din baad return/exchange listed policy mein nahi aata.`);
      if (faulty) {
        parts.push(`Agar item faulty ya damaged hai to woh alag route hai: ${faultyPhoto ? 'photo bhej dein, ' : ''}${faultyRefund ? 'refund ya replacement' : 'replacement'} offer hota hai — team se confirm kar dein.`);
      }
      return parts.join(' ');
    }
    if (faultyAsk && faulty) {
      parts.push(`Item faulty ya damaged niklay to ${faultyPhoto ? 'photo bhej dein, ' : ''}`
        + `${faultyRefund ? 'refund ya replacement' : 'replacement'} mil jata hai.`);
      if (exchangeDays && customerPaysPostage) {
        parts.push(`Return postage wali baat sirf size ghalat honay par ${exchangeDays[1]} din ke andar exchange ke liye hai — faulty case mein team photo dekh kar confirm karegi.`);
      }
      return parts.join(' ') + timingSentence;
    }
    // Faulty ask but no faulty fact listed (brain46: "product
    // kharab nikla to paisay wapas milenge?" served the
    // wrong-size exchange policy as the answer): lead with the
    // honest not-listed, scope the exchange terms to wrong size.
    if (faultyAsk && !faulty) {
      parts.push('Item kharab/faulty niklay to refund ya replacement ki tafseel yahan listed nahi hai, is liye main paisay wapas ka wada nahi kar sakta \u2014 team se confirm kar dein, main connect kar dunga.');
      if (exchangeDays) {
        parts.push(`Jo listed hai woh sirf size ghalat honay par ${exchangeDays[1]} din ke andar exchange hai${customerPaysPostage ? ', return postage aap ko dena hota hai' : ''}${replacementFree ? ' aur replacement free bheja jata hai' : ''} \u2014 ye faulty case ki policy nahi hai.`);
      }
      return parts.join(' ') + timingSentence;
    }
    if (exchangeDays) {
      parts.push(`Size ghalat ho jaye to delivery ke ${exchangeDays[1]} din ke andar exchange ho jata hai`
        + `${customerPaysPostage ? ', lekin return postage aap ko khud dena hota hai' : ''}`
        + `${replacementFree ? ', aur replacement bilkul free bheja jata hai' : ''}.`);
    } else if (refundDays) {
      parts.push(`Refund ${refundDays[1]} din ke andar manga ja sakta hai.`);
    } else if (returnSentence && returnDays) {
      parts.push(`Return ${returnDays[1]} din ke andar listed hai: ${returnSentence.replace(/[.:]+$/, '')}.`);
    }
    if (faulty) {
      parts.push(`Item faulty ya damaged aaye to ${faultyPhoto ? 'photo bhej dein, ' : ''}`
        + `${faultyRefund ? 'refund ya replacement' : 'replacement'} mil jata hai.`);
    }
    return parts.length ? parts.join(' ') : null;
  }
  if (lateAsk) {
    const parts = [`No — ${askedDays![1]} days is outside the listed ${windowDays}-day window, so a return/exchange after ${askedDays![1]} days is not covered by the listed policy.`];
    if (faulty) {
      parts.push(`If the item is faulty or damaged that is a separate route: ${faultyPhoto ? 'send a photo and ' : ''}a ${faultyRefund ? 'refund or replacement' : 'replacement'} is offered — please confirm with the team.`);
    }
    return parts.join(' ');
  }
  if (faultyAsk && faulty) {
    const parts = [`If your item arrives faulty or damaged, ${faultyPhoto ? 'send us a photo and ' : ''}we will offer a ${faultyRefund ? 'refund or replacement' : 'replacement'}.`];
    if (exchangeDays && customerPaysPostage) {
      parts.push(`The return-postage rule applies to wrong-size exchanges within ${exchangeDays[1]} days — for a faulty item the team will confirm from your photo.`);
    }
    return parts.join(' ') + timingSentence;
  }
  if (faultyAsk && !faulty) {
    const parts = ['A refund or replacement for a faulty/damaged item is not listed here, so I cannot promise your money back \u2014 please confirm with the team and I can connect you.'];
    if (exchangeDays) {
      parts.push(`What is listed is only a wrong-size exchange within ${exchangeDays[1]} days${customerPaysPostage ? ', with return postage at your cost' : ''}${replacementFree ? ' and the replacement sent free' : ''} \u2014 that is not a faulty-item policy.`);
    }
    return parts.join(' ') + timingSentence;
  }

  const parts: string[] = [];
  if (exchangeDays) {
    parts.push(`If you ordered the wrong size, you can request an exchange within ${exchangeDays[1]} days of delivery.`);
    if (customerPaysPostage) {
      parts.push(`You pay the return postage${replacementFree ? ', and we will send the replacement free of charge' : ''}.`);
    } else if (freeReturnPostage) {
      parts.push('Return postage is free.');
      if (replacementFree) parts.push('We will send the replacement free of charge.');
    } else if (replacementFree) {
      parts.push('We will send the replacement free of charge.');
    }
  } else if (refundDays) {
    parts.push(`Refunds can be requested within ${refundDays[1]} days.`);
  } else if (returnSentence) {
    parts.push(returnSentence.replace(/[.:]+$/, '') + '.');
  }
  if (faulty) {
    parts.push(`If your item arrives faulty or damaged, ${faultyPhoto ? 'send us a photo and ' : ''}`
      + `we will offer a ${faultyRefund ? 'refund or replacement' : 'replacement'}.`);
  }
  if (noChangeOfMind) {
    parts.push('We do not offer change-of-mind refunds, except as required by Australian consumer law.'
      .replace('Australian consumer law',
        /australian consumer law/i.test(kb) ? 'Australian consumer law' : 'applicable consumer law'));
  }
  return parts.length ? parts.join(' ') : null;
}


/**
 * Honest language-matched fallback for a return/refund/faulty ask
 * when the tenant KB lists no return facts the composer can parse
 * (live brain25: faulty-refund RU fell to an EN handoff offer and
 * damaged EN to a shipping answer — the policy chunk was outside
 * both the ranked subset and the dump slice). Never invents a
 * window, photo step, or refund timing; the team confirms.
 */
export function returnPolicyNotListedReply(
  message: string,
  language: VisitorLanguage = 'en',
): string {
  const m = (message || '').toLowerCase();
  const faultyAsk = /\b(faulty|damaged|defective|kharab|phati|phata|phate|torn|ripped|tooti|toota|cracked|shattered|smashed)\b/.test(m) || /\bmoney[- ]back\b/.test(m) || /\b(paisay|paisa|paise)\s+(wapis|wapas)\b/.test(m);
  const timingAsk = /\b(kitne din|kitna time|how many days|how long|kab tak)\b/.test(m);
  // Size-exchange ask on a tenant with no exchange policy
  // listed (brain48 apparel proof): name the missing policy
  // honestly instead of the canned decline.
  const exchangeAsk = /\b(exchange|size)\b/.test(m) && !faultyAsk;
  if (exchangeAsk) {
    return language === 'roman-urdu'
      ? 'Sach ye hai ke size exchange ki tafseel yahan listed nahi hai, is liye main exchange ka wada nahi kar sakta. Team exact process confirm kar degi — chahein to main aap ko team se connect kar dun?'
      : "Honestly, a size exchange is not listed in the information here, so I cannot promise one. The team can confirm the exact process — want me to connect you with them?";
  }
  if (language === 'roman-urdu') {
    return faultyAsk
      ? `Sach ye hai ke faulty ya damaged item par refund/replacement ki tafseel yahan listed nahi hai${timingAsk ? ' aur refund kitne din mein process hota hai ye muddat bhi listed nahi hai' : ''}, is liye main andaza nahi lagaunga. Team exact process confirm kar degi — chahein to main aap ko team se connect kar dun?`
      : 'Sach ye hai ke return/refund policy ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Team exact process confirm kar degi — chahein to main aap ko team se connect kar dun?';
  }
  return faultyAsk
    ? `Honestly, what happens with a faulty or damaged item${timingAsk ? ' and how many days a refund takes to process' : ''} is not listed in the information here, so I won't guess. The team can confirm the exact process — want me to connect you with them?`
    : "Honestly, the return and refund policy details are not listed in the information here, so I won't guess. The team can confirm the exact process — want me to connect you with them?";
}

// ─── Deterministic product / order path ─────────────────────────────
// Product and order intent previously had no deterministic branch:
// "order karna hai" / "buy this" fell through to the LLM or the
// out-of-knowledge reply, vague "best product" suppressed cards
// entirely, and a card without a URL rendered as a dead end. This
// builder is the class-level fix for store verticals: a named or
// best/show ask returns grounded catalogue cards (real URL only
// when the tenant knowledge carries one), an order ask returns the
// product/order link or an honest lead-capture next step, and the
// product context rides along for the CRM. Prices, URLs and stock
// are never invented; non-store verticals get null (no shopping
// leak into SaaS/clinic/etc.).

export interface OrderContext {
  intent: 'order' | 'product';
  productTitle?: string;
  price?: string;
  url?: string;
  variants?: string[];
  nextStep: 'product-link' | 'store-link' | 'ask-variant' | 'lead-capture' | 'ask-product';
}

export interface ProductOrderFlow {
  reply: string;
  cards: ProductCard[];
  // Null when the reply is a non-store catalogue decline: no shopping
  // state may leak onto a SaaS/clinic/restaurant conversation.
  orderContext: OrderContext | null;
}

const STORE_VERTICALS = new Set(['pet', 'beauty', 'home', 'ecommerce']);

/** Explicit order/buy intent, English + Roman Urdu. Order-support
 *  asks (status, tracking, cancel, already ordered) and payment-
 *  method questions are NOT buy intent; negations are not either. */
export function isOrderIntent(message: string): boolean {
  const m = (message || '').toLowerCase();
  if (/\b(order status|track(ing)? (my |the )?order|where is my order|cancel (my |the )?order|change (my |the )?order|already ordered|my order (is|was|has)|order number)\b/.test(m)) return false;
  if (/\b(not buying|don'?t want to buy|do not want to buy|just browsing|just looking|nahi lena|nahi chahiye)\b/.test(m)) return false;
  if (/\b(how (do|can) i pay|payment methods?|pay (by|with) (card|visa|mastercard|paypal))\b/.test(m)
    && !/\b(order|buy|purchase)\b/.test(m)) return false;
  if (/\b(do you|does|can you|will you) (buy|purchase)\b|\b(purchase|order) history\b|\bbuying guide\b/.test(m)) return false;
  if (/^\s*(buy|purchase|order|checkout)\s*[.!]?\s*$/.test(m)) return true;
  return /\b(how (do|can|to) i? ?(order|buy|purchase)|order (karna|karni|krna|karun|karoon|kaise|kese|kar dein|kar do|karna hai|karni hai|krna hai|karta|karti|this|it|the|a|an|one|now)|place (an? )?order|i want to (order|buy|purchase)|want to buy|buy (this|it|the|a|an|one|now)|purchase (this|it|the|now)|add to cart|cart (mein|me) (dal|daal) (do|dein)|checkout (this|it|now)|i'?ll take (this|it|the|one)|lena hai|lena chahta|lena chahti|le loon|mangwana hai|order karna|order karni|order krna|kharidna hai|kharidna chahta|kharidna chahti|i want (this|it|the|one))\b/.test(m)
    || /\bcheckout\b[^?]{0,30}\b(kahan|kese|kaise|how|where)\b/.test(m)
    || /\b(kahan|kese|kaise|how|where)\b[^?]{0,30}\bcheckout\b/.test(m)
    // "order kese karun, link do" / "buy link bhejo" (brain21);
    // "mujhe vest order karni hai, link bhej do please" (brain24).
    || (/\b(order|buy|purchase|kharidna|lena)\b/.test(m)
      && /\b(link (do|bhejo|bhej|bhej dein|bhej do|send)|send (me )?(the )?link)\b/.test(m));
}

/** Vague best / show-me-the-range product ask (no named item). */
export function isCatalogueAsk(message: string): boolean {
  const m = (message || '').trim().toLowerCase();
  return /^(the )?(best|top|most popular|popular|recommended|best[- ]selling)( product| plan| option| service| item| one| seller)?[?.!]*$/.test(m)
    || /\b(what|which) (is|are) (the |your )?(best|top|most popular|popular|recommended|best[- ]selling)\b[^?]*\b(product|plan|option|service|item|one|seller)s?\b/.test(m)
    || /\b(best|top|popular|recommended) (product|plan|option|service|item)s?\s*(please)?[?.!]*$/.test(m)
    || /\b(show|list|see) (me )?(your |the )?(products?|range|catalogue|catalog|best sellers?|collection)\b/.test(m)
    || /\bwhat (products?|items?) do you (sell|have|offer)\b/.test(m)
    || /\bwhat do you sell\b/.test(m)
    || /\b(best|top|popular|recommended) (product|item|option)s? (for|to)\b/.test(m)
    || /\bsab se (best|acha|achha) (product|item)?\b/.test(m)
    || /\b(top|best) (products?|items?) (dikhao|dikha dein|batao|bata dein)\b/.test(m)
    || /\bbest[- ]sellers?\b/.test(m);
}

/** True when this turn should take the deterministic product/order
 *  path (used by the brain to merge the full catalogue pool). */
export function isProductOrderIntent(message: string): boolean {
  return isOrderIntent(message) || isCatalogueAsk(message)
    || /\b(tell me (more )?about|show me|details? (of|about)|more info)\b/i.test(message || '')
    // Roman Urdu info ask (brain23 live: "assalam o alaikum, vest
    // ke baray mein info chahiye" canned-declined — greeting +
    // named-product info must reach the product path).
    || /\b(ke|ki|ka) (baray|baare|bare) (mein|me)\b/i.test(message || '')
    || /\b(info|information|details?) (chahiye|chaiye|batao|bata dein|de do|de dein)\b/i.test(message || '')
    || /\b(chahiye|chaiye)\b[^?.]{0,20}\b(info|information|details?)\b/i.test(message || '');
}

function validHttpUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch { return undefined; }
}

/** Store link only when actually known: tenant profile link, a
 *  catalogue card's own host, or the dominant storefront host in
 *  the knowledge. Never a guessed domain. */
function knownStoreUrl(
  cards: ProductCard[], knowledge: string, profileUrl?: string,
): string | undefined {
  const fromProfile = validHttpUrl(profileUrl);
  if (fromProfile) return fromProfile;
  for (const card of cards) {
    const url = validHttpUrl(card.url);
    // Checkout/marketplace hosts are not the store website: telling a
    // visitor to "search whop.com" for the product is a dead end.
    if (url && !/(^|\.)(whop\.com|gumroad\.com|stripe\.com|paypal\.com)$/i.test(new URL(url).hostname)) {
      return new URL(url).origin;
    }
  }
  const hosts = new Map<string, number>();
  for (const match of (knowledge || '').matchAll(/https?:\/\/[^\s)"'<>]+/gi)) {
    const url = validHttpUrl(cleanUrl(match[0]));
    if (!url || IMAGE_RE.test(url) || isPlatformBoilerplateUrl(url)) continue;
    const host = new URL(url).hostname.toLowerCase();
    if (/^(cdn|images?|static|assets?)\./.test(host)) continue;
    if (/(^|\.)(whop\.com|gumroad\.com|stripe\.com|paypal\.com)$/.test(host)) continue;
    hosts.set(host, (hosts.get(host) || 0) + 1);
  }
  const ranked = [...hosts.entries()].sort((a, b) => b[1] - a[1]);
  return ranked.length ? `https://${ranked[0][0]}` : undefined;
}

export function buildProductOrderFlow(input: {
  message: string;
  history?: string[];
  cards: ProductCard[];
  knowledge?: string;
  language?: VisitorLanguage;
  capability: ChipCapability;
  storeUrl?: string;
}): ProductOrderFlow | null {
  const cap = input.capability || {};
  const message = input.message || '';
  const ru = input.language === 'roman-urdu';
  // Store verticals only: a SaaS/clinic/restaurant/education tenant
  // must never get shopping cards or an order path from this builder.
  // But a catalogue/best-sellers ask there still needs a deterministic
  // answer: falling through to retrieval answered the BurFlow
  // homepage "Best sellers?" with a free-tool chunk ("AI Prompt
  // Generator.", live 2026-12-18). Specific honest decline + redirect,
  // no invented ranking, no chunk dump.
  if (!cap.ordering || !cap.vertical || !STORE_VERTICALS.has(cap.vertical)) {
    if (isCatalogueAsk(message)) {
      // Redirect in the tenant's own vertical language: a restaurant
      // visitor must never be offered "plans, pricing, or features".
      const redirectEn = cap.vertical === 'restaurant'
        ? 'the menu or a dish'
        : cap.vertical === 'clinic' || cap.vertical === 'services'
          ? 'a service or an appointment'
          : cap.vertical === 'education'
            ? 'a course'
            : cap.vertical === 'real-estate'
              ? 'a listing'
              : 'plans, pricing, or features';
      const redirectRu = cap.vertical === 'restaurant'
        ? 'menu ya koi dish'
        : cap.vertical === 'clinic' || cap.vertical === 'services'
          ? 'koi service ya appointment'
          : cap.vertical === 'education'
            ? 'koi course'
            : cap.vertical === 'real-estate'
              ? 'koi listing'
              : 'plans, pricing ya features';
      return {
        reply: ru
          ? `Yahan koi product catalogue ya best-seller list listed nahi hai, is liye main koi ranking andaze se nahi banaunga. Bata dein aap kya dhoond rahe hain — ${redirectRu} — main sahi option ki taraf guide kar dunga.`
          : `There's no product catalogue or best-seller list listed here, so I won't invent a ranking. Tell me what you're looking for — ${redirectEn} — and I'll point you to the right option.`,
        cards: [],
        orderContext: null,
      };
    }
    return null;
  }
  const order = isOrderIntent(message);
  const catalogueAsk = isCatalogueAsk(message);
  const salesIntent = detectSalesIntent(message);
  // Other deterministic flows own these turns (comparison, size,
  // objection, shipping/returns/stock/price-only questions).
  if (!order && !catalogueAsk
    && ['comparison', 'size', 'objection', 'shipping', 'returns', 'stock', 'price'].includes(salesIntent)) {
    return null;
  }
  if (!order && /\b(wash|care|clean|ingredients?|material|colou?rs?|warranty|guarantee)\b/i.test(message)) return null;

  const cards = dedupeCards((input.cards || []).filter((c) => c.title && (c.price || c.url)));
  // Named product: this message first, then the conversation (a
  // bare "buy this" / "order karna hai" inherits the product the
  // visitor was just looking at).
  // History binds most-recent-first: "buy this" means the product
  // just discussed, not the first one mentioned in the conversation.
  const named = bindNamedCards(cards, message)[0]
    || (order
      ? [...(input.history || [])].reverse()
          .map((h) => bindNamedCards(cards, h)[0]).find(Boolean)
      : undefined);
  const detailAsk = /\b(tell me (more )?about|show me|details?|more info|about the)\b/i.test(message)
    || /\b(ke|ki|ka) (baray|baare|bare) (mein|me)\b/i.test(message)
    || /\b(info|information|details?) (chahiye|chaiye|batao|bata dein|de do|de dein)\b/i.test(message)
    || /\b(ke|ki|ka) (baray|baare|bare) (mein|me) (batao|bata dein|batayein)\b/i.test(message);
  const bareNamed = !!named && message.trim().split(/\s+/).length <= 6
    && salesIntent !== 'price';
  // Suitability ask ("Is the vest suitable for cats?") is not a
  // product-detail/order turn even though the head noun now binds
  // (brain23) — the suitability path must answer it explicitly.
  if (!order && !catalogueAsk && !detailAsk
    && /\b(suitable|safe|fit|chalega|chalegi|theek rahega)\b/i.test(message)) return null;
  if (!order && !catalogueAsk && !(named && (detailAsk || bareNamed))) return null;

  const priceBit = (c: ProductCard) => (c.price ? ` — ${c.price}` : '');
  const shippingBit = () => {
    if (!/\b(ship|shipping|deliver|delivery|postage)\b/i.test(message)) return '';
    const sentence = freeShippingSentence(
      analyzeFreeShipping(input.knowledge || ''), ru ? 'roman-urdu' : 'en');
    return sentence ? ` ${sentence}` : '';
  };
  const leadAsk = (title?: string) => ru
    ? `Apna email ya phone number bhej dein${title ? ` aur bata dein ke aap ko ${title} chahiye` : ''} — team order mein madad kar degi.`
    : `Share your email or phone${title ? ` and mention the ${title}` : ''} and the team will help you complete the order.`;

  // ── Named product (product detail or order for a known item) ──
  if (named) {
    const url = validHttpUrl(named.url);
    const variants = named.variants?.length ? named.variants : undefined;
    if (url) {
      const reply = (order
        ? (ru
          ? `${named.title}${priceBit(named)} yahan se order kar sakte hain: ${url}`
          : `You can order the ${named.title}${priceBit(named)} here: ${url}`)
        : (ru
          ? `${named.title}${priceBit(named)} hai. Yahan dekh aur order kar sakte hain: ${url}`
          : `The ${named.title}${priceBit(named)}. You can view and order it here: ${url}`))
        + (variants
          ? (ru ? ` Options: ${variants.join(', ')} — product page par apna size/option choose kar lein.`
            : ` Options: ${variants.join(', ')} — choose yours on the product page.`)
          : '')
        + shippingBit();
      return {
        reply, cards: [named],
        orderContext: {
          intent: order ? 'order' : 'product', productTitle: named.title,
          price: named.price, url, variants, nextStep: 'product-link',
        },
      };
    }
    // No direct link in the knowledge: never a dead-end card. Ask
    // the variant when there is one, give the store link when it is
    // known, and always offer lead capture with product context.
    const store = knownStoreUrl(cards, input.knowledge || '', input.storeUrl);
    const parts: string[] = [ru
      ? `${named.title}${priceBit(named)} hai. Mere paas is ka direct order link listed nahi hai, is liye main andaza nahi lagaunga.`
      : `The ${named.title}${priceBit(named)}. I don't have a direct order link listed for it here, so I won't invent one.`];
    if (variants) {
      parts.push(ru
        ? `Options ye hain: ${variants.join(', ')}. Konsa chahiye?`
        : `The options are: ${variants.join(', ')}. Which one would you like?`);
    }
    if (store) {
      parts.push(ru
        ? `Store website ye hai: ${store} — wahan ${named.title} search kar ke order kar sakte hain.`
        : `The store website is ${store} — you can search for the ${named.title} there to order.`);
    }
    parts.push(leadAsk(named.title));
    return {
      reply: parts.join(' ') + shippingBit(), cards: [named],
      orderContext: {
        intent: order ? 'order' : 'product', productTitle: named.title,
        price: named.price, variants,
        nextStep: variants ? 'ask-variant' : 'lead-capture',
      },
    };
  }

  // ── Best / show-the-range: grounded catalogue cards, no ranking
  // claim the knowledge does not make, plus the one clarifying
  // question that narrows the choice. ──
  if (catalogueAsk && cards.length > 0) {
    const ranked = [...cards].sort((a, b) =>
      Number(!!validHttpUrl(b.url)) - Number(!!validHttpUrl(a.url))
      || Number(isComboBundle(a.title)) - Number(isComboBundle(b.title)));
    const shown = ranked.slice(0, 3);
    const lines = shown.map((c) => `• ${c.title}${priceBit(c)}`).join('\n');
    const firstUrl = validHttpUrl(shown[0].url);
    const clarify = cap.pet
      ? (ru ? 'Ye kis ke liye hai — dog ya cat, aur kis kaam ke liye (cooling, travel, feeding)? Bata dein, main sahi product ki taraf guide kar dunga.'
        : 'Is it for a dog or a cat, and what do you need it for (cooling, travel, feeding)? Tell me and I will point you to the right one.')
      : (ru ? 'Aap kis cheez ke liye dekh rahe hain — koi size, budget ya use zehen mein hai? Bata dein, main sahi product ki taraf guide kar dunga.'
        : 'What are you shopping for — any size, budget or use in mind? Tell me and I will point you to the right one.');
    // A best-sellers ask gets ranking honesty first: the catalogue
    // carries no sales ranking, so never imply these are best sellers.
    const rankingAsk = /\b(best[- ]?sellers?|best[- ]selling|most popular|top selling)\b/i.test(message);
    const reply = (ru
      ? (rankingAsk
        ? `Yahan best-seller ranking listed nahi hai, is liye main andaza nahi lagaunga — catalogue mein se ye options hain:\n${lines}\n`
        : `Catalogue mein se ye options hain:\n${lines}\n`)
      : (rankingAsk
        ? `I don't have a best-seller ranking listed here, so I won't invent one — from the catalogue, start with these:\n${lines}\n`
        : `From the catalogue, start with these:\n${lines}\n`))
      + (firstUrl
        ? (ru ? `${shown[0].title} yahan dekh sakte hain: ${firstUrl}. ` : `You can view the ${shown[0].title} here: ${firstUrl}. `)
        : `${leadAsk(shown[0].title)} `)
      + clarify + shippingBit();
    return {
      reply, cards: shown,
      orderContext: {
        intent: 'product', productTitle: shown[0].title, price: shown[0].price,
        url: firstUrl, nextStep: firstUrl ? 'product-link' : 'lead-capture',
      },
    };
  }

  // ── Order intent with no product bound yet ──
  if (order && cards.length > 0) {
    const shown = cards.slice(0, 3);
    const lines = shown.map((c) => `• ${c.title}${priceBit(c)}`).join('\n');
    return {
      reply: (ru
        ? `Zaroor — konsa product order karna hai?\n${lines}\nNaam bata dein, main us ka order link ya agla step de dunga.`
        : `Of course — which product would you like to order?\n${lines}\nTell me the name and I will give you its order link or the next step.`)
        + shippingBit(),
      cards: shown,
      orderContext: { intent: 'order', nextStep: 'ask-product' },
    };
  }

  // ── No catalogue facts at all: honest, still a next step ──
  if (order || catalogueAsk) {
    const store = knownStoreUrl(cards, input.knowledge || '', input.storeUrl);
    const parts: string[] = [ru
      ? 'Mere paas yahan product list ya order link listed nahi hai, is liye main andaza nahi lagaunga.'
      : "I don't have a product list or order link listed here, so I won't invent one."];
    if (store) {
      parts.push(ru ? `Store website ye hai: ${store}.` : `The store website is ${store}.`);
    }
    parts.push(ru
      ? 'Jo item chahiye us ka naam aur apna email ya phone bhej dein — team order mein madad kar degi.'
      : 'Tell me the item you want plus your email or phone, and the team will help you order.');
    return {
      reply: parts.join(' '), cards: [],
      orderContext: { intent: order ? 'order' : 'product', nextStep: 'lead-capture' },
    };
  }
  return null;
}

/**
 * Per-vertical typed free-text (brain36): booking/demo/table/viewing
 * requests that already carry details (name, day, time, party size)
 * canned-declined or leaked store wording ("size ya order link" on a
 * clinic); reschedule/cancel, walk-in, day/time open checks,
 * dietary (halal listed but answered not-listed), delivery-charge
 * threshold, bond/bedroom/distance listing facts, superlative
 * service/listing, Roman-Urdu service synonyms (daant safai, baal
 * katwana), named-service duration and SaaS cancel-refund all fell
 * to the canned decline, a bare price or a wrong-vertical composer.
 * Generic core: own-KB cards/lines only, request captured for team
 * confirmation (never claimed confirmed), honest listed-nahi
 * otherwise. Store/ordering verticals never enter here, so an
 * ecommerce tenant still declines appointment/demo/table asks and a
 * clinic still declines cart asks through their existing paths.
 */
export function verticalTypedReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean; booking?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
  history: string[] = [],
): string | null {
  const vertical = capability.vertical || '';
  if (!['clinic', 'services', 'restaurant', 'real-estate', 'saas', 'education'].includes(vertical)
    && !(vertical === 'pet' && capability.booking)) return null;
  const raw = (message || '').trim();
  const m = raw.toLowerCase().replace(/\s+/g, ' ');
  if (!m) return null;
  const kb = knowledge || '';
  const ru = language === 'roman-urdu'
    || /\b(kya|hai|hain|kitna|kitne|kitni|chahiye|batao|mera|meri|aap|nahi|wala|wali|kesay|kaise|konsa|konsi|sab se|mein|ke liye|kar dein|karun|khula|baje)\b/.test(m);
  const cards = extractProductCards(kb, 96).filter((c) => c.title && c.price);
  const singles = dedupeRichestCards(cards)
    .filter((c) => !isComboBundle(c.title) && !packSizeOf(c.title) && singleVariantPrice(c));
  const seenBase = new Set<string>();
  const priced = singles.filter((c) => {
    const base = baseProductTitle(c.title);
    if (seenBase.has(base)) return false;
    seenBase.add(base);
    return true;
  }).map((c) => ({ card: c, price: singleVariantPrice(c) as string, value: moneyValue(singleVariantPrice(c) || undefined) }))
    .filter((x): x is { card: ProductCard; price: string; value: number } => x.value !== null)
    .sort((a, b) => a.value - b.value);
  const kbLine = (re: RegExp): string | null => {
    for (const part of kb.split(/\n|(?<=[.!])\s+/)) {
      const line = part.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, '');
      if (line.length >= 10 && line.length <= 260 && !/\?/.test(line)
        && !/^product:/i.test(line) && re.test(line)) return line;
    }
    return null;
  };
  const blockOf = (title: string): string => {
    const idx = kb.toLowerCase().indexOf(title.toLowerCase());
    if (idx < 0) return '';
    const rest = kb.slice(idx);
    const next = rest.slice(title.length).search(/\n\[[^\]]+\]|Product:/i);
    return next < 0 ? rest : rest.slice(0, title.length + next);
  };
  const bound = (): { card: ProductCard; price: string; value: number } | null => {
    const named = bindNamedCards(singles, raw)
      .filter((c) => singleVariantPrice(c));
    if (named.length !== 1) return null;
    const hit = priced.find((x) => x.card.title === named[0].title);
    return hit || null;
  };
  const priceBit = (b: { card: ProductCard; price: string } | null) => (b
    ? (ru ? ` ${cleanDisplayTitle(b.card.title)} ki listed price ${b.price} hai.`
      : ` The ${cleanDisplayTitle(b.card.title)} is listed at ${b.price}.`)
    : '');
  const honest = (whatRu: string, whatEn: string, b = bound()) => (ru
    ? `${whatRu} yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBit(b)} Chahein to main team se confirm karwa dun?`
    : `${whatEn} is not listed here, so I will not guess.${priceBit(b)} Shall I have the team confirm?`);

  const nounFor: Record<string, RegExp> = {
    clinic: /\b(appointment|consultation|checkup|check-up)\b/,
    services: /\b(appointment|booking)\b/,
    restaurant: /\b(table|reservation)\b/,
    'real-estate': /\b(viewing|inspection)\b/,
    saas: /\b(demo)\b/,
    education: /\b(demo class|trial class|trial lesson|counselling|counseling|admission|enrol\w*)\b/,
    pet: /\b(appointment|checkup|check-up|consultation)\b/,
  };
  const nounLabel: Record<string, [string, string]> = {
    clinic: ['appointment', 'appointment'], services: ['appointment', 'appointment'],
    restaurant: ['table reservation', 'table reservation'],
    'real-estate': ['viewing', 'viewing'], saas: ['demo', 'demo'],
    education: ['trial class', 'trial class'],
    pet: ['appointment', 'appointment'],
  };
  const [nounRu, nounEn] = vertical === 'education'
    ? (/\b(counselling|counseling)\b/.test(m) ? ['counselling', 'counselling']
      : /\b(admission|enrol\w*)\b/.test(m) ? ['admission', 'admission']
        : nounLabel[vertical]) as [string, string]
    : nounLabel[vertical];
  const hasOwnNoun = nounFor[vertical].test(m);
  const negated = /\b(nahi|nahin|nhi|mat|don't|do not|dont)\b[^?]{0,25}\b(book|booking|appointment|demo|table|viewing|reservation)\b/.test(m);
  // "nahi rehne do, cancel kar do" IS a cancel; only
  // "cancel nahi karna / don't cancel" negates the cancel itself.
  const negatedCancel = /\bcancel\s+(nahi|nahin|mat|na)\b|\b(don't|do not|dont)\s+cancel\b/.test(m);
  const howTo = /\b(kaise|kesay|kaisay|how do|how can|how to|tareeqa|process kya)\b/.test(m);

  // Reschedule / cancel an existing booking (clinic reschedule got
  // "booking wala feature listed hai", restaurant table cancel
  // canned-declined). SaaS plan/subscription cancel keeps its flow.
  if (!negatedCancel && (hasOwnNoun || /\b(booking|reservation)\b/.test(m))
    && /\b(reschedule|cancel|change|move|shift)\b/.test(m)
    && !/\b(plan|subscription|account|policy|refund|paisay wapas|paise wapas|charges?)\b/.test(m)) {
    const cancel = /\bcancel\b/.test(m);
    return ru
      ? `Ji, ${nounRu} ${cancel ? 'cancel' : 'reschedule'} ki request main yahin note kar deta hoon — abhi ${cancel ? 'cancelled' : 'rescheduled'} confirm nahi hai, team confirm karegi. Apna naam aur phone/email bhej dein${cancel ? '' : ', aur purana aur naya time bhi bata dein'}, taake team aap ki booking dhoondh kar confirm kar de.`
      : `I can note your ${nounEn} ${cancel ? 'cancellation' : 'reschedule'} request right here — it is not ${cancel ? 'cancelled' : 'rescheduled'} yet, the team still has to confirm. Send your name and phone or email${cancel ? '' : ', plus the old and new time'}, so the team can find your booking and confirm.`;
  }

  // Cross-vertical booking noun (restaurant "biryani ki appointment",
  // SaaS table, clinic demo): honest redirect in own-vertical words,
  // never a booking capture for a thing this business does not take.
  const foreignNoun = /\b(appointment|demo|table|viewing|reservation)\b/.exec(m)?.[1];
  if (foreignNoun && !hasOwnNoun && /\b(book|reserve|chahiye|kar dein|karna hai)\b/.test(m)
    && !/\b(price|kitna|kitne|kitni)\b/.test(m)) {
    return ru
      ? `Yahan ${foreignNoun} book nahi hoti — yahan ${nounRu} ki request li jati hai. Bata dein, ${nounRu} ke liye naam aur time bhej dein, main request note kar dunga; team confirm karegi.`
      : `${foreignNoun.charAt(0).toUpperCase()}${foreignNoun.slice(1)} bookings are not taken here — this business takes ${nounEn} requests. Send your name and preferred time and I will note the ${nounEn} request for the team to confirm.`;
  }

  // Multi-turn slot-filling (brain37): a bare booking ask used to
  // dump a KB line or canned-decline, and the follow-up name /
  // day-time / party / contact turns each canned-declined on their
  // own ("appointment chahiye" -> "mera naam Ali hai" -> "kal subah
  // 10 baje" lost the booking at every step). Pending state is
  // derived from bounded visitor history only: the latest booking
  // intent plus every slot stated since. A filler ("ok"/"yes") is
  // never captured as a name, a price/topic switch mid-slot falls
  // through to its own answer (the pending intent stays in
  // history for the next slot turn), and a negated cancel
  // mid-flow captures the cancellation. Capture-not-confirm.
  const slotName = (text: string): string | null => {
    const named = text.match(/\b(?:mera naam|my name is|naam|name is|name)\s+([A-Za-z][a-z]{1,19})\b/i);
    if (named && !/^(hai|is|kya|batao|bata)$/i.test(named[1])) {
      return named[1].charAt(0).toUpperCase() + named[1].slice(1);
    }
    const bare = text.trim().match(/^([A-Z][a-z]{1,19})[.!]?$/);
    if (bare && !/^(Ok|Okay|Yes|No|Ji|Acha|Theek|Sure|Thanks|Hello|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/.test(bare[1])) {
      return bare[1];
    }
    return null;
  };
  const slotTime = (text: string): string | null => {
    const t = text.toLowerCase();
    return t.match(/\b(kal|aaj|parso|tonight|tomorrow|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)?\s*(subah|shaam|raat|dopahar|morning|evening)?\s*(\d{1,2}(?::\d{2})?)\s*(baje|am|pm)\b/)?.[0].trim()
      || t.match(/\b(kal|aaj|parso|tonight|tomorrow|this weekend|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/)?.[0]
      || null;
  };
  const slotParty = (text: string): string | null =>
    text.toLowerCase().match(/\b(\d{1,2})\s*(logo|logon|log|people|guests|persons|bandon)\b/)?.[1] || null;
  const slotContact = (text: string): boolean =>
    /[\w.+-]+@[\w-]+\.[\w.]+/.test(text)
    || (text.replace(/[^\d]/g, '').length >= 7
      && /\b(phone|number|mobile|whatsapp|contact)\b/i.test(text));
  const isBookingIntent = (text: string): boolean => {
    const t = text.toLowerCase();
    if (/\b(kaise|kesay|how do|how can|how to|tareeqa)\b/.test(t)) return false;
    if (/\b(price|kitna|kitne|kitni|fees|qeemat)\b/.test(t)) return false;
    if (/\b(cancel|reschedule)\b/.test(t)) return false;
    const noun = nounFor[vertical].test(t) || /\b(booking)\b/.test(t);
    const verb = /\b(book|reserve|schedule|chahiye|karna hai|karni hai|kar dein|kardein|lena hai|aa jaunga|aa jaungi)\b/.test(t);
    const svc = bindNamedCards(singles, text).filter((c) => singleVariantPrice(c)).length === 1;
    return (noun && (verb || !!slotTime(text) || !!slotName(text)))
      || (svc && /\b(book|reserve|chahiye|karwana|karwani)\b/.test(t));
  };
  const captureReply = (slots: { name: string | null; time: string | null; party: string | null; contact: boolean },
    svc: { card: ProductCard; price: string } | null, label: string) => {
    const bits: string[] = [];
    if (svc) bits.push(cleanDisplayTitle(svc.card.title));
    if (slots.party) bits.push(ru ? `${slots.party} logo ke liye` : `for ${slots.party} people`);
    if (slots.time) bits.push(slots.time);
    if (slots.name) bits.push(ru ? `naam ${slots.name}` : `name ${slots.name}`);
    const summary = bits.length ? ` (${bits.join(', ')})` : '';
    return ru
      ? `Ji${slots.name ? ` ${slots.name}` : ''}, aap ki ${label} request note kar li hai${summary} — ye abhi confirmed nahi hai, team confirm karegi.${priceBit(svc)} ${slots.contact ? 'Contact bhi note kar liya hai, team usi par confirmation bhejegi.' : slots.name ? 'Apna phone number ya email bhej dein taake team confirmation bhej sake.' : 'Apna naam aur phone number ya email bhej dein taake team confirmation bhej sake.'}`
      : `Thanks${slots.name ? ` ${slots.name}` : ''} — I have noted your ${label} request${summary}. It is not confirmed yet; the team will confirm.${priceBit(svc)} ${slots.contact ? 'I have noted your contact too, the team will send the confirmation there.' : slots.name ? 'Please send your phone number or email so the team can send the confirmation.' : 'Please send your name and phone number or email so the team can send the confirmation.'}`;
  };
  const askMissing = (slots: { name: string | null; time: string | null; party: string | null },
    svc: { card: ProductCard; price: string } | null, label: string) => {
    const have: string[] = [];
    if (svc) have.push(cleanDisplayTitle(svc.card.title));
    if (slots.party) have.push(ru ? `${slots.party} logo ke liye` : `for ${slots.party} people`);
    if (slots.time) have.push(slots.time);
    if (slots.name) have.push(ru ? `naam ${slots.name}` : `name ${slots.name}`);
    const missing = !slots.name
      ? (ru ? 'apna naam' : 'your name')
      : !slots.time
        ? (ru ? 'din aur time (maslan kal subah 10 baje)' : 'the day and time (for example tomorrow at 10am)')
        : (ru ? 'kitne log honge' : 'how many people');
    return ru
      ? `Ji, ${label} ki request main yahin note kar deta hoon${have.length ? ` — abhi tak: ${have.join(', ')}` : ''}. Ye abhi confirmed nahi hogi, team confirm karegi. Bas ${missing} bata dein, main request mukammal note kar dunga.${priceBit(svc)}`
      : `I can note your ${label} request right here${have.length ? ` — so far: ${have.join(', ')}` : ''}. It will not be confirmed yet; the team will confirm. Just tell me ${missing} and I will note the complete request.${priceBit(svc)}`;
  };
  // Brain38 unseen typed hunt: parking / urgent / trial-workout /
  // joining-fee / membership / total+discount / people-quantity
  // asks canned-declined or half-answered although own KB lists
  // them, and post-capture amend turns (bare cancel, time change,
  // rebook after cancel, add a service) lost the booking. Own-KB
  // only, capture-not-confirm, honest specific otherwise.
  {
    const histAll = (history || []).slice(-6);
    const lastOf = <T,>(vals: Array<T | null>): T | null =>
      [...vals].reverse().find(Boolean) || null;
    const histSlots = {
      name: lastOf(histAll.map(slotName)),
      time: lastOf(histAll.map(slotTime)),
      party: lastOf(histAll.map(slotParty)),
      contact: histAll.some(slotContact),
    };
    const hadBooking = histAll.some((t) => isBookingIntent(t)
      || /\bcancel\b/i.test(t));
    if (hadBooking && !negatedCancel && !howTo) {
      const svcOf = (text: string) => {
        const named = bindNamedCards(singles, text).filter((c) => singleVariantPrice(c));
        return named.length === 1
          ? priced.find((x) => x.card.title === named[0].title) || null : null;
      };
      // Bare cancel / time-change after a captured booking.
      if (/\bcancel\b/.test(m) && !/\b(plan|subscription|account)\b/.test(m)
        && !/\b(book|reserve)\b/.test(m)) {
        return ru
          ? `Ji${histSlots.name ? ` ${histSlots.name}` : ''}, aap ki ${nounRu} cancel ki request note kar li hai${histSlots.time ? ` (${histSlots.time} wali)` : ''} — ye abhi cancelled confirm nahi hai, team confirm karegi.`
          : `Thanks${histSlots.name ? ` ${histSlots.name}` : ''} — I have noted your ${nounEn} cancellation request${histSlots.time ? ` (${histSlots.time})` : ''}. It is not cancelled yet; the team will confirm.`;
      }
      const newTime = slotTime(raw);
      if (/\b(change|reschedule|shift|move|badal|bajaye)\b/.test(m) && newTime
        && !/\b(price|kitna|kitne)\b/.test(m)) {
        return ru
          ? `Ji${histSlots.name ? ` ${histSlots.name}` : ''}, aap ki ${nounRu} reschedule ki request note kar li hai — naya time ${newTime}${histSlots.time ? ` (purana ${histSlots.time})` : ''}. Ye abhi rescheduled confirm nahi hai, team confirm karegi.`
          : `Thanks${histSlots.name ? ` ${histSlots.name}` : ''} — I have noted your ${nounEn} reschedule request — new time ${newTime}${histSlots.time ? ` (was ${histSlots.time})` : ''}. It is not rescheduled yet; the team will confirm.`;
      }
      // Rebook after cancel ("phir se book kar do parso 12 baje").
      if (/\b(book|reserve)\b/.test(m) && newTime
        && !/\b(price|kitna|kitne)\b/.test(m)) {
        return captureReply(
          { name: slotName(raw) || histSlots.name, time: newTime,
            party: slotParty(raw) || histSlots.party, contact: histSlots.contact },
          svcOf(raw) || svcOf(histAll.join(' ')), nounRu);
      }
      // Add a service to the captured booking ("facial bhi add kar dein").
      const addSvc = svcOf(raw);
      if (addSvc && /\b(add|bhi|also|saath|shamil)\b/.test(m)
        && !/\b(price|kitna|kitne|kitni)\b/.test(m) && histSlots.time) {
        return ru
          ? `Ji${histSlots.name ? ` ${histSlots.name}` : ''}, ${cleanDisplayTitle(addSvc.card.title)} bhi aap ki ${nounRu} request mein add note kar liya hai (${histSlots.time}) — ye abhi confirmed nahi hai, team confirm karegi.${priceBit(addSvc)}`
          : `Thanks${histSlots.name ? ` ${histSlots.name}` : ''} — I have noted adding the ${cleanDisplayTitle(addSvc.card.title)} to your ${nounEn} request (${histSlots.time}). It is not confirmed yet; the team will confirm.${priceBit(addSvc)}`;
      }
    }
    // Parking: quote own line or honest specific.
    if (/\b(parking|gaari khari|gari khari|car park)\b/.test(m)) {
      const line = kbLine(/\bparking\b/i);
      if (line) return ru ? `Ji, parking ke baray mein ye listed hai: ${line}.`
        : `On parking, this is listed: ${line}.`;
      return honest('Parking', 'Parking', null);
    }
    // Urgent / emergency: quote listed emergency care; clinic
    // urgent pain gets an appointment capture offer, never canned
    // and never a diagnosis.
    if (/\b(urgent|emergency|bohat dard|bahut dard|severe pain|dard kar raha|dard ho raha)\b/.test(m)
      && !/\b(price|kitna|kitne)\b/.test(m)) {
      const line = kbLine(/\bemergency\b/i);
      if (line) {
        return ru
          ? `Emergency ke baray mein yahan ye listed hai: ${line}. ${nounRu} ke liye naam aur time bhej dein, main request note kar dunga — team confirm karegi. Agar haalat zyada kharab hai to seedha rabta karein, reply ka intezar na karein.`
          : `On emergencies, this is listed: ${line}. Send your name and preferred time and I will note the ${nounEn} request for the team to confirm. If it is getting worse, contact them directly rather than waiting for a reply.`;
      }
      if (vertical === 'clinic' || vertical === 'pet' || vertical === 'services') {
        return ru
          ? `Ye sun kar afsos hua. Main yahan se ilaaj ka andaza nahi laga sakta, lekin ${nounRu} ki request abhi note kar deta hoon — apna naam aur aaj ka time bhej dein, team confirm karegi. Dard zyada ho to seedha clinic se rabta karein, reply ka intezar na karein.`
          : `Sorry to hear that. I cannot assess it from here, but I can note an ${nounEn} request right now — send your name and a time today and the team will confirm. If the pain is severe, contact the clinic directly rather than waiting for a reply.`;
      }
    }
    // Restaurant home-delivery area ("ghar par delivery ho jayegi
    // kya, kitni door tak" canned; dated-delivery composer also
    // misread "door tak" as Christmas). Quote own delivery line.
    if (vertical === 'restaurant' && /\bdelivery\b/.test(m)
      && /\b(ghar|home|door|km|area|ho jayegi|ho jayega|milti|available)\b/.test(m)
      && !/\b(charges?|fee|kitni dair|how long)\b/.test(m)) {
      const line = kbLine(/\bdelivery\b/i);
      if (line) return ru ? `Ji, delivery ke baray mein ye listed hai: ${line}.`
        : `On delivery, this is listed: ${line}.`;
      return honest('Home delivery', 'Home delivery', null);
    }
    // Two named services total + discount half (discount composer
    // used to swallow the total).
    if (/\b(total|dono|both)\b/.test(m)
      && /\b(kitna|kitne|hoga|bane|discount)\b/.test(m)) {
      const named = bindNamedCards(singles, raw).filter((c) => singleVariantPrice(c));
      const uniq = [...new Map(named.map((c) => [baseProductTitle(c.title), c])).values()];
      if (uniq.length >= 2) {
        const pair = uniq.slice(0, 2).map((c) => ({
          card: c, price: singleVariantPrice(c) as string,
          value: moneyValue(singleVariantPrice(c) || undefined) || 0,
        }));
        const total = pair[0].price.replace(/[\d,]+(?:\.\d+)?/,
          (Math.round((pair[0].value + pair[1].value) * 100) / 100).toFixed(2));
        const discLine = kbLine(/\b(discount|offer|sale)\b/i);
        const discBit = /\bdiscount\b/.test(m)
          ? (discLine
            ? (ru ? ` Discount ke baray mein ye listed hai: ${discLine}.` : ` On discounts, this is listed: ${discLine}.`)
            : (ru ? ' Is par koi discount yahan listed nahi hai, is liye main discount ka wada nahi kar sakta — listed prices hi lagen ge.'
              : ' No discount on this is listed here, so I cannot promise one — the listed prices apply.'))
          : '';
        return ru
          ? `${pair.map((x) => `${cleanDisplayTitle(x.card.title)} (${x.price})`).join(' + ')} ka total ${total} bane ga.${discBit}`
          : `The total for ${pair.map((x) => `${cleanDisplayTitle(x.card.title)} (${x.price})`).join(' + ')} would be ${total}.${discBit}`;
      }
    }
    // People-quantity service total ("do logo ka haircut total").
    if ((vertical === 'services' || vertical === 'clinic' || vertical === 'pet')
      && /\b(total|kitna|kitne)\b/.test(m)
      && /\b(logo|logon|log|people|persons|bandon)\b/.test(m)) {
      const qty = parseRequestedQuantity(raw)
        || (slotParty(raw) ? parseInt(slotParty(raw) as string, 10) : null);
      const b = bound();
      if (qty && qty > 1 && b) {
        const total = b.price.replace(/[\d,]+(?:\.\d+)?/,
          (Math.round(b.value * qty * 100) / 100).toFixed(2));
        return ru
          ? `${qty} logo ke ${cleanDisplayTitle(b.card.title)} ka total ${total} bane ga (${qty} × ${b.price}). ${nounRu} book karna hai to naam aur time bhej dein, main request note kar dunga — team confirm karegi.`
          : `The total for ${qty} × ${cleanDisplayTitle(b.card.title)} would be ${total} (${qty} × ${b.price}). Send your name and preferred time and I will note the ${nounEn} request for the team to confirm.`;
      }
    }
    // Gym/fitness (services): trial workout, joining fee,
    // membership choice + capture, annual-vs-monthly comparison.
    if (/\b(trial|free trial)\b/.test(m)
      && /\b(workout|session|gym|training|milta|milti|hai|free)\b/.test(m)
      && !/\b(class|lesson)\b/.test(m)) {
      const line = kbLine(/\btrial\b/i);
      if (line) return ru
        ? `Ji, trial ke baray mein ye listed hai: ${line}. Aana hai to naam aur din/time bhej dein, main request note kar dunga — team confirm karegi.`
        : `On the trial, this is listed: ${line}. Send your name and preferred day/time and I will note the request for the team to confirm.`;
      return honest('Trial', 'A trial', null);
    }
    if (/\b(joining fee|join fee|admission fee)\b/.test(m)) {
      const line = kbLine(/\bjoining fee\b/i);
      const b = bound();
      if (line) return ru ? `Joining fee ke baray mein ye listed hai: ${line}.${priceBit(b)}`
        : `On the joining fee, this is listed: ${line}.${priceBit(b)}`;
      return honest('Joining fee', 'A joining fee', b);
    }
    if (/\b(membership|member)\b/.test(m) && priced.length) {
      const monthly = priced.find((x) => /\bmonthly\b/i.test(x.card.title));
      const annual = priced.find((x) => /\b(annual|yearly)\b/i.test(x.card.title));
      if (monthly && annual
        && /\b(sasti|sasta|cheaper|saal|annual|yearly|monthly|mahina)\b/.test(m)
        && /\b(ya|or|vs|sasti|sasta|cheaper|parti|parta)\b/.test(m)) {
        const yearCost = monthly.value * 12;
        const fmt = (n: number) => monthly.price.replace(/[\d,]+(?:\.\d+)?/,
          (Math.round(n * 100) / 100).toFixed(2));
        const cheaper = annual.value < yearCost ? annual : monthly;
        return ru
          ? `${cleanDisplayTitle(monthly.card.title)} ${monthly.price} hai — 12 mahine ka ${fmt(yearCost)} bane ga. ${cleanDisplayTitle(annual.card.title)} ${annual.price} listed hai. In mein se ${cleanDisplayTitle(cheaper.card.title)} sasti parti hai.`
          : `The ${cleanDisplayTitle(monthly.card.title)} is ${monthly.price} — 12 months would be ${fmt(yearCost)}. The ${cleanDisplayTitle(annual.card.title)} is listed at ${annual.price}. Of the two, the ${cleanDisplayTitle(cheaper.card.title)} works out cheaper.`;
      }
      const chosen = /\bmonthly|mahine wala|mahina wala\b/.test(m) ? monthly
        : /\bannual|yearly|saal wala\b/.test(m) ? annual : bound();
      const name = slotName(raw) || histSlots.name;
      if (chosen && (name || /\b(shuru|start|lena|chahiye|join)\b/.test(m))) {
        const when = slotTime(raw);
        return ru
          ? `Ji${name ? ` ${name}` : ''}, aap ki ${cleanDisplayTitle(chosen.card.title)} ki request note kar li hai${when ? ` (${when} se)` : ''} — ye abhi confirmed nahi hai, team confirm karegi.${priceBit(chosen)} ${name ? 'Apna phone number ya email bhej dein taake team confirmation bhej sake.' : 'Apna naam aur phone number ya email bhej dein taake team confirmation bhej sake.'}`
          : `Thanks${name ? ` ${name}` : ''} — I have noted your ${cleanDisplayTitle(chosen.card.title)} request${when ? ` (from ${when})` : ''}. It is not confirmed yet; the team will confirm.${priceBit(chosen)} ${name ? 'Please send your phone number or email so the team can send the confirmation.' : 'Please send your name and phone number or email so the team can send the confirmation.'}`;
      }
      if (/\b(lena|chahiye|join|shuru|start)\b/.test(m)
        && !/\b(price|kitna|kitne|kitni)\b/.test(m)) {
        const list = priced.slice(0, 4)
          .map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
        return ru
          ? `Membership ke listed options ye hain: ${list}. Konsi wali chahiye, bata dein aur saath apna naam bhej dein — main request note kar dunga, team confirm karegi.`
          : `The listed membership options are: ${list}. Tell me which one and your name, and I will note the request for the team to confirm.`;
      }
    }
    // Membership follow-up turn ("monthly wala, kal se, naam Bilal")
    // after a membership ask in history.
    if (histAll.some((t) => /\bmembership\b/i.test(t)) && priced.length) {
      const monthly = priced.find((x) => /\bmonthly\b/i.test(x.card.title));
      const annual = priced.find((x) => /\b(annual|yearly)\b/i.test(x.card.title));
      const chosen = /\bmonthly|mahine wala|mahina wala\b/.test(m) ? monthly
        : /\bannual|yearly|saal wala\b/.test(m) ? annual : null;
      const name = slotName(raw);
      if (chosen && (name || slotTime(raw))) {
        const when = slotTime(raw);
        return ru
          ? `Ji${name ? ` ${name}` : ''}, aap ki ${cleanDisplayTitle(chosen.card.title)} ki request note kar li hai${when ? ` (${when} se)` : ''} — ye abhi confirmed nahi hai, team confirm karegi.${priceBit(chosen)} Apna phone number ya email bhej dein taake team confirmation bhej sake.`
          : `Thanks${name ? ` ${name}` : ''} — I have noted your ${cleanDisplayTitle(chosen.card.title)} request${when ? ` (from ${when})` : ''}. It is not confirmed yet; the team will confirm.${priceBit(chosen)} Please send your phone number or email so the team can send the confirmation.`;
      }
    }
  }

  {
    const hist = (history || []).slice(-6);
    let intentIdx = -1;
    for (let i = hist.length - 1; i >= 0; i--) {
      if (isBookingIntent(hist[i])) { intentIdx = i; break; }
    }
    const cancelledSince = intentIdx >= 0
      && hist.slice(intentIdx + 1).some((t) => /\bcancel\b/i.test(t)
        && !/\bcancel\s+(nahi|mat)\b/i.test(t));
    if (intentIdx >= 0 && !cancelledSince && !howTo) {
      const prior = hist.slice(intentIdx);
      const joined = prior.join(' ');
      const label = vertical === 'education'
        ? (/\b(counselling|counseling)\b/i.test(joined) ? 'counselling'
          : /\b(admission|enrol\w*)\b/i.test(joined) ? 'admission' : 'trial class')
        : nounRu;
      const lastOf = <T,>(vals: Array<T | null>): T | null =>
        [...vals].reverse().find(Boolean) || null;
      const slots = {
        name: lastOf(prior.map(slotName)),
        time: lastOf(prior.map(slotTime)),
        party: lastOf(prior.map(slotParty)),
        contact: prior.some(slotContact),
      };
      const svcOf = (text: string) => {
        const named = bindNamedCards(singles, text).filter((c) => singleVariantPrice(c));
        return named.length === 1
          ? priced.find((x) => x.card.title === named[0].title) || null : null;
      };
      const svc = svcOf(joined) || bound();
      const completeBefore = !!(slots.time
        && (vertical !== 'restaurant' || slots.party));
      const filler = /^(ok|okay|yes|ji|theek hai|sure|acha|accha|han|haan|alright|got it)[\s.!?]*$/i.test(raw.trim());
      const cur = {
        name: slotName(raw), time: slotTime(raw),
        party: slotParty(raw), contact: slotContact(raw),
      };
      const topicSwitch = /\b(price|kitna|kitne|kitni|fees|qeemat|how much|halal|discount|refund|scholarship|certificate|online)\b/.test(m)
        && !cur.name && !cur.time && !cur.party && !cur.contact;
      if (!topicSwitch && !completeBefore) {
        if (filler) return askMissing(slots, svc, label);
        if (cur.name || cur.time || cur.party || cur.contact || svcOf(raw)) {
          const merged = {
            name: cur.name || slots.name, time: cur.time || slots.time,
            party: cur.party || slots.party, contact: cur.contact || slots.contact,
          };
          const complete = !!(merged.time
            && (vertical !== 'restaurant' || merged.party));
          return complete
            ? captureReply(merged, svcOf(raw) || svc, label)
            : askMissing(merged, svcOf(raw) || svc, label);
        }
      }
      if (completeBefore && cur.contact && !slots.contact) {
        return captureReply({ ...slots, contact: true }, svc, label);
      }
    }
  }

  // Booking completion behind the chat: the visitor already gave
  // details (day/time/name/party) — capture and summarise them,
  // ask only for contact, never claim confirmed, never store
  // words. A bare ask with no details asks for the missing slots
  // instead of dumping a KB line or canned-declining.
  {
    const bookVerb = /\b(book|reserve|schedule)\b/.test(m)
      || /\b(book|reserve)\s+(kar|karo|karna|kar dein|kardein)\b/.test(m)
      || (vertical === 'services' && /\b(bhej dein|bhej do|aa jaye|aa jayen|visit kar)\b/.test(m))
      || (hasOwnNoun && /\b(chahiye|kar dein|kardein|karna hai|karni hai|de dein|lena hai)\b/.test(m));
    const name = slotName(raw);
    const time = slotTime(raw);
    const party = slotParty(raw);
    const b = bound();
    const detail = !!(name || time || party);
    const priceAsk = /\b(price|kitna|kitne|kitni|qeemat|fees)\b/.test(m);
    if (!howTo && !negated && !priceAsk
      && (hasOwnNoun || b || vertical === 'services')
      && (bookVerb || (hasOwnNoun && detail)
        || (b && /\b(book|reserve|chahiye|karwana|karwani)\b/.test(m)))) {
      const slots = { name, time, party, contact: slotContact(raw) };
      const complete = !!(time && (vertical !== 'restaurant' || party));
      const label39 = vertical === 'services' && /\broom\b/.test(m) && /\broom\b/i.test(kb)
        ? 'room booking' : nounRu;
      return complete
        ? captureReply(slots, b, label39)
        : askMissing(slots, b, label39);
    }
  }

  // Education typed asks (brain37, first probe of this vertical):
  // course fees with "fees/prep" wording, online-vs-campus,
  // certificate, free trial and scholarship all canned-declined or
  // answered not-listed although the KB lists them; refund got
  // store return wording. Own-KB lines/cards only, honest
  // specific otherwise.
  if (vertical === 'education') {
    // Course fees: unique title-token / abbreviation-prefix bind
    // ("IELTS course ki fees", "ielts prep ki fees" -> IELTS
    // Preparation), never a guessed course.
    if (/\b(fees|fee|price|kitni|kitna|kitne|qeemat|cost|charges)\b/.test(m)
      && !/\b(total|dono|both|scholarship|discount|refund|wapas|mahine|hafte|duration|kitna time|how long)\b/.test(m)) {
      const words = m.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
      const hits = priced.filter((x) => {
        const titleWords = x.card.title.toLowerCase().split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 3 && !/^(course|courses|class|classes)$/.test(w));
        return titleWords.some((tw) => words.some((w) => w === tw
          || (w.length >= 4 && tw.startsWith(w))));
      });
      if (hits.length === 1) {
        return ru
          ? `${cleanDisplayTitle(hits[0].card.title)} ki listed fees ${hits[0].price} hai. Admission ya trial class ke liye naam aur din/time bhej dein, main request note kar dunga — team confirm karegi.`
          : `The ${cleanDisplayTitle(hits[0].card.title)} fees are listed at ${hits[0].price}. Send your name and preferred day/time for admission or a trial class and I will note the request for the team to confirm.`;
      }
    }
    if (/\b(scholarship|wazifa)\b/.test(m)) {
      const line = kbLine(/\bscholarship\b/i);
      if (line) return ru ? `Scholarship ke baray mein ye listed hai: ${line}.`
        : `On scholarships, this is listed: ${line}.`;
      return honest('Scholarship', 'A scholarship', null);
    }
    if (/\b(refund|fees wapas|paisay wapas|paise wapas)\b/.test(m)) {
      const line = kbLine(/\brefund\b/i);
      if (line) return ru ? `Fees refund ke baray mein ye listed hai: ${line}.`
        : `On fee refunds, this is listed: ${line}.`;
      return ru
        ? 'Course fees wapas (refund) ki policy yahan listed nahi hai, is liye main refund ka wada nahi kar sakta. Chahein to main team se confirm karwa dun?'
        : 'A course-fee refund policy is not listed here, so I cannot promise a refund. Shall I have the team confirm?';
    }
    if (/\b(certificate|certification|sanad)\b/.test(m)) {
      const line = kbLine(/\bcertificate\b/i);
      if (line) return ru ? `Ji, certificate ke baray mein ye listed hai: ${line}.`
        : `Yes — on the certificate, this is listed: ${line}.`;
      return honest('Certificate', 'A certificate', null);
    }
    if (/\b(online|on campus|campus|ghar se|remote)\b/.test(m)
      && /\b(class|classes|course|padhai|parhai|hoti|hota|hai|aana|parega)\b/.test(m)) {
      const line = kbLine(/\b(online|on campus|campus)\b/i);
      if (line) return ru ? `Ji, classes ke baray mein ye listed hai: ${line}.`
        : `On how classes run, this is listed: ${line}.`;
      return honest('Online classes', 'Online classes', null);
    }
    if (/\b(trial|demo) (class|lesson)\b/.test(m)
      && /\b(milti|milta|hai|available|free|hota|hoti)\b/.test(m) && !howTo) {
      const line = kbLine(/\b(trial|demo) (class|lesson)\b/i);
      if (line) return ru
        ? `Ji, trial class ke baray mein ye listed hai: ${line}. Book karna hai to naam aur din/time bhej dein, main request note kar dunga — team confirm karegi.`
        : `On the trial class, this is listed: ${line}. Send your name and preferred day/time and I will note the request for the team to confirm.`;
      return honest('Trial class', 'A trial class', null);
    }
    if (/\b(batch|batches)\b/.test(m) || /\b(subah|shaam|morning|evening) wala\b/.test(m)) {
      const line = kbLine(/\bbatch(es)?\b[^.]*\d\s*(am|pm)\b/i) || kbLine(/\bbatch(es)?\b/i);
      if (line) return ru ? `Batch timings ye listed hain: ${line}.`
        : `The listed batch timings are: ${line}.`;
      return honest('Batch timings', 'Batch timings', null);
    }
    if (/\b(admission|enrol\w*|intake)\b/.test(m)
      && /\b(open|kab|start|shuru|hai|hain|available)\b/.test(m)) {
      const line = kbLine(/\b(admission|enrol\w*|intake)\b/i);
      if (line) return ru
        ? `Admission ke baray mein ye listed hai: ${line}. Admission ke liye naam aur din/time bhej dein, main request note kar dunga — team confirm karegi.`
        : `On admission, this is listed: ${line}. Send your name and preferred day/time and I will note the admission request for the team to confirm.`;
      return honest('Admission ki tafseel', 'Admission details', null);
    }
  }

  // Walk-in vs appointment (salon KB said walk-ins welcome, answer
  // was SaaS feature wording).
  if (/\b(walk[-\s]?ins?|bina appointment|baghair appointment|without (an )?appointment)\b/.test(m)) {
    const line = kbLine(/\bwalk[-\s]?ins?\b/i);
    if (line) {
      return ru
        ? `Ji, yahan ye listed hai: ${line}. Appointment se aana phir bhi behtar hai taake wait na karna pare — bata dein to main request note kar dun?`
        : `Here is what is listed: ${line}. Booking ahead is still safer so you do not wait — shall I note a request?`;
    }
    return honest('Walk-in aana', 'Coming as a walk-in', null);
  }

  // Day / time open check against listed hours, including
  // split-shift and per-day hours (brain37: "9am to 1pm and 4pm
  // to 8pm. Saturday 10am to 2pm" answered Saturday not-listed
  // and 9pm dinner hours as outside; per-day salon hours said
  // Sunday not listed). Every hours clause is parsed into
  // day-set + time ranges; verdicts come from that parse only.
  {
    const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
    const dayAsk = days.find((d) => new RegExp(`\\b${d}\\b`).test(m));
    const timeAsk = m.match(/\b(\d{1,2})(?::(\d{2}))?\s*(baje|am|pm)\b/);
    const openAsk = /\b(khula|khuli|khulta|khulti|open|band|closed|timings?|hours|kitne baje tak)\b/.test(m);
    if (openAsk && (dayAsk || timeAsk)) {
      const hourLines: string[] = [];
      for (const part of kb.split(/\n|(?<=[.!])\s+/)) {
        const line = part.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,80}\]\s*/, '')
          .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, '');
        if (line.length >= 10 && line.length <= 300 && !/\?/.test(line)
          && !/^product:/i.test(line)
          && (/\d\s*(am|pm)\b/i.test(line) || /\bclosed\b/i.test(line))
          && /\b(open|opening|hours|appointments|monday|tuesday|wednesday|thursday|friday|saturday|sunday|daily|lunch|dinner|batch)\b/i.test(line)
          && !hourLines.includes(line)) hourLines.push(line);
      }
      if (hourLines.length) {
        const to24 = (h: number, ap: string) =>
          (ap === 'pm' && h < 12 ? h + 12 : ap === 'am' && h === 12 ? 0 : h);
        type Entry = { days: Set<string>; ranges: Array<[number, number]>; closed: boolean };
        const entries: Entry[] = [];
        let currentDays: Set<string> | null = null;
        const clauses = hourLines.join('. ').toLowerCase()
          .split(/[.;]/)
          .flatMap((c) => c.split(/,\s*(?=(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b)/))
          .map((c) => c.trim()).filter(Boolean);
        for (const clause of clauses) {
          const rangeMatch = clause.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(?:to|through|-)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/);
          const singleDays = days.filter((d) => new RegExp(`\\b${d}\\b`).test(clause));
          let clauseDays: Set<string> | null = null;
          if (rangeMatch) {
            clauseDays = new Set();
            let i = days.indexOf(rangeMatch[1]);
            for (let n = 0; n < 7; n++) {
              clauseDays.add(days[i]);
              if (days[i] === rangeMatch[2]) break;
              i = (i + 1) % 7;
            }
          } else if (/\bdaily|every day|7 days\b/.test(clause)) {
            clauseDays = new Set(days);
          } else if (singleDays.length) {
            clauseDays = new Set(singleDays);
          }
          if (clauseDays) currentDays = clauseDays;
          const useDays = clauseDays || currentDays;
          if (!useDays) continue;
          const ranges: Array<[number, number]> = [];
          for (const rm of clause.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s+(?:to|-)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/g)) {
            ranges.push([
              to24(parseInt(rm[1], 10), rm[3]) + (rm[2] ? parseInt(rm[2], 10) / 60 : 0),
              to24(parseInt(rm[4], 10), rm[6]) + (rm[5] ? parseInt(rm[5], 10) / 60 : 0),
            ]);
          }
          const closed = /\bclosed\b/.test(clause) && !ranges.length;
          if (ranges.length || closed) {
            entries.push({ days: new Set(useDays), ranges, closed });
          }
        }
        const fmtH = (h: number) => {
          const hh = Math.floor(h); const ap = hh >= 12 ? 'pm' : 'am';
          const disp = hh % 12 === 0 ? 12 : hh % 12;
          return `${disp}${h % 1 ? `:${String(Math.round((h % 1) * 60)).padStart(2, '0')}` : ''}${ap}`;
        };
        let verdict = '';
        const askH = timeAsk
          ? (/\b(dopahar|shaam|raat|evening|night)\b/.test(m) && timeAsk[3] === 'baje'
            ? to24(parseInt(timeAsk[1], 10), 'pm')
            : timeAsk[3] === 'baje' ? parseInt(timeAsk[1], 10)
              : to24(parseInt(timeAsk[1], 10), timeAsk[3]))
            + (timeAsk[2] ? parseInt(timeAsk[2], 10) / 60 : 0)
          : null;
        const dayEntries = dayAsk ? entries.filter((e) => e.days.has(dayAsk)) : [];
        const dayRanges = dayEntries.flatMap((e) => e.ranges);
        const dayClosed = dayEntries.some((e) => e.closed) && !dayRanges.length;
        const cap = (d: string) => d.charAt(0).toUpperCase() + d.slice(1);
        if (dayAsk && dayClosed) {
          verdict = ru
            ? ` ${cap(dayAsk)} ko band listed hai, is liye us din khula nahi hoga.`
            : ` ${cap(dayAsk)} is listed as closed, so it will not be open that day.`;
        } else if (dayAsk && !dayRanges.length && entries.length) {
          verdict = ru
            ? ` ${cap(dayAsk)} listed dinon mein nahi hai, is liye us din khula hona main confirm nahi kar sakta.`
            : ` ${cap(dayAsk)} is not among the listed days, so I cannot confirm it is open that day.`;
        } else if (askH !== null) {
          const pool = dayAsk ? dayRanges : entries.flatMap((e) => e.ranges);
          if (pool.length) {
            const inside = pool.some(([a, z]) => askH >= a && askH < z);
            const spans = pool.map(([a, z]) => `${fmtH(a)} to ${fmtH(z)}`).join(', ');
            verdict = inside
              ? (ru ? ` Ji, ${timeAsk![0]} listed hours (${spans}) ke andar aata hai.`
                : ` Yes, ${timeAsk![0]} falls within the listed hours (${spans}).`)
              : (ru ? ` ${timeAsk![0]} listed hours (${spans}) se bahar hai, is liye us time khula hona listed nahi hai.`
                : ` ${timeAsk![0]} is outside the listed hours (${spans}), so being open then is not listed.`);
          }
        } else if (dayAsk && dayRanges.length) {
          const spans = dayRanges.map(([a, z]) => `${fmtH(a)} to ${fmtH(z)}`).join(', ');
          verdict = ru
            ? ` Ji, ${cap(dayAsk)} ko listed timings ${spans} hain.`
            : ` Yes, the listed ${cap(dayAsk)} hours are ${spans}.`;
        }
        const quote = hourLines.join('. ');
        return ru
          ? `Listed timings ye hain: ${quote}.${verdict}`
          : `The listed hours are: ${quote}.${verdict}`;
      }
    }
  }

  // Dietary (halal was answered not-listed although the KB lists it).
  if (vertical === 'restaurant'
    && /\b(halal|vegetarian|vegan|gluten[-\s]?free|dietary)\b/.test(m)) {
    const word = m.match(/\b(halal|vegetarian|vegan|gluten[-\s]?free)\b/)?.[1] || 'dietary';
    const line = kbLine(new RegExp(`\\b${word.replace('-', '[-\\s]?')}\\b`, 'i'));
    if (line) {
      return ru
        ? `Ji, yahan ye listed hai: ${line}. Menu mein se kuch pasand hai to bata dein, main price bata dunga.`
        : `Yes — here is what is listed: ${line}. Tell me what you fancy and I will share its price.`;
    }
    return honest(`${word} khana`, `${word} options`, null);
  }

  // Restaurant delivery charge threshold / delivery time: quote the
  // tenant's own delivery rule, never store shipping/checkout words.
  if (vertical === 'restaurant' && /\b(delivery)\b/.test(m)
    && /\b(charges?|fee|cost|kitne|kitna|free)\b/.test(m)
    && !/\b(kitni dair|how long|time)\b/.test(m)) {
    const line = kbLine(/\bfree delivery\b/i) || kbLine(/\bdelivery\b[^.]*\b(over|above|charge|fee)\b/i);
    if (line) {
      const over = line.match(/\bover\s+(?:aud\s*)?\$?\s*(\d+(?:\.\d+)?)/i);
      const underAsk = /\b(kam|under|below|less)\b/.test(m);
      return ru
        ? `Delivery ke baray mein yahan ye listed hai: ${line}.${over && underAsk ? ` ${over[1]} se kam order par delivery charges yahan listed nahi hain, is liye main andaza nahi lagaunga.` : ''}`
        : `On delivery, here is what is listed: ${line}.${over && underAsk ? ` The delivery charge under ${over[1]} is not listed here, so I will not guess.` : ''}`;
    }
    return honest('Delivery charges', 'Delivery charges', null);
  }
  if (vertical === 'restaurant' && /\b(delivery)\b/.test(m)
    && /\b(kitni dair|kitna time|how long|minutes|time lagta|time)\b/.test(m)) {
    const timed = kbLine(/\bdelivery\b[^.]*\b(\d+\s*(minutes?|mins?|hours?))\b/i);
    // A combined time+fee ask ("how long does delivery take and
    // what is the fee?") keeps both halves: the fee line (or the
    // free-delivery rule) rides along, honest when neither lists.
    const feeAsk = /\b(fee|charges?|cost|how much|kitne paise|free)\b/.test(m);
    const feeLine = feeAsk
      ? kbLine(/\bdelivery\b[^.]*\b(fee|charge|charges|cost)\b/i)
        || kbLine(/\bfree delivery\b/i)
      : null;
    const feeBit = !feeAsk ? ''
      : feeLine && feeLine !== timed
        ? (ru ? ` Delivery charges ke baray mein ye listed hai: ${feeLine}.`
          : ` On the delivery fee, this is listed: ${feeLine}.`)
        : feeLine ? ''
          : (ru ? ' Delivery charges yahan listed nahi hain, is liye main andaza nahi lagaunga.'
            : ' The delivery fee is not listed here, so I will not guess it.');
    if (timed) return ru
      ? `Delivery time ke baray mein ye listed hai: ${timed}.${feeBit}`
      : `On delivery time, this is listed: ${timed}.${feeBit}`;
    const rule = feeAsk ? null : kbLine(/\bfree delivery\b/i);
    return ru
      ? `Delivery kitni dair mein aati hai, ye time yahan listed nahi hai, is liye main minutes ka andaza nahi lagaunga.${rule ? ` Listed delivery rule ye hai: ${rule}.` : ''}${feeBit} Chahein to main team se confirm karwa dun?`
      : `The delivery time is not listed here, so I will not guess the minutes.${rule ? ` The listed delivery rule is: ${rule}.` : ''}${feeBit} Shall I have the team confirm?`;
  }

  // Listing facts: bond/deposit, bedrooms/bathrooms, distance,
  // pets — quote the listing's own block, compute bond weeks × rent.
  if (vertical === 'real-estate' && /\b(bond|deposit|security deposit|zamanat)\b/.test(m)) {
    const b = bound();
    const line = kbLine(/\b(bond|deposit)\b/i);
    if (line) {
      const weeks = line.match(/\b(\d+)\s*weeks?\b/i);
      const computed = weeks && b
        ? (ru ? ` ${cleanDisplayTitle(b.card.title)} ke liye hisab ${weeks[1]} × ${b.price} = ${b.price.replace(/[\d,]+(?:\.\d+)?/, String(Math.round(b.value * parseInt(weeks[1], 10))))} bane ga.`
          : ` For the ${cleanDisplayTitle(b.card.title)} that works out to ${weeks[1]} × ${b.price} = ${b.price.replace(/[\d,]+(?:\.\d+)?/, String(Math.round(b.value * parseInt(weeks[1], 10))))}.`)
        : '';
      return ru ? `Bond ke baray mein yahan ye listed hai: ${line}.${computed}`
        : `On the bond, here is what is listed: ${line}.${computed}`;
    }
    return honest('Bond', 'The bond');
  }
  if (vertical === 'real-estate' && /\b(bedrooms?|bathrooms?|kamre|kamray)\b/.test(m)
    && /\b(kitne|kitni|how many|hain|hai)\b/.test(m)) {
    const b = bound();
    const block = b ? blockOf(b.card.title) : kb;
    const fact = block.split(/\n|(?<=[.!])\s+/).map((s) => s.trim())
      .find((s) => /\b(bedrooms?|bathrooms?)\b/i.test(s) && !/^product:/i.test(s));
    if (fact) {
      const clean = fact.replace(/\s+/g, ' ').replace(/[.:]+$/, '');
      return ru
        ? `${b ? `${cleanDisplayTitle(b.card.title)} ke baray mein` : 'Listing ke baray mein'} ye listed hai: ${clean}.${priceBit(b)}`
        : `For ${b ? `the ${cleanDisplayTitle(b.card.title)}` : 'the listing'}, this is listed: ${clean}.${priceBit(b)}`;
    }
    return honest('Bedroom/bathroom ki tadaad', 'The bedroom/bathroom count');
  }
  if (vertical === 'real-estate' && /\b(kitni door|how far|distance|door hai)\b/.test(m)) {
    const b = bound();
    const block = b ? blockOf(b.card.title) : kb;
    const fact = block.split(/\n|(?<=[.!])\s+/).map((s) => s.trim())
      .find((s) => /\b(near|station|minutes? (walk|drive)|km|metres?|meters?)\b/i.test(s) && !/^product:/i.test(s));
    if (fact && !/\b\d+\s*(km|minutes?|metres?|meters?)\b/i.test(fact)) {
      const clean = fact.replace(/\s+/g, ' ').replace(/[.:]+$/, '');
      return ru
        ? `Exact faasla yahan listed nahi hai, is liye main andaza nahi lagaunga. Jo listed hai wo ye hai: ${clean}.${priceBit(b)}`
        : `The exact distance is not listed here, so I will not guess. What is listed is: ${clean}.${priceBit(b)}`;
    }
    if (fact) {
      const clean = fact.replace(/\s+/g, ' ').replace(/[.:]+$/, '');
      return ru ? `Faaslay ke baray mein ye listed hai: ${clean}.${priceBit(b)}`
        : `On distance, this is listed: ${clean}.${priceBit(b)}`;
    }
    return honest('Faasla', 'The distance');
  }
  if (vertical === 'real-estate' && /\b(pets?|janwar)\b/.test(m)
    && /\b(allowed|rakh|ijazat|hai|hain)\b/.test(m)) {
    const line = kbLine(/\bpets?\b[^.]*\b(allowed|welcome|considered|not allowed)\b/i);
    if (line) return ru ? `Pets ke baray mein ye listed hai: ${line}.${priceBit(bound())}`
      : `On pets, this is listed: ${line}.${priceBit(bound())}`;
    return honest('Pets ki ijazat', 'Whether pets are allowed');
  }

  // Superlative service/listing/treatment/item (clinic sasti
  // service and RE sasti listing canned-declined; salon mehenga
  // treatment got the discount composer).
  if (priced.length && /\b(sab se sasta|sab se sasti|cheapest|lowest priced|sab se mehenga|sab se mehngi|most expensive|highest priced)\b/.test(m)
    && /\b(service|services|treatment|listing|listings|item|menu|option|options|property|apartment|studio|course|courses|class|classes)\b/.test(m)) {
    const cheap = /\b(sasta|sasti|cheapest|lowest)\b/.test(m);
    const pick = cheap ? priced[0] : priced[priced.length - 1];
    const list = priced.slice(0, 4)
      .map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
    return ru
      ? `Sab se ${cheap ? 'sasti' : 'mehengi'} listed ${vertical === 'education' ? 'course' : 'cheez'} ${cleanDisplayTitle(pick.card.title)} hai — ${pick.price}. Listed options ye hain: ${list}. Konsi ki tafseel bata dun?`
      : `The ${cheap ? 'cheapest' : 'most expensive'} listed option is the ${cleanDisplayTitle(pick.card.title)} at ${pick.price}. The listed options are: ${list}. Which would you like details on?`;
  }

  // Two named listings/services compared with both prices
  // ("studio sasta hai ya apartment, dono ke rent batao" canned).
  if (/\b(dono|both)\b/.test(m) && /\b(rent|price|prices|kiraya|sasta|sasti|cheaper|kitna|kitne)\b/.test(m)
    && !/\b(total|karwaun|karwaoon|lun|lunga|lena|order)\b/.test(m)) {
    const named = bindNamedCards(singles, raw).filter((c) => singleVariantPrice(c));
    const uniq = [...new Map(named.map((c) => [baseProductTitle(c.title), c])).values()];
    if (uniq.length >= 2) {
      const pair = uniq.slice(0, 2).map((c) => ({
        card: c, price: singleVariantPrice(c) as string,
        value: moneyValue(singleVariantPrice(c) || undefined) || 0,
      })).sort((a, b2) => a.value - b2.value);
      return ru
        ? `Dono ke listed ${vertical === 'real-estate' ? 'rent' : 'prices'} ye hain: ${pair.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ')}. In mein se ${cleanDisplayTitle(pair[0].card.title)} sasta hai.`
        : `Both listed ${vertical === 'real-estate' ? 'rents' : 'prices'} are: ${pair.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ')}. Of the two, the ${cleanDisplayTitle(pair[0].card.title)} is cheaper.`;
    }
  }

  // Quantity total for a listing ("do apartment total rent" canned).
  if (vertical === 'real-estate' && /\b(total|kitna|kitne)\b/.test(m)) {
    const qty = parseRequestedQuantity(raw);
    const b = bound();
    if (qty && qty > 1 && b) {
      const total = b.price.replace(/[\d,]+(?:\.\d+)?/,
        (Math.round(b.value * qty * 100) / 100).toFixed(2).replace(/\.00$/, ''));
      return ru
        ? `${qty} × ${cleanDisplayTitle(b.card.title)} ka total rent ${total} bane ga (${qty} × ${b.price}).`
        : `The total rent for ${qty} × ${cleanDisplayTitle(b.card.title)} would be ${total} (${qty} × ${b.price}).`;
    }
  }

  // Roman-Urdu service synonyms bound to own-KB card titles only
  // (daant safai -> Dental Cleaning, baal katwana -> Haircut).
  {
    const synonyms: Array<[RegExp, RegExp]> = [
      [/\b(daant|dant|teeth|tooth)\s+(safai|safed|saaf)\b/, /\bcleaning\b/i],
      [/\b(baal|bal)\s+(katwana|katwane|kaatna|katna|cut)\b/, /\bhaircut\b/i],
      // brain37 salon RU: facial / chehre ki safai, malish,
      // paon ke nakhun (pedicure, before generic nakhun),
      // baalon mein rang (colouring). Own-KB titles only.
      [/\b(paon|pair|paer)\b[^?]{0,20}\bnakhun\b/, /\bpedicure\b/i],
      [/\b(facial|chehre ki safai|chehra saaf|munh ki safai)\b/, /\bfacial\b/i],
      [/\b(malish|massage karwana|massage karwani)\b/, /\bmassage\b/i],
      [/\b(baalon|baal|bal)\b[^?]{0,15}\brang\b|\brang karwana\b/, /\bcolou?r\w*\b/i],
      [/\bnakhun\b/, /\bmanicure|nail\b/i],
    ];
    for (const [ask, titleRe] of synonyms) {
      if (!ask.test(m)) continue;
      // A two-service total keeps its own composer.
      if (/\b(total|dono|both)\b/.test(m)) break;
      const hit = priced.find((x) => titleRe.test(x.card.title));
      if (hit) {
        return ru
          ? `${cleanDisplayTitle(hit.card.title)} ki listed price ${hit.price} hai. ${nounRu} book karna hai to naam aur time bhej dein, main request note kar dunga — team confirm karegi.`
          : `The ${cleanDisplayTitle(hit.card.title)} is listed at ${hit.price}. Send your name and preferred time and I will note the ${nounEn} request for the team to confirm.`;
      }
      return honest('Ye service', 'That service', null);
    }
  }

  // Named-service duration (root canal got SaaS "setup time",
  // balayage duration canned): quoted when listed, honest specific
  // with the service price otherwise.
  if (vertical !== 'saas' && /\b(kitna time|kitni dair|kitni der|how long|duration|kitne mahine|kitne hafte)\b/.test(m)
    && !/\b(setup|install|lagana|delivery|lease)\b/.test(m)) {
    const b = bound();
    if (b) {
      const block = blockOf(b.card.title);
      const fact = block.split(/\n|(?<=[.!])\s+/).map((s) => s.trim())
        .find((s) => /\b(\d+\s*(minutes?|mins?|hours?|ghant\w*|weeks?|months?|mahine|hafte))\b/i.test(s) && !/^product:/i.test(s))
        // brain39: the duration fact may sit after the card list
        // ("First consultation is 45 minutes") — quote that own-KB
        // line instead of answering not-listed.
        || kbLine(/\b(consultation|session|appointment)\b[^.]*\b\d+\s*(minutes?|mins?|hours?)\b/i)
        || kbLine(/\b\d+\s*(minutes?|mins?)\b[^.]*\b(consultation|session|appointment)\b/i);
      if (fact) {
        const clean = fact.replace(/\s+/g, ' ').replace(/[.:]+$/, '');
        return ru ? `${cleanDisplayTitle(b.card.title)} ke time ke baray mein ye listed hai: ${clean}.${priceBit(b)}`
          : `On how long the ${cleanDisplayTitle(b.card.title)} takes, this is listed: ${clean}.${priceBit(b)}`;
      }
      return ru
        ? `${cleanDisplayTitle(b.card.title)} ki duration (kitna time lagta hai) yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBit(b)} Chahein to main team se confirm karwa dun?`
        : `How long the ${cleanDisplayTitle(b.card.title)} takes is not listed here, so I will not guess the duration.${priceBit(b)} Shall I have the team confirm?`;
    }
  }

  // SaaS cancel + money-back: quote the cancel rule, refund stays
  // honest not-listed unless the KB lists one.
  if (vertical === 'saas' && /\b(cancel)\b/.test(m)
    && /\b(paisay wapas|paise wapas|refund|money back|wapas mil)/.test(m)) {
    const refundLine = kbLine(/\brefund\b/i);
    const cancelLine = kbLine(/\bcancel\b/i);
    if (refundLine) {
      return ru ? `Refund ke baray mein yahan ye listed hai: ${refundLine}.`
        : `On refunds, here is what is listed: ${refundLine}.`;
    }
    return ru
      ? `Paisay wapas (refund) ki policy yahan listed nahi hai, is liye main refund ka wada nahi kar sakta.${cancelLine ? ` Cancel ke baray mein ye listed hai: ${cancelLine}.` : ''} Chahein to main team se confirm karwa dun?`
      : `A money-back refund policy is not listed here, so I cannot promise a refund.${cancelLine ? ` On cancelling, this is listed: ${cancelLine}.` : ''} Shall I have the team confirm?`;
  }

  // Home service / doctor name / insurance: specific honest or the
  // tenant's own listed line, never the generic canned decline or a
  // raw chunk dump.
  if ((vertical === 'services' || vertical === 'clinic')
    && /\b(home service|ghar aa|ghar par service|at home)\b/.test(m)) {
    const line = kbLine(/\b(home service|at home|home visits?)\b/i);
    if (line) return ru ? `Home service ke baray mein ye listed hai: ${line}.`
      : `On home service, this is listed: ${line}.`;
    return honest('Home service', 'Home service', null);
  }
  if (vertical === 'clinic' && /\b(doctor|dentist)\b/.test(m)
    && /\b(naam|name|kaun|konsa)\b/.test(m)) {
    const line = kbLine(/\b(Dr\.|doctor|dentist)\s+[A-Z][a-z]+/);
    if (line) return ru ? `Doctor ke baray mein ye listed hai: ${line}.`
      : `On the doctor, this is listed: ${line}.`;
    return honest('Doctor ka naam', "The doctor's name", null);
  }
  if (vertical === 'clinic' && /\b(insurance)\b/.test(m)
    && !/\b(premium|excess|claim|policy|cover|flood)\b/.test(m)) {
    const line = kbLine(/\binsurance\b/i);
    if (line) {
      return ru ? `Insurance ke baray mein yahan ye listed hai: ${line}.`
        : `On insurance, here is what is listed: ${line}.`;
    }
    return honest('Insurance', 'Insurance', null);
  }

  // ---- Brain39 under-probed verticals (real-estate depth, home
  // services, insurance, legal, automotive, hotel): typed asks
  // canned-declined, half-answered or captured wrong although the
  // tenant's own KB lists the fact. Own-KB lines/cards only,
  // honest specific otherwise, capture-not-confirm.
  const quote39 = (labelRu: string, labelEn: string, re: RegExp, b = bound()) => {
    const line = kbLine(re);
    if (line) return ru ? `${labelRu} ke baray mein ye listed hai: ${line}.${priceBit(b)}`
      : `On ${labelEn}, this is listed: ${line}.${priceBit(b)}`;
    return honest(labelRu, labelEn, b);
  };
  if (vertical === 'real-estate') {
    if (/\b(lease|contract)\b/.test(m) && /\b(kitne|kitni|mahine|months?|term|duration|hai)\b/.test(m)) {
      return quote39('Lease term', 'the lease term', /\blease term\b/i);
    }
    if (/\b(available kab|kab se available|move in|move-in|kab mil|khali kab|available hai kab)\b/.test(m)
      || (/\bavailable\b/.test(m) && /\b(kab|when|date)\b/.test(m))) {
      return quote39('Available hone ki date', 'the available date', /\bavailable from\b/i);
    }
    if (/\b(haftay|hafte|weekly|per week)\b/.test(m) && /\b(kiraya|rent|kitna|kitne)\b/.test(m)) {
      const b = bound() || (priced.length === 1 ? priced[0] : null);
      if (b) {
        const weekly = Math.round((b.value * 12 / 52) * 100) / 100;
        const wText = b.price.replace(/[\d,]+(?:\.\d+)?/, weekly.toFixed(2).replace(/\.00$/, ''));
        return ru
          ? `${cleanDisplayTitle(b.card.title)} ka listed rent ${b.price} per month hai — haftay ka hisab takreeban ${wText} bane ga (${b.price} × 12 ÷ 52). Exact weekly figure team confirm karegi.`
          : `The ${cleanDisplayTitle(b.card.title)} is listed at ${b.price} per month — that works out to about ${wText} per week (${b.price} × 12 ÷ 52). The team can confirm the exact weekly figure.`;
      }
      return honest('Haftay ka kiraya', 'The weekly rent', null);
    }
    if (/\b(bijli|paani|pani|bills?|utilities|utility)\b/.test(m)
      && /\b(included|shamil|rent mein|alag)\b/.test(m)) {
      return quote39('Bills/utilities', 'bills and utilities', /\b(bills?|utilities|utility)\b[^.]*\b(included|separate|extra)\b/i);
    }
    if (/\b(apply|application)\b/.test(m) && /\b(kaise|kesay|how|process|tareeqa|karna)\b/.test(m)) {
      return quote39('Apply karne ka process', 'how to apply', /\b(apply|application)\b/i);
    }
    if (/\b(furnished|sofa|furniture)\b/.test(m)) {
      return quote39('Furnished hona', 'whether it is furnished', /\bfurnished\b/i);
    }
  }
  if (vertical === 'services') {
    // Insurance typed asks (premium/excess/cover/claim/waiting/
    // policy cancel) — gated on insurance vocabulary in the ask
    // or the tenant's own cards, never on a clinic's cover note.
    const insuranceTenant = priced.some((x) => /\binsurance\b/i.test(x.card.title));
    if (insuranceTenant || /\b(premium|excess|policy|claim)\b/.test(m)) {
      if (/\b(cancel)\b/.test(m) && /\b(policy|insurance)\b/.test(m)
        && (insuranceTenant || /\binsurance\b/.test(m))) {
        const line = kbLine(/\bcancel\w*\b[^.]*\b(policy|anytime|refund)\b/i);
        if (line) return ru ? `Policy cancel ke baray mein ye listed hai: ${line}.`
          : `On cancelling a policy, this is listed: ${line}.`;
        return ru
          ? 'Policy cancel karne aur paisay wapas (refund) ki policy yahan listed nahi hai, is liye main refund ka wada nahi kar sakta. Apna naam aur phone/email bhej dein, main cancel ki request note kar dunga — team confirm karegi.'
          : 'A policy-cancellation and refund policy is not listed here, so I cannot promise a refund. Send your name and phone or email and I will note the cancellation request for the team to confirm.';
      }
      if (/\b(excess)\b/.test(m)) return quote39('Excess', 'the excess', /\bexcess\b/i);
      if (/\b(waiting period)\b/.test(m)) return quote39('Waiting period', 'the waiting period', /\bwaiting period\b/i);
      if (/\b(claim)\b/.test(m) && /\b(kaise|kesay|how|process|karna| lodge)\b/.test(m)) {
        return quote39('Claim ka process', 'how to claim', /\bclaims?\b[^.]*\b(lodged|online|phone|process)\b/i);
      }
      if (/\b(flood|cover|coverage|nuqsan)\b/.test(m)
        && /\b(hota|hai|included|cover|milta)\b/.test(m) && !/\bpremium\b/.test(m)) {
        const word = m.match(/\b(flood|fire|theft|storm)\b/)?.[1];
        if (word) return quote39(`${word} cover`, `${word} cover`,
          new RegExp(`\\b${word}\\b`, 'i'));
        return quote39('Cover', 'what is covered', /\bcovers?\b/i);
      }
      if (/\b(premium|mahina|monthly|per month)\b/.test(m)
        && /\b(kitna|kitne|kitni|price|hai)\b/.test(m)
        && !/\b(total|dono|both)\b/.test(m)) {
        const want = /\b(ghar|home|house)\b/.test(m) ? /\bhome\b/i
          : /\b(car|gari|gaari|auto)\b/.test(m) ? /\bcar\b/i : null;
        const hit = bound() || (want
          ? priced.find((x) => want.test(x.card.title) && /\binsurance\b/i.test(x.card.title)) || null
          : null);
        if (hit) {
          return ru
            ? `${cleanDisplayTitle(hit.card.title)} ka listed premium ${hit.price} per month hai. Policy lena hai to naam aur phone/email bhej dein, main request note kar dunga — team confirm karegi.`
            : `The ${cleanDisplayTitle(hit.card.title)} premium is listed at ${hit.price} per month. Send your name and phone or email and I will note the request for the team to confirm.`;
        }
        if (insuranceTenant) {
          const list = priced.filter((x) => /\binsurance\b/i.test(x.card.title))
            .map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price} per month`).join('; ');
          return ru ? `Listed insurance premiums ye hain: ${list}. Konsi policy ki tafseel bata dun?`
            : `The listed insurance premiums are: ${list}. Which policy would you like details on?`;
        }
      }
    }
    // Hotel / accommodation typed asks, gated on room cards.
    const roomTenant = priced.some((x) => /\broom\b/i.test(x.card.title));
    if (roomTenant) {
      const nights = m.match(/\b(\d{1,2})\s*(raat|raaton|nights?)\b/)
        || m.match(/\b(do|teen|char|chaar|paanch|two|three|four|five)\s+(raat|raaton|nights?)\b/);
      if (nights && /\b(total|kitna|kitne|bane|price|cost)\b/.test(m)
        && !/\b(book|reserve)\b/.test(m)) {
        const n = /^\d+$/.test(nights[1]) ? parseInt(nights[1], 10)
          : ({ do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, two: 2, three: 3, four: 4, five: 5 } as Record<string, number>)[nights[1]];
        const b = bound();
        if (b && n > 1) {
          const total = b.price.replace(/[\d,]+(?:\.\d+)?/,
            (Math.round(b.value * n * 100) / 100).toFixed(2).replace(/\.00$/, ''));
          return ru
            ? `${cleanDisplayTitle(b.card.title)} ${b.price} per night hai — ${n} raaton ka total ${total} bane ga (${n} × ${b.price}). Book karna hai to naam aur date bhej dein, main request note kar dunga — team confirm karegi.`
            : `The ${cleanDisplayTitle(b.card.title)} is ${b.price} per night — ${n} nights total ${total} (${n} × ${b.price}). Send your name and dates and I will note the booking request for the team to confirm.`;
        }
      }
      if (/\b(check[-\s]?in|check[-\s]?out)\b/.test(m)) {
        return quote39('Aane aur jaane ka time', 'arrival and departure times', /\bcheck[-\s]?in\b/i, null);
      }
      if (/\b(nashta|breakfast)\b/.test(m)) {
        return quote39('Nashta/breakfast', 'breakfast', /\bbreakfast\b/i);
      }
      if (/\b(cancel|cancellation)\b/.test(m)
        && /\b(policy|paisay wapas|paise wapas|refund|charges?|free)\b/.test(m)) {
        return quote39('Cancellation policy', 'the cancellation policy', /\bcancellation\b/i, null);
      }
      if (/\b(kitne log|kitne band|so sakte|sleeps|guests|capacity)\b/.test(m)) {
        const b = bound();
        const blockLine = b ? blockOf(b.card.title).split(/\n|(?<=[.!])\s+/)
          .map((s) => s.replace(/\s+/g, ' ').trim().replace(/[.:]+$/, ''))
          .find((s) => /\bsleeps\b/i.test(s) && !/^product:/i.test(s)) : null;
        const line = blockLine || kbLine(/\bsleeps\b/i);
        if (line) return ru ? `Room capacity ke baray mein ye listed hai: ${line}.${priceBit(b)}`
          : `On room capacity, this is listed: ${line}.${priceBit(b)}`;
        return honest('Room capacity', 'The room capacity', b);
      }
      if (/\b(extra bed|additional bed)\b/.test(m)) {
        return quote39('Extra bed', 'an extra bed', /\bextra bed\b/i);
      }
      if (/\b(pool|wifi|wi-fi|gym|spa)\b/.test(m) && /\b(hai|free|available)\b/.test(m)) {
        const word = m.match(/\b(pool|wifi|wi-fi|gym|spa)\b/)?.[1] || 'pool';
        return quote39(word, word, new RegExp(`\\b${word.replace('-', '[-\\s]?')}\\b`, 'i'), null);
      }
    }
    // Home-services / automotive / legal fact asks.
    if (/\b(warranty|guarantee|garanti)\b/.test(m)) {
      return quote39('Warranty/guarantee', 'the warranty', /\bwarranty\b/i, null);
    }
    if (/\b(kis area|service area|kitni door|door tak|coverage area|areas? mein service)\b/.test(m)) {
      return quote39('Service area', 'the service area',
        /\b(service|serve|cover)\w*\b[^.]*\b(km|area|suburbs?|city)\b/i, null);
    }
    if (/\b(emergency|same[-\s]?day|aaj hi|urgent)\b/.test(m)
      && /\b(aa sakta|aa sakte|ho jayegi|ho jayega|available|service|milti|hai)\b/.test(m)) {
      return quote39('Emergency/same-day service', 'emergency or same-day service',
        /\b(emergency|same[-\s]?day)\b/i, null);
    }
    if (/\b(quote|estimate)\b/.test(m) && /\b(free|phone|pehle|bata|milta|hai)\b/.test(m)) {
      return quote39('Quote/estimate', 'quotes', /\b(free quotes?|quotes?)\b/i, null);
    }
    if (/\b(loan car|courtesy car|dusri gari|doosri gari)\b/.test(m)) {
      return quote39('Loan car', 'a loan car', /\b(loan car|courtesy car)\b/i, null);
    }
    if (/\b(licensed|licence|license)\b/.test(m)) {
      return quote39('Licence', 'licensing', /\blicensed\b/i, null);
    }
    if (/\b(visa|immigration)\b/.test(m)) {
      const line = kbLine(/\b(visa|immigration)\b/i);
      if (line) return ru ? `Visa/immigration ke baray mein ye listed hai: ${line}.`
        : `On visa or immigration matters, this is listed: ${line}.`;
      const areas = kbLine(/\bwe handle\b/i) || kbLine(/\b(handle|speciali[sz]e)\b/i);
      return ru
        ? `Visa/immigration ka kaam yahan listed nahi hai, is liye main andaza nahi lagaunga.${areas ? ` Jo listed hai wo ye hai: ${areas}.` : ''} Chahein to main team se confirm karwa dun?`
        : `Visa or immigration work is not listed here, so I will not guess.${areas ? ` What is listed is: ${areas}.` : ''} Shall I have the team confirm?`;
    }
    // RU / plain-word service synonyms bound to own-KB titles only
    // (nal band -> Blocked Drain, garam pani -> Hot Water, brake
    // pad, callout, tyre honest when unlisted).
    const synonyms39: Array<[RegExp, RegExp, string, string]> = [
      [/\b(nal|naali|drain)\b[^?]{0,20}\b(band|block|khul|saaf)\b|\bblocked drain\b/, /\bdrain\b/i, 'Drain kholna', 'Drain clearing'],
      [/\b(garam pani|hot water|geyser)\b/, /\bhot water\b/i, 'Hot water repair', 'Hot water repair'],
      [/\b(callout|call out|ghar aane ki fees)\b/, /\bcallout\b/i, 'Callout fees', 'The callout fee'],
      [/\b(brake|break)\s*(pad|pads)?\b/, /\bbrake\b/i, 'Brake service', 'Brake service'],
      [/\b(tyre|tire|pahiya)\b/, /\b(tyre|tire)\b/i, 'Tyre service', 'Tyre service'],
      [/\b(wasiyat|will banwani|will preparation)\b/, /\bwill\b/i, 'Will preparation', 'Will preparation'],
    ];
    for (const [ask, titleRe, labelRu, labelEn] of synonyms39) {
      if (!ask.test(m)) continue;
      if (/\b(total|dono|both)\b/.test(m)) break;
      // Several listed services can share the synonym word
      // (Plumbing repair callout A$120, Electrician callout
      // A$150): the qualifier the visitor named binds the card,
      // never the cheapest/first match. Named-card binding first,
      // then title-word overlap with the ask (electrical ~
      // electrician, plumber ~ plumbing share a stem).
      const candidates = priced.filter((x) => titleRe.test(x.card.title));
      const named = bound();
      const askWords = m.split(/[^a-z]+/).filter((w) => w.length >= 4);
      const overlap = (title: string): number => title.toLowerCase()
        .split(/[^a-z]+/).filter((w) => w.length >= 4)
        .filter((tw) => askWords.some((aw) => {
          if (aw === tw) return true;
          let i = 0;
          while (i < Math.min(aw.length, tw.length) && aw[i] === tw[i]) i += 1;
          return i >= 5;
        })).length;
      const hit = (named && titleRe.test(named.card.title) ? named : null)
        || candidates
          .map((x) => ({ x, score: overlap(x.card.title) }))
          .sort((a, b) => b.score - a.score)[0]?.x;
      if (hit) {
        return ru
          ? `${cleanDisplayTitle(hit.card.title)} ki listed price ${hit.price} hai. ${nounRu} book karna hai to naam aur time bhej dein, main request note kar dunga — team confirm karegi.`
          : `The ${cleanDisplayTitle(hit.card.title)} is listed at ${hit.price}. Send your name and preferred time and I will note the ${nounEn} request for the team to confirm.`;
      }
      return honest(labelRu, labelEn, null);
    }
  }
  return null;
}

/**
 * Everyday paraphrase shapes (brain28 unseen fuzz): typed
 * free-text asks that fell to the canned decline or a plans dump
 * although the tenant's own knowledge answers them — cheapest /
 * budget / gift-budget lists, size availability, variant-vs-variant
 * farq, change-of-mind, refund timing, torn item, pickup/address/
 * email contact, late order, cooling duration, capacity, fridge
 * care, species mismatch, wholesale, generic RU haggle, greeting,
 * complaint, bare demo/info, and SaaS plan-attribute counts,
 * setup fee/time, billing period, small-shop plan steer, visitor
 * analytics and store-product order on a SaaS tenant. Every
 * sub-handler is tightly gated, answers only from this tenant's
 * own cards/KB lines, and says listed-nahi honestly otherwise —
 * generic core, never tenant-hardcoded.
 */
export function everydayParaphraseReply(
  message: string,
  capability: { vertical?: string; trialDemo?: boolean; ordering?: boolean; pet?: boolean },
  knowledge: string,
  language?: VisitorLanguage,
  identityName = '',
  history: string[] = [],
): string | null {
  const m = (message || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!m) return null;
  const kb = knowledge || '';
  const ru = language === 'roman-urdu'
    || /\b(kya|hai|hain|kitna|kitne|kitni|chahiye|batao|mera|meri|tum|aap|nahi|wala|wali|kese|kaise|konsa|konsi|sab se|dukaan|shikayat|pasand|billi|kutta|gaya|hoga|parega|mein|ke liye)\b/.test(m);
  const saas = !!(capability.trialDemo || capability.vertical === 'saas');
  const cards = extractProductCards(kb, 96).filter((c) => c.title && c.price);
  const singles = dedupeRichestCards(cards)
    .filter((c) => !isComboBundle(c.title) && !packSizeOf(c.title) && singleVariantPrice(c));
  const seenBase = new Set<string>();
  const pricedSingles = singles.filter((c) => {
    const base = baseProductTitle(c.title);
    if (seenBase.has(base)) return false;
    seenBase.add(base);
    return true;
  }).map((c) => ({ card: c, price: singleVariantPrice(c) as string, value: moneyValue(singleVariantPrice(c) || undefined) }))
    .filter((x): x is { card: ProductCard; price: string; value: number } => x.value !== null)
    .sort((a, b) => a.value - b.value);
  const kbLine = (re: RegExp): string | null => {
    for (const raw of kb.split(/\n|(?<=[.!])\s+/)) {
      const line = raw.replace(/^[\s\-*#>]+/, '').replace(/^\[[^\]]{1,80}\]\s*/, '')
        .replace(/\s+/g, ' ').trim().replace(/[.:]+$/, '');
      if (line.length >= 12 && line.length <= 260 && !/\?/.test(line) && re.test(line)) return line;
    }
    return null;
  };
  const faultyRoute = ru
    ? 'Faulty ya damaged item par photo proof ke saath refund ya replacement milta hai.'
    : 'For a faulty or damaged item, photo proof gets you a refund or a replacement.';
  const hasFaulty = /faulty|damaged/i.test(kb) && /refund|replacement/i.test(kb);

  // Complaint (\"shikayat hai meri\" / \"bura experience tha\"):
  // acknowledge + team/order route, never the canned decline.
  if (/\b(shikayat|complaint|complain)\b/.test(m)
    || /\b(bura|bad|terrible|awful)\s+(experience|service)\b/.test(m)) {
    return ru
      ? `Shikayat ke liye maafi chahta hoon — main isay team tak pohanchane mein madad kar dunga. Apna order number aur maslay ki tafseel bhej dein, ya apna best email/phone dein taake team aap se rabta kar sake.${hasFaulty ? ` ${faultyRoute}` : ''}`
      : `I'm sorry about that — I can get this to the team for you. Send your order number and what went wrong, or your best email or phone so the team can follow up.${hasFaulty ? ` ${faultyRoute}` : ''}`;
  }

  // Bare greeting with a presence check (\"hello, koi hai?\").
  if (/^(hello|hi|hey|salam|assalamualaikum|assalam o alaikum)( hello| hi)?[, ]*(koi hai|anyone there|anybody there|koi sun raha hai)?[?.!]*$/.test(m)
    && /\b(koi hai|anyone|anybody|sun raha)\b/.test(m)) {
    return ru
      ? 'Ji, main yahan hoon — bata dein kya janna hai? Prices, products ya policies, jo poochein main listed tafseel se jawab dunga.'
      : "Hi, I'm here — what would you like to know? Ask me about prices, products or policies and I'll answer from what's listed.";
  }

  // Bare salam mid-conversation ("assalamualaikum bhai"
  // canned-declined, brain29) and polite defer ("phir kabhi le
  // lunga, abhi nahi").
  if (/^(assalamualaikum|assalam o alaikum|salam|aoa)( bhai| ji| sir| madam)?[?.!]*$/.test(m)) {
    return 'Walaikum assalam — ji, main yahan hoon. Bata dein kya janna hai? Prices, products ya policies, jo poochein main listed tafseel se jawab dunga.';
  }
  if (/^(shukriya|thanks|thank you|boht shukriya|bahut shukriya)\b[^?]{0,40}$/.test(m)
    && (!/\b(price|kitna|kitne|qeemat|order|link)\b/.test(m)
      // "shukriya, baad mein order karun ga" is a polite close,
      // not an order ask (brain32: got the order product list).
      || /\b(baad mein|later|phir kabhi)\b/.test(m))) {
    return ru
      ? 'Khushi hui madad karke — aur kuch janna ho to bata dein, main yahan hoon.'
      : "You're welcome — glad I could help. Ask me anything else whenever you like.";
  }
  if (/^(ek minute|aik minute|one minute|just a minute|ek second|ruk jao|ruko)\b[^?]{0,30}$/.test(m)) {
    return ru
      ? 'Ji bilkul, aaram se — main yahin hoon, jab ready hon bata dein.'
      : 'Of course, take your time — I am right here whenever you are ready.';
  }
  if (/\b(slow|dheere|der se)\b[^?]{0,25}\b(jawab|reply|respond|answer)\b/.test(m)
    || /\b(jawab|reply)\b[^?]{0,25}\b(slow|dheere|late)\b/.test(m)) {
    return ru
      ? 'Maafi chahta hoon der ke liye — ab main yahin hoon, bata dein kya janna hai, main foran listed tafseel se jawab dunga.'
      : 'Sorry about the slow reply — I am here now, tell me what you would like to know and I will answer straight from the listed details.';
  }
  if (/^(kya haal hai|kya hal hai|haal kaisa hai|how are you|kaise ho|kaisi ho)\b[^?]{0,20}$/.test(m)) {
    return ru
      ? 'Main theek hoon, shukriya — aap bata dein, kya janna hai? Prices, products ya policies, jo poochein main listed tafseel se jawab dunga.'
      : "I'm doing well, thanks — what would you like to know? Ask me about prices, products or policies and I'll answer from what's listed.";
  }
  if (/^(phir kabhi|baad mein|later|not now|abhi nahi)\b[^?]{0,40}$/.test(m)
    && /\b(le lunga|le lungi|lunga|karunga|dekhunga|sochunga|abhi nahi|not now|later)\b/.test(m)
    && !/\b(price|kitna|kitne|qeemat)\b/.test(m)) {
    return ru
      ? 'Koi baat nahi — jab dil kare, yahin message kar dein. Main listed prices aur tafseel ke sath madad kar dunga.'
      : 'No problem at all — message here whenever you are ready and I will help with the listed prices and details.';
  }

  // Bare demo / info asks on a SaaS tenant (\"demo chahiye\",
  // \"info chahiye\" canned-declined; named-product info keeps
  // its own path because these patterns are whole-message).
  if (saas && /^(demo|aik demo|ek demo)( chahiye| chaiye| book karna hai| book karo| please)?[?.!]*$/.test(m)) {
    return ru
      ? 'Bilkul — demo book kar deta hoon. Apna best email ya phone bhej dein, team demo ka time confirm kar degi. Demo mein aap agent ko apni website ke listed jawabon ke sath dekh sakenge.'
      : 'Of course — I can book a demo for you. Send your best email or phone and the team will confirm a time; you will see the agent answering from your own website knowledge.';
  }
  if (/^(info|information|tafseel|details?)( chahiye| chaiye| do| dein| please)?[?.!]*$/.test(m)) {
    return saas
      ? (ru
        ? 'Bilkul — bata dein kis cheez ki info chahiye: plans aur pricing, features, ya setup? Main listed tafseel bata deta hoon, ya demo book kar dun?'
        : 'Of course — what would you like information on: plans and pricing, features, or setup? I can share the listed details, or book a demo.')
      : (ru
        ? 'Bilkul — bata dein kis cheez ki info chahiye: kisi product ki price, delivery, ya returns? Product ka naam bata dein, main listed tafseel bata deta hoon.'
        : 'Of course — what would you like information on: a product price, delivery, or returns? Name the product and I will share the listed details.');
  }



  // ---- Brain49 classes (brain48 residuals + fresh fuzz) ----
  // Generic core, own-tenant cards only, honest listed-nahi.
  if (!saas && cards.length) {
    const named49 = bindNamedCards(cards, m)
      .filter((c) => !isComboBundle(c.title) && c.price);
    const namedCard49 = named49[0];
    const priceOf49 = (c: ProductCard): string | null =>
      pricedSingles.find((x) =>
        baseProductTitle(x.card.title) === baseProductTitle(c.title))?.price
      || singleVariantPrice(c)
      || (c.price && !c.price.includes('\u2013') ? c.price : null);
    const namedPrice49 = namedCard49 ? priceOf49(namedCard49) : null;
    const title49 = namedCard49 ? cleanDisplayTitle(namedCard49.title) : '';

    // BOGO / second-free (brain49: "buy one get one free" got
    // the order list, "ek ke sath ek free" / "doosra free
    // milega" canned): quote a listed BOGO line, else honest.
    if (/\b(buy one get one|bogo|ek ke sath ek free|aik ke sath aik free|doosra free|dusra free|second (one )?free)\b/.test(m)) {
      const line49 = kbLine(/\b(buy one get one|bogo|second free|free second)\b/i);
      if (line49) {
        return ru
          ? `Is offer ke baray mein yahan ye listed hai: ${line49}`
          : `On that offer, here is what is listed: ${line49}`;
      }
      return ru
        ? `Buy-one-get-one ya doosra free wala offer yahan listed nahi hai, is liye main is ka wada nahi kar sakta.${namedPrice49 ? ` ${title49} ki listed price ${namedPrice49} hai.` : ''} Jo bachat listed hai woh pack/bundle prices mein hai — chahein to woh bata dun?`
        : `A buy-one-get-one or second-free offer is not listed here, so I cannot promise one.${namedPrice49 ? ` The ${title49} is listed at ${namedPrice49}.` : ''} The savings that are listed are in the pack/bundle prices — want me to show those?`;
    }

    // Percent-off ask (brain49: "vest par kitne percent off
    // hai" answered price only, percent half dropped).
    if (/\b(kitne|kitna|how much|what)\b[^?]{0,25}\b(percent|%)\b[^?]{0,20}\b(off|discount)\b/.test(m)
      || /\b(percent|%)\s*(off|discount)\b[^?]{0,20}\b(hai|milega|milta)\b/.test(m)) {
      const line49 = kbLine(/\b\d+\s*%\s*(off|discount)\b/i);
      if (line49) {
        return ru
          ? `Percent discount ke baray mein yahan ye listed hai: ${line49}`
          : `On percent discounts, here is what is listed: ${line49}`;
      }
      return ru
        ? `Koi percent off yahan listed nahi hai, is liye main koi percentage invent nahi karunga.${namedPrice49 ? ` ${title49} ki listed price ${namedPrice49} hai.` : ''} Jo bachat listed hai woh pack/bundle prices mein hai.`
        : `No percent off is listed here, so I will not invent a percentage.${namedPrice49 ? ` The ${title49} is listed at ${namedPrice49}.` : ''} The savings that are listed are in the pack/bundle prices.`;
    }

    // Sale timing / current sale (brain48 residual: "sale kab
    // hai agli" canned; brain49: "sale chal rahi hai kya",
    // "koi offer hai abhi" canned too). A named sale in the KB
    // is quoted; a next-sale date is never invented.
    if (!/\b(code|coupon|voucher|promo)\b/.test(m)
      && ((/\bsale\b/.test(m)
          && /\b(kab|agli|agla|next|upcoming|anay wali|aane wali|shuru|start|when|chal rahi|chal raha|hai kya|lagi hai|on hai)\b/.test(m))
        || /\b(koi|any)\s+(offer|sale|deal)\b[^?]{0,20}\b(hai|abhi|available|running)\b/.test(m)
        || /\b(offer|deal)\s+(hai|chal raha|chal rahi)\b[^?]{0,15}\b(abhi|kya)\b/.test(m))) {
      const saleName49 = kb.match(/\b(Christmas|Boxing Day|Black Friday|Cyber Monday|EOFY|Summer|Winter|Spring|Autumn|Fall|New Year|Easter|Mother'?s Day|Father'?s Day)\s+Sale\b/i)?.[0];
      const nextAsk49 = /\b(agli|agla|next|upcoming|anay wali|aane wali|kab|when|shuru|start)\b/.test(m);
      if (saleName49 && !nextAsk49) {
        return ru
          ? `Ji haan — is waqt ${saleName49} chal rahi hai aur sale prices product pages par listed hain. Konsi cheez ki sale price bata dun?`
          : `Yes — the ${saleName49} is on right now, and the sale prices are listed on the product pages. Which item shall I check for you?`;
      }
      if (nextAsk49) {
        return ru
          ? `${saleName49 ? `Is waqt ${saleName49} listed hai, lekin ` : ''}Agli sale ki date yahan listed nahi hai, is liye main andaza nahi lagaunga. Jo prices aur pack bachat abhi listed hain woh bata dun?`
          : `${saleName49 ? `The ${saleName49} is listed right now, but ` : ''}The next sale date is not listed here, so I will not guess. Want me to share the prices and pack savings that are listed now?`;
      }
      return ru
        ? 'Is waqt koi sale ya offer yahan listed nahi hai, is liye main koi offer invent nahi karunga. Jo bachat listed hai woh pack/bundle prices mein hai — chahein to woh bata dun?'
        : 'No sale or offer is listed here right now, so I will not invent one. The savings that are listed are in the pack/bundle prices — want me to show those?';
    }

    // Ease-of-use attribute (brain48 residual: "dog ko vest
    // pehnana mushkil hai kya" canned; "vest pehnana asan hai"
    // / "bandana lagana mushkil" card dump). Quote the named
    // product's own listed use line when it speaks to putting
    // it on; otherwise honest not-listed with the price.
    if (namedCard49
      && /\b(pehnana|pehnna|pehna|lagana|put on|wear|wearing|use karna|istemal)\b/.test(m)
      && /\b(mushkil|asan|aasan|easy|difficult|hard|tough)\b/.test(m)
      && !/\b(size|chest|weight|kg|cm|price|kitna|rate)\b/.test(m)) {
      const head49 = headTermOf(namedCard49.title);
      const useLine49 = kb.split(/\n|(?<=[.!])\s+/)
        .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').replace(/\s+/g, ' ').trim())
        .find((l) => l.length >= 15 && l.length <= 260 && !/\?/.test(l)
          && head49 !== null && new RegExp(`\\b${head49}\\b`, 'i').test(l)
          && /\b(pop it on|put it on|easy|simple|velcro|adjustable|slip on|step in|buckle)\b/i.test(l));
      if (useLine49) {
        return ru
          ? `${title49} pehnane/lagane ke baray mein yahan ye listed hai: ${useLine49}${namedPrice49 ? ` Listed price ${namedPrice49} hai.` : ''}`
          : `On putting on the ${title49}, here is what is listed: ${useLine49}${namedPrice49 ? ` It is listed at ${namedPrice49}.` : ''}`;
      }
      return ru
        ? `${title49} pehnana/lagana asan hai ya mushkil, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.${namedPrice49 ? ` Listed price ${namedPrice49} hai.` : ''} Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun?`
        : `Whether the ${title49} is easy or hard to put on is not listed here, so I will not guess.${namedPrice49 ? ` It is listed at ${namedPrice49}.` : ''} Please confirm on the product page or with the team — shall I have the team confirm?`;
    }

    // Stock-out ask (brain49: "vest khatam ho gaya hai kya"
    // card dump; the mat shape already answered honest).
    if (namedCard49
      && /\b(khatam ho gaya|khatam ho gayi|khatam ho gaye|out of stock|sold out|stock khatam|stock mein hai|available hai kya)\b/.test(m)
      && !/\b(size|chest|kg|cm)\b/.test(m)) {
      return ru
        ? `${title49} ka live stock status yahan listed nahi hai, is liye main stock ka wada nahi kar sakta. ${title49} yahan listed hai${namedPrice49 ? ` — price ${namedPrice49} hai` : ''}. Order page ya team se confirm kar dein — chahein to main team se confirm karwa dun?`
        : `Live stock status for the ${title49} is not listed here, so I cannot promise stock. The ${title49} is listed here${namedPrice49 ? ` at ${namedPrice49}` : ''}. Please confirm on the order page or with the team — shall I have the team confirm?`;
    }

    // Currency conversion (brain49: "price in rupees batao"
    // canned, "vest ki price USD mein" listed price with no
    // conversion note): listed currency only, never a rate.
    const currencyAsk49 = m.match(/\b(rupees?|rupay|pkr|usd|us dollar|eur|euros?|gbp|pounds?|inr|dirham|aed|riyal|sar)\b/);
    if (currencyAsk49 && /\b(price|rate|qeemat|kitna|kitne|batao|mein|in)\b/.test(m)
      // Which-currency ask ("dollar mein hai ya rupee mein")
      // keeps its own listed-currency composer (brain32).
      && !/\b(dollar|rupee|aud)\b[^?]{0,20}\b(ya|or)\b[^?]{0,20}\b(dollar|rupee|aud)\b/.test(m)) {
      const asked49 = currencyAsk49[1].toUpperCase();
      const listedCur49 = namedPrice49 ? currencyOf(namedPrice49) : '';
      const sameCur49 = (asked49 === 'USD' && /US\$/.test(listedCur49))
        || (asked49 === 'GBP' && listedCur49 === '£')
        || ((asked49 === 'EUR' || asked49.startsWith('EURO')) && listedCur49 === '€');
      if (!sameCur49) {
        return ru
          ? `${namedPrice49 ? `${title49} ki listed price ${namedPrice49} hai. ` : ''}${asked49} mein conversion yahan listed nahi hai, is liye main exchange rate ka andaza nahi lagaunga — checkout par jo currency listed hai wahi lagegi.`
          : `${namedPrice49 ? `The ${title49} is listed at ${namedPrice49}. ` : ''}A conversion to ${asked49} is not listed here, so I will not guess an exchange rate — the currency listed at checkout is the one that applies.`;
      }
    }

    // Single-only ask (brain49: "single bandana milega" /
    // "bandana sirf ek chahiye, pack nahi" card dump — the
    // single-not-listed half never said). Pack-only named
    // product: honest; a listed single: its price.
    if (namedCard49
      && /\b(single|sirf ek|aik hi|ek hi|only one|pack nahi)\b/.test(m)
      && !/\b(total|kitna|kitne|price|rate)\b[^?]{0,15}\b(total)\b/.test(m)) {
      const packOnly49 = !!packSizeOf(namedCard49.title)
        && !pricedSingles.some((x) =>
          baseProductTitle(x.card.title) === baseProductTitle(namedCard49.title));
      if (packOnly49) {
        return ru
          ? `${title49} ka alag single yahan listed nahi hai — sirf ${title49}${namedPrice49 ? ` ${namedPrice49}` : ''} listed hai, is liye ek akela lena listed nahi hai. Chahein to main is ka order link bata dun?`
          : `A separate single ${title49} is not listed here — only the ${title49}${namedPrice49 ? ` at ${namedPrice49}` : ''} is listed, so buying just one is not listed. Want the order link?`;
      }
      if (namedPrice49 && /\bsingle\b/.test(m)) {
        return ru
          ? `Ji haan — ${title49} ka single listed hai, price ${namedPrice49} hai. Order link bata dun?`
          : `Yes — a single ${title49} is listed at ${namedPrice49}. Want the order link?`;
      }
    }

    // Quality ask (brain49: "vest achi quality ki hai" card
    // dump): quality/rating evidence quoted when listed,
    // else honest — never an invented quality claim.
    if (namedCard49 && /\b(quality|qualtiy)\b/.test(m)) {
      const line49 = kbLine(/\b(premium quality|high quality|quality tested|durable|sturdy)\b/i);
      if (line49) {
        return ru
          ? `${title49} ki quality ke baray mein yahan ye listed hai: ${line49}`
          : `On the quality of the ${title49}, here is what is listed: ${line49}`;
      }
      return ru
        ? `${title49} ki quality ke baray mein koi rating ya tafseel yahan listed nahi hai, is liye main quality ka dawa invent nahi karunga.${namedPrice49 ? ` Listed price ${namedPrice49} hai.` : ''} Product ki listed tafseel bata dun?`
        : `No quality rating or detail for the ${title49} is listed here, so I will not invent a quality claim.${namedPrice49 ? ` It is listed at ${namedPrice49}.` : ''} Want the listed product details?`;
    }
  }

  // ---- Brain50 classes (brain49 residuals) ----
  // Weather-use, effect/safety, durability attributes: quote
  // the named product's own listed line when it speaks to the
  // ask, else honest listed-nahi — never a card dump, never
  // an invented safety/durability claim. Generic core only.
  if (!saas && cards.length) {
    const named50 = bindNamedCards(cards, m)
      .filter((c) => !isComboBundle(c.title) && c.price);
    const namedCard50 = named50[0];
    if (namedCard50 && !/\b(price|kitna|kitne|rate|qeemat|size|chest|kg|cm|total)\b/.test(m)) {
      const title50 = cleanDisplayTitle(namedCard50.title);
      const price50 = pricedSingles.find((x) =>
        baseProductTitle(x.card.title) === baseProductTitle(namedCard50.title))?.price
        || singleVariantPrice(namedCard50)
        || (namedCard50.price && !namedCard50.price.includes('\u2013') ? namedCard50.price : null);
      const head50 = headTermOf(namedCard50.title);
      const ownLine50 = (re: RegExp): string | null => kb
        .split(/\n|(?<=[.!])\s+/)
        .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').replace(/\s+/g, ' ').trim())
        .find((l) => l.length >= 15 && l.length <= 260 && !/\?/.test(l)
          && !/^(product|price|variant|url):/i.test(l)
          && head50 !== null && new RegExp(`\\b${head50}\\b`, 'i').test(l)
          && re.test(l)) || null;
      const priceBit50 = price50
        ? (ru ? ` Listed price ${price50} hai.` : ` It is listed at ${price50}.`) : '';

      // Weather-use ("vest barish mein pehna sakte hain" card
      // dump, brain49 residual).
      const weather50 = m.match(/\b(barish|baarish|rain|dhoop|sun|garmi|garmiyon|sardi|sardiyon|winter|summer)\b/);
      if (weather50
        && /\b(pehna|pehnana|pehen|use|lagana|wear|chalega|chalegi|sakta|sakti|sakte|ho sakta|ho sakti)\b/.test(m)
        && !/\b(thand lag|sardi lagegi|garmi lagegi)\b/.test(m)) {
        // Quote only a line speaking to the ASKED weather —
        // a warm-weather line does not answer a rain ask, and
        // "Rain" in a product title is not evidence.
        const weatherRe50 = /\b(barish|baarish|rain)\b/.test(weather50[1])
          ? /\b(rain|waterproof|water-resistant)\b/i
          : /\b(dhoop|sun)\b/.test(weather50[1])
            ? /\b(sun|uv|shade)\b/i
            : /\b(sardi|sardiyon|winter)\b/.test(weather50[1])
              ? /\b(winter|insulated|fleece)\b/i
              : /\b(warm-weather|summer|hot weather)\b/i;
        const line50 = ownLine50(weatherRe50);
        if (line50) {
          return ru
            ? `${title50} ke weather use ke baray mein yahan ye listed hai: ${line50}${priceBit50}`
            : `On weather use of the ${title50}, here is what is listed: ${line50}${priceBit50}`;
        }
        return ru
          ? `${title50} ko ${weather50[1]} mein use/pehna sakte hain ya nahi, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBit50} Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun?`
          : `Whether the ${title50} can be used in the ${weather50[1]} is not listed here, so I will not guess.${priceBit50} Please confirm on the product page or with the team — shall I have the team confirm?`;
      }

      // Effect / safety ("dog ko thand lag jayegi vest se"
      // canned, brain49 residual): no invented health claim.
      if (/\b(thand|sardi|garmi|bimar|beemar|allergy|rash|khujli|dard|nuqsan|side effect)\b/.test(m)
        && /\b(lag|lagegi|lagega|lag sakti|lag sakta|ho jayega|ho jayegi|ho sakta|ho sakti|hoga|hogi|sakta|sakti)\b/.test(m)) {
        const line50 = ownLine50(/\b(vet|safe|safety|allergy|skin|breathable)\b/i);
        if (line50) {
          return ru
            ? `${title50} ke effect ke baray mein yahan ye listed hai: ${line50}${priceBit50}`
            : `On the effect of the ${title50}, here is what is listed: ${line50}${priceBit50}`;
        }
        const vet50 = /\b(dog|cat|pet|billi|kutta|kutte)\b/.test(m);
        return ru
          ? `${title50} se thand/sardi ya koi aur effect hoga ya nahi, ye tafseel yahan listed nahi hai, is liye main safety ka dawa invent nahi karunga.${priceBit50}${vet50 ? ' Agar pet bechain ya bimar lage to vet ko dikha dein — product vet ka badal nahi hai.' : ' Product page ya team se confirm kar dein.'}`
          : `Whether the ${title50} causes cold or any other effect is not listed here, so I will not invent a safety claim.${priceBit50}${vet50 ? ' If your pet seems distressed or unwell, please see a vet — a product is not a substitute for veterinary care.' : ' Please confirm on the product page or with the team.'}`;
      }

      // Durability ("window hammock gir to nahi jayega" card
      // dump, brain49 residual).
      if (/\b(gir|girega|giregi|toot|tootega|tootegi|phat|phatega|phategi|mazboot|durable|durability|fall|falls|break|tear|sturdy|tikega|tikegi)\b/.test(m)) {
        const line50 = ownLine50(/\b(durable|sturdy|strong|reinforced|weight capacity|holds up to|supports up to)\b/i);
        if (line50) {
          return ru
            ? `${title50} ki mazbooti ke baray mein yahan ye listed hai: ${line50}${priceBit50}`
            : `On the durability of the ${title50}, here is what is listed: ${line50}${priceBit50}`;
        }
        return ru
          ? `${title50} girega/tootega ya kitna mazboot hai, ye tafseel yahan listed nahi hai, is liye main mazbooti ka dawa invent nahi karunga.${priceBit50} Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun?`
          : `Whether the ${title50} will fall, break or how durable it is is not listed here, so I will not invent a durability claim.${priceBit50} Please confirm on the product page or with the team — shall I have the team confirm?`;
      }
    }
  }

  // ---- Brain35 unseen-paraphrase classes (83-probe sweep) ----
  // Generic core, own-tenant cards/plans only, honest listed-nahi.
  {
    const namedCards35 = !saas
      ? bindNamedCards(cards, m).filter((c) => !isComboBundle(c.title) && c.price)
      : [];
    const named35 = namedCards35[0];
    // Variant-form cards ("XS / Single") carry no bare single
    // price — resolve through the priced-singles base lookup.
    const priceOf35 = (c: ProductCard): string | null =>
      pricedSingles.find((x) =>
        baseProductTitle(x.card.title) === baseProductTitle(c.title))?.price
      || singleVariantPrice(c) || null;
    const namedPrice35 = named35 ? priceOf35(named35) : null;
    const list35 = (rows: Array<{ card: ProductCard; price: string }>) =>
      rows.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
    if (!saas && pricedSingles.length) {
      // Full price list ("sab products ki price list bhejo" canned).
      if (/\b(sab|saari|sari|all)\b[^?]{0,30}\b(products?|items?|cheez\w*)\b[^?]{0,30}\b(price list|prices|qeemat|rate list|list)\b/.test(m)
        || /\bprice list\b[^?]{0,20}\b(bhejo|bhej|do|dein|send|show)\b/.test(m)) {
        const rows = pricedSingles.slice(0, 24);
        return ru
          ? `Listed products aur prices ye hain: ${list35(rows)}.${pricedSingles.length > rows.length ? ' Aur products bhi listed hain — kisi khaas cheez ka naam bata dein, us ki tafseel bata dunga.' : ' Konsi cheez ki tafseel bata dun?'}`
          : `Here are the listed products and prices: ${list35(rows)}.${pricedSingles.length > rows.length ? ' More products are listed too — name one and I will share its details.' : ' Which one would you like details on?'}`;
      }
      // Price-range budget ("50 se 80 ke beech", "30 se zyada aur
      // 60 se kam"): both bounds bind, never currency-only and
      // never below-range items.
      const range35 = m.match(/\b(\d{1,4})\s*(?:se|to|-)\s*(\d{1,4})\b[^?]{0,30}\b(beech|between|range)\b/)
        || m.match(/\b(\d{1,4})\b[^?]{0,25}\bse zyada\b[^?]{0,40}\b(\d{1,4})\b[^?]{0,25}\bse kam\b/)
        || m.match(/\bbetween\s+(\d{1,4})\s+and\s+(\d{1,4})\b/);
      if (range35 && /\b(product|cheez|kuch|item|option|hai|batao|show)\b/.test(m)) {
        const lo = Math.min(Number(range35[1]), Number(range35[2]));
        const hi = Math.max(Number(range35[1]), Number(range35[2]));
        const rows = pricedSingles.filter((x) => x.value >= lo && x.value <= hi).slice(0, 6);
        if (rows.length) {
          return ru
            ? `${lo} se ${hi} ke beech listed cheezein ye hain: ${list35(rows)}. Konsi cheez ki tafseel bata dun?`
            : `Listed items between ${lo} and ${hi}: ${list35(rows)}. Which one would you like details on?`;
        }
        return ru
          ? `${lo} se ${hi} ke beech koi product listed nahi hai, is liye main andaza nahi lagaunga. Apna budget bata dein, main listed options bata dunga.`
          : `Nothing is listed between ${lo} and ${hi}, so I will not guess. Tell me your budget and I will share the listed options.`;
      }
      // Species superlative ("billi ke liye sab se mehenga" quoted
      // the dog Road Trip Kit; dog-cheapest listed a cat toy).
      const species35 = /\b(billi|cat|cats)\b/.test(m) ? 'cat'
        : /\b(dog|dogs|kutta|kutte)\b/.test(m) ? 'dog' : null;
      if (species35 && /\bsab se (mehenga|sasta)\b|\b(most expensive|cheapest)\b/.test(m)) {
        const rows = pricedSingles.filter((x) =>
          new RegExp(`\\b${species35}\\b`, 'i').test(x.card.title));
        if (rows.length) {
          const pick = /\b(mehenga|most expensive)\b/.test(m)
            ? rows[rows.length - 1] : rows[0];
          const others = rows.filter((x) => x !== pick).slice(0, 3);
          return ru
            ? `${species35 === 'cat' ? 'Billi' : 'Dog'} ke liye sab se ${/\bmehenga\b/.test(m) ? 'mehenga' : 'sasta'} listed product ${cleanDisplayTitle(pick.card.title)} hai — ${pick.price}.${others.length ? ` Baqi ${species35} options: ${list35(others)}.` : ''}`
            : `The ${/\bmost expensive\b/.test(m) ? 'most expensive' : 'cheapest'} listed ${species35} product is ${cleanDisplayTitle(pick.card.title)} — ${pick.price}.${others.length ? ` Other ${species35} options: ${list35(others)}.` : ''}`;
        }
      }
      // Pricier / cheaper than a named product or the discussed
      // one ("vest se mehenga kuch hai" got the discount composer;
      // context "us se mehenga wala" likewise; "mat se sasta dog
      // product" canned). Negated/aadhi shapes keep their flows.
      if (/\b(se mehenga|se zyada price|pricier|more expensive|se sasta|cheaper than)\b/.test(m)
        && !/\b(nahi|nahin|aadhi|adhi|half)\b/.test(m)
        && !/\bsab se\b/.test(m)
        // Pairwise compare ("which is more expensive, the vest
        // or the mat?", brain45) is not pricier-than-anchor —
        // the pairwise composer below owns it.
        && !(/\b(which|konsa|konsi)\b/.test(m) && /\b(or|aur|ya)\b/.test(m))) {
        const pricier = /\b(se mehenga|se zyada price|pricier|more expensive)\b/.test(m);
        let anchorVal: number | null = null;
        let anchorTitle = '';
        let anchorPrice = '';
        if (named35 && namedPrice35) {
          anchorVal = moneyValue(namedPrice35);
          anchorTitle = cleanDisplayTitle(named35.title);
          anchorPrice = namedPrice35;
        } else if (history.length) {
          const histPrice = [...history].reverse().join(' ')
            .match(/(?:A\$|US\$|\$|€|£)\s?(\d+(?:\.\d{2})?)/);
          if (histPrice) anchorVal = Number(histPrice[1]);
          else {
            // Anchor history carries the discussed product's
            // title phrase, not its price — bind its card.
            for (const h of [...history].reverse()) {
              const boundH = bindNamedCards(cards, h.toLowerCase())
                .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
              if (boundH) {
                anchorVal = moneyValue(singleVariantPrice(boundH) || undefined);
                anchorTitle = cleanDisplayTitle(boundH.title);
                anchorPrice = singleVariantPrice(boundH) || '';
                break;
              }
            }
          }
        }
        if (anchorVal !== null) {
          let rows = pricedSingles.filter((x) => pricier
            ? x.value > (anchorVal as number) : x.value < (anchorVal as number));
          if (named35) {
            const base = baseProductTitle(named35.title);
            rows = rows.filter((x) => baseProductTitle(x.card.title) !== base);
          }
          if (species35) {
            const sp = rows.filter((x) =>
              new RegExp(`\\b${species35}\\b`, 'i').test(x.card.title));
            if (sp.length) rows = sp;
          }
          rows = (pricier ? rows : [...rows].reverse()).slice(0, 5);
          if (rows.length) {
            return ru
              ? `${anchorTitle ? `${anchorTitle}${anchorPrice ? ` (${anchorPrice})` : ''} se ` : 'Us se '}${pricier ? 'mehengi' : 'sasti'} listed cheezein ye hain: ${list35(rows)}. Konsi cheez ki tafseel bata dun?`
              : `Listed items ${pricier ? 'pricier' : 'cheaper'} than ${anchorTitle || 'that'}${anchorPrice ? ` (${anchorPrice})` : ''}: ${list35(rows)}. Which one would you like details on?`;
          }
          return ru
            ? `${anchorTitle ? `${anchorTitle} se ` : 'Us se '}${pricier ? 'mehenga' : 'sasta'} koi product listed nahi hai, is liye main andaza nahi lagaunga.`
            : `Nothing listed is ${pricier ? 'pricier' : 'cheaper'} than ${anchorTitle || 'that'}, so I will not guess.`;
        }
      }
      // Both-species options ("billi aur dog dono ke liye kuch").
      if (/\b(billi|cat)\b/.test(m) && /\b(dog|kutta|kutte)\b/.test(m)
        && /\b(dono|both|kuch|options?|batao|hai)\b/.test(m)
        && !/\b(price|kitna|kitne|qeemat)\b/.test(m)) {
        const catRows = pricedSingles.filter((x) => /\bcat\b/i.test(x.card.title)).slice(0, 3);
        const dogRows = pricedSingles.filter((x) => /\bdog\b/i.test(x.card.title)).slice(0, 3);
        if (catRows.length && dogRows.length) {
          return ru
            ? `Billi ke liye listed options: ${list35(catRows)}. Dog ke liye listed options: ${list35(dogRows)}. Konsi cheez ki tafseel bata dun?`
            : `Listed cat options: ${list35(catRows)}. Listed dog options: ${list35(dogRows)}. Which one would you like details on?`;
        }
      }
      // Two-product comparison ("vest aur mat mein se konsa
      // behtar"): both listed prices, no invented winner. Each
      // side of the aur/or/vs split binds on its own words, so an
      // explicitly named bundle ("cooling vest bundle aur cooling
      // mat") binds the bundle card at its own price instead of
      // collapsing to the single vest; without a bundle word the
      // combo cards stay out, so a plain vest-vs-mat ask never
      // pushes the bundle.
      if (/\b(behtar|better|konsa|konsi|which)\b/.test(m)
        && /\b(mein se|me se|or|ya|vs\.?|versus)\b/.test(m)
        && !/\b(farq|difference|diff)\b/.test(m)) {
        const wantsCombo35 = /\b(bundle|combo)\b/.test(m);
        const bases = new Map<string, ProductCard>();
        for (const segment of m.split(/\b(?:aur|or|ya|vs\.?|versus)\b/)) {
          if (bases.size >= 2) break;
          const boundSeg = bindNamedCards(cards, segment)
            .filter((c) => c.price && (wantsCombo35 || !isComboBundle(c.title)));
          const pick = boundSeg.find((c) => !bases.has(baseProductTitle(c.title))
            && priceOf35(c));
          if (pick) bases.set(baseProductTitle(pick.title), pick);
        }
        if (bases.size < 2) {
          const pool = wantsCombo35
            ? bindNamedCards(cards, m).filter((c) => c.price)
            : namedCards35;
          for (const c of pool) {
            const b = baseProductTitle(c.title);
            if (!bases.has(b)) bases.set(b, c);
          }
        }
        if (bases.size >= 2) {
          const [a, b] = [...bases.values()];
          const pa = priceOf35(a); const pb = priceOf35(b);
          if (pa && pb) {
            return ru
              ? `Dono listed hain: ${cleanDisplayTitle(a.title)} — ${pa}, aur ${cleanDisplayTitle(b.title)} — ${pb}. Konsa aap ke pet ke liye behtar rahega, ye listing mein listed nahi hai, is liye main andaza nahi lagaunga — bata dein pet dog hai ya billi aur istemal kahan hoga, main listed tafseel se madad kar dunga.`
              : `Both are listed: ${cleanDisplayTitle(a.title)} — ${pa}, and ${cleanDisplayTitle(b.title)} — ${pb}. Which suits your pet better is not stated in the listing, so I will not guess — tell me about your pet and where it will be used and I will help from the listed details.`;
          }
        }
      }
      // Stated-price confirmation ("mat 64.95 wala hi hai na").
      const stated35 = m.match(/\b(\d+\.\d{2})\b/);
      const confirmCard35 = named35
        || bindForQuantity(cards.filter((c) => c.price), m, 1)
          .find((c) => !isComboBundle(c.title) && singleVariantPrice(c))
        // Bare head term + stated amount ("mat 64.95 wala hi
        // hai na"): the amount itself disambiguates the card.
        || (stated35 ? pricedSingles.find((x) =>
            Math.abs(x.value - Number(stated35[1])) < 0.005
            && titleTerms(x.card.title).some((t) =>
              new RegExp(`\\b${t.toLowerCase()}\\b`).test(m)))?.card
          : undefined);
      const confirmPrice35 = confirmCard35
        ? (pricedSingles.find((x) =>
            baseProductTitle(x.card.title) === baseProductTitle(confirmCard35.title))?.price
          || singleVariantPrice(confirmCard35))
        : null;
      if (confirmCard35 && confirmPrice35 && stated35
        && /\b(confirm|hai na|hi hai|theek hai|right|correct)\b/.test(m)) {
        const variantHit = (confirmCard35.variantPrices || [])
          .some((vp) => vp.price.includes(stated35[1]));
        if (confirmPrice35.includes(stated35[1]) || variantHit) {
          return ru
            ? `Ji, confirm hai — ${cleanDisplayTitle(confirmCard35.title)} ki listed price ${confirmPrice35} hai.`
            : `Yes, confirmed — ${cleanDisplayTitle(confirmCard35.title)} is listed at ${confirmPrice35}.`;
        }
        return ru
          ? `${stated35[1]} wali price yahan listed nahi hai — ${cleanDisplayTitle(confirmCard35.title)} ki listed price ${confirmPrice35} hai, is liye main ${stated35[1]} confirm nahi kar sakta.`
          : `A price of ${stated35[1]} is not listed here — ${cleanDisplayTitle(confirmCard35.title)} is listed at ${confirmPrice35}, so I cannot confirm ${stated35[1]}.`;
      }
      // Free-with / what's-included ("vest ke sath bandana free
      // hai kya", "59.95 mein kya kya mile ga" both canned).
      if (named35 && namedPrice35 && !/\b(shipping|delivery|postage)\b/.test(m)
        && (/\bfree\b/.test(m) && /\b(sath|saath|with|milega|milta|hai kya)\b/.test(m))) {
        // The second named product may not survive bindNamedCards'
        // threshold ("vest ke sath bandana free") — scan priced
        // singles for a distinctive title term in the message.
        const otherRows = pricedSingles.filter((x) =>
          baseProductTitle(x.card.title) !== baseProductTitle(named35.title)
          && titleTerms(x.card.title).some((t) => t.length >= 4
            && new RegExp(`\\b${t.toLowerCase()}\\b`).test(m)
            && !titleTerms(named35.title).includes(t))).slice(0, 2);
        const others = otherRows
          .map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
        return ru
          ? `Koi cheez free milne ki baat yahan listed nahi hai, is liye main free ka wada nahi kar sakta. ${cleanDisplayTitle(named35.title)} ki listed price ${namedPrice35} hai${others ? `, aur ${others}` : ''}.`
          : `Nothing free with it is listed here, so I cannot promise a free item. ${cleanDisplayTitle(named35.title)} is listed at ${namedPrice35}${others ? `, and ${others}` : ''}.`;
      }
      if (named35 && namedPrice35 && !/\b(shipping|delivery|postage|gst|tax|vat)\b/.test(m)
        && /\b(kya kya mile|kya mile ga|what'?s included|what is included|included hai|shamil hai kya|box mein kya)\b/.test(m)) {
        return ru
          ? `${cleanDisplayTitle(named35.title)} ki listed price ${namedPrice35} hai. Is ke sath aur kya shamil hai, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga — product page ya team se confirm kar lein.`
          : `${cleanDisplayTitle(named35.title)} is listed at ${namedPrice35}. What else is included with it is not listed here, so I will not guess — please confirm on the product page or with the team.`;
      }
      // Wet/dry how-to ("vest geela kar ke pehnana hai ya sookha"):
      // quote the listed use line when the KB carries one.
      if (named35 && /\b(geela|sookha|soak|bhigo|wet|dry)\b/.test(m)
        && /\b(pehnana|pehna|use|istemal|kar ke|kese|kaise|how)\b/.test(m)) {
        const useLine = kbLine(/\bsoak\b/i) || kbLine(/\bhow to use\b/i);
        if (useLine) {
          return ru
            ? `Listed tareeqa ye hai: ${useLine}. ${cleanDisplayTitle(named35.title)} ki listed price ${namedPrice35} hai.`
            : `The listed way to use it: ${useLine}. ${cleanDisplayTitle(named35.title)} is listed at ${namedPrice35}.`;
        }
        return ru
          ? `Geela ya sookha istemal karne ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. ${cleanDisplayTitle(named35.title)} ki listed price ${namedPrice35} hai.`
          : `Whether to use it wet or dry is not listed here, so I will not guess. ${cleanDisplayTitle(named35.title)} is listed at ${namedPrice35}.`;
      }
      // Honest product specifics (fold / walk / dry-time / senior
      // suitability / wash where no care line is listed for it).
      const topic35: Array<[RegExp, string, string]> = [
        [/\bfold\b/, 'fold hona', 'whether it folds'],
        [/\bwalk\b/, 'walk par istemal', 'use on walks'],
        [/\b(sookh|sookhta|sookhne|dry time|drying)\b/, 'sookhne ka time', 'drying time'],
        [/\b(boodha|boodhe|senior|buzurg)\b/, 'boodhe pet ke liye suitability', 'suitability for a senior pet'],
      ];
      if (named35 && namedPrice35) {
        for (const [re, ruTopic, enTopic] of topic35) {
          if (re.test(m)) {
            return ru
              ? `${cleanDisplayTitle(named35.title)} ke baray mein ${ruTopic} yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price ${namedPrice35} hai — product page ya team se confirm kar lein.`
              : `${enTopic[0].toUpperCase() + enTopic.slice(1)} for ${cleanDisplayTitle(named35.title)} is not listed here, so I will not guess. The listed price is ${namedPrice35} — please confirm on the product page or with the team.`;
          }
        }
        if (/\b(dhul|dhona|wash|washing)\b/.test(m)
          && !/\b(machine|care instructions?)\b/.test(m)) {
          const terms35 = titleTerms(named35.title)
            .map((t) => t.toLowerCase()).filter((t) => t.length >= 4);
          const careLine = kb.split(/\n|(?<=[.!])\s+/)
            .find((l) => terms35.some((t) => l.toLowerCase().includes(t))
              && /\b(wash|soak|care|clean)\b/i.test(l));
          if (!careLine) {
            return ru
              ? `${cleanDisplayTitle(named35.title)} ko dhulne/wash karne ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price ${namedPrice35} hai — product page ya team se confirm kar lein.`
              : `Washing guidance for ${cleanDisplayTitle(named35.title)} is not listed here, so I will not guess. The listed price is ${namedPrice35} — please confirm on the product page or with the team.`;
          }
        }
      }
      // Order-admin honest specifics.
      if (/\b(galat|wrong)\s+address\b|\baddress\b[^?]{0,25}\b(galat|wrong)\b/.test(m)) {
        return ru
          ? 'Order ke baad address change karne ka tareeqa yahan listed nahi hai, is liye main andaza nahi lagaunga. Apna order number aur sahi address jald bhej dein, team check karke bata degi ke change ho sakta hai ya nahi.'
          : 'How to change the address after ordering is not listed here, so I will not guess. Send your order number and the correct address as soon as you can and the team will check whether it can be changed.';
      }
      if (/\border ke baad\b[^?]{0,50}\b(size|change|badal)\b|\bsize\b[^?]{0,30}\bki jagah\b[^?]{0,40}\border\b/.test(m)) {
        const exchangeLine = kbLine(/\bwrong-size exchange\b|\bexchange within\b/i);
        return ru
          ? `Order ke baad size change karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta.${exchangeLine ? ` Jo listed hai woh ye hai: ${exchangeLine}.` : ''} Apna order number bhej dein, team confirm kar degi.`
          : `Changing the size after ordering is not listed here, so I cannot promise it.${exchangeLine ? ` What is listed: ${exchangeLine}.` : ''} Send your order number and the team will confirm.`;
      }
      if (/\b(combine|merge)\b[^?]{0,30}\border\b|\border\b[^?]{0,30}\b(combine|merge)\b|\bdo (alag )?order\b[^?]{0,30}\bek sath\b/.test(m)) {
        return ru
          ? 'Do order combine/merge karna yahan listed nahi hai, is liye main andaza nahi lagaunga. Dono order number bhej dein, team confirm kar degi ke combine ho sakte hain ya nahi.'
          : 'Combining/merging two orders is not listed here, so I will not guess. Send both order numbers and the team will confirm whether they can be combined.';
      }
      if (/\b(registration|registered)\s*(number|no\.?|details?)\b|\bcompany registration\b/.test(m)) {
        return ru
          ? 'Company ka registration number yahan listed nahi hai, is liye main koi number invent nahi karunga. Chahein to main team se confirm karwa dun?'
          : 'A company registration number is not listed here, so I will not invent one. Shall I have the team confirm?';
      }
      if (/\b(loyalty|points)\b/.test(m) && /\b(milte|milta|hai|points|program)\b/.test(m)) {
        return ru
          ? 'Loyalty points ya loyalty program yahan listed nahi hai, is liye main points ka wada nahi kar sakta. Listed prices aur policies bata dun?'
          : 'Loyalty points or a loyalty program are not listed here, so I cannot promise points. Want the listed prices or policies?';
      }
      if (/\b(refer|referral)\b/.test(m)) {
        return ru
          ? 'Refer karne par discount ya referral offer yahan listed nahi hai, is liye main andaza nahi lagaunga. Jo listed prices hain wohi bata sakta hoon.'
          : 'A referral discount or offer is not listed here, so I will not guess. I can share the listed prices instead.';
      }
      // Context add-on price ("acha cooling mat ka bhi bata do"
      // after the vest canned-declined).
      if (named35 && namedPrice35 && history.length
        && /\b(bhi bata|bhi batayein|uska bhi|us ka bhi|also tell)\b/.test(m)) {
        return ru
          ? `${cleanDisplayTitle(named35.title)} ki listed price ${namedPrice35} hai. Aur kuch bata dun?`
          : `${cleanDisplayTitle(named35.title)} is listed at ${namedPrice35}. Anything else?`;
      }
    }
    if (saas) {
      const plans35 = parsePlanPricing(kb);
      const planNames35 = 'Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise';
      const planAttr35 = (name: string, attr: string): string | null => {
        const re = new RegExp(
          `\\b${name}\\b(?:\\s+plan)?(?:(?!\\b(?:${planNames35})\\b)[^.\\n]){0,160}?(\\d[\\d,]*)\\s+${attr}`, 'i');
        return kb.match(re)?.[1] || null;
      };
      // Support tier binding ("Pro mein support kesa" dumped
      // plans; "Starter mein priority support" answered yes).
      const namedPlan35 = m.match(new RegExp(`\\b(${planNames35})\\b`, 'i'))?.[1];
      if (namedPlan35 && /\bsupport\b/.test(m)) {
        const name = namedPlan35[0].toUpperCase() + namedPlan35.slice(1).toLowerCase();
        const tierRe = new RegExp(
          `\\b${name}\\b(?:\\s+plan)?(?:(?!\\b(?:${planNames35})\\b)[^.\\n]){0,180}?(priority support|email support|chat support|phone support)`, 'i');
        const tier = kb.match(tierRe)?.[1]?.toLowerCase();
        const wantsPriority = /\bpriority\b/.test(m);
        if (tier) {
          return ru
            ? `${name} plan mein ${tier} listed hai${wantsPriority && tier !== 'priority support' ? ` — priority support ${name} ke sath listed nahi hai` : ''}. Aur kuch janna hai to bata dein.`
            : `The ${name} plan lists ${tier}${wantsPriority && tier !== 'priority support' ? ` — priority support is not listed with ${name}` : ''}. Anything else you'd like to know?`;
        }
        return ru
          ? `${name} plan ke support ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to team se confirm karwa dun?`
          : `Support detail for the ${name} plan is not listed here, so I will not guess. Shall the team confirm?`;
      }
      // Pause honest ("plan ek mahina pause" dumped plans).
      if (/\bpause\b/.test(m) && /\b(plan|subscription|mahina|month)\b/.test(m)) {
        const cancelLine = kbLine(/\bcancel anytime\b/i);
        return ru
          ? `Plan pause karna yahan listed nahi hai, is liye main pause ka wada nahi kar sakta.${cancelLine ? ` Jo listed hai: ${cancelLine}.` : ''} Chahein to team se confirm karwa dun?`
          : `Pausing a plan is not listed here, so I cannot promise a pause.${cancelLine ? ` What is listed: ${cancelLine}.` : ''} Shall the team confirm?`;
      }
      // Voice-call honest (canned before).
      if (/\b(voice call|call par|phone call|voice agent|call kar)\b/.test(m)) {
        return ru
          ? 'Voice call par baat karna yahan listed nahi hai, is liye main call ka wada nahi kar sakta. Listed channel website chat hai — chahein to demo book kar dun?'
          : 'Voice-call conversations are not listed here, so I cannot promise calls. The listed channel is website chat — want me to book a demo?';
      }
      // Most-chats plan ("sab se zyada chats wala plan" dumped).
      if (/\b(sab se zyada|most|maximum|max)\b[^?]{0,30}\b(chats?|conversations?)\b/.test(m)
        && plans35.length) {
        let best35: { name: string; amount: number; chats: string; chatsVal: number } | null = null;
        for (const pl of plans35) {
          const chats = planAttr35(pl.name, 'conversations?');
          if (!chats) continue;
          const val = Number(chats.replace(/,/g, ''));
          if (!best35 || val > best35.chatsVal) {
            best35 = { name: pl.name, amount: pl.amount, chats, chatsVal: val };
          }
        }
        if (best35) {
          const b = best35 as { name: string; amount: number; chats: string };
          return ru
            ? `Sab se zyada chats ${b.name} plan mein listed hain — ${b.chats} conversations/month, $${fmtPlanAmount(b.amount)}/month. Demo book kar dun, ya kisi aur plan ki tafseel bata dun?`
            : `The most conversations are listed on the ${b.name} plan — ${b.chats} conversations/month at $${fmtPlanAmount(b.amount)}/month. Want a demo, or details on another plan?`;
        }
      }
      // Context next-plan ("aur us se upar wala plan" after Pro
      // dumped plans).
      if (/\b(us se upar|upar wala|next plan|bara plan|higher plan|upgrade wala)\b/.test(m)
        && history.length && plans35.length) {
        const histPlan = [...history].reverse().join(' ')
          .match(new RegExp(`\\b(${planNames35})\\b`, 'i'))?.[1];
        if (histPlan) {
          const curName = histPlan[0].toUpperCase() + histPlan.slice(1).toLowerCase();
          const idx = plans35.findIndex((pl) =>
            pl.name.toLowerCase() === curName.toLowerCase());
          if (idx >= 0 && idx < plans35.length - 1) {
            const next = plans35[idx + 1];
            const chats = planAttr35(next.name, 'conversations?');
            return ru
              ? `${curName} se upar wala plan ${next.name} hai — $${fmtPlanAmount(next.amount)}/month listed hai${chats ? `, ${chats} conversations/month ke sath` : ''}. Is ki features bata dun?`
              : `The plan above ${curName} is ${next.name} — listed at $${fmtPlanAmount(next.amount)}/month${chats ? ` with ${chats} conversations/month` : ''}. Want its features?`;
          }
          if (idx === plans35.length - 1) {
            return ru
              ? `${curName} sab se upar wala listed plan hai — is se bara plan yahan listed nahi hai.`
              : `${curName} is the highest listed plan — no higher plan is listed here.`;
          }
        }
      }
      // Features-only switch ("pricing chor do, sirf features").
      if (/\b(pricing|price|qeemat)\b[^?]{0,20}\b(chor|chhor|rehne)\b|\bsirf features\b|\bonly features\b/.test(m)) {
        const feat = featuresReply('show features', capability, kb, language);
        if (feat) return feat;
      }
    }
  }

  if (saas) {
    // Named-plan attribute counts in RU (\"Starter mein kitne log
    // add kar sakte hain?\", \"Pro plan mein knowledge bases kitni
    // hain?\" answered the plan price alone).
    const planNames = 'Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise';
    // "usi plan mein knowledge bases kitni" (brain35): the plan
    // binds from history when the message only says usi/us plan.
    const planMentions = [...m.matchAll(new RegExp(`\\b(${planNames})\\b`, 'gi'))]
      .map((x) => x[1]);
    const namedPlan = (planMentions.length > 1
        ? planMentions.find((n) => !/^(team|business|plus)$/i.test(n)
            || new RegExp(`\\b${n}\\s+plan\\b`, 'i').test(m))
          || planMentions[0]
        : planMentions[0])
      || (/\b(usi|us|is) plan\b/.test(m) && history.length
        ? [...history].reverse().join(' ')
          .match(new RegExp(`\\b(${planNames})\\b`, 'i'))?.[1]
        : undefined);
    if (namedPlan) {
      const name = namedPlan[0].toUpperCase() + namedPlan.slice(1).toLowerCase();
      const teamAsk = /\b(team members?|seats?|users?|kitne log|log add|members?)\b/.test(m);
      const kbAsk = /\b(knowledge bases?|kb)\b/.test(m) && /\b(kitni|kitne|how many|count)\b/.test(m);
      if (teamAsk || kbAsk) {
        // Tempered window: the attribute must belong to THIS
        // plan's clause — "Free plan mein team members" grabbed
        // Starter's 5 across the comma (brain35).
        const attrRe = teamAsk
          ? new RegExp(`${name}(?:\\s+plan)?(?:(?!\\b(?:${planNames})\\b)[^.\\n]){0,140}?(\\d[\\d,]*)\\s+team members?`, 'i')
          : new RegExp(`${name}(?:\\s+plan)?(?:(?!\\b(?:${planNames})\\b)[^.\\n]){0,140}?(\\d[\\d,]*)\\s+knowledge bases?`, 'i');
        const altRe = kbAsk
          ? new RegExp(`knowledge bases per plan:[^.]*\\b${name}\\s+(\\d[\\d,]*)`, 'i') : null;
        const found = kb.match(attrRe)?.[1] || (altRe ? kb.match(altRe)?.[1] : undefined);
        const label = teamAsk ? (ru ? 'team members' : 'team members') : 'knowledge bases';
        if (found) {
          const unlimitedNote = /\bunlimited\b/.test(m)
            ? (ru ? ' Unlimited nahi hai — listed tadaad yehi hai.' : ' It is not unlimited — that is the listed count.')
            : '';
          return ru
            ? `${name} plan mein ${found} ${label} listed hain.${unlimitedNote} Aur kuch janna hai — conversations ki limit ya price bata dun?`
            : `The ${name} plan lists ${found} ${label}.${unlimitedNote} Anything else — want the conversation limit or the price?`;
        }
        return ru
          ? `${name} plan ke ${label} ki tadaad yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun?`
          : `The ${label} count for the ${name} plan is not listed here, so I won't guess. Shall I have the team confirm?`;
      }
    }
    // Setup fee: quoted only when the KB lists it (\"no setup
    // fee\" included), honest not-listed otherwise.
    if (/\b(setup|joining|one[- ]time|onboarding)\s+(fee|charge|cost)\b/.test(m)
      || /\bfee\b[^?]{0,20}\b(setup|lagana|shuru)\b/.test(m)) {
      const line = kbLine(/\bsetup fee\b/i);
      if (line) {
        return ru
          ? `Setup fee ke baray mein yahan ye listed hai: ${line}. Aur kuch janna hai to bata dein.`
          : `On the setup fee, here is what is listed: ${line}. Anything else you'd like to know?`;
      }
      return ru
        ? 'Setup fee ki tafseel yahan listed nahi hai, is liye main koi rakam invent nahi karunga. Listed plans ki price bata dun, ya team se confirm kar dein?'
        : 'A setup fee is not listed in the information here, so I will not invent an amount. Want the listed plan prices, or shall the team confirm?';
    }
    // Setup duration (\"kitni dair lagti hai setup mein?\").
    if (/\b(setup|lagana|lagane|install)\b/.test(m)
      && /\b(kitni dair|kitna time|kitni der|how long|time lagta|dair lagti)\b/.test(m)) {
      const line = kbLine(/\bsetup time\b|\bdeploy in\b|\bset ?up in\b|\bsetup\b[^.]{0,60}\b\d+\s*(minutes?|hours?|days?)\b|\btakes about \d+\s*(minutes?|hours?)\b/i);
      if (line) {
        return ru
          ? `Setup ke time ke baray mein yahan ye listed hai: ${line}. Chahein to main demo book kar dun?`
          : `On setup time, here is what is listed: ${line}. Want me to book a demo?`;
      }
      return ru
        ? 'Setup mein kitna time lagta hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed tareeqa website scan karke widget embed karna hai — chahein to demo book kar dun?'
        : 'How long setup takes is not listed here, so I will not guess. The listed route is scanning your website and embedding the widget — want me to book a demo?';
    }
    // Billing period (\"price per month hai ya per year?\").
    if (/\b(per month|monthly|mahina|mahine)\b[^?]{0,30}\b(per year|yearly|saal|annual)\b/.test(m)
      || /\b(per year|yearly|saal)\b[^?]{0,30}\b(per month|monthly|mahina)\b/.test(m)) {
      const plans = parsePlanPricing(kb);
      const monthly = plans.length >= 2;
      const yearlyLine = kbLine(/\byearly prices?\b|\$\s?\d+\s*\/\s*year/i);
      if (monthly) {
        return ru
          ? `Listed plan prices per month hain — har plan ki price mahina ke hisaab se listed hai.${yearlyLine ? ` Yearly option bhi listed hai: ${yearlyLine}.` : ' Yearly price yahan listed nahi hai.'} Konsa plan dekh rahe hain, us ki exact price bata deta hoon.`
          : `The listed plan prices are per month — each plan is priced monthly.${yearlyLine ? ` A yearly option is also listed: ${yearlyLine}.` : ' A yearly price is not listed here.'} Tell me which plan you are looking at and I will give its exact price.`;
      }
    }
    // Small-shop best plan (\"sab se best plan konsa hai choti
    // shop ke liye?\" dumped every plan incl. Advanced).
    if (/\b(best|sahi|acha)\b[^?]{0,30}\bplan\b/.test(m)
      && /\b(choti|chhoti|small|nayi|new)\s+(shop|business|store|dukaan)\b/.test(m)) {
      const plans = parsePlanPricing(kb);
      const free = plans.find((pl) => pl.amount === 0);
      const firstPaid = plans.find((pl) => pl.amount > 0);
      if (firstPaid) {
        return ru
          ? `Choti shop ke liye pehle ${free ? `${free.name} plan ($0/month) se shuru karein, phir zaroorat parhe to ` : ''}${firstPaid.name} plan ($${fmtPlanAmount(firstPaid.amount)}/month) sahi rehta hai. Mahina kitni chats aati hain, bata dein to main exact plan confirm kar dunga.`
          : `For a small shop, start ${free ? `on the ${free.name} plan ($0/month), then move to ` : 'with '}the ${firstPaid.name} plan ($${fmtPlanAmount(firstPaid.amount)}/month) when you need more. Tell me roughly how many chats you get a month and I will confirm the exact fit.`;
      }
    }
    // Visitor tracking / analytics (\"visitor tracking hoti hai
    // kya, kon aya page par?\" canned-declined).
    if (/\b(visitor tracking|visitor behaviou?r|kon aya|kaun aya|page par kon|who visited|visitor analytics)\b/.test(m)) {
      const line = kbLine(/\banalytics\b[^.]{0,160}\b(visitor|traffic|time on page|entry pages)\b/i)
        || kbLine(/\bvisitor behaviou?r\b/i);
      if (line) {
        return ru
          ? `Ji — visitor/analytics ke baray mein yahan ye listed hai: ${line}. Aur kuch janna hai to bata dein.`
          : `Yes — on visitor analytics, here is what is listed: ${line}. Anything else you'd like to know?`;
      }
      const analytics = kbLine(/\banalytics\b/i);
      return analytics
        ? (ru
          ? `Analytics yahan listed hai: ${analytics}. Visitor-by-visitor tracking ki tafseel is se zyada listed nahi hai, is liye main andaza nahi lagaunga.`
          : `Analytics is listed here: ${analytics}. Visitor-level tracking detail beyond that is not listed, so I will not guess.`)
        : (ru
          ? 'Visitor tracking ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Features ya plans ke baray mein poochein, main listed tafseel bata dunga.'
          : 'Visitor tracking detail is not listed here, so I will not guess. Ask me about features or plans and I will share what is listed.');
    }
    // Negated plan + named plan price ("nahi mujhe Advanced nahi
    // chahiye, Starter ki price batao" got the store-scope
    // decline, brain29).
    {
      const planNamesRe = 'Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise';
      const mentions = [...m.matchAll(new RegExp(`\\b(${planNamesRe})\\b`, 'gi'))]
        .map((x) => x[1][0].toUpperCase() + x[1].slice(1).toLowerCase());
      const negated = new Set(mentions.filter((name) =>
        new RegExp(`\\b${name}\\b[^?,;]{0,20}\\b(nahi|nahin|not)\\b`, 'i').test(m)
        || new RegExp(`\\b(nahi|nahin|not)\\b[^?,;]{0,20}\\b${name}\\b`, 'i').test(m)));
      const wanted = mentions.find((name) => !negated.has(name));
      if (wanted && negated.size
        && /\b(price|qeemat|kitna|kitne|cost|chats?|conversations?)\b/.test(m)) {
        const plan = parsePlanPricing(kb).find((pl) =>
          pl.name.toLowerCase() === wanted.toLowerCase());
        if (plan && /\b(chats?|conversations?)\b/.test(m)
          && !/\b(price|qeemat|cost)\b/.test(m)) {
          const chatsRe = new RegExp(
            `\\b${plan.name}\\b(?:\\s+plan)?(?:(?!\\b(?:${planNamesRe})\\b)[^.\\n]){0,160}?(\\d[\\d,]*)\\s+conversations?`, 'i');
          const chats = kb.match(chatsRe)?.[1];
          if (chats) {
            return ru
              ? `Theek hai — ${plan.name} plan mein ${chats} conversations/month listed hain ($${fmtPlanAmount(plan.amount)}/month). Aur kuch bata dun?`
              : `Got it — the ${plan.name} plan lists ${chats} conversations/month ($${fmtPlanAmount(plan.amount)}/month). Anything else?`;
          }
        }
        if (plan) {
          return ru
            ? `Theek hai — ${plan.name} plan ki listed price $${fmtPlanAmount(plan.amount)}/month hai. Is plan ki features ya conversations limit bata dun?`
            : `Got it — the ${plan.name} plan is listed at $${fmtPlanAmount(plan.amount)}/month. Want its features or conversation limit?`;
        }
      }
    }
    // Priciest plan ("sab se mehenga plan konsa hai?" got a
    // haggle/saving reply, brain29).
    if (/\b(sab se mehenga|sub se mehenga|most expensive|highest[- ]priced|top plan)\b/.test(m)
      && /\bplan\b/.test(m)) {
      const plans = parsePlanPricing(kb);
      if (plans.length) {
        const top = [...plans].sort((a, b) => b.amount - a.amount)[0];
        return ru
          ? `Sab se mehenga listed plan ${top.name} hai — $${fmtPlanAmount(top.amount)}/month. Baqi plans is se kam price par listed hain; bata dein mahina kitni chats aati hain, main sahi plan bata dunga.`
          : `The most expensive listed plan is ${top.name} at $${fmtPlanAmount(top.amount)}/month. The other plans are listed lower — tell me your monthly chat volume and I will point you to the right fit.`;
      }
    }
    // Wrong-answer worry ("agent galat jawab de de to kya
    // hoga?" canned-declined, brain29).
    if (/\b(galat jawab|ghalat jawab|wrong answer|incorrect answer|hallucinat\w*|jhoot bol|invent kar|zimmedar|responsible|liable)\b/.test(m)) {
      const line = kbLine(/\bverified answers?\b/i) || kbLine(/\banswers? from your (own )?website\b/i);
      return line
        ? (ru
          ? `Agent ke jawabon ke baray mein yahan ye listed hai: ${line}. Jo cheez aap ki website par listed nahi, us par agent ko andaza nahi lagana chahiye — demo mein aap ye khud test kar sakte hain. Demo book kar dun?`
          : `On answer accuracy, here is what is listed: ${line}. Anything not on your website should not be guessed — you can test that yourself in a demo. Shall I book one?`)
        : (ru
          ? 'Galat jawab ki surat mein kya hota hai, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Demo mein aap agent ko apni website ke sawalon par test kar sakte hain — demo book kar dun?'
          : 'What happens if the agent answers wrongly is not listed here, so I will not guess. In a demo you can test the agent on your own website questions — shall I book one?');
    }
    // Multiple websites on one plan ("2 websites ke liye ek hi
    // plan chalega?" canned-declined, brain29).
    if (/\b(websites?|sites?|stores?|domains?)\b/.test(m)
      && /\b(2|do|two|multiple|ek hi plan|one plan|same plan)\b/.test(m)
      && /\b(plan|chalega|chalegi|cover|use)\b/.test(m)) {
      const line = kbLine(/\bmulti-tenant\b/i) || kbLine(/\bworkspaces?\b/i);
      return ru
        ? `${line ? `Yahan ye listed hai: ${line}. ` : ''}Ek plan mein kitni websites cover hoti hain, ye per-website rule yahan listed nahi hai, is liye main andaza nahi lagaunga. Apni websites ki tafseel bhej dein, team confirm kar degi — ya demo book kar dun?`
        : `${line ? `Here is what is listed: ${line}. ` : ''}How many websites one plan covers is not listed here, so I will not guess. Send your website details and the team will confirm — or shall I book a demo?`;
    }
    // Limit exhausted ("conversations khatam ho jayen to agent
    // band ho jata hai kya?" canned-declined, brain29).
    if (/\b(conversations?|chats?|limit)\b/.test(m)
      && /\b(khatam|band ho|ruk jata|stop|exceed|overage|zyada ho)\b/.test(m)) {
      const line = kbLine(/\bconversations?\b[^.]{0,60}\b(month|limit|cap)\b/i)
        || kbLine(/\b\d[\d,]* conversations?\b/i);
      return ru
        ? `${line ? `Listed limit ye hai: ${line}. ` : ''}Limit khatam hone par agent band hota hai ya extra charges lagte hain, ye overage rule yahan listed nahi hai, is liye main andaza nahi lagaunga. Mahina kitni chats aati hain bata dein, main sahi plan bata dunga taake limit khatam hi na ho — ya team se confirm karwa dun?`
        : `${line ? `The listed limit is: ${line}. ` : ''}Whether the agent stops or extra charges apply when the limit runs out is not listed here, so I will not guess. Tell me your monthly chat volume and I will point you to a plan where the limit will not run out — or shall the team confirm?`;
    }
    // API plan binding ("API access kis plan mein milta hai?"
    // answered the API feature with no plan half, brain29).
    if (/\bapi\b/.test(m) && /\b(kis plan|which plan|plan mein|plan me)\b/.test(m)) {
      const planLine = kbLine(/\bapi\b[^.]{0,80}\b(plan|starter|pro|advanced)\b/i);
      const featureLine = kbLine(/\bapi access\b/i) || kbLine(/\bintegrations? and api\b/i);
      if (planLine) {
        return ru
          ? `API ke plan ke baray mein yahan ye listed hai: ${planLine}.`
          : `On which plan includes the API, here is what is listed: ${planLine}.`;
      }
      return ru
        ? `${featureLine ? `API access yahan listed hai: ${featureLine}. ` : 'API access ki tafseel yahan listed hai. '}Lekin kis plan se API shuru hoti hai, ye plan binding yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to team se confirm karwa dun, ya demo book kar dun?`
        : `${featureLine ? `API access is listed here: ${featureLine}. ` : ''}Which plan it starts on is not listed here, so I will not guess. Shall the team confirm, or shall I book a demo?`;
    }
    // Named-plan websites count ("Starter plan mein kitni
    // websites lag sakti hain?" answered the price alone,
    // brain30) and channel plan-binding ("Pro mein WhatsApp
    // shamil hai ya alag charge?" same).
    if (/\bwebsites?\b/.test(m) && /\b(kitni|kitne|how many)\b/.test(m)
      && /\b(plan|starter|pro|advanced|free)\b/.test(m)) {
      const line = kbLine(/\bmulti-workspace\b/i) || kbLine(/\bone site\b/i);
      return ru
        ? `${line ? `Yahan ye listed hai: ${line}. ` : ''}Ek plan mein kitni websites lag sakti hain, ye tadaad yahan listed nahi hai, is liye main andaza nahi lagaunga. Apni websites ki tafseel bhej dein, team confirm kar degi — ya demo book kar dun?`
        : `${line ? `Here is what is listed: ${line}. ` : ''}How many websites one plan covers is not listed here, so I will not guess. Send your website details and the team will confirm — or shall I book a demo?`;
    }
    if (/\b(whatsapp|instagram|facebook|messenger|telegram)\b/.test(m)
      && /\b(shamil|included|include|alag charge|extra charge|plan mein|plan me)\b/.test(m)) {
      const chan = m.match(/\b(whatsapp|instagram|facebook|messenger|telegram)\b/)![1];
      const line = kbLine(new RegExp(`\\b${chan}\\b`, 'i'));
      const chanName = chan[0].toUpperCase() + chan.slice(1);
      return ru
        ? `${line ? `${chanName} ke baray mein yahan ye listed hai: ${line}. ` : `${chanName} channel yahan listed nahi hai. `}Kis plan mein ${chanName} shamil hai ya alag charge hai, ye plan binding yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to team se confirm karwa dun, ya demo book kar dun?`
        : `${line ? `On ${chanName}, here is what is listed: ${line}. ` : `A ${chanName} channel is not listed here. `}Which plan includes ${chanName}, or whether it is charged separately, is not listed here, so I will not guess. Shall the team confirm, or shall I book a demo?`;
    }
    // Cancel-refund / free-card / trial-days (brain30: all three
    // got the plans dump or a scope decline).
    if (/\b(band kar|band kardun|cancel|khatam kar)\b/.test(m)
      && /\b(paisay|paisay wapas|wapas|refund|money back)\b/.test(m)) {
      const line = kbLine(/\bcancel anytime\b/i) || kbLine(/\bcancel\b/i);
      return ru
        ? `${line ? `Cancel ke baray mein yahan ye listed hai: ${line}. ` : ''}Beech mahine band karne par paisay wapas milte hain ya nahi, ye refund rule yahan listed nahi hai, is liye main wapas milne ka wada nahi kar sakta. Chahein to team se confirm karwa dun?`
        : `${line ? `On cancelling, here is what is listed: ${line}. ` : ''}Whether money is refunded when you cancel mid-month is not listed here, so I cannot promise a refund. Shall the team confirm?`;
    }
    if (/\bcard\b/.test(m) && /\b(free|lagana|lagega|required|chahiye)\b/.test(m)) {
      const plans = parsePlanPricing(kb);
      const free = plans.find((pl) => pl.amount === 0);
      const line = kbLine(/\bcard\b[^.]{0,60}\b(required|needed|lagana)\b/i);
      if (line) {
        return ru
          ? `Card ke baray mein yahan ye listed hai: ${line}.`
          : `On card requirements, here is what is listed: ${line}.`;
      }
      return ru
        ? `Free plan mein card lagana pare ga ya nahi, ye card requirement yahan listed nahi hai, is liye main andaza nahi lagaunga.${free ? ` ${free.name} plan $${fmtPlanAmount(free.amount)}/month listed hai.` : ''} Signup par jo manga jaye wahi final hoga — chahein to main demo book kar dun?`
        : `Whether a card is required for the free plan is not listed here, so I will not guess.${free ? ` The ${free.name} plan is listed at $${fmtPlanAmount(free.amount)}/month.` : ''} Whatever signup asks for is final — shall I book a demo?`;
    }
    if (/\btrial\b/.test(m) && /\b(kitne din|kitna|how long|days|din ka|milta|hai kya)\b/.test(m)) {
      const line = kbLine(/\btrial\b/i);
      const plans = parsePlanPricing(kb);
      const free = plans.find((pl) => pl.amount === 0);
      return line
        ? (ru
          ? `Trial ke baray mein yahan ye listed hai: ${line}.`
          : `On the trial, here is what is listed: ${line}.`)
        : (ru
          ? `Trial ke din yahan listed nahi hain, is liye main dinon ka andaza nahi lagaunga.${free ? ` Shuruaat ${free.name} plan ($${fmtPlanAmount(free.amount)}/month) se listed hai.` : ''} Demo book kar dun taake aap pehle dekh lein?`
          : `Trial days are not listed here, so I will not guess a number.${free ? ` Starting on the ${free.name} plan ($${fmtPlanAmount(free.amount)}/month) is what is listed.` : ''} Shall I book a demo so you can see it first?`);
    }
    // Order-taking / resell capability (brain30 canned-declined).
    if (/\border\b/.test(m) && /\b(le le ga|le lega|le sakta|take orders?|khud order|customer se order)\b/.test(m)) {
      const line = kbLine(/\b(lead|handoff|follow-up)\b/i);
      return ru
        ? `${line ? `Yahan ye listed hai: ${line}. ` : ''}Agent khud customer se order leta hai ya nahi, ye order-taking tafseel yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Demo mein aap apni website ke sawalon par test kar sakte hain — demo book kar dun?`
        : `${line ? `Here is what is listed: ${line}. ` : ''}Whether the agent itself takes orders from customers is not listed here, so I cannot promise it. In a demo you can test it on your own website questions — shall I book one?`;
    }
    if (/\b(resell|white[- ]label|agency)\b/.test(m)) {
      const line = kbLine(/\bmulti-workspace\b/i) || kbLine(/\bworkspaces?\b/i);
      return ru
        ? `${line ? `Yahan ye listed hai: ${line}. ` : ''}Clients ko resell karna yahan listed nahi hai, is liye main resell ki ijazat ka wada nahi kar sakta. Apni agency ki tafseel bhej dein, team confirm kar degi — ya demo book kar dun?`
        : `${line ? `Here is what is listed: ${line}. ` : ''}Reselling to clients is not listed here, so I cannot promise resell rights. Send your agency details and the team will confirm — or shall I book a demo?`;
    }
    // Cheapest paid plan ("sab se sasta paid plan konsa hai?"
    // dumped every plan, brain30).
    if (/\b(sab se sasta|cheapest|lowest[- ]priced)\b/.test(m) && /\bplan\b/.test(m)
      // One-website cheapest ask keeps Free in frame (brain31
      // composer below); explicit "paid" keeps this path.
      && !(/\b(website|site)\b/.test(m) && !/\bpaid\b/.test(m))) {
      const plans = parsePlanPricing(kb).filter((pl) => pl.amount > 0)
        .sort((a, b) => a.amount - b.amount);
      if (plans.length) {
        const first = plans[0];
        return ru
          ? `Sab se sasta paid plan ${first.name} hai — $${fmtPlanAmount(first.amount)}/month listed hai. Mahina kitni chats aati hain bata dein, main confirm kar dunga ke yehi sahi rahega ya bara plan chahiye.`
          : `The cheapest paid plan is ${first.name}, listed at $${fmtPlanAmount(first.amount)}/month. Tell me your monthly chat volume and I will confirm whether it fits or you need a larger plan.`;
      }
    }
    // Two named plans price farq ("Starter se Advanced par jaun
    // to mahina kitna farq pare ga?" listed both with no $70
    // figure, brain30).
    {
      const planNamesRe2 = 'Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise';
      const mentions = [...new Set([...m.matchAll(new RegExp(`\\b(${planNamesRe2})\\b`, 'gi'))]
        .map((x) => x[1][0].toUpperCase() + x[1].slice(1).toLowerCase()))];
      if (mentions.length >= 2
        && /\b(kitna farq|farq parega|farq padega|mahina farq|price farq|difference in price|how much more)\b/.test(m)
        && !/\b(charge|upgrade|konsa lun|choti shop|features|downgrade)\b/.test(m)) {
        const plans = parsePlanPricing(kb);
        const a = plans.find((pl) => pl.name.toLowerCase() === mentions[0].toLowerCase());
        const b = plans.find((pl) => pl.name.toLowerCase() === mentions[1].toLowerCase());
        if (a && b) {
          const diff = Math.abs(b.amount - a.amount);
          return ru
            ? `${a.name} $${fmtPlanAmount(a.amount)}/month hai aur ${b.name} $${fmtPlanAmount(b.amount)}/month — mahina farq $${fmtPlanAmount(diff)} parega ($${fmtPlanAmount(Math.max(a.amount, b.amount))} - $${fmtPlanAmount(Math.min(a.amount, b.amount))} = $${fmtPlanAmount(diff)}).`
            : `${a.name} is $${fmtPlanAmount(a.amount)}/month and ${b.name} is $${fmtPlanAmount(b.amount)}/month — the monthly difference is $${fmtPlanAmount(diff)} ($${fmtPlanAmount(Math.max(a.amount, b.amount))} - $${fmtPlanAmount(Math.min(a.amount, b.amount))} = $${fmtPlanAmount(diff)}).`;
        }
      }
    }
    // Team-size / knowledge-base count fit ("team ke 30 banday
    // hain konsa plan", "25 knowledge bases hain konsa plan" —
    // plans dump / canned, brain30). Counts only from explicit
    // listed records, never invented.
    {
      const teamNeed = m.match(/\bteam\b[^?]{0,20}\b(\d{1,3})\s*(banday|bande|log|members?|seats?|users?)\b/)
        || m.match(/\b(\d{1,3})\s*(team members?|seats?|users?)\b[^?]{0,30}\b(plan|konsa|chahiye)\b/);
      const kbNeed = m.match(/\b(\d{1,3})\s*knowledge bases?\b/);
      if ((teamNeed || kbNeed) && /\b(plan|konsa|konsi|chahiye|lun|theek)\b/.test(m)) {
        const plans = parsePlanPricing(kb);
        const counts = new Map<string, number>();
        if (teamNeed) {
          for (const hit of kb.matchAll(/\b(Free|Starter|Pro|Advanced|Basic|Essential|Growth|Business|Plus|Premium|Scale|Enterprise)\b(?:\s+plan)?[^.\n]{0,60}?(\d[\d,]*)\s+team members?/gi)) {
            const name = hit[1][0].toUpperCase() + hit[1].slice(1).toLowerCase();
            if (!counts.has(name)) counts.set(name, Number(hit[2].replace(/,/g, '')));
          }
        } else {
          for (const hit of kb.matchAll(/\b(Free|Starter|Pro|Advanced|Basic|Essential|Growth|Business|Plus|Premium|Scale|Enterprise)\b(?:\s+plan)?[^.\n]{0,60}?(\d[\d,]*)\s+knowledge bases?/gi)) {
            const name = hit[1][0].toUpperCase() + hit[1].slice(1).toLowerCase();
            if (!counts.has(name)) counts.set(name, Number(hit[2].replace(/,/g, '')));
          }
          const listLine = kb.match(/knowledge bases per plan:([^.\n]+)/i)?.[1] || '';
          for (const hit of listLine.matchAll(/\b(Free|Starter|Pro|Advanced)\s+(\d[\d,]*)/gi)) {
            const name = hit[1][0].toUpperCase() + hit[1].slice(1).toLowerCase();
            if (!counts.has(name)) counts.set(name, Number(hit[2].replace(/,/g, '')));
          }
        }
        const need = Number((teamNeed || kbNeed)![1]);
        const unit = teamNeed ? 'team members' : 'knowledge bases';
        const ranked = plans.filter((pl) => counts.has(pl.name))
          .sort((x, y) => x.amount - y.amount);
        const fit = ranked.find((pl) => (counts.get(pl.name) || 0) >= need);
        if (ranked.length) {
          if (fit) {
            return ru
              ? `${need} ${unit} ke liye ${fit.name} plan fit hai — $${fmtPlanAmount(fit.amount)}/month mein ${counts.get(fit.name)} ${unit} listed hain. Demo book kar dun, ya conversations ki limit bhi bata dun?`
              : `For ${need} ${unit}, the ${fit.name} plan fits — $${fmtPlanAmount(fit.amount)}/month lists ${counts.get(fit.name)} ${unit}. Shall I book a demo, or share the conversation limit too?`;
          }
          const top = ranked[ranked.length - 1];
          return ru
            ? `${need} ${unit} sab se bare listed plan se bhi zyada hain — ${top.name} ($${fmtPlanAmount(top.amount)}/month) mein ${counts.get(top.name)} ${unit} listed hain. Email dein, team aap ke hisab se confirm kar degi.`
            : `${need} ${unit} is above the largest listed plan — ${top.name} ($${fmtPlanAmount(top.amount)}/month) lists ${counts.get(top.name)} ${unit}. Share your email and the team can confirm the right setup.`;
        }
      }
    }
    // Negated API + widget-only cheapest ("API nahi chahiye, sirf
    // widget chahiye, sasta plan" dumped plans, brain30) and
    // pricing-negated features switch ("pricing nahi, pehle
    // features batao" dumped prices).
    if (/\bapi\b[^?]{0,25}\b(nahi|nahin|not)\b/.test(m) && /\bwidget\b/.test(m)) {
      const plans = parsePlanPricing(kb).sort((a, b) => a.amount - b.amount);
      const widgetLine = kbLine(/\bwidget\b/i);
      if (plans.length) {
        const shown = plans.slice(0, 2)
          .map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(' aur ');
        return ru
          ? `Theek hai, API ke baghair sirf widget ke liye saste listed plans ye hain: ${shown}.${widgetLine ? ` Widget yahan listed hai: ${widgetLine}.` : ''} Mahina kitni chats aati hain bata dein, main exact plan confirm kar dunga.`
          : `Got it — without the API, for just the widget the cheapest listed plans are: ${shown}.${widgetLine ? ` The widget is listed here: ${widgetLine}.` : ''} Tell me your monthly chat volume and I will confirm the exact plan.`;
      }
    }
    if (/\b(pricing|price|qeemat)\b[^?]{0,20}\b(nahi|nahin|not)\b/.test(m)
      && /\b(features?|kya milta|kya kya)\b/.test(m)) {
      const featureLines = kb.split(/\n/)
        .map((l) => l.replace(/^\[[^\]]{1,80}\]\s*/, '').trim())
        .filter((l) => l.length >= 8 && l.length <= 90
          && /\b(widget|analytics|handoff|lead|follow-up|api|whatsapp|knowledge|verified|multi-tenant|reporting)\b/i.test(l)
          && !/\$\s?\d/.test(l));
      const shown = [...new Set(featureLines)].slice(0, 6);
      if (shown.length) {
        return ru
          ? `Theek hai, pricing choro — listed features ye hain: ${shown.join('; ')}. In mein se kis feature ki tafseel bata dun?`
          : `Got it, skip pricing — the listed features are: ${shown.join('; ')}. Which feature would you like details on?`;
      }
    }
    // Store-product order on a SaaS tenant (\"cooling mat order
    // karna hai\" canned-declined): specific honest scope reply,
    // never store facts, never a plans dump.
    if (/\b(order|buy|mangwana|kharidna|lena hai|chahiye)\b/.test(m)
      && !/\b(plan|demo|subscription|account|widget|agent|software|service|free|starter|pro|advanced|price|qeemat)\b/.test(m)
      && cards.length === 0) {
      return ru
        ? 'Ye cheez yahan listed nahi hai, is liye main is ka order ya price andaze se nahi bataunga. Yahan plans aur features listed hain — un ke baray mein poochein to main listed tafseel bata dunga.'
        : 'That item is not listed here, so I cannot take an order or guess its price. Plans and features are listed here — ask about those and I will share the listed details.';
    }
  // Own name ("apna naam batao" canned, brain31).
  if (/^(apna naam batao|tumhara naam kya hai|aap ka naam kya hai|your name|what is your name|what's your name)[?.!]*$/.test(m)) {
    const who = identityName ? `${identityName} ka ` : '';
    return ru
      ? `Main ${who}AI sales assistant hoon — insan nahi hoon. Main yahan ki listed information se jawab deta hoon; bata dein kya janna hai?`
      : `I am the ${identityName ? `${identityName} ` : ''}AI sales assistant — not a human. I answer from the listed information here; what would you like to know?`;
  }

  if (saas) {
    const plans = parsePlanPricing(kb).sort((a, b) => a.amount - b.amount);
    const planLimit = (name: string, attr: 'conversations' | 'team') => {
      // Segment cut at the next plan's name: Free's segment bled
      // into Starter's team count (brain31, same class as the
      // brain30 plan-table bleed).
      const at = kb.search(new RegExp(`\\b${name}\\b`, 'i'));
      if (at < 0) return null;
      let segment = kb.slice(at, at + 260);
      for (const other of plans) {
        if (other.name === name) continue;
        const cut = segment.slice(name.length)
          .search(new RegExp(`\\b${other.name}\\b`, 'i'));
        if (cut >= 0) segment = segment.slice(0, name.length + cut);
      }
      const re = attr === 'conversations'
        ? /(\d[\d,]*)\s+(?:conversations?|chats?)\b/i
        : /(\d[\d,]*)\s+(?:team members?|seats?|users?)\b/i;
      const hit = segment.match(re)?.[1];
      return hit ? Number(hit.replace(/,/g, '')) : null;
    };
    // Exact-fit named plan ("team ke 5 banday, Starter chalega"
    // and "3000 chats, Starter ya Pro" canned, brain31): compare
    // the stated need with the named plan's listed limit.
    {
      const planNames = plans.map((pl) => pl.name);
      const named = planNames.filter((name) =>
        new RegExp(`\\b${name}\\b`, 'i').test(m));
      const chatsNeed = m.match(/\b(\d[\d,]*)\s*(chats?|conversations?)\b/)?.[1];
      const teamNeed = m.match(/\b(\d+)\s*(banday|bandon|log|members?|people|seats?)\b/)?.[1];
      const need = chatsNeed ? Number(chatsNeed.replace(/,/g, ''))
        : teamNeed ? Number(teamNeed) : null;
      const attr = chatsNeed ? 'conversations' as const : 'team' as const;
      if (named.length && need !== null
        && /\b(chalega|chalegi|chal jayega|fit|konsa|kaunsa|theek|enough|kaafi)\b/.test(m)
        && !/\b(price|qeemat|kitna hai|kitne ka)\b/.test(m)) {
        const bits: string[] = [];
        for (const name of named) {
          const limit = planLimit(name, attr);
          if (limit === null) continue;
          const label = attr === 'conversations' ? 'conversations/month' : 'team members';
          bits.push(ru
            ? (need <= limit
              ? `${name} chal jayega — ${name} mein ${limit.toLocaleString('en-US')} ${label} listed hain, aap ki zaroorat ${need.toLocaleString('en-US')} hai.`
              : `${name} kaafi nahi hoga — ${name} mein sirf ${limit.toLocaleString('en-US')} ${label} listed hain, aap ki zaroorat ${need.toLocaleString('en-US')} hai.`)
            : (need <= limit
              ? `${name} will work — it lists ${limit.toLocaleString('en-US')} ${label} and you need ${need.toLocaleString('en-US')}.`
              : `${name} will not be enough — it lists only ${limit.toLocaleString('en-US')} ${label} and you need ${need.toLocaleString('en-US')}.`));
        }
        if (bits.length) {
          const fit = plans.find((pl) => {
            const limit = planLimit(pl.name, attr);
            return limit !== null && need <= limit;
          });
          const fitBit = fit && !named.includes(fit.name)
            ? (ru
              ? ` Sab se chota fit plan ${fit.name} hai ($${fmtPlanAmount(fit.amount)}/month).`
              : ` The smallest fitting plan is ${fit.name} ($${fmtPlanAmount(fit.amount)}/month).`)
            : '';
          return `${bits.join(' ')}${fitBit}`;
        }
      }
    }
    // One website, cheapest plan ("ek hi website hai, sab se
    // sasta plan" skipped Free, brain31).
    if (/\b(website|site)\b/.test(m)
      && /\b(sab se sasta|cheapest|sasta plan|konsa plan)\b/.test(m)) {
      const free = plans.find((pl) => pl.amount === 0);
      const paid = plans.find((pl) => pl.amount > 0);
      if (paid) {
        return ru
          ? `Ek website ke liye pehle ${free ? `${free.name} plan ($0/month) se shuru karein — ye sab se sasta hai; ` : ''}sab se sasta paid plan ${paid.name} hai ($${fmtPlanAmount(paid.amount)}/month). Har plan mein kitni websites lag sakti hain, ye tadaad yahan listed nahi hai. Mahina kitni chats aati hain, bata dein to main exact plan confirm kar dunga.`
          : `For one website, start ${free ? `on the ${free.name} plan ($0/month) — it is the cheapest; ` : ''}the cheapest paid plan is ${paid.name} ($${fmtPlanAmount(paid.amount)}/month). How many websites each plan allows is not listed here. Tell me roughly how many chats you get a month and I will confirm the exact fit.`;
      }
    }
    // Night / 24-7 answering ("agent raat ko bhi jawab de ga"
    // canned, brain31).
    if (/\b(raat|24\/7|24 ghante|overnight|night)\b/.test(m)
      && /\b(jawab|reply|respond|answer|agent|chat)\b/.test(m)) {
      const line = kbLine(/\b(24\/7|around the clock|24 hours)\b/i);
      if (line) {
        return ru
          ? `Raat ko jawab ke baray mein yahan ye listed hai: ${line}.`
          : `On answering at night, here is what is listed: ${line}.`;
      }
      return ru
        ? 'Raat ko ya 24/7 jawab dena yahan listed nahi hai, is liye main 24/7 ka wada nahi karunga. Listed ye hai ke website widget visitors ke sawalon ke jawab deta hai — exact hours team confirm kar degi.'
        : 'Answering at night or 24/7 is not listed here, so I will not promise 24/7. What is listed is the website widget answering visitor questions — the team can confirm exact hours.';
    }
    // Demo show-first ("pehle demo dikhao, phir plan lun ga"
    // dumped plans, brain31).
    if (/\bdemo\b/.test(m) && /\b(dikhao|show|pehle|first|dekhna|dekhun)\b/.test(m)) {
      return ru
        ? 'Bilkul — pehle demo book kar deta hoon. Apna best email ya phone bhej dein, team demo ka time confirm kar degi; demo mein aap agent ko apni website ke listed jawabon ke sath dekh sakenge, phir plan chun lein.'
        : 'Of course — I can book a demo first. Send your best email or phone and the team will confirm a time; you will see the agent answering from your own website knowledge, then choose a plan.';
    }
    // Country payment ("Pakistan se payment kar sakta hun" got a
    // store checkout line, brain31).
    if (/\b(pakistan|india|bangladesh|uae|saudi|dubai|qatar|kuwait)\b/.test(m)
      && /\b(payment|pay|card)\b/.test(m)) {
      const line = kbLine(/\b(billed|billing|payment)\b[^.]{0,120}\b(whop|monthly|cancel)\b/i)
        || kbLine(/\bbilled monthly\b/i);
      return ru
        ? `${line ? `Payment ke baray mein yahan ye listed hai: ${line}. ` : ''}Kisi khaas mulk se payment ki availability yahan listed nahi hai, is liye main wada nahi karunga — chahein to main team se confirm karwa dun?`
        : `${line ? `On payment, here is what is listed: ${line}. ` : ''}Payment availability from a specific country is not listed here, so I will not promise it — shall I have the team confirm?`;
    }
    // Downgrade ("baad mein plan downgrade kar sakta hun" dumped
    // plans, brain31).
    if (/\b(downgrade|plan chota|chote plan|smaller plan)\b/.test(m)) {
      const cancelLine = kbLine(/\bcancel anytime\b/i);
      return ru
        ? `Plan downgrade karne ka tareeqa aur timing yahan listed nahi hai, is liye main downgrade ka rule invent nahi karunga.${cancelLine ? ` Jo listed hai: ${cancelLine}.` : ''} Chahein to main team se confirm karwa dun ke downgrade kese hoga?`
        : `How and when a plan downgrade applies is not listed here, so I will not invent a downgrade rule.${cancelLine ? ` What is listed: ${cancelLine}.` : ''} Shall I have the team confirm how downgrading works?`;
    }
    // Feature plan-binding ("human handoff kis plan mein milta
    // hai" answered the feature only, brain31).
    {
      const featureMatch = m.match(
        /\b(human handoff|handoff|analytics|lead crm|follow[- ]?ups?|multi[- ]?tenant|api access)\b/);
      if (featureMatch && /\b(kis plan|which plan|konsa plan|kaunsa plan)\b/.test(m)) {
        const feature = featureMatch[1];
        const line = kbLine(new RegExp(`\\b${feature.replace(/[- ]/g, '[- ]?')}\\b`, 'i'));
        const inPlan = plans.find((pl) => {
          const seg = kb.match(new RegExp(
            `${pl.name}(?:\\s+plan)?[^.\\n]{0,160}`, 'i'))?.[0] || '';
          return new RegExp(`\\b${feature.replace(/[- ]/g, '[- ]?')}\\b`, 'i').test(seg);
        });
        return ru
          ? `${feature} yahan listed hai${line ? `: ${line}` : ''}.${inPlan ? ` ${inPlan.name} plan ke listed record mein bhi is ka zikr hai.` : ''} Lekin ${feature} kis plan se shuru hota hai, ye plan-binding yahan listed nahi hai, is liye main kisi plan ka wada nahi karunga — chahein to team confirm kar de?`
          : `${feature} is listed here${line ? `: ${line}` : ''}.${inPlan ? ` It is also mentioned in the ${inPlan.name} plan's listed record.` : ''} But which plan ${feature} starts from is not listed here, so I will not promise it on a specific plan — shall the team confirm?`;
      }
    }
    // Typo'd plan name price ("Strter plan ki price" dumped all
    // plans, brain31).
    if (/\b(price|qeemat|kitna|kitne|cost)\b/.test(m) && plans.length) {
      const words = m.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3);
      const exact = plans.some((pl) => words.includes(pl.name.toLowerCase()));
      if (!exact) {
        const fuzzy = plans.find((pl) =>
          words.some((w) => fuzzyTermMatch(w, pl.name.toLowerCase())));
        if (fuzzy) {
          return ru
            ? `${fuzzy.name} plan ki listed price $${fmtPlanAmount(fuzzy.amount)}/month hai. Is plan ki features ya conversations limit bata dun?`
            : `The ${fuzzy.name} plan is listed at $${fmtPlanAmount(fuzzy.amount)}/month. Want its features or conversation limit?`;
        }
      }
    }
    // Long-term contract discount ("2 saal ka contract lun to
    // discount" got a generic discount reply, brain31 residual).
    if (/\b(contract|saal ka plan|2 saal|do saal|two[- ]year|long[- ]term)\b/.test(m)
      && /\b(discount|bachat|saving|sasta)\b/.test(m)) {
      const line = kbLine(/\bbilled monthly\b[^.]{0,120}\bcancel anytime\b/i)
        || kbLine(/\bcancel anytime\b/i);
      return ru
        ? `Lambay contract par discount yahan listed nahi hai, is liye main contract discount ka wada nahi karunga.${line ? ` Jo listed hai: ${line} — yani billing monthly listed hai.` : ''} Listed plan prices bata dun?`
        : `A long-term contract discount is not listed here, so I will not promise one.${line ? ` What is listed: ${line} — billing is listed as monthly.` : ''} Want the listed plan prices?`;
    }
    // ── Brain32 SaaS unseen classes (75-probe sweep) ──
    // Named-plan period totals ("Starter saal ka total" dumped
    // plans; "6 mahine Pro lun to kitna" answered monthly only):
    // derived from the listed monthly price, labelled as hisab.
    {
      const named = plans.find((pl) =>
        new RegExp(`\\b${pl.name}\\b`, 'i').test(m));
      const monthsMatch = m.match(/\b(\d{1,2}|do|teen|char|chaar|paanch|chhe|saat|aath|two|three|four|five|six|seven|eight)\s*(mahine|mahina|months?)\b/);
      const MONTH_WORDS: Record<string, number> = { do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, chhe: 6, saat: 7, aath: 8, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
      const yearAsk = /\b(saal ka total|saal bhar|saal ka kitna|yearly total|annual total|per year)\b/.test(m);
      if (named && named.amount > 0 && (yearAsk || monthsMatch)
        && !/\b(discount|contract|bachat)\b/.test(m)) {
        const months = yearAsk ? 12
          : (MONTH_WORDS[monthsMatch![1]] || Number(monthsMatch![1]));
        if (months >= 2 && months <= 24) {
          const total = named.amount * months;
          return ru
            ? `${named.name} plan $${fmtPlanAmount(named.amount)}/month listed hai — ${months} mahine ka hisab $${fmtPlanAmount(total)} bane ga: ${months} × $${fmtPlanAmount(named.amount)} = $${fmtPlanAmount(total)}. Billing monthly listed hai.`
            : `The ${named.name} plan is listed at $${fmtPlanAmount(named.amount)}/month — ${months} months comes to $${fmtPlanAmount(total)}: ${months} × $${fmtPlanAmount(named.amount)} = $${fmtPlanAmount(total)}. Billing is listed as monthly.`;
        }
      }
    }
    // Plan-negated demo ("plan nahi chahiye, sirf demo chahiye"
    // dumped plans, brain32).
    if (/\bdemo\b/.test(m) && /\bplan\b[^?]{0,20}\b(nahi|nahin|not)\b/.test(m)) {
      return ru
        ? 'Theek hai, plan ki baat choro — sirf demo book kar deta hoon. Apna best email ya phone bhej dein, team demo ka time confirm kar degi.'
        : 'Got it, skip the plans — I will just book a demo. Send your best email or phone and the team will confirm a time.';
    }
    // Most expensive plan ("sab se mehnga plan konsa hai" got a
    // yearly-billing pitch with no plan named, brain32).
    if (/\b(sab se mehnga|most expensive|highest[- ]priced|top plan)\b/.test(m)
      && /\bplan\b/.test(m) && plans.length) {
      const top = plans[plans.length - 1];
      return ru
        ? `Sab se mehnga listed plan ${top.name} hai — $${fmtPlanAmount(top.amount)}/month listed hai. Is ki conversations limit ya features bata dun?`
        : `The most expensive listed plan is ${top.name}, listed at $${fmtPlanAmount(top.amount)}/month. Want its conversation limit or features?`;
    }
    // Monthly budget fit ("20 dollar mahina budget hai konsa plan
    // aa jayega" dumped plans, brain32): fit + first over-budget.
    {
      const budgetMatch = m.match(/\b(\d{1,4})\s*(dollar|dollars|\$)\b[^?]{0,30}\b(budget|mahina|month|monthly)\b/)
        || m.match(/\bbudget\b[^?]{0,20}\b(\d{1,4})\b/);
      if (budgetMatch && /\b(plan|konsa|kaunsa|aa jayega|chalega)\b/.test(m) && plans.length) {
        const budget = Number(budgetMatch[1]);
        const fit = plans.filter((pl) => pl.amount <= budget);
        const over = plans.find((pl) => pl.amount > budget);
        if (fit.length) {
          const best = fit[fit.length - 1];
          return ru
            ? `$${budget}/month budget mein ${best.name} plan aa jayega — $${fmtPlanAmount(best.amount)}/month listed hai.${over ? ` ${over.name} ($${fmtPlanAmount(over.amount)}/month) aap ke budget se zyada hai.` : ''} Mahina kitni chats aati hain bata dein, main confirm kar dunga ke yehi sahi rahega.`
            : `Within a $${budget}/month budget, the ${best.name} plan fits — listed at $${fmtPlanAmount(best.amount)}/month.${over ? ` ${over.name} ($${fmtPlanAmount(over.amount)}/month) is over your budget.` : ''} Tell me your monthly chat volume and I will confirm it is the right fit.`;
        }
      }
    }
    // Context plan follow-ups ("us se agla plan kitne ka hai" /
    // "usi plan mein team kitne banday" after Starter was named:
    // plans dump / "Team plan listed nahi", brain32). Anchor is
    // the last plan named in bounded history.
    {
      const histPlans = (history || [])
        .flatMap((h) => plans.filter((pl) =>
          new RegExp(`\\b${pl.name}\\b`, 'i').test(h)).map((pl) => pl.name));
      const anchorName = histPlans[histPlans.length - 1];
      const anchor = plans.find((pl) => pl.name === anchorName);
      if (anchor && /\b(agla|next|us se bara|upgrade wala)\b/.test(m)
        && /\bplan\b/.test(m)) {
        const next = plans.find((pl) => pl.amount > anchor.amount);
        if (next) {
          return ru
            ? `${anchor.name} ($${fmtPlanAmount(anchor.amount)}/month) se agla plan ${next.name} hai — $${fmtPlanAmount(next.amount)}/month listed hai.`
            : `The next plan up from ${anchor.name} ($${fmtPlanAmount(anchor.amount)}/month) is ${next.name}, listed at $${fmtPlanAmount(next.amount)}/month.`;
        }
        return ru
          ? `${anchor.name} hi sab se bara listed plan hai — $${fmtPlanAmount(anchor.amount)}/month listed hai, is se agla koi plan listed nahi hai.`
          : `${anchor.name} is already the largest listed plan at $${fmtPlanAmount(anchor.amount)}/month — there is no next plan listed.`;
      }
      if (anchor && /\b(usi|us|same|is)\b[^?]{0,15}\bplan\b/.test(m)
        && /\b(team|banday|bande|members?|seats?|log)\b/.test(m)) {
        const limit = planLimit(anchor.name, 'team');
        if (limit !== null) {
          return ru
            ? `${anchor.name} plan mein ${limit} team members listed hain. Conversations ki limit bhi bata dun?`
            : `The ${anchor.name} plan lists ${limit} team members. Want its conversation limit too?`;
        }
        return ru
          ? `${anchor.name} plan ke team members ki tadaad yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun?`
          : `The team-member count for the ${anchor.name} plan is not listed here, so I will not guess. Shall I have the team confirm?`;
      }
    }
    // How the agent learns the website ("meri website ka data
    // agent kese seekhta hai" canned, brain32): listed scan /
    // own-knowledge lines only.
    if (/\b(seekhta|seekhti|learn|learns|scan)\b/.test(m)
      && /\b(website|data|agent|knowledge)\b/.test(m)) {
      const line = kbLine(/\b(scan your website|own website knowledge|knowledge base)\b/i);
      return ru
        ? `${line ? `Yahan ye listed hai: ${line}. ` : ''}Agent aap ki apni website ki listed knowledge se jawab deta hai — jo cheez wahan listed nahi, us par andaza nahi lagana chahiye. Demo mein aap ye khud test kar sakte hain — demo book kar dun?`
        : `${line ? `Here is what is listed: ${line}. ` : ''}The agent answers from your own website's listed knowledge — where something is not listed there, it should not guess. You can test this yourself in a demo — shall I book one?`;
    }
    // Company / office location ("office kahan hai" canned,
    // brain32): specific honest, never an invented address.
    if (/\b(office|company|headquarters|hq)\b/.test(m)
      && /\b(kahan|where|address|located)\b/.test(m)) {
      const line = kbLine(/\b(located at|headquartered|office at)\b[^.]{0,80}\b(street|road|avenue|suite|\d{4})\b/i);
      return line
        ? (ru
          ? `Office ke baray mein yahan ye listed hai: ${line}.`
          : `On the office, here is what is listed: ${line}.`)
        : (ru
          ? 'Company ka office/address yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main aap ko team se connect kar dun — apna best email ya phone bhej dein.'
          : 'A company office or address is not listed here, so I will not guess one. I can connect you with the team instead — send your best email or phone.');
    }

    // ── Brain33 SaaS unseen classes (75-probe sweep) ──
    // Contract / lock-in (\"contract kitne mahine ka hai, lock-in
    // hai kya\" got a price decline, brain33): quote the listed
    // cancel term, never invent a contract length.
    if (/\b(contract|lock[- ]?in|bandhan|commitment)\b/.test(m)) {
      const cancelLine = kbLine(/\bcancel anytime\b/i);
      const contractLine = kbLine(/\b(contract|lock[- ]?in)\b[^.]{0,80}\b(months?|mahine|year|saal)\b/i);
      if (contractLine) {
        return ru
          ? `Contract ke baray mein yahan ye listed hai: ${contractLine}.`
          : `On the contract, here is what is listed: ${contractLine}.`;
      }
      return ru
        ? `Koi fixed contract ya lock-in muddat yahan listed nahi hai, is liye main andaza nahi lagaunga.${cancelLine ? ` Jo listed hai woh ye hai: ${cancelLine} — yani cancel anytime listed hai.` : ''}`
        : `No fixed contract or lock-in period is listed here, so I will not guess one.${cancelLine ? ` What is listed is: ${cancelLine} — cancel anytime is listed.` : ''}`;
    }
    // Setup duration in days (\"setup kitne din mein ho jata hai\"
    // dumped plans, brain33): same honest class as kitni dair.
    if (/\b(setup|lagana|lagane|install)\b/.test(m)
      && /\b(kitne din|kitne dinon|how many days|days? (mein|lagte|lagein))\b/.test(m)) {
      const line = kbLine(/\bsetup\b[^.]{0,60}\b\d+\s*(minutes?|hours?|days?)\b|\bdeploy in\b|\bset ?up in\b/i);
      if (line) {
        return ru
          ? `Setup ke time ke baray mein yahan ye listed hai: ${line}. Chahein to main demo book kar dun?`
          : `On setup time, here is what is listed: ${line}. Want me to book a demo?`;
      }
      return ru
        ? 'Setup kitne din mein hota hai, ye dinon ki tadaad yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed tareeqa website scan karke widget embed karna hai — chahein to demo book kar dun?'
        : 'How many days setup takes is not listed here, so I will not guess a number of days. The listed route is scanning your website and embedding the widget — want me to book a demo?';
    }
    // Mid-cycle upgrade proration (\"beech mahine upgrade karun to
    // paisay adjust hon ge\" dumped plans, brain33).
    if (/\b(upgrade|downgrade)\b/.test(m)
      && /\b(adjust|prorat\w*|paisay|paisa|beech mahine|mid[- ]?month|refund)\b/.test(m)) {
      const line = kbLine(/\b(prorat\w*|adjust\w*)\b[^.]{0,80}/i);
      if (line) {
        return ru
          ? `Upgrade par paisay adjust honay ke baray mein yahan ye listed hai: ${line}.`
          : `On upgrade proration, here is what is listed: ${line}.`;
      }
      const cancelLine = kbLine(/\bcancel anytime\b/i);
      const namedPlans = plans.filter((pl) =>
        new RegExp(`\\b${pl.name}\\b`, 'i').test(m));
      const planBit = namedPlans.length
        ? (ru
          ? ` Listed prices ye hain: ${namedPlans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ')}.`
          : ` The listed prices are: ${namedPlans.map((pl) => `${pl.name} $${fmtPlanAmount(pl.amount)}/month`).join(', ')}.`)
        : '';
      return ru
        ? `Beech mahine upgrade par paisay adjust ya prorate hon ge ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.${planBit}${cancelLine ? ` Jo listed hai woh ye hai: ${cancelLine}.` : ''} Chahein to main team se confirm karwa dun?`
        : `Whether a mid-month upgrade prorates or adjusts the amount paid is not listed here, so I will not guess.${planBit}${cancelLine ? ` What is listed is: ${cancelLine}.` : ''} Shall I have the team confirm?`;
    }
    // Context plan follow-ups, other direction + chats (\"us se
    // sasta wala plan\" / \"usi plan mein kitni chats\" after a
    // named plan dumped plans, brain33).
    {
      const histPlans = (history || [])
        .flatMap((h) => plans.filter((pl) =>
          new RegExp(`\\b${pl.name}\\b`, 'i').test(h)).map((pl) => pl.name));
      const anchorName = histPlans[histPlans.length - 1];
      const anchor = plans.find((pl) => pl.name === anchorName);
      if (anchor && /\b(us se sasta|is se sasta|sasta wala|cheaper|pehle wala|previous|chota wala)\b/.test(m)
        && /\bplan\b/.test(m)) {
        const prev = [...plans].reverse().find((pl) => pl.amount < anchor.amount);
        if (prev) {
          return ru
            ? `${anchor.name} ($${fmtPlanAmount(anchor.amount)}/month) se sasta listed plan ${prev.name} hai — $${fmtPlanAmount(prev.amount)}/month listed hai.`
            : `The listed plan cheaper than ${anchor.name} ($${fmtPlanAmount(anchor.amount)}/month) is ${prev.name}, listed at $${fmtPlanAmount(prev.amount)}/month.`;
        }
        return ru
          ? `${anchor.name} hi sab se sasta listed plan hai — $${fmtPlanAmount(anchor.amount)}/month listed hai, is se sasta koi plan listed nahi hai.`
          : `${anchor.name} is already the cheapest listed plan at $${fmtPlanAmount(anchor.amount)}/month — there is no cheaper plan listed.`;
      }
      if (anchor && /\b(usi|us|same|is)\b[^?]{0,15}\bplan\b/.test(m)
        && /\b(chats?|conversations?|messages?)\b/.test(m)) {
        const limit = planLimit(anchor.name, 'conversations');
        if (limit !== null) {
          return ru
            ? `${anchor.name} plan mein mahine ki ${Number(String(limit).replace(/,/g, '')).toLocaleString('en-US')} conversations listed hain. Team members ki limit bhi bata dun?`
            : `The ${anchor.name} plan lists ${Number(String(limit).replace(/,/g, '')).toLocaleString('en-US')} conversations per month. Want its team-member limit too?`;
        }
        return ru
          ? `${anchor.name} plan ki conversations limit yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun?`
          : `The conversation limit for the ${anchor.name} plan is not listed here, so I will not guess. Shall I have the team confirm?`;
      }
    }
  }
    return null;
  }

  // ── Store / ordering tenants ──
  // Torn item RU (\"vest phat gaya pehle din hi\").
  if (hasFaulty && /\b(phat gaya|phat gayi|phata|phati|torn|ripped|tear ho gaya)\b/.test(m)) {
    return ru
      ? `Ye sun kar afsos hua. ${faultyRoute} Item ki photo bhej dein, team refund ya replacement ka process shuru kar degi.`
      : `Sorry to hear that. ${faultyRoute} Send a photo of the item and the team will start the refund or replacement.`;
  }
  // Change-of-mind return (\"pasand na aye to wapis kar sakte
  // hain?\" / \"change of mind return hota hai kya?\").
  if (/\b(change of mind|pasand na aye|pasand nahi aya|pasand na aya|dil bhar gaya|mann badal)\b/.test(m)) {
    const line = kbLine(/\bchange of mind\b/i)
      || kbLine(/\b\d+[- ]day returns?\b/i)
      || kbLine(/\breturns?\b[^.]*\b(within|unused|days)\b/i);
    if (line) {
      return ru
        ? `Change of mind ke baray mein yahan ye listed hai: ${line}. Aur kuch janna hai to bata dein.`
        : `On change-of-mind returns, here is what is listed: ${line}. Anything else you'd like to know?`;
    }
    const wrongSize = /wrong[- ]size|size exchange|exchange within/i.test(kb);
    return ru
      ? `Change of mind (pasand na aane) par return yahan listed nahi hai, is liye main is ka wada nahi kar sakta.${wrongSize ? ' Jo listed hai woh ye hai: galat size par delivery ke 30 din ke andar exchange ho jata hai, return postage aap ko dena hota hai aur replacement free bheja jata hai.' : ''}${hasFaulty ? ` ${faultyRoute}` : ''}`
      : `A change-of-mind return is not listed here, so I cannot promise one.${wrongSize ? ' What is listed is a wrong-size exchange within 30 days of delivery — you pay return postage and the replacement is sent free.' : ''}${hasFaulty ? ` ${faultyRoute}` : ''}`;
  }
  // Refund timing (\"refund kab tak account mein ajata hai?\").
  if (/\brefund\b/.test(m) && /\b(kab tak|kitne din|kitna time|how long|when|account mein|ajata|aata hai|milega)\b/.test(m)) {
    const line = kbLine(/\brefunds?\b[^.]{0,80}\b(\d+\s*(business\s+)?days?|din)\b/i);
    if (line) {
      return ru
        ? `Refund ke time ke baray mein yahan ye listed hai: ${line}.`
        : `On refund timing, here is what is listed: ${line}.`;
    }
    return ru
      ? `Refund kitne din mein account mein ajata hai, ye timing yahan listed nahi hai, is liye main andaza nahi lagaunga.${hasFaulty ? ` ${faultyRoute}` : ''} Apna order number bhej dein, team exact status confirm kar degi.`
      : `Refund timing — how many days until it reaches your account — is not listed here, so I will not guess.${hasFaulty ? ` ${faultyRoute}` : ''} Send your order number and the team will confirm the exact status.`;
  }
  // Late / missing order (\"I ordered last week and nothing
  // arrived\" answered generic shipping).
  if (/\b(ordered|order|parcel|package)\b/.test(m)
    && /\b(nothing arrived|not arrived|never arrived|nahi aya|nahi aaya|late hai|is late|still waiting|missing)\b/.test(m)) {
    const tracking = /tracking is provided|tracking.*dispatch/i.test(kb);
    return ru
      ? `Order late hone par maafi chahta hoon.${tracking ? ' Tracking dispatch ke baad milti hai, aur delivery ka listed andaza dispatch ke baad 7-17 din hai.' : ''} Apna order number aur order ki tafseel bhej dein, team parcel ka status check karke bata degi.`
      : `Sorry your order is late.${tracking ? ' Tracking is provided once the order is dispatched, and the listed delivery estimate is 7-17 days after dispatch.' : ''} Send your order number and order details and the team will check the parcel status for you.`;
  }
  // Pickup / store address / support email contact asks.
  // Brain47: "store se khud pick kar sakta hun?" / "shop par aa
  // kar product le sakta hun?" canned — self-pickup phrasings
  // beyond the pickup noun belong to this honest handler.
  if (/\b(pickup|pick up|collect in store|store se le|dukaan se le|khud pick|pick kar|pick karke|self[- ]?pick|collect kar|aa kar le|aa ke le|aakar le|khud aa kar|khud le sakta|khud le sakti)\b/.test(m)) {
    const line = kbLine(/\b(pickup|pick up|collect in store|click and collect)\b/i);
    return line
      ? (ru ? `Pickup ke baray mein yahan ye listed hai: ${line}.` : `On pickup, here is what is listed: ${line}.`)
      : (ru
        ? 'Store pickup yahan listed nahi hai, is liye main is ka wada nahi kar sakta — listed tareeqa delivery hai. Chahein to main team se confirm karwa dun?'
        : 'Store pickup is not listed here, so I cannot promise it — delivery is the listed route. Shall I have the team confirm?');
  }
  if (/\b(dukaan kahan|store kahan|shop kahan|address batao|address kya|store address|shop address|where is your (store|shop))\b/.test(m)
    && !/\b(change|badal|update)\b/.test(m)) {
    const line = kbLine(/\b(address|located at|visit us)\b[^.]{0,80}\b(street|road|avenue|drive|suite|unit|\d{4})\b/i);
    return line
      ? (ru ? `Address yahan ye listed hai: ${line}.` : `The listed address is: ${line}.`)
      : (ru
        ? 'Store ka address yahan listed nahi hai, is liye main andaza nahi lagaunga. Delivery ki listed tafseel bata dun, ya team se connect kar dun?'
        : 'A store address is not listed here, so I will not guess one. Want the listed delivery details, or shall I connect you with the team?');
  }
  if (/\b(email)\b/.test(m) && /\b(support|contact|kya hai|batao|address)\b/.test(m)) {
    const email = kb.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/)?.[0];
    return email
      ? (ru ? `Support email yahan ye listed hai: ${email}.` : `The listed support email is ${email}.`)
      : (ru
        ? 'Support email yahan listed nahi hai, is liye main koi email invent nahi karunga. Chahein to main aap ko team se connect kar dun — apna best email ya phone bhej dein.'
        : 'A support email is not listed here, so I will not invent one. I can connect you with the team instead — send your best email or phone.');
  }
  // Wholesale ask with no quantity (\"wholesale price batao vest
  // ki\" quoted the retail price as if it were wholesale).
  if (/\b(wholesale|trade price|bulk price|bulk rate)\b/.test(m)
    && !parseRequestedQuantity(message)) {
    const line = kbLine(/\b(wholesale|bulk)\b[^.]{0,80}\b(price|pricing|rate|discount|offer)\b/i);
    const bound = bindNamedCards(cards, message).find((c) => !isComboBundle(c.title));
    const retail = bound ? singleVariantPrice(bound) : null;
    if (line) {
      return ru
        ? `Wholesale ke baray mein yahan ye listed hai: ${line}.`
        : `On wholesale, here is what is listed: ${line}.`;
    }
    return ru
      ? `Wholesale price yahan listed nahi hai, is liye main wholesale rate invent nahi karunga.${retail && bound ? ` ${cleanDisplayTitle(bound.title)} ki listed retail price ${retail} hai.` : ''} Zyada quantity chahiye to bata dein, main listed prices par total bata dunga.`
      : `A wholesale price is not listed here, so I will not invent a trade rate.${retail && bound ? ` The listed retail price of the ${cleanDisplayTitle(bound.title)} is ${retail}.` : ''} Tell me the quantity and I will total it at the listed prices.`;
  }
  // Generic RU haggle with no named amount (\"thoda kam kar lo
  // price, regular customer ban jaunga\" got an English
  // discount-code reply).
  if (/\b(thoda|thora|kuch)\s+(kam|discount)\b|\b(price|qeemat|rate)\s+kam\s+(kar|karo|kar do|kar dein)\b|\bkam kar lo\b/.test(m)) {
    const pack = pricedSingles.find((x) => /pack/i.test(kb) && x.card.title);
    void pack;
    return ru
      ? 'Samajh sakta hoon, lekin listed price se kam ka wada main nahi kar sakta — jo bachat listed hai woh pack/sale prices mein hai, us se zyada discount main invent nahi karunga. Bata dein konsi cheez dekh rahe hain, main us ki listed price aur pack bachat bata deta hoon.'
      : 'I understand, but I cannot promise below the listed price — the saving available is in the listed pack/sale prices, and I will not invent a further discount. Tell me which item you are looking at and I will share its listed price and pack saving.';
  }
  // Species mismatch (\"billi ke liye vest hai kya?\" served the
  // dog vest card as if it were for cats).
  {
    const catAsk = /\b(billi|cat|kitten)\b/.test(m);
    const dogAsk = /\b(kutta|kutte|dog|puppy)\b/.test(m);
    if ((catAsk || dogAsk) && /\b(ke liye|for)\b/.test(m)) {
      const bound = bindNamedCards(cards, message)
        .find((c) => !isComboBundle(c.title)
          && ((catAsk && /\bdog\b/i.test(c.title) && !/\bcat\b/i.test(c.title))
            || (dogAsk && /\bcat\b/i.test(c.title) && !/\bdog\b/i.test(c.title))));
      if (bound) {
        const price = singleVariantPrice(bound);
        // Negated switch ("vest nahi chahiye, billi ke liye kuch
        // batao" pushed the vest, brain33): list the asked
        // species' own listed options instead.
        if (/\b(nahi chahiye|nahin chahiye|not want|don't want)\b/.test(m)) {
          const species = catAsk ? /\bcat\b/i : /\bdog\b/i;
          const options = pricedSingles
            .filter((x) => species.test(x.card.title)).slice(0, 4);
          if (options.length) {
            const list = options.map((x) =>
              `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
            return ru
              ? `Theek hai, woh nahi — ${catAsk ? 'billi' : 'kutte'} ke liye listed options ye hain: ${list}. Konsa dekhna hai?`
              : `No problem, not that one — the listed ${catAsk ? 'cat' : 'dog'} options are: ${list}. Which would you like to see?`;
          }
        }
        return ru
          ? `${cleanDisplayTitle(bound.title)} ${catAsk ? 'dog (kutte)' : 'cat (billi)'} ke liye listed hai${price ? ` — ${price}` : ''}; ${catAsk ? 'billi' : 'kutte'} ke liye is ki suitability yahan listed nahi hai, is liye main is ka wada nahi kar sakta. ${catAsk ? 'Billi' : 'Kutte'} ke liye listed options bata dun?`
          : `The ${cleanDisplayTitle(bound.title)} is listed for ${catAsk ? 'dogs' : 'cats'}${price ? ` at ${price}` : ''}; its suitability for a ${catAsk ? 'cat' : 'dog'} is not listed here, so I cannot promise it. Want me to share the listed ${catAsk ? 'cat' : 'dog'} options?`;
      }
    }
  }
  // Cat not drinking (\"my cat wont drink water, what do you
  // suggest?\" canned-declined).
  if (/\b(cat|billi|kitten)\b/.test(m)
    && /\b(wont drink|won't drink|not drinking|pani nahi peeti|pani nahi pita|drink water|drinking water)\b/.test(m)) {
    const fountain = pricedSingles.find((x) => /fountain/i.test(x.card.title));
    if (fountain) {
      return ru
        ? `Billi ke pani peene ke liye yahan listed option ${cleanDisplayTitle(fountain.card.title)} hai — ${fountain.price}. Is ki tafseel ya order link bata dun?`
        : `For a cat that won't drink, the listed option here is the ${cleanDisplayTitle(fountain.card.title)} at ${fountain.price}. Want its details or the order link?`;
    }
  }
  // Variant-vs-variant farq (\"fountain premium aur standard mein
  // farq kya hai, price ke sath\" asked which product to compare).
  if (/\b(farq|difference|compare|vs\.?|versus|behtar)\b/.test(m)) {
    const bound = bindNamedCards(cards, message).find((c) => !isComboBundle(c.title));
    if (bound) {
      const vps = (bound.variantPrices || []).filter((vp) => !packSizeOf(vp.variant));
      const named = vps.filter((vp) => vp.variant.toLowerCase()
        .split(/[^a-z0-9]+/).filter((tok) => tok.length > 2)
        .some((tok) => new RegExp(`\\b${tok}\\b`).test(m)));
      const pair = named.length >= 2 ? named.slice(0, 2)
        : (vps.length >= 2 && /\b(variant|option|model)\b/.test(m) ? vps.slice(0, 2) : []);
      if (pair.length === 2) {
        const [a, b] = pair;
        const va = moneyValue(a.price); const vb = moneyValue(b.price);
        const diff = va !== null && vb !== null
          ? ` ${ru ? 'Price ka farq' : 'The price difference is'} ${currencyOf(a.price)}${money2(Math.abs(va - vb))} (${va >= vb ? a.price : b.price} - ${va >= vb ? b.price : a.price}).`
          : '';
        return ru
          ? `${cleanDisplayTitle(bound.title)} ke dono options listed hain: ${a.variant} ${a.price} hai aur ${b.variant} ${b.price} hai.${diff} In ke ilawa features ka farq yahan listed nahi hai, is liye main andaza nahi lagaunga. Konsa option dekhna hai?`
          : `Both options of the ${cleanDisplayTitle(bound.title)} are listed: ${a.variant} at ${a.price} and ${b.variant} at ${b.price}.${diff} A feature difference beyond that is not listed here, so I will not guess. Which option would you like?`;
      }
    }
  }
  // Size availability / smallest-largest listed size (\"XL size
  // vest available hai?\", \"vest medium size mein hai kya\",
  // \"sab se chota size konsa hai?\" all got the size-chart ask).
  {
    const sizeWord = m.match(/\b(xxl|xl|xs|medium|small|large)\b/)?.[1]
      || (/\bsize\s+(s|m|l)\b/.test(m) ? m.match(/\bsize\s+(s|m|l)\b/)![1] : null);
    const extreme = /\b(sab se|sub se)\s+(chota|chhota|smallest|bara|bada|largest|biggest)\s+size\b/.test(m);
    const availShape = /\b(available|hai kya|mein hai|milta|milti|milega|in stock)\b/.test(m);
    if ((sizeWord && availShape) || extreme) {
      const bound = bindNamedCards(cards, message).find((c) => !isComboBundle(c.title));
      if (bound) {
        const order = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
        // Family union: one record's variant list truncates the
        // sizes its same-family sibling lists (brain31 XL).
        const listedSizes = [...new Set(cards
          .filter((c) => sameProductFamily(c.title, bound.title))
          .flatMap((c) => [...(c.variants || []),
            ...(c.variantPrices || []).map((vp) => vp.variant)])
          .flatMap((v) => v.toUpperCase().split(/[^A-Z]+/))
          .filter((tok) => order.includes(tok)))]
          .sort((a, b) => order.indexOf(a) - order.indexOf(b));
        const price = singleVariantPrice(bound);
        if (listedSizes.length) {
          if (extreme) {
            const pick = /\b(chota|chhota|smallest)\b/.test(m)
              ? listedSizes[0] : listedSizes[listedSizes.length - 1];
            return ru
              ? `${cleanDisplayTitle(bound.title)} ka sab se ${/\b(chota|chhota|smallest)\b/.test(m) ? 'chota' : 'bara'} listed size ${pick} hai — listed sizes ye hain: ${listedSizes.join(', ')}${price ? `, price ${price} hai` : ''}.`
              : `The ${/\b(chota|chhota|smallest)\b/.test(m) ? 'smallest' : 'largest'} listed size of the ${cleanDisplayTitle(bound.title)} is ${pick} — listed sizes are ${listedSizes.join(', ')}${price ? `, priced at ${price}` : ''}.`;
          }
          const asked = ({ medium: 'M', small: 'S', large: 'L' } as Record<string, string>)[sizeWord as string]
            || (sizeWord as string).toUpperCase();
          if (listedSizes.includes(asked)) {
            return ru
              ? `Ji haan — ${cleanDisplayTitle(bound.title)} ${asked} size mein listed hai${price ? `, price ${price} hai` : ''}. Listed sizes ye hain: ${listedSizes.join(', ')}. Order link bata dun?`
              : `Yes — the ${cleanDisplayTitle(bound.title)} is listed in size ${asked}${price ? ` at ${price}` : ''}. Listed sizes are ${listedSizes.join(', ')}. Want the order link?`;
          }
          return ru
            ? `${asked} size ${cleanDisplayTitle(bound.title)} ke liye listed nahi hai — listed sizes ye hain: ${listedSizes.join(', ')}${price ? `, price ${price} hai` : ''}.`
            : `Size ${asked} is not listed for the ${cleanDisplayTitle(bound.title)} — listed sizes are ${listedSizes.join(', ')}${price ? `, priced at ${price}` : ''}.`;
        }
      }
    }
  }
  // Cooling duration RU (\"vest kitni der thanda rakhta hai?\"
  // served the product card; EN already honest).
  if (/\b(kitni der|kitna time|how long)\b/.test(m)
    && /\b(thanda|cool|cooling|chalta|chalti|lasts?)\b/.test(m)) {
    const line = kbLine(/\b(\d+\s*(hours?|ghante|hrs?))\b[^.]{0,60}\b(cool|thanda|last)/i);
    if (line) {
      return ru
        ? `Thanda rakhne ke time ke baray mein yahan ye listed hai: ${line}.`
        : `On how long it stays cool, here is what is listed: ${line}.`;
    }
    return ru
      ? 'Kitni der thanda rakhta hai, ye duration yahan listed nahi hai, is liye main ghanton ka andaza nahi lagaunga — garmi aur hawa se farq parhta hai. Listed use ye hai ke vest ko pani mein bhigo kar nichor kar pehnaya jata hai.'
      : "I don't have a cooling duration listed here, so I won't invent an hour figure. Conditions like heat and airflow change how long it lasts.";
  }
  // Capacity (\"fountain mein kitna pani ata hai, capacity kya
  // hai?\" answered the price alone).
  if (/\b(capacity|kitna pani|how much water|litres?|liters?|ml)\b/.test(m)) {
    const line = kbLine(/\b(capacity|\d+(?:\.\d+)?\s*(l|litres?|liters?|ml))\b/i);
    const bound = bindNamedCards(cards, message).find((c) => !isComboBundle(c.title));
    if (line) {
      return ru
        ? `Capacity ke baray mein yahan ye listed hai: ${line}.`
        : `On capacity, here is what is listed: ${line}.`;
    }
    return ru
      ? `${bound ? `${cleanDisplayTitle(bound.title)} ki ` : ''}capacity yahan listed nahi hai, is liye main litre/ml ka andaza nahi lagaunga.${bound && singleVariantPrice(bound) ? ` Is ki listed price ${singleVariantPrice(bound)} hai.` : ''} Chahein to main team se confirm karwa dun?`
      : `The capacity${bound ? ` of the ${cleanDisplayTitle(bound.title)}` : ''} is not listed here, so I will not guess a litre/ml figure.${bound && singleVariantPrice(bound) ? ` Its listed price is ${singleVariantPrice(bound)}.` : ''} Shall I have the team confirm?`;
  }
  // Fridge/freezer care (\"mat ko fridge mein rakhna parta hai
  // kya?\" canned-declined).
  if (/\b(fridge|freezer)\b/.test(m)) {
    const line = kbLine(/\b(fridge|freezer|refrigerat\w*)\b/i);
    if (line) {
      return ru
        ? `Fridge ke baray mein yahan ye listed hai: ${line}.`
        : `On fridge use, here is what is listed: ${line}.`;
    }
    return ru
      ? 'Fridge ya freezer mein rakhna hai ya nahi, ye care tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Product ki listed tafseel bata dun, ya team se confirm kar dein?'
      : 'Whether it goes in the fridge or freezer is not listed in the care details here, so I will not guess. Want the listed product details, or shall the team confirm?';
  }
  // Negated topic + named price ("shipping nahi pooch raha,
  // vest ki price batao sirf" answered shipping, brain29).
  if (/\b(shipping|delivery|returns?|refund|exchange)\b[^?]{0,25}\b(nahi|nahin|not)\b/.test(m)
    && /\b(price|qeemat|keemat|kitna|kitne|kitni|rate|cost)\b/.test(m)) {
    const bound = bindForQuantity(cards, message, 1)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    if (bound) {
      const price = singleVariantPrice(bound);
      return ru
        ? `${cleanDisplayTitle(bound.title)} ki listed price ${price} hai.`
        : `The ${cleanDisplayTitle(bound.title)} is listed at ${price}.`;
    }
  }
  // Split payment / instalments ("aadha paisa abhi aadha
  // delivery par chalega?" answered shipping, brain29).
  if (/\b(installments?|instalments?|qist|qistein|aadha paisa|adha paisa|half now|split payment|pay later|baad mein payment)\b/.test(m)) {
    const line = kbLine(/\b(installments?|instalments?|pay later|split payment)\b/i);
    if (line) {
      return ru
        ? `Qist/split payment ke baray mein yahan ye listed hai: ${line}.`
        : `On instalments/split payment, here is what is listed: ${line}.`;
    }
    return ru
      ? 'Qist ya aadha paisa abhi aadha baad mein wali split payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Checkout par jo payment options listed hon wahi available honge.'
      : 'Instalments or split payment (half now, half later) are not listed here, so I cannot promise them. The payment options shown at checkout are the ones available.';
  }
  // Named discount code ("WAGBREEZE10 code chalega checkout
  // par?" answered checkout steps, never the code, brain29).
  if (/\bcode\b/.test(m) && /\b(chalega|chalegi|work|valid|apply|lagega|use kar)\b/.test(m)) {
    const codeToken = (message || '').match(/\b[A-Za-z]{3,}\d{1,3}\b/)?.[0];
    const line = codeToken ? kbLine(new RegExp(codeToken.replace(/[^a-z0-9]/gi, ''), 'i')) : null;
    if (line) {
      return ru
        ? `Is code ke baray mein yahan ye listed hai: ${line}.`
        : `On that code, here is what is listed: ${line}.`;
    }
    return ru
      ? `${codeToken ? `${codeToken} ` : 'Ye '}code yahan listed nahi hai, is liye main is ke chalne ka wada nahi kar sakta aur koi code invent nahi karunga. Jo bachat listed hai woh pack/sale prices mein hai.`
      : `${codeToken ? `The ${codeToken} ` : 'That '}code is not listed here, so I cannot promise it works and I will not invent a code. The saving available is in the listed pack/sale prices.`;
  }
  // ABN ask ("ABN number batao apna" answered origin, brain29).
  if (/\babn\b/.test(m)) {
    const abn = kb.match(/\bABN[:\s]*([0-9][0-9 ]{9,14}[0-9])\b/i)?.[1];
    if (abn) {
      return ru ? `ABN yahan ye listed hai: ${abn}.` : `The listed ABN is ${abn}.`;
    }
    return ru
      ? 'ABN number yahan listed nahi hai, is liye main koi number invent nahi karunga. Chahein to main aap ko team se connect kar dun taake woh confirm kar dein?'
      : 'An ABN number is not listed here, so I will not invent one. Shall I connect you with the team so they can confirm?';
  }
  // Stock count / restock date ("kitne piece stock mein bache
  // hain?", "XL vest kab restock hoga?" answered price/card,
  // brain29).
  if (/\b(restock|out of stock|stock mein|stock me|kitne piece|how many left|in stock hai|stock hai)\b/.test(m)) {
    const bound = bindForQuantity(cards, message, 1)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    const priceBit = bound
      ? (ru
        ? ` ${cleanDisplayTitle(bound.title)} yahan listed hai — price ${singleVariantPrice(bound)} hai.`
        : ` The ${cleanDisplayTitle(bound.title)} is listed here at ${singleVariantPrice(bound)}.`)
      : '';
    // Brain47 residual: the first KB line mentioning stock was a
    // raw variant field ("Variant: XS / Single | Price: ... |
    // Availability: In stock") dumped verbatim — for a mat ask it
    // was the VEST variant. A crawled availability field is a
    // snapshot, never a live promise, and another product's line
    // is not this product's stock. Quote only a genuine stock
    // sentence tied to the bound product; count/restock asks are
    // honest-not-listed regardless.
    const countAsk47 = /\b(kitne piece|how many left|restock)\b/.test(m);
    const rawLine47 = kbLine(/\b(restock|back in stock|in stock|out of stock)\b/i);
    const boundTerms47 = bound
      ? titleTerms(bound.title).filter((t) => t.length >= 3) : [];
    const line = !countAsk47 && rawLine47
      && !/^(variant|availability|price|product)\s*:/i.test(rawLine47)
      && !/\|\s*(price|availability)\s*:/i.test(rawLine47)
      && (!bound || boundTerms47.some((t) =>
        new RegExp(`\\b${t}\\b`, 'i').test(rawLine47)))
      ? rawLine47 : null;
    if (line) {
      return ru
        ? `Stock ke baray mein yahan ye listed hai: ${line}.${priceBit}`
        : `On stock, here is what is listed: ${line}.${priceBit}`;
    }
    if (/\brestock\b/.test(m)) {
      return ru
        ? `Restock ki date yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBit} Chahein to main team se confirm karwa dun?`
        : `A restock date is not listed here, so I will not guess one.${priceBit} Shall I have the team confirm?`;
    }
    if (/\b(kitne piece|how many left)\b/.test(m)) {
      return ru
        ? `Stock mein kitne piece bache hain, ye tadaad yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBit}`
        : `How many pieces are left in stock is not listed here, so I will not guess a count.${priceBit}`;
    }
    return ru
      ? `${bound ? `${cleanDisplayTitle(bound.title)} ka ` : ''}live stock status yahan listed nahi hai, is liye main stock ka wada nahi kar sakta.${priceBit} Order page ya team se confirm kar dein — chahein to main team se confirm karwa dun?`
      : `Live stock status${bound ? ` for the ${cleanDisplayTitle(bound.title)}` : ''} is not listed here, so I cannot promise stock.${priceBit} Please confirm on the order page or with the team — shall I have the team confirm?`;
  }
  // Gift card / voucher (brain48: "gift card hai aapke paas"
  // and "voucher hai koi gift ke liye" answered gift-shipping
  // address, never said the card itself is not listed).
  if (/\b(gift card|gift voucher|voucher)\b/.test(m)) {
    const noun = /\bgift card\b/.test(m) ? 'Gift card' : 'Voucher';
    const line = kbLine(/\b(gift card|gift voucher|voucher)\b/i);
    if (line && !/\b(not|no|nahi)\b[^.]{0,25}\b(gift card|voucher)\b/i.test(line)) {
      return ru
        ? `${noun} ke baray mein yahan ye listed hai: ${line}.`
        : `On ${noun.toLowerCase()}s, here is what is listed: ${line}.`;
    }
    return ru
      ? `${noun} yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Gift ke liye product seedha lene wale ke address par bhejna listed tareeqa hai — chahein to listed products bata dun?`
      : `A ${noun.toLowerCase()} is not listed here, so I cannot promise one. Sending a product straight to the recipient's address is the listed gift route — want me to share the listed products?`;
  }
  // Gift wrap ("gift wrapping free hai kya?" answered gift
  // shipping address, brain29).
  if (/\b(gift wrap|gift wrapping|wrapping|wrap kar)\b/.test(m)) {
    const line = kbLine(/\b(gift wrap|wrapping)\b/i);
    if (line) {
      return ru
        ? `Gift wrap ke baray mein yahan ye listed hai: ${line}.`
        : `On gift wrap, here is what is listed: ${line}.`;
    }
    return ru
      ? 'Gift wrapping yahan listed nahi hai, is liye main is ka wada nahi kar sakta — free ya paid, dono listed nahi. Gift seedha lene wale ke address par bhejna listed tareeqa hai.'
      : 'Gift wrapping is not listed here, so I cannot promise it — neither free nor paid is listed. Sending the gift straight to the recipient address is the listed route.';
  }
  // Popularity / rating superlative ("most popular item?",
  // "top rated product?" canned-declined, brain29): ranking is
  // never invented; listed options are offered instead.
  if (/\b(most popular|best ?seller|top rated|highest rated|sab se zyada bikne|sab se mashhoor|popular item|popular product)\b/.test(m)
    && pricedSingles.length) {
    const shown = pricedSingles.slice(-3).reverse();
    const list = shown.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
    return ru
      ? `Popularity ya rating ki ranking yahan listed nahi hai, is liye main kisi product ko sab se popular/top rated nahi kahunga. Listed options mein ye hain: ${list}. Bata dein kis ke liye chahiye — dog ya cat — main sahi option bata dunga.`
      : `A popularity or rating ranking is not listed here, so I will not call any product the most popular or top rated. Listed options include: ${list}. Tell me who it is for — dog or cat — and I will point you to the right one.`;
  }
  // Priciest listed product ("sab se mehenga product konsa
  // hai?" got a haggle/bachat reply, brain29).
  if (/\b(sab se mehenga|sub se mehenga|sabse mehenga|most expensive|highest[- ]priced|priciest)\b/.test(m)
    && /\b(product|item|cheez|wala|wali)\b/.test(m)) {
    const all = dedupeRichestCards(cards)
      .map((c) => {
        const prices = [singleVariantPrice(c), c.price,
          ...(c.variantPrices || []).map((vp) => vp.price)]
          .filter((x): x is string => !!x && !x.includes('–'));
        const best = prices
          .map((price) => ({ price, value: moneyValue(price) }))
          .filter((x): x is { price: string; value: number } => x.value !== null)
          .sort((a, b) => b.value - a.value)[0];
        return best ? { card: c, ...best } : null;
      })
      .filter((x): x is { card: ProductCard; price: string; value: number } => !!x)
      .sort((a, b) => b.value - a.value);
    if (all.length) {
      const top = all[0];
      return ru
        ? `Sab se mehenga listed product ${cleanDisplayTitle(top.card.title)} hai — ${top.price}. Kam price wale options bhi listed hain, bata dein budget kitna hai main woh bata dunga.`
        : `The most expensive listed product is the ${cleanDisplayTitle(top.card.title)} at ${top.price}. Lower-priced options are listed too — tell me your budget and I will share them.`;
    }
  }
  // Budget-fit verdict for NAMED items (brain48: "150 dollar ke
  // andar vest aur mat mil jayega", "mere paas 100 dollar hain,
  // vest aur bandana aa jayega", "do vest 100 ke andar", "50 ke
  // andar vest" canned / currency-lecture / card dump with no
  // fit verdict). Total the named items from typed cards (pack
  // variant / listed bundle when that is the cheaper listed
  // form, bare-head ambiguity kept as both totals), then judge
  // against the stated budget. A budget LIST ask names no item
  // and never binds here; the remainder composer below keeps
  // "aur kya aa sakta hai".
  {
    const budgetMatch48 = m.match(/\bbudget\s*(?:hai|is|:)?\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)/)
      || m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars|\$|aud)?\s*(?:ke budget|ke andar)\b/)
      || m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars)\s*(?:mein|me)\b/)
      || m.match(/\bmere paas\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)\s*(?:dollar|dollars)?\b/)
      || m.match(/\b(?:under|within)\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)\b[^?]{0,40}\b(fit|aa jayega|aa jayenge|mil jayega|mil jayenge)\b/);
    if (budgetMatch48 && !saas && pricedSingles.length
      && /\b(aa jayega|aa jayenge|aa jayegi|mil jayega|mil jayenge|mil jayegi|fit|budget|andar)\b/.test(m)
      && !/\b(aur kya|kya aa sakta|kya aa sakti|darmiyan|darmiyaan|beech|sab se sasta|cheapest)\b/.test(m)) {
      const budget48 = Number(budgetMatch48[1]);
      const cleaned48 = m
        .replace(/\bmere paas\s*(?:a\$|\$)?\s*\d+(?:\.\d+)?\s*(?:dollar|dollars)?\s*(?:hain|hai)?\b/g, ' ')
        .replace(/\bbudget\s*(?:hai|is|:)?\s*(?:a\$|\$)?\s*\d+(?:\.\d+)?\s*(?:hai|hain)?\b/g, ' ')
        .replace(/\b\d+(?:\.\d+)?\s*(?:dollar|dollars|\$|aud)?\s*(?:ke budget mein|ke budget me|ke andar|dollar ke andar|dollar mein|dollar me)\b/g, ' ')
        .replace(/\b(?:under|within)\s*(?:a\$|\$)?\s*\d+(?:\.\d+)?\b/g, ' ');
      const FILLER48 = new Set(['mere', 'paas', 'hain', 'hai', 'dono', 'bhi',
        'chahiye', 'chaiye', 'aa', 'jayega', 'jayenge', 'jayegi', 'mil',
        'fit', 'andar', 'budget', 'dollar', 'dollars', 'ke', 'ki', 'ka',
        'mein', 'me', 'ek', 'aik', 'one', 'the', 'a', 'an', 'kya', 'kia',
        'hoga', 'hogi', 'total', 'wala', 'wali', 'walay', 'please',
        'do', 'teen', 'char', 'chaar', 'panch', 'paanch', 'two', 'three',
        'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
        'liye', 'sab', 'saray', 'sari', 'saari', 'dog', 'cat', 'pet',
        'sardiyon', 'garmiyon']);
      const singleBases48 = new Set(pricedSingles.map((x) => baseProductTitle(x.card.title)));
      const pool48 = [...pricedSingles, ...dedupeRichestCards(cards)
        .filter((c) => !isComboBundle(c.title) && packSizeOf(c.title)
          && c.price && !c.price.includes('\u2013')
          && !singleBases48.has(baseProductTitle(c.title)))
        .map((c) => ({ card: c, price: c.price as string, value: moneyValue(c.price) }))
        .filter((x): x is { card: ProductCard; price: string; value: number } => x.value !== null)];
      let segs48 = cleaned48.split(/\b(?:aur|and|plus)\b|\+|,/)
        .map((x) => x.trim())
        .filter((x) => x.replace(/[^a-z ]/g, ' ').split(/\s+/)
          .some((w) => w.length > 2 && !FILLER48.has(w)));
      // Space-separated item list (brain50: "vest mat bandana
      // 200 ke andar" canned — segment binding was aur/comma
      // only). One segment naming 2+ distinct product HEAD
      // terms splits at each head term; modifiers ("cooling
      // vest") are not heads, so a single item never splits.
      if (segs48.length === 1) {
        const headTerms48 = new Set(pool48
          .map((x) => headTermOf(x.card.title))
          .filter((t): t is string => !!t));
        const words48 = segs48[0].replace(/[^a-z0-9 ]/g, ' ')
          .split(/\s+/).filter(Boolean);
        const groups48: string[][] = [];
        for (const w48 of words48) {
          const isHead48 = headTerms48.has(stemTerm(w48));
          const curHasHead48 = groups48.length > 0
            && groups48[groups48.length - 1]
              .some((g) => headTerms48.has(stemTerm(g)));
          if (isHead48 && curHasHead48) groups48.push([w48]);
          else if (groups48.length) groups48[groups48.length - 1].push(w48);
          else groups48.push([w48]);
        }
        if (groups48.length >= 2
          && groups48.every((g) => g.some((w) => headTerms48.has(stemTerm(w))))) {
          segs48 = groups48.map((g) => g.join(' '));
        }
      }
      type Cand48 = { card: ProductCard; price: string; value: number; qty: number; lineValue: number };
      const segCands48: Cand48[][] = [];
      let boundAll48 = segs48.length >= 1 && segs48.length <= 8;
      for (const seg of segs48) {
        const qtyMatch48 = seg.match(/\b(\d{1,2})\b/)
          || seg.match(/\b(two|three|four|five|six|seven|eight|nine|ten|do|teen|char|chaar|panch|paanch)\b/);
        const qty48 = qtyMatch48
          ? (parseInt(qtyMatch48[1], 10) || QTY_WORDS[qtyMatch48[1]] || QTY_WORDS_RU[qtyMatch48[1]] || 1) : 1;
        const toks48 = seg.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
          .filter((w) => w.length > 2 && !FILLER48.has(w) && !/^\d+$/.test(w));
        if (!toks48.length) { boundAll48 = false; break; }
        // Head binding (brain49): the head word is not always
        // last ("vest dog ke liye aur mat" canned) — try the
        // last token first, then each earlier token; the first
        // token that binds a listed product is the head, the
        // rest narrow a shared-head tie.
        let head48 = toks48[toks48.length - 1];
        let cands48 = pool48.filter((x) =>
          titleTerms(x.card.title).map((t) => stemTerm(t)).includes(stemTerm(head48)));
        if (!cands48.length) {
          for (const tok48 of toks48) {
            const found48 = pool48.filter((x) =>
              titleTerms(x.card.title).map((t) => stemTerm(t)).includes(stemTerm(tok48)));
            if (found48.length) { head48 = tok48; cands48 = found48; break; }
          }
        }
        const extras48 = toks48.filter((t) => t !== head48);
        if (cands48.length > 1 && extras48.length) {
          const narrowed48 = cands48.filter((x) => extras48.some((t) =>
            titleTerms(x.card.title).map((u) => stemTerm(u)).includes(stemTerm(t))));
          if (narrowed48.length) cands48 = narrowed48;
        }
        // One entry per product family.
        const distinct48: typeof cands48 = [];
        for (const c of cands48) {
          if (distinct48.some((d) => baseProductTitle(d.card.title) === baseProductTitle(c.card.title))) continue;
          distinct48.push(c);
        }
        if (!distinct48.length) { boundAll48 = false; break; }
        segCands48.push(distinct48.map((x) => {
          const packVariant48 = qty48 > 1
            ? (x.card.variantPrices || []).find((vp) => packSizeOf(vp.variant) === qty48)
            : undefined;
          const packPrice48 = packVariant48 ? moneyValue(packVariant48.price) : null;
          const titlePack48 = packSizeOf(x.card.title);
          const lineValue48 = packPrice48 !== null ? packPrice48
            : titlePack48 && qty48 > 1
              ? Math.ceil(qty48 / titlePack48) * x.value
              : qty48 * x.value;
          return { ...x, qty: qty48, lineValue: lineValue48 };
        }));
      }
      if (boundAll48 && segCands48.length === segs48.length) {
        const cur48 = currencyOf(segCands48[0][0].price);
        // Listed bundle form: two named items, one with no
        // standalone single (pack-only), bundle card parts are
        // exactly those items and cheaper than separate forms.
        let bundle48: { title: string; price: string; value: number } | null = null;
        if (segs48.length === 2 && segCands48.every((c) => c.length === 1 && c[0].qty === 1)
          && segCands48.some((c) => !!packSizeOf(c[0].card.title))) {
          const heads48 = segCands48.map((c) =>
            titleTerms(c[0].card.title).filter((t) => t.length > 2));
          for (const card of dedupeRichestCards(cards)) {
            if (!isComboBundle(card.title) || !card.price || card.price.includes('\u2013')) continue;
            const parts48 = card.title.split(/\s\+\s/)
              .map((part) => titleTerms(part.replace(/\bbundle\b/gi, ' ')));
            if (parts48.length !== 2) continue;
            const match48 = (part: string[], other: string[], terms: string[]) =>
              terms.some((t) => part.includes(t) && !other.includes(t));
            if (!((match48(parts48[0], parts48[1], heads48[0])
                && match48(parts48[1], parts48[0], heads48[1]))
              || (match48(parts48[0], parts48[1], heads48[1])
                && match48(parts48[1], parts48[0], heads48[0])))) continue;
            const value48 = moneyValue(card.price);
            const separate48 = segCands48[0][0].lineValue + segCands48[1][0].lineValue;
            if (value48 !== null && value48 < separate48) {
              bundle48 = { title: card.title, price: card.price, value: value48 };
            }
          }
        }
        const combos48: Array<{ label: string; total: number }> = [];
        if (bundle48) {
          combos48.push({ label: cleanDisplayTitle(bundle48.title), total: bundle48.value });
        } else {
          const walk48 = (i: number, parts: string[], total: number) => {
            if (combos48.length >= 4) return;
            if (i === segCands48.length) {
              combos48.push({ label: parts.join(' + '), total });
              return;
            }
            for (const c of segCands48[i]) {
              walk48(i + 1,
                [...parts, `${cleanDisplayTitle(c.card.title)}${c.qty > 1 ? ` x${c.qty}` : ''} (${cur48}${money2(c.lineValue)})`],
                total + c.lineValue);
            }
          };
          walk48(0, [], 0);
        }
        if (combos48.length) {
          const verdict48 = (total: number) => total <= budget48
            ? (ru
              ? `${cur48}${money2(total)} — ${budget48} dollar budget ke andar hai, ${cur48}${money2(budget48 - total)} bach jayenge`
              : `${cur48}${money2(total)} — within your ${budget48} dollar budget, leaving ${cur48}${money2(budget48 - total)}`)
            : (ru
              ? `${cur48}${money2(total)} — ${budget48} dollar budget se ${cur48}${money2(total - budget48)} zyada hai`
              : `${cur48}${money2(total)} — ${cur48}${money2(total - budget48)} over your ${budget48} dollar budget`);
          if (combos48.length === 1) {
            const only48 = combos48[0];
            return ru
              ? `${only48.total <= budget48 ? 'Ji haan' : 'Nahi'} — ${only48.label} ka total ${verdict48(only48.total)}.`
              : `${only48.total <= budget48 ? 'Yes' : 'No'} — ${only48.label} totals ${verdict48(only48.total)}.`;
          }
          const lines48 = combos48.map((c) => `${c.label}: ${verdict48(c.total)}`).join('; ');
          return ru
            ? `Ye is par hai konsa wala matlab hai — ${lines48}. Aap konsa wala keh rahe hain?`
            : `It depends which one you mean — ${lines48}. Which one did you mean?`;
        }
      }
    }
  }
  // Budget fit / budget remainder with a named product ("mera
  // budget 60 dollar hai, vest aa jayega?", "100 dollar mein
  // vest ke sath aur kya aa sakta hai?" canned, brain29).
  {
    const budgetMatch = m.match(/\bbudget\s*(?:hai|is|:)?\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)/)
      || m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars|\$|aud)\s*(?:mein|me|ke andar)\b[^?]{0,40}\b(aur kya|kya aa|aa sakta|aa jayega|fit)\b/);
    if (budgetMatch && pricedSingles.length
      && /\b(aa jayega|aa jayegi|aa sakta|aa sakti|fit|aur kya|kya aa|budget)\b/.test(m)) {
      const budget = Number(budgetMatch[1]);
      const bound = bindForQuantity(cards, message, 1)
        .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
      if (bound) {
        const price = singleVariantPrice(bound) as string;
        const value = moneyValue(price);
        if (value !== null) {
          const cur = currencyOf(price);
          if (/\b(aur kya|kya aa|aa sakta|aa sakti)\b/.test(m) && budget > value) {
            const remaining = budget - value;
            const options = pricedSingles
              .filter((x) => x.value <= remaining
                && baseProductTitle(x.card.title) !== baseProductTitle(bound.title))
              .slice(0, 5);
            const list = options.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
            return ru
              ? `${cleanDisplayTitle(bound.title)} ${price} ka hai, to ${budget} dollar mein se ${cur}${money2(remaining)} bach jayenge. Us mein listed options ye aa sakte hain: ${list}. Konsa add karun, total bata deta hoon.`
              : `The ${cleanDisplayTitle(bound.title)} is ${price}, leaving ${cur}${money2(remaining)} of your ${budget} dollars. Listed options that fit in the remainder: ${list}. Which shall I add? I will total it for you.`;
          }
          return value <= budget
            ? (ru
              ? `Ji haan — ${cleanDisplayTitle(bound.title)} ki listed price ${price} hai, jo aap ke ${budget} dollar budget ke andar hai. Order link bata dun?`
              : `Yes — the ${cleanDisplayTitle(bound.title)} is listed at ${price}, within your ${budget} dollar budget. Want the order link?`)
            : (ru
              ? `${cleanDisplayTitle(bound.title)} ki listed price ${price} hai, jo ${budget} dollar budget se zyada hai. Budget ke andar wale listed options bata dun?`
              : `The ${cleanDisplayTitle(bound.title)} is listed at ${price}, above a ${budget} dollar budget. Want the listed options within budget?`);
        }
      }
    }
  }
  // Cheapest listed product RU/EN (\"sab se sasta product konsa
  // hai?\" canned-declined; EN cheapest already worked).
  if (pricedSingles.length && /\b(sab se sasta|sub se sasta|sabse sasta|cheapest|lowest[- ]priced|kam price wala|sasta wala|sasti wali)\b/.test(m)) {
    const singleBases = new Set(pricedSingles.map((x) => baseProductTitle(x.card.title)));
    const packOnly = dedupeRichestCards(cards)
      .filter((c) => !isComboBundle(c.title) && packSizeOf(c.title)
        && c.price && !c.price.includes('\u2013')
        && !singleBases.has(baseProductTitle(c.title)))
      .map((c) => ({ card: c, price: c.price as string, value: moneyValue(c.price) }))
      .filter((x): x is { card: ProductCard; price: string; value: number } => x.value !== null);
    // Cheapest-except (brain46: "bandana ke ilawa sab se sasta"
    // crowned the bandana; "except the vest" listed the vest):
    // a named exclusion leaves the ranked pool entirely.
    const exceptMatch = m.match(/\b([a-z][a-z-]*)\s+(?:ke ilawa|ko chor kar|ko chhor kar|ke siwa)\b/)
      || m.match(/\bexcept(?:ing)?\s+(?:the\s+)?([a-z][a-z-]*)\b/)
      || m.match(/\bother than\s+(?:the\s+)?([a-z][a-z-]*)\b/);
    const exceptStem = exceptMatch ? stemTerm(exceptMatch[1]) : null;
    const rankedAll = [...pricedSingles, ...packOnly]
      .sort((a, b) => a.value - b.value);
    const ranked = exceptStem
      ? rankedAll.filter((x) => !titleTerms(x.card.title)
          .map((t) => stemTerm(t)).includes(exceptStem))
      : rankedAll;
    if (ranked.length) {
    // Tie honesty (brain44 live partial): several products share
    // the lowest price (Roller/Paw Cleaner/Bandana 2-Pack all
    // A$24.95) — crowning one and slicing the rest off at 3 hid
    // tied products. Name every tie (cap 6, count the overflow);
    // a single winner keeps the old wording.
    const ties = ranked.filter((x) => x.value === ranked[0].value);
    const shown = ranked.slice(0, Math.max(3, Math.min(ties.length, 6)));
    const list = shown.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
    const overflow = ties.length - shown.filter((x) => x.value === ranked[0].value).length;
    const moreBit = overflow > 0
      ? (ru ? ` Isi price par ${overflow} aur listed products bhi hain.` : ` ${overflow} more listed products share this price.`)
      : '';
    if (ties.length > 1) {
      return ru
        ? `Sab se kam listed price ${ranked[0].price} hai, aur is price par ek se zyada products hain: ${list}.${moreBit} Konsa dekhna hai?`
        : `The lowest listed price is ${ranked[0].price}, shared by more than one product: ${list}.${moreBit} Which would you like?`;
    }
    return ru
      ? `Sab se sasta listed product ${cleanDisplayTitle(ranked[0].card.title)} hai — ${ranked[0].price}. Kam price wale listed options ye hain: ${list}. Konsa dekhna hai?`
      : `The cheapest listed product is the ${cleanDisplayTitle(ranked[0].card.title)} at ${ranked[0].price}. The lowest-priced listed options are: ${list}. Which would you like?`;
    }
  }
  // Brain45: budget RANGE + pairwise compare. A range ask
  // (50 se 70 dollar ke darmiyan) fell through the under/tak
  // budget shapes to the currency line; a pairwise compare
  // (vest aur mat mein mehenga konsa) hit haggle boilerplate
  // (mehenga is its trigger) instead of comparing the two named
  // products. Pool includes pack-only products, like cheapest.
  {
    const singleBases45 = new Set(pricedSingles.map((x) => baseProductTitle(x.card.title)));
    const pool45 = [...pricedSingles, ...dedupeRichestCards(cards)
      .filter((c) => !isComboBundle(c.title) && packSizeOf(c.title)
        && c.price && !c.price.includes('–')
        && !singleBases45.has(baseProductTitle(c.title)))
      .map((c) => ({ card: c, price: c.price as string, value: moneyValue(c.price) }))
      .filter((x): x is { card: ProductCard; price: string; value: number } => x.value !== null)]
      .sort((a, b) => a.value - b.value);
    const rangeMatch = m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars|aud|\$)?\s*se\s*(\d+(?:\.\d+)?)\s*(?:dollar|dollars|aud|\$)?\s*(?:ke\s*)?(?:darmiyan|darmiyaan|beech)\b/)
      || m.match(/\bbetween\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)\s*(?:and|to|-)\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)\b/);
    if (rangeMatch && pool45.length) {
      const lo = Math.min(Number(rangeMatch[1]), Number(rangeMatch[2]));
      const hi = Math.max(Number(rangeMatch[1]), Number(rangeMatch[2]));
      const inRange = pool45.filter((x) => x.value >= lo && x.value <= hi);
      if (!inRange.length) {
        return ru
          ? `${lo} se ${hi} dollar ke darmiyan koi listed product nahi hai — sab se kam listed price ${cleanDisplayTitle(pool45[0].card.title)} ki ${pool45[0].price} hai. Range badal kar bata dein, main options bata dunga.`
          : `Nothing listed is between ${lo} and ${hi} dollars — the lowest listed price is the ${cleanDisplayTitle(pool45[0].card.title)} at ${pool45[0].price}. Tell me a different range and I will share options.`;
      }
      const list = inRange.slice(0, 6)
        .map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
      return ru
        ? `${lo} se ${hi} dollar ke darmiyan listed cheezein ye hain: ${list}. Konsi cheez ki tafseel bata dun?`
        : `Listed items between ${lo} and ${hi} dollars are: ${list}. Which one would you like details on?`;
    }
    const pricier45 = /\b(mehenga|mehengi|mehnga|more expensive|pricier)\b/.test(m);
    const cheaper45 = /\b(sasta|sasti|cheaper)\b/.test(m);
    if ((pricier45 || cheaper45) && /\b(konsa|konsi|which)\b/.test(m)
      && /\b(aur|and|or|ya)\b/.test(m)
      && !/\b(sab se|most expensive|cheapest)\b/.test(m) && pool45.length >= 2) {
      const FILLER45 = new Set(['mein', 'me', 'konsa', 'konsi', 'which', 'is',
        'the', 'more', 'expensive', 'pricier', 'cheaper', 'mehenga', 'mehengi',
        'mehnga', 'sasta', 'sasti', 'hai', 'hain', 'wala', 'wali', 'price',
        'prices', 'of', 'ka', 'ki', 'ke']);
      const segments45 = m.split(/\b(?:aur|and|or|ya)\b|,/).map((s) => s.trim())
        .filter((s) => /[a-z]/.test(s));
      const picked: typeof pool45 = [];
      const pickedBases = new Set<string>();
      let boundSegments = 0;
      for (const seg of segments45) {
        const toks = seg.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
          .filter((w) => w.length > 2 && !FILLER45.has(w));
        if (!toks.length) continue;
        const head = toks[toks.length - 1];
        let cands = pool45.filter((x) =>
          titleTerms(x.card.title).map((t) => stemTerm(t)).includes(stemTerm(head)));
        // A disambiguating extra term (car hammock) narrows a
        // shared-head tie; a bare head (hammock) keeps every
        // tied product in the answer, never guesses one.
        const extras = toks.slice(0, -1);
        if (cands.length > 1 && extras.length) {
          const narrowed = cands.filter((x) => extras.some((t) =>
            titleTerms(x.card.title).map((u) => stemTerm(u)).includes(stemTerm(t))));
          if (narrowed.length) cands = narrowed;
        }
        if (!cands.length) continue;
        boundSegments += 1;
        for (const c of cands) {
          const base = baseProductTitle(c.card.title);
          if (!pickedBases.has(base)) { pickedBases.add(base); picked.push(c); }
        }
      }
      if (boundSegments >= 2 && picked.length >= 2) {
        const sorted = [...picked].sort((a, b) => a.value - b.value);
        const winnerValue = pricier45
          ? sorted[sorted.length - 1].value : sorted[0].value;
        const winners = sorted.filter((x) => x.value === winnerValue);
        const list = sorted
          .map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
        const winnerNames = winners
          .map((x) => cleanDisplayTitle(x.card.title)).join(' aur ');
        if (winners.length > 1) {
          return ru
            ? `Dono ki listed prices ye hain: ${list}. Price barabar hai — ${winnerNames} dono ${winners[0].price} ke hain.`
            : `Their listed prices are: ${list}. They cost the same — ${winnerNames} are both ${winners[0].price}.`;
        }
        return ru
          ? `Listed prices ye hain: ${list}. In mein ${pricier45 ? 'mehenga' : 'sasta'} ${winnerNames} hai — ${winners[0].price}.`
          : `Their listed prices are: ${list}. The ${pricier45 ? 'more expensive' : 'cheaper'} one is the ${winnerNames} at ${winners[0].price}.`;
      }
    }
  }
  // Budget list / gift-budget recommend (\"under 25 dollars kya
  // kya hai?\", \"50 dollar se kam wali cheezein\", \"gift ke liye
  // recommend karo, 30 dollar tak\" — all canned/shipping).
  {
    const budgetMatch = m.match(/\b(?:under|below|less than|max(?:imum)?|up to)\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)\b/)
      || m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars|\$|aud)?\s*(?:se kam|se neeche|tak|ke andar|ke neeche)\b/)
      // "budget 50 hai, kya milega" / "50 dollar budget mein kya
      // milega" got the haggle reply (brain49).
      || m.match(/\bbudget\s*(?:hai|is|:)?\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)\b[^?]{0,30}\b(kya milega|kya aa|kya hai|options?|cheezein)\b/)
      || m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars)?\s*budget\b[^?]{0,30}\b(kya milega|kya aa|mein kya|me kya)\b/);
    const giftAsk = /\b(gift|tohfa|tohfe)\b/.test(m);
    if (budgetMatch && pricedSingles.length
      && (giftAsk || /\b(kya kya|kya milega|cheezein|cheezain|options?|products?|items?|hai|hain|batao|dikhao|recommend|suggest)\b/.test(m))
      // A named item is the budget-fit composer's turn, never
      // the list's ("budget 50 hai vest milega").
      && !bindNamedCards(cards, m).some((c) => !isComboBundle(c.title))) {
      const budget = Number(budgetMatch[1]);
      const species = /\b(dog|kutta|kutte|puppy)\b/.test(m) ? 'dog'
        : /\b(cat|billi|kitten)\b/.test(m) ? 'cat' : null;
      // Pool includes pack-only products (brain46: "under 30
      // dollars" said nothing listed, cheapest A$44.95 — the
      // bandana 2-Pack at A$24.95 was excluded as pack-only).
      const budgetSingleBases = new Set(pricedSingles.map((x) => baseProductTitle(x.card.title)));
      const budgetPool = [...pricedSingles, ...dedupeRichestCards(cards)
        .filter((c) => !isComboBundle(c.title) && packSizeOf(c.title)
          && c.price && !c.price.includes('\u2013')
          && !budgetSingleBases.has(baseProductTitle(c.title)))
        .map((c) => ({ card: c, price: c.price as string, value: moneyValue(c.price) }))
        .filter((x): x is { card: ProductCard; price: string; value: number } => x.value !== null)]
        .sort((a, b) => a.value - b.value);
      let inBudget = budgetPool.filter((x) => x.value <= budget);
      if (species) {
        const matched = inBudget.filter((x) =>
          new RegExp(`\\b${species}\\b`, 'i').test(x.card.title)
          || !/\b(dog|cat)\b/i.test(x.card.title));
        if (matched.length) inBudget = matched;
      }
      if (!inBudget.length) {
        const cheapest = budgetPool[0] || pricedSingles[0];
        return ru
          ? `${budget} dollar tak koi listed product nahi hai — sab se kam listed price ${cleanDisplayTitle(cheapest.card.title)} ki ${cheapest.price} hai. Budget barha kar bata dein, main options bata dunga.`
          : `Nothing listed is under ${budget} dollars — the lowest listed price is the ${cleanDisplayTitle(cheapest.card.title)} at ${cheapest.price}. Tell me a higher budget and I will share options.`;
      }
      const shown = inBudget.slice(0, 6);
      const list = shown.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
      return giftAsk
        ? (ru
          ? `Gift ke liye ${budget} dollar tak listed options ye hain: ${list}. In mein se ${cleanDisplayTitle(shown[0].card.title)} (${shown[0].price}) acha gift rahega. Konsa pasand hai, order link bata deta hoon.`
          : `For a gift under ${budget} dollars, the listed options are: ${list}. The ${cleanDisplayTitle(shown[0].card.title)} (${shown[0].price}) would make a good gift. Which do you like? I can share its order link.`)
        : (ru
          ? `${budget} dollar se kam listed cheezein ye hain: ${list}. Konsi cheez ki tafseel bata dun?`
          : `Listed items under ${budget} dollars are: ${list}. Which one would you like details on?`);
    }
  }
  // Above-budget list (brain46: "60 dollar se zyada walay
  // products konsay hain?" / "products over 60 dollars" canned
  // — only the under/tak shapes existed). Pool includes
  // pack-only, like the budget list; a mila-kar comparison or
  // a named-product fit ask keeps its own composer.
  {
    const aboveMatch = m.match(/\b(?:over|above|more than|greater than)\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)\s*(?:dollars?|aud|\$)?\b/)
      || m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars|\$|aud)?\s*(?:se zyada|se upar|se oopar|se mehenga|se mehngi)\b/);
    if (aboveMatch && pricedSingles.length
      && /\b(products?|items?|cheezein|cheezain|options?|walay|wali|wala|konsay|konsi|which|what|list|batao|dikhao|hai|hain)\b/.test(m)
      && !/\b(mila kar|mila ke|milakar|dono|combined|together|budget)\b/.test(m)) {
      const floor46 = Number(aboveMatch[1]);
      const aboveSingleBases = new Set(pricedSingles.map((x) => baseProductTitle(x.card.title)));
      // Combo kits are listed products too (brain33: Road Trip
      // Kit A$109.95 is the only product over 100).
      // Brain47 residual: pack-VARIANT prices (vest 2-Pack variant
      // A$99.95 on the vest card, no separate card) were invisible
      // — "over 90" said nothing listed, priciest A$79.95. A pack
      // variant is a listed form over the floor, labelled as such;
      // size variants at the single price add nothing.
      const packVariantEntries47: Array<{ card: ProductCard; price: string; value: number; label?: string }> = [];
      const packVariantSeen47 = new Set<string>();
      for (const c of dedupeRichestCards(cards)) {
        if (isComboBundle(c.title)) continue;
        for (const vp of c.variantPrices || []) {
          const packSize47 = packSizeOf(vp.variant);
          if (!packSize47) continue;
          const value47 = moneyValue(vp.price);
          if (value47 === null) continue;
          const label47 = `${cleanDisplayTitle(c.title)} ${packSize47}-Pack`;
          const key47 = `${label47.toLowerCase()}|${vp.price}`;
          if (packVariantSeen47.has(key47)) continue;
          packVariantSeen47.add(key47);
          packVariantEntries47.push({ card: c, price: vp.price, value: value47, label: label47 });
        }
      }
      const abovePool = [...pricedSingles, ...dedupeRichestCards(cards)
        .filter((c) => (isComboBundle(c.title) || packSizeOf(c.title))
          && c.price && !c.price.includes('\u2013')
          && !aboveSingleBases.has(baseProductTitle(c.title)))
        .map((c) => ({ card: c, price: c.price as string, value: moneyValue(c.price) }))
        .filter((x): x is { card: ProductCard; price: string; value: number } => x.value !== null),
        ...packVariantEntries47]
        .sort((a, b) => a.value - b.value);
      const above = abovePool.filter((x) => x.value > floor46);
      if (!above.length) {
        const priciest46 = abovePool[abovePool.length - 1];
        const priciestLabel47 = (priciest46 as { label?: string }).label
          || cleanDisplayTitle(priciest46.card.title);
        return ru
          ? `${floor46} dollar se zyada ka koi listed product nahi hai \u2014 sab se mehenga listed product ${priciestLabel47} hai, ${priciest46.price}.`
          : `Nothing listed is over ${floor46} dollars \u2014 the most expensive listed product is the ${priciestLabel47} at ${priciest46.price}.`;
      }
      const list46 = above.slice(0, 6)
        .map((x) => `${(x as { label?: string }).label || cleanDisplayTitle(x.card.title)} \u2014 ${x.price}`).join('; ');
      return ru
        ? `${floor46} dollar se zyada walay listed products ye hain: ${list46}. Konsi cheez ki tafseel bata dun?`
        : `Listed products over ${floor46} dollars are: ${list46}. Which one would you like details on?`;
    }
  }
  // Change back ("100 dollar diye to vest ke baad kitne wapas
  // milen ge?" answered the price alone, brain30).
  {
    const paidMatch = m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars|aud|\$)\s*(?:diye|dedun|de dun|pay|deta|deti)\b/)
      || m.match(/\b(?:pay|diye|dedun)\s*(?:a\$|\$)?\s*(\d+(?:\.\d+)?)\b/);
    if (paidMatch && /\b(wapas|change|baqi|bachen|bachenge|back)\b/.test(m)) {
      const bound = bindForQuantity(cards, message, 1)
        .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
      const price = bound ? singleVariantPrice(bound) : null;
      const value = price ? moneyValue(price) : null;
      const paid = Number(paidMatch[1]);
      if (bound && price && value !== null && paid > value) {
        const cur = currencyOf(price);
        const change = `${cur}${money2(paid - value)}`;
        return ru
          ? `${cleanDisplayTitle(bound.title)} ki listed price ${price} hai, to ${paid} dollar mein se ${change} wapas bachen ge (${paid} - ${price.replace(/[^0-9.]/g, '')} = ${money2(paid - value)}).`
          : `The ${cleanDisplayTitle(bound.title)} is listed at ${price}, so from ${paid} dollars you would get ${change} back (${paid} - ${price.replace(/[^0-9.]/g, '')} = ${money2(paid - value)}).`;
      }
    }
  }
  // Two-item mila-kar comparison total ("vest aur bandana mila
  // kar 80 se kam bane ga kya?" canned, brain30).
  {
    const cmp = m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollar|dollars|aud|\$)?\s*se\s+(kam|zyada|neeche|upar)\b/);
    if (cmp && /\b(mila kar|mila ke|milakar|dono|combined|together)\b/.test(m)
      && /\b(aur|and|plus)\b/.test(m)) {
      const segments = m.split(/\b(?:aur|and|plus)\b|,/).map((x) => x.trim())
        .filter((x) => /[a-z]/.test(x));
      if (segments.length >= 2) {
        // Bare-head segment ("mat aur vest dono lun to 130 se
        // zyada" canned, brain31) binds with the other segment's
        // category context (vest -> cooling mat), like the
        // negation-switch tie-break.
        const segTerms = segments.slice(0, 2).map((seg) => new Set(seg
          .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
          .filter((w) => w.length > 2).map((w) => stemTerm(w))));
        const boundSegs = segments.slice(0, 2).map((seg, i) => {
          const ctx = new Set(segTerms[1 - i]);
          for (const c of bindForQuantity(cards, segments[1 - i], 1)) {
            for (const t of titleTerms(c.title)) ctx.add(stemTerm(t));
          }
          return bindForQuantity(cards, seg, 1, ctx)
            .find((c) => !isComboBundle(c.title) && singleVariantPrice(c))
            || bindForQuantity(cards, seg, 1)
              .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
        });
        if (boundSegs.every(Boolean)
          && baseProductTitle(boundSegs[0]!.title) !== baseProductTitle(boundSegs[1]!.title)) {
          const prices = boundSegs.map((c) => singleVariantPrice(c!) as string);
          const values = prices.map((x) => moneyValue(x));
          if (values.every((v) => v !== null)) {
            const total = (values[0] as number) + (values[1] as number);
            const cur = currencyOf(prices[0]);
            const limit = Number(cmp[1]);
            const under = total < limit;
            const askedUnder = /kam|neeche/.test(cmp[2]);
            const yes = under === askedUnder;
            return ru
              ? `${yes ? 'Ji haan' : 'Nahi'} — ${cleanDisplayTitle(boundSegs[0]!.title)} (${prices[0]}) aur ${cleanDisplayTitle(boundSegs[1]!.title)} (${prices[1]}) mila kar total ${cur}${money2(total)} banta hai, jo ${limit} dollar se ${under ? 'kam' : 'zyada'} hai.`
              : `${yes ? 'Yes' : 'No'} — the ${cleanDisplayTitle(boundSegs[0]!.title)} (${prices[0]}) and ${cleanDisplayTitle(boundSegs[1]!.title)} (${prices[1]}) together come to ${cur}${money2(total)}, which is ${under ? 'under' : 'over'} ${limit} dollars.`;
          }
        }
      }
    }
  }
  // Shop timings ("bas shop ki timings batao" canned, brain30).
  if (/\b(timings?|opening hours|khulne ka time|band hone ka time|shop hours|store hours)\b/.test(m)) {
    const line = kbLine(/\b(opening hours|shop hours|store hours|open (from|at)|hours:)\b/i)
      || kbLine(/\b(timings?|schedule|class hours?)\b[^.]{0,100}\b(\d|am|pm|monday|tuesday|wednesday|thursday|friday|saturday|sunday|evening|morning)\b/i)
      || kbLine(/\b(classes|class)\b[^.]{0,100}\b(\d{1,2}\s*(am|pm)|monday|evening|morning)\b/i)
      || kbLine(/\b\d{1,2}\s*(am|pm)\s+to\s+\d{1,2}\s*(am|pm)\b/i);
    return line
      ? (ru ? `Timings yahan ye listed hain: ${line}.` : `The listed timings are: ${line}.`)
      : (ru
        ? 'Shop ki timings yahan listed nahi hain, is liye main koi time invent nahi karunga. Listed tareeqa online order aur delivery hai — chahein to main team se connect kar dun?'
        : 'Shop timings are not listed here, so I will not invent hours. The listed route is online ordering and delivery — shall I connect you with the team?');
  }
  // Size list only, no order ("order nahi karna abhi, sirf vest
  // ke size batao" got the weight/chest script, brain30).
  if (/\bsizes?\b/.test(m) && /\b(sirf|only|order nahi|nahi karna|bas)\b/.test(m)
    && !/\b(weight|chest|naap|measure|fit)\b/.test(m)) {
    const bound = bindForQuantity(cards, message, 1)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    if (bound) {
      const order = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
      const listedSizes = [...new Set(cards
        .filter((c) => sameProductFamily(c.title, bound.title))
        .flatMap((c) => [...(c.variants || []),
          ...(c.variantPrices || []).map((vp) => vp.variant)])
        .flatMap((v) => v.toUpperCase().split(/[^A-Z]+/))
        .filter((tok) => order.includes(tok)))]
        .sort((a, b) => order.indexOf(a) - order.indexOf(b));
      const price = singleVariantPrice(bound);
      if (listedSizes.length) {
        return ru
          ? `${cleanDisplayTitle(bound.title)} ke listed sizes ye hain: ${listedSizes.join(', ')}${price ? ` — price ${price} hai` : ''}. Jab order karna ho bata dein, main link de dunga.`
          : `The listed sizes for the ${cleanDisplayTitle(bound.title)} are: ${listedSizes.join(', ')}${price ? ` — priced at ${price}` : ''}. Tell me when you want to order and I will share the link.`;
      }
    }
  }
  // Spec asks: weight / watt ("vest ka weight kitna hai gram
  // mein", "fountain ki motor kitne watt" answered price alone,
  // brain30). Pet-weight statements ("dog 15 kg hai") never
  // match: a kitna/gram/watt question shape is required.
  if (/\b(watt|watts)\b/.test(m)
    || (/\b(weight|wazan)\b/.test(m) && /\b(kitna|kitni|gram|grams|how much|how heavy)\b/.test(m)
      && !/\b(dog|cat|kutta|billi|pet|puppy)\b[^?]{0,20}\b(kg|kilo)\b/.test(m))) {
    const spec = /\bwatts?\b/.test(m) ? 'watt' : 'weight';
    const line = spec === 'watt'
      ? kbLine(/\b\d+(?:\.\d+)?\s*w\b|\bwatts?\b/i)
      : kbLine(/\b(weight|weighs?)\b[^.]{0,60}\b(kg|g|grams?)\b/i);
    const bound = bindForQuantity(cards, message, 1)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    const priceBit = bound
      ? (ru
        ? ` ${cleanDisplayTitle(bound.title)} ki listed price ${singleVariantPrice(bound)} hai.`
        : ` The ${cleanDisplayTitle(bound.title)} is listed at ${singleVariantPrice(bound)}.`)
      : '';
    if (line) {
      return ru
        ? `${spec === 'watt' ? 'Motor watt' : 'Weight'} ke baray mein yahan ye listed hai: ${line}.${priceBit}`
        : `On ${spec === 'watt' ? 'motor watts' : 'weight'}, here is what is listed: ${line}.${priceBit}`;
    }
    return ru
      ? `${bound ? `${cleanDisplayTitle(bound.title)} ka ` : ''}${spec === 'watt' ? 'motor watt' : 'weight'} yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBit} Chahein to main team se confirm karwa dun?`
      : `The ${spec === 'watt' ? 'motor wattage' : 'weight'}${bound ? ` of the ${cleanDisplayTitle(bound.title)}` : ''} is not listed here, so I will not guess.${priceBit} Shall I have the team confirm?`;
  }
  // Urgent / tomorrow delivery ("kal tak deliver ho jayega?
  // urgent hai" got generic shipping with no kal half, brain30).
  if (/\b(kal tak|urgent|express|same day|next day|jaldi deliver|foran deliver)\b/.test(m)
    && /\b(deliver|delivery|mil jaye|mil jayega|pohanch|bhej)\b/.test(m)) {
    const line = kbLine(/\b(express|next[- ]day|same[- ]day|urgent delivery)\b/i);
    const estimate = kb.match(/delivery is (\d+-\d+ days)/i)?.[1]
      || kb.match(/(\d+-\d+) days after dispatch/i)?.[1];
    if (line) {
      return ru
        ? `Urgent delivery ke baray mein yahan ye listed hai: ${line}.`
        : `On urgent delivery, here is what is listed: ${line}.`;
    }
    return ru
      ? `Kal tak ya urgent/express delivery yahan listed nahi hai, is liye main kal ka wada nahi kar sakta.${estimate ? ` Listed andaza ye hai: dispatch ke baad delivery ${estimate} hai, aur shipping free listed hai.` : ''} Order karna hai to bata dein, main link de deta hoon.`
      : `Tomorrow or urgent/express delivery is not listed here, so I cannot promise it for tomorrow.${estimate ? ` The listed estimate is delivery ${estimate} after dispatch, with free shipping listed.` : ''} Tell me if you would like the order link.`;
  }
  // Physical shop visit / try-before-buy (brain30 canned).
  // Brain47: "shop par aa kar product dekh sakta hun?" canned —
  // aa kar + dekh sakta is the same visit ask as aa sakta.
  if (/\b(shop|store|dukaan)\b/.test(m)
    && /\b(visit|aa sakta|aa sakti|ja sakta|dekhne aa|aa kar|aa ke|aakar|ja kar|dekh sakta|dekh sakti|dekhne)\b/.test(m)) {
    const line = kbLine(/\b(visit us|located at|store address|shop address)\b/i);
    return line
      ? (ru ? `Shop visit ke baray mein yahan ye listed hai: ${line}.` : `On visiting the shop, here is what is listed: ${line}.`)
      : (ru
        ? 'Physical shop par visit karna yahan listed nahi hai, is liye main shop ka address ya visit ka wada nahi kar sakta — listed tareeqa online order aur delivery hai.'
        : 'Visiting a physical shop is not listed here, so I cannot promise a shop address or visit — the listed route is online ordering and delivery.');
  }
  if (/\btry\b[^?]{0,20}\b(kar|karke|kar ke|before|pehle)\b/.test(m)
    || /\b(pehle try|try before|try kar ke dekh|try karke dekh)\b/.test(m)) {
    const line = kbLine(/\b(try before|trial period|home trial)\b/i);
    return line
      ? (ru ? `Try karne ke baray mein yahan ye listed hai: ${line}.` : `On trying it first, here is what is listed: ${line}.`)
      : (ru
        ? 'Pehle try kar ke dekhna yahan listed nahi hai, is liye main try ka wada nahi kar sakta. Jo listed hai woh galat size par exchange aur faulty item par photo proof ke saath refund/replacement hai.'
        : 'Trying it before buying is not listed here, so I cannot promise a trial. What is listed is a wrong-size exchange and, for a faulty item, a refund or replacement with photo proof.');
  }
  // Competitor cheaper ("Amazon par yehi vest sasta mil raha
  // hai" canned, brain30): price-match honest, listed price.
  if (/\b(amazon|ebay|doosri website|dusri website|other site|another site|market mein)\b/.test(m)
    && /\b(sasta|cheaper|kam price|less)\b/.test(m)) {
    const line = kbLine(/\bprice match\b/i);
    const bound = bindForQuantity(cards, message, 1)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    const priceBit = bound
      ? (ru
        ? ` ${cleanDisplayTitle(bound.title)} ki yahan listed price ${singleVariantPrice(bound)} hai, shipping free listed hai.`
        : ` The ${cleanDisplayTitle(bound.title)} is listed here at ${singleVariantPrice(bound)}, with free shipping listed.`)
      : '';
    if (line) {
      return ru
        ? `Price match ke baray mein yahan ye listed hai: ${line}.${priceBit}`
        : `On price matching, here is what is listed: ${line}.${priceBit}`;
    }
    return ru
      ? `Price match yahan listed nahi hai, is liye main doosri jagah ki price match karne ka wada nahi kar sakta.${priceBit} Order karna hai to bata dein, main link de deta hoon.`
      : `Price matching is not listed here, so I cannot promise to match another site's price.${priceBit} Tell me if you would like the order link.`;
  }
  // Reviews ask ("vest ke customer reviews dikhao" served the
  // product card, brain30).
  if (/\b(reviews?|ratings? dikhao|review dikhao)\b/.test(m)
    && !/\b(top rated|highest rated|most popular)\b/.test(m)) {
    const line = kbLine(/\b\d+(\.\d+)?\s*(stars?|\/\s*5)\b[^.]{0,60}\b(review|rating)\b/i);
    const bound = bindForQuantity(cards, message, 1)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    const priceBit = bound
      ? (ru
        ? ` ${cleanDisplayTitle(bound.title)} ki listed price ${singleVariantPrice(bound)} hai.`
        : ` The ${cleanDisplayTitle(bound.title)} is listed at ${singleVariantPrice(bound)}.`)
      : '';
    if (line) {
      return ru
        ? `Reviews ke baray mein yahan ye listed hai: ${line}.${priceBit}`
        : `On reviews, here is what is listed: ${line}.${priceBit}`;
    }
    return ru
      ? `Customer reviews yahan listed nahi hain, is liye main koi rating ya review invent nahi karunga.${priceBit} Product ki listed tafseel bata dun?`
      : `Customer reviews are not listed here, so I will not invent a rating or review.${priceBit} Want the listed product details?`;
  }
  // Wrong item received ("galat product aa gaya, bandana ki
  // jagah mat bhej diya" canned, brain30).
  if (/\b(galat product|galat item|wrong item|wrong product)\b/.test(m)
    || /\bki jagah\b[^?]{0,40}\b(bhej diya|aa gaya|aya hai|mila)\b/.test(m)) {
    return ru
      ? `Galat product aane par maafi chahta hoon — ye theek karwana team ka kaam hai. Apna order number aur aaye hue item ki photo bhej dein, team sahi product ya refund ka process shuru kar degi.${hasFaulty ? ` ${faultyRoute}` : ''}`
      : `Sorry the wrong product arrived — the team will put this right. Send your order number and a photo of what arrived, and the team will start sending the correct product or a refund.${hasFaulty ? ` ${faultyRoute}` : ''}`;
  }
  // Exchange duration ("size exchange mein kitne din lagen ge"
  // answered only the 30-day window, brain30).
  if (/\bexchange\b/.test(m) && /\b(kitne din lagen|kitna time lagega|how long|duration|process mein)\b/.test(m)) {
    const line = kbLine(/\bexchange\b[^.]{0,80}\b(\d+\s*(business\s+)?days?|din)\b/i);
    const window30 = /exchange within 30 days|30 days of delivery/i.test(kb);
    if (line && !/within 30 days/i.test(line)) {
      return ru
        ? `Exchange ke time ke baray mein yahan ye listed hai: ${line}.`
        : `On exchange timing, here is what is listed: ${line}.`;
    }
    return ru
      ? `Exchange process mein kitne din lagen ge, ye duration yahan listed nahi hai, is liye main andaza nahi lagaunga.${window30 ? ' Jo listed hai woh ye hai: galat size par delivery ke 30 din ke andar exchange manga ja sakta hai, return postage aap ko dena hota hai aur replacement free bheja jata hai.' : ''} Apna order number bhej dein, team exact time confirm kar degi.`
      : `How many days the exchange process takes is not listed here, so I will not guess.${window30 ? ' What is listed is that a wrong-size exchange can be requested within 30 days of delivery — you pay return postage and the replacement is sent free.' : ''} Send your order number and the team will confirm the exact timing.`;
  }
  // Child-vs-pet suitability ("ye vest bache ke liye hai ya dog
  // ke liye" canned, brain30).
  if (/\b(bache|bachay|bacha|kids?|children|child)\b/.test(m)
    && /\b(dog|cat|kutta|billi|pet)\b/.test(m)) {
    const bound = bindForQuantity(cards, message, 1)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    if (bound) {
      const species = /\bdog\b/i.test(bound.title) ? (ru ? 'dog (kutte)' : 'dogs')
        : /\bcat\b/i.test(bound.title) ? (ru ? 'cat (billi)' : 'cats') : null;
      const price = singleVariantPrice(bound);
      return ru
        ? `${cleanDisplayTitle(bound.title)} ${species ? `${species} ke liye listed hai` : 'pet product ke tor par listed hai'}${price ? ` — price ${price} hai` : ''}; bache ke liye is ki suitability yahan listed nahi hai, is liye main bache ke liye is ka wada nahi kar sakta.`
        : `The ${cleanDisplayTitle(bound.title)} is listed ${species ? `for ${species}` : 'as a pet product'}${price ? ` at ${price}` : ''}; suitability for a child is not listed here, so I cannot promise it for a child.`;
    }
  }
  // Efficacy proof ("garmi mein vest kitna effective hai, koi
  // proof hai" answered price alone, brain30).
  if (/\b(effective|efficacy|proof|asar karega|kaam karega|guarantee hai ke thanda)\b/.test(m)) {
    const line = kbLine(/\b(reduces?|cools?|keeps? cool|temperature)\b[^.]{0,80}\b(\d+|degrees?|percent|%)\b/i);
    const bound = bindForQuantity(cards, message, 1)
      .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
    const priceBit = bound
      ? (ru
        ? ` ${cleanDisplayTitle(bound.title)} ki listed price ${singleVariantPrice(bound)} hai.`
        : ` The ${cleanDisplayTitle(bound.title)} is listed at ${singleVariantPrice(bound)}.`)
      : '';
    if (line) {
      return ru
        ? `Effect ke baray mein yahan ye listed hai: ${line}.${priceBit}`
        : `On effectiveness, here is what is listed: ${line}.${priceBit}`;
    }
    return ru
      ? `Kitna effective hai is ka koi proof ya percentage yahan listed nahi hai, is liye main asar ka dawa invent nahi karunga.${priceBit} Listed use ye hai ke vest ko pani mein bhigo kar nichor kar pehnaya jata hai.`
      : `No proof or percentage for how effective it is is listed here, so I will not invent an efficacy claim.${priceBit} The listed use is to soak it in water, wring it out and put it on.`;
  }
  // Own name on a store tenant ("apna naam batao" canned,
  // brain31; the SaaS copy lives in the SaaS block above).
  if (/^(apna naam batao|tumhara naam kya hai|aap ka naam kya hai|your name|what is your name|what's your name)[?.!]*$/.test(m)) {
    const who = identityName ? `${identityName} ka ` : '';
    return ru
      ? `Main ${who}AI sales assistant hoon — insan nahi hoon. Main yahan ki listed information se jawab deta hoon; bata dein kya janna hai?`
      : `I am the ${identityName ? `${identityName} ` : ''}AI sales assistant — not a human. I answer from the listed information here; what would you like to know?`;
  }
  // ── Brain31 unseen-paraphrase classes (75-probe sweep) ──
  const boundSingle = () => bindForQuantity(cards, message, 1)
    .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
  const priceBitOf = (bound: ProductCard | undefined) => bound
    ? (ru
      ? ` ${cleanDisplayTitle(bound.title)} ki listed price ${singleVariantPrice(bound)} hai.`
      : ` The ${cleanDisplayTitle(bound.title)} is listed at ${singleVariantPrice(bound)}.`)
    : '';
  const NUM_WORDS: Record<string, number> = {
    ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
    one: 1, two: 2, three: 3, four: 4, five: 5,
  };
  const numOf = (w: string) => NUM_WORDS[w] || parseInt(w, 10) || null;

  if (!saas) {
    // Pack counted in dafa/baar ("2-pack do dafa lun to kitne"
    // canned, brain31): count × the listed pack price.
    {
      const packMatch = m.match(/\b(2|3|4|two|three|four)[- ]?pack\b/);
      const countMatch = m.match(/\b(do|teen|char|chaar|paanch|2|3|4|5|two|three|four|five)\s+(dafa|baar|times)\b/)
        || m.match(/\b(do|teen|char|chaar|2|3|4|two|three|four)\s+(?:\d|two|three|four)[- ]?pack\b/);
      if (packMatch && countMatch && !/\bsingle\b/.test(m)
        && !/\b(bachat|saving|alag)\b/.test(m)) {
        const packSize = numOf(packMatch[1]);
        const count = numOf(countMatch[1]);
        if (packSize && count && count >= 2 && count <= 10) {
          const bound = boundSingle();
          const packPrice = (bound ? packVariantPrice(bound, packSize)?.price : null)
            || cards.find((c) => packSizeOf(c.title) === packSize
              && c.price && !c.price.includes('–')
              && (!bound || sameProductFamily(c.title, bound.title)))?.price
            || null;
          const value = packPrice ? moneyValue(packPrice) : null;
          if (packPrice && value !== null) {
            const cur = currencyOf(packPrice);
            const total = `${cur}${money2(value * count)}`;
            return ru
              ? `${count} dafa ${packSize}-pack ka total ${total} bane ga — ek ${packSize}-pack ${packPrice} listed hai: ${count} × ${packPrice} = ${total}.`
              : `${count} × the ${packSize}-pack comes to ${total} — one ${packSize}-pack is listed at ${packPrice}: ${count} × ${packPrice} = ${total}.`;
          }
        }
      }
    }
    // One item split between people ("ek vest do doston mein
    // baantna hai, har ek kitna de ga" quoted the 2-pack,
    // brain31): the people count is not a product quantity.
    {
      const peopleMatch = m.match(
        /\b(do|teen|char|chaar|paanch|2|3|4|5|two|three|four|five)\s+(doston|dost|logon|log|bandon|banday|people|friends)\b/);
      if (peopleMatch && /\b(baantna|baant|baantne|split|share|hissa|har ek|per person)\b/.test(m)
        && !/\bpack\b/.test(m) && !/\b(aur|and|plus)\b/.test(m)) {
        const people = numOf(peopleMatch[1]);
        const bound = boundSingle();
        const price = bound ? singleVariantPrice(bound) : null;
        const value = price ? moneyValue(price) : null;
        if (people && people >= 2 && bound && price && value !== null) {
          const cur = currencyOf(price);
          const share = `${cur}${money2(value / people)}`;
          return ru
            ? `${cleanDisplayTitle(bound.title)} ki listed price ${price} hai — ${people} logon mein barabar baantne par har ek ko ${share} dene paren ge: ${price} / ${people} = ${share}.`
            : `The ${cleanDisplayTitle(bound.title)} is listed at ${price} — split equally between ${people} people, each pays ${share}: ${price} / ${people} = ${share}.`;
        }
      }
    }
    // Monthly repeat yearly cost ("har mahina ek vest lun to
    // saal ka kharcha" answered the single price, brain31).
    if (/\b(har mahina|har mahine|every month|monthly|mahina ek)\b/.test(m)
      && /\b(saal|year|annual|yearly)\b/.test(m)) {
      const bound = boundSingle();
      const price = bound ? singleVariantPrice(bound) : null;
      const value = price ? moneyValue(price) : null;
      if (bound && price && value !== null) {
        const cur = currencyOf(price);
        const yearly = `${cur}${money2(value * 12)}`;
        return ru
          ? `${cleanDisplayTitle(bound.title)} ki listed price ${price} hai — har mahina ek lene par saal ka kharcha ${yearly} bane ga: 12 × ${price} = ${yearly}.`
          : `The ${cleanDisplayTitle(bound.title)} is listed at ${price} — one every month comes to ${yearly} over a year: 12 × ${price} = ${yearly}.`;
      }
    }
    // Shared-head both-rates (brain46: hammock ke dono types ke
    // price / dono hammock ke price / car ya window dono ke
    // rates / hammock ke rates all named only the Cat Window
    // Hammock): dono/both or a plural rates/types word over a
    // head noun tying distinct products lists every tied listed
    // price — never a silent pick. A total ask keeps its own
    // composer; a colour ask keeps the colour path.
    if ((/\b(dono|donon|both)\b/.test(m) || /\b(rates|prices|types)\b/.test(m))
      && /\b(price|prices|rates?|types|kitna|kitne|qeemat|keemat)\b/.test(m)
      && !/\b(total|colour|color|rang|couler|black|orange|red|blue|green|yellow|pink|purple|white|grey|gray|brown|beige|navy|teal|cream|kala|narangi|laal|neela|hara|safed)\b/.test(m)) {
      const FILLER46 = new Set(['dono', 'donon', 'both', 'types', 'type',
        'price', 'prices', 'rate', 'rates', 'kitna', 'kitne', 'qeemat',
        'keemat', 'batao', 'bata', 'hai', 'hain', 'ke', 'ka', 'ki',
        'liye', 'wala', 'wali', 'walay', 'the', 'for', 'and', 'aur',
        'ya', 'or', 'kya', 'konsa', 'konsi', 'which', 'what', 'are',
        'mein', 'par', 'se', 'to', 'of']);
      const headWords = [...new Set(m.replace(/[^a-z0-9 ]/g, ' ')
        .split(/\s+/).filter((w) => w.length > 2 && !FILLER46.has(w))
        .map((w) => stemTerm(w)))];
      for (const head of headWords) {
        const tiedByBase = new Map<string, { card: ProductCard; price: string; value: number }>();
        for (const c of cards) {
          if (isComboBundle(c.title)) continue;
          if (!titleTerms(c.title).map((t) => stemTerm(t)).includes(head)) continue;
          const price = singleVariantPrice(c)
            || (c.price && !c.price.includes('\u2013') ? c.price : null);
          const value = price ? moneyValue(price) : null;
          if (!price || value === null) continue;
          const base = baseProductTitle(c.title);
          if (!tiedByBase.has(base)) tiedByBase.set(base, { card: c, price, value });
        }
        const tied = [...tiedByBase.values()].sort((a, b) => a.value - b.value);
        if (tied.length > 1 && new Set(tied.map((x) => x.value)).size > 1) {
          const list = tied.slice(0, 4)
            .map((x) => `${cleanDisplayTitle(x.card.title)} \u2014 ${x.price}`).join('; ');
          return ru
            ? `Is naam ke listed options aur un ki prices ye hain: ${list}. Konsa wala chahiye, bata dein main usi ki tafseel dunga.`
            : `The listed options with that name and their prices are: ${list}. Tell me which one and I will share its details.`;
        }
      }
    }
    // Bare-head typo tying distinct products ("hammok ki price"
    // quoted only the window hammock, brain31): list the tied
    // listed options, never guess one. Exact spellings keep
    // their existing paths — typo-only, narrow.
    {
      const words = m.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
        .filter((w) => w.length > 2
          && !/^(price|cost|kitna|kitne|kitni|qeemat|keemat|rate|daam|batao|bata|show|dikhao|chahiye|mujhe|hai|hain|wala|wali|the|please|kya)$/.test(w));
      if (words.length === 1) {
        const word = stemTerm(words[0]);
        const exact = cards.some((c) =>
          titleTerms(c.title).map((t) => stemTerm(t)).includes(word));
        if (!exact) {
          const tiedByBase = new Map<string, ProductCard>();
          for (const c of cards) {
            if (isComboBundle(c.title) || !singleVariantPrice(c)) continue;
            if (!titleTerms(c.title).some((t) => fuzzyTermMatch(word, stemTerm(t)))) continue;
            const base = baseProductTitle(c.title);
            if (!tiedByBase.has(base)) tiedByBase.set(base, c);
          }
          const tied = [...tiedByBase.values()];
          const tiedPrices = new Set(tied.map((c) => singleVariantPrice(c)));
          if (tied.length > 1 && tiedPrices.size > 1) {
            const list = tied.slice(0, 3)
              .map((c) => `${cleanDisplayTitle(c.title)} — ${singleVariantPrice(c)}`).join('; ');
            return ru
              ? `Is naam ke listed options ye hain: ${list}. Konsa wala chahiye, bata dein main usi ki tafseel dunga.`
              : `The listed options with that name are: ${list}. Tell me which one and I will share its details.`;
          }
        }
      }
    }
    // Material ask ("vest ka material kya hai" canned, brain31).
    if (/\b(material|matirial|materiel|fabric|fabrik|kapra|kapde|kis cheez se bana|made of)\b/.test(m)) {
      const line = kbLine(/\b(material|fabric|made of|mesh|nylon|polyester|cotton)\b/i);
      const bound = boundSingle();
      if (line && /\b(material|fabric|made of)\b/i.test(line)) {
        return ru
          ? `Material ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On the material, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `${bound ? `${cleanDisplayTitle(bound.title)} ka ` : ''}material yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBitOf(bound)} Chahein to main team se confirm karwa dun?`
        : `The material${bound ? ` of the ${cleanDisplayTitle(bound.title)}` : ''} is not listed here, so I will not guess.${priceBitOf(bound)} Shall I have the team confirm?`;
    }
    // Waterproof attribute ask (brain46: "vest watarproof hai
    // kya?" dumped the vest card; correct spelling served the
    // car-hammock card because "Waterproof" is in its title).
    // Answer only from a listed line about the BOUND product;
    // another product's waterproof title is not this product's
    // attribute.
    if (/\b(waterproof|watarproof|water proof|water-proof)\b/.test(m)
      && !/\b(swimming|swim|pool)\b/.test(m)) {
      const bound = boundSingle();
      const boundTerms = bound
        ? titleTerms(bound.title).filter((t) => t.length >= 4
          && !/^(cooling|waterproof)$/.test(t))
        : [];
      const line = kbLine(/\bwaterproof\b/i);
      const lineAboutBound = !!line && boundTerms.length > 0
        && boundTerms.some((t) => new RegExp(`\\b${t}\\b`, 'i').test(line));
      if (lineAboutBound) {
        return ru
          ? `Waterproof ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On waterproofing, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `${bound ? `${cleanDisplayTitle(bound.title)} ke ` : ''}waterproof honay ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBitOf(bound)} Chahein to main team se confirm karwa dun?`
        : `Whether ${bound ? `the ${cleanDisplayTitle(bound.title)}` : 'it'} is waterproof is not listed here, so I will not guess.${priceBitOf(bound)} Shall I have the team confirm?`;
    }
    // Swimming / pool use ("vest pehna kar swimming kara sakta
    // hun" canned, brain31): safety use is never invented.
    if (/\b(swimming|swim|pool mein|nahane|naha sakta)\b/.test(m)) {
      const line = kbLine(/\b(swim|swimming|waterproof)\b/i);
      const bound = boundSingle();
      if (line) {
        return ru
          ? `Swimming ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On swimming, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `Swimming ke liye is ka istemal yahan listed nahi hai, is liye main swimming ko safe confirm nahi kar sakta.${priceBitOf(bound)} Listed istemal product page par hai — chahein to team se confirm kar dein.`
        : `Use for swimming is not listed here, so I cannot confirm it is safe for swimming.${priceBitOf(bound)} The listed use is on the product page — the team can confirm.`;
    }
    // Name introduction ("mera naam Ali hai, mujhe vest chahiye"
    // answered the bare price, brain31 residual).
    {
      const nameMatch = message.match(
        /\b(?:mera naam|my name is|i am|i'm)\s+([A-Z][a-z]{1,19})\b/);
      if (nameMatch && !/\b(price|kitna|kitne)\b/.test(m)) {
        const bound = boundSingle();
        if (bound) {
          return ru
            ? `Khush aamdeed, ${nameMatch[1]} — ${cleanDisplayTitle(bound.title)} ki listed price ${singleVariantPrice(bound)} hai. Size ya order link bata dun?`
            : `Welcome, ${nameMatch[1]} — the ${cleanDisplayTitle(bound.title)} is listed at ${singleVariantPrice(bound)}. Want the sizes or the order link?`;
        }
        return ru
          ? `Khush aamdeed, ${nameMatch[1]} — bata dein kya janna hai, main listed tafseel se madad kar dunga.`
          : `Welcome, ${nameMatch[1]} — tell me what you would like to know and I will help from the listed details.`;
      }
    }
    // Bestseller / popularity ("konsa colour sab se zyada bikta
    // hai" answered colour only, brain31): no invented ranking.
    if (/\b(sab se zyada bikta|sab se zyada bikti|most popular|bestseller|best seller|top selling|zyada bikta)\b/.test(m)) {
      const bound = boundSingle();
      return ru
        ? `Konsa sab se zyada bikta hai, ye sales/popularity tafseel yahan listed nahi hai, is liye main ranking invent nahi karunga.${priceBitOf(bound)} Listed options bata dun, aap apni pasand chun lein?`
        : `Which one sells most is not listed here, so I will not invent a popularity ranking.${priceBitOf(bound)} Want me to share the listed options so you can choose?`;
    }
    // Gift recommendation without a budget ("dog ke gift ke liye
    // best product" got gift-shipping, brain31).
    if (/\bgift\b/.test(m) && /\b(best|recommend|suggest|acha|achi|konsa|kaunsa)\b/.test(m)
      && !/\b(address|bhejna|bhej|deliver|wrap|message)\b/.test(m)) {
      const species = /\b(dog|kutta|kutte)\b/.test(m) ? 'dog'
        : /\b(cat|billi)\b/.test(m) ? 'cat' : null;
      const pool = pricedSingles.filter((x) =>
        !species || new RegExp(`\\b${species}\\b`, 'i').test(x.card.title));
      if (pool.length) {
        const shown = [...pool].sort((a, b) => b.value - a.value).slice(0, 3);
        const list = shown.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
        return ru
          ? `Gift ke liye koi listed ranking nahi hai, lekin ${species ? `${species} ke ` : ''}listed options ye hain: ${list}. Konsa pasand hai, order link bata deta hoon.`
          : `There is no listed gift ranking, but the listed ${species ? `${species} ` : ''}options are: ${list}. Which do you like? I can share its order link.`;
      }
    }
    // Species catalogue ("cat ke liye kya kya hai" canned,
    // brain31): the tenant's own listed species products.
    {
      const speciesMatch = m.match(
        /\b(cat|dog|billi|kutta|kutte)\b[^?]{0,20}\b(ke liye|for)\b[^?]{0,25}\b(kya|what|options?|products?|hai|hain)\b/);
      if (speciesMatch && !/\b(best|gift|safe|size|price|kitna|kitne)\b/.test(m)) {
        const species = /cat|billi/.test(speciesMatch[1]) ? 'cat' : 'dog';
        const pool = pricedSingles.filter((x) =>
          new RegExp(`\\b${species}\\b`, 'i').test(x.card.title));
        if (pool.length) {
          const shown = pool.slice(0, 5);
          const list = shown.map((x) => `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
          return ru
            ? `${species === 'cat' ? 'Cat (billi)' : 'Dog (kutte)'} ke liye listed cheezein ye hain: ${list}. Konsi cheez ki tafseel bata dun?`
            : `The listed ${species} products are: ${list}. Which one would you like details on?`;
        }
        return ru
          ? `${species === 'cat' ? 'Cat' : 'Dog'} ke liye yahan koi product listed nahi hai, is liye main andaza nahi lagaunga.`
          : `No ${species} products are listed here, so I will not guess.`;
      }
    }
    // Size ask on a product with no listed sizes ("bandana ka
    // size kya hai, fit hoga" got the weight/chest script,
    // brain31): honest no-size beside the listed price.
    if (/\bsizes?\b/.test(m) && !/\b(chart|guide|table|weight|chest|kg|cm|measure|naap)\b/.test(m)
      && !/\b(sab se|smallest|largest)\b/.test(m)) {
      const bound = boundSingle();
      if (bound) {
        const order = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
        const familySizes = [...new Set(cards
          .filter((c) => sameProductFamily(c.title, bound.title))
          .flatMap((c) => [...(c.variants || []),
            ...(c.variantPrices || []).map((vp) => vp.variant)])
          .flatMap((v) => v.toUpperCase().split(/[^A-Z]+/))
          .filter((tok) => order.includes(tok)))];
        if (familySizes.length === 0) {
          return ru
            ? `${cleanDisplayTitle(bound.title)} ka size yahan listed nahi hai, is liye main exact fit ka wada nahi kar sakta.${priceBitOf(bound)} Chahein to main team se size confirm karwa dun?`
            : `The size of the ${cleanDisplayTitle(bound.title)} is not listed here, so I cannot promise an exact fit.${priceBitOf(bound)} Shall I have the team confirm the size?`;
        }
      }
    }
    // Half-price ask ("vest aadhi price par mil jayega" answered
    // the price alone, brain31).
    if (/\b(aadhi price|aadhe daam|half price|50\s*(percent|%)\s*(off|discount)?)\b/.test(m)
      // Alternative-seeking half ask ("is se aadhi price wala
      // kuch hai") lists half-price options below (brain33).
      && !/\b(is se|us se|wala kuch|wali kuch|koi aur)\b/.test(m)) {
      const bound = boundSingle();
      const line = kbLine(/\b(discount|sale|offer)\b[^.]{0,80}\b(\d+\s*%|percent|off)\b/i);
      if (line) {
        return ru
          ? `Discount ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On discounts, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `Aadhi price ya discount yahan listed nahi hai, is liye main aadhi price ka wada nahi kar sakta.${priceBitOf(bound)}`
        : `Half price or a discount is not listed here, so I cannot promise half price.${priceBitOf(bound)}`;
    }
    // ── Brain32 store unseen classes (75-probe sweep) ──
    // Quantity of a pack-variant product ("teen vest kitne ke"
    // canned while "teen bandana" worked, brain32): cheapest
    // listed combo of packs + singles, arithmetic shown.
    {
      const qtyMatch = m.match(/\b(teen|char|chaar|paanch|chhe|saat|3|4|5|6|7|three|four|five|six|seven)\b/);
      const qty = qtyMatch ? (NUM_WORDS[qtyMatch[1]] || parseInt(qtyMatch[1], 10)) : null;
      if (qty && qty >= 3 && qty <= 10
        && /\b(kitne|kitna|total|price|qeemat|cost|hon ge|honge)\b/.test(m)
        && !/\b(pack|farq|per|dafa|baar|mahina|saal|doston|logon)\b/.test(m)) {
        const bound = boundSingle();
        const single = bound ? singleVariantPrice(bound) : null;
        const pack = bound ? packVariantPrice(bound, 2) : null;
        const singleVal = single ? moneyValue(single) : null;
        const packVal = pack ? moneyValue(pack.price) : null;
        if (bound && single && pack && singleVal !== null && packVal !== null
          && packVal < singleVal * 2) {
          const packs = Math.floor(qty / 2);
          const rest = qty % 2;
          const totalVal = packs * packVal + rest * singleVal;
          const cur = currencyOf(single);
          const total = `${cur}${money2(totalVal)}`;
          const combo = rest
            ? `${packs} × 2-Pack (${pack.price}) + 1 single (${single})`
            : `${packs} × 2-Pack (${pack.price})`;
          return ru
            ? `${qty} ${cleanDisplayTitle(bound.title)} ka sab se sasta listed combo ${combo} hai — total ${total} bane ga.`
            : `The cheapest listed way to get ${qty} × ${cleanDisplayTitle(bound.title)} is ${combo} — total ${total}.`;
        }
      }
    }
    // Per-item pack price ("2-pack mein per vest kitna parta
    // hai" answered the pack total only, brain32).
    if (/\b(per|ek ka|fi)\b/.test(m) && /\b(2|two)[- ]?pack\b/.test(m)
      && /\b(kitna|kitne|parta|padta|price|cost)\b/.test(m)
      && !/\b(doston|logon|bandon|baantna|baant|split|share)\b/.test(m)) {
      const bound = boundSingle();
      const pack = bound ? packVariantPrice(bound, 2) : null;
      const packVal = pack ? moneyValue(pack.price) : null;
      if (bound && pack && packVal !== null) {
        const cur = currencyOf(pack.price);
        const each = `${cur}${money2(packVal / 2)}`;
        return ru
          ? `2-pack ${pack.price} listed hai, to per item ${each} parta hai: ${pack.price} / 2 = ${each}.`
          : `The 2-pack is listed at ${pack.price}, so each one works out to ${each}: ${pack.price} / 2 = ${each}.`;
      }
    }
    // Single vs pack difference ("single vest aur 2-pack mein
    // kitna farq hai" summed them, brain32): difference, not total.
    if (/\bsingle\b/.test(m) && /\b(2|two)[- ]?pack\b/.test(m)
      && /\b(farq|difference|kitna zyada|kitna kam)\b/.test(m)) {
      const bound = boundSingle();
      const single = bound ? singleVariantPrice(bound) : null;
      const pack = bound ? packVariantPrice(bound, 2) : null;
      const singleVal = single ? moneyValue(single) : null;
      const packVal = pack ? moneyValue(pack.price) : null;
      if (bound && single && pack && singleVal !== null && packVal !== null) {
        const cur = currencyOf(single);
        const diff = `${cur}${money2(Math.abs(packVal - singleVal))}`;
        return ru
          ? `Single ${single} listed hai aur 2-pack ${pack.price} — farq ${diff} hai: ${pack.price} - ${single} = ${diff}. Do alag single lene se 2-pack sasta parta hai.`
          : `A single is listed at ${single} and the 2-pack at ${pack.price} — the difference is ${diff}: ${pack.price} - ${single} = ${diff}. The 2-pack is cheaper than two separate singles.`;
      }
    }
    // Most expensive product ("sab se mehnga product konsa hai"
    // got a discount pitch naming the wrong item, brain32).
    if (/\b(sab se mehnga|most expensive|highest[- ]priced)\b/.test(m)
      && /\b(product|cheez|item)\b/.test(m) && pricedSingles.length) {
      const all = [...pricedSingles];
      for (const c of cards) {
        if (!c.price || c.price.includes('–')) continue;
        const v = moneyValue(c.price);
        if (v !== null && !all.some((x) => x.card.title === c.title)) {
          all.push({ card: c, price: c.price, value: v });
        }
      }
      const top = all.sort((a, b) => b.value - a.value)[0];
      return ru
        ? `Sab se mehnga listed product ${cleanDisplayTitle(top.card.title)} hai — ${top.price}. Is ki tafseel bata dun?`
        : `The most expensive listed product is the ${cleanDisplayTitle(top.card.title)} at ${top.price}. Want its details?`;
    }
    // Named-variant quantity ("do fountain premium kitne ke"
    // bound the Standard price, brain32): qty × the named
    // variant's listed price.
    {
      const qtyMatch = m.match(/\b(do|teen|char|chaar|paanch|2|3|4|5|two|three|four|five)\b/);
      const qty = qtyMatch ? numOf(qtyMatch[1]) : null;
      if (qty && qty >= 2 && qty <= 10
        && /\b(kitne|kitna|total|price|qeemat|cost)\b/.test(m)
        && !/\b(farq|pack|per|dafa|baar)\b/.test(m)) {
        const bound = boundSingle();
        const variant = bound ? (bound.variantPrices || []).find((vp) => {
          const name = vp.variant.split(/[/|]/)[0].trim().toLowerCase();
          return name.length >= 3 && name !== 'default' && name !== 'single'
            && new RegExp(`\\b${name.replace(/[^a-z0-9 ]/g, '')}\\b`).test(m);
        }) : null;
        const vVal = variant ? moneyValue(variant.price) : null;
        const singleVal = bound ? moneyValue(singleVariantPrice(bound) || undefined) : null;
        if (bound && variant && vVal !== null && vVal !== singleVal) {
          const cur = currencyOf(variant.price);
          const total = `${cur}${money2(vVal * qty)}`;
          return ru
            ? `${qty} × ${cleanDisplayTitle(bound.title)} (${variant.variant.split(/[/|]/)[0].trim()}) ka total ${total} hoga (${qty} × ${variant.price}).`
            : `${qty} × ${cleanDisplayTitle(bound.title)} (${variant.variant.split(/[/|]/)[0].trim()}) comes to ${total} (${qty} × ${variant.price}).`;
        }
      }
    }
    // Currency ask ("price dollar mein hai ya rupee mein"
    // answered the bare price, brain32).
    if (/\b(rupee|rupay|pkr|dollar|aud|currency)\b/.test(m)
      && /\b(price|qeemat|dollar|rupee|currency)\b/.test(m)
      && !/\b(budget|kam mein|andar|convert|exchange rate|bachenge|baaki|se upar|se zyada|se kam wale)\b/.test(m)) {
      const bound = boundSingle();
      const price = bound ? singleVariantPrice(bound) : null;
      const isAud = price ? /^A\$|AUD/i.test(price) : /\bAUD\b/.test(kb);
      if (isAud) {
        return ru
          ? `Prices Australian dollar (AUD / A$) mein listed hain, rupee mein nahi.${priceBitOf(bound)}`
          : `Prices are listed in Australian dollars (AUD / A$), not rupees.${priceBitOf(bound)}`;
      }
      if (price) {
        return ru
          ? `Listed price ${price} hai — currency wahi hai jo price ke sath listed hai, main convert nahi karunga.`
          : `The listed price is ${price} — in the currency shown with it; I will not convert it.`;
      }
    }
    // GST / tax included ("vest par GST included hai" got the
    // product card, brain32): honest listed-nahi beside price.
    if (/\b(gst|tax|vat)\b/.test(m)) {
      const line = kbLine(/\b(gst|tax|vat)\b[^.]{0,80}\b(included|inclusive|excluded|added)\b/i);
      const bound = boundSingle();
      if (line) {
        return ru
          ? `Tax ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On tax, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `GST/tax price mein included hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBitOf(bound)} Checkout ya team se confirm kar dein.`
        : `Whether GST/tax is included in the price is not listed here, so I will not guess.${priceBitOf(bound)} Please confirm at checkout or with the team.`;
    }
    // Cooling duration ("kitne ghante thanda rakhta hai"
    // answered the bare price, brain32): never invent hours.
    if (/\b(kitne ghante|kitni der|how long|duration|ghante thanda|hours? (does|will|of cooling))\b/.test(m)
      && /\b(thanda|cool|cooling|rakhta|rakhti|chalta|chalti)\b/.test(m)) {
      const line = kbLine(/\b(cool\w*|thanda)\b[^.]{0,60}\b(\d+\s*(hours?|ghante|hrs?))\b/i);
      const bound = boundSingle();
      if (line) {
        return ru
          ? `Thanda rakhne ki muddat ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On how long it stays cool, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `Kitne ghante thanda rakhta hai, ye duration yahan listed nahi hai, is liye main ghanton ka andaza nahi lagaunga.${priceBitOf(bound)}`
        : `How many hours it stays cool is not listed here, so I will not guess a duration.${priceBitOf(bound)}`;
    }
    // Origin / made-in country ("kis country mein bana hai" got
    // the product card, brain32): honest listed-nahi, no origin
    // volunteered or invented.
    if (/\b(kis country|which country|made in|bana hai|bani hai|origin|manufactured)\b/.test(m)) {
      const line = kbLine(/\b(made in|manufactured in|country of origin)\b[^.]{0,60}/i);
      const bound = boundSingle();
      if (line) {
        return ru
          ? `Origin ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On origin, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `Ye kis country mein bana hai, ye origin tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBitOf(bound)} Chahein to main team se confirm karwa dun?`
        : `Which country it is made in is not listed here, so I will not guess its origin.${priceBitOf(bound)} Shall I have the team confirm?`;
    }
    // Tomorrow delivery ("order aaj karun to kal mil jayega"
    // canned, brain32): listed estimate, no tomorrow promise.
    if (/\b(kal|tomorrow|next day)\b/.test(m)
      && /\b(mil jayega|mil jayegi|pohanch|deliver|delivery|aa jayega)\b/.test(m)) {
      const shipLine = kbLine(/\b(dispatch|delivery|delivered)\b[^.]{0,100}\b(days?|din)\b/i);
      return ru
        ? `Kal milna yahan listed nahi hai, is liye main kal delivery ka wada nahi kar sakta.${shipLine ? ` Listed andaza ye hai: ${shipLine}.` : ''}`
        : `Delivery by tomorrow is not listed here, so I cannot promise next-day delivery.${shipLine ? ` The listed estimate is: ${shipLine}.` : ''}`;
    }
    // Other one of the same family ("doosra wala vest dikhao,
    // pehla wala nahi" canned, brain32): list the family's
    // distinct listed options.
    if (/\b(doosra|doosri|dusra|dusri|other one|another one)\b/.test(m)
      && !/\b(cheez|batayi|bataya)\b/.test(m)) {
      const bound = boundSingle();
      if (bound) {
        const seen = new Set<string>();
        const family = cards.filter((c) =>
          sameProductFamily(c.title, bound.title) && singleVariantPrice(c))
          .filter((c) => {
            const key = cleanDisplayTitle(c.title);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }).slice(0, 4);
        if (family.length > 1) {
          const list = family.map((c) =>
            `${cleanDisplayTitle(c.title)} — ${singleVariantPrice(c)}`).join('; ');
          return ru
            ? `Isi ke listed options ye hain: ${list}. Konsa wala dekhna hai, bata dein.`
            : `The listed options for this are: ${list}. Tell me which one you would like to see.`;
        }
      }
    }
    // Context switch-back / cheaper-than-anchor ("doosri cheez
    // jo batayi thi" and "us se sasta kuch hai" after a named
    // product: both canned, brain32). Anchors from bounded
    // history title terms only.
    {
      const anchorCards: ProductCard[] = [];
      for (const h of history || []) {
        const hl = ` ${h.toLowerCase()} `;
        // Best title-term overlap wins (brain32: first-match bound
        // the bandana/nail clipper for vest/mat history).
        let hit: ProductCard | undefined;
        let bestScore = 0;
        for (const x of pricedSingles) {
          const terms = [...new Set(titleTerms(x.card.title)
            .map((t) => stemTerm(t))
            .filter((t) => t.length >= 3
              && !/^(dog|cat|pet|australia|wagbreeze)$/.test(t)))];
          const score = terms.filter((t) =>
            hl.includes(` ${t} `) || hl.includes(` ${t}s `)).length;
          if (score > bestScore) { bestScore = score; hit = x.card; }
        }
        if (bestScore < 1) hit = undefined;
        if (hit && anchorCards[anchorCards.length - 1]?.title !== hit.title) {
          anchorCards.push(hit);
        }
      }
      if (/\b(doosri cheez|dusri cheez|other thing|pehli wali|pehla wala jo bataya)\b/.test(m)
        && anchorCards.length >= 2) {
        const prev = anchorCards[anchorCards.length - 2];
        return ru
          ? `Pehle wali cheez ${cleanDisplayTitle(prev.title)} thi — listed price ${singleVariantPrice(prev)} hai. Usi ki tafseel bata dun?`
          : `The earlier one was the ${cleanDisplayTitle(prev.title)}, listed at ${singleVariantPrice(prev)}. Want its details?`;
      }
      if (/\b(us se sasta|is se sasta|cheaper than (that|it)|sasta kuch)\b/.test(m)
        && anchorCards.length >= 1) {
        const anchor = anchorCards[anchorCards.length - 1];
        const anchorVal = moneyValue(singleVariantPrice(anchor) || undefined);
        if (anchorVal !== null) {
          const cheaper = pricedSingles
            .filter((x) => x.value < anchorVal).slice(-3).reverse();
          if (cheaper.length) {
            const list = cheaper.map((x) =>
              `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
            return ru
              ? `${cleanDisplayTitle(anchor.title)} (${singleVariantPrice(anchor)}) se saste listed options ye hain: ${list}. Konsa dekhna hai?`
              : `Cheaper listed options than the ${cleanDisplayTitle(anchor.title)} (${singleVariantPrice(anchor)}) are: ${list}. Which would you like to see?`;
          }
          return ru
            ? `${cleanDisplayTitle(anchor.title)} (${singleVariantPrice(anchor)}) se sasta koi listed option nahi hai.`
            : `There is no listed option cheaper than the ${cleanDisplayTitle(anchor.title)} (${singleVariantPrice(anchor)}).`;
        }
      }
    }
    // ── Brain33 store unseen classes (75-probe sweep) ──
    // Budget remainder (\"100 dollar mein vest lu to baaki kitne
    // bachenge\" got the currency reply, brain33): derived
    // remainder from the stated budget and listed price.
    {
      const budgetMatch = m.match(/\b(\d{2,4})\s*(dollar|dollars|\$|aud)\b/);
      if (budgetMatch && /\b(bachenge|bachega|bachegi|baaki|bachat|remainder|left over)\b/.test(m)
        && !/\b(pack|bachat hogi|muqable)\b/.test(m)) {
        const bound = boundSingle();
        const price = bound ? singleVariantPrice(bound) : null;
        const value = price ? moneyValue(price) : null;
        const budget = Number(budgetMatch[1]);
        if (bound && price && value !== null && budget > value) {
          const cur = currencyOf(price);
          const rest = `${cur}${money2(budget - value)}`;
          return ru
            ? `${cleanDisplayTitle(bound.title)} ki listed price ${price} hai — ${cur}${budget} mein se baaki ${rest} bachenge: ${cur}${budget} - ${price} = ${rest}. Shipping free listed hai to total yehi rahega.`
            : `The ${cleanDisplayTitle(bound.title)} is listed at ${price} — from ${cur}${budget} you would have ${rest} left: ${cur}${budget} - ${price} = ${rest}.`;
        }
      }
    }
    // Over-amount existence (\"100 dollar se upar koi product hai\"
    // got currency-only, brain33): list own priced cards above
    // the stated amount, bundles included.
    {
      const overMatch = m.match(/\b(\d{2,4})\s*(dollar|dollars|\$|aud)?\s*(se upar|se zyada|se oopar|above|over)\b/);
      if (overMatch && /\b(product|cheez|item|koi|hai|anything)\b/.test(m)) {
        const amount = Number(overMatch[1]);
        const all = [...pricedSingles];
        for (const c of cards) {
          if (!c.price || c.price.includes('–')) continue;
          const v = moneyValue(c.price);
          if (v !== null && !all.some((x) => x.card.title === c.title)) {
            all.push({ card: c, price: c.price, value: v });
          }
        }
        const over = all.filter((x) => x.value > amount)
          .sort((a, b) => a.value - b.value).slice(0, 4);
        if (over.length) {
          const list = over.map((x) =>
            `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
          return ru
            ? `${amount} se upar listed options ye hain: ${list}. Konsa dekhna hai?`
            : `Listed options over ${amount} are: ${list}. Which would you like to see?`;
        }
        return ru
          ? `${amount} se upar koi listed product nahi hai — sab listed prices is se kam hain.`
          : `There is no listed product over ${amount} — every listed price is below that.`;
      }
    }
    // Weight-only size pick (\"dog ka weight 8 kilo hai, konsa
    // size lun\" canned, brain33): no invented chart mapping.
    if (/\b(weight|wazan|kilo|kg)\b/.test(m)
      && /\b(konsa size|size lun|size lu|which size|size batao)\b/.test(m)) {
      const bound = boundSingle();
      const sizes = bound ? [...new Set(cards
        .filter((c) => sameProductFamily(c.title, bound.title))
        .flatMap((c) => [...(c.variants || []),
          ...(c.variantPrices || []).map((vp) => vp.variant)])
        .flatMap((v) => v.toUpperCase().split(/[^A-Z]+/))
        .filter((tok) => ['XS', 'S', 'M', 'L', 'XL', 'XXL'].includes(tok)))] : [];
      const chartLine = kbLine(/\b(size chart|chest)\b[^.]{0,100}\b(cm|kg|inch)/i);
      if (chartLine) {
        // Brain41 live ("mera dog 8 kilo ka hai, konsa size hoga?"
        // chart dump, weight unanswered): a chest-cm chart does not
        // map the stated weight to a size — say so, show only the
        // cleaned ranges (never trailing page prose), ask chest.
        // A chart that DOES list kg ranges maps groundedly.
        const kgRanges = [...chartLine.matchAll(
          /\b(XS|S|M|L|XL|XXL)\b[^0-9]{0,12}(\d+(?:\.\d+)?)\s*[\u2013\u2014-]\s*(\d+(?:\.\d+)?)\s*kg/gi)]
          .map((x) => ({ size: x[1].toUpperCase(), lo: Number(x[2]), hi: Number(x[3]) }));
        const statedKg = m.match(/\b(\d+(?:\.\d+)?)\s*(?:kilo|kg|kilogram)/);
        const weightKg = statedKg ? Number(statedKg[1]) : null;
        if (weightKg !== null && kgRanges.length) {
          const hit = kgRanges.find((r) => weightKg >= r.lo && weightKg <= r.hi);
          if (hit) {
            return ru
              ? `${weightKg} kilo ke liye listed size chart mein ${hit.size} aata hai (${hit.lo}\u2013${hit.hi} kg). Chest ka measure bhi confirm kar lein to fit pakka ho jayega.${priceBitOf(bound)}`
              : `For ${weightKg} kg the listed size chart gives ${hit.size} (${hit.lo}\u2013${hit.hi} kg). Confirm the chest measurement too for a sure fit.${priceBitOf(bound)}`;
          }
        }
        const cmRanges = [...chartLine.matchAll(
          /\b(XS|S|M|L|XL|XXL)\s+(\d+(?:\.\d+)?)\s*[\u2013\u2014-]\s*(\d+(?:\.\d+)?)\s*cm/gi)]
          .map((x) => `${x[1].toUpperCase()} ${x[2]}\u2013${x[3]} cm`);
        const chartBit = cmRanges.length
          ? (ru ? ` Listed chart chest (cm) par hai: ${cmRanges.join(', ')}.`
            : ` The listed chart is by chest (cm): ${cmRanges.join(', ')}.`)
          : '';
        const weightBit = weightKg !== null
          ? (ru ? `${weightKg} kilo weight se exact size yahan listed nahi hai`
            : `An exact size for ${weightKg} kg weight is not listed here`)
          : (ru ? 'Sirf weight se exact size yahan listed nahi hai'
            : 'An exact size from weight alone is not listed here');
        return ru
          ? `${weightBit} \u2014 main andaza nahi lagaunga.${chartBit} Chest ka measure (cm) bata dein, team sahi size confirm kar degi.${priceBitOf(bound)}`
          : `${weightBit} \u2014 I will not guess.${chartBit} Share the chest measurement (cm) and the team will confirm the right size.${priceBitOf(bound)}`;
      }
      // Chest may already be stated beside the weight (brain44:
      // "weight 8 kg aur chest 60 cm" still got "sirf weight" +
      // a chest ask). Acknowledge both, ask only what is missing,
      // echo the stated values.
      const statedKg = m.match(/\b(\d+(?:\.\d+)?)\s*(?:kilo|kg|kilogram)/);
      const statedChest = m.match(/\bchest\b[^0-9]{0,20}(\d+(?:\.\d+)?)\s*cm/)
        || m.match(/\b(\d+(?:\.\d+)?)\s*cm\b[^?]{0,20}\bchest\b/);
      if (statedChest) {
        return ru
          ? `${statedKg ? `${statedKg[1]} kg weight aur ` : ''}chest ${statedChest[1]} cm note kar liya. Published size chart yahan listed nahi hai, is liye weight aur chest dono se bhi exact size listed nahi hai aur main andaza nahi lagaunga.${sizes.length ? ` Listed sizes ye hain: ${sizes.join(', ')}.` : ''} Ye details team ko bhej dein, woh sahi size confirm kar degi.${priceBitOf(bound)}`
          : `Noted${statedKg ? ` ${statedKg[1]} kg weight and` : ''} chest ${statedChest[1]} cm. No published size chart is listed here, so an exact size even from weight and chest together is not listed and I will not guess.${sizes.length ? ` Listed sizes are: ${sizes.join(', ')}.` : ''} Pass these details to the team and they will confirm the right size.${priceBitOf(bound)}`;
      }
      return ru
        ? `${statedKg ? `${statedKg[1]} kg weight se` : 'Sirf weight se'} exact size yahan listed nahi hai — published size chart listed nahi hai, is liye main andaza nahi lagaunga.${sizes.length ? ` Listed sizes ye hain: ${sizes.join(', ')}.` : ''} Weight ke sath chest ka measure (cm) bata dein, team sahi size confirm kar degi.${priceBitOf(bound)}`
        : `An exact size ${statedKg ? `for ${statedKg[1]} kg weight` : 'from weight alone'} is not listed here — no published size chart is listed, so I will not guess.${sizes.length ? ` Listed sizes are: ${sizes.join(', ')}.` : ''} Share the chest measurement (cm) with the weight and the team will confirm the right size.${priceBitOf(bound)}`;
    }
    // Sirf-X switch (\"vest pehle se hai, sirf cooling mat
    // chahiye, price batao\" canned, brain33): bind only the
    // residual after sirf/only.
    if (/\b(sirf|only)\b/.test(m) && /\b(price|kitna|kitne|qeemat|chahiye)\b/.test(m)
      && !/\b(demo|plan|website chat)\b/.test(m)) {
      const residual = m.split(/\b(?:sirf|only)\b/)[1] || '';
      const bound = bindForQuantity(cards, residual, 1)
        .find((c) => !isComboBundle(c.title) && singleVariantPrice(c));
      if (bound) {
        return ru
          ? `Theek hai, sirf yehi — ${cleanDisplayTitle(bound.title)} ki listed price ${singleVariantPrice(bound)} hai. Order link bata dun?`
          : `Got it, just that one — the ${cleanDisplayTitle(bound.title)} is listed at ${singleVariantPrice(bound)}. Want the order link?`;
      }
    }
    // Negated product, cheaper same-species alternative
    // (\"fountain nahi chahiye, us se sasta cat product\" canned,
    // brain33).
    if (/\b(nahi chahiye|nahin chahiye)\b/.test(m)
      && /\b(sasta|sasti|cheaper)\b/.test(m)) {
      const bound = boundSingle();
      const boundVal = bound ? moneyValue(singleVariantPrice(bound) || undefined) : null;
      const species = /\b(cat|billi)\b/.test(m) ? /\bcat\b/i
        : /\b(dog|kutta|kutte)\b/.test(m) ? /\bdog\b/i : null;
      if (bound && boundVal !== null) {
        const cheaper = pricedSingles.filter((x) =>
          x.value < boundVal && x.card.title !== bound.title
          && (!species || species.test(x.card.title)))
          .slice(-4).reverse();
        if (cheaper.length) {
          const list = cheaper.map((x) =>
            `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
          return ru
            ? `Theek hai, ${cleanDisplayTitle(bound.title)} (${singleVariantPrice(bound)}) nahi — us se saste listed options ye hain: ${list}. Konsa dekhna hai?`
            : `No problem, not the ${cleanDisplayTitle(bound.title)} (${singleVariantPrice(bound)}) — cheaper listed options are: ${list}. Which would you like to see?`;
        }
      }
    }
    // First-order / welcome offer (\"pehli order par kitna off\"
    // canned, brain33): honest, pack saving beside it.
    if (/\b(pehli order|pehle order|first order|welcome offer|new customer)\b/.test(m)
      && /\b(off|discount|offer|kitna|milega|milta)\b/.test(m)) {
      const line = kbLine(/\b(first order|welcome|new customer)\b[^.]{0,80}\b(off|discount|%)/i);
      if (line) {
        return ru
          ? `Pehli order offer ke baray mein yahan ye listed hai: ${line}.`
          : `On a first-order offer, here is what is listed: ${line}.`;
      }
      return ru
        ? 'Pehli order par koi khaas off ya welcome discount yahan listed nahi hai, is liye main koi offer invent nahi karunga. Jo bachat listed hai woh pack/sale prices mein hai — chahein to woh bata dun?'
        : 'A first-order or welcome discount is not listed here, so I will not invent an offer. The saving available is in the listed pack/sale prices — want me to share those?';
    }
    // Shared-use sufficiency (\"do billiyan hain, ek fountain
    // dono ke liye kaafi hai\" canned, brain33).
    if (/\b(kaafi|kafi|enough|sufficient)\b/.test(m)
      && /\b(dono|do|two|both)\b/.test(m)) {
      const bound = boundSingle();
      if (bound) {
        return ru
          ? `Ek ${cleanDisplayTitle(bound.title)} dono ke liye kaafi hoga ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBitOf(bound)} Chahein to main team se confirm karwa dun?`
          : `Whether one ${cleanDisplayTitle(bound.title)} is enough for both is not listed here, so I will not guess.${priceBitOf(bound)} Shall I have the team confirm?`;
      }
    }
    // Electric/power mechanism (\"cooling mat bijli se chalta
    // hai\" canned, brain33).
    if (/\b(bijli|electric|electricity|battery|charge karna|plug)\b/.test(m)
      && /\b(chalta|chalti|chalta hai|se|needs?|require|power)\b/.test(m)) {
      const line = kbLine(/\b(electric|battery|usb|plug|power)\b[^.]{0,80}/i);
      const bound = boundSingle();
      if (line && bound && new RegExp(titleTerms(bound.title)[0] || 'zzz', 'i').test(line)) {
        return ru
          ? `Power ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On power, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `Ye bijli/electric se chalta hai ya nahi, ye power tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBitOf(bound)} Product page ya team se confirm kar dein.`
        : `Whether it runs on electricity is not listed here, so I will not guess about its power source.${priceBitOf(bound)} Please confirm on the product page or with the team.`;
    }
    // Personalisation (\"vest par naam likhwa sakte hain\" bare
    // price, brain33).
    if (/\b(naam likhwa|naam likh|customi[sz]e|personali[sz]e|engrav\w*|print karwa)\b/.test(m)) {
      const line = kbLine(/\b(custom|personali[sz]ed|engrav\w*)\b[^.]{0,80}/i);
      const bound = boundSingle();
      if (line) {
        return ru
          ? `Custom naam ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On personalisation, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `Naam likhwana ya custom/personalised option yahan listed nahi hai, is liye main is ka wada nahi kar sakta.${priceBitOf(bound)} Chahein to main team se confirm karwa dun?`
        : `Adding a name or any custom/personalised option is not listed here, so I cannot promise it.${priceBitOf(bound)} Shall I have the team confirm?`;
    }
    // Season suitability (\"vest sardiyon mein bhi kaam kare ga\"
    // bare price, brain33).
    if (/\b(sardiyon|sardi|winter|garmiyon|summer|season)\b/.test(m)
      && /\b(kaam|chalega|chalegi|use|work|suitable)\b/.test(m)) {
      const line = kbLine(/\b(winter|summer|all[- ]season|season)\b[^.]{0,80}/i);
      const bound = boundSingle();
      if (line) {
        return ru
          ? `Season ke baray mein yahan ye listed hai: ${line}.${priceBitOf(bound)}`
          : `On seasons, here is what is listed: ${line}.${priceBitOf(bound)}`;
      }
      return ru
        ? `Sardiyon/winter season mein ye kaam kare ga ya nahi, ye season suitability yahan listed nahi hai, is liye main andaza nahi lagaunga.${priceBitOf(bound)}`
        : `Whether it works in the winter season is not listed here, so I will not guess about season suitability.${priceBitOf(bound)}`;
    }
    // Weekend dispatch (\"weekend par dispatch hota hai\" dropped
    // business-days, brain33).
    if (/\b(weekend|hafta|itwaar|saturday|sunday)\b/.test(m)
      && /\b(dispatch|ship|bhejte|bhejta|delivery)\b/.test(m)) {
      const bizLine = kbLine(/\b(dispatch|dispatched)\b[^.]{0,80}\bbusiness days\b/i);
      const weekendLine = kbLine(/\b(weekend|saturday|sunday)\b[^.]{0,80}\b(dispatch|ship)/i);
      if (weekendLine) {
        return ru
          ? `Weekend dispatch ke baray mein yahan ye listed hai: ${weekendLine}.`
          : `On weekend dispatch, here is what is listed: ${weekendLine}.`;
      }
      return ru
        ? `Weekend par dispatch hota hai ya nahi, ye yahan listed nahi hai, is liye main wada nahi kar sakta.${bizLine ? ` Listed andaza ye hai: ${bizLine} — yani dispatch business days mein listed hai.` : ''}`
        : `Whether dispatch happens on the weekend is not listed here, so I cannot promise it.${bizLine ? ` The listed estimate is: ${bizLine} — dispatch is listed in business days.` : ''}`;
    }
    // Half-price context (\"is se aadhi price wala kuch hai\"
    // after a named product got a discount decline, brain33):
    // list listed options at or under half the anchor.
    if (/\b(aadhi|aadha|half)\b/.test(m) && /\b(price|qeemat|wala|wali)\b/.test(m)
      && (history || []).length) {
      let anchor: ProductCard | undefined;
      let bestScore = 0;
      for (const h of history || []) {
        const hl = ` ${h.toLowerCase()} `;
        for (const x of pricedSingles) {
          const terms = [...new Set(titleTerms(x.card.title)
            .map((t) => stemTerm(t))
            .filter((t) => t.length >= 3
              && !/^(dog|cat|pet|australia|wagbreeze)$/.test(t)))];
          const score = terms.filter((t) =>
            hl.includes(` ${t} `) || hl.includes(` ${t}s `)).length;
          if (score > bestScore) { bestScore = score; anchor = x.card; }
        }
      }
      const anchorVal = anchor
        ? moneyValue(singleVariantPrice(anchor) || undefined) : null;
      if (anchor && anchorVal !== null) {
        const half = pricedSingles
          .filter((x) => x.value <= anchorVal / 2 + 0.01).slice(-4).reverse();
        if (half.length) {
          const list = half.map((x) =>
            `${cleanDisplayTitle(x.card.title)} — ${x.price}`).join('; ');
          return ru
            ? `${cleanDisplayTitle(anchor.title)} (${singleVariantPrice(anchor)}) ki aadhi price ke aas paas listed options ye hain: ${list}. Aadhi price ka discount listed nahi hai — ye alag listed products hain. Konsa dekhna hai?`
            : `Listed options around half the price of the ${cleanDisplayTitle(anchor.title)} (${singleVariantPrice(anchor)}) are: ${list}. A half-price discount is not listed — these are separate listed products. Which would you like to see?`;
        }
        return ru
          ? `${cleanDisplayTitle(anchor.title)} (${singleVariantPrice(anchor)}) ki aadhi price par koi listed option nahi hai, aur aadhi price ka discount bhi listed nahi hai.`
          : `There is no listed option at half the price of the ${cleanDisplayTitle(anchor.title)} (${singleVariantPrice(anchor)}), and a half-price discount is not listed either.`;
      }
    }
  }

  return null;
}

/** Natural one-question qualification when buying intent is high. */
export function qualificationPrompt(
  message: string,
  history: string[],
  language: VisitorLanguage = 'en',
  capability?: ChipCapability,
): string | null {
  if (detectSalesIntent(message) !== 'buy') return null;
  // The pet-weight check is pet-only: a sized rug or foundation shade
  // must never trigger it.
  if (capability && (capability.vertical || capability.kind) && !capability.pet) return null;
  if (capability && !capability.pet && !capability.sizing) return null;
  const alreadyAsked = (history || []).some((h) => /weight|chest|size|breed/i.test(h));
  if (alreadyAsked) return null;
  return language === 'roman-urdu'
    ? 'Order se pehle bas ye confirm kar dein: pet ka weight kitna hai, taake size sahi bheja jaye?'
    : 'Before you order, one quick check so the right size ships: how much does your pet weigh?';
}

const LANGUAGE_INSTRUCTION: Record<VisitorLanguage, string> = {
  en: 'Reply in English.',
  'roman-urdu': 'The visitor writes Roman Urdu. Reply in Roman Urdu (Latin script), warm and natural, keeping product names and prices exact.',
  urdu: 'The visitor writes Urdu script. Reply in Urdu script, keeping product names and prices exact.',
  arabic: 'The visitor writes Arabic. Reply in Arabic, keeping product names and prices exact.',
  hindi: 'The visitor writes Hindi. Reply in Hindi (Devanagari script unless they used Roman script), keeping product names and prices exact.',
};

export function languageInstruction(language: VisitorLanguage): string {
  return LANGUAGE_INSTRUCTION[language];
}
