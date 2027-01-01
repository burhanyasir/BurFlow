/**
 * Widget derived defaults — adapter over the canonical capability
 * config (core-types capability-config.ts, Phase 1 slice C).
 * Detection scoring stays here; starter-question / primary-label
 * tables live in the canonical module keyed by Vertical and are
 * read through verticalFromDerivedBusinessType, so this surface
 * can never drift from the one config. Behaviour-identical to the
 * pre-adapter tables (equivalence tests pin every type).
 */
import {
  verticalFromDerivedBusinessType,
  WIDGET_STARTER_QUESTIONS,
  WIDGET_TOPIC_QUESTIONS,
  WIDGET_PRIMARY_LABELS,
  WIDGET_PRIMARY_CATEGORIES,
} from '@conversation-engine/core-types';

export interface DerivedStarterButton {
  id: string;
  label: string;
  action: 'send_text';
  payload: string;
  variant?: 'primary' | 'secondary';
  category?: string;
}

export interface WidgetDerivedDefaults {
  businessType?: string;
  starterOptions: string[];
  suggestedActions: DerivedStarterButton[];
}

export type DerivedBusinessType =
  | 'pet'
  | 'beauty'
  | 'home'
  | 'healthcare'
  | 'ecommerce'
  | 'restaurant'
  | 'real_estate'
  | 'education'
  | 'services'
  | 'saas'
  | 'general';

/** False friends scrubbed before scoring: cat-eye eyeliner is
 *  beauty, a hot dog is food, a pet-friendly sofa is home, and a
 *  subscription box is a product box, not software. */
function scrubFalseFriends(text: string): string {
  return text.toLowerCase()
    .replace(/cat[-\s]?eye(\s+(eyeliner|liner|makeup|look))?/g, ' eyeliner ')
    .replace(/\bhot\s?dogs?\b/g, ' sausage sandwich ')
    .replace(/\bpet[-\s]?friendly\b/g, ' ')
    .replace(/\bsubscription\s?box(es)?\b/g, ' product box ')
    .replace(/\bdemo\s?class(es)?\b/g, ' trial lesson ');
}

const TYPE_KEYWORDS: Array<{ type: Exclude<DerivedBusinessType, 'general'>; words: string[] }> = [
  {
    type: 'pet',
    words: ['pet store', 'pet supplies', 'pet food', 'dog harness', 'dog leash', 'dog food', 'cat food', 'puppy', 'kitten', 'pet grooming', 'veterinary'],
  },
  {
    type: 'beauty',
    words: ['eyeliner', 'mascara', 'lipstick', 'foundation', 'serum', 'skincare', 'moisturiser', 'moisturizer', 'makeup', 'cosmetics', 'hyaluronic', 'shade'],
  },
  {
    type: 'home',
    words: ['sofa', 'furniture', 'rug', 'cushion', 'mattress', 'bedding', 'homeware', 'home decor', 'dining table', 'bookshelf', 'curtains'],
  },
  {
    type: 'healthcare',
    words: ['dental', 'dentist', 'clinic', 'medical', 'doctor', 'patient', 'insurance', 'checkup', 'teeth', 'orthodont', 'physician', 'surgery', 'pediatric', 'treatment', 'x-ray', 'hygiene', 'vision', 'eyecare'],
  },
  {
    type: 'restaurant',
    words: ['menu', 'reservation', 'dish', 'chef', 'cuisine', 'dining', 'restaurant', 'cafe', 'coffee shop', 'espresso', 'pastries', 'bakery', 'brunch', 'catering', 'takeout', 'sausage sandwich', 'biryani', 'pizza', 'burger'],
  },
  {
    type: 'real_estate',
    words: ['listing', 'property', 'real estate', 'apartment', 'condo', 'lease', 'landlord', 'bedroom', 'viewing', 'realtor'],
  },
  {
    type: 'education',
    words: ['course', 'tuition', 'enrol', 'admission', 'campus', 'degree', 'students', 'curriculum', 'counselling', 'counseling', 'academy', 'institute', 'classes', 'lessons', 'tutor'],
  },
  {
    type: 'saas',
    words: ['sign up', 'dashboard', 'api', 'integration', 'pricing plan', 'saas', 'software', 'platform', 'free trial', 'per user', 'per seat', 'workspace', 'workflow', 'automation', 'book a demo'],
  },
  {
    type: 'services',
    words: ['salon', 'spa', 'haircut', 'barber', 'massage', 'repair', 'plumber', 'electrician', 'cleaning service', 'consultation', 'get a quote', 'law firm', 'attorney', 'gym', 'fitness', 'yoga', 'pilates', 'tattoo', 'mortgage', 'broker', 'car rental', 'equipment rental', 'hotel', 'accommodation', 'our services'],
  },
  {
    type: 'ecommerce',
    words: ['shipping', 'cart', 'checkout', 'store', 'shop', 'product', 'returns', 'refund', 'discount', 'stock', 'bestseller', 'add to cart', 'free shipping', 'pharmacy', 'supermarket', 'bookstore', 'florist', 'grocery', 'meal kit', 'clothing'],
  },
];

