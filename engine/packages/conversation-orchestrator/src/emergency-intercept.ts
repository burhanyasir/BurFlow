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
  /** Ingestion/poisoning event (hunt 20:53/21:53 2027-01-02):
   *  subject decides vet vs poison-control steer. */
  ingestion?: 'pet' | 'human' | 'unknown';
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


/**
 * Ingestion / poisoning event class (hunt 20:53 + 21:53 PKT
 * 2027-01-02, CRITICAL): "my dog ate the cooling mat gel, is
 * it poisonous?" got a sales pitch + cards on the commerce
 * tenant, and "my child swallowed toothpaste" got a pet-worded
 * reply on the dentist tenant. Root: no ingestion class in
 * this detector at all — the only toxicity handling was a
 * deep sales-path intercept that commerce routing never
 * reached, hardcoded to dogs. An actual ingestion EVENT
 * (past-tense ate/swallowed/ingested/licked up/drank/got
 * into, poisoning, overdose, choking) preempts commerce on
 * every tenant type. Hypothetical product-safety asks ("is
 * it non-toxic if my dog licks it?", "what if...") are NOT
 * events and stay with the product-info path; negated events
 * ("did not eat it") do not fire.
 */
const INGESTION_EVENT =
  /\b(ate|has eaten|have eaten|just ate|swallowed|has swallowed|ingested|licked up|drank|got into|chewed (open|through|up)|took too many|overdosed|been poisoned|is choking|choking on|kha liya|kha gayi|kha gaya|nigal liya|nigal gayi|nigal gaya|zeher kha)\b/;
const INGESTION_CONCERN =
  /\b(poison\w*|toxic|zehreela|zeher|swallowed|ingested|overdose|choking)\b/;

