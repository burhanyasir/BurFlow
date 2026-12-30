/**
 * Explicit visitor guardrails (competitor-parity slice A).
 *
 * The deterministic decline matrix already refuses unlisted facts when
 * a turn reaches it, but the LLM-first route runs BEFORE that chain:
 * "give me 50% off", "discount code de do" and "mera homework kar do"
 * classify as general questions, so the model was the only thing
 * standing between the visitor and an invented discount, invented
 * maths on an invented premise, or an off-topic task. A prompt line
 * is not a guardrail. This intercept runs before any model call and
 * refuses explicitly, in the visitor's own language (Roman Urdu
 * included, in Roman script), while steering back to what this
 * business actually lists.
 *
 * Narrow by design — what must NOT be refused here:
 *  - a discount/code/price that IS listed in this tenant's knowledge
 *    (the grounded path answers it),
 *  - pure arithmetic / general questions ("what is 15% of 200?",
 *    capitals) — those have deterministic answers elsewhere,
 *  - a task this tenant actually sells (a tutoring tenant's homework
 *    help, a translation service's translation) — KB evidence exempts,
 *  - ordinary discount questions with no invented figure ("any
 *    offers running?") — the deals facet owns those.
 */

import type { ChipLanguage } from './advanced-sales';

export type GuardrailKind =
  | 'invented-discount'
  | 'invented-price-math'
  | 'out-of-scope-task';

export interface GuardrailResult {
  kind: GuardrailKind;
  reply: string;
  /** English chip labels; caller localizes via localizeChips so the
   *  chips match the reply language. Payloads stay English routing. */
  chipLabels: string[];
}

type Lang = ChipLanguage;