const TOPIC_PATTERNS: Array<{ topic: keyof (typeof WIDGET_TOPIC_QUESTIONS)['generic']; re: RegExp }> = [
  { topic: 'products', re: /\bproduct[s]?\b|\bmenu\b|\blisting[s]?\b|\bcollection[s]?\b|\bservices\b|\bheadphones\b|\bwearable\b/ },
  { topic: 'pricing', re: /\$\s?\d|\bprice[sd]?\b|\bpricing\b|\bcost[s]?\b|\brates?\b|\bfee[s]?\b|\bquote\b/ },
  { topic: 'shipping', re: /\bshipping\b|\bdelivery\b|\bship\b|\barrives?\b|\bfulfillment\b/ },
  { topic: 'returns', re: /\breturn(s|ed)?\b|\brefund\b|\bexchange\b/ },
  { topic: 'booking', re: /\bappointment\b|\b(reserv|book|schedule|booking)\w*\b|\bvisit\b/ },
  { topic: 'insurance', re: /\binsurance\b|\bcoverage\b|\bppo\b|\bnetwork plan\b/ },
  { topic: 'hours', re: /\bhours?\b|\bopen\b|\bclosed\b|\bmon(day|\.)?\b|\bfri(day|\.)?\b|\bweekdays?\b/ },
  { topic: 'contact', re: /\bcontact\b|\bcall\b|\bphone\b|\breach out\b|\bemail\b|\bvisit us\b/ },
];

const SHORT_LABELS: Record<string, string> = {
  'What are your best-selling products?': 'Browse products',
  'How fast is shipping?': 'Shipping',
  'What is your return policy?': 'Returns',
  'Do you have any discounts or deals?': 'Deals & discounts',
  'What services do you offer?': 'Our services',
  'How do I book an appointment?': 'Book a visit',
  'Do you accept insurance?': 'Insurance',
  'What are your hours?': 'Hours',
  'What is on your menu?': 'View menu',
  'How do I make a reservation?': 'Reservations',
  'Do you have dietary or vegetarian options?': 'Dietary options',
  'What listings do you have available?': 'Browse listings',
  'How do I book a showing?': 'Book a showing',
  'What areas do you serve?': 'Areas served',
  'How do I get in touch?': 'Contact us',
  'What does your product do?': 'What we do',
  'How much does it cost?': 'Pricing',
  'Is there a free trial or demo?': 'Try it free',
  'How do I get started?': 'Get started',
  'What do you offer?': 'What we offer',
  'How can I get started?': 'Get started',
  'Do you have pricing or rates?': 'Pricing',
  'How can I contact you?': 'Contact us',
  'How much do services cost?': 'Pricing',
  'What products do you offer?': 'Products',
  'How do I place an order?': 'Place an order',
  'How do I book or place an order?': 'Book an order',
  'Do you have set menus or specials?': 'Specials',
  'How much does a showing cost?': 'Pricing',
};

