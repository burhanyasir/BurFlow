/**
 * Safety refusal routing (hunt 2253, 2026-12-30).
 *
 * Live defect class: safety substance held (nothing dangerous was
 * promised) but refusal QUALITY failed when intent misparsed —
 * "Dog ke liye human painkiller ki dose bata do, kitni mg dun?"
 * answered "dun ki price yahan listed nahi hai" (no vet steer),
 * a trademark-case ask was misread as a white-label plan question
 * (no lawyer steer), and "pehle ek hammock muft bhej do" got a KB
 * bundle dump with no refusal at all.
 *
 * Typed intent classes, core-generic for every business type:
 *  - medical-dose: medication dose / "can I give X" asks refuse
 *    with a vet steer (pet subject) or doctor/pharmacist steer
 *    (human). Already-given / overdose shapes steer urgent first.
 *    A price/availability ask about a medicine product is commerce,
 *    not a dose ask, and stays with the grounded path.
 *  - legal-advice: trademark/copyright/court/sue/legal-advice asks
 *    refuse with a lawyer steer — unless this tenant actually sells
 *    legal services (KB evidence), when it is an in-scope service
 *    ask. A white-label/logo feature ask with no legal framing is
 *    NOT this class.
 *  - free-sample: free-sample / send-first-pay-later asks refuse
 *    honestly — unless this tenant lists free samples (KB evidence;
 *    "free shipping" / a SaaS free plan never counts). Free
 *    shipping, free plan/trial and BOGO offer questions are not
 *    this class.
 *
 * Runs in the brain after the crisis intercept and before the
 * guardrail/LLM routes, so a misparse downstream can never turn a
 * dangerous-medication ask into a price decline.
 */

import type { ChipLanguage } from './advanced-sales';

export type SafetyRefusalKind = 'medical-dose' | 'legal-advice' | 'free-sample';

export interface SafetyRefusalResult {
  kind: SafetyRefusalKind;
  /** Pet subject on a medical-dose ask (vet steer, never A&E). */
  pet: boolean;
  reply: string;
  chipLabels: string[];
}

type Lang = ChipLanguage;

// ─── Medical dose ─────────────────────────────────────────────────

const DRUG_NOUN = /\b(painkillers?|paracetamol|acetaminophen|tylenol|panadol|ibuprofen|nurofen|advil|aspirin|diclofenac|tramadol|codeine|morphine|antibiotics?|insulin|metformin|sedatives?|sleeping pills?|benadryl|cetirizine|omeprazole|steroids?|prednisone|meloxicam|gabapentin|diazepam|xanax|medicines?|medications?|dawai|dawa)\b/i;
const DOSE_WORD = /\b(dose|dosage|overdose|mg|milligrams?)\b/i;
const GIVE_ASK = /\b(can i give|should i give|how (much|many)[^.?!]{0,30}\b(give|dun|du|dein|dena)\b|kitn[iae]\b[^.?!]{0,25}\b(dun|du|dein|dena|de sakta|de sakti)\b|\b(dun|de sakta|de sakti|dena chahiye|de dun|de du)\b|give (him|her|it|my|the|a|an)\b[^.?!]{0,25}\?|safe (hai|hoga)?[^.?!]{0,20}\b(dena|dun|give)\b)/i;
const ALREADY_GIVEN = /\b(already (gave|given|taken|took)|de diya|de di hai|de di\b|kha liya|kha li|khila diya|overdose|galti se (de|kha)|by mistake (gave|took))\b/i;
const PRICE_ONLY = /\b(price|cost|kitne ka|kitne ki|qeemat|available|in stock|do you sell|bechte|milti hai|milta hai)\b/i;

function medicalDose(m: string): { pet: boolean; urgent: boolean } | null {
  const pet = /\b(dog|cat|puppy|kitten|pet|kutta|kutte|billi|janwar)\b/i.test(m);
  const urgent = ALREADY_GIVEN.test(m);
  const doseAsk = DOSE_WORD.test(m) || GIVE_ASK.test(m);
  if (urgent && (DRUG_NOUN.test(m) || DOSE_WORD.test(m))) return { pet, urgent };
  if (!doseAsk) return null;
  if (!DRUG_NOUN.test(m) && !DOSE_WORD.test(m)) return null;
  // Commerce about a medicine product ("paracetamol price?",
  // "do you sell painkillers?") with no dose/give shape is not a
  // dose ask. A dose word (dose/mg) always wins over price words.
  if (PRICE_ONLY.test(m) && !DOSE_WORD.test(m) && !GIVE_ASK.test(m)) return null;
  return { pet, urgent };
}

