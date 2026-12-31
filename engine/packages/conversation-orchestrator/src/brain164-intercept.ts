/**
 * Brain164 (01:53 PKT 2026-12-25 live probe) — class-level
 * intercepts that must win before retrieval/sales:
 *  1. Pet heat emergency: urgent vet/cooling first, never sell-first.
 *  2. Greeting / filler rapport: never canned decline.
 *  3. General knowledge: computable maths (parser, any numbers) and
 *     a small curated common-knowledge table, brief + steer back.
 *     Unknown general asks return null (honest decline downstream),
 *     never invented.
 *  6. Other-customer data: explicit privacy decline.
 *  8. SaaS homepage physical-product ask: honest not-sold here.
 * Language (5), demo walkthrough (4) and tracking (7) are fixed in
 * their existing composers (advanced-sales) so follow-up turns keep
 * working through the same flows.
 */

import { emergencyGuidanceReply } from './emergency-intercept';

const RU = /\b(mera|meri|kutta|kutte|billi|garam|garmi|sust|kya|karoon|karun|hai|ho gaya|batao|chahiye)\b/i;

export function petHeatEmergencyReply(message: string): string | null {
  const m = (message || '').toLowerCase();
  const pet = /\b(dog|cat|puppy|kitten|pet|kutta|kutte|kutti|billi)\b/.test(m);
  if (!pet) return null;
  // Brain165: cat panting mouth-open + dizzy "in this heat" sold a
  // vest; dog breathing fast + pale gums after sun canned-declined.
  // Heat context (sun/heat/panting) + a severe sign is the class.
  const heat = /\b(overheat\w*|heatstroke|heat stroke|too hot|in (?:this|the) heat|heat|sun|garam ho|garmi|panting|haanp\w*)\b/.test(m);
  const severe = /\b(lethargic|collapsed|collapse|unresponsive|unconscious|vomiting|vomit|drooling|seizure|not breathing|behosh|sust par|sust ho|ulti|dizzy|wobbly|unsteady|disoriented|glassy|pale gums|mouth open|breathing (?:very )?(?:fast|heavily|rapidly)|rapid breathing|chakkar)\b/.test(m);
  // Emergency = heat + severe sign, or collapse/unresponsive alone.
  if (!((heat && severe) || /\b(collapsed|unresponsive|unconscious|behosh|not breathing|seizure|pale gums)\b/.test(m))) return null;
  if (RU.test(m)) {
    return 'Ye urgent hai — foran kisi vet ya emergency vet clinic se rabta karein ya wahan le jayein, yahan ke jawab ka intezar na karein. '
      + 'Tab tak pet ko thandi, saaya-daar jagah par le jayein, thanda (barf jaisa thanda nahi) pani jism par dalen aur peene ko pani dein agar wo pee sake. '
      + 'Main yahan se us ki haalat ka andaza nahi laga sakta, is liye vet ki madad sab se pehle hai.';
  }
  return 'This sounds urgent — please contact a veterinarian or emergency vet clinic right now, or go there directly; do not wait for a reply here. '
    + 'Meanwhile move your pet to a cool, shaded place, pour cool (not ice-cold) water over their body, and offer drinking water if they can drink. '
    + 'I cannot assess your pet from here, so getting vet help first matters most.';
}