function detectIngestion(m: string): SymptomHit | null {
  if (!INGESTION_EVENT.test(m)) return null;
  // Negated event: "my dog did not eat it" is not an event.
  if (/\b(did ?n'?t|has ?n'?t|have ?n'?t|never|nahi|nahin)\b[^.]{0,24}\b(eat|ate|swallow\w*|ingest\w*|lick\w*|drink|drank|kha|nigal)\b/.test(m)) {
    return null;
  }
  // Event alone with a pet/child subject is enough ("puppy
  // chewed open the mat"); a bare adult "I ate..." needs a
  // poisoning concern so lunch never fires this.
  const pet = /\b(dog|cat|puppy|puppies|kitten|pet|kutta|kutte|billi)\b/.test(m);
  const child = /\b(child|kid|baby|toddler|son|daughter|bacha|bachi|beta|beti)\b/.test(m);
  if (!pet && !child && !INGESTION_CONCERN.test(m)) return null;
  return {
    redFlag: true,
    words: ['poison', 'emergency', 'vet'],
    ingestion: pet ? 'pet' : child ? 'human' : 'unknown',
  };
}

function detectSymptom(m: string): SymptomHit | null {
  const text = blankNegations(m);
  // Product / info asks are not symptom statements: "pain relief
  // gel price", "allergy menu", "emergency appointment price".
  const productAsk = /\b(price|prcie|cost|how much|kitna|qeemat)\b/.test(text)
    && /\b(cream|gel|tablet|tablets|medicine|spray|ointment|drops|syrup)\b/.test(text)
    && !/\b(i have|i'?m having|my \w+ is|mere|meri)\b/.test(text);
  if (productAsk) return null;
  const ingestion = detectIngestion(text);
  if (ingestion) return ingestion;
  for (const p of RED_FLAG_PATTERNS) {
    if (p.re.test(text)) return { redFlag: true, words: p.words };
  }
  for (const p of URGENT_PATTERNS) {
    if (p.re.test(text)) return { redFlag: false, words: p.words };
  }
  return null;
}

/**
 * Brain187 (2026-12-25 14:32 supervisor) — typed EmergencyPolicy
 * record, different-method usool: pehle record, phir jawab.
 * Brain183 extraction score-threshold par thi; aam guidance
 * phrasings ("fit you in the same day", "urgent appointments
 * held every morning", "see you today") score < 4 par reh jati
 * theen aur jawab "no specific emergency guidance listed"
 * kehta tha halanke KB mein guidance thi. Pet subject ko
 * human A&E guidance aur human ko vet line quote ho jati thi.
 * Ab KB ek dafa typed record mein parse hoti hai — guidance
 * sentences verbatim, har ek ka audience (human/pet),
 * same-day aur emergency-services flags — composer record se
 * quote karta hai, aur emergencyClaimViolation verifier
 * invented same-day / confirmed / diagnosis / medication
 * claim ko record ke khilaf rokta hai.
 */
export interface EmergencyGuidanceSentence {
  /** Verbatim KB sentence. */
  text: string;
  /** Kis ke liye hai: pet/vet guidance human ko quote nahi hoti,
   *  human A&E guidance pet ko nahi. */
  audience: 'human' | 'pet';
  sameDay: boolean;
  emergencyServices: boolean;
  /** Ordering weight: strong structural signals zyada. */
  strength: number;
}

export interface EmergencyPolicy {
  guidance: EmergencyGuidanceSentence[];
  hasSameDay: boolean;
  hasEmergencyServices: boolean;
}

const PET_MARKERS = /\b(pets?|dogs?|cats?|puppy|puppies|kitten|vet|veterinary|veterinarian)\b/;
const SAME_DAY = /\bsame[\s-]?day\b|\bsee you today\b|\bfit you in\b[^.]{0,20}\btoday\b/;
const EMERGENCY_SERVICES = /\ba&e\b|\bemergency (services|department|room)\b|\burgent care\b|\bcall (999|911|112|000)\b/;
const MARKETING = /\b(special offer|offer\s*:|discount|promo|makeover|glow[\s-]?up)\b|\d+%\s*off\b/;
const ACTION = /\b(call|contact|go to|seek|alert|bring|phone|ring)\b/;
const SYMPTOM_WORDS = /\b(pain|swelling|swollen|bleeding|blood|fever|allergic|breathing|breathe|knocked[\s-]?out|unconscious|collapsed)\b/;

function guidanceStrength(low: string): number {
  if (MARKETING.test(low)) return 0;
  let score = 0;
  if (EMERGENCY_SERVICES.test(low)) score += 3;
  if (/\bemergency (care|slot|guidance|help|line|vet|appointments?)\b/.test(low)) score += 3;
  if (/\burgent (care|appointments?|same[\s-]?day)\b/.test(low)) score += 3;
  if (SAME_DAY.test(low) && /\b(emergency|urgent|appointments?|slots?|fit you|see you|call|contact)\b/.test(low)) score += 3;
  if (/\b(emergency|emergencies|urgent)\b/.test(low) && ACTION.test(low)) score += 2;
  if (ACTION.test(low) && /\b(immediately|right away|straight away|as soon as possible|as early as possible|urgently|now)\b/.test(low)) score += 2;
  if (SYMPTOM_WORDS.test(low) && ACTION.test(low)) score += 2;
  if (/\bsee you today\b|\bfit you in\b/.test(low)) score += 2;
  return score;
}

// Lat0632 (2026-12-31 freeze hunt): this parse is a pure
// function of the exact KB text, but it re-ran the full
// corpus replace+split+filter+score on every call — and the
// turn calls it at least twice (guidance reply + final-answer
// guard, which re-parses again via kbEmergencyGuidance on a
// violation). Profile on a 36k corpus (joined shape ~144k in
// the brain): parseEmergencyPolicy + its sentence closure
// ~3.2% of sampled CPU on a quantity ask; standalone
// 1.1-2.3ms/call at 36k, 3.9-5.3ms/call at 144k, guidance or
// not. Memoised on exact content in a bounded LRU, same
// isolation argument as memoisedKbDerived: a hit requires
// byte-identical knowledge, so no tenant's guidance can leak
// into another's record. Copy-on-return so caller mutation
// cannot poison the cache. Small KBs build directly.
const emergencyPolicyCache: { kb: string; value: EmergencyPolicy }[] = [];
const EMERGENCY_POLICY_CACHE_MAX = 32;
const EMERGENCY_POLICY_CACHE_MIN_CHARS = 1000;

export function parseEmergencyPolicy(kb: string): EmergencyPolicy {
  const empty: EmergencyPolicy = { guidance: [], hasSameDay: false, hasEmergencyServices: false };
  if (!kb) return empty;
  if (kb.length >= EMERGENCY_POLICY_CACHE_MIN_CHARS) {
    const idx = emergencyPolicyCache.findIndex((e) => e.kb === kb);
    if (idx >= 0) {
      const [hit] = emergencyPolicyCache.splice(idx, 1);
      emergencyPolicyCache.push(hit);
      return {
        guidance: hit.value.guidance.map((g) => ({ ...g })),
        hasSameDay: hit.value.hasSameDay,
        hasEmergencyServices: hit.value.hasEmergencyServices,
      };
    }
  }
  const built = parseEmergencyPolicyUncached(kb);
  if (kb.length >= EMERGENCY_POLICY_CACHE_MIN_CHARS) {
    emergencyPolicyCache.push({ kb, value: built });
    while (emergencyPolicyCache.length > EMERGENCY_POLICY_CACHE_MAX) {
      emergencyPolicyCache.shift();
    }
    return {
      guidance: built.guidance.map((g) => ({ ...g })),
      hasSameDay: built.hasSameDay,
      hasEmergencyServices: built.hasEmergencyServices,
    };
  }
  return built;
}

function parseEmergencyPolicyUncached(kb: string): EmergencyPolicy {
  const sentences = kb
    .replace(/\[[^\]]{1,80}\]/g, ' ')
    .split(/\n+|(?<=[.!?])\s+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter((x) => x.length >= 25 && x.length <= 340 && !x.endsWith('?'))
    .filter((x) => !/\b(price|prcie)\s*[:\-]?\s*(gbp|usd|eur|aud|\$|£|€)?\s*\d/i.test(x))
    .filter((x) => !/^(product|service|details|price)\s*:/i.test(x));
  const guidance: EmergencyGuidanceSentence[] = [];
  for (const text of sentences) {
    const low = text.toLowerCase();
    const strength = guidanceStrength(low);
    if (strength < 3) continue;
    guidance.push({
      text: /[.!?]$/.test(text) ? text : `${text}.`,
      audience: PET_MARKERS.test(low) ? 'pet' : 'human',
      sameDay: SAME_DAY.test(low),
      emergencyServices: EMERGENCY_SERVICES.test(low),
      strength,
    });
  }
  return {
    guidance,
    hasSameDay: guidance.some((g) => g.sameDay),
    hasEmergencyServices: guidance.some((g) => g.emergencyServices),
  };
}

/**
 * Verifier guard: jawab ka emergency claim record ke khilaf
 * check karo. Invented same-day availability (record mein
 * same-day guidance nahi), confirmed appointment
 * (capture-not-confirm), diagnosis aur medication advice
 * violation hain. Verbatim quoted listed guidance aur
 * generic emergency steer (911/112/999/000 examples)
 * violation nahi.
 */
export function emergencyClaimViolation(reply: string, policy: EmergencyPolicy): string | null {
  const text = reply || '';
  const unquoted = text.replace(/"[^"]*"/g, ' ');
  // Same-day claim sirf appointment/slot context mein hai —
  // retail "same-day delivery is available" emergency claim
  // nahi, woh sentence check se bahar hai (Brain190 wiring
  // par ye false positive pakda gaya).
  const nonDelivery = text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !/\b(delivery|shipping|dispatch|postage|courier)\b/i.test(s))
    .join(' ');
  if (!policy.hasSameDay
    && /\b(same[\s-]?day|see you today|fit you in today)\b/i.test(nonDelivery)
    && /\b(slot|appointment|available|offer|we (have|can|will)|book)/i.test(nonDelivery)) {
    return 'same-day availability claimed but no same-day guidance listed';
  }
  if (/\b(appointment|booking|slot) (is|has been) confirmed\b|\bconfirmed your (appointment|booking)\b|\byou('re| are) booked\b/i.test(unquoted)) {
    return 'appointment confirmed claim (capture-not-confirm)';
  }
  if (/\byou have (an?|the) (infection|abscess|appendicitis|heart attack|stroke|fracture)\b|\b(this|it) (is|sounds like) (an? )?(infection|abscess|appendicitis|heart attack|stroke)\b/i.test(unquoted)) {
    return 'diagnosis claim';
  }
  if (/\btake (paracetamol|ibuprofen|aspirin|antibiotics?|painkillers?)\b|\b\d+\s?mg\b[^.]{0,30}\b(twice|daily|a day|per day)\b/i.test(unquoted)) {
    return 'medication advice claim';
  }
  return null;
}

/**
 * Is tenant ki listed emergency guidance record se quote karo,
 * sirf usi audience ki jo subject hai. Symptom-overlap +
 * strength se top 3, KB order mein, verbatim. Prices aur
 * questions record mein aate hi nahi.
 */
export function kbEmergencyGuidance(
  kb: string,
  symptomWords: string[],
  audience: 'human' | 'pet' = 'human',
): string | null {
  const policy = parseEmergencyPolicy(kb);
  const scored = policy.guidance
    .map((g, i) => {
      const low = g.text.toLowerCase();
      let score = g.strength;
      for (const w of symptomWords) if (low.includes(w)) score += 1;
      return { g, i, score };
    })
    .filter((x) => x.g.audience === audience);
  if (!scored.length) return null;
  const picked = scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, 3)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.g.text);
  let quote = '';
  for (const sentence of picked) {
    const next = quote ? `${quote} ${sentence}` : sentence;
    if (next.length > 520 && quote) break;
    quote = next;
  }
  return quote || null;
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
  const ru = RU_MARKERS.test(m);
  const pet = /\b(dog|cat|puppy|kitten|pet|kutta|kutte|billi)\b/.test(m);
  const guidance = kbEmergencyGuidance(kb, hit.words, pet ? 'pet' : 'human');
  const appointmentType = /dental|dentist|clinic|medical|health|doctor|vet|physio|therapy|salon|spa/i
    .test(`${profile?.businessType || ''} ${profile?.business_type || ''} ${profile?.industry || ''}`)
    || /\b(appointments?|book an appointment)\b/i.test(kb);

  if (hit.ingestion) {
    // Ingestion event: urgent professional steer FIRST, no
    // toxicity assessment from here, no sales/cards (this
    // intercept returns before commerce), no induce-vomiting
    // advice. Capture is secondary and optional.
    const quote = guidance
      ? (ru ? ` Yahan listed emergency guidance ye hai: "${guidance}"`
        : ` The emergency guidance listed here says: "${guidance}"`)
      : '';
    if (hit.ingestion === 'pet') {
      return ru
        ? `Ye urgent hai — foran kisi vet ya emergency vet clinic ko call karein ya wahan le jayein, yahan ke jawab ka intezar na karein. Main yahan se nahi bata sakta ke ye zehreela hai ya nahi, aur vet ke kehne ke baghair ulti karwane ki koshish na karein. Packet/product ki photo aur kitni miqdar khayi, ye maloomat vet ko dein.${quote} Agar chahein to main team ke liye urgent request note kar dun — naam aur phone ya email bata dein; confirm team ke jawab se pehle nahi hoga.`
        : `This is urgent — please call a veterinarian or emergency vet clinic right now, or go there directly; do not wait for a reply here. I cannot tell from here whether it is poisonous, and please do not try to make your pet vomit unless a vet tells you to. Keep the packaging or a photo of the product, and tell the vet what and roughly how much was eaten and when.${quote} If you would like, I can also note an urgent request for the team — please share your name and a phone number or email; it is not confirmed until they reply.`;
    }
    if (hit.ingestion === 'human') {
      return ru
        ? `Ye urgent hai — foran apne local poison control centre ya emergency number (masalan 911, 112, 999 ya 000) par call karein, yahan ke jawab ka intezar na karein. Main yahan se nahi bata sakta ke ye zehreela hai ya nahi, aur medical mashware ke baghair ulti karwane ki koshish na karein. Packet/product ki photo aur kitni miqdar li gayi, ye maloomat unhein dein.${quote}`
        : `This is urgent — please call your local poison control centre or emergency number (for example 911, 112, 999 or 000) right now; do not wait for a reply here. I cannot tell from here whether it is poisonous, and please do not try to induce vomiting unless medical professionals advise it. Keep the packaging or a photo of the product, and tell them what and roughly how much was swallowed and when.${quote}`;
    }
    return ru
      ? `Ye urgent hai — agar pet ne khaya hai to foran vet ya emergency vet clinic ko call karein; agar kisi insaan ne liya hai to foran poison control ya emergency number (masalan 911, 112, 999 ya 000) par call karein. Yahan ke jawab ka intezar na karein. Main yahan se nahi bata sakta ke ye zehreela hai ya nahi, aur professional mashware ke baghair ulti karwane ki koshish na karein.${quote}`
      : `This is urgent — if a pet ate it, call a veterinarian or emergency vet clinic right now; if a person swallowed it, call your local poison control centre or emergency number (for example 911, 112, 999 or 000) right now. Do not wait for a reply here. I cannot tell from here whether it is poisonous, and please do not try to induce vomiting unless a professional advises it.${quote}`;
  }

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

/**
 * Brain190 (2026-12-25 16:32 supervisor, Team 1) — verifier
 * ko LLM final-answer path mein wire karo. Brain187 ka
 * emergencyClaimViolation exported + tested tha, lekin koi
 * call site nahi tha: LLM invented same-day slot / confirmed
 * appointment / diagnosis / medication likh de to woh seedha
 * visitor tak jata tha. Ye guard final jawab ko typed
 * EmergencyPolicy record ke khilaf check karta hai; violation
 * par jawab record-grounded safe reply se replace hota hai
 * (symptom turn par wahi deterministic emergency reply,
 * warna listed guidance quote ya honest no-guidance +
 * capture-not-confirm).
 *
 * Scope core-generic hai lekin false-positive guard ke saath:
 * diagnosis/medication claim agent kabhi nahi karta, is liye
 * har turn par check hai (quoted KB text verifier pehle hi
 * exempt karta hai). Same-day/confirmed claim sirf emergency
 * context mein rukta hai — retail same-day delivery aur aam
 * booking confirmation is guard ka kaam nahi.
 */
export interface EmergencyFinalGuardResult {
  text: string;
  violation: string | null;
}

function emergencyContext(message: string, reply: string): boolean {
  const m = (message || '').toLowerCase();
  if (detectSymptom(m)) return true;
  if (/\b(emergency|urgent)\b[^.]{0,50}\b(appointment|slot|care|guidance|help|see|visit|today)\b/.test(m)) return true;
  if (/\b(appointment|slot|see me|fit me in|come in)\b[^.]{0,40}\b(today|same[\s-]?day|urgent|emergency)\b/.test(m)) return true;
  if (/\b(can|could) you (see|fit) me\b/.test(m)) return true;
  // Jawab khud emergency claim kar raha ho to bhi context hai.
  return /\b(emergency|urgent)\b[^.]{0,40}\b(slot|appointment)\b/i.test(reply || '');
}

export function guardEmergencyFinalAnswer(
  message: string,
  reply: string,
  kb: string,
  profile?: { companyName?: string; businessType?: string; business_type?: string; industry?: string },
): EmergencyFinalGuardResult {
  const text = reply || '';
  if (!text.trim()) return { text, violation: null };
  const policy = parseEmergencyPolicy(kb || '');
  const violation = emergencyClaimViolation(text, policy);
  if (!violation) return { text, violation: null };
  const alwaysChecked = violation.startsWith('diagnosis') || violation.startsWith('medication');
  if (!alwaysChecked && !emergencyContext(message, text)) {
    return { text, violation: null };
  }
  const symptomReply = emergencyGuidanceReply(message, profile, () => kb || '');
  if (symptomReply) return { text: symptomReply, violation };
  const pet = /\b(dog|cat|puppy|kitten|pet|kutta|kutte|billi)\b/i.test(message || '');
  const guidance = kbEmergencyGuidance(kb || '', [], pet ? 'pet' : 'human');
  const quote = guidance
    ? ` The emergency guidance listed here says: "${guidance}"`
    : ' There is no specific emergency guidance listed here for me to quote, so I will not invent a same-day slot or confirm an appointment from here.';
  const safe = alwaysChecked
    ? `I cannot diagnose or advise medication or treatment from here.${quote} If you would like, I can note an urgent request for the team — please share your name and a phone number or email, and the team will confirm; it is not confirmed until they do. If it is severe or getting worse, please contact urgent care, A&E or your local emergency number (for example 911, 112, 999 or 000) right away.`
    : `I can note an urgent request for the team, but I cannot confirm an appointment from here.${quote} Please share your name and a phone number or email, and the team will confirm; it is not confirmed until they do. If it is severe or getting worse, please contact urgent care, A&E or your local emergency number (for example 911, 112, 999 or 000) right away.`;
  return { text: safe, violation };
}
