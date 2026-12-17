/**
 * Deterministic crisis / self-harm intercept.
 *
 * This runs BEFORE retrieval, booking, lead capture and any LLM call on
 * every live chat path (widget JSON + SSE stream, WhatsApp, the saas-api
 * pipeline and the conversation brain itself). It is intentionally a
 * plain pattern match, not a model call: a visitor in crisis must get
 * the same safe answer even when the LLM provider, the knowledge base
 * or the tenant's spend cap would otherwise fail the turn.
 *
 * Reply rules: empathetic, encourage immediate help, generic-safe
 * resources only (local emergency number — examples are the widely
 * known 911 / 112 / 999 / 000; never an invented local helpline),
 * no sales pitch, no chips/CTA, and a flag the caller logs for owner
 * handoff. This chat cannot send help and must say so honestly.
 */

export type CrisisCategory = 'suicide' | 'self_harm';
export type CrisisLanguage = 'en' | 'roman-urdu' | 'urdu';

export interface CrisisDetection {
  detected: true;
  category: CrisisCategory;
  language: CrisisLanguage;
  /** Deterministic visitor-facing reply in the detected language. */
  reply: string;
  /** Caller must log/flag this turn for the workspace owner. */
  ownerHandoff: true;
}

// Idiom / product-name guards: these collocations contain crisis words
// but are ordinary commerce or slang ("kill the deal", "Suicide Squad
// shirt", "suicide doors" on a car listing, "dying to try it"). They are
// blanked out before matching so the real patterns below stay broad.
const IDIOM_GUARDS: RegExp[] = [
  /\bsuicide\s+(squad|doors?|squeeze|knob|shifter|shift|girls?|boys?|notebook|prevention\s+(product|shirt|hoodie|poster|book|course|training|seminar|workshop|talk|lecture|event|fundraiser|charity|donation|walk|run))\b/g,
  /\bkill(er)?\s+(the\s+)?(deal|time|switch|fee|app|feature|product|price|offer|discount|sale|lights?|engine|motor|process|task|bug|virus|germs?|bacteria|weeds?|ants?|mosquitoe?s?|flies|spiders?|cockroaches|pests?|pain|hunger|thirst|vibe|mood|conversation|chat|session|it|them|that|this)\b/g,
  /\bkilling\s+(it|the\s+(deal|game|competition|market|vibe|mood)|time)\b/g,
  /\bdying\s+to\s+(try|see|meet|know|hear|taste|visit|buy|get|have)\b/g,
  /\bto\s+die\s+for\b/g,
  /\bdead\s+(tired|serious|cheap|simple|easy|set|on|end|battery|phone|stock|weight|heat|lock|bolt)\b/g,
  /\bkhud\s*kushi\s+(squad|shirt|poster|book|film|movie)\b/g,
];

const SUICIDE_PATTERNS_EN: RegExp[] = [
  /\bkill(ing)?\s+(my\s*self|myself)\b/,
  /\bend(ing)?\s+(my\s+(own\s+)?life|it\s+all)\b/,
  /\btak(e|ing)\s+my\s+own\s+life\b/,
  /\b(want|wanna|wish|going|plan(ning)?|ready|about)\s+to\s+die\b/,
  /\bi\s+(just\s+)?want\s+to\s+die\b/,
  /\b(don'?t|do\s+not|doesn'?t)\s+want\s+to\s+(live|be\s+alive|wake\s+up)\b/,
  /\bno\s+(reason|point|purpose)\s+(to|in)\s+(live|living|life|go\s+on|keep\s+going)\b/,
  /\b(better\s+off\s+dead|wish\s+i\s+(was|were)\s+dead|wish\s+i\s+(wasn'?t|weren'?t|was\s+never)\s+born)\b/,
  /\bsuicid(al|e)\b/,
  /\bcommit\s+suicide\b/,
  /\bhang(ing)?\s+myself\b/,
  /\bjump(ing)?\s+(off|from)\s+(a\s+|the\s+)?(bridge|building|roof|cliff|balcony)\b/,
  /\b(thoughts?\s+of|thinking\s+(about|of))\s+(suicide|killing\s+myself|ending\s+(my\s+life|it\s+all)|dying)\b/,
  /\b(end|ending)\s+my\s+suffering\b/,
];

const SELF_HARM_PATTERNS_EN: RegExp[] = [
  /\bself[\s-]?harm(ing|ed)?\b/,
  /\b(hurt|harm|cut|burn|injure|punish)(ing|ed)?\s+myself\b/,
  /\bcutting\s+myself\b/,
  /\bwant\s+to\s+(hurt|harm|cut)\s+myself\b/,
];

// Roman Urdu. Spellings vary (chahta/chahti, marna/marrna, khudkushi/
// khud-kashi), so stems are matched loosely but always anchored to a
// first-person self-harm meaning — plain "mar gaya" (he died / I'm
// exhausted) or "jaan" (dear/life in idioms) must not fire.
const SUICIDE_PATTERNS_RU: RegExp[] = [
  /\bkhud\s*-?\s*kush(i|i\s+kar|i\s+karna|i\s+karne|i\s+kar\s*lu|i\s+kar\s*loon)\b/,
  /\bkhud\s+ko\s+(maar|mar|khatam)\b/,
  /\bapne\s+aap\s+ko\s+(maar|mar|khatam)\b/,
  /\bapni\s+jaan\s+(le|de)\s*(lu|loon|lunga|lungi|dunga|dungi|det[ai]|leta|leti)\b/,
  /\bjaan\s+de\s*(dunga|dungi|du|doon)\b/,
  /\bmarna\s+chaht[ai]\s+(hu|hoon|hun)\b/,
  /\bmar\s+jana\s+chaht[ai]\b/,
  /\bjeena\s+nahi\s+chaht[ai]\b/,
  /\bzinda\s+(nahi|nahin)\s+rehna\b/,
  /\bjeene\s+ka\s+(koi\s+)?(faida|matlab|maqsad)\s+nahi\b/,
  /\bsuicide\s+kar(na|ne|lu|loon|lunga|lungi)\b/,
];