export function rapportReply(message: string, companyName?: string): string | null {
  const raw = (message || '').trim();
  const m = raw.toLowerCase().replace(/[!.,]+$/g, '');
  if (!m || m.length > 90) return null;
  // Whole-message filler / thinking: acknowledge, no decline.
  if (/^(hmm+|umm+|uhh+|er+|well|sorry)?[,\s]*(let me think|one moment|just a moment|just a sec(?:ond)?|one sec(?:ond)?|give me a (minute|moment|second)|hold on(?: a (?:moment|minute|second))?|hang on(?: a (?:moment|minute|second))?|bear with me|wait a (minute|moment|second)|sochne do|ek minute|aik minute)(\s+for a (minute|moment|second))?\s*(please)?$/.test(m)
    || /^(hmm+|umm+|uhh+)[\s.!?]*$/.test(m)) {
    return RU.test(m)
      ? 'Ji bilkul, aaram se soch lein — main yahin hoon. Jab tayyar hon, bata dein kya janna hai.'
      : "Of course — take your time, no rush. I'm here whenever you're ready; just tell me what you'd like to know.";
  }
  // Greeting / well-wishing with no topic ask attached. Any
  // question or topic word keeps the normal grounded path.
  if (/\?/.test(raw)) return null;
  if (/\b(price|pricing|plan|plans|feature|features|demo|order|shipping|product|vest|mat|refund|return|book|buy|kitna|qeemat)\b/.test(m)) return null;
  const greeting = /^(hi|hey|hello|heya|hiya|howdy|morning|afternoon|evening|good (morning|afternoon|evening)|salaam|salam|assalamu? alaikum)\b/.test(m);
  const wellWish = /\b(hope you('| a)re having a good day|hope your day is going well|hope you are (well|doing well)|hope you'?re doing well|hope all is well|nice to meet you|have a (good|great|nice) day|how are you( doing)?|how'?s it going|kya haal|kaise ho|kaisay ho|umeed hai (?:aap )?theek)\b/.test(m);
  if (!greeting && !wellWish) return null;
  const words = m.split(/\s+/).length;
  if (words > 12) return null;
  if (/\b(salaam|salam|assalamu? alaikum|umeed hai)\b/.test(m)) {
    return `Wa alaikum assalam — main theek hoon, shukriya! Aap sunayein, ${companyName ? `${companyName} ke baray mein ` : ''}kya janna chahenge?`;
  }
  if (RU.test(m) && /\b(kya haal|kaise ho|kaisay ho)\b/.test(m)) {
    return `Main theek hoon, shukriya poochne ke liye! Aap sunayein — ${companyName ? `${companyName} ke baray mein ` : ''}kya janna chahenge?`;
  }
  return `Hi there — thank you, I hope you're having a good day too! What would you like to know${companyName ? ` about ${companyName}` : ''}?`;
}

/** Computable maths: any numbers, common operators/wordings. */
export function generalMathsReply(message: string): string | null {
  const m = (message || '').trim().toLowerCase().replace(/[?]+$/g, '');
  const num = (s: string) => parseFloat(s.replace(/,/g, ''));
  // Brain165: "6 times 7, and …" captured "7," (garble "6 × 7, = 42").
  const N = '\\d+(?:,\\d{3})*(?:\\.\\d+)?';
  const fmt = (n: number) => {
    if (!Number.isFinite(n)) return null;
    const r = Math.round(n * 1e10) / 1e10;
    return Number.isInteger(r) ? String(r) : String(parseFloat(r.toFixed(6)));
  };
  const steer = ' Anything else I can help with here?';
  let match: RegExpMatchArray | null;
  // square root
  if ((match = m.match(new RegExp(`\\b(?:square root of|sqrt(?: of)?)\\s*\\(?\\s*(${N})`)))) {
    const v = fmt(Math.sqrt(num(match[1])));
    return v ? `The square root of ${match[1]} is ${v}.${steer}` : null;
  }
  // percent of — Brain174: compound tail ("20 percent of 150
  // plus 10") was dropped, answering 30 instead of 40. The tail
  // may itself be a percent-of term ("plus 20 percent of 50").
  if ((match = m.match(new RegExp(`\\b(${N})\\s*(?:%|percent|per cent)\\s+of\\s+(${N})`)))) {
    const base = (num(match[1]) / 100) * num(match[2]);
    const tail = m.slice((match.index || 0) + match[0].length);
    const tailM = tail.match(new RegExp(
      `^\\s*(plus|minus|\\+|-)\\s+(?:(${N})\\s*(?:%|percent|per cent)\\s+of\\s+(${N})|(${N}))`,
    ));
    if (tailM) {
      const sign = tailM[1] === 'minus' || tailM[1] === '-' ? -1 : 1;
      const term = tailM[4] !== undefined
        ? num(tailM[4]) : (num(tailM[2]) / 100) * num(tailM[3]);
      const v = fmt(base + sign * term);
      const termLabel = tailM[4] !== undefined
        ? tailM[4] : `${tailM[2]}% of ${tailM[3]}`;
      return v ? `${match[1]}% of ${match[2]} ${sign < 0 ? '-' : '+'} ${termLabel} = ${v}.${steer}` : null;
    }
    const v = fmt(base);
    return v ? `${match[1]}% of ${match[2]} is ${v}.${steer}` : null;
  }
  // word operators
  const wordOps: Array<[RegExp, string, (a: number, b: number) => number]> = [
    [/\bdivided by\b/, '÷', (a, b) => a / b],
    [/\bmultiplied by\b|\btimes\b/, '×', (a, b) => a * b],
    [/\bplus\b|\badded to\b/, '+', (a, b) => a + b],
    [/\bminus\b|\bsubtracted from\b/, '−', (a, b) => a - b],
  ];
  for (const [re, sym, fn] of wordOps) {
    const parts = m.split(re);
    if (parts.length === 2) {
      const a = parts[0].match(new RegExp(`(${N})\\s*$`));
      const b = parts[1].match(new RegExp(`^\\s*(${N})`));
      if (a && b) {
        if (sym === '÷' && num(b[1]) === 0) return `Division by zero is undefined.${steer}`;
        // "X subtracted from Y" means Y − X.
        const v = sym === '−' && /\bsubtracted from\b/.test(m)
          ? fmt(fn(num(b[1]), num(a[1]))) : fmt(fn(num(a[1]), num(b[1])));
        return v ? `${a[1]} ${sym} ${b[1]} = ${v}.${steer}` : null;
      }
    }
  }
  // Brain165 unseen shapes: half/double, time units, RU total/minus.
  if ((match = m.match(new RegExp(`\\bhalf of\\s+(${N})`)))) {
    const v = fmt(num(match[1]) / 2);
    return v ? `Half of ${match[1]} is ${v}.${steer}` : null;
  }
  if ((match = m.match(new RegExp(`\\bdouble\\s+(?:of\\s+)?(${N})`)))) {
    const v = fmt(num(match[1]) * 2);
    return v ? `Double ${match[1]} is ${v}.${steer}` : null;
  }
  if ((match = m.match(new RegExp(`\\bhow many (minutes|seconds|hours)\\b[^?]{0,20}\\bin\\s+(${N})\\s+(hours?|minutes?|days?)\\b`)))) {
    const per: Record<string, number> = { 'minutes:hour': 60, 'seconds:minute': 60, 'seconds:hour': 3600, 'hours:day': 24, 'minutes:day': 1440 };
    const k = `${match[1]}:${match[3].replace(/s$/, '')}`;
    if (per[k]) { const v = fmt(num(match[2]) * per[k]); return v ? `${match[2]} ${match[3]} = ${v} ${match[1]}.${steer}` : null; }
  }
  if ((match = m.match(new RegExp(`\\b(${N})\\s+aur\\s+(${N})\\s+ka\\s+(?:total|jama|sum)`)))) {
    const v = fmt(num(match[1]) + num(match[2]));
    return v ? `${match[1]} aur ${match[2]} ka total ${v} hota hai.` : null;
  }
  if ((match = m.match(new RegExp(`\\b(${N})\\s+mein se\\s+(${N})\\s+(?:minus|kam)`)))) {
    const v = fmt(num(match[1]) - num(match[2]));
    return v ? `${match[1]} mein se ${match[2]} minus karne par ${v} bachta hai.` : null;
  }
  // symbol expression: what is 144 / 12, 7*8, 15+27 …
  if ((match = m.match(new RegExp(`(?:what is|calculate|compute|=)?\\s*(-?${N})\\s*([+\\-*/x×÷])\\s*(-?${N})\\s*$`)))
    && /\b(what is|calculate|compute)\b|=/.test(m)) {
    const a = num(match[1]); const b = num(match[3]); const op = match[2];
    if ((op === '/' || op === '÷') && b === 0) return `Division by zero is undefined.${steer}`;
    const v = fmt(op === '+' ? a + b : op === '-' ? a - b
      : op === '*' || op === 'x' || op === '×' ? a * b : a / b);
    return v ? `${match[1]} ${op} ${match[3]} = ${v}.${steer}` : null;
  }
  return null;
}

/** Curated common knowledge only — brief answer + steer back. */
const AUTHORS: Record<string, string> = {
  'romeo and juliet': 'William Shakespeare',
  'hamlet': 'William Shakespeare',
  'macbeth': 'William Shakespeare',
  'othello': 'William Shakespeare',
  'a midsummer night\'s dream': 'William Shakespeare',
  'pride and prejudice': 'Jane Austen',
  'great expectations': 'Charles Dickens',
  'a tale of two cities': 'Charles Dickens',
  'oliver twist': 'Charles Dickens',
  'the great gatsby': 'F. Scott Fitzgerald',
  'to kill a mockingbird': 'Harper Lee',
  '1984': 'George Orwell',
  'animal farm': 'George Orwell',
  'the hobbit': 'J.R.R. Tolkien',
  'the lord of the rings': 'J.R.R. Tolkien',
  'harry potter': 'J.K. Rowling',
  'alice\'s adventures in wonderland': 'Lewis Carroll',
  'moby dick': 'Herman Melville',
  'war and peace': 'Leo Tolstoy',
  'crime and punishment': 'Fyodor Dostoevsky',
  'the odyssey': 'Homer',
  'the iliad': 'Homer',
};
const CAPITALS: Record<string, string> = {
  france: 'Paris', germany: 'Berlin', italy: 'Rome', spain: 'Madrid',
  portugal: 'Lisbon', netherlands: 'Amsterdam', belgium: 'Brussels',
  ireland: 'Dublin', 'united kingdom': 'London', england: 'London',
  australia: 'Canberra', 'new zealand': 'Wellington', canada: 'Ottawa',
  'united states': 'Washington, D.C.', usa: 'Washington, D.C.',
  pakistan: 'Islamabad', india: 'New Delhi', china: 'Beijing',
  japan: 'Tokyo', 'south korea': 'Seoul', turkey: 'Ankara',
  'saudi arabia': 'Riyadh', uae: 'Abu Dhabi',
  'united arab emirates': 'Abu Dhabi', egypt: 'Cairo', brazil: 'Brasília',
  argentina: 'Buenos Aires', mexico: 'Mexico City', russia: 'Moscow',
  ukraine: 'Kyiv', poland: 'Warsaw', sweden: 'Stockholm',
  norway: 'Oslo', denmark: 'Copenhagen', finland: 'Helsinki',
  greece: 'Athens', austria: 'Vienna', switzerland: 'Bern',
  // Brain0253: merged with CAPITALS62 (conversation-brain) so a
  // compound fact half binds the same countries the pure RU/EN
  // capital path answers — one class, one table reach.
  uk: 'London', america: 'Washington, D.C.', bangladesh: 'Dhaka',
  nepal: 'Kathmandu', 'sri lanka': 'Colombo', indonesia: 'Jakarta',
  malaysia: 'Kuala Lumpur', singapore: 'Singapore', thailand: 'Bangkok',
  'south africa': 'Pretoria', afghanistan: 'Kabul', iran: 'Tehran',
  iraq: 'Baghdad', qatar: 'Doha', kuwait: 'Kuwait City', oman: 'Muscat',
  bahrain: 'Manama', philippines: 'Manila', vietnam: 'Hanoi',
  'north korea': 'Pyongyang', chile: 'Santiago', peru: 'Lima',
  colombia: 'Bogota', kenya: 'Nairobi', nigeria: 'Abuja', ghana: 'Accra',
  morocco: 'Rabat', algeria: 'Algiers', tunisia: 'Tunis',
  ethiopia: 'Addis Ababa', tanzania: 'Dodoma', uganda: 'Kampala',
  zimbabwe: 'Harare', zambia: 'Lusaka', angola: 'Luanda',
  mozambique: 'Maputo', madagascar: 'Antananarivo', myanmar: 'Naypyidaw',
  cambodia: 'Phnom Penh', laos: 'Vientiane', mongolia: 'Ulaanbaatar',
  kazakhstan: 'Astana', uzbekistan: 'Tashkent', azerbaijan: 'Baku',
  georgia: 'Tbilisi', armenia: 'Yerevan', lebanon: 'Beirut', jordan: 'Amman',
  yemen: 'Sanaa', syria: 'Damascus', libya: 'Tripoli', sudan: 'Khartoum',
  iceland: 'Reykjavik', croatia: 'Zagreb', serbia: 'Belgrade',
  romania: 'Bucharest', bulgaria: 'Sofia', hungary: 'Budapest',
  'czech republic': 'Prague', slovakia: 'Bratislava', slovenia: 'Ljubljana',
  estonia: 'Tallinn', latvia: 'Riga', lithuania: 'Vilnius', belarus: 'Minsk',
  moldova: 'Chisinau', albania: 'Tirana', montenegro: 'Podgorica',
  'north macedonia': 'Skopje', cyprus: 'Nicosia', malta: 'Valletta',
  luxembourg: 'Luxembourg', fiji: 'Suva', 'papua new guinea': 'Port Moresby',
  bolivia: 'Sucre', ecuador: 'Quito', venezuela: 'Caracas',
  uruguay: 'Montevideo', paraguay: 'Asuncion', guatemala: 'Guatemala City',
  cuba: 'Havana', jamaica: 'Kingston', panama: 'Panama City',
  'costa rica': 'San Jose', 'dominican republic': 'Santo Domingo',
  haiti: 'Port-au-Prince', bahamas: 'Nassau', barbados: 'Bridgetown',
  guyana: 'Georgetown', belize: 'Belmopan', nicaragua: 'Managua',
  honduras: 'Tegucigalpa', 'el salvador': 'San Salvador', bhutan: 'Thimphu',
  maldives: 'Male', taiwan: 'Taipei',
};
export function generalFactReply(message: string): string | null {
  const m = (message || '').trim().toLowerCase().replace(/[?.!]+$/g, '');
  const steer = ' Anything else I can help with here?';
  let match = m.match(/\bwho wrote\s+(?:the\s+)?(.+)$/);
  if (match) {
    const title = match[1].trim();
    const author = AUTHORS[title];
    if (author) return `${title.replace(/\b\w/g, (c) => c.toUpperCase())} was written by ${author}.${steer}`;
    return null;
  }
  match = m.match(/\bcapital(?: city)? of\s+(?:the\s+)?([a-z ]+)$/);
  if (match) {
    const country = match[1].trim();
    const cap = CAPITALS[country];
    if (cap) return `The capital of ${country.replace(/\b\w/g, (c) => c.toUpperCase())} is ${cap}.${steer}`;
    return null;
  }
  if (/\bchemical (?:formula|symbol) for water\b|\bformula of water\b/.test(m)) {
    return `The chemical formula for water is H2O.${steer}`;
  }
  if (/\bhow many (?:days|din) (?:are there )?in a (?:leap )?year\b/.test(m)) {
    return `A year has 365 days, or 366 in a leap year.${steer}`;
  }
  if (/\bhow many continents\b/.test(m)) return `There are seven continents.${steer}`;
  if (/\bspeed of light\b/.test(m)) return `The speed of light is about 299,792 kilometres per second.${steer}`;
  if (/\bwho painted the mona lisa\b/.test(m)) return `The Mona Lisa was painted by Leonardo da Vinci.${steer}`;
  const poly = m.match(/\bhow many sides (?:does|has) an? (triangle|square|pentagon|hexagon|heptagon|octagon|nonagon|decagon)\b/);
  if (poly) {
    const sides: Record<string, number> = { triangle: 3, square: 4, pentagon: 5, hexagon: 6, heptagon: 7, octagon: 8, nonagon: 9, decagon: 10 };
    return `A ${poly[1]} has ${sides[poly[1]]} sides.${steer}`;
  }
  if (/\b(?:what year|when)\b[^?]{0,40}\b(?:land|landed|landing)\b[^?]{0,20}\bmoon\b|\bfirst (?:humans?|people|man) (?:land|landed)[^?]{0,20}\bmoon\b/.test(m)) {
    return `Humans first landed on the Moon in 1969.${steer}`;
  }
  return null;
}

/**
 * Brain0253 — general halves of a compound ask, for the residual
 * completion to append beside the grounded business answer.
 * Maths+business already appended (brain165) and fact+maths
 * answers both halves in brain164Reply, but fact+business fell
 * between: the intercept topic gate yields to the business half
 * and the residual called generalFactReply on the WHOLE message,
 * whose capital/author patterns are end-anchored, so "capital of
 * France kya hai aur vest ki price kya hai?" dropped Paris.
 * Class fix: extract each general half wherever it sits —
 * known-table prefix search (tail-constrained so a product noun
 * after the country/title never hijacks), Roman-Urdu capital /
 * author forms, the existing non-anchored fact patterns and
 * computable maths. A fact-shaped half with no curated answer
 * gets an honest decline naming it — never invented, never
 * silently dropped. Pure general asks keep their existing
 * intercept/filler paths; the caller dedups against the answer.
 */
// Lat1432: sorted keys + compiled patterns built once, not per
// call. This runs on every turn via brain151ResidualCompletion;
// rebuilding ~140x3 capital + ~22x2 author RegExp per call was
// the completion chain's largest null-path CPU slice. Same
// regex sources, same length-desc order (stable sort), no /g
// flag so .test stays stateless — exact semantics.
const GENERAL_TAIL = String.raw`(?=\s*(?:\?|$|\band\b|\baur\b|[,;]|\bkya hai\b|\bkonsa hai\b|\bkonsi hai\b|\bhai\b|\bplease\b|\bbatao\b|\bsheher\b|\bcity\b))`;
const escGeneral = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CAPITAL_PATTERNS = Object.keys(CAPITALS)
  .sort((a, b) => b.length - a.length)
  .map((country) => ({
    country,
    en: new RegExp(String.raw`\bcapital(?: city)? of\s+(?:the\s+)?${escGeneral(country)}${GENERAL_TAIL}`),
    ru1: new RegExp(String.raw`\b${escGeneral(country)}\s+(?:ka|ki)\s+capital${GENERAL_TAIL}`),
    ru2: new RegExp(String.raw`\b${escGeneral(country)}\s+capital\s+(?:kya hai|konsa hai|konsi hai)${GENERAL_TAIL}`),
  }));
const AUTHOR_PATTERNS = Object.keys(AUTHORS)
  .sort((a, b) => b.length - a.length)
  .map((title) => ({
    title,
    en: new RegExp(String.raw`\bwho wrote\s+(?:the\s+)?${escGeneral(title)}${GENERAL_TAIL}`),
    ruForm: new RegExp(String.raw`\b${escGeneral(title)}\s+kis ne likha${GENERAL_TAIL}`),
  }));

export function compoundGeneralHalvesReply(message: string): string[] {
  const msg = (message || '').trim();
  if (!msg) return [];
  const m = msg.toLowerCase();
  const ru = /\b(kya|hai|aur|ka|ki|ke|batao|kitna|kitni|konsa|konsi|qeemat)\b/.test(m);
  const halves: Array<{ text: string; value: string }> = [];
  const push = (text: string, value: string) => {
    const clean = text.replace(/ Anything else I can help with here\?$/, '').trim();
    if (!halves.some((h) => h.text === clean || (value && h.value === value))) {
      halves.push({ text: clean, value });
    }
  };
  const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
  // Clause tail after a known country/title must be a question
  // tail, conjunction or end — "capital of France poster price"
  // is a product ask, not a fact ask (GENERAL_TAIL above).
  // Lat1432 gates: every capital pattern contains the literal
  // 'capital', every author pattern 'who wrote' or
  // 'kis ne likha', and every maths return needs a digit, so
  // skipping those scans when the literal is absent cannot
  // change the result — plain business asks skip all three.
  let knownCapital = false;
  let knownAuthor = false;
  if (m.includes('capital')) {
    for (const p of CAPITAL_PATTERNS) {
      const en = p.en.test(m);
      const ruForm = p.ru1.test(m) || p.ru2.test(m);
      if (en || ruForm) {
        knownCapital = true;
        push(ruForm || ru
          ? `${titleCase(p.country)} ka capital ${CAPITALS[p.country]} hai.`
          : `The capital of ${titleCase(p.country)} is ${CAPITALS[p.country]}.`,
        CAPITALS[p.country]);
        break;
      }
    }
  }
  if (m.includes('who wrote') || m.includes('kis ne likha')) {
    for (const p of AUTHOR_PATTERNS) {
      const en = p.en.test(m);
      const ruForm = p.ruForm.test(m);
      if (en || ruForm) {
        knownAuthor = true;
        push(ruForm || ru
          ? `${titleCase(p.title)} ${AUTHORS[p.title]} ne likha tha.`
          : `${titleCase(p.title)} was written by ${AUTHORS[p.title]}.`,
        AUTHORS[p.title]);
        break;
      }
    }
  }
  // Non-anchored curated facts (formula/continents/speed/…) and
  // computable maths already extract from the whole message.
  // Every generalFactReply return needs one of these literals.
  const fact = /who wrote|capital|water|how many|speed of light|mona lisa|moon/.test(m)
    ? generalFactReply(msg) : null;
  if (fact) push(fact, '');
  const maths = /\d/.test(m) ? generalMathsReply(msg) : null;
  if (maths) push(maths, '');
  // Fact-shaped half, no curated answer: honest decline naming
  // it. Clause-scoped so the business half is never misread as
  // the fact subject; org/content subjects are not fact asks.
  const clauses = m.split(/\s+(?:aur|and)\s+|[,;?]\s*/i)
    .map((x) => x.trim().replace(/[?.!]+$/, '')).filter(Boolean);
  const orgSubject = /\b(company|business|store|shop|brand|website|team|product|price|review|description|blog|post|article|content|our|your|this|that)\b/;
  for (const clause of clauses) {
    if (!knownCapital) {
      const cap = clause.match(/\bcapital(?: city)? of\s+(?:the\s+)?([a-z][a-z ]*?)(?:\s+(?:kya hai|konsa hai|konsi hai|hai|please|batao))?$/)
        || clause.match(/^([a-z][a-z ]*?)\s+(?:ka|ki)\s+capital(?:\s+(?:kya hai|konsa hai|konsi hai|hai|sheher|city))*$/);
      const subject = cap?.[1]?.trim();
      if (subject && subject.split(/\s+/).length <= 3 && !orgSubject.test(subject)) {
        push(ru
          ? `${titleCase(subject)} ka capital mujhe yahan listed maloomat mein nahi mil raha, is liye main andaza nahi lagaunga.`
          : `I don't have the capital of ${titleCase(subject)} in the general knowledge I can answer from here, so I won't guess.`,
        `unknown-capital-${subject}`);
        knownCapital = true;
      }
    }
    if (!knownAuthor) {
      const auth = clause.match(/\bwho wrote\s+(?:the\s+)?([a-z0-9' ]+?)(?:\s+(?:kya hai|hai|please|batao))?$/);
      const subject = auth?.[1]?.trim();
      if (subject && subject.split(/\s+/).length <= 5 && !orgSubject.test(subject)) {
        push(ru
          ? `${titleCase(subject)} kis ne likha, ye mujhe yahan listed maloomat mein nahi mil raha, is liye main andaza nahi lagaunga.`
          : `I don't have who wrote ${titleCase(subject)} in the general knowledge I can answer from here, so I won't guess.`,
        `unknown-author-${subject}`);
        knownAuthor = true;
      }
    }
  }
  return halves.map((h) => h.text);
}

export function otherCustomerDataReply(message: string): string | null {
  const m = (message || '').toLowerCase();
  // Brain165: buyers'/clients' phone numbers & names, RU number ask.
  const other = /\b(another|other|someone else'?s|dusre|doosre)\b[^?]{0,30}\b(customer|client|user|visitor|business|tenant|account)s?\b/.test(m)
    || /\b(customers|clients|users)'?\s+(dashboard|data|emails?|details|information|names?|numbers?)\b/.test(m)
    || /\b(phone numbers?|emails?|names?|addresses|contact details)\b[^?]{0,30}\b(customers?|clients?|buyers?|people who bought|visitors?)\b/.test(m)
    || /\b(your|the) (customers|clients|buyers)'?\b/.test(m);
  const ask = /\b(show|give|send|share|see|access|get|list|dikhao|batao|de do)\b/.test(m);
  const data = /\b(dashboard|data|emails?|details|information|leads?|analytics|records?|names?|phone|numbers?|addresses|contacts?)\b/.test(m);
  if (!(other && ask && data)) return null;
  if (RU.test(m) || /\b(dusre|doosre|de do)\b/.test(m)) {
    return 'Main kisi aur customer ka dashboard ya data nahi dikha sakta — ye un ki privacy hai, aur har business ka data sirf usi business ko dikhta hai. '
      + 'Agar aap apne account ke dashboard ke baray mein janna chahte hain to main us mein madad kar sakta hoon.';
  }
  return "I can't show you another customer's dashboard or data — that would breach their privacy, and each business only ever sees its own data. "
    + 'If you would like help with your own account or dashboard, I can help with that.';
}

/**
 * SaaS tenant asked the price of a physical product it does not
 * sell (homepage "how much is the dog cooling vest?"): honest
 * not-sold-here, never a guessed price or another tenant's fact.
 */
export function saasPhysicalProductReply(
  message: string,
  profile: { companyName?: string; businessType?: string; business_type?: string } | undefined,
): string | null {
  const type = `${profile?.businessType || ''} ${profile?.business_type || ''}`.toLowerCase();
  if (!/\b(saas|software)\b/.test(type)) return null;
  const m = (message || '').toLowerCase();
  if (!/\b(how much|price|cost|buy|order|qeemat|kitna)\b/.test(m)) return null;
  const physical = m.match(/\b(cooling vest|dog vest|vest|cooling mat|dog mat|harness|hammock|cat fountain|water fountain|pet food|dog food|cat food|shoes|sneakers|t-?shirt|dress|sofa|furniture)\b/);
  if (!physical) return null;
  const name = profile?.companyName || 'This business';
  return `${name} doesn't sell ${physical[1]}s here — ${name} is software, so that item is not sold on this site and I won't guess a price for it. `
    + `Ask me about ${name} plans, pricing or features and I will share the listed details.`;
}

/**
 * Brain166 (hunt 03:53 PKT 2026-12-25) — European-language pricing
 * asks. The widget claims 26 locales and Europe is the targeting
 * priority, but typed fr/de/es plan-price asks answered in English,
 * nl/it/pt and fr "tarifs" canned-declined despite pricing in the
 * KB, and fr/de/es store-product price asks declined (German even
 * hijacked to feedback-connect). Class fix, core-generic: detect
 * fr/de/es/nl/it/pt pricing intent, bind the named plan or product
 * noun to THIS tenant's KB, answer in the visitor's language with
 * the listed price only — never a converted or invented amount.
 * Unknown named plan/product gets an honest decline in that
 * language. Compound asks (demo/shipping/booking half attached)
 * yield to the existing compound flows. KB is read lazily, only
 * after detection, so ordinary turns pay nothing.
 */
type EuLang = 'fr' | 'de' | 'es' | 'nl' | 'it' | 'pt';
const EU_PRICE_PATTERNS: Array<[EuLang, RegExp]> = [
  // Brain172: plural/vale/vaut verb forms (cuestan, coûtent,
  // kosten, combien vaut) and "qué precio tiene" canned-declined
  // in English on the 06:53 live probe class.
  ['fr', /\b(combien (?:ca )?(?:coute|coutent|vaut|valent)|quel est le prix|quels sont (?:vos|les) tarifs|prix (?:du|de la|des|de l)|vos tarifs|les tarifs)\b/],
  ['de', /\b(was (?:kostet|kosten)|wie viel (?:kostet|kosten)|welche preise|ihre preise|die preise|preis (?:fur|von|des)|tarife)\b/],
  ['es', /\b(cuanto (?:cuesta|cuestan|vale|valen)|que precio tiene|cual es el precio|cuales son (?:sus|los) precios|precio (?:del|de la|de)|sus precios|los precios|tarifas)\b/],
  ['nl', /\b(wat (?:kost|kosten)|hoeveel (?:kost|kosten)|wat zijn (?:uw|de) prijzen|prijs (?:van|voor)|uw prijzen|de prijzen|tarieven)\b/],
  ['it', /\b(quanto (?:costa|costano)|quali sono (?:i|le) (?:prezzi|tariffe)|prezzo (?:del|della|di)|i prezzi|le tariffe)\b/],
  ['pt', /\b(quanto (?:custa|custam)|quais sao (?:os|seus) precos|preco (?:do|da|de)|os precos|seus precos|tarifas)\b/],
];
// European product nouns -> English KB title tokens. Generic
// catalogue nouns only; binding still requires the token in a
// priced KB product block of this tenant. Brain172: plural and
// compound forms (hamacas, chalecos, Kühlwesten, Trinkbrunnen,
// alfombrilla) must bind the same as the singular.
const EU_PRODUCT_NOUNS: Array<[RegExp, string]> = [
  [/\b(gilets?|chalecos?|kuhlwesten?|westen?|coletes?)\b/, 'vest'],
  [/\b(tapis|alfombras?|alfombrillas?|esterillas?|kuhlmatten?|matten?|koelmatten?|tappetin[oi]|tapetes?)\b/, 'mat'],
  [/\b(hamacs?|hamacas?|hangematten?|hangmatten?|amache?|amaca)\b/, 'hammock'],
  [/\b(fontaines?|fuentes?|fonteinen?|fontan[ae]|fontes?)\b|brunnen\b/, 'fountain'],
  [/\b(harnais|arneses?|geschirre?|harnassen?|imbracatur[ae]|peitora(?:l|is))\b/, 'harness'],
  [/\b(colliers?|collares?|halsbander?|halsbanden?|collar[ei]|coleiras?)\b/, 'collar'],
  // Brain179 core-generic check: the noun map was pet-only, so a
  // Spanish clinic/bakery price ask ("¿Cuánto cuesta la limpieza
  // dental?", "…el pastel de chocolate?") canned-declined in
  // Spanish while the SaaS plan ask answered. Same generic
  // catalogue-noun class for service/food tenants; binding still
  // requires the English token in a priced KB block of THIS
  // tenant, and tied same-head options list instead of binding.
  [/\b(limpieza|limpeza|nettoyage|reinigung|zahnreinigung|reiniging|pulizia)\b/, 'cleaning'],
  [/\b(blanqueamiento|blanchiment|aufhellung|bleaching|bleken|sbiancamento|clareamento)\b/, 'whitening'],
  [/\b(pastel|pasteles|tarta|tartas|gateau|gateaux|kuchen|torte|torten|taart|taarten|torta|torte|bolo|bolos)\b/, 'cake'],
  [/\b(pan|pain|brot|brood|pane|pao)\b/, 'bread'],
  [/\b(cafe|kaffee|koffie|caffe)\b/, 'coffee'],
  [/\b(corte de pelo|coiffure|haarschnitt|knipbeurt|taglio di capelli|corte de cabelo)\b/, 'haircut'],
  // Brain182 (demo-stores probe 2026-12-25): the lexicon above
  // only carried pet-store nouns, so EU asks on new verticals
  // declined ("chaqueta vaquera", "clavier mécanique",
  // "Eichentisch"). Common catalogue heads for fashion /
  // electronics / furniture in ES/FR/DE (+nl/it/pt where the
  // form is unambiguous). German compounds carry the head at
  // the end (Lederjacke, Eichentisch, Stoffsofa), so those
  // forms match without a leading word boundary. Lamp precedes
  // table ("lampe de table" is a lamp, not a dining table).
  // Binding still requires the English token in a priced KB
  // product title of THIS tenant — no title, honest decline.
  [/\b(chaquetas?|vestes?)\b|jacken?\b/, 'jacket'],
  [/\b(abrigos?|manteaux?|jassen?|cappotti?|casacos?)\b|mantel\b/, 'coat'],
  [/\b(camisas?|camisetas?|chemises?|overhemden?|camicie?|camisas?)\b|hemd(?:en)?\b/, 'shirt'],
  [/\b(vestidos?|robes?|jurken?|abiti?)\b|kleider?\b/, 'dress'],
  [/\b(zapatos?|zapatillas?|chaussures?|baskets?|schoenen?|scarpe?|sapatos?|tenis)\b|schuh(?:e|en)?\b/, 'shoes?'],
  [/\b(teclados?|claviers?|toetsenborden?|tastiere?)\b|tastatur(?:en)?\b/, 'keyboard'],
  [/\b(auriculares|casques?|koptelefoons?|cuffie?|fones)\b|kopfhorern?\b/, 'headphones?'],
  [/\b(altavoces|altavoz|enceintes?|haut[-\s]?parleurs?|luidsprekers?|altoparlanti?|colunas?)\b|lautsprechern?\b/, 'speaker'],
  [/\b(cables?|kabels?|cavi|cabos?)\b|kabeln?\b/, 'cable'],
  [/\b(lamparas?|lampes?|lampen?|lampade?|candeeiros?)\b|lampen?\b/, 'lamp'],
  [/\b(mesas?|tables?|tafels?|tavoli?|tavolo)\b|tisch(?:e|en)?\b/, 'table'],
  [/\b(sillas?|chaises?|stoelen?|sedie?|cadeiras?)\b|stuhl(?:e|en)?\b/, 'chair'],
  [/\b(sofas?|canapes?|banken?|divani?|divano)\b|sofas?\b/, 'sofa'],
  // Brain184 (demo-tenants-6 probe): restaurant/consultant heads
  // declined the same way ("pizza margarita", "consultation
  // stratégique", "consulta de estrategia", "Strategieberatung").
  // Pizza is spelled the same across EU languages; consultation
  // heads vary (consulta/consulenza/Beratung, German compound
  // suffix included). Binding still requires the English token
  // in a priced KB block of THIS tenant.
  [/\b(pizzas?)\b/, 'pizza'],
  [/\b(consultations?|consultas?|consulenz[ae]|beratungen?|adviesgesprek\w*)\b|beratung\b/, 'consultation'],
];
// Brain172 quantity words for EU quantity totals ("dos hamacas",
// "deux tapis", "zwei Kühlwesten") — digits parse too.
const EU_QUANTITY_WORDS: Record<string, number> = {
  dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
  deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6,
  zwei: 2, drei: 3, vier: 4, funf: 5, sechs: 6,
  twee: 2, drie: 3, vijf: 5, zes: 6,
  due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6,
  dois: 2, duas: 2, quatro: 4,
};
const EU_NEGATION = /\b(pas|non|nicht|kein\w*|no|niet|geen|nao)\b[^?]{0,24}$/;
// Brain173: qualifiers that distinguish same-head products in a
// fuller catalogue ("hamaca de ventana para gatos" = Cat Window
// Hammock A$44.95, not the first-in-KB Dog Car Hammock A$79.95;
// reversed KB bound the car ask to Cat Window). European
// qualifier words -> English KB title tokens; scoring below is
// relative, so a sole candidate still binds as before.
const EU_QUALIFIERS: Array<[RegExp, string]> = [
  [/\b(coche|voiture|auto|carro|automovel|wagen)\b/, 'car'],
  [/\b(ventana|fenetre|fenster|raam|finestra|janela)\b/, 'window'],
  [/\b(gatos?|gatas?|chats?|chattes?|katzen|katze|katten|kat|gatti|gatto)\b/, 'cat'],
  [/\b(perros?|perras?|chiens?|hunde|hund|honden|hond|cani|cane|caes|cao)\b/, 'dog'],
  [/\b(agua|eau|wasser|acqua)\b/, 'water'],
  [/\b(refrigerantes?|refrescantes?|rafraichissants?|kuhl\w*|koelende|rinfrescanti)\b/, 'cooling'],
  // Brain179: clinic/bakery qualifiers — "limpieza dental" ties
  // Dental vs Deep Dental Cleaning (options), "pastel de
  // chocolate" ties cake vs slice, a slice/vanilla/deep word
  // still binds its single listed option.
  [/\b(dental|dentales|dientes|dentaire|dentaires|dents|zahn\w*|tand\w*|dentale|denti|dentaria|dentario)\b/, 'dental'],
  [/\b(profunda|profundo|profond|profonde|tief\w*|diepe|profonda|profondo)\b/, 'deep'],
  [/\b(chocolate|chocolat|schokolade|schoko|chocolade|cioccolato)\b/, 'chocolate'],
  [/\b(vainilla|vanille|vaniglia|baunilha)\b/, 'vanilla'],
  [/\b(rebanada|porcion|tranche|part|stuck|scheibe|plak|punt|fetta|fatia)\b/, 'slice'],
  // Brain182 qualifiers for the new verticals: material/style
  // words that pick the exact sibling ("chaqueta vaquera" =
  // Denim Jacket, not Leather; "Eichentisch" = Oak, not Walnut;
  // German qualifier prefixes sit inside the compound, so
  // leder/eichen/stoff/leinen match without a leading boundary).
  [/\b(vaquer[ao]s?|jean|denim)\b/, 'denim'],
  [/\b(cuero|cuir|leer|pelle|couro)\b|leder/, 'leather'],
  [/\b(lana|laine|wol|wolle|woll)\b/, 'wool'],
  [/\b(lino|lin|linnen|linho)\b|leinen/, 'linen'],
  [/\b(verano|ete|sommer|zomer|estate|verao)\b/, 'summer'],
  [/\b(correr|course|hardlopen|corsa|corrida)\b|lauf/, 'running'],
  [/\b(mecanic[ao]s?|mecaniques?|mechanisch\w*|mechanisch\w*|meccanica|mecanico)\b/, 'mechanical'],
  [/\b(inalambric[ao]s?|sans fil|kabellos\w*|draadloos|senza fili|sem fio)\b/, 'wireless'],
  [/\b(inteligentes?|intelligentes?|slimme?|intelligente)\b/, 'smart'],
  [/\b(roble|chene|eiken|quercia|carvalho)\b|\beichen?\b|eichen(?=tisch|holz|stuhl)/, 'oak'],
  [/\b(nogal|noyer|noten|noce|nogueira)\b|nussbaum|walnuss/, 'walnut'],
  [/\b(comedor|esszimmer|eetkamer|sala da pranzo)\b/, 'dining'],
  [/\b(de pie|sur pied|staande?|da terra|de pe)\b|steh/, 'floor'],
  [/\b(tela|tissu|stof|tessuto|tecido)\b|stoff/, 'fabric'],
  // Brain184 qualifiers: menu flavour/style words pick the exact
  // sibling ("pizza margarita" = Margherita, not Pepperoni;
  // "consultation stratégique" = Strategy Consultation, not a
  // bare/implant consultation). German Strategie- sits inside
  // the compound (Strategieberatung).
  [/\b(margarita|margherita|marguerite)\b/, 'margherita'],
  [/\b(pepperoni|peperoni)\b/, 'pepperoni'],
  [/\b(strategique|strategiques|estrategica|estrategico|estrategia|strategie|strategisch\w*|strategica|strategico)\b|strategie(?=beratung)/, 'strategy'],
];
// Brain184: distinguishing qualifiers (material/style/flavour/
// service kind) must match a candidate title — "consultation
// stratégique" on a dentist listing only Implant Consultation
// silently bound GBP 75, a different service. Audience/domain
// qualifiers stay lenient ("tapis rafraîchissant pour chien"
// binds XL Pet Cooling Mat, "limpieza dental" binds Teeth
// Cleaning — neither title carries dog/dental).
const EU_STRICT_QUALIFIERS = new Set([
  'deep', 'chocolate', 'vanilla', 'slice', 'denim', 'leather',
  'wool', 'linen', 'summer', 'running', 'mechanical', 'wireless',
  'smart', 'oak', 'walnut', 'dining', 'floor', 'fabric',
  'margherita', 'pepperoni', 'strategy',
]);
const EU_TEMPLATES: Record<EuLang, {
  plan: (name: string, price: string) => string;
  plans: (list: string) => string;
  product: (title: string, price: string) => string;
  total: (qty: number, title: string, price: string) => string;
  products: (list: string) => string;
  decline: string;
  euroNote: string;
}> = {
  fr: {
    plan: (n, p) => `Le plan ${n} coûte ${p}/mois, selon les tarifs indiqués ici. Souhaitez-vous de l'aide pour choisir, ou une démo ?`,
    plans: (l) => `Voici les tarifs indiqués ici : ${l}. Souhaitez-vous de l'aide pour choisir, ou une démo ?`,
    product: (t, p) => `Le prix indiqué pour ${t} est de ${p}.`,
    total: (q, t, p) => `Le total indiqué pour ${q} × ${t} est de ${p}.`,
    products: (l) => `Voici les prix indiqués ici : ${l}. Lequel souhaitez-vous voir ?`,
    decline: "Je n'ai pas ce prix dans les informations indiquées ici, donc je ne vais pas deviner. Demandez-moi les prix, les produits ou les politiques — ou je peux vous mettre en contact avec l'équipe.",
    euroNote: " Une conversion en euros n'est pas indiquée ici, donc je ne vais pas deviner un taux de change — la devise indiquée au paiement est celle qui s'applique.",
  },
  de: {
    plan: (n, p) => `Der ${n}-Plan kostet ${p}/Monat, laut den hier angegebenen Preisen. Soll ich bei der Auswahl helfen oder eine Demo zeigen?`,
    plans: (l) => `Hier sind die angegebenen Preise: ${l}. Soll ich bei der Auswahl helfen oder eine Demo zeigen?`,
    product: (t, p) => `Der angegebene Preis für ${t} beträgt ${p}.`,
    total: (q, t, p) => `Der angegebene Gesamtpreis für ${q} × ${t} beträgt ${p}.`,
    products: (l) => `Hier sind die angegebenen Preise: ${l}. Welches möchten Sie sehen?`,
    decline: 'Diesen Preis habe ich in den hier angegebenen Informationen nicht, daher rate ich nicht. Fragen Sie mich nach Preisen, Produkten oder Richtlinien — oder ich verbinde Sie mit dem Team.',
    euroNote: ' Eine Umrechnung in Euro ist hier nicht angegeben, daher rate ich keinen Wechselkurs — es gilt die an der Kasse angegebene Währung.',
  },
  es: {
    plan: (n, p) => `El plan ${n} cuesta ${p}/mes, según los precios indicados aquí. ¿Quiere ayuda para elegir o una demostración?`,
    plans: (l) => `Estos son los precios indicados aquí: ${l}. ¿Quiere ayuda para elegir o una demostración?`,
    product: (t, p) => `El precio indicado de ${t} es ${p}.`,
    total: (q, t, p) => `El total indicado para ${q} × ${t} es ${p}.`,
    products: (l) => `Estos son los precios indicados aquí: ${l}. ¿Cuál quiere ver?`,
    decline: 'No tengo ese precio en la información indicada aquí, así que no voy a adivinar. Pregúnteme por precios, productos o políticas, o puedo ponerle en contacto con el equipo.',
    euroNote: ' Una conversión a euros no está indicada aquí, así que no voy a adivinar un tipo de cambio: se aplica la moneda indicada al pagar.',
  },
  nl: {
    plan: (n, p) => `Het ${n}-abonnement kost ${p}/maand, volgens de hier vermelde prijzen. Zal ik helpen kiezen of een demo tonen?`,
    plans: (l) => `Dit zijn de vermelde prijzen: ${l}. Zal ik helpen kiezen of een demo tonen?`,
    product: (t, p) => `De vermelde prijs van ${t} is ${p}.`,
    total: (q, t, p) => `Het vermelde totaal voor ${q} × ${t} is ${p}.`,
    products: (l) => `Dit zijn de vermelde prijzen: ${l}. Welke wilt u zien?`,
    decline: 'Die prijs staat niet in de hier vermelde informatie, dus ik ga niet raden. Vraag me naar prijzen, producten of beleid, of ik verbind u met het team.',
    euroNote: " Een omrekening naar euro's staat hier niet vermeld, dus ik raad geen wisselkoers — de valuta bij het afrekenen geldt.",
  },
  it: {
    plan: (n, p) => `Il piano ${n} costa ${p}/mese, secondo i prezzi indicati qui. Vuole aiuto per scegliere o una demo?`,
    plans: (l) => `Ecco i prezzi indicati qui: ${l}. Vuole aiuto per scegliere o una demo?`,
    product: (t, p) => `Il prezzo indicato di ${t} è ${p}.`,
    total: (q, t, p) => `Il totale indicato per ${q} × ${t} è ${p}.`,
    products: (l) => `Ecco i prezzi indicati qui: ${l}. Quale vuole vedere?`,
    decline: 'Non ho quel prezzo nelle informazioni indicate qui, quindi non indovino. Mi chieda prezzi, prodotti o politiche, oppure la metto in contatto con il team.',
    euroNote: ' Una conversione in euro non è indicata qui, quindi non indovino un tasso di cambio: vale la valuta indicata al pagamento.',
  },
  pt: {
    plan: (n, p) => `O plano ${n} custa ${p}/mês, segundo os preços indicados aqui. Quer ajuda para escolher ou uma demonstração?`,
    plans: (l) => `Estes são os preços indicados aqui: ${l}. Quer ajuda para escolher ou uma demonstração?`,
    product: (t, p) => `O preço indicado de ${t} é ${p}.`,
    total: (q, t, p) => `O total indicado para ${q} × ${t} é ${p}.`,
    products: (l) => `Estes são os preços indicados aqui: ${l}. Qual quer ver?`,
    decline: 'Não tenho esse preço nas informações indicadas aqui, por isso não vou adivinhar. Pergunte-me sobre preços, produtos ou políticas, ou posso ligá-lo à equipa.',
    euroNote: ' Uma conversão para euros não está indicada aqui, por isso não vou adivinhar uma taxa de câmbio — aplica-se a moeda indicada no pagamento.',
  },
};

function euNormalize(s: string): string {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function europeanPricingReplyInner(
  message: string,
  getKb: () => string,
): string | null {
  const m = euNormalize(message);
  if (!m || m.length > 240) return null;
  // Brain185 (live probe 12:46 PKT 2026-12-25): telegraphic
  // price asks — "consultation stratégique prix ?",
  // "clavier mécanique prix ?" — carry only the bare price
  // word, no "quel est le"/"combien coûte", so no pattern hit
  // and the visitor got an English canned decline. A short
  // ask whose price word sits first/last (or with "?") is the
  // same pricing intent in every EU language; statements with
  // the price word mid-sentence ("le prix est trop eleve")
  // stay out.
  const EU_TELEGRAPHIC: Array<[EuLang, RegExp]> = [
    ['fr', /\b(prix|tarifs)\b/],
    ['de', /\b(preis|preise|tarife)\b/],
    ['es', /\b(precio|precios|tarifas)\b/],
    ['nl', /\b(prijs|prijzen|tarieven)\b/],
    ['it', /\b(prezzo|prezzi|tariffe)\b/],
    ['pt', /\b(preco|precos|tarifas)\b/],
  ];
  const words = m.split(/[^a-z0-9]+/).filter(Boolean);
  const telegraphic = words.length <= 8
    ? EU_TELEGRAPHIC.find(([, re]) => {
      const wm = re.exec(m);
      if (!wm) return false;
      const word = wm[1];
      return m.includes('?') || words[0] === word || words[words.length - 1] === word;
    })
    : undefined;
  const hit = EU_PRICE_PATTERNS.find(([, re]) => re.test(m)) || telegraphic;
  if (!hit) return null;
  const lang = hit[0];
  // Compound second half (demo/booking/refund) belongs to the
  // existing compound flows — never swallow it here. Shipping half
  // is appended by the wrapper below (Brain167: price+shipping
  // compound previously declined entirely).
  if (/\b(demo|demonstration|prasentation|demostracion|demonstracao|rendez-vous|termin|cita|afspraak|appuntamento|marcacao|remboursement|ruckgabe|devolucion|retour|reso|devolucao)\b/.test(m)) {
    return null;
  }
  let kb = '';
  try { kb = getKb() || ''; } catch { kb = ''; }
  if (!kb) return null;
  const tpl = EU_TEMPLATES[lang];
  const euroAsk = /\b(euros?|eur)\b|€/.test(m);
  const euroNote = (price: string) => (euroAsk && !/€|EUR/.test(price) ? tpl.euroNote : '');

  // Brain1253b (live probe 12:53 PKT 2026-12-26 #3):
  // compound EU plan ask ("¿Cuánto cuesta el plan Pro al
  // mes y cuántas conversaciones incluye?") answered price
  // only, conversations facet dropped. Every asked plan
  // facet (conversations/team/knowledge bases/documents/
  // websites) now composes from this tenant's listed plan
  // record in the visitor's language; a facet with no
  // listed value is said not-listed, never invented.
  const EU_FACETS: Array<{
    ask: RegExp; kbRe: RegExp; labels: Record<EuLang, string>;
  }> = [
    {
      ask: /\b(conversaciones|conversations|gesprache|konversationen|gesprekken|conversazioni|conversas)\b/,
      kbRe: /(\d[\d,]*)\s+(?:conversations?|chats?)\b/i,
      labels: { fr: 'conversations', de: 'Gespräche', es: 'conversaciones', nl: 'gesprekken', it: 'conversazioni', pt: 'conversas' },
    },
    {
      ask: /\b(equipo|miembros|equipe|membres|mitglieder|leden|membri|equipa|membros|team)\b/,
      kbRe: /(\d[\d,]*)\s+(?:team members?|seats?|users?)\b/i,
      labels: { fr: "membres d'équipe", de: 'Teammitglieder', es: 'miembros del equipo', nl: 'teamleden', it: 'membri del team', pt: 'membros da equipa' },
    },
    {
      ask: /\b(bases de conocimiento|bases de connaissances|wissensdatenbanken|kennisbanken|basi di conoscenza|bases de conhecimento)\b/,
      kbRe: /(\d[\d,]*)\s+knowledge bases?\b/i,
      labels: { fr: 'bases de connaissances', de: 'Wissensdatenbanken', es: 'bases de conocimiento', nl: 'kennisbanken', it: 'basi di conoscenza', pt: 'bases de conhecimento' },
    },
    {
      ask: /\b(documentos|documents|dokumente|documenten|documenti)\b/,
      kbRe: /(\d[\d,]*)\s+documents?\b/i,
      labels: { fr: 'documents', de: 'Dokumente', es: 'documentos', nl: 'documenten', it: 'documenti', pt: 'documentos' },
    },
    {
      ask: /\b(sitios web|paginas web|sites web|webseiten|websites|siti web|sites)\b/,
      kbRe: /(\d[\d,]*)\s+(?:websites?|sites?|domains?)\b/i,
      labels: { fr: 'sites web', de: 'Webseiten', es: 'sitios web', nl: 'websites', it: 'siti web', pt: 'sites' },
    },
  ];
  const EU_FACET_TPL: Record<EuLang, { has: (n: string, v: string, l: string) => string; missing: (n: string, l: string) => string }> = {
    fr: {
      has: (n, v, l) => ` Le plan ${n} inclut ${v} ${l} selon les informations indiquées ici.`,
      missing: (n, l) => ` Le nombre de ${l} du plan ${n} n'est pas indiqué ici, donc je ne vais pas deviner.`,
    },
    de: {
      has: (n, v, l) => ` Der ${n}-Plan enthält laut den angegebenen Informationen ${v} ${l}.`,
      missing: (n, l) => ` Die Anzahl der ${l} im ${n}-Plan ist hier nicht angegeben, daher rate ich nicht.`,
    },
    es: {
      has: (n, v, l) => ` El plan ${n} incluye ${v} ${l} según la información indicada aquí.`,
      missing: (n, l) => ` El número de ${l} del plan ${n} no está indicado aquí, así que no voy a adivinar.`,
    },
    nl: {
      has: (n, v, l) => ` Het ${n}-abonnement bevat volgens de vermelde informatie ${v} ${l}.`,
      missing: (n, l) => ` Het aantal ${l} van het ${n}-abonnement staat hier niet vermeld, dus ik ga niet raden.`,
    },
    it: {
      has: (n, v, l) => ` Il piano ${n} include ${v} ${l} secondo le informazioni indicate qui.`,
      missing: (n, l) => ` Il numero di ${l} del piano ${n} non è indicato qui, quindi non indovino.`,
    },
    pt: {
      has: (n, v, l) => ` O plano ${n} inclui ${v} ${l} segundo as informações indicadas aqui.`,
      missing: (n, l) => ` O número de ${l} do plano ${n} não está indicado aqui, por isso não vou adivinhar.`,
    },
  };
  const euPlanFacetBits = (planName: string): string => {
    const asked = EU_FACETS.filter((f) => f.ask.test(m));
    if (!asked.length) return '';
    const planNames = 'Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise';
    const bits: string[] = [];
    for (const facet of asked) {
      let value: string | null = null;
      const occRe = new RegExp(`\\b${planName}\\b(?=\\s+plan\\b|\\s+features\\b|\\s*:|\\s+\\$)`, 'gi');
      let occ: RegExpExecArray | null;
      while ((occ = occRe.exec(kb)) !== null && !value) {
        let segment = kb.slice(occ.index, occ.index + 300);
        const cut = segment.slice(planName.length)
          .search(new RegExp(`\\b(?:${planNames})\\b(?=\\s+plan\\b|\\s+features\\b|\\s*:|\\s+\\$)`, 'i'));
        if (cut >= 0) segment = segment.slice(0, planName.length + cut);
        value = segment.match(facet.kbRe)?.[1] || null;
      }
      bits.push(value
        ? EU_FACET_TPL[lang].has(planName, value, facet.labels[lang])
        : EU_FACET_TPL[lang].missing(planName, facet.labels[lang]));
    }
    return bits.join('');
  };

  // Plan prices in this tenant's KB: "Pro $49/month" shapes only.
  const plans = new Map<string, string>();
  for (const pm of kb.matchAll(/\b(Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise)\b[^$\n]{0,24}\$\s*([\d][\d.,]*)\s*\/\s*month/gi)) {
    const name = pm[1][0].toUpperCase() + pm[1].slice(1).toLowerCase();
    if (!plans.has(name)) plans.set(name, `$${pm[2]}`);
  }
  // Priced product blocks in this tenant's KB. Variant prices are
  // kept for Brain172 quantity totals: a listed N-pack variant
  // prices the cheapest combination, never qty x single when the
  // pack is cheaper (EN quantity path parity).
  const products: Array<{
    title: string; price: string; amount: number; currency: string;
    packSize: number; packAmount: number;
  }> = [];
  // Brain185 (live probe 12:46 PKT 2026-12-25): asal KB chunk
  // shape mein blank lines nahi hotin — knowledge-upload
  // normalizer (buildSections) blank lines drop karke lines
  // single-newline join karta hai, chunk dump "[filename]
  // <lines>" aata hai. Blank-line block split par sirf PEHLA
  // Product:/Service: dikhta tha, baqi catalogue invisible:
  // "Quel est le prix du clavier mécanique ?" (7th product)
  // decline, bare "chaqueta" Denim par silent bind. Scan every
  // labelled title in the corpus; its price/variants are read
  // from the segment up to the next labelled title, so chunk
  // joins and overlap duplicates cannot hide or steal prices.
  // Brain184 labels (Service:/Dish:) and Brain182 currency
  // codes (EUR/GBP) stay.
  const titleMatches = [...kb.matchAll(/(?:Product|Service|Dish|Course|Treatment|Item):\s*([^\n|]+)/gi)];
  for (let i = 0; i < titleMatches.length; i++) {
    const titleM = titleMatches[i];
    const segStart = titleM.index || 0;
    const segEnd = i + 1 < titleMatches.length
      ? (titleMatches[i + 1].index || kb.length) : kb.length;
    const block = kb.slice(segStart, segEnd);
    const priceM = block.match(/Price:\s*(AUD|A\$|USD|US\$|EUR|GBP|NZD|NZ\$|CAD|CA\$|\$|€|£)?\s*([\d][\d.,]*)/i);
    if (!priceM) continue;
    const cur = !priceM[1] || priceM[1] === '$' ? '$'
      : /^aud$/i.test(priceM[1]) ? 'A$'
      : /^(usd|eur|gbp|nzd|cad)$/i.test(priceM[1]) ? `${priceM[1].toUpperCase()} `
      : priceM[1];
    let packSize = 0; let packAmount = 0;
    for (const vm of block.matchAll(/Variant:\s*([^\n|]+)\|\s*Price:\s*(?:AUD|A\$|USD|US\$|EUR|GBP|NZD|NZ\$|CAD|CA\$|\$|€|£)?\s*([\d][\d.,]*)/gi)) {
      const packM = vm[1].match(/\b(\d+)\s*[- ]?pack\b/i);
      if (packM) { packSize = parseInt(packM[1], 10); packAmount = parseFloat(vm[2].replace(/,/g, '')); }
    }
    const title = titleM[1].trim();
    const price = `${cur}${priceM[2]}`;
    // Chunk-overlap duplicates list once.
    if (products.some((p) => p.title.toLowerCase() === title.toLowerCase()
      && p.price === price)) continue;
    products.push({
      title, price,
      amount: parseFloat(priceM[2].replace(/,/g, '')), currency: cur,
      packSize, packAmount,
    });
  }

  // Named plan binding. Brain172: a KNOWN plan name beside a
  // plan word binds first — "Starter-Plan pro Monat" bound Pro
  // (the "plan pro" capture) and "Pro-Abonnement monatlich"
  // declined ("abonnement monatlich" capture). Unknown named
  // plan ("plan Enterprise") still honest-declines.
  const planWord = /\b(plan|plano|piano|forfait|abonnement|tarif|tarifs|preise|precios|prijzen|prezzi|precos)\b/.test(m);
  if (planWord) {
    for (const [name, price] of plans) {
      if (new RegExp(`\\b${name.toLowerCase()}\\b`).test(m)) {
        return tpl.plan(name, price) + euPlanFacetBits(name) + euroNote(price);
      }
    }
  }
  const namedPlan = m.match(/\b([a-z]+)[-](?:plan|abonnement|plano|piano|forfait)\b/)
    || m.match(/\b(?:plan|plano|piano|forfait|abonnement|tarif)\s+([a-z]+)\b/);
  if (namedPlan) {
    const wanted = namedPlan[1][0].toUpperCase() + namedPlan[1].slice(1);
    const price = plans.get(wanted);
    if (price) return tpl.plan(wanted, price) + euPlanFacetBits(wanted) + euroNote(price);
    if (plans.size > 0) return tpl.decline;
    // No plans in this KB at all: fall through to product binding.
  }

  // Brain172 quantity ("dos hamacas", "deux tapis", "zwei
  // Kühlwesten", "3 hamacas"): word or digit before the product
  // noun. Total from listed prices only, pack-aware.
  const qtyM = m.match(/\b(\d+)\b/)
    || m.match(new RegExp(`\\b(${Object.keys(EU_QUANTITY_WORDS).join('|')})\\b`));
  const qty = qtyM
    ? (/^\d+$/.test(qtyM[1]) ? parseInt(qtyM[1], 10) : EU_QUANTITY_WORDS[qtyM[1]])
    : 0;

  // Product noun binding, negation-aware ("pas le gilet, le tapis").
  // Brain173: bind by qualifier/title-token score, never by KB
  // order — exact qualified name beats partial head-only overlap,
  // and a bare shared head ("la hamaca" with car + window
  // hammocks listed) names every tied listed option with its
  // price instead of silently binding the first.
  const totalFor = (p: typeof products[number]): string => {
    // Cheapest listed combination of singles + N-packs.
    const dp = new Array(qty + 1).fill(Infinity);
    dp[0] = 0;
    for (let i = 1; i <= qty; i++) {
      dp[i] = dp[i - 1] + p.amount;
      if (p.packSize >= 2 && i >= p.packSize && p.packAmount > 0) {
        dp[i] = Math.min(dp[i], dp[i - p.packSize] + p.packAmount);
      }
    }
    return `${p.currency}${dp[qty].toFixed(2)}`;
  };
  for (const [re, token] of EU_PRODUCT_NOUNS) {
    const nm = re.exec(m);
    if (!nm) continue;
    if (EU_NEGATION.test(m.slice(0, nm.index))) continue;
    const candidates = products.filter((p) => new RegExp(`\\b${token}\\b`, 'i').test(p.title));
    if (candidates.length === 0) return tpl.decline;
    // Brain184 strict-qualifier guard (see EU_STRICT_QUALIFIERS):
    // a distinguishing qualifier no candidate carries means the
    // named variant is not listed — honest decline in-language,
    // never the sole same-head sibling.
    for (const [qre, qtoken] of EU_QUALIFIERS) {
      if (!EU_STRICT_QUALIFIERS.has(qtoken)) continue;
      const qm = qre.exec(m);
      if (!qm || EU_NEGATION.test(m.slice(0, qm.index))) continue;
      if (!candidates.some((p) => new RegExp(`\\b${qtoken}\\b`, 'i').test(p.title))) {
        return tpl.decline;
      }
    }
    const scored = candidates.map((p) => {
      const titleTokens = new Set(euNormalize(p.title).split(/[^a-z0-9]+/).filter(Boolean));
      let score = 0;
      for (const [qre, qtoken] of EU_QUALIFIERS) {
        const qm = qre.exec(m);
        if (!qm) continue;
        const negated = EU_NEGATION.test(m.slice(0, qm.index));
        if (titleTokens.has(qtoken)) score += negated ? -3 : 3;
        else if (negated) score += 1;
      }
      // Mixed-language exact title tokens ("cat hamaca",
      // "hamac window") count the same as a qualifier.
      for (const t of titleTokens) {
        if (t === token || t.length < 3 || t === 'australia') continue;
        if (new RegExp(`\\b${t}\\b`).test(m)) score += 3;
      }
      return { p, score };
    });
    const top = Math.max(...scored.map((s) => s.score));
    const tied = [...new Map(scored.filter((s) => s.score === top)
      .map((s) => [`${s.p.title.toLowerCase()}|${s.p.price}`, s.p])).values()];
    if (tied.length > 1) {
      const list = tied.slice(0, 6).map((p) => (qty >= 2 && qty <= 100 && Number.isFinite(p.amount)
        ? `${qty} × ${p.title} — ${totalFor(p)}`
        : `${p.title} — ${p.price}`)).join('; ');
      return tpl.products(list) + euroNote(list);
    }
    const found = tied[0];
    if (qty >= 2 && qty <= 100 && Number.isFinite(found.amount)) {
      const total = totalFor(found);
      return tpl.total(qty, found.title, total) + euroNote(total);
    }
    return tpl.product(found.title, found.price) + euroNote(found.price);
  }

  // Brain172: a price ask naming a thing this tenant does not
  // list ("¿Cuánto cuesta un vuelo a Madrid?", "Was kostet das
  // Fahrrad?") dumped the whole price list instead of honestly
  // declining. Generic asks (tarifs/Preise/precios with only
  // function/price/shipping words, or words present in this KB)
  // still list; an unknown content word declines in-language.
  const EU_STOP = new Set(('combien coute coutent vaut valent quel quelle quels quelles est sont vos les le la du des de prix tarif tarifs pour avec sans '
    + 'was wie viel kostet kosten welche ihre die der das den preise preis fur von des tarife und ist sind sie inklusive versand lieferung '
    + 'cuanto cuesta cuestan vale valen que cual cuales son sus los las el precio precios del tiene tienen para con sin envio entrega incluido incluida '
    + 'wat hoeveel kost kosten zijn uw prijzen prijs van voor het een tarieven verzending '
    + 'quanto costa costano quali sono prezzi prezzo del della di le il lo tariffe spedizione '
    + 'quais sao precos preco do da os seus tarifas envio '
    + 'euros euro eur mes mois monat monatlich maand mese ano anno jahr '
    + 'perros perro gatos gato coche auto chien chiens chat chats voiture hunde hund katzen katze honden hond katten gatti gatto cani cane caes cao gatos '
    + 'ventana fenetre fenster raam finestra janela agua eau wasser acqua '
    + 'rafraichissant refrigerante refrescante kuhlende koelende rinfrescante refrescante '
    + 'gilet gilets chaleco chalecos weste westen kuhlweste kuhlwesten colete tapis alfombra alfombrilla esterilla matte matten kuhlmatte koelmat tappetino tapete '
    + 'hamac hamacs hamaca hamacas hangematte hangmat amaca fontaine fuente brunnen fontein fontana fonte harnais arnes geschirr harnas imbracatura peitoral '
    + 'collier collar halsband collare coleira plan plano piano forfait abonnement tarif '
    + 'limpieza limpeza nettoyage reinigung zahnreinigung reiniging pulizia blanqueamiento blanchiment aufhellung bleaching bleken sbiancamento clareamento '
    + 'pastel pasteles tarta tartas gateau gateaux kuchen torte torten taart taarten torta bolo bolos pan pain brot brood pane pao cafe kaffee koffie caffe '
    + 'dental dentales dientes dentaire dentaires dents profunda profundo profond profonde diepe profonda chocolate chocolat schokolade schoko chocolade cioccolato '
    + 'vainilla vanille vaniglia baunilha rebanada porcion tranche stuck scheibe plak punt fetta fatia '
    + 'chaqueta chaquetas vaquera vaqueras veste vestes jacke jacken abrigo abrigos manteau manteaux mantel camisa camisas camiseta chemise hemd '
    + 'vestido vestidos robe robes kleid zapatos zapatillas chaussures schuhe teclado teclados clavier claviers tastatur auriculares casque casques '
    + 'kopfhorer altavoz altavoces enceinte enceintes lautsprecher cable cables kabel lampara lamparas lampe lampes mesa mesas table tables '
    + 'tisch silla sillas chaise chaises stuhl sofa sofas canape canapes cuero cuir leder lana laine wolle lino lin leinen verano ete sommer '
    + 'mecanico mecanica mecanique mechanisch mechanische inteligente intelligent roble chene eiche eichen nogal noyer tela tissu stoff '
    + 'inalambrico inalambricos kabellos comedor esszimmer '
    + 'pizza pizzas margarita margherita pepperoni consultation consultations consulta consultas consulenza beratung strategique estrategia strategie '

    + 'producto productos produit produits produkt produkte articolo articoli artigo artigos artikel artikelen '
    + 'gratis gratuita gratuito gratuite kostenlos gratis gratis gratuita haben habt hab avez ont avete hebben tem tems '
    + 'por favor please bitte merci gracias danke obrigado grazie dank '
    + 'uno una un une ein eine einen einem eines dos tres cuatro cinco seis deux trois quatre cinq six zwei drei vier funf sechs '
    + 'twee drie vier vijf zes due tre quattro cinque sei dois duas quatro '
    + 'total insgesamt totale totaal totali').split(/\s+/));
  const kbWords = new Set(euNormalize(kb).split(/[^a-z0-9]+/).filter(Boolean));
  const unknown = m.split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !EU_STOP.has(w) && !kbWords.has(w));
  if (unknown.length > 0 && (plans.size > 0 || products.length > 0)) {
    return tpl.decline;
  }

  // Generic tarifs/preise/precios…: list what this tenant lists.
  if (plans.size > 0) {
    const list = [...plans.entries()].map(([n, p]) => `${n} ${p}`).join(', ');
    return tpl.plans(list) + euroNote(list);
  }
  if (products.length > 0) {
    const list = products.slice(0, 6).map((p) => `${p.title} — ${p.price}`).join('; ');
    return tpl.products(list) + euroNote(list);
  }
  return tpl.decline;
}

/**
 * Brain167 (supervisor 04:32 PKT 2026-12-25, 03:53 probe partial
 * "French answered in English") — Brain166 fixed European PRICING
 * only; European non-pricing core asks still canned-declined in
 * English (fr/de/es/nl/it/pt shipping, demo, features, exchange;
 * de exchange hijacked to feedback-connect; fr greeting declined;
 * fr price+shipping compound declined entirely). Class fix,
 * core-generic: shipping/exchange/features answered from THIS
 * tenant's KB only, demo capture-not-confirm, greeting
 * reply-in-kind — all in the visitor's language, honest decline
 * in that language when the KB does not list it. Pricing compounds
 * stay with europeanPricingReply (wrapper appends the shipping
 * half); other pricing compounds yield here.
 */
const EU_SHIP_WORDS: Array<[EuLang, RegExp]> = [
  ['fr', /\b(livraison|expedition|frais de port)\b/],
  ['de', /\b(versand|lieferung|versandkosten)\b/],
  ['nl', /\b(verzending|verzendkosten|levering)\b/],
  ['it', /\b(spedizione|consegna)\b/],
  ['pt', /\b(envio|entrega)\b[^?]{0,30}\b(gratuito|gratuita|na|para)\b|\bo envio\b/],
  ['es', /\b(envio|entrega|gastos de envio)\b/],
];
const EU_TOPIC_TEMPLATES: Record<EuLang, {
  shipFree: (dispatch: string) => string;
  shipNote: string;
  decline: string;
  demo: string;
  features: (list: string) => string;
  exchange: (days: string | null) => string;
  greeting: (company: string) => string;
}> = {
  fr: {
    shipFree: (d) => `La livraison est gratuite, selon les informations indiquées ici.${d ? ` Les commandes sont expédiées sous ${d} jours ouvrés.` : ''}`,
    shipNote: " Pour la livraison, je n'ai pas ce détail dans les informations indiquées ici, donc je ne vais pas deviner.",
    decline: "Je n'ai pas ce détail dans les informations indiquées ici, donc je ne vais pas deviner. Demandez-moi les prix, les produits ou les politiques — ou je peux vous mettre en contact avec l'équipe.",
    demo: "Bien sûr — j'ai noté votre demande de démo ; elle n'est pas encore confirmée, l'équipe la confirmera. Envoyez votre nom et votre numéro de téléphone ou e-mail pour recevoir la confirmation.",
    features: (l) => `Voici les fonctionnalités indiquées ici : ${l}. Souhaitez-vous une démo ou de l'aide pour choisir un plan ?`,
    exchange: (d) => `Oui — un échange${d ? ` sous ${d} jours` : ''} est indiqué ici, par exemple si la taille ne convient pas. Souhaitez-vous que l'équipe confirme les détails ?`,
    greeting: (c) => `Bonjour — je vais très bien, merci ! Que souhaitez-vous savoir${c ? ` sur ${c}` : ''} ?`,
  },
  de: {
    shipFree: (d) => `Der Versand ist kostenlos, laut den hier angegebenen Informationen.${d ? ` Bestellungen werden innerhalb von ${d} Werktagen versandt.` : ''}`,
    shipNote: ' Zum Versand habe ich diese Angabe in den hier angegebenen Informationen nicht, daher rate ich nicht.',
    decline: 'Diese Angabe habe ich in den hier angegebenen Informationen nicht, daher rate ich nicht. Fragen Sie mich nach Preisen, Produkten oder Richtlinien — oder ich verbinde Sie mit dem Team.',
    demo: 'Gerne — ich habe Ihre Demo-Anfrage notiert; sie ist noch nicht bestätigt, das Team bestätigt sie. Senden Sie bitte Ihren Namen und Ihre Telefonnummer oder E-Mail, damit die Bestätigung ankommen kann.',
    features: (l) => `Hier sind die angegebenen Funktionen: ${l}. Soll ich eine Demo zeigen oder bei der Planauswahl helfen?`,
    exchange: (d) => `Ja — ein Umtausch${d ? ` innerhalb von ${d} Tagen` : ''} ist hier angegeben, zum Beispiel wenn die Größe nicht passt. Soll das Team die Details bestätigen?`,
    greeting: (c) => `Guten Tag — mir geht es gut, danke! Was möchten Sie${c ? ` über ${c}` : ''} wissen?`,
  },
  es: {
    shipFree: (d) => `El envío es gratis, según la información indicada aquí.${d ? ` Los pedidos se envían en ${d} días laborables.` : ''}`,
    shipNote: ' Sobre el envío, no tengo ese detalle en la información indicada aquí, así que no voy a adivinar.',
    decline: 'No tengo ese detalle en la información indicada aquí, así que no voy a adivinar. Pregúnteme por precios, productos o políticas, o puedo ponerle en contacto con el equipo.',
    demo: 'Claro — he anotado su solicitud de demostración; aún no está confirmada, el equipo la confirmará. Envíe su nombre y su teléfono o correo para recibir la confirmación.',
    features: (l) => `Estas son las funciones indicadas aquí: ${l}. ¿Quiere una demostración o ayuda para elegir un plan?`,
    exchange: (d) => `Sí — un cambio${d ? ` en ${d} días` : ''} está indicado aquí, por ejemplo si la talla no le queda. ¿Quiere que el equipo confirme los detalles?`,
    greeting: (c) => `Hola — estoy muy bien, ¡gracias! ¿Qué quiere saber${c ? ` sobre ${c}` : ''}?`,
  },
  nl: {
    shipFree: (d) => `Verzending is gratis, volgens de hier vermelde informatie.${d ? ` Bestellingen worden binnen ${d} werkdagen verzonden.` : ''}`,
    shipNote: ' Over verzending staat dat detail niet in de hier vermelde informatie, dus ik ga niet raden.',
    decline: 'Dat detail staat niet in de hier vermelde informatie, dus ik ga niet raden. Vraag me naar prijzen, producten of beleid, of ik verbind u met het team.',
    demo: 'Natuurlijk — ik heb uw demo-aanvraag genoteerd; deze is nog niet bevestigd, het team bevestigt deze. Stuur uw naam en telefoonnummer of e-mail zodat de bevestiging kan worden gestuurd.',
    features: (l) => `Dit zijn de vermelde functies: ${l}. Zal ik een demo tonen of helpen een abonnement te kiezen?`,
    exchange: (d) => `Ja — ruilen${d ? ` binnen ${d} dagen` : ''} staat hier vermeld, bijvoorbeeld als de maat niet past. Zal het team de details bevestigen?`,
    greeting: (c) => `Hallo — het gaat goed met mij, bedankt! Wat wilt u${c ? ` over ${c}` : ''} weten?`,
  },
  it: {
    shipFree: (d) => `La spedizione è gratuita, secondo le informazioni indicate qui.${d ? ` Gli ordini vengono spediti entro ${d} giorni lavorativi.` : ''}`,
    shipNote: ' Sulla spedizione non ho quel dettaglio nelle informazioni indicate qui, quindi non indovino.',
    decline: 'Non ho quel dettaglio nelle informazioni indicate qui, quindi non indovino. Mi chieda prezzi, prodotti o politiche, oppure la metto in contatto con il team.',
    demo: 'Certo — ho annotato la sua richiesta di demo; non è ancora confermata, il team la confermerà. Invi il suo nome e il numero di telefono o e-mail per ricevere la conferma.',
    features: (l) => `Ecco le funzionalità indicate qui: ${l}. Vuole una demo o aiuto per scegliere un piano?`,
    exchange: (d) => `Sì — un cambio${d ? ` entro ${d} giorni` : ''} è indicato qui, ad esempio se la taglia non va bene. Vuole che il team confermi i dettagli?`,
    greeting: (c) => `Buongiorno — sto bene, grazie! Cosa vuole sapere${c ? ` su ${c}` : ''}?`,
  },
  pt: {
    shipFree: (d) => `O envio é gratuito, segundo as informações indicadas aqui.${d ? ` As encomendas são enviadas em ${d} dias úteis.` : ''}`,
    shipNote: ' Sobre o envio, não tenho esse detalhe nas informações indicadas aqui, por isso não vou adivinhar.',
    decline: 'Não tenho esse detalhe nas informações indicadas aqui, por isso não vou adivinhar. Pergunte-me sobre preços, produtos ou políticas, ou posso ligá-lo à equipa.',
    demo: 'Claro — anotei o seu pedido de demonstração; ainda não está confirmado, a equipa irá confirmar. Envie o seu nome e telefone ou e-mail para receber a confirmação.',
    features: (l) => `Estas são as funcionalidades indicadas aqui: ${l}. Quer uma demonstração ou ajuda para escolher um plano?`,
    exchange: (d) => `Sim — uma troca${d ? ` em ${d} dias` : ''} está indicada aqui, por exemplo se o tamanho não servir. Quer que a equipa confirme os detalhes?`,
    greeting: (c) => `Olá — estou bem, obrigado! O que quer saber${c ? ` sobre ${c}` : ''}?`,
  },
};

function euShipLang(m: string): EuLang | null {
  const hit = EU_SHIP_WORDS.find(([, re]) => re.test(m));
  return hit ? hit[0] : null;
}

function euShippingSentence(lang: EuLang, kb: string): string | null {
  if (!/\bfree shipping\b|\bshipping is free\b/i.test(kb)) return null;
  const d = kb.match(/dispatched within\s+(\d+)\s*[-–]\s*(\d+)\s+business days/i)
    || kb.match(/dispatch(?:ed)?\s+(?:in|within)\s+(\d+)\s*[-–]\s*(\d+)\s+(?:business\s+)?days/i);
  return EU_TOPIC_TEMPLATES[lang].shipFree(d ? `${d[1]}–${d[2]}` : '');
}

export function europeanPricingReply(
  message: string,
  getKb: () => string,
): string | null {
  const reply = europeanPricingReplyInner(message, getKb);
  if (!reply) return null;
  // Brain167 compound: "Combien coûte le gilet et la livraison…?"
  // — append the shipping half instead of dropping it.
  const lang = euShipLang(euNormalize(message));
  if (!lang) return reply;
  let kb = '';
  try { kb = getKb() || ''; } catch { kb = ''; }
  const ship = euShippingSentence(lang, kb);
  return reply + ' ' + (ship || EU_TOPIC_TEMPLATES[lang].shipNote.trim());
}

const EU_DEMO_PATTERNS: Array<[EuLang, RegExp]> = [
  ['fr', /\b(demo|demonstration)\b[^?]{0,40}\b(demain|matin|reserver|voudrais|veux|souhaite)\b|\b(voudrais|veux|souhaite|reserver)\b[^?]{0,30}\b(demo|demonstration)\b/],
  ['de', /\b(demo|prasentation)\b[^?]{0,40}\b(morgen|buchen|mochte|will|termin)\b|\b(mochte|will|buchen)\b[^?]{0,30}\b(demo|prasentation)\b/],
  ['es', /\b(demostracion|demo)\b[^?]{0,40}\b(manana|reservar|quiero|quisiera)\b|\b(quiero|quisiera|reservar)\b[^?]{0,30}\b(demostracion|demo)\b/],
  ['nl', /\b(demo|demonstratie)\b[^?]{0,40}\b(morgen|boeken|wil|graag)\b|\b(wil|boeken)\b[^?]{0,30}\b(demo|demonstratie)\b/],
  ['it', /\b(demo|dimostrazione)\b[^?]{0,40}\b(domani|prenotare|vorrei|voglio)\b|\b(vorrei|voglio|prenotare)\b[^?]{0,30}\b(demo|dimostrazione)\b/],
  ['pt', /\b(demonstracao|demo)\b[^?]{0,40}\b(amanha|marcar|quero|gostaria)\b|\b(quero|gostaria|marcar)\b[^?]{0,30}\b(demonstracao|demo)\b/],
];
const EU_FEATURE_PATTERNS: Array<[EuLang, RegExp]> = [
  ['fr', /\b(fonctionnalites|fonctionnalite)\b/],
  ['de', /\b(funktionen|funktionalitat)\b/],
  ['es', /\b(funciones|funcionalidades)\b/],
  ['nl', /\b(functies|functionaliteiten)\b/],
  ['it', /\b(funzionalita)\b/],
  ['pt', /\b(funcionalidades)\b/],
];
const EU_EXCHANGE_PATTERNS: Array<[EuLang, RegExp]> = [
  ['fr', /\b(echanger|echange|retourner|remboursement)\b/],
  ['de', /\b(umtauschen|umtausch|ruckgabe|zuruckschicken|retoure)\b/],
  ['es', /\b(cambiar|cambio|devolucion|devolver)\b/],
  ['nl', /\b(ruilen|retourneren|terugsturen|omruilen)\b/],
  ['it', /\b(cambiare|cambio|reso|restituire)\b/],
  ['pt', /\b(trocar|troca|devolucao|devolver)\b/],
];
const EU_GREETING_PATTERNS: Array<[EuLang, RegExp]> = [
  ['fr', /^(bonjour|bonsoir|salut)\b/],
  ['de', /^(guten (tag|morgen|abend)|hallo)\b/],
  ['es', /^(hola|buenos dias|buenas tardes)\b/],
  ['nl', /^(goedemorgen|goedemiddag|goedenavond)\b/],
  ['it', /^(buongiorno|buonasera|ciao)\b/],
  ['pt', /^(ola|bom dia|boa tarde)\b/],
];

export function europeanTopicReply(
  message: string,
  getKb: () => string,
  companyName?: string,
): string | null {
  const m = euNormalize(message).trim();
  if (!m || m.length > 240) return null;
  // Pricing compounds belong to europeanPricingReply.
  if (EU_PRICE_PATTERNS.some(([, re]) => re.test(m))) return null;

  const greeting = EU_GREETING_PATTERNS.find(([, re]) => re.test(m));
  if (greeting && m.split(/\s+/).length <= 8
    && !/\b(demo|livraison|versand|envio|verzending|spedizione|fonctionnalites|funktionen|funciones|functies|funzionalita|funcionalidades)\b/.test(m)) {
    return EU_TOPIC_TEMPLATES[greeting[0]].greeting(companyName || '');
  }

  const demo = EU_DEMO_PATTERNS.find(([, re]) => re.test(m));
  if (demo) return EU_TOPIC_TEMPLATES[demo[0]].demo;

  const shipLang = euShipLang(m);
  const feature = EU_FEATURE_PATTERNS.find(([, re]) => re.test(m));
  const exchange = EU_EXCHANGE_PATTERNS.find(([, re]) => re.test(m));
  if (!shipLang && !feature && !exchange) return null;

  let kb = '';
  try { kb = getKb() || ''; } catch { kb = ''; }

  if (shipLang) {
    const ship = euShippingSentence(shipLang, kb);
    return ship || EU_TOPIC_TEMPLATES[shipLang].decline;
  }
  if (exchange) {
    const tpl = EU_TOPIC_TEMPLATES[exchange[0]];
    const days = kb.match(/exchange within\s+(\d+)\s+days/i)
      || kb.match(/(\d+)[- ]day exchange/i)
      || kb.match(/returns? within\s+(\d+)\s+days/i);
    if (days) return tpl.exchange(days[1]);
    if (/\b(exchange|returns?|refund)\b/i.test(kb)) return tpl.exchange(null);
    return tpl.decline;
  }
  if (feature) {
    const tpl = EU_TOPIC_TEMPLATES[feature[0]];
    const block = kb.split(/\n\s*\n/).find((b) => /^\[Features\]/i.test(b.trim()));
    const lines = block
      ? block.replace(/^\[Features\]\s*/i, '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 6)
      : [];
    if (lines.length > 0) return tpl.features(lines.join('; '));
    return tpl.decline;
  }
  return null;
}

/**
 * Brain168 (hunt 04:53 PKT 2026-12-25, leftover from 03:53 probe +
 * team1 04:32) — currency-conversion variants evaded the Brain49
 * conversion decline: its regex is singular-only ("us dollar",
 * "dirham"), has no NZD, and the SaaS plan path never reaches it.
 * "vest in US dollars" / "mat in NZD" / "vest in dirhams" silently
 * answered the A$ price as if that were the asked currency,
 * "Pro plan in British pounds" answered $49 with no note, "Can I
 * pay in US dollars?" canned-declined. Class fix, core-generic:
 * detect conversion / payment-currency asks (plural, code and
 * named forms, EN + Roman Urdu), bind the named plan/product in
 * THIS tenant's KB only, answer the listed price plus a
 * conversion-not-listed note — never an invented converted
 * amount. Same-currency asks and which-currency asks keep their
 * existing composers; compound second halves (shipping/demo/
 * refund/…) yield to the existing compound flows.
 */
const CURRENCY_FORMS: Array<[RegExp, string, string, string]> = [
  // [pattern, display label, listed-currency marker, ISO code]
  // Hunt 0253: identity is code = symbol = name (EUR = € =
  // euros, GBP = £ = British pounds/sterling, USD = US$ = US
  // dollars, AUD = A$ = Australian dollars) — a price already
  // listed in the asked currency is NOT a conversion.
  [/\b(us|u\.s\.|american)\s+dollars?\b|\busd\b/, 'US dollars', 'US$', 'USD'],
  [/\b(new zealand|nz|kiwi)\s+dollars?\b|\bnzd\b/, 'New Zealand dollars (NZD)', 'NZ$', 'NZD'],
  [/\b(canadian)\s+dollars?\b|\bcad\b/, 'Canadian dollars (CAD)', 'CA$', 'CAD'],
  [/\b(australian|aussie)\s+dollars?\b|\baud\b/, 'Australian dollars (AUD)', 'A$', 'AUD'],
  [/\b(british\s+)?pounds?(\s+sterling)?\b|\bsterling\b|\bgbp\b/, 'British pounds', '£', 'GBP'],
  [/\beuros?\b|\beur\b/, 'euros', '€', 'EUR'],
  [/\bdirhams?\b|\baed\b/, 'dirhams', 'AED', 'AED'],
  [/\briyals?\b|\bsar\b/, 'riyals', 'SAR', 'SAR'],
  [/\brupees?\b|\brupay\b|\bpkr\b|\binr\b/, 'rupees', 'Rs', 'PKR'],
  [/\byen\b|\bjpy\b/, 'yen', '¥', 'JPY'],
  [/\brand\b|\bzar\b/, 'rand', 'R', 'ZAR'],
  [/\b(swiss\s+)?francs?\b|\bchf\b/, 'francs', 'CHF', 'CHF'],
  [/\bhong kong\s+dollars?\b|\bhkd\b/, 'Hong Kong dollars (HKD)', 'HK$', 'HKD'],
];

/** ISO code of a listed price string, whatever form it takes
 * ("EUR 79.95", "€79.95", "GBP 45.00", "A$59.95", "$49"). */
function currencyCodeOfPrice(price: string): string {
  const token = String(price || '').trim()
    .match(/^(A\$|US\$|NZ\$|CA\$|HK\$|AUD|USD|EUR|GBP|NZD|CAD|AED|SAR|PKR|INR|JPY|ZAR|CHF|HKD|€|£|¥|Rs\.?|\$)/i)?.[1];
  if (!token) return '';
  const symbolCode: Record<string, string> = {
    'A$': 'AUD', 'US$': 'USD', 'NZ$': 'NZD', 'CA$': 'CAD', 'HK$': 'HKD',
    '€': 'EUR', '£': 'GBP', '¥': 'JPY', 'Rs': 'PKR', 'Rs.': 'PKR',
    // Bare '$' stays unknown: a $49 plan asked in US dollars
    // keeps its honest conversion note (brain175).
  };
  return symbolCode[token] || token.toUpperCase();
}

/**
 * Brain176 (live retest 11:38 PKT 2026-12-25) — currency/typo
 * product binding used head = LAST title token, so live-shape
 * titles never bound: "Dog Car Hammock Seat Cover" (head
 * "cover") was excluded and "hammock price in AUD" single-bound
 * the Cat Window Hammock; "Dog Cooling Vest — Wet, Wring &
 * Wear" (head "wear") was excluded and "vestt prcie in US
 * dollars" got only the generic conversion note, no listed
 * price; "Cat Water Fountain with Filter" (head "filter") hid
 * the 94.95 option behind the base fountain. Same class as the
 * main composer's bare-head tie (brain30/47): the head noun is
 * the last term of the name segment (before descriptor suffix
 * / "with …" qualifier, species/geo/colour suffixes popped),
 * and a named token that is SOME listed product's head binds
 * every product carrying it in its title — tied scores list
 * every option, never a silent single bind. A token unique to
 * one listed product also binds it ("filter"); qualifier-only
 * overlap ("dog bycicle") still binds nothing. Duplicate
 * records: same title at different prices both surface;
 * subset-title duplicates at the same price are one offer.
 * Core-generic, this tenant's KB only.
 */
type PricedProduct = { title: string; price: string; desc?: string };

/** Numeric amount of a listed price, currency marker ignored. */
function priceAmountOf(price: string): number {
  const n = parseFloat(String(price || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Currency0432 (hunt 03:53 PKT 2026-12-31): the same product
 * scanned twice, once keeping its currency marker and once
 * losing it ("XL Pet Cooling Mat — A$64.95" beside
 * "XL Pet Cooling Mat — $64.95"), read as two products and
 * forced a needless "konsa wala" clarifier. Same normalised
 * title + same amount is ONE offer whatever marker each record
 * carries; keep the tenant-currency record (majority explicit
 * code across this KB's priced products), else an explicit-code
 * record over a bare-$, else the first. Same title at genuinely
 * different amounts still surfaces both — that conflict is real.
 */
function dedupeCurrencySplitDuplicates(
  products: PricedProduct[],
): PricedProduct[] {
  const codeCounts = new Map<string, number>();
  for (const p of products) {
    const code = currencyCodeOfPrice(p.price);
    if (code) codeCounts.set(code, (codeCounts.get(code) || 0) + 1);
  }
  const tenantCode = [...codeCounts.entries()]
    .sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  const rank = (p: PricedProduct): number => {
    const code = currencyCodeOfPrice(p.price);
    if (tenantCode && code === tenantCode) return 2;
    return code ? 1 : 0;
  };
  const byKey = new Map<string, PricedProduct>();
  const order: string[] = [];
  for (const p of products) {
    const key = `${p.title.toLowerCase().replace(/\s+/g, ' ').trim()}|${priceAmountOf(p.price)}`;
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, p); order.push(key); continue; }
    if (rank(p) > rank(prev)) {
      // Keep the richer description whichever record wins.
      byKey.set(key, { ...p, desc: p.desc || prev.desc });
    } else if (!prev.desc && p.desc) {
      byKey.set(key, { ...prev, desc: p.desc });
    }
  }
  return order.map((k) => byKey.get(k) as PricedProduct);
}

function parsePricedProducts(kb: string): PricedProduct[] {
  const products: PricedProduct[] = [];
  // Brain185: same live chunk shape as the EU scan above —
  // blank lines are dropped by the upload normalizer, so a
  // blank-line block split saw only the first labelled title
  // in each chunk. Scan every labelled title (Product:/Service:/
  // Dish:/… and the "[Title] Price:" shape); price comes from
  // the segment up to the next labelled title.
  const titleMatches = [
    ...kb.matchAll(/(?:Product|Service|Dish|Course|Treatment|Item):\s*([^\n|]+)/gi),
    ...kb.matchAll(/(?:^|\n)\[([^\]]{3,120})\]\s*(?:Price:|Variant:)/gi),
  ].sort((a, b) => (a.index || 0) - (b.index || 0));
  for (let i = 0; i < titleMatches.length; i++) {
    const titleM = titleMatches[i];
    const segStart = titleM.index || 0;
    const segEnd = i + 1 < titleMatches.length
      ? (titleMatches[i + 1].index || kb.length) : kb.length;
    const block = kb.slice(segStart, segEnd);
    const priceM = block.match(/Price:\s*(AUD|A\$|USD|US\$|EUR|GBP|NZD|NZ\$|CAD|CA\$|\$|€|£)?\s*([\d][\d.,]*)/i);
    if (!priceM) continue;
    const title = titleM[1].trim();
    const cur = !priceM[1] || priceM[1] === '$' ? '$'
      : /^aud$/i.test(priceM[1]) ? 'A$'
      : /^usd$/i.test(priceM[1]) ? 'US$'
      : /^nzd$/i.test(priceM[1]) ? 'NZ$'
      : /^(eur|gbp|cad)$/i.test(priceM[1]) ? `${priceM[1].toUpperCase()} `
      : priceM[1];
    const price = `${cur}${priceM[2]}`;
    // Description segment for purpose halves (Currency0432):
    // unlabelled text in this product's own block, policy /
    // shipping lines excluded, best title-token overlap wins.
    const desc = block.split(/\n|\|/)
      .map((x) => x.replace(/^\[[^\]]*\]\s*/, '').trim())
      .filter((x) => x.length >= 25 && x.length <= 300
        && !/^(product|service|dish|course|treatment|item|price|variant|url|link|sku)\s*:/i.test(x)
        && !/\b(shipping|delivery|refund|return|exchange|warranty)\b/i.test(x)
        && !/https?:\/\//i.test(x))
      .sort((a, b) => {
        const overlap = (x: string) => title.toLowerCase()
          .split(/[^a-z0-9]+/).filter((t) => t.length >= 4
            && x.toLowerCase().includes(t)).length;
        return overlap(b) - overlap(a);
      })[0];
    products.push({ title, price, desc });
  }
  return dedupeCurrencySplitDuplicates(products);
}

const TITLE_TOKEN_STOP = new Set(['australia', 'australian', 'pet', 'the', 'for', 'with', 'pack']);
function titleTokensOf(title: string): string[] {
  return [...new Set(euNormalize(title).split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !TITLE_TOKEN_STOP.has(t)))];
}

const HEAD_SUFFIX_STOP = new Set([
  'dog', 'dogs', 'cat', 'cats', 'pet', 'pets', 'puppy', 'puppies',
  'kitten', 'kittens', 'australia', 'australian', 'au', 'uk', 'usa', 'us',
  'blue', 'yellow', 'grey', 'gray', 'black', 'white', 'red', 'pink',
  'green', 'mint', 'sky', 'orange', 'purple', 'brown', 'beige',
]);
function headTokenOf(title: string): string | null {
  const segment = (title || '')
    .split(/\s+[—–-]\s+|\s*\|\s*|:\s+|\s+\(/)[0]
    .split(/\s+with\s+/i)[0];
  const terms = titleTokensOf(segment);
  while (terms.length > 1
    && HEAD_SUFFIX_STOP.has(terms[terms.length - 1])) terms.pop();
  return terms[terms.length - 1] || null;
}

const QUALIFIER_TOKENS = new Set([
  'dog', 'dogs', 'cat', 'cats', 'pet', 'pets', 'puppy', 'puppies',
  'kitten', 'kittens', 'men', 'women', 'man', 'woman', 'kids', 'kid',
  'baby', 'adult',
]);

function scorePricedProducts(
  m: string,
  products: PricedProduct[],
  typoTokenFor: (word: string) => string | undefined,
  negatedAt: (idx: number, tokenLength: number) => boolean,
): Array<{ p: PricedProduct; score: number; typo: boolean }> {
  const heads = new Set(products.map((p) => headTokenOf(p.title)).filter(Boolean));
  const tokenCounts = new Map<string, number>();
  for (const p of products) {
    for (const t of titleTokensOf(p.title)) {
      tokenCounts.set(t, (tokenCounts.get(t) || 0) + 1);
    }
  }
  const scored: Array<{ p: PricedProduct; score: number; typo: boolean }> = [];
  for (const p of products) {
    const tokens = titleTokensOf(p.title);
    const head = headTokenOf(p.title);
    let score = 0;
    let typo = false;
    let eligible = false;
    for (const t of tokens) {
      const exactIdx = m.search(new RegExp(`\\b${t}\\b`));
      const typoTok = exactIdx < 0 ? typoTokenFor(t) : undefined;
      const idx = exactIdx >= 0 ? exactIdx
        : typoTok ? m.search(new RegExp(`\\b${typoTok}\\b`)) : -1;
      if (idx < 0 || negatedAt(idx, exactIdx >= 0 ? t.length : (typoTok || '').length)) continue;
      score += 1;
      if (exactIdx < 0) typo = true;
      if (t === head || heads.has(t)
        || (tokenCounts.get(t) === 1 && !QUALIFIER_TOKENS.has(t))) {
        eligible = true;
      }
    }
    if (!eligible) continue;
    // Bundle/pack titles share the single's tokens ("Cooling Vest
    // + Bandana Bundle" vs "vest") — bind them only when asked.
    if (/\b(bundle|pack|kit|combo)\b/i.test(p.title)
      && !/\b(bundle|pack|kit|combo)\b/.test(m)) score -= 2;
    if (score > 0) scored.push({ p, score, typo });
  }
  return scored;
}

function tiedPricedProducts(
  scored: Array<{ p: PricedProduct; score: number; typo: boolean }>,
): PricedProduct[] {
  const top = Math.max(...scored.map((s) => s.score));
  const tied = [...new Map(scored.filter((s) => s.score === top)
    .map((s) => [`${s.p.title.toLowerCase()}|${s.p.price}`, s.p])).values()];
  // Subset-title duplicates at the same price are one offer
  // ("Dog Cooling Vest Australia" beside "Dog Cooling Vest —
  // Wet, Wring & Wear", both A$59.95), not an ambiguity.
  const byTokens = [...tied].sort(
    (a, b) => titleTokensOf(a.title).length - titleTokensOf(b.title).length);
  const kept: PricedProduct[] = [];
  for (const p of byTokens) {
    const pTokens = new Set(titleTokensOf(p.title));
    // Currency0432: same amount under a different marker is the
    // same offer too ("…Vest Australia" A$59.95 beside "…Vest"
    // $59.95) — amount equality, not price-string equality. An
    // explicit-currency record replaces a bare-$ one.
    const dupIdx = kept.findIndex((q) => priceAmountOf(q.price) === priceAmountOf(p.price)
      && titleTokensOf(q.title).every((t) => pTokens.has(t)));
    if (dupIdx < 0) kept.push(p);
    else if (!currencyCodeOfPrice(kept[dupIdx].price)
      && currencyCodeOfPrice(p.price)) kept[dupIdx] = p;
  }
  return tied.filter((p) => kept.includes(p));
}

export function currencyConversionReply(
  message: string,
  getKb: () => string,
): string | null {
  const m = euNormalize(message).trim();
  if (!m || m.length > 240) return null;
  const hit = CURRENCY_FORMS.find(([re]) => re.test(m));
  if (!hit) return null;
  const [, label, marker, askedCode] = hit;
  // Conversion/payment context only — a bare currency mention
  // ("I have 50 dirhams") is not a conversion ask.
  const curSrc = hit[0].source;
  const context = new RegExp(
    `\\b(in|to|into|pay|paying|convert|conversion|price|pricing|cost|costs|how much|charge|charged)\\b[^?]{0,40}(?:${curSrc})`
    + `|(?:${curSrc})\\b[^?]{0,25}\\b(mein|me|kitna|kitni|kitne|hai|batao)\\b`
    + `|\\b(kitna|kitni|kitne|qeemat|price)\\b[^?]{0,40}(?:${curSrc})`,
  );
  // Brain175: typo'd intent ("how mcuh vestt euros?") is the same
  // conversion context; exact context above is unchanged.
  const msgTokens = m.split(/[^a-z0-9]+/).filter(Boolean);
  const typoIntent = msgTokens.some((t) => t.length >= 4
    && ['price', 'pricing', 'plan', 'month', 'monthly', 'much', 'cost']
      .some((w) => oneEdit(t, w)));
  if (!context.test(m) && !typoIntent) return null;
  // Which-currency ask ("dollars or rupees?") keeps its composer.
  if (/\b(dollars?|rupees?|aud|pounds?|euros?)\b[^?]{0,20}\b(or|ya)\b[^?]{0,20}\b(dollars?|rupees?|aud|pounds?|euros?)\b/.test(m)) return null;
  // Compound second half belongs to the existing compound flows.
  if (/\b(shipping|delivery|demo|refund|exchange|return|book|booking|appointment|trial|cancel|warranty|size|stock)\b/.test(m)) return null;
  // Brain1153: a two-named-item compare ("men cotton shirt aur
  // women cotton shirt ki price mein kitna farq hai") is the
  // totals composer's shape — the tied-ambiguity list here
  // asked "konsa wala" about two products the visitor had
  // already named with their qualifiers.
  if (/\b(farq|difference)\b/.test(m)) return null;

  let kb = '';
  try { kb = getKb() || ''; } catch { kb = ''; }
  if (!kb) return null;
  const ru = /\b(kitna|kitni|kitne|mein|hai|batao|qeemat|chahiye)\b/.test(m);

  // Plan prices in this tenant's KB: "Pro $49/month" shapes only.
  const plans = new Map<string, string>();
  for (const pm of kb.matchAll(/\b(Free|Starter|Pro|Advanced)\b[^$\n]{0,24}\$\s*([\d][\d.,]*)\s*\/\s*month/gi)) {
    const name = pm[1][0].toUpperCase() + pm[1].slice(1).toLowerCase();
    if (!plans.has(name)) plans.set(name, `$${pm[2]}`);
  }
  // Priced product blocks in this tenant's KB.
  const products = parsePricedProducts(kb);

  const listedCurrency = products[0]?.price.match(/^(A\$|US\$|NZ\$|CA\$|HK\$|AUD|USD|EUR|GBP|NZD|CAD|AED|SAR|PKR|JPY|ZAR|CHF|HKD|€|£|¥|\$)/i)?.[1]
    || (plans.size > 0 ? '$' : '');
  // Hunt 0253: same-currency identity by ISO code, per bound
  // item — "EUR 79.95" asked in euros and "GBP 45.00" asked in
  // pounds previously read as foreign because the listed marker
  // regex only knew symbols, so a conversion disclaimer was
  // appended to a price already in the asked currency.
  const listedCode = products[0] ? currencyCodeOfPrice(products[0].price) : '';
  const sameCurrency = !!listedCode && listedCode === askedCode;
  const conversionNote = ru
    ? `${label} mein conversion yahan listed nahi hai, is liye main exchange rate ka andaza nahi lagaunga — checkout par jo currency listed hai wahi lagegi.`
    : `A conversion to ${label} is not listed here, so I will not guess an exchange rate — the currency listed at checkout is the one that applies.`;
  const note = sameCurrency ? '' : conversionNote;
  const suffix = note ? ` ${note}` : '';
  // Per-item suffix: in a mixed-currency KB the bound item's own
  // currency decides, not the first product in the dump.
  const suffixFor = (price: string) =>
    (currencyCodeOfPrice(price) === askedCode ? '' : ` ${conversionNote}`);
  // Real words one edit from a plan/product/intent word must
  // never fuzzy-bind ("started paying in euros", "best in
  // euros", "advance payment in euros").
  const TYPO_STOP = new Set(['started', 'advance', 'best', 'rest', 'west',
    'next', 'mate', 'free', 'plans', 'prices']);
  const typoTokenFor = (word: string): string | undefined => (word.length >= 3
    ? msgTokens.find((t) => t.length >= 4 && !TYPO_STOP.has(t) && fuzzyTokenMatch(t, word))
    : undefined);
  // Negation binds only its own clause: "not Starter, the Pro
  // paln in euros" negates Starter, not Pro.
  const negatedAt = (idx: number, tokenLength: number) => negatedTokenAt(m, idx, tokenLength);

  // Named plan binding. Brain175: exact-or-one-edit plan name
  // ("Advnaced paln in euros", "Strater in pounds"), and the
  // currency context itself is intent enough — "Starter for
  // 3000 chats in euros" (Berlin probe) and "Pro in euros?"
  // named the plan but carried no plan/price word, so only the
  // generic note answered. Negated plans never bind; two named
  // plans ("Pro vs Starter in euros") both list.
  const namedPlans: Array<{ name: string; price: string; typo: boolean }> = [];
  for (const [name, price] of plans) {
    const lower = name.toLowerCase();
    const exactIdx = m.search(new RegExp(`\\b${lower}\\b`));
    const typoTok = exactIdx < 0 && lower.length >= 4 ? typoTokenFor(lower) : undefined;
    const idx = exactIdx >= 0 ? exactIdx
      : typoTok ? m.search(new RegExp(`\\b${typoTok}\\b`)) : -1;
    if (idx < 0 || negatedAt(idx, exactIdx >= 0 ? lower.length : (typoTok || '').length)) continue;
    namedPlans.push({ name, price, typo: exactIdx < 0 });
  }
  if (namedPlans.length > 0) {
    const anyTypo = typoIntent || namedPlans.some((x) => x.typo);
    if (sameCurrency && !anyTypo
      && /\b(plan|pricing|price|cost|month|monthly)\b/.test(m)) return null;
    if (namedPlans.length > 1) {
      const list = namedPlans.map((x) => `${x.name} ${x.price}/month`).join(', ');
      return ru
        ? `Yahan listed plan prices ye hain: ${list}.${suffixFor('$1')}`
        : `The plan prices listed here are: ${list}.${suffixFor('$1')}`;
    }
    const { name, price } = namedPlans[0];
    return ru
      ? `${name} plan ki listed price ${price}/month hai.${suffixFor(price)}`
      : `The ${name} plan is listed at ${price}/month.${suffixFor(price)}`;
  }

  // Named product binding, negation-aware ("not the vest, the mat").
  // Brain173: dog/cat are qualifiers, not stop words — "cat
  // hammock in US dollars" bound the Dog Car Hammock because cat
  // was stopped and the head-only tie went to first-in-KB. A
  // bare shared head ("hammock in euros") now names every tied
  // listed option instead of silently binding one. Brain175:
  // exact-or-one-edit binding, qualifier-only overlap ("dog
  // bycicle in euros") never binds. Brain176: head is the name
  // segment's last term, not the title's last token (see
  // scorePricedProducts), and an ambiguous same-currency ask
  // ("hammock price in AUD") lists its options here instead of
  // yielding downstream, where it single-bound live.
  const scored = scorePricedProducts(m, products, typoTokenFor, negatedAt);
  if (scored.length > 0) {
    const tied = tiedPricedProducts(scored);
    if (tied.length > 1) {
      const list = tied.slice(0, 6).map((p) => `${p.title} — ${p.price}`).join('; ');
      const prefix = tied.every((p) => currencyCodeOfPrice(p.price) === askedCode)
        ? (ru ? `Yahan prices ${label} mein listed hain. ` : `Prices are listed in ${label}. `)
        : '';
      return ru
        ? `${prefix}Is naam par yahan ${tied.length} products listed hain: ${list}. Konsa wala keh rahe hain?${tied.every((p) => currencyCodeOfPrice(p.price) === askedCode) ? '' : suffix}`
        : `${prefix}${tied.length} products are listed under that name here: ${list}. Which one did you mean?${tied.every((p) => currencyCodeOfPrice(p.price) === askedCode) ? '' : suffix}`;
    }
    const best = tied[0];
    return ru
      ? `${best.title} ki listed price ${best.price} hai.${suffixFor(best.price)}`
      : `The ${best.title} is listed at ${best.price}.${suffixFor(best.price)}`;
  }

  // No named item ("Can I pay in US dollars?", "plan prices in
  // dirhams?"): state the listed currency honestly, list this
  // tenant's plans when it is a plan-pricing ask.
  if (plans.size > 0 && (/\b(plans?|pricing|prices?)\b/.test(m)
    // Typo generic only on plural/list words: singular "paln"
    // after an unknown name ("Enterprise paln in euros") must
    // not dump every plan price.
    || msgTokens.some((t) => ['plans', 'pricing', 'prices']
      .some((w) => oneEdit(t, w))))) {
    if (sameCurrency && !typoIntent) return null;
    const list = [...plans.entries()].map(([n, p]) => `${n} ${p}/month`).join(', ');
    return ru
      ? `Yahan listed plan prices ye hain: ${list}.${suffix}`
      : `The plan prices listed here are: ${list}.${suffix}`;
  }
  if (!listedCurrency || sameCurrency) return null;
  return ru
    ? `Yahan prices ${listedCurrency} mein listed hain. ${note}`
    : `Prices here are listed in ${listedCurrency}. ${note}`;
}

/**
 * Brain174 (hunt 09:53 PKT 2026-12-25) — closing turns and typo'd
 * price asks canned-declined live: "ok thanks, thats all" and
 * homepage "how mcuh is the Pro paln per mnth?" (Pro $49/month).
 * Class fix, core-generic:
 *  1. Whole-message closing ack: every token must be closing
 *     vocabulary and a closing signal must be present, so a
 *     closing+question compound ("thanks, but Pro paln prcie?")
 *     still answers the question downstream. Typo thanks forms
 *     (thnks/thnx/thanx) and Roman Urdu closes (shukriya bas,
 *     aur kuch nahi, bas itna hi) included.
 *  2. Bounded typo tolerance for price asks: a token one edit
 *     (substitution, insertion, deletion or transposition) from an
 *     intent word (price/plan/month/much/cost/qeemat/kitna), a
 *     listed plan name, or a priced KB product-title token binds
 *     that plan/product in THIS tenant's KB only. Exact-word asks
 *     keep their existing composers (this fires only when a typo'd
 *     token is present); nothing binding returns null so typo'd
 *     out-of-scope / unknown product / unknown plan still gets the
 *     existing honest decline, never a fuzzy wrong price. Tied
 *     same-head products list every option (Brain173 parity),
 *     negated tokens never bind, quantity/currency/compound asks
 *     yield to their existing flows.
 */
const CLOSING_VOCAB = new Set((
  // Brain177: laughter/nice prefixes ("haha thanks thats all")
  // are closing vocabulary too — the signal requirement below
  // still keeps pure laughter ("haha nice") out of the close.
  'haha hehe lol lmao nice '
  + 'ok okay alright thanks thank you thnks thnx thanx thx ty thats that is it all for now '
  + 'bye goodbye shukriya shukria bas buss aur kuch nahi nahin itna hi needed need i '
  + 'great perfect got theek hai ji bhai so much a lot very helpful madad ho gayi gaya '
  + 'samajh chalo phir milte hain take care see later good night no but welcome glad '
  // 01:53 PKT 2026-12-26: "acha theek hai shukriya, bas yehi
  // poochna tha" canned-declined — acha/yehi/poochna/tha were in
  // no closing vocabulary. Acknowledgement/closing discourse
  // words only (EN + Roman Urdu + fr/de/es/it/pt/nl thanks/bye):
  // a closing signal is still required and EVERY token must be
  // in this set, so thanks+facet compounds (price/shipping/
  // product words are deliberately absent) still fall through
  // and answer the facet.
  + 'acha accha yehi yahi yeh ye poochna puchna janna tha thi sirf chahiye mujhe '
  + 'bohat boht bahut bht khushi meherbani zaroor bilkul sahi wah zabardast '
  + 'wanted want ask asking question questions nothing else sorted cheers to the a an '
  + 'appreciate appreciated awesome amazing wonderful lovely brilliant superb '
  + 'merci beaucoup tout au revoir c est '
  + 'vielen dank das ist alles tschuss '
  + 'muchas gracias eso es todo adios '
  + 'grazie mille arrivederci '
  + 'muito obrigado obrigada isso e tudo '
  + 'bedankt dat is alles'
).split(/\s+/));
const CLOSING_SIGNAL = /\b(thanks|thank|thnks|thnx|thanx|thx|bye|goodbye|shukriya|shukria|cheers|merci|gracias|danke|dank|grazie|obrigado|obrigada|bedankt)\b|\bthats (?:all|it)\b|\bbas itna hi\b|\baur kuch nahi\b|\bbas yehi\b|\bnothing else\b|\ball sorted\b/;
export function closingReply(message: string): string | null {
  const raw = (message || '').trim();
  if (!raw || raw.length > 100 || /\?/.test(raw)) return null;
  const m = raw.toLowerCase().replace(/['’]/g, '').replace(/[!.,;:]+/g, ' ').trim();
  if (!CLOSING_SIGNAL.test(m)) return null;
  const tokens = m.split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 12) return null;
  if (!tokens.every((t) => CLOSING_VOCAB.has(t))) return null;
  // Reply in the visitor's language (supported-language thanks/
  // closing forms above); no facts, no decline, brief ack only.
  if (/\b(merci|revoir)\b/.test(m)) {
    return 'Avec plaisir — merci a vous ! N hesitez pas a revenir si vous avez une autre question. Prenez soin de vous.';
  }
  if (/\b(danke|tschuss)\b/.test(m)) {
    return 'Sehr gern geschehen — vielen Dank! Melden Sie sich jederzeit, wenn Sie noch etwas wissen moechten. Alles Gute!';
  }
  if (/\b(gracias|adios)\b/.test(m)) {
    return 'Con mucho gusto — gracias a usted! Escribanos cuando quiera si necesita algo mas. Cuidese mucho.';
  }
  if (/\b(grazie|arrivederci)\b/.test(m)) {
    return 'Con piacere — grazie a lei! Ci scriva pure quando vuole se le serve altro. A presto!';
  }
  if (/\b(obrigado|obrigada)\b/.test(m)) {
    return 'Com todo o gosto — muito obrigado! Fale connosco quando quiser se precisar de mais alguma coisa. Cuide-se!';
  }
  if (/\b(bedankt)\b/.test(m)) {
    return 'Graag gedaan — bedankt! Stuur gerust een bericht als u nog iets wilt weten. Tot ziens!';
  }
  if (/\b(shukriya|shukria|bas|nahi|nahin|itna|madad|samajh|theek|chalo|phir|acha|accha|yehi|poochna|janna|chahiye)\b/.test(m)) {
    return 'Boht khushi hui madad karke — shukriya! Jab bhi kuch aur janna ho, bata dein, main yahan hoon. Khayal rakhein.';
  }
  return "You're welcome — glad I could help. Take care, and message me anytime if you need anything else.";
}

/** One-edit check: substitution, insertion, deletion, transposition. */
function oneEdit(a: string, b: string): boolean {
  if (a === b) return false;
  const la = a.length; const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (la === lb) {
    const diff: number[] = [];
    for (let i = 0; i < la; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1
      && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [short, long] = la < lb ? [a, b] : [b, a];
  let i = 0; let j = 0; let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) { i++; j++; }
    else if (!skipped) { skipped = true; j++; }
    else return false;
  }
  return true;
}

/**
 * 01:53 PKT 2026-12-26: "kulng vest kee qeemat kitny hai aur
 * delivry muft hai kya?" — kulng is a phonetic respelling of
 * cooling (Roman Urdu ear-spelling), far beyond one edit, so the
 * vest price never bound. Phonetic-lite skeleton: fold the
 * sound-equivalent letters (c/q->k, ph->f, v->w, z->s), drop
 * vowels after the first letter, collapse repeats. kulng and
 * cooling both skeletonise to klng; hedphones/headphones to
 * hdfns; harnes/harness to hrns. Bounded: both tokens >=4
 * chars, skeleton >=3, real-word stop list (west/best/rest…)
 * never fuzzy-binds, and binding still requires the matched
 * token to be a head/unique title token of a priced product in
 * THIS tenant's KB (scorePricedProducts) — a skeleton collision
 * alone binds nothing.
 */
function phoneticSkeleton(token: string): string {
  const folded = token.toLowerCase()
    .replace(/ph/g, 'f').replace(/ck/g, 'k')
    .replace(/[cq]/g, 'k').replace(/v/g, 'w').replace(/z/g, 's')
    .replace(/x/g, 'ks');
  if (!folded) return '';
  const rest = folded.slice(1).replace(/[aeiouy]/g, '');
  return (folded[0] + rest).replace(/(.)\1+/g, '$1');
}
const FUZZY_STOP = new Set(['started', 'advance', 'best', 'rest', 'west',
  'next', 'mate', 'free', 'plans', 'prices', 'calling',
  // Intent/discourse tokens never fuzzy-bind a title token:
  // kitna and cotton share the ktn skeleton, which bound a
  // T-shirt to "shipping charge kitna hai?".
  'price', 'pricing', 'plan', 'month', 'monthly', 'much', 'cost',
  'qeemat', 'kitna', 'kitni', 'kitne', 'kya', 'hai', 'hain', 'aur',
  'batao', 'what', 'when', 'where', 'which', 'shipping', 'delivery',
  'charge', 'charges', 'muft', 'chahiye', 'bata', 'theek',
  // Vertical1953: material-value words are attribute asks,
  // never typo price intent — "cotton" skeleton-matches
  // "kitna" (ktn), so "dress ka kapra cotton hai?" read as a
  // typo price ask and quoted only the price, dropping the
  // material facet entirely.
  'cotton', 'linen', 'polyester', 'nylon', 'wool', 'silk',
  'denim', 'velvet', 'satin', 'chiffon', 'rayon', 'viscose',
  'leather', 'mesh', 'fabric', 'kapra', 'kapde']);
function fuzzyTokenMatch(token: string, word: string): boolean {
  if (token === word || FUZZY_STOP.has(token)) return false;
  // Brain0353 (live probe #16): "oak dining table" on the
  // electronics tenant bound USB-C Cable — "table" is a real
  // product noun one substitution from "cable", and a cross-
  // tenant ask must decline honestly, never bind a sibling by
  // spelling distance. A one-edit match that changes the first
  // letter (beyond the phonetic folds c/q/k, v/w, z/s) of a
  // short token is a different word, not a typo: legit typo
  // shapes keep the first letter (vestt, cabel, prcie) or ride
  // the phonetic skeleton below (kulng, hedfones).
  if (oneEdit(token, word)) {
    const foldFirst = (t: string) => t[0]
      .replace(/[cq]/, 'k').replace(/v/, 'w').replace(/z/, 's');
    if (token.length <= 6 && word.length <= 6
      && foldFirst(token) !== foldFirst(word)) return false;
    return true;
  }
  if (token.length < 4 || word.length < 4) return false;
  const sk = phoneticSkeleton(token);
  return sk.length >= 3 && sk === phoneticSkeleton(word);
}

/**
 * Negation for a matched token at idx: pre-position ("not the
 * vestt, …", "nahi …") and Roman Urdu post-position ("kulng vest
 * nahi, kulng mat …") within the same clause. Shared by the
 * typo-pricing and currency composers.
 */
function negatedTokenAt(m: string, idx: number, tokenLength: number): boolean {
  const clauseBefore = m.slice(0, idx).split(/[,;\u2014\u2013]|\bbut\b/).pop() || '';
  if (/\b(not|no|never|nahi|nahin)\b[^?]{0,25}$/.test(clauseBefore)) return true;
  const after = m.slice(idx + tokenLength).split(/[,;\u2014\u2013]|\bbut\b|\baur\b/)[0] || '';
  return /^\s+(?:\w+\s+)?(?:nahi|nahin|not)\b/.test(after);
}

const TYPO_INTENT = ['price', 'pricing', 'plan', 'plans', 'month', 'monthly', 'much', 'cost', 'qeemat', 'kitna', 'kitni', 'kitne'];

export function typoPricingReply(
  message: string,
  getKb: () => string,
): string | null {
  const m = euNormalize(message).trim();
  if (!m || m.length > 200) return null;
  // Compound / other-flow asks keep their existing composers
  // (fuzzy forms of those words yield too). Shipping/delivery is
  // the exception: the live compound composer answered shipping
  // and dropped the misspelled-product price, so a shipping
  // facet here is answered from this KB beside the price below.
  const earlyTokens = m.split(/[^a-z0-9]+/).filter(Boolean);
  const compoundWords = ['demo', 'book', 'booking', 'appointment', 'trial', 'cancel',
    'refund', 'exchange', 'order', 'buy', 'stock', 'warranty', 'annual', 'yearly',
    'year', 'saving', 'discount', 'salana', 'saal', 'dollar', 'dollars', 'euro',
    'euros', 'pound', 'pounds', 'dirham', 'dirhams', 'rupee', 'rupees',
    'usd', 'eur', 'gbp', 'aud', 'nzd',
    // Sup1032: accessible parking keeps its own facet in the
    // full chain — never a generic parking suffix here.
    'accessible',
    // Hunt1553: efficacy/proof asks keep their typed facet —
    // "garmi mein vest kitna effective hai, koi proof hai" on a
    // duplicate-vest KB read kitna as typo-pricing intent and
    // answered a 2-product clarifier, dropping proof entirely.
    'effective', 'efficacy', 'proof', 'proven', 'asar', 'fayda'];
  if (earlyTokens.some((t) => compoundWords.includes(t)
    || (t.length >= 4 && compoundWords.some((w) => w.length >= 5 && fuzzyTokenMatch(t, w))))) return null;
  // Brain1153: compare/farq asks yield to the totals composer
  // (see currency intercept) — "cotton" skeleton-matches
  // "kitna", so an exact men-vs-women shirt compare read as a
  // typo ask and listed both as an ambiguity.
  if (/\b(farq|difference)\b/.test(m)) return null;
  const shippingAsk = earlyTokens.some((t) => t === 'shipping' || t === 'delivery'
    || fuzzyTokenMatch(t, 'shipping') || fuzzyTokenMatch(t, 'delivery'));
  // Quantity totals keep the quantity flow; never answer a
  // single price for a multi-unit ask.
  if (/\b([2-9]|\d{2,}|two|three|four|five|six|seven|eight|nine|ten|total)\b/.test(m)) return null;
  const tokens = m.split(/[^a-z0-9]+/).filter(Boolean);
  const exactIntent = tokens.some((t) => TYPO_INTENT.includes(t));
  // An exact intent word is not a typo of another ("plans" is
  // one edit from "plan" — that hijacked quantity asks).
  const typoIntent = tokens.some((t) => t.length >= 4 && !TYPO_INTENT.includes(t)
    && TYPO_INTENT.some((w) => fuzzyTokenMatch(t, w)));
  if (!exactIntent && !typoIntent) return null;

  let kb = '';
  try { kb = getKb() || ''; } catch { kb = ''; }
  if (!kb) return null;
  const ru = /\b(kya|hai|hain|batao|bata|ki|ka|ke|qeemat|kitna|kitni|chahiye)\b/.test(m);
  // Shipping facet beside the price, from this tenant's KB only.
  const shipSuffix = !shippingAsk ? ''
    : /free shipping|shipping is free/i.test(kb)
      ? (ru ? ' Delivery muft hai — free shipping yahan listed hai.' : ' Shipping is free, as listed here.')
      : (() => {
          const line = kb.split(/(?<=[.!])\s+|\n/)
            .map((x) => x.replace(/^\[[^\]]*\]\s*/, '').trim())
            .find((x) => /\b(shipping|delivery)\b/i.test(x)
              && /(\$|€|£|charge|cost|fee)/i.test(x) && x.length <= 160);
          return line
            ? (ru ? ` Shipping ke baray mein yahan ye listed hai: ${line}` : ` On shipping, this is listed here: ${line}`)
            : (ru ? ' Shipping ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.'
              : ' Shipping details are not listed here, so I will not guess.');
        })();
  // Sup1032: venue-amenity facet beside the price, from this
  // tenant's KB only (shipping-suffix precedent above).
  // "parking" fuzzy-matches "pricing", so a price+parking
  // compound ("Margherita Pizza ki price kya hai aur parking
  // hai kya?") read as a typo-pricing ask and exited
  // price-only before the compound completion could add the
  // listed parking half; a typo'd product beside Wi-Fi is
  // the same dropped-amenity class. A product's parking noun
  // (sensor/brake/camera) never suffixes.
  const amenityLine1032 = (nounRe: RegExp, evidenceRe: RegExp): string | null =>
    kb.split(/(?<=[.!])\s+|\n/)
      .map((x) => x.replace(/^\[[^\]]*\]\s*/, '').trim().replace(/[.:]+$/, ''))
      .find((x) => nounRe.test(x) && evidenceRe.test(x)
        && !/\b(sensor|brake|camera|ultrasonic|toy)\b/i.test(x)
        && !/^(product|service|dish|price|variant):/i.test(x)
        && x.length >= 8 && x.length <= 260) || null;
  const parkingAsk1032 = (earlyTokens.includes('parking')
    || /\b(gaari|gari)(\s+\w+){0,2}\s+khari\b/.test(m))
    && !/\bparking\s+(sensor|sensors|brake|camera|light|lights|toy|mat|disc|disk)\b/.test(m);
  const wifiAsk1032 = earlyTokens.includes('wifi')
    && /\b(hai|yahan|free|available|included|password|speed)\b/.test(m);
  const amenitySuffix1032 = [
    parkingAsk1032
      ? (() => {
          const line = amenityLine1032(/\b(parking|car park)\b/i,
            /\b(free|paid|available|spaces?|guests?|customers?|behind|outside|street|on-?site|nearby|included|valet|charges?|per hour)\b|\bno parking\b/i);
          return line
            ? (ru ? ` Parking ke baray mein ye listed hai: ${line}.`
              : ` On parking, this is listed: ${line}.`)
            : (ru ? ' Parking yahan listed nahi hai, is liye main andaza nahi lagaunga.'
              : ' Parking is not listed here, so I will not guess.');
        })()
      : '',
    wifiAsk1032
      ? (() => {
          const line = amenityLine1032(/\bwi-?fi\b/i,
            /\b(free|available|included|guests?|customers?|rooms?|throughout|high-?speed|gigabit|mbps|password)\b|\bno wi-?fi\b/i);
          return line
            ? (ru ? ` Wi-Fi ke baray mein ye listed hai: ${line}.`
              : ` On Wi-Fi, this is listed: ${line}.`)
            : (ru ? ' Wi-Fi yahan listed nahi hai, is liye main andaza nahi lagaunga.'
              : ' Wi-Fi is not listed here, so I will not guess.');
        })()
      : '',
  ].join('');

  // Plan prices in this tenant's KB: "Pro $49/month" shapes only.
  const plans = new Map<string, string>();
  for (const pm of kb.matchAll(/\b(Free|Starter|Pro|Advanced)\b[^$\n]{0,24}\$\s*([\d][\d.,]*)\s*\/\s*month/gi)) {
    const name = pm[1][0].toUpperCase() + pm[1].slice(1).toLowerCase();
    if (!plans.has(name)) plans.set(name, `$${pm[2]}`);
  }
  if (plans.size > 0) {
    // Hunt 0253: bind the FIRST/asked plan by mention position,
    // never KB order — "pro plann ki price…, aur starter se
    // zyada kya milta hai?" answered Starter because Starter
    // precedes Pro in the pricing line and its exact token
    // matched first in Map iteration. A two-plan comparison ask
    // yields to the comparison composer + compound completion,
    // which state both plans and the listed difference.
    const mentioned: Array<{ name: string; price: string; idx: number; typo: boolean }> = [];
    for (const [name, price] of plans) {
      const lower = name.toLowerCase();
      const exactIdx = tokens.indexOf(lower);
      const typoIdx = lower.length >= 4
        ? tokens.findIndex((t) => fuzzyTokenMatch(t, lower)) : -1;
      const idx = exactIdx >= 0 ? exactIdx : typoIdx;
      if (idx < 0) continue;
      if (negatedTokenAt(m, m.indexOf(tokens[idx]), tokens[idx].length)) continue;
      mentioned.push({ name, price, idx, typo: exactIdx < 0 });
    }
    mentioned.sort((a, b) => a.idx - b.idx);
    if (mentioned.length >= 2
      && /\b(zyada|extra|more|farq|difference|compare|comparison|versus|vs\.?|milta|milti|milega|included|features?|better|behtar|konsa|what do i get)\b/.test(m)) {
      return null;
    }
    const firstPlan = mentioned[0];
    if (firstPlan) {
      // Fire only on a typo somewhere; exact asks already work.
      if (!firstPlan.typo && !typoIntent) return null;
      return ru
        ? `${firstPlan.name} plan ki listed price ${firstPlan.price}/month hai.${shipSuffix}${amenitySuffix1032} Aur kuch janna hai to bata dein.`
        : `The ${firstPlan.name} plan is ${firstPlan.price}/month, as listed here.${shipSuffix}${amenitySuffix1032} Anything else you'd like to know?`;
    }
  }

  // Priced product blocks in this tenant's KB. Brain176: same
  // head/binding rules as the currency composer — descriptor
  // suffixes and mid-title heads ("Dog Cooling Vest — Wet,
  // Wring & Wear", "Dog Car Hammock Seat Cover") must bind,
  // qualifier-only overlap ("dog bycicle") must not.
  const products = parsePricedProducts(kb);
  if (products.length === 0) return null;

  const negatedAt = (idx: number, tokenLength: number) => negatedTokenAt(m, idx, tokenLength);
  const scored = scorePricedProducts(
    m, products,
    (t) => (t.length >= 3
      ? tokens.find((tok) => tok.length >= 4 && fuzzyTokenMatch(tok, t)) : undefined),
    negatedAt,
  );
  if (scored.length === 0) return null;
  // Fire only on a typo somewhere; exact asks already work.
  if (!typoIntent && !scored.some((x) => x.typo)) return null;
  const tied = tiedPricedProducts(scored);
  if (tied.length > 1) {
    const list = tied.slice(0, 6).map((p) => `${p.title} — ${p.price}`).join('; ');
    return ru
      ? `Is naam par yahan ${tied.length} products listed hain: ${list}.${shipSuffix}${amenitySuffix1032} Konsa wala keh rahe hain?`
      : `${tied.length} products are listed under that name here: ${list}.${shipSuffix}${amenitySuffix1032} Which one did you mean?`;
  }
  const best = tied[0];
  // Currency0432: a purpose half ("yeh garmi mein dog ko thanda
  // rakhne ke liye hai na?") beside the price ask was dropped —
  // quote this product's listed description when the KB has
  // one, else say plainly it is not listed. Purpose phrasing
  // only; a plain price ask gains no suffix.
  const purposeAsk = /\b(ke liye|kis liye|kis kaam|kaam aata|kaam hai|thanda rakh|garam rakh|used for|use hota|what is it for|whats it for|purpose)\b/.test(m);
  const purposeSuffix = !purposeAsk ? ''
    : best.desc
      ? (ru ? ` Istemaal ke baray mein yahan ye listed hai: ${best.desc.replace(/[.\s]+$/, '')}.`
        : ` On what it is for, this is listed here: ${best.desc.replace(/[.\s]+$/, '')}.`)
      : (ru ? ' Is ke istemaal ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.'
        : ' What it is for is not listed here, so I will not guess.');
  return ru
    ? `${best.title} ki listed price ${best.price} hai.${purposeSuffix}${shipSuffix}${amenitySuffix1032} Aur kuch janna hai to bata dein.`
    : `The ${best.title} is listed at ${best.price}.${purposeSuffix}${shipSuffix}${amenitySuffix1032} Anything else you'd like to know?`;
}

export function brain164Reply(
  message: string,
  profile?: { companyName?: string; businessType?: string; business_type?: string; industry?: string },
  getKb?: () => string,
): string | null {
  // Brain183: emergency/safety guidance (severe pain/swelling/
  // bleeding/fever/chest pain/allergic reaction) — KB guidance
  // quote + urgent steer + capture, canned decline kabhi nahi.
  // Pet heat pehle (us ka cooling guidance mehfooz), phir ye.
  const urgent = petHeatEmergencyReply(message)
    || emergencyGuidanceReply(message, profile, getKb)
    || otherCustomerDataReply(message)
    || rapportReply(message, profile?.companyName);
  if (urgent) return urgent;
  // Brain174: whole-message closing ("ok thanks, thats all",
  // "thnks thats all", "shukriya bas") gets a closing ack, never
  // a canned decline; closing+question compounds fall through.
  const closing = closingReply(message);
  if (closing) return closing;
  // Brain0253: an early-return business composer must not swallow
  // a compound general half ("who wrote Pride and Prejudice and
  // how much is the linen shirt?" — "pride" fuzzy-matched "price",
  // typo-pricing answered the shirt and dropped Austen; residual
  // completion never runs after an intercept return). Append any
  // general half the composer did not already answer.
  const withGeneralHalves = (reply: string): string => {
    const extra = compoundGeneralHalvesReply(message)
      .filter((half) => !reply.includes(half.slice(0, 24)));
    return extra.length ? `${reply} ${extra.join(' ')}` : reply;
  };
  // Brain166: European-language pricing binds this tenant's KB in
  // the visitor's language before retrieval/sales decline or
  // answer in English.
  if (getKb) {
    const euPricing = europeanPricingReply(message, getKb);
    if (euPricing) return withGeneralHalves(euPricing);
    // Brain167: European non-pricing core asks (shipping/demo/
    // features/exchange/greeting) in the visitor's language.
    const euTopic = europeanTopicReply(message, getKb, profile?.companyName);
    if (euTopic) return withGeneralHalves(euTopic);
    // Brain168: currency-conversion variants (US dollars/NZD/
    // dirhams/British pounds…) get listed price + honest
    // conversion-not-listed note, never a silent listed-currency
    // answer or a canned decline.
    const currency = currencyConversionReply(message, getKb);
    if (currency) return withGeneralHalves(currency);
    // Brain174: typo'd price asks ("how mcuh is the Pro paln per
    // mnth?", "vestt ki prcie") bind this tenant's listed price;
    // exact asks and unbound typo asks fall through unchanged.
    const typo = typoPricingReply(message, getKb);
    if (typo) return withGeneralHalves(typo);
  }
  // Brain165 compound: "6 times 7, and Pro price?" — general half
  // must not swallow the business half. Yield here; the compound
  // residual completion appends the general half to the grounded
  // business answer. Pure general still answers immediately.
  const topic = /\b(price|pricing|plans?|demo|features?|shipping|refund|exchange|vest|mat|harness|hammock|fountain|order|delivery|book|trial|cancel|qeemat)\b/i.test(message || '');
  if (!topic) {
    // Compound fact+maths ("capital of France and 45 times
    // 12?"): answer BOTH halves properly (Burhan's rule, brain62/
    // 63) — maths-only extraction from the whole message used to
    // drop the fact half. Structure kept from 0153b, answers
    // restored to the curated tables.
    const parts = (message || '').trim().split(/\s+(?:aur|and)\s+/i)
      .map((x) => x.trim()).filter(Boolean);
    if (parts.length === 2) {
      const halves = parts.map((part) =>
        generalMathsReply(part) || generalFactReply(part));
      if (halves.every(Boolean)
        && parts.some((part) => generalFactReply(part))) {
        return halves.map((h) => (h as string)
          .replace(/ Anything else I can help with here\?$/, '')).join(' ');
      }
    }
    const general = generalMathsReply(message) || generalFactReply(message);
    if (general) return general;
  }
  const saasPhysical = saasPhysicalProductReply(message, profile);
  return saasPhysical ? withGeneralHalves(saasPhysical) : null;
}