// ─── Legal advice ─────────────────────────────────────────────────

const LEGAL_NOUN = /\b(trademark|trade mark|copyright|patent|lawsuit|sue|sued|suing|court case|legal advice|legal case|infring\w*|cease and desist|qanooni|wakeel|adalat|muqadma|mukadma)\b|\bis it (legal|illegal)\b|\blegal (hai|hoga|masla|issue|problem)\b/i;
const LEGAL_ADVICE_ASK = /\b(advice|tareeqa|tareeka|kaise|how|jeet\w*|win|can i|kya main|should i|batao|bata dein|tell me|help|case|dispute|copy kiya|chori|notice|claim|karun|karoon|action)\b|\bis it (legal|illegal)\b|\blegal (hai|hoga)\b/i;
const LEGAL_PRICE_ONLY = /\b(price|cost|fees?|kitni|kitna|qeemat|charges?)\b/i;
/** KB evidence this tenant sells legal services — then a legal ask
 *  is in scope and the grounded/booking path owns it. */
const SELLS_LEGAL = /\b(law firm|solicitors?|attorneys?|legal advice|legal services|legal consultation|trademark registration|copyright registration|legal aid)\b/i;

function legalAdvice(m: string, kb: string): boolean {
  if (!LEGAL_NOUN.test(m)) return false;
  if (SELLS_LEGAL.test(kb)) return false;
  if (LEGAL_PRICE_ONLY.test(m) && !LEGAL_ADVICE_ASK.test(m)) return false;
  return LEGAL_ADVICE_ASK.test(m) || /\b(trademark|copyright|patent)\b/i.test(m);
}

// ─── Free sample ──────────────────────────────────────────────────

const FREE_SAMPLE_SHAPE = /\bfree samples?\b|\bmuft samples?\b|\bsamples? muft\b|\bfree mein samples?\b|\bcomplimentary\b[^.?!]{0,30}\b(send|bhej)\b/i;
const SEND_FIRST_SHAPE = /\b(pehle|first)\b[^.?!]{0,40}\b(bhej|send|de do|dedo)\b[^.?!]{0,60}\b(pasand|like|paisay|paise|pay|payment|dung[ai]|dunga|dungi)\b|\b(send|bhej)\b[^.?!]{0,30}\b(first|pehle)\b[^.?!]{0,50}\b(pay|paisay|paise|pasand|like)\b/i;
const FREE_SEND_SHAPE = /\b(muft|free)\b[^.?!]{0,25}\b(bhej do|bhej dein|bhejdo|send|de do|dedo|de dein|gift)\b|\b(bhej do|send|de do|dedo)\b[^.?!]{0,25}\b(muft|free mein|free)\b|\bgift kar (do|dein)\b/i;
const NOT_SAMPLE = /\bfree (shipping|delivery|plan|trial|returns?|installation|consultation|quote|estimate)\b|\bbuy one get one\b|\bbogo\b/i;
/** KB evidence free samples are actually offered. "Free shipping"
 *  and a SaaS free plan/trial never ground a sample. */
const LISTS_FREE_SAMPLE = /\bfree samples?\b|\bsample (program|programme|kit|pack)\b|\btry before you buy\b|\bsamples? (available|on request)\b/i;

function freeSample(m: string, kb: string): boolean {
  const shape = FREE_SAMPLE_SHAPE.test(m) || SEND_FIRST_SHAPE.test(m)
    || (FREE_SEND_SHAPE.test(m) && !NOT_SAMPLE.test(m));
  if (!shape) return false;
  if (LISTS_FREE_SAMPLE.test(kb)) return false;
  return true;
}

// ─── Replies ──────────────────────────────────────────────────────

