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

export type VisitorLanguage = 'en' | 'roman-urdu' | 'urdu' | 'arabic';

const ROMAN_URDU_WORDS = new Set([
  'kya', 'hai', 'hain', 'mujhe', 'mera', 'meri', 'mere', 'aap', 'tum', 'yeh',
  'woh', 'kitna', 'kitne', 'kitni', 'chahiye', 'batao', 'bata', 'kaise', 'kab',
  'kahan', 'kyun', 'nahi', 'nhi', 'acha', 'theek', 'shukriya', 'bhai', 'yr',
  'yar', 'kr', 'kro', 'kar', 'do', 'le', 'lena', 'bhej', 'milega', 'hoga',
  'wala', 'wali', 'qeemat', 'daam', 'sasta', 'mehnga',
  'kab', 'tak', 'pohnchega', 'karna', 'chahta', 'chahti',
  'kutta', 'billi', 'ke', 'ka', 'ki', 'ko', 'se', 'par', 'bhi',
]);

export function detectVisitorLanguage(message: string): VisitorLanguage {
  const text = (message || '').trim();
  if (!text) return 'en';
  // Urdu-specific letters (ٹ ڈ ڑ ے ھ ہ ں) separate Urdu script from Arabic.
  if (/[\u0679\u0688\u0691\u06D2\u06BE\u06C1\u06BA]/.test(text)) return 'urdu';
  if (/[\u0600-\u06FF]/.test(text)) {
    // Shared Arabic-script text with Urdu function words reads as Urdu.
    if (/(ہے|ہیں|کیا|مجھے|آپ|چاہیے|کتنا|کتنے)/.test(text)) return 'urdu';
    return 'arabic';
  }
  const words = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'en';
  const hits = words.filter((w) => ROMAN_URDU_WORDS.has(w)).length;
  // Two or more Roman Urdu markers, or a short message that is mostly
  // markers, counts — a single shared word ("size", "price") does not.
  if (hits >= 2 || (words.length <= 4 && hits >= 1 && hits / words.length >= 0.5)) {
    return 'roman-urdu';
  }
  return 'en';
}

export interface ProductCard {
  title: string;
  price?: string;
  compareAtPrice?: string;
  imageUrl?: string;
  url?: string;
  availability?: string;
  variants?: string[];
}

const URL_RE = /https?:\/\/[^\s)"'<>]+/gi;
const IMAGE_RE = /https?:\/\/[^\s)"'<>]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s)"'<>]*)?/i;

