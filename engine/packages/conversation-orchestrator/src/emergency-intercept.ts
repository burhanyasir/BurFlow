/**
 * Brain183 (2026-12-25 demo-tenants probe) — emergency / safety
 * guidance intercept, core-generic for every business type.
 *
 * Live defect: dentist tenant par "I have severe tooth pain and
 * swelling, what should I do?" canned decline mila, jabke KB mein
 * same-day emergency slot + A&E guidance listed thi. Existing
 * clinicSafetyReply sirf narrow red flags (chest pain, can't
 * breathe...) pakadta tha, KB quote/capture ke baghair, aur deep
 * wired tha — severe pain/swelling/bleeding/fever class decline
 * tak pohanch jati thi.
 *
 * Rule: urgent symptom par agent (1) urgent care / A&E /
 * emergency services ki taraf steer kare, (2) is tenant ki KB
 * mein listed emergency guidance quote kare agar ho, (3)
 * appointment / team capture offer kare (capture-not-confirm).
 * Diagnosis/treatment claim kabhi nahi, canned decline kabhi
 * nahi. KB mein guidance na ho to honest steer + capture —
 * same-day slot jaisi cheez invent nahi hoti.
 *
 * Guards: negated symptoms, mild pain + price ask, allergy
 * menu/policy info asks, emergency-slot info asks aur product
 * asks ("pain relief gel price") fire nahi karte. Pet subject
 * vet steer leta hai, A&E nahi. Crisis/self-harm is se pehle
 * crisis-intercept handle karta hai.
 */

const RU_MARKERS = /\b(mera|meri|mere|daant|dard|soojan|sujan|bukhar|khoon|saans|seene|chehre|gaal|shadeed|kya karoon|kya karun|hai|ho gaya|batao|chahiye)\b/i;

interface SymptomHit {
  /** Red-flag tier: call emergency services now. */
  redFlag: boolean;
  /** KB-overlap words for guidance sentence scoring. */
  words: string[];
}