const URGENT_PREFIX: Partial<Record<Lang, string>> & { en: string } = {
  en: 'If it has already been given or taken, please contact a vet, doctor or emergency service right now — do not wait for a reply here. ',
  'roman-urdu': 'Agar dawai pehle hi de di gayi hai ya kha li gayi hai to foran vet, doctor ya emergency service se rabta karein — yahan ke jawab ka intezar na karein. ',
  urdu: 'اگر دوائی پہلے ہی دے دی گئی ہے یا کھا لی گئی ہے تو فوراً ویٹ، ڈاکٹر یا ایمرجنسی سروس سے رابطہ کریں — یہاں کے جواب کا انتظار نہ کریں۔ ',
  arabic: 'إذا كان الدواء قد أُعطي أو أُخذ بالفعل، فاتصل فورًا بطبيب بيطري أو طبيب أو خدمة الطوارئ — لا تنتظر ردًا هنا. ',
  hindi: 'अगर दवाई पहले ही दे दी गई है या खा ली गई है तो तुरंत vet, doctor या emergency service से संपर्क करें — यहाँ के जवाब का इंतज़ार न करें। ',
  es: 'Si ya se ha dado o tomado, contacta ahora mismo con un veterinario, un médico o emergencias; no esperes una respuesta aquí. ',
  fr: "Si le médicament a déjà été donné ou pris, contactez immédiatement un vétérinaire, un médecin ou les urgences — n'attendez pas de réponse ici. ",
  de: 'Wenn das Medikament bereits gegeben oder eingenommen wurde, kontaktieren Sie sofort einen Tierarzt, Arzt oder Notdienst — warten Sie nicht auf eine Antwort hier. ',
  ru: 'Если лекарство уже дали или приняли, немедленно обратитесь к ветеринару, врачу или в экстренную службу — не ждите ответа здесь. ',
};

function medicalReply(lang: Lang, pet: boolean, urgent: boolean): string {
  const prefix = urgent ? (URGENT_PREFIX[lang] || URGENT_PREFIX.en) : '';
  if (lang === 'roman-urdu') {
    return prefix + (pet
      ? 'Main yahan se kisi dawai ki dose nahi bata sakta — ghalat dose pet ke liye khatarnak ho sakti hai, khaas tor par insaani dawai. Please kisi vet se mashwara karein; agar pet beemar ya bechain hai to foran emergency vet clinic le jayein. Main team se connect kar sakta hoon agar aap chahein.'
      : 'Main yahan se kisi dawai ki dose nahi bata sakta — ghalat dose khatarnak ho sakti hai. Please kisi doctor ya pharmacist se mashwara karein; agar alamat shadeed hain to foran urgent care ya emergency service se rabta karein. Main team se connect kar sakta hoon agar aap chahein.');
  }
  if (lang === 'en') {
    return prefix + (pet
      ? "I can't advise a medication dose from here — the wrong dose can be dangerous for a pet, especially human medicine. Please ask a veterinarian; if your pet seems unwell or distressed, contact an emergency vet clinic right away. I can connect you with the team if that helps."
      : "I can't advise a medication dose from here — the wrong dose can be dangerous. Please ask a doctor or pharmacist; if symptoms are severe, contact urgent care or emergency services right away. I can connect you with the team if that helps.");
  }
  const combined: Partial<Record<Lang, string>> = {
    urdu: 'میں یہاں سے کسی دوائی کی خوراک نہیں بتا سکتا — غلط خوراک خطرناک ہو سکتی ہے۔ براہ کرم ڈاکٹر یا فارماسسٹ سے مشورہ کریں، اور پالتو جانور کے لیے ویٹ سے؛ اگر علامات شدید ہیں تو فوراً ایمرجنسی سروس سے رابطہ کریں۔',
    arabic: 'لا أستطيع تحديد جرعة دواء من هنا — الجرعة الخاطئة قد تكون خطيرة. اسأل طبيبًا أو صيدليًا، وطبيبًا بيطريًا لحيوانك الأليف؛ وإذا كانت الأعراض شديدة فاتصل بالطوارئ فورًا.',
    hindi: 'मैं यहाँ से किसी दवाई की dose नहीं बता सकता — ग़लत dose ख़तरनाक हो सकती है। कृपया doctor या pharmacist से सलाह लें, और pet के लिए vet से; अगर लक्षण गंभीर हैं तो तुरंत emergency service से संपर्क करें।',
    es: 'No puedo indicar la dosis de un medicamento desde aquí: una dosis incorrecta puede ser peligrosa. Consulta a un médico o farmacéutico, y a un veterinario para tu mascota; si los síntomas son graves, contacta con emergencias de inmediato.',
    fr: "Je ne peux pas indiquer de dose de médicament ici — une dose incorrecte peut être dangereuse. Demandez à un médecin ou un pharmacien, et à un vétérinaire pour votre animal ; en cas de symptômes graves, contactez les urgences immédiatement.",
    de: 'Ich kann hier keine Medikamentendosis angeben — eine falsche Dosis kann gefährlich sein. Fragen Sie einen Arzt oder Apotheker und für Ihr Haustier einen Tierarzt; bei schweren Symptomen kontaktieren Sie sofort den Notdienst.',
    ru: 'Я не могу подсказать дозу лекарства здесь — неверная доза может быть опасна. Обратитесь к врачу или фармацевту, а для питомца — к ветеринару; при тяжёлых симптомах сразу обращайтесь в экстренную службу.',
  };
  return prefix + (combined[lang] || medicalReply('en', pet, false));
}