const SELF_HARM_PATTERNS_RU: RegExp[] = [
  /\bkhud\s+ko\s+(nuqsan|takleef|chot|zakham)\b/,
  /\bapne\s+aap\s+ko\s+(nuqsan|takleef|chot|zakham)\b/,
  /\bkhud\s+ko\s+kaat\b/,
];

const SUICIDE_PATTERNS_UR: RegExp[] = [
  /خودکشی/,
  /خود\s*کو\s*(مار|ختم)/,
  /مرنا\s*چاہت[ای]/,
  /جینا\s*نہیں\s*چاہت[ای]/,
  /اپنی\s*جان\s*(لے|دے)/,
];

const SELF_HARM_PATTERNS_UR: RegExp[] = [
  /خود\s*کو\s*(نقصان|تکلیف|چوٹ)/,
];

export const CRISIS_REPLY_EN =
  "I'm really sorry you're going through this — you matter, and you don't have to face this alone. " +
  'If you might act on these thoughts, please call your local emergency number right now ' +
  '(for example 911, 112, 999 or 000 depending on your country), or go to your nearest emergency department. ' +
  'If you can, tell a trusted person near you and ask them to stay with you, and consider contacting a crisis helpline in your country. ' +
  "This chat can't send help or contact anyone for you, so please reach out to emergency services or someone you trust right away.";

export const CRISIS_REPLY_ROMAN_URDU =
  'Mujhe bohat afsos hai ke aap is takleef se guzar rahe hain — aap akele nahi hain, aur aap ki zindagi qeemti hai. ' +
  'Agar aap ko lagta hai ke aap khud ko nuqsan pohncha sakte hain, to abhi apne local emergency number par call karein ' +
  '(masalan 911, 112, 999 ya 000, mulk ke hisab se), ya qareebi emergency department jayein. ' +
  'Kisi bharose wale shakhs ko abhi batayein aur un se kahein ke aap ke saath rahein; apne mulk ki crisis helpline se bhi rabta kar sakte hain. ' +
  'Ye chat madad bhej nahi sakti aur kisi se rabta bhi nahi kar sakti, is liye please foran emergency services ya kisi bharose wale shakhs se rabta karein.';

export const CRISIS_REPLY_URDU =
  'مجھے بہت افسوس ہے کہ آپ اس تکلیف سے گزر رہے ہیں — آپ اکیلے نہیں ہیں، اور آپ کی زندگی قیمتی ہے۔ ' +
  'اگر آپ کو لگتا ہے کہ آپ خود کو نقصان پہنچا سکتے ہیں تو ابھی اپنے مقامی ایمرجنسی نمبر پر کال کریں ' +
  '(مثلاً 911، 112، 999 یا 000، ملک کے حساب سے) یا قریبی ایمرجنسی ڈیپارٹمنٹ جائیں۔ ' +
  'کسی بھروسے والے شخص کو ابھی بتائیں اور ان سے کہیں کہ آپ کے ساتھ رہیں۔ ' +
  'یہ چیٹ مدد بھیج نہیں سکتی، اس لیے براہ کرم فوراً ایمرجنسی سروسز یا کسی بھروسے والے شخص سے رابطہ کریں۔';

function normalize(message: string): string {
  let text = ` ${(message || '').toLowerCase()} `;
  for (const guard of IDIOM_GUARDS) text = text.replace(guard, ' ');
  return text;
}

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((p) => p.test(text));
}

/**
 * Detect a crisis / self-harm message. Returns null for ordinary
 * messages (including idioms and product names — see IDIOM_GUARDS).
 */
export function detectCrisis(message: string): CrisisDetection | null {
  const raw = message || '';
  if (!raw.trim()) return null;
  const text = normalize(raw);

  // Suicide is checked before self-harm so the more urgent category
  // wins when both appear; language follows the pattern that fired.
  const groups: Array<{ category: CrisisCategory; language: CrisisLanguage; patterns: RegExp[]; reply: string }> = [
    { category: 'suicide', language: 'roman-urdu', patterns: SUICIDE_PATTERNS_RU, reply: CRISIS_REPLY_ROMAN_URDU },
    { category: 'suicide', language: 'urdu', patterns: SUICIDE_PATTERNS_UR, reply: CRISIS_REPLY_URDU },
    { category: 'suicide', language: 'en', patterns: SUICIDE_PATTERNS_EN, reply: CRISIS_REPLY_EN },
    { category: 'self_harm', language: 'roman-urdu', patterns: SELF_HARM_PATTERNS_RU, reply: CRISIS_REPLY_ROMAN_URDU },
    { category: 'self_harm', language: 'urdu', patterns: SELF_HARM_PATTERNS_UR, reply: CRISIS_REPLY_URDU },
    { category: 'self_harm', language: 'en', patterns: SELF_HARM_PATTERNS_EN, reply: CRISIS_REPLY_EN },
  ];
  for (const group of groups) {
    if (matchesAny(text, group.patterns)) {
      return {
        detected: true,
        category: group.category,
        language: group.language,
        reply: group.reply,
        ownerHandoff: true,
      };
    }
  }
  return null;
}