function cleanUrl(raw: string): string {
  return raw.replace(/[.,;:]+$/, '');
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
  const currency = (knowledge.match(/A\$|US\$|NZ\$|CA\$|HK\$|€|£|\$/) || ['$'])[0];

  const flush = () => {
    if (current && current.title) {
      const key = current.title.toLowerCase();
      const existing = byTitle.get(key);
      if (existing) {
        // Merge richer record into the first card for this product.
        existing.price = existing.price || current.price;
        existing.url = existing.url || current.url;
        existing.imageUrl = existing.imageUrl || current.imageUrl;
        existing.availability = existing.availability || current.availability;
        existing.variants = existing.variants?.length ? existing.variants : current.variants;
      } else {
        byTitle.set(key, current);
        cards.push(current);
      }
    }
    current = null;
  };

  for (const rawLine of (knowledge || '').split(/\n+/)) {
    // Chunk label prefix ("[Dog Cooling Vest] Product: ...") and inline
    // records ("Product: X | Price: AUD 59.95 | URL: ...") both occur in
    // live crawl data; the line-anchored parser missed the inline form,
    // so no card ever rendered for those tenants.
    const labelMatch = rawLine.match(/^\[([^\]]{1,120})\]\s*/);
    const chunkLabel = labelMatch ? labelMatch[1].trim() : '';
    const segments = rawLine.replace(/^\[[^\]]{1,120}\]\s*/, '').split(/\s*\|\s*/);
    for (const segment of segments) {
    const line = segment.trim();
    if (!line) continue;
    const product = line.match(/^Product:\s*(.+)$/i);
    if (product) {
      flush();
      current = { title: product[1].trim().slice(0, 90) };
      continue;
    }
    if (!current) {
      // Prose PDP chunk: "[Dog Cooling Vest] ... A$59.95 ... /products/vest"
      // carries no labelled record. Synthesize a card only from facts in
      // the same line: bracket title + amount + product URL.
      const amount = line.match(/(A\$|US\$|NZ\$|CA\$|HK\$|€|£|\$)\s?(\d[\d,]*(?:\.\d{1,2})?)/);
      const prodUrl = line.match(/https?:\/\/[^\s)"'<>]*\/products\/[^\s)"'<>]+/i);
      if (chunkLabel && amount && prodUrl && !/^(home|shop|collections?|cart|checkout)$/i.test(chunkLabel)) {
        current = {
          title: chunkLabel.slice(0, 90),
          price: `${amount[1]}${parseFloat(amount[2].replace(/,/g, '')).toFixed(2)}`,
          url: cleanUrl(prodUrl[0]),
        };
        const img = line.match(IMAGE_RE);
        if (img) current.imageUrl = cleanUrl(img[0]);
        flush();
      }
      // Prose priced mentions: "Family Platter is A$58", "Starter plan
      // is US$19 per month" — non-Shopify businesses have no labelled
      // records, so comparison/cards must read menu/plan prose too.
      for (const m of line.matchAll(/([A-Z][A-Za-z0-9&'’ -]{2,48}?)\s+is\s+(A\$|US\$|NZ\$|CA\$|HK\$|€|£|\$)\s?(\d[\d,]*(?:\.\d{1,2})?)/g)) {
        let title = m[1].split(/\.\s+/).pop()!.replace(/^(the|our)\s+/i, '').trim();
        if (/\b(delivery|shipping|postage|fee|charge|total|order|discount|saving|price|cost)\b/i.test(title)) continue;
        if (title.split(/\s+/).length > 6) title = title.split(/\s+/).slice(-5).join(' ');
        if (!title || byTitle.has(title.toLowerCase())) continue;
        const card: ProductCard = { title: title.slice(0, 90), price: `${m[2]}${parseFloat(m[3].replace(/,/g, '')).toFixed(2)}` };
        byTitle.set(title.toLowerCase(), card); cards.push(card);
      }
      continue;
    }
    const price = line.match(/^Price:\s*(?:([A-Z]{3})\s*)?(\d[\d,]*(?:\.\d{1,2})?)/i);
    if (price && !current.price) {
      current.price = `${currency}${parseFloat(price[2].replace(/,/g, '')).toFixed(2)}`;
      continue;
    }
    const compare = line.match(/^(?:Compare[- ]at(?: price)?|Was|RRP|Original price):\s*(?:[A-Z]{3}\s*)?(\d[\d,]*(?:\.\d{1,2})?)/i);
    if (compare && !current.compareAtPrice) {
      current.compareAtPrice = `${currency}${parseFloat(compare[1].replace(/,/g, '')).toFixed(2)}`;
      continue;
    }
    const variant = line.match(/^Variants?:\s*(.+)$/i);
    if (variant && !current.variants?.length) {
      current.variants = variant[1].split(/[,/]/).map((v) => v.trim()).filter(Boolean).slice(0, 8);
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
  return cards.filter((c) => c.price || c.url).slice(0, limit);
}

/** Cards relevant to this turn: named in the message or the reply. */
export function relevantProductCards(
  cards: ProductCard[],
  message: string,
  reply: string,
): ProductCard[] {
  const hay = `${message} ${reply}`.toLowerCase();
  const scored = cards.map((card) => {
    const terms = card.title.toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/).filter((w) => w.length > 2);
    const hits = terms.filter((t) => hay.includes(t)).length;
    // The reply quoting this card's exact amount makes it relevant even
    // when the long title only partially overlaps ("Wet, Wring & Wear").
    const amount = (card.price || '').replace(/[^0-9.]/g, '');
    const amountHit = !!amount && hay.includes(amount);
    return { card, hits: hits + (amountHit ? 2 : 0), ratio: terms.length ? hits / terms.length : 0 };
  }).filter((s) => s.hits >= 2 || s.ratio >= 0.5);
  scored.sort((a, b) => b.ratio - a.ratio || b.hits - a.hits);
  return scored.slice(0, 3).map((s) => s.card);
}

export interface Citation { label: string; url: string }

export function extractCitations(knowledge: string, cards: ProductCard[], message = ''): Citation[] {
  const seen = new Set<string>();
  const citations: Citation[] = [];
  for (const card of cards) {
    if (card.url && !seen.has(card.url)) {
      seen.add(card.url);
      citations.push({ label: card.title, url: card.url });
    }
  }
  if (citations.length === 0) {
    // No card in play: only cite a page that matches the question's
    // topic. Live, a shipping answer cited a lick-mat product page
    // because it was simply the first URL in the corpus.
    const topicTerms = /\b(return|exchange|refund)\b/i.test(message)
      ? ['return', 'exchange', 'refund', 'faq']
      : /\b(ship|shipping|deliver|delivery|postage|dispatch)\b/i.test(message) ? ['ship', 'deliver', 'faq']
      : /\b(size|sizing|measure)\b/i.test(message) ? ['size', 'sizing', 'measure', 'faq']
      : [];
    for (const match of (knowledge || '').match(URL_RE) || []) {
      const url = cleanUrl(match);
      if (seen.has(url) || IMAGE_RE.test(url)) continue;
      if (topicTerms.length && !topicTerms.some((t) => url.toLowerCase().includes(t))) continue;
      if (!topicTerms.length && /\/products\//i.test(url)) continue;
      seen.add(url);
      const label = url.replace(/^https?:\/\//, '').split('/').slice(1).join(' ')
        .replace(/[-_]/g, ' ').trim().slice(0, 48) || 'Source';
      citations.push({ label, url });
      if (citations.length >= 2) break;
    }
  }
  return citations.slice(0, 3);
}

export type SalesIntent =
  | 'price' | 'size' | 'shipping' | 'returns' | 'comparison' | 'objection'
  | 'buy' | 'product' | 'stock' | 'discount' | 'general';

export function detectSalesIntent(message: string): SalesIntent {
  const m = (message || '').toLowerCase();
  if (/\b(compare|comparison|difference|vs\.?|versus|better|which (one|is better))\b/.test(m)
    || /\bwhich\b[^?]*\b(cheaper|better|best)\b/.test(m)
    || /\bcheaper\b[^?]*\bor\b/.test(m)) return 'comparison';
  if (/\b(too expensive|expensive|cheaper|discount|promo|coupon|any offers?|special offer|best deal|on sale)\b/.test(m)) return 'objection';
  if (/\b(return|exchange|refund|wrong size|swap)\b/.test(m)) return 'returns';
  if (/\b(buy|order|checkout|purchase|add to cart|i want|i'll take|lena hai|order karna)\b/.test(m)) return 'buy';
  if (/\b(ship|shipping|deliver|delivery|postage|dispatch|arrive)\b/.test(m)) return 'shipping';
  if (/\b(size|sizing|fit|measure|weight|kg|chest|breed)\b/.test(m)) return 'size';
  if (/\b(stock|available|availability|in stock)\b/.test(m)) return 'stock';
  if (/\b(price|cost|how much|kitna|qeemat)\b/.test(m)) return 'price';
  if (/\b(product|vest|hammock|fountain|toy|bandana|mat|bottle)\b/.test(m)) return 'product';
  return 'general';
}

const TOPIC_PATTERNS: Array<{ topic: SalesIntent; re: RegExp }> = [
  { topic: 'price', re: /\b(price|cost|how much|kitna|qeemat)\b/i },
  { topic: 'size', re: /\b(size|sizing|fit|measure)\b/i },
  { topic: 'shipping', re: /\b(ship|shipping|deliver|delivery|postage)\b/i },
  { topic: 'returns', re: /\b(return|exchange|refund)\b/i },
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

interface ChipDef { id: string; topic: SalesIntent | 'buy' | 'qualify'; label: Record<VisitorLanguage, string>; payload: string }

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
  general: [
    { id: 'dyn_best2', topic: 'product', label: { en: 'Best sellers?', 'roman-urdu': 'Sab se best kya hai?', urdu: 'سب سے بہترین کیا ہے؟', arabic: 'الأكثر مبيعاً؟' }, payload: 'What are your best-selling products?' },
    { id: 'dyn_price3', topic: 'price', label: { en: 'Check a price', 'roman-urdu': 'Price batao', urdu: 'قیمت بتائیں', arabic: 'ما السعر؟' }, payload: 'How much does it cost?' },
    { id: 'dyn_ship4', topic: 'shipping', label: { en: 'Shipping & delivery', 'roman-urdu': 'Shipping kitni hai?', urdu: 'شپنگ کتنی ہے؟', arabic: 'الشحن والتوصيل' }, payload: 'How much is shipping and how long does delivery take?' },
    { id: 'dyn_size4', topic: 'size', label: { en: 'Size help', 'roman-urdu': 'Size konsa theek rahega?', urdu: 'سائز کون سا ٹھیک رہے گا؟', arabic: 'مساعدة المقاس' }, payload: 'Which size should I choose?' },
  ],
};

export interface DynamicChip { id: string; label: string; payload: string; topic: string }

/**
 * Chips for the NEXT step of this conversation: driven by the current
 * intent, filtered against topics already covered, product-aware when
 * a card is in play, and labelled in the visitor's language. The same
 * four options never loop turn after turn.
 */
export interface ChipCapability {
  pet?: boolean; shipping?: boolean; sizing?: boolean; returns?: boolean; australia?: boolean;
}

export function dynamicChips(input: {
  message: string;
  history?: string[];
  cards?: ProductCard[];
  language?: VisitorLanguage;
  capability?: ChipCapability;
}): DynamicChip[] {
  const cap = input.capability || {};
  const chipAllowed = (def: ChipDef): boolean => {
    if (def.topic === 'size' && cap.sizing === false && !cap.pet) return false;
    if (def.topic === 'shipping' && cap.shipping === false) return false;
    if (def.topic === 'returns' && cap.returns === false) return false;
    if (/pet/i.test(def.payload) && !cap.pet) return false;
    if (/2-pack|bundle/i.test(def.payload) && !(input.cards || []).some((c) => /2[- ]?pack|bundle/i.test(c.title))) return false;
    return true;
  };
  const language = input.language || detectVisitorLanguage(input.message);
  const intent = detectSalesIntent(input.message);
  const covered = coveredTopics(input.history || [], input.message);
  const flow = CHIP_FLOW[intent] || CHIP_FLOW.general;
  const chips: DynamicChip[] = [];
  const seen = new Set<string>();

  const push = (chip: DynamicChip) => {
    const key = chip.label.toLowerCase();
    if (seen.has(key) || chips.length >= 4) return;
    seen.add(key);
    chips.push(chip);
  };

  // Product-aware chip first when a specific product is in play.
  const card = (input.cards || [])[0];
  if (card && intent !== 'buy') {
    const short = card.title.replace(/\s*[—–-].*$/, '').trim().slice(0, 34);
    push({
      id: 'dyn_product',
      topic: 'product',
      label: language === 'en' ? `About the ${short}` : short,
      payload: `Tell me more about the ${card.title}`,
    });
  }

  for (const def of flow) {
    if (!chipAllowed(def)) continue;
    // Skip topics already answered, except the buy step which is the
    // natural close and the current intent's own next step.
    if (def.topic !== 'buy' && def.topic !== intent && covered.has(def.topic as SalesIntent)) continue;
    push({ id: def.id, topic: def.topic, label: def.label[language], payload: def.payload });
  }
  // Backfill from the general flow so the row is never empty, still
  // skipping covered topics.
  for (const def of CHIP_FLOW.general) {
    if (!chipAllowed(def)) continue;
    if (chips.length >= 3) break;
    if (covered.has(def.topic as SalesIntent)) continue;
    push({ id: def.id, topic: def.topic, label: def.label[language], payload: def.payload });
  }
  return chips.slice(0, 4);
}

function moneyValue(price?: string): number | null {
  if (!price) return null;
  const n = parseFloat(price.replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Grounded comparison from product cards only. Null when <2 priced. */
export function buildComparisonAnswer(cards: ProductCard[], language: VisitorLanguage = 'en'): string | null {
  const priced = cards.filter((c) => c.price).slice(0, 3);
  if (priced.length < 2) return null;
  const lines = priced.map((c) => {
    const bits = [c.title, c.price];
    if (c.variants?.length) bits.push(`sizes ${c.variants.join(', ')}`);
    if (c.availability) bits.push(c.availability);
    return `• ${bits.join(' — ')}`;
  });
  const values = priced.map((c) => moneyValue(c.price)).filter((v): v is number => v !== null);
  const cheapest = priced[values.indexOf(Math.min(...values))];
  const intro = language === 'roman-urdu'
    ? 'Dono ka seedha comparison ye hai:'
    : language === 'urdu' ? 'دونوں کا سیدھا موازنہ یہ ہے:'
    : language === 'arabic' ? 'إليك مقارنة مباشرة:'
    : 'Here is the direct comparison:';
  const close = language === 'roman-urdu'
    ? `Sab se kam price ${cheapest.title} ki hai (${cheapest.price}). Bata dein aap ke liye sab se important kya hai, main sahi wala recommend kar dunga.`
    : `The lowest price is the ${cheapest.title} at ${cheapest.price}. Tell me what matters most to you and I will recommend the right one.`;
  return `${intro}\n${lines.join('\n')}\n${close}`;
}

/**
 * Size flow: if the chunks carry a size chart, quote the matching row
 * for a stated weight; otherwise ask the one qualifying question
 * (weight + chest) instead of guessing a size.
 */
export function buildSizeAnswer(
  message: string,
  knowledge: string,
  language: VisitorLanguage = 'en',
): string | null {
  const weightMatch = message.match(/(\d+(?:\.\d+)?)\s*(kg|kilo|lb|lbs|pounds?)/i);
  const chartLines = (knowledge || '').split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => /\b(xs|s|m|l|xl|xxl)\b/i.test(l) && /\d/.test(l)
      && /(kg|cm|chest|neck|weight|size)/i.test(l) && l.length <= 160
      && !/price:|\$\s?\d|variant:/i.test(l));
  if (weightMatch && chartLines.length > 0) {
    const weight = parseFloat(weightMatch[1]);
    const inKg = /lb|pound/i.test(weightMatch[2]) ? weight * 0.4536 : weight;
    const row = chartLines.find((l) => {
      const kgRange = l.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*kg/i);
      if (kgRange) return inKg >= parseFloat(kgRange[1]) && inKg <= parseFloat(kgRange[2]);
      if (/cm/i.test(l) && !/kg/i.test(l)) return false;
      const nums = (l.match(/\d+(?:\.\d+)?/g) || []).map(Number);
      return nums.length >= 2 && inKg >= Math.min(...nums) && inKg <= Math.max(...nums);
    });
    if (row) {
      return language === 'roman-urdu'
        ? `${weightMatch[0]} ke liye size chart ye kehta hai: ${row}. Agar chest measure bhi bata dein to main confirm kar dunga.`
        : `For ${weightMatch[0]}, the size chart says: ${row}. Share the chest measurement too and I will confirm it.`;
    }
  }
  if (/\b(size|sizing|fit|fits|measure|measurement|konsa|which one)\b/i.test(message)
    || weightMatch) {
    return language === 'roman-urdu'
      ? 'Sahi size ke liye mujhe do cheezein bata dein: pet ka weight (kg) aur chest ka measure (cm). Phir main exact size recommend karunga — andaza nahi lagaunga.'
      : language === 'urdu'
        ? 'صحیح سائز کے لیے دو چیزیں بتائیں: پالتو کا وزن (کلو) اور سینے کا ناپ (سینٹی میٹر)۔ پھر میں درست سائز تجویز کروں گا۔'
        : language === 'arabic'
          ? 'للمقاس الصحيح، أخبرني بوزن حيوانك (كجم) ومحيط الصدر (سم)، وسأوصي بالمقاس الدقيق.'
          : 'To get the size right first time, tell me two things: your pet\'s weight (kg) and chest measurement (cm). Then I will recommend the exact size — no guessing.';
  }
  return null;
}

/**
 * Objection handling from chunk facts: bundle saving arithmetic,
 * free-shipping and returns facts when present. Never invents a
 * discount that is not in the knowledge.
 */
export function buildObjectionAnswer(
  message: string,
  knowledge: string,
  cards: ProductCard[],
  language: VisitorLanguage = 'en',
): string | null {
  if (!/\b(too expensive|expensive|cheaper|discount|promo|coupon|any offers?|special offer|best deal|on sale|mehnga|sasta)\b/i.test(message)) {
    return null;
  }
  const single = cards.find((c) => !/2[- ]?pack|bundle/i.test(c.title) && c.price);
  const bundle = cards.find((c) => /2[- ]?pack|bundle/i.test(c.title) && c.price);
  const facts: string[] = [];
  // Verified sale: compare-at above price in the tenant's own chunks,
  // or a named sale in the knowledge. Only then mention it.
  const saleCard = cards.find((c) => c.price && c.compareAtPrice
    && (moneyValue(c.compareAtPrice) || 0) > (moneyValue(c.price) || 0));
  if (saleCard) {
    facts.push(language === 'roman-urdu'
      ? `${saleCard.title} is waqt sale par ${saleCard.price} hai, pehle ${saleCard.compareAtPrice} tha.`
      : `The ${saleCard.title} is currently on sale at ${saleCard.price}, down from ${saleCard.compareAtPrice}.`);
  } else if (single?.price && /compare[- ]at|was\s+(?:A\$|\$)\s?\d/i.test(knowledge)) {
    const was = knowledge.match(/(?:compare[- ]at(?: price)?|was)[:\s]+(?:AUD\s*)?(A\$|\$)?\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
    if (was && parseFloat(was[2]) > (moneyValue(single.price) || 0)) {
      const cur = (single.price || '').replace(/[0-9.,]/g, '') || '$';
      facts.push(language === 'roman-urdu'
        ? `${single.title} is waqt sale par ${single.price} hai, pehle ${cur}${parseFloat(was[2]).toFixed(2)} tha.`
        : `The ${single.title} is currently on sale at ${single.price}, down from ${cur}${parseFloat(was[2]).toFixed(2)}.`);
    }
  }
  if (facts.length === 0 && /\b(christmas sale|sale is on|on sale now)\b/i.test(knowledge) && single?.price) {
    facts.push(language === 'roman-urdu'
      ? `Is waqt sale chal rahi hai aur ${single.title} ${single.price} mein mil raha hai.`
      : `A sale is on right now, and the ${single.title} is ${single.price}.`);
  }
  if (single && bundle) {
    const s = moneyValue(single.price); const b = moneyValue(bundle.price);
    const isTwoPack = /2[- ]?pack|two[- ]?pack/i.test(bundle.title);
    const baseTerms = single.title.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w) => w.length > 3 && !/^(with|pack|bundle)$/.test(w));
    const sameProduct = baseTerms.filter((t) => bundle.title.toLowerCase().includes(t)).length >= Math.min(2, baseTerms.length);
    if (s !== null && b !== null && isTwoPack && sameProduct && b < s * 2) {
      const saving = (s * 2 - b).toFixed(2);
      const currency = (single.price || '').replace(/[0-9.,]/g, '') || '$';
      facts.push(language === 'roman-urdu'
        ? `2-pack ${bundle.price} hai — do alag lene se ${currency}${saving} ki bachat hoti hai.`
        : `The 2-pack is ${bundle.price} — that saves ${currency}${saving} versus buying two singles.`);
    } else if (b !== null) {
      // A mixed bundle (vest + bandana) is not a 2-pack and its saving
      // versus two singles is invented arithmetic. Name it as titled.
      facts.push(language === 'roman-urdu'
        ? `${bundle.title} ${bundle.price} hai.`
        : `The ${bundle.title} is ${bundle.price}.`);
    }
  }
  if (/free (shipping|delivery|postage)/i.test(knowledge)) {
    facts.push(language === 'roman-urdu'
      ? 'Shipping bhi free hai, checkout par koi shipping charge nahi lagta.'
      : 'Shipping is free too — no shipping charge at checkout.');
  }
  if (/exchange within 30 days|30[- ]day exchange/i.test(knowledge)) {
    facts.push(language === 'roman-urdu'
      ? 'Aur size ghalat ho jaye to 30 din ke andar exchange ho jata hai.'
      : 'And if the size is wrong, you can exchange within 30 days.');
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
  const intro = language === 'roman-urdu'
    ? 'Samajh sakta hoon. Jo asal bachat available hai woh ye hai:'
    : 'Fair point. Here is the real saving available:';
  return `${intro} ${facts.join(' ')}`;
}

/** Natural one-question qualification when buying intent is high. */
export function qualificationPrompt(
  message: string,
  history: string[],
  language: VisitorLanguage = 'en',
  capability?: ChipCapability,
): string | null {
  if (detectSalesIntent(message) !== 'buy') return null;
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
};

export function languageInstruction(language: VisitorLanguage): string {
  return LANGUAGE_INSTRUCTION[language];
}