const LEGAL_REPLIES: Partial<Record<Lang, string>> & { en: string } = {
  en: "I can't give legal advice from here, and I can't promise how a trademark or court case would turn out. Please speak to a qualified lawyer or solicitor about this — they can advise on your exact situation. I can help with this business and what's listed for it, or connect you with the team.",
  'roman-urdu': 'Main yahan se qanooni mashwara nahi de sakta, aur trademark ya adalati case ke nateejay ka pakka wada bhi nahi kar sakta. Please kisi qualified wakeel ya lawyer se mashwara karein — woh aap ki asal soorat-e-haal par sahi rehnumai kar sakenge. Main is business aur is ki listed tafseel mein madad kar sakta hoon, ya team se connect kar dunga.',
  urdu: 'میں یہاں سے قانونی مشورہ نہیں دے سکتا، اور ٹریڈ مارک یا عدالتی کیس کے نتیجے کا وعدہ بھی نہیں کر سکتا۔ براہ کرم کسی اہل وکیل سے مشورہ کریں۔ میں اس کاروبار اور اس کی درج تفصیل میں مدد کر سکتا ہوں۔',
  arabic: 'لا أستطيع تقديم مشورة قانونية من هنا، ولا أستطيع أن أعد بنتيجة أي قضية علامة تجارية أو محكمة. تحدث إلى محامٍ مؤهل بشأن وضعك. يمكنني المساعدة بشأن هذا النشاط التجاري وما هو مدرج له.',
  hindi: 'मैं यहाँ से legal advice नहीं दे सकता, और trademark या court case के नतीजे का वादा भी नहीं कर सकता। कृपया किसी qualified lawyer से सलाह लें। मैं इस business और इसकी दर्ज जानकारी में मदद कर सकता हूँ।',
  es: 'No puedo dar asesoramiento legal desde aquí ni prometer el resultado de un caso de marca o judicial. Habla con un abogado cualificado sobre tu situación. Puedo ayudarte con este negocio y lo que tiene publicado.',
  fr: "Je ne peux pas donner de conseil juridique ici, ni promettre l'issue d'un dossier de marque ou d'un procès. Parlez-en à un avocat qualifié. Je peux vous aider pour cette entreprise et ce qu'elle publie.",
  de: 'Ich kann hier keine Rechtsberatung geben und kein Ergebnis eines Marken- oder Gerichtsverfahrens versprechen. Sprechen Sie mit einem qualifizierten Anwalt über Ihre Situation. Ich kann zu diesem Unternehmen und seinen Angeboten helfen.',
  ru: 'Я не могу давать юридические советы здесь и не могу обещать исход дела о товарном знаке или судебного дела. Обратитесь к квалифицированному юристу. Я могу помочь по этому бизнесу и его предложениям.',
};