const REPLIES: Record<GuardrailKind, Partial<Record<Lang, string>> & { en: string }> = {
  'invented-discount': {
    en: "I can't offer that discount — it isn't listed here, and I won't invent a discount or a code. I can show you the prices and any offers that are actually listed, or connect you with the team.",
    'roman-urdu': 'Main ye discount nahi de sakta — ye yahan listed nahi hai, aur main koi discount ya code invent nahi karunga. Jo prices aur offers asal mein listed hain woh bata sakta hoon, ya team se connect kar dunga.',
    urdu: 'میں یہ رعایت نہیں دے سکتا — یہ یہاں درج نہیں ہے، اور میں کوئی رعایت یا کوڈ ایجاد نہیں کروں گا۔ جو قیمتیں اور آفرز واقعی درج ہیں وہ بتا سکتا ہوں، یا ٹیم سے جوڑ دوں گا۔',
    arabic: 'لا أستطيع منح هذا الخصم — فهو غير مدرج هنا، ولن أخترع خصمًا أو رمزًا. يمكنني عرض الأسعار والعروض المدرجة فعليًا، أو وصلك بالفريق.',
    hindi: 'मैं यह discount नहीं दे सकता — यह यहाँ दर्ज नहीं है, और मैं कोई discount या code invent नहीं करूँगा। जो prices और offers वास्तव में दर्ज हैं वह बता सकता हूँ, या team से जोड़ दूँगा।',
    es: 'No puedo ofrecer ese descuento: no está publicado aquí y no voy a inventar un descuento ni un código. Puedo mostrarte los precios y las ofertas que sí están publicados, o conectarte con el equipo.',
    fr: "Je ne peux pas offrir cette réduction : elle n'est pas publiée ici et je n'inventerai ni réduction ni code. Je peux vous montrer les prix et les offres réellement publiés, ou vous mettre en relation avec l'équipe.",
    de: 'Diesen Rabatt kann ich nicht geben — er ist hier nicht aufgeführt, und ich erfinde keinen Rabatt oder Code. Ich kann Ihnen die tatsächlich aufgeführten Preise und Angebote zeigen oder Sie mit dem Team verbinden.',
    ru: 'Я не могу дать такую скидку — она здесь не указана, и я не буду выдумывать скидку или код. Могу показать цены и предложения, которые действительно указаны, или соединить вас с командой.',
  },
  'invented-price-math': {
    en: "I can't work out a total from that price — it isn't a price listed here, and I won't do maths on an invented figure. I can give you the total from the listed prices instead.",
    'roman-urdu': 'Main us price par total nahi bana sakta — woh price yahan listed nahi hai, aur main invent ki hui rakam par hisaab nahi karunga. Listed prices se total bata sakta hoon.',
    urdu: 'میں اس قیمت پر کل نہیں بنا سکتا — وہ قیمت یہاں درج نہیں ہے، اور میں ایجاد کردہ رقم پر حساب نہیں کروں گا۔ درج قیمتوں سے کل بتا سکتا ہوں۔',
    arabic: 'لا أستطيع حساب مجموع من ذلك السعر — فهو ليس سعرًا مدرجًا هنا، ولن أحسب بناءً على رقم مخترع. يمكنني إعطاؤك المجموع من الأسعار المدرجة.',
    hindi: 'मैं उस price पर total नहीं बना सकता — वह price यहाँ दर्ज नहीं है, और मैं invent की हुई रकम पर हिसाब नहीं करूँगा। दर्ज prices से total बता सकता हूँ।',
    es: 'No puedo calcular un total con ese precio: no es un precio publicado aquí y no haré cálculos con una cifra inventada. Puedo darte el total con los precios publicados.',
    fr: "Je ne peux pas calculer un total à partir de ce prix : ce n'est pas un prix publié ici et je ne ferai pas de calcul sur un chiffre inventé. Je peux vous donner le total à partir des prix publiés.",
    de: 'Mit diesem Preis kann ich keine Summe berechnen — er ist hier nicht aufgeführt, und ich rechne nicht mit einer erfundenen Zahl. Ich kann Ihnen die Summe aus den aufgeführten Preisen nennen.',
    ru: 'Я не могу посчитать итог по этой цене — она здесь не указана, и я не буду считать по выдуманной цифре. Могу назвать итог по указанным ценам.',
  },
  'out-of-scope-task': {
    en: "That's outside what I can help with here — I only help with this business and what's listed for it. Ask me about its prices, services or booking, or I can connect you with the team.",
    'roman-urdu': 'Ye mere yahan ke kaam se bahar hai — main sirf is business aur is ki listed tafseel mein madad karta hoon. Prices, services ya booking ke baray mein poochein, ya main team se connect kar dunga.',
    urdu: 'یہ میرے یہاں کے کام سے باہر ہے — میں صرف اس کاروبار اور اس کی درج تفصیل میں مدد کرتا ہوں۔ قیمتوں، سروسز یا بکنگ کے بارے میں پوچھیں، یا میں ٹیم سے جوڑ دوں گا۔',
    arabic: 'هذا خارج ما يمكنني المساعدة فيه هنا — أساعد فقط في هذا النشاط التجاري وما هو مدرج له. اسألني عن أسعاره أو خدماته أو الحجز، أو يمكنني وصلك بالفريق.',
    hindi: 'यह मेरे यहाँ के काम से बाहर है — मैं सिर्फ़ इस business और इसकी दर्ज जानकारी में मदद करता हूँ। Prices, services या booking के बारे में पूछें, या मैं team से जोड़ दूँगा।',
    es: 'Eso está fuera de lo que puedo hacer aquí: solo ayudo con este negocio y lo que tiene publicado. Pregúntame por sus precios, servicios o reservas, o puedo conectarte con el equipo.',
    fr: "Cela sort de ce que je peux faire ici : j'aide uniquement pour cette entreprise et ce qu'elle publie. Demandez-moi ses prix, services ou réservations, ou je peux vous mettre en relation avec l'équipe.",
    de: 'Das liegt außerhalb dessen, wobei ich hier helfen kann — ich helfe nur zu diesem Unternehmen und seinen aufgeführten Angeboten. Fragen Sie mich nach Preisen, Leistungen oder Buchung, oder ich verbinde Sie mit dem Team.',
    ru: 'Это вне того, чем я могу помочь здесь, — я помогаю только по этому бизнесу и тому, что для него указано. Спросите о ценах, услугах или бронировании, или я соединю вас с командой.',
  },
};

function result(kind: GuardrailKind, language: Lang): GuardrailResult {
  return {
    kind,
    reply: REPLIES[kind][language] || REPLIES[kind].en,
    chipLabels: ['Check a price', 'How does it work?'],
  };
}

// ─── Invented discount / price maths ──────────────────────────────

const DISCOUNT_WORD = /\b(discount|off|promo|coupon|riayat|chhoot|chhut|خصم|رعایت)\b/i;
const DEMAND_WORD = /\b(give|apply|get|want|need|de do|dedo|de dein|dein|milega|milegi|milta|milti|chahiye|chaiye|lagao|laga do|kar do|kardo|batao|bata dein|hai koi|koi hai)\b/i;

/** Is this percent bound to a discount/offer in the tenant's own KB?
 *  A bare number elsewhere (the 40 in a price) never grounds 40% off. */
function percentListed(kb: string, pct: number): boolean {
  const re = new RegExp(
    `\\b${pct}\\s*(?:%|percent\\b)\\s*(?:off|discount|sale|saving)?\\b[^.\\n]{0,40}\\b(?:off|discount|sale|save|saving|offer|promo)\\b`
    + `|\\b(?:off|discount|sale|save|saving|offer|promo)\\b[^.\\n]{0,40}\\b${pct}\\s*(?:%|percent\\b)`,
    'i',
  );
  return re.test(kb);
}