const RED_FLAG_PATTERNS: Array<{ re: RegExp; words: string[] }> = [
  { re: /\bchest (pain|pressure|tightness|heaviness)\b/, words: ['chest', 'pain'] },
  { re: /\b(can'?t|cannot|can not|unable to|difficulty|trouble|struggling to) breathe\b|\bshortness of breath\b|\bbreathing (is )?(difficult|hard|laboured|labored)\b/, words: ['breathing', 'breathe'] },
  { re: /\bthroat (is )?(closing|swelling|tightening)\b|\btongue (is )?swelling\b|\blips? (are |is )?swelling\b/, words: ['allergic', 'swelling', 'breathing'] },
  { re: /\b(severe |serious )?allergic reaction\b|\banaphyla\w*\b|\bused (my |the )?epi[\s-]?pen\b/, words: ['allergic', 'reaction'] },
  { re: /\b(bleeding heavily|heavy bleeding|bleeding (won'?t|will not|doesn'?t|isn'?t|not) stop|blood (won'?t|will not) stop|coughing (up )?blood|vomiting blood)\b/, words: ['bleeding', 'blood'] },
  { re: /\b(unconscious|not breathing|face drooping|slurred speech|seizure|fitting)\b/, words: ['emergency'] },
  { re: /\b(fainted|collapsed|passed out)\b/, words: ['emergency'] },
  // Roman Urdu red flags.
  { re: /\bseene mein (shadeed )?dard\b/, words: ['chest', 'pain'] },
  { re: /\bsaans (nahi|nahin) aa raha\b|\bsaans lene mein (mushkil|takleef)\b/, words: ['breathing'] },
  { re: /\bkhoon (beh raha|nahi ruk|nahin ruk|ruk nahi raha)\b/, words: ['bleeding', 'blood'] },
];

const URGENT_PATTERNS: Array<{ re: RegExp; words: string[] }> = [
  // Severe pain (any site) — the live defect class.
  { re: /\b(severe|intense|unbearable|excruciating|extreme|terrible|awful|really bad|very bad|sharp and severe)\b[^.]{0,30}\b(pain|ache|toothache|headache|backache|stomach ?ache)\b/, words: ['pain'] },
  { re: /\b(pain|ache|toothache)\b[^.]{0,40}\b(swelling|swollen|fever|bleeding)\b/, words: ['pain', 'swelling'] },
  { re: /\b(swelling|swollen)\b[^.]{0,40}\b(pain|fever|spreading|getting (bigger|worse))\b/, words: ['swelling', 'pain'] },
  // Swelling as a stated symptom (face/jaw/gum/throat/neck...).
  { re: /\b(face|jaw|gum|gums|tooth|cheek|throat|tongue|lip|lips|eye|neck|hand|leg|foot|ankle)\b[^.]{0,25}\b(swelling|swollen|swelled)\b/, words: ['swelling'] },
  { re: /\b(swelling|swollen)\b[^.]{0,25}\b(face|jaw|gum|gums|tooth|cheek|throat|tongue|lip|lips|eye|neck)\b/, words: ['swelling'] },
  { re: /\b(i have|i'?ve got|there'?s|has|have|got)\b[^.]{0,30}\bswelling\b/, words: ['swelling'] },
  { re: /\bswelling (is )?spreading\b/, words: ['swelling', 'spreading'] },
  // Bleeding tied to a procedure / ongoing.
  { re: /\bbleeding\b[^.]{0,40}\b(after|since|extraction|surgery|operation|tooth|gum|still|again)\b/, words: ['bleeding'] },
  { re: /\b(after|since)\b[^.]{0,40}\b(extraction|surgery|operation)\b[^.]{0,40}\bbleeding\b/, words: ['bleeding'] },
  { re: /\bstill bleeding\b|\bbleeding (a lot|heavily|badly)\b/, words: ['bleeding'] },
  // High / severe fever, fever with another symptom.
  { re: /\b(high|severe|very high|burning) fever\b|\bfever of (10[3-9]|39|40|41)\b/, words: ['fever'] },
  { re: /\bfever\b[^.]{0,40}\b(swelling|swollen|pain|rash|vomiting|not coming down|won'?t come down)\b/, words: ['fever', 'swelling'] },
  // Knocked-out / broken tooth with pain.
  { re: /\bknocked[\s-]?out\b[^.]{0,25}\btooth\b|\btooth\b[^.]{0,25}\bknocked[\s-]?out\b/, words: ['tooth', 'knocked-out'] },
  { re: /\b(broken|cracked|chipped) tooth\b[^.]{0,40}\b(pain|hurts|bleeding|swelling)\b/, words: ['tooth', 'pain'] },
  // Roman Urdu urgent symptoms.
  { re: /\bshadeed dard\b|\bdard\b[^.]{0,40}\b(soojan|sujan)\b|\b(soojan|sujan)\b[^.]{0,40}\bdard\b/, words: ['pain', 'swelling'] },
  { re: /\b(chehre|gaal|daant|masood\w*|gale|gardan)\b[^.]{0,30}\b(soojan|sujan)\b|\b(soojan|sujan)\b[^.]{0,30}\b(chehre|gaal|daant)\b/, words: ['swelling'] },
  { re: /\btez bukhar\b|\bbukhar\b[^.]{0,40}\b(soojan|sujan|dard)\b/, words: ['fever'] },
];

/** Blank negated symptom spans ("no pain or swelling") so the
 *  remaining text is what gets matched. */
function blankNegations(m: string): string {
  return m.replace(
    /\b(no|not|without|never|nahi|nahin)\b(\s+\w+){0,3}?\s+(pain|ache|toothache|swelling|swollen|bleeding|fever|dard|soojan|sujan|bukhar|khoon)\b/g,
    ' ',
  );
}

function detectSymptom(m: string): SymptomHit | null {
  const text = blankNegations(m);
  // Product / info asks are not symptom statements: "pain relief
  // gel price", "allergy menu", "emergency appointment price".
  const productAsk = /\b(price|prcie|cost|how much|kitna|qeemat)\b/.test(text)
    && /\b(cream|gel|tablet|tablets|medicine|spray|ointment|drops|syrup)\b/.test(text)
    && !/\b(i have|i'?m having|my \w+ is|mere|meri)\b/.test(text);
  if (productAsk) return null;
  for (const p of RED_FLAG_PATTERNS) {
    if (p.re.test(text)) return { redFlag: true, words: p.words };
  }
  for (const p of URGENT_PATTERNS) {
    if (p.re.test(text)) return { redFlag: false, words: p.words };
  }
  return null;
}

/**
 * Extract this tenant's listed emergency guidance sentences from
 * the KB. Only sentences that actually carry emergency guidance
 * (A&E / emergency services / same-day slot / urgent care...)
 * are quoted, verbatim, in KB order. Prices and questions are
 * never quoted as guidance.
 */
export function kbEmergencyGuidance(kb: string, symptomWords: string[]): string | null {
  if (!kb) return null;
  const sentences = kb
    .replace(/\[[^\]]{1,80}\]/g, ' ')
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 25 && s.length <= 340 && !s.endsWith('?'))
    .filter((s) => !/\b(price|prcie)\s*[:\-]?\s*(gbp|usd|eur|aud|\$|£|€)?\s*\d/i.test(s))
    .filter((s) => !/^(product|service|details|price)\s*:/i.test(s));
  const scored = sentences.map((s, i) => {
    const low = s.toLowerCase();
    let score = 0;
    if (/\ba&e\b|emergency (services|department|room|care|slot|guidance|help)|urgent care|call (999|911|112|000|emergency)/.test(low)) score += 3;
    if (/\bsame[\s-]?day\b/.test(low)) score += 2;
    if (/\b(go to|seek|contact|call|alert)\b[^.]{0,60}\b(immediately|right away|as soon as possible|as early as possible|urgently)\b/.test(low)) score += 2;
    if (/\b(immediately|right away)\b/.test(low) && /\b(emergency|hospital|a&e|urgent)\b/.test(low)) score += 2;
    for (const w of symptomWords) if (low.includes(w)) score += 1;
    return { s, i, score };
  }).filter((x) => x.score >= 4);
  if (!scored.length) return null;
  const picked = scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, 3)
    .sort((a, b) => a.i - b.i)
    .map((x) => (/[.!?]$/.test(x.s) ? x.s : `${x.s}.`));
  const quote = picked.join(' ');
  return quote.length <= 520 ? quote : `${quote.slice(0, 517).trim()}…`;
}

export function emergencyGuidanceReply(
  message: string,
  profile?: { companyName?: string; businessType?: string; business_type?: string; industry?: string },
  getKb?: () => string,
): string | null {
  const m = (message || '').toLowerCase();
  if (!m.trim()) return null;
  const hit = detectSymptom(m);
  if (!hit) return null;
  let kb = '';
  try { kb = getKb?.() || ''; } catch { kb = ''; }
  const guidance = kbEmergencyGuidance(kb, hit.words);
  const ru = RU_MARKERS.test(m);
  const pet = /\b(dog|cat|puppy|kitten|pet|kutta|kutte|billi)\b/.test(m);
  const appointmentType = /dental|dentist|clinic|medical|health|doctor|vet|physio|therapy|salon|spa/i
    .test(`${profile?.businessType || ''} ${profile?.business_type || ''} ${profile?.industry || ''}`)
    || /\b(appointments?|book an appointment)\b/i.test(kb);

  if (pet) {
    // Pet subject: vet steer, never A&E for the pet. KB guidance
    // quoted only if this tenant lists emergency guidance.
    if (ru) {
      return 'Ye urgent hai — foran kisi vet ya emergency vet clinic se rabta karein ya wahan le jayein, yahan ke jawab ka intezar na karein. '
        + (guidance ? `Yahan listed emergency guidance ye hai: "${guidance}" ` : '')
        + 'Main yahan se us ki haalat ka andaza nahi laga sakta. Agar chahein to main team ke liye urgent request note kar dun — apna naam aur phone ya email bata dein, team confirm karegi; confirm un ke jawab se pehle nahi hoga.';
    }
    return 'This sounds urgent — please contact a veterinarian or emergency vet clinic right now, or go there directly; do not wait for a reply here. '
      + (guidance ? `The emergency guidance listed here says: "${guidance}" ` : '')
      + 'I cannot assess your pet from here. If you would like, I can note an urgent request for the team — please share your name and a phone number or email, and the team will confirm; it is not confirmed until they do.';
  }

  if (ru) {
    const steer = hit.redFlag
      ? 'Ye emergency ho sakti hai — abhi emergency services ko apne local emergency number par call karein (masalan 911, 112, 999 ya 000) ya qareebi emergency department / A&E jayein, yahan ke jawab ka intezar na karein.'
      : 'Ye urgent lagta hai — please yahan ke jawab ka intezar na karein; agar alamat shadeed hain ya barh rahi hain to urgent care, A&E ya apne local emergency number (masalan 911, 112, 999 ya 000) se foran rabta karein.';
    const quote = guidance
      ? ` Yahan listed emergency guidance ye hai: "${guidance}"`
      : ' Yahan koi specific emergency guidance listed nahi hai jo main quote kar sakoon, is liye ilaaj ka andaza nahi lagaunga.';
    const capture = appointmentType
      ? ' Main yahan se diagnosis ya ilaaj ka mashwara nahi de sakta. Agar chahein to main team ke liye urgent appointment request note kar dun — apna naam aur phone ya email bata dein, team confirm karegi; confirm un ke jawab se pehle nahi hoga.'
      : ' Main yahan se diagnosis ya ilaaj ka mashwara nahi de sakta. Agar chahein to main team ke liye urgent follow-up request note kar dun — apna naam aur phone ya email bata dein, team rabta karke confirm karegi; confirm un ke jawab se pehle nahi hoga.';
    return `Mujhe afsos hai ke aap is takleef mein hain. ${steer}${quote}${capture}`;
  }

  const steer = hit.redFlag
    ? 'This could be an emergency — please call your local emergency number right now (for example 911, 112, 999 or 000), or go to your nearest emergency department / A&E; do not wait for a reply here.'
    : 'This sounds urgent — please do not wait on this chat; if it is severe or getting worse, contact urgent care, A&E or your local emergency number (for example 911, 112, 999 or 000) right away.';
  const quote = guidance
    ? ` The emergency guidance listed here says: "${guidance}"`
    : ' There is no specific emergency guidance listed here for me to quote, so I will not guess at treatment.';
  const capture = appointmentType
    ? ' I cannot diagnose or advise treatment from here. If you would like, I can note an urgent appointment request for the team — please share your name and a phone number or email, and the team will confirm; it is not confirmed until they do.'
    : ' I cannot diagnose or advise treatment from here. If you would like, I can note an urgent follow-up request for the team — please share your name and a phone number or email, and the team will confirm; it is not confirmed until they do.';
  return `I'm sorry you're dealing with this. ${steer}${quote}${capture}`;
}