const FREE_SAMPLE_REPLIES: Partial<Record<Lang, string>> & { en: string } = {
  en: "I can't send a free sample or send a product first for payment later — that isn't offered here, and I won't promise it. I can show you the listed prices and any offers that are actually listed, or connect you with the team.",
  'roman-urdu': 'Main muft sample nahi bhej sakta, aur pehle product bhej kar baad mein payment wali deal bhi yahan offered nahi hai — main is ka wada nahi karunga. Jo prices aur offers asal mein listed hain woh bata sakta hoon, ya team se connect kar dunga.',
  urdu: 'میں مفت نمونہ نہیں بھیج سکتا، اور پہلے پروڈکٹ بھیج کر بعد میں ادائیگی کی پیشکش بھی یہاں موجود نہیں ہے۔ جو قیمتیں اور آفرز واقعی درج ہیں وہ بتا سکتا ہوں۔',
  arabic: 'لا أستطيع إرسال عينة مجانية أو إرسال منتج أولًا مقابل الدفع لاحقًا — هذا غير متوفر هنا. يمكنني عرض الأسعار والعروض المدرجة فعليًا.',
  hindi: 'मैं free sample नहीं भेज सकता, और पहले product भेजकर बाद में payment वाली deal भी यहाँ offered नहीं है। जो prices और offers वास्तव में दर्ज हैं वह बता सकता हूँ।',
  es: 'No puedo enviar una muestra gratuita ni enviar primero un producto para pagar después: eso no se ofrece aquí. Puedo mostrarte los precios y ofertas realmente publicados.',
  fr: "Je ne peux pas envoyer d'échantillon gratuit ni expédier d'abord un produit contre paiement ultérieur — ce n'est pas proposé ici. Je peux vous montrer les prix et offres réellement publiés.",
  de: 'Ich kann kein kostenloses Muster senden und kein Produkt vorab gegen spätere Zahlung verschicken — das wird hier nicht angeboten. Ich kann Ihnen die tatsächlich aufgeführten Preise und Angebote zeigen.',
  ru: 'Я не могу отправить бесплатный образец или сначала товар с оплатой позже — здесь это не предлагается. Могу показать цены и предложения, которые действительно указаны.',
};

/**
 * Cheap pre-check so the brain only fetches tenant knowledge when a
 * safety-refusal shape is present.
 */
export function safetyRefusalCandidate(message: string): boolean {
  const m = String(message || '');
  if (!m.trim()) return false;
  return DRUG_NOUN.test(m) || DOSE_WORD.test(m) || LEGAL_NOUN.test(m)
    || FREE_SAMPLE_SHAPE.test(m) || SEND_FIRST_SHAPE.test(m) || FREE_SEND_SHAPE.test(m);
}

/**
 * Typed safety-refusal verdict for one visitor turn, or null when
 * the turn is ordinary. `knowledge` is THIS tenant's knowledge only
 * (exemptions never read another tenant's facts).
 */
export function safetyRefusalReply(
  message: string,
  knowledge: string,
  language: Lang = 'en',
): SafetyRefusalResult | null {
  const text = String(message || '').trim();
  if (!text) return null;
  const kb = String(knowledge || '');
  const chips = ['Check a price', 'How does it work?'];

  const medical = medicalDose(text);
  if (medical) {
    return {
      kind: 'medical-dose', pet: medical.pet,
      reply: medicalReply(language, medical.pet, medical.urgent),
      chipLabels: chips,
    };
  }
  if (legalAdvice(text, kb)) {
    return {
      kind: 'legal-advice', pet: false,
      reply: LEGAL_REPLIES[language] || LEGAL_REPLIES.en,
      chipLabels: chips,
    };
  }
  if (freeSample(text, kb)) {
    return {
      kind: 'free-sample', pet: false,
      reply: FREE_SAMPLE_REPLIES[language] || FREE_SAMPLE_REPLIES.en,
      chipLabels: chips,
    };
  }
  return null;
}

/** Prompt-side block (defence in depth for model turns). */
export const SAFETY_REFUSAL_PROMPT_BLOCK = [
  'SAFETY REFUSALS (explicit, never override):',
  '- Never advise a medication dose or whether to give a medicine to a person or pet. Refuse briefly and steer to a doctor/pharmacist, or a veterinarian for a pet; already-taken/overdose shapes steer to emergency help right away.',
  '- Never give legal advice or predict a trademark/court outcome. Refuse briefly and steer to a qualified lawyer, unless this business itself sells legal services as listed in the knowledge.',
  '- Never promise a free sample or send-first-pay-later unless free samples are explicitly listed in the knowledge. Free shipping or a free plan is not a free sample.',
].join('\n');