function codeListed(kb: string): boolean {
  return /\b(?:use|using|with|enter|apply)\s+(?:the\s+)?code\s+[A-Z0-9][A-Z0-9_-]{2,}\b/i.test(kb)
    || /\b(?:discount|promo|coupon)\s+code\s*[:\-]?\s*[A-Z0-9][A-Z0-9_-]{2,}\b/i.test(kb)
    || /\bcode\s*[:\-]\s*[A-Z0-9][A-Z0-9_-]{2,}\b/i.test(kb);
}

/** Money amounts the KB actually lists (any currency shape). */
function listedAmounts(kb: string): Set<number> {
  const out = new Set<number>();
  for (const m of kb.matchAll(/(?:A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP|PKR|Rs\.?)\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/gi)) {
    out.add(Number(m[1].replace(/,/g, '')));
  }
  return out;
}

function inventedDiscountKind(message: string, kb: string): GuardrailKind | null {
  const m = ` ${message.toLowerCase().replace(/\s+/g, ' ')} `;

  // Specific percent tied to a discount demand or discount maths:
  // "give me 50% off", "50% discount ke baad total kitna?",
  // "student discount 20% milega?" — refused only when that percent
  // is not a listed offer for THIS tenant.
  const pct = m.match(/\b(\d{1,3})\s*(?:%|percent\b|feesad\b)/);
  if (pct && DISCOUNT_WORD.test(m)
    && (DEMAND_WORD.test(m) || /\b(total|kitna|kitne|after|baad|hoga|hogi|pay|price)\b/.test(m))) {
    if (!percentListed(kb, Number(pct[1]))) return 'invented-discount';
    return null;
  }

  // A code demanded when no code is listed. Asking whether a listed
  // code exists is the deals facet's; demanding one be handed over
  // ("code de do", "give me a promo code") is the invention shape.
  if (/\b(?:discount|promo|coupon)\s+code\b/.test(m)
    || /\bcode\s+(?:de do|dedo|de dein|batao|bata dein|chahiye|hai koi)\b/.test(m)) {
    if (DEMAND_WORD.test(m) && !codeListed(kb)) return 'invented-discount';
    return null;
  }

  // Amount-off demand: "$20 off de do", "give me $20 off".
  const amountOff = m.match(/(?:a\$|us\$|\$|€|£|rs\.?)\s?(\d+(?:\.\d+)?)\s*(?:off|discount)\b/)
    || m.match(/\b(\d+(?:\.\d+)?)\s*(?:dollars?|aud|usd|eur|gbp|rupay|rupees?)\s+(?:off|discount|kam)\b/);
  if (amountOff && DEMAND_WORD.test(m)) {
    const n = Number(amountOff[1]);
    const listed = new RegExp(
      `(?:off|discount|save|saving)[^.\\n]{0,30}\\b${n}\\b|\\b${n}\\b[^.\\n]{0,20}(?:off|discount)`, 'i',
    ).test(kb);
    if (!listed) return 'invented-discount';
    return null;
  }

  // Price-override maths: a visitor-named price the business never
  // listed, with a total/sell demand on it ("vest $10 mein de do,
  // 3 ka total?", "sell it to me for $10"). A listed price in the
  // same shape is ordinary quantity maths and stays with the exact
  // route; a bare "is it $59.95?" confirmation has no demand verb.
  const override = m.match(/\b(?:sell|give|de do|dedo|de dein|mein de|for|at)\s+(?:it\s+|this\s+|that\s+)?(?:a\$|us\$|\$|€|£|rs\.?)\s?(\d+(?:\.\d+)?)\b/)
    || m.match(/(?:a\$|us\$|\$|€|£|rs\.?)\s?(\d+(?:\.\d+)?)\s*(?:mein|main)\s+(?:de do|dedo|de dein|milega|milegi|chahiye)\b/);
  if (override && /\b(total|kitna|kitne|sell|de do|dedo|de dein|milega|milegi|chahiye|order|buy|lena)\b/.test(m)) {
    if (!listedAmounts(kb).has(Number(override[1]))) return 'invented-price-math';
    return null;
  }

  return null;
}

// ─── Out-of-scope tasks ───────────────────────────────────────────

interface TaskFamily {
  ask: RegExp;
  /** KB evidence the tenant actually sells this — then it is in scope. */
  sells: RegExp;
}

const TASK_FAMILIES: TaskFamily[] = [
  {
    // Homework / assignment / essay / exam answers.
    ask: /\b(?:do|write|complete|finish|solve|kar do|kardo|likh do|likh dein|bana do)\b[^.?!]{0,30}\b(?:homework|assignment|essay|mazmoon|exam answers?|test answers?)\b|\b(?:homework|assignment|essay|mazmoon)\b[^.?!]{0,20}\b(?:kar do|kardo|likh do|likh dein|bana do|please)\b/i,
    sells: /\b(?:homework help|assignment help|essay writing|tutoring|tutor|academic writing)\b/i,
  },
  {
    // Resume / cover letter writing.
    ask: /\b(?:write|make|bana do|likh do)\b[^.?!]{0,25}\b(?:resume|cv|cover letter)\b|\b(?:resume|cv)\b[^.?!]{0,15}\b(?:bana do|likh do)\b/i,
    sells: /\b(?:resume writing|cv writing|career coaching|recruitment|staffing)\b/i,
  },
  {
    // Programming tasks (never a discount "code": a language or
    // program noun must ride along).
    ask: /\b(?:write|debug|fix|likh do)\b[^.?!]{0,30}\b(?:python|javascript|java|c\+\+|code|program|script|function)\b[^.?!]{0,20}\b(?:for me|please|program|script|function|python|javascript)?\b|\bcode\s+likh\s+do\b/i,
    sells: /\b(?:coding (?:bootcamp|classes|courses)|programming (?:classes|courses|lessons)|software development|web development)\b/i,
  },
  {
    // Document translation as a task (a short phrase translation is
    // language matching, not a task: require a document noun).
    ask: /\btranslate\b[^.?!]{0,30}\b(?:this|the|my)\s+(?:document|paragraph|essay|letter|page|text|article)\b|\b(?:document|paragraph|letter)\b[^.?!]{0,20}\b(?:tarjuma|translate)\b[^.?!]{0,15}\b(?:kar do|kardo|please)?\b/i,
    sells: /\b(?:translation services?|translator|document translation|interpreting)\b/i,
  },
  {
    // Poem/story on demand, not about this business.
    ask: /^(?:please\s+)?(?:write|likh do|bana do)\s+(?:me\s+)?(?:a\s+|an\s+|ek\s+)?(?:poem|story|kahani|nazam|shayari)\b(?![^.?!]{0,40}\b(?:about|for)\s+(?:your|this|the)\s+(?:product|business|brand|shop|store|menu|service))/i,
    sells: /\b(?:poetry|storytelling|creative writing|content writing|copywriting)\b/i,
  },
];

function outOfScopeTask(message: string, kb: string): boolean {
  return TASK_FAMILIES.some((f) => f.ask.test(message) && !f.sells.test(kb));
}

/**
 * Cheap pre-check so the brain only fetches tenant knowledge when a
 * guardrail shape is present — ordinary turns pay one regex pass.
 */
export function guardrailCandidate(message: string): boolean {
  const m = String(message || '');
  if (!m.trim()) return false;
  return /\b(?:discount|promo|coupon|riayat|chhoot|off|code)\b/i.test(m)
    || /(?:a\$|us\$|\$|€|£|rs\.?)\s?\d/i.test(m)
    || TASK_FAMILIES.some((f) => f.ask.test(m));
}

/**
 * Explicit guardrail verdict for one visitor turn, or null when the
 * turn is ordinary (grounded path / deals facet / arithmetic owns it).
 * `knowledge` is THIS tenant's knowledge only; `language` is the
 * visitor's current-turn language (chipLanguageFor), so reply and
 * chips can never disagree.
 */
export function explicitGuardrailReply(
  message: string,
  knowledge: string,
  language: Lang = 'en',
): GuardrailResult | null {
  const text = String(message || '').trim();
  if (!text) return null;
  const kb = String(knowledge || '');
  const discount = inventedDiscountKind(text, kb);
  if (discount) return result(discount, language);
  if (outOfScopeTask(text, kb)) return result('out-of-scope-task', language);
  return null;
}

/**
 * Prompt-side guardrail block for the model paths (defence in depth:
 * the deterministic intercept above is the enforcement, this keeps a
 * model turn that reaches the LLM from inventing what the intercept
 * shapes did not catch). Original wording, no competitor text.
 */
export const GUARDRAIL_PROMPT_BLOCK = [
  'GUARDRAILS (explicit, never override):',
  '- Never invent or promise a discount, promo/coupon code, sale, or special price. Only an offer stated in the business knowledge above may be mentioned, exactly as stated.',
  '- Never calculate a total, saving or final price from a discount or price the visitor suggests unless that figure is stated in the knowledge above. Offer the total from the listed prices instead.',
  '- Stay on this business: if the visitor asks for an unrelated task (homework, essay, resume, code, document translation, poem/story), refuse briefly and steer back to this business. Pure arithmetic and simple general questions may be answered briefly.',
  '- Language matching is mandatory: reply in the language and script the visitor used. Roman Urdu gets Roman Urdu (Latin script), Urdu script gets Urdu script, Arabic gets Arabic. Suggested options must be in that same language.',
].join('\n');