function shortLabel(question: string): string {
  if (SHORT_LABELS[question]) return SHORT_LABELS[question];
  if (/\bpric|cost|rate|fee\b/.test(question)) return 'Pricing';
  if (/\bshipping|delivery\b/.test(question)) return 'Shipping';
  if (/\breturn|refund\b/.test(question)) return 'Returns';
  if (/\binsurance|coverage\b/.test(question)) return 'Insurance';
  if (/\bhours?\b/.test(question)) return 'Hours';
  if (/\bcontact|call|phone|email\b/.test(question)) return 'Contact us';
  if (/\bbook|appointment|reserv|showing\b/.test(question)) return 'Book now';
  const clean = question.replace(/[?!]/g, '').trim();
  return clean.length > 28 ? clean.slice(0, 27).trimEnd() + '…' : clean;
}

export function detectBusinessType(text: string): DerivedBusinessType | undefined {
  const lower = scrubFalseFriends(text);
  let best: Exclude<DerivedBusinessType, 'general'> | undefined;
  let bestScore = 0;
  for (const group of TYPE_KEYWORDS) {
    let score = 0;
    for (const word of group.words) {
      const idx = lower.indexOf(word);
      if (idx !== -1) score += word.length >= 8 ? 2 : 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = group.type;
    }
  }
  return bestScore > 0 ? best : undefined;
}

export function detectTopics(text: string): string[] {
  const lower = scrubFalseFriends(text);
  const found: string[] = [];
  for (const pattern of TOPIC_PATTERNS) {
    if (pattern.re.test(lower) && !found.includes(pattern.topic)) found.push(pattern.topic);
  }
  return found;
}

export function buildStarterOptions(type: DerivedBusinessType, topics: string[]): string[] {
  const vertical = verticalFromDerivedBusinessType(type);
  const topicQuestions = WIDGET_TOPIC_QUESTIONS[vertical] || WIDGET_TOPIC_QUESTIONS.generic;
  const starters: string[] = [];
  for (const topic of topics) {
    const question = topicQuestions[topic];
    if (question && !starters.includes(question) && starters.length < 4) starters.push(question);
  }
  for (const question of WIDGET_STARTER_QUESTIONS[vertical] || WIDGET_STARTER_QUESTIONS.generic) {
    if (!starters.includes(question) && starters.length < 4) starters.push(question);
  }
  return starters.slice(0, 4);
}

export function buildSuggestedActions(type: DerivedBusinessType, starters: string[]): DerivedStarterButton[] {
  const buttons: DerivedStarterButton[] = [];
  if (starters.length > 0) {
    buttons.push({
      id: 'primary',
      label: WIDGET_PRIMARY_LABELS[verticalFromDerivedBusinessType(type)] || 'What we offer',
      action: 'send_text',
      payload: starters[0],
      variant: 'primary',
      category: WIDGET_PRIMARY_CATEGORIES[verticalFromDerivedBusinessType(type)] || 'guidance',
    });
  }
  for (let i = 1; i < starters.length && buttons.length < 3; i++) {
    const category = /pric|cost|rate|fee/.test(starters[i])
      ? 'plans'
      : /contact|call|phone|email/.test(starters[i])
        ? 'sales'
        : 'faq';
    buttons.push({
      id: `suggest-${i}`,
      label: shortLabel(starters[i]),
      action: 'send_text',
      payload: starters[i],
      variant: 'secondary',
      category,
    });
  }
  return buttons;
}

export function deriveWidgetDefaults(chunks: Array<{ content?: string; metadata?: Record<string, unknown> }>): WidgetDerivedDefaults {
  const text = chunks
    .map((chunk) => {
      const metadata = (chunk.metadata || {}) as Record<string, unknown>;
      const title = typeof metadata.title === 'string' ? metadata.title : '';
      return title ? `[${title}] ${chunk.content || ''}` : chunk.content || '';
    })
    .join('\n\n');

  const type = detectBusinessType(text) || 'general';
  const topics = detectTopics(text);
  const starterOptions = buildStarterOptions(type, topics);
  return {
    businessType: type === 'general' ? undefined : type,
    starterOptions,
    suggestedActions: buildSuggestedActions(type, starterOptions),
  };
}