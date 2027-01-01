/**
 * Multi-part ask completion guard (hunt 2253, 2026-12-30).
 *
 * Live defect class: compound asks drop their first part — dentist
 * "whitening ki price aur appointment kaise book hogi?" started the
 * booking flow and never gave the price; restaurant "veg options
 * mein kya kya hai aur table reserve kaise karun?" started the
 * table flow and never listed veg options; homepage "kitni
 * languages aur main features kya hain?" answered languages only.
 *
 * Typed compound classes, core-generic:
 *  - price-info + action (booking/reserve/order/demo)
 *  - options/list-info + action
 *  - features-info + another info part
 *
 * This is a final-answer verifier + repair (same choke point as the
 * emergency guard): the existing reply keeps owning the part it
 * answered; a missing info part is answered FIRST from this
 * tenant's own KB records (listed price / menu items / feature
 * sentence, verbatim amounts), or honestly stated as not listed
 * when the KB has no such record. Single-part turns are untouched,
 * and a part the reply already answered is never duplicated.
 */

import {
  suppressedFacets, dropTruncatedDuplicateUnits,
  type ChipLanguage, type SuppressedFacet,
} from './advanced-sales';

export type CompoundInfoKind = 'price' | 'options' | 'features'
  | 'facet' | 'plan-comparison' | 'currency' | 'suppression' | 'dedupe';

export interface CompoundAsk {
  info: Array<{ kind: CompoundInfoKind; clause: string; subjectWords: string[]; veg: boolean; fallbackSubjectWords?: string[] }>;
  hasAction: boolean;
  parts: number;
}

const STOP = new Set([
  'price', 'cost', 'charges', 'charge', 'fee', 'fees', 'ki', 'ka', 'ke', 'hai', 'hain',
  'what', 'is', 'the', 'of', 'for', 'kitni', 'kitna', 'kitne', 'aur', 'and', 'also',
  'kya', 'mein', 'main', 'how', 'much', 'many', 'please', 'batao', 'bata', 'dein',
  'options', 'option', 'features', 'feature', 'main', 'list', 'available',
  // Hunt 0553 (2026-12-31): discourse fillers/connectors in the
  // second half ("Waise headphones ki price bhi bata do") became
  // subject words, so the majority-overlap guard rejected the
  // listed headphones price and the half was declined by a
  // garbled name ("waise headphones bhi ki price listed nahi").
  // Fillers carry no product signal — never subject words.
  'waise', 'wese', 'bhi', 'zara', 'bhai', 'yaar', 'yar', 'acha', 'accha',
  'btw', 'anyway', 'additionally', 'meanwhile', 'kindly', 'just', 'only',
  'sirf', 'bas', 'well', 'actually', 'basically', 'literally', 'thanks',
  'thank', 'hello', 'hey', 'bataein', 'batayein', 'bataiye',
  // Brain0653: action / sequencing / time words in a compound
  // price clause ("strategy session book karna hai kal, pehle
  // price aur duration bata do phir booking start karo")
  // became subject words, so the majority-overlap guard
  // rejected the listed Strategy Consultation USD 150 and the
  // half was declined by a garbled name. Booking verbs,
  // pehle/phir sequencing and kal/tomorrow timing carry no
  // product signal — never subject words. Duration is the
  // facet noun beside price, never part of the priced thing.
  'book', 'booking', 'reserve', 'reservation', 'schedule',
  'karna', 'karni', 'karo', 'kar', 'karwa', 'karwana',
  'kal', 'aaj', 'parson', 'tomorrow', 'today', 'tonight',
  'pehle', 'pahle', 'phir', 'first', 'then', 'start', 'shuru',
  'want', 'tell', 'duration', 'dair', 'der', 'karta', 'karti',
  // Compound0753: quantifier/function words in a fee clause
  // ("pehle batao koi booking fee hai kya") are never subject
  // words — binding them garbled the fee half by name.
  'koi', 'kuch', 'logon', 'liye', 'log',
  'karte', 'hota', 'hoti', 'subah', 'shaam', 'raat', 'baje',
  // Brain0953: pronouns and the booking tail in a price clause
  // ("uski price kitni hai, appointment kaise book karun?")
  // became the priced subject, so the listed root-canal price
  // was declined by a garbled name. Pronouns point at the
  // previous clause's subject (inherited below); appointment /
  // kaise / karun are action grammar, never the priced thing.
  'uski', 'uska', 'uske', 'iski', 'iska', 'iske', 'yeh', 'woh',
  'appointment', 'kaise', 'kese', 'karun', 'karoon', 'hoga',
  'hogi', 'dard', 'pain', 'hurt', 'will', 'does',
  // Compound1153: contents/interval grammar is never the
  // priced subject — "included monthly advisory ki price" and
  // "filter arse baad badalne parte ki price" garbled echoes
  // bound facet words as the thing being priced.
  'included', 'include', 'includes', 'shamil', 'cover', 'covers',
  'arse', 'baad', 'badalne', 'badalna', 'parte', 'parta', 'parti',
  'change', 'karne', 'karna', 'dair', 'often', 'frequently',
  'replacement', 'interval', 'lagein', 'lagega', 'lagegi',
  // Brain1253: size/fit/weight grammar is never the priced
  // subject — "mera dog 12 kg ka hai, vest ka konsa size
  // theek rahega aur price kya hai?" inherited the whole
  // size clause as the price subject, so the majority-
  // overlap guard rejected the listed vest A$59.95 and the
  // half was declined by a garbled name ("vest theek
  // rahega ki price listed nahi"). Pronouns, size/fit words
  // and weight measures carry no product signal.
  'mera', 'meri', 'mere', 'konsa', 'konsi', 'kaunsa', 'kaunsi',
  'size', 'sizes', 'fit', 'fits', 'fitting', 'theek', 'thik',
  'rahega', 'rahegi', 'raheinge', 'weight', 'wazan', 'kg', 'lbs',
  'chest', 'measure', 'measurement', 'lagta', 'lagti', 'time',
  'sahi', 'wala', 'wali', 'wale',
  // Compound1353: facet nouns / access grammar are never the
  // priced subject — "monthly retainer ki price", "third
  // floor par honge ki price" echoed facet/verb words as a
  // product. Those facets own their halves (FACETS below).
  'retainer', 'lock-in', 'trade-in', 'installment',
  'installments', 'instalment', 'instalments', 'qist',
  'qistoon', 'qistein', 'emi', 'honge', 'hoga', 'hogi',
  'chalega', 'chalegi', 'upar', 'floor', 'lift', 'stairs',
  'manzil', 'building', 'monthly', 'period',
  // Brain1453: transfer/handoff/tracking grammar is never
  // the priced subject — "car hammock … do alag cars mein
  // use ho sakta hai aur price kya hai?" inherited the whole
  // transfer clause, so the majority-overlap guard rejected
  // the listed Dog Car Hammock and the half was declined by
  // a bare token ("car"). Want/use/modal words and the
  // handoff/tracking facet nouns carry no product signal.
  'mujhe', 'chahiye', 'chaiye', 'alag', 'use', 'sakta',
  'sakti', 'sakte', 'ho', 'cars', 'tracking', 'parcel',
  'milega', 'milegi', 'ayega', 'aayega', 'human', 'insaan',
  'jawab', 'sake', 'transfer', 'handoff', 'number',
  'doosri', 'dusri', 'doosre', 'dusre', 'gaari', 'gari',
  'gaariyon', 'another', 'different', 'second',
  // Compound1453: age/child/first-visit grammar and gift-wrap
  // verbs are never the priced subject — "6 saal ke bachay ki
  // pehli dental visit ki price" and "dress gift wrap jayega
  // ki price" echoed grammar as the thing being priced, so
  // the bound record (Dental Checkup) was rejected and the
  // gift-wrap charges half garbled. The service noun that
  // remains (dental) binds its own record; gift wrap is a
  // typed facet below.
  'saal', 'bachay', 'bachon', 'bacha', 'pehli', 'pehla',
  'jayega', 'jayegi', 'gift', 'wrap', 'wrapping', 'wrapped',
  'happens', 'child', 'children', 'expect',
  // Brain1553: total / procedure verbs are never the priced
  // subject — "braces lagwane ki total cost" echoed as
  // "braces lagwane total ki price" and the majority-overlap
  // guard rejected a listed Braces price. The named thing
  // (braces) alone is the subject; kharcha is a price noun.
  'total', 'lagwane', 'lagwana', 'karwane', 'kharcha',
  'kharchay', 'lagwayen', 'karwayen',
  // Compound1553: cancel/assembly/exchange/advance grammar
  // is never the priced subject — "cancel karne par lagenge
  // ki price", "assembly mujhe khud karni ki price" echoed
  // facet grammar as the thing being priced. Those facets
  // own their halves (FACETS below).
  'cancel', 'cancellation', 'cancelled', 'lagenge', 'lagega',
  'lagegi', 'dun', 'doon', 'par', 'khud', 'karni', 'assembly',
  'assemble', 'exchange', 'advance', 'deposit', 'postage',
  'wapas', 'bhejne', 'galat',
  // Brain1653: return-collection / guarantee-refund / wash /
  // effect-duration grammar is never the priced subject —
  // "return pickup aap karenge ki price", "results guarantee
  // refund ki price", "wash kitni dair chalta ki price"
  // echoed facet grammar as a thing being priced. Those
  // facets own their halves (FACETS below); discount/credit
  // kitna is a trade-in amount, never a product price.
  'pickup', 'collection', 'collect', 'karenge', 'karenga',
  'pasand', 'refund', 'guarantee', 'results', 'faida',
  'wash', 'washing', 'chalta', 'chalti', 'thandak',
  'discount', 'credit', 'benefit',
  // Compound1653: negation / facet nouns are never the
  // priced subject — "price tag to nahi lagega", "us ki
  // expiry kitni hoti hai", "sensitivity ho sakti hai" and
  // "coding aani chahiye" echoed facet grammar as a thing
  // being priced. Those facets own their halves below.
  'nahi', 'nahin', 'ilawa', 'expiry', 'expire', 'sensitivity',
  'insurance', 'coding', 'recipient', 'gluten',
  // Compound1753: alterations/references/consent/warranty
  // facet grammar is never the priced subject — "aap kapron
  // alterations tailoring ki price", "extended warranty ki
  // price" echoed facet words as a thing being priced.
  // Those facets own their halves (FACETS below).
  'alterations', 'alteration', 'tailoring', 'kapron',
  'references', 'reference', 'consent', 'visitor',
  'accidental', 'extended', 'warranty',
  // Brain1853: usage/transfer/sample/remote/allergen facet
  // grammar is never the priced subject — "sample free ki
  // price", "video call deliverables ki price" echoed facet
  // words as a thing being priced. Those facets own their
  // halves (FACETS below).
  'geela', 'geeli', 'barish', 'pehnana', 'pehnane', 'rain',
  'wet', 'dampen', 'sample', 'samples', 'swatch', 'swatches',
  'deliverables', 'deliverable', 'remote', 'remotely',
  'onsite', 'cross', 'contamination', 'allergy', 'allergen',
  'migration', 'mangwa', 'mangwana',
  // Brain1953: drying / in-store exchange / competitor-
  // conflict / custom-order facet grammar is never the
  // priced subject — "custom order banne ki price",
  // "competitor check ki price" echoed facet words as a
  // thing being priced. Those facets own their halves.
  'sukhane', 'sukhana', 'drying', 'competitor',
  'competitors', 'conflict', 'custom', 'bespoke',
  // Compound2053: takeaway/pickup-time/delivery-radius/
  // repair/loaner/trial/firmness facet grammar is never
  // the priced subject — "home door tak ki price" echoed
  // facet words as a thing being priced. Those facets
  // own their halves (FACETS below).
  'takeaway', 'takeout', 'repair', 'repairs', 'loaner',
  'trial', 'firmness', 'radius', 'door', 'phone',
  // Brain2153: installation / languages-RTL / city-compare
  // facet grammar is never the priced subject — "widget
  // languages support karta ki price" and "installation
  // charge" echoes bound facet words as a thing priced.
  // Those facets own their halves (FACETS below).
  'installation', 'install', 'languages', 'language',
  'rtl', 'arabic', 'support', 'sydney', 'perth',
  'melbourne', 'brisbane', 'adelaide', 'canberra',
  'hobart', 'darwin',
  // Compound2153: payment-terms/advance/NDA facet grammar
  // is never the priced subject — "advance dena padta ki
  // price" echoed facet words as a thing being priced.
  // Those facets own their halves (FACETS below).
  'payment', 'terms', 'nda', 'upfront', 'confidentiality',
  'padta', 'padti',
  // Brain2253: team-size / industries / party / corkage /
  // storage / websites facet grammar is never the priced
  // subject — "team bari ki price" echoed facet grammar as
  // a thing priced. Those facets own their halves below.
  'bari', 'badi', 'industries', 'industry', 'sector',
  'sectors', 'corkage', 'party', 'gdpr', 'bottle',
  // Brain2353: uptime/backup/export, onboarding training,
  // chew/cat, address-change, monogram, weekend-emergency,
  // minimum-engagement and high-chair facet grammar is
  // never the priced subject. Those facets own their
  // halves (FACETS below).
  'uptime', 'sla', 'backup', 'export', 'training',
  'chew', 'billi', 'monogram', 'embroidery', 'weekend',
  'emergency', 'engagement', 'retainer', 'chair',
  // Brain0053: webhook/CRM/rate-limit, seats/roles, dry-time,
  // message-card, loyalty/student, removal, sedation,
  // case-study, private-dining/capacity and FAQ-import/
  // migration facet grammar is never the priced subject.
  // Those facets own their halves (FACETS below).
  'webhook', 'webhooks', 'crm', 'rate', 'limit', 'seat',
  'seats', 'roles', 'permissions', 'dry', 'sukhne',
  'message', 'personal', 'loyalty', 'reward', 'student',
  'removal', 'sedation', 'case', 'studies', 'private',
  'dining', 'capacity', 'faq', 'faqs', 'import', 'chatbot',
  'connect', 'integration', 'integrations',
]);

function subjectWords(clause: string): string[] {
  return [...new Set(
    clause.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  )];
}

const ACTION_RE = /\b(book|booking|reserve|reservation|appointment|table|order|demo|schedule)\b/i;
// Brain1453: "kitne ka hai" is a price ask in Roman Urdu —
// missing it left the price half uncompleted beside a
// transferability facet (sibling price shipped instead).
const PRICE_RE = /\b(price|cost|charges?|fees?|qeemat|kharcha)\b|\bkitn[iae]\b[^.?!]{0,20}\b(price|cost|charge|fee)\b|\bkitn[ae]\s+(ka|ki|ke)\s+(hai|hain|hoga|hogi|parega|padega)\b|\bkitne\s+mein\s+(milega|milegi|milta|milti)\b/i;
const FEATURES_RE = /\b(features?|functionalit\w*|kya kya kar sakta|kya kya karta)\b/i;
const OPTIONS_RE = /\b(veg|vegetarian|vegan|menu|options?|dishes|services)\b[^.?!]{0,30}\b(kya kya|what|list|hai|hain|available|options?)\b|\b(kya kya|what)\b[^.?!]{0,25}\b(veg|vegetarian|menu|options?|dishes)\b/i;

export function detectCompoundAsk(message: string): CompoundAsk | null {
  const text = String(message || '').trim();
  if (!text) return null;
  const clauses = text
    .split(/\s+\b(?:aur|and|also)\b\s+|;|\?\s+/i)
    .map((c) => c.replace(/\?+$/, '').trim())
    .filter((c) => c.length >= 3);
  if (clauses.length < 2) return null;

  const info: CompoundAsk['info'] = [];
  let hasAction = false;
  let otherInfo = false;
  // Brain0953: subject of the previous clause, for pronoun
  // price clauses ("root canal mein dard hoga kya aur uski
  // price kitni hai…") whose own subject is only "uski".
  let prevSubjectWords: string[] = [];
  for (const clause of clauses) {
    const isAction = ACTION_RE.test(clause)
      && /\b(kaise|how|karun|karoon|karna|chahiye|book|reserve|schedule|order)\b/i.test(clause);
    if (isAction) hasAction = true;
    if (FEATURES_RE.test(clause)) {
      info.push({ kind: 'features', clause, subjectWords: subjectWords(clause), veg: false });
    } else if (OPTIONS_RE.test(clause)
      // Brain1353: a kids/children menu clause is its own
      // typed facet (FACETS below), never the generic options
      // list — reading it as options prepended "Options ki
      // tafseel yahan listed nahi hai" beside the parking
      // answer and dropped the kids-menu half entirely.
      && !/\b(kids|children|child|bachon|bachay|bacha)\b[^?]{0,32}\bmenu\b|\bmenu\b[^?]{0,32}\b(kids|children|child|bachon)\b/i.test(clause)
      // Brain0453: a set-menu / warranty-extension-option /
      // subscription-option clause is its own typed facet,
      // never the generic options list.
      && !/\b(set menu|warranty extend|extend karne ka option|subscription option|multi[- ]?dog)\b/i.test(clause)
      // Brain0553: a sedation/pilot/voice/gift-receipt/
      // wheelchair/weekend/loyalty clause naming "option"
      // is that typed facet, never the generic options
      // list ("sedation ka option hai kya" prepended an
      // "Options ki tafseel listed nahi" garble).
      && !/\b(sedation|pilot|voice message|voice note|gift receipt|wheelchair|weekend|loyalty|kids menu)\b/i.test(clause)
      // Brain0653: a same-day-delivery / bulk-discount /
      // reserve-in-store / second-opinion / lead-email
      // clause naming "option" is that typed facet, never
      // the generic options list ("same-day delivery ka
      // option hai kya" prepended an options garble).
      && !/\b(same[- ]day|bulk discount|reserve|second opinion|email notification)\b/i.test(clause)
      // Brain0753: an allergen-free menu / audit-log /
      // equity / personalise / recycle clause naming
      // "menu/option" is that typed facet, never the
      // generic options list ("allergen-free menu alag se
      // hai kya" prepended an options garble).
      && !/\b(allergen|audit log|equity|personalis\w*|personaliz\w*|recycl\w*)\b/i.test(clause)) {
      info.push({
        kind: 'options', clause, subjectWords: subjectWords(clause),
        veg: /\b(veg|vegetarian|vegan)\b/i.test(clause),
      });
    } else if (PRICE_RE.test(clause)
      // Compound0753: a booking/reservation fee clause is its
      // own facet (FACETS below), and a suppressed price
      // clause ("price nahi chahiye") asks for no price —
      // neither is a price info part to complete.
      && !(/\b(booking|reservation)\b[^?]{0,24}\b(fee|charges?|cost)\b/i.test(clause)
        || /\b(fee|charges?)\b[^?]{0,24}\b(booking|reservation)\b/i.test(clause))
      && !suppressedFacets(clause).has('price')) {
      info.push({
        kind: 'price', clause, subjectWords: subjectWords(clause), veg: false,
        fallbackSubjectWords: prevSubjectWords,
      });
    } else if (!isAction) {
      otherInfo = true;
    }
    const clauseSubject = subjectWords(clause);
    if (clauseSubject.length) prevSubjectWords = clauseSubject;
  }
  if (!info.length) return null;
  // Compound only when the info part rides with an action part or
  // another info part — a lone info clause split by a stray "and"
  // inside one ask ("price and size of the vest") still counts as
  // info+info, which is exactly the dropped-part class.
  if (!hasAction && !otherInfo && info.length < 2) return null;
  return { info, hasAction, parts: clauses.length };
}

// ─── KB records ───────────────────────────────────────────────────

const MONEY_RE = /(?:A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP|PKR|Rs\.?)\s?\d[\d,]*(?:\.\d+)?/i;

function kbUnits(kb: string): string[] {
  return dropTruncatedDuplicateUnits(String(kb || '')
    .replace(/\[[^\]]{1,80}\]/g, ' ')
    .split(/\n+|(?<=[.!?])\s+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter((x) => x.length >= 8 && x.length <= 400));
}

function overlap(unit: string, words: string[]): number {
  const low = unit.toLowerCase();
  return words.filter((w) => new RegExp(`\\b${w.replace(/[^a-z0-9]/g, '')}`).test(low)).length;
}

/** Listed price record for the price clause's subject, if any. */
function kbPriceFor(kb: string, words: string[]): { amount: string; title: string } | null {
  if (!words.length) return null;
  let best: { score: number; amount: string; title: string } | null = null;
  const units = kbUnits(kb);
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];
    const money = unit.match(MONEY_RE);
    if (money) {
      const score = overlap(unit, words);
      if (score > 0) {
        // Title: text before the amount, trimmed of labels/punctuation.
        const title = unit.slice(0, money.index)
          .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '')
          .replace(/[:\-–—]\s*$/, '').trim();
        if (!best || score > best.score) best = { score, amount: money[0].trim(), title };
      }
      continue;
    }
    // Record-shaped KB (seeded/scanned tenants): the title sits
    // on its own line and the amount on the next "Price:" line
    // ("Product: Wireless Headphones" / "Price: USD 89.99"), so
    // no single unit carries both subject and money and the
    // price half was declined although listed (hunt 0553).
    // Pair a money-less subject unit only with an immediately
    // following Price: line — never a neighbouring record.
    const next = units[i + 1];
    if (!next || !/^price\s*:/i.test(next)) continue;
    const nextMoney = next.match(MONEY_RE);
    if (!nextMoney) continue;
    const score = overlap(unit, words);
    if (score === 0) continue;
    const title = unit
      .replace(/^\[[^\]]{1,80}\]\s*/, '')
      .replace(/^(product|service|dish|item|menu)\s*:\s*/i, '')
      .replace(/[:\-–—]\s*$/, '').trim();
    if (!best || score > best.score) {
      best = { score, amount: nextMoney[0].trim(), title };
    }
  }
  if (!best) return null;
  // A single weak overlap on a multi-word subject is a wrong bind
  // risk (earbuds→headphones class); require majority overlap when
  // the subject names 2+ distinctive words.
  if (words.length >= 2 && best.score < Math.ceil(words.length / 2)) return null;
  return { amount: best.amount, title: best.title };
}

interface MenuItem { name: string; amount: string }
const MEAT_RE = /\b(chicken|beef|lamb|mutton|fish|prawns?|shrimps?|bacon|ham|pork|meat|egg|eggs|salmon|tuna|duck|turkey|sausage|pepperoni)\b/i;

function kbMenuItems(kb: string): MenuItem[] {
  const items: MenuItem[] = [];
  const seen = new Set<string>();
  for (const unit of kbUnits(kb)) {
    // "Margherita Pizza $14, Veg Biryani $12" — split list segments.
    for (const seg of unit.split(/[,;]/)) {
      const money = seg.match(MONEY_RE);
      if (!money) continue;
      const name = seg.slice(0, money.index)
        .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '')
        .replace(/^.*\b(menu|services?|items?)\s*:\s*/i, '')
        .replace(/[:\-–—]\s*$/, '').trim();
      if (name.length < 3 || name.length > 60 || /\b(price|total|shipping|delivery)\b/i.test(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ name, amount: money[0].trim() });
    }
  }
  return items;
}

function kbFeatureSentence(kb: string): string | null {
  let best: { score: number; text: string } | null = null;
  for (const unit of kbUnits(kb)) {
    if (MONEY_RE.test(unit) && !/\bfeature/i.test(unit)) continue;
    const low = unit.toLowerCase();
    let score = 0;
    if (/\bfeatures?\b/.test(low)) score += 3;
    if ((unit.match(/,/g) || []).length >= 2) score += 2;
    for (const kw of ['tracking', 'capture', 'dashboard', 'analytics', 'lead', 'booking', 'visitor']) {
      if (low.includes(kw)) score += 1;
    }
    if (score >= 3 && (!best || score > best.score)) {
      best = { score, text: /[.!?]$/.test(unit) ? unit : `${unit}.` };
    }
  }
  return best?.text || null;
}

// ─── Hunt 0253 (2026-12-31): plan comparison, currency
// equivalence, facet second halves ─────────────────────────────
//
// Live shapes: "pro plann ki price…, aur starter se zyada kya
// milta hai?" answered Starter only (price lookup latched onto
// the later plan mention); GBP/EUR-priced items asked in
// pounds/euros got a "conversion not listed" disclaimer for the
// SAME currency; two-part asks (founding+engineers, name+phone,
// registration+VAT, dentist name+GDC, price+battery) silently
// dropped one half. Typed records below, core-generic: plan
// records and facet records are read from this tenant's KB only,
// currency identity is a code/symbol/name equivalence table, and
// every asked half is answered from the KB or honestly declined
// by name — never silently dropped, never invented.

const PLAN_VARIANTS: Array<[string, string[]]> = [
  ['Free', ['free']],
  ['Starter', ['starter', 'startar', 'strater', 'starterr', 'statrer']],
  ['Basic', ['basic']],
  ['Essential', ['essential']],
  ['Pro', ['pro', 'proo']],
  ['Professional', ['professional']],
  ['Advanced', ['advanced', 'advansed', 'advancd', 'advanecd']],
  ['Growth', ['growth']],
  ['Team', ['team']],
  ['Business', ['business']],
  ['Plus', ['plus']],
  ['Premium', ['premium', 'premimum', 'premuim']],
  ['Scale', ['scale']],
  ['Enterprise', ['enterprise', 'enterprice']],
];

interface PlanRecord { name: string; amount: number }

function kbPlanRecords(kb: string): PlanRecord[] {
  const names = PLAN_VARIANTS.map(([n]) => n).join('|');
  const found = new Map<string, number>();
  const monthly = new RegExp(
    `\\b(${names})\\b(?:\\s+plan)?\\s*(?::|—|–|-)?\\s*\\$\\s*([\\d,]+(?:\\.\\d+)?)\\s*\\/\\s*month`, 'gi');
  for (const m of kb.matchAll(monthly)) {
    const name = PLAN_VARIANTS.find(([n]) => n.toLowerCase() === m[1].toLowerCase())?.[0] || m[1];
    if (!found.has(name)) found.set(name, Number(m[2].replace(/,/g, '')));
  }
  if (!found.size) {
    const bare = new RegExp(
      `\\b(${names})\\s+plan\\b[^$\\n]{0,24}\\$\\s*([\\d,]+(?:\\.\\d+)?)(?!\\s*\\/\\s*year)`, 'gi');
    for (const m of kb.matchAll(bare)) {
      const name = PLAN_VARIANTS.find(([n]) => n.toLowerCase() === m[1].toLowerCase())?.[0] || m[1];
      if (!found.has(name)) found.set(name, Number(m[2].replace(/,/g, '')));
    }
  }
  return [...found.entries()].map(([name, amount]) => ({ name, amount }));
}

interface PlanMention { name: string; index: number; length: number }

function namedPlanMentions(message: string): PlanMention[] {
  const variantToName = new Map<string, string>();
  for (const [name, variants] of PLAN_VARIANTS) {
    for (const v of variants) variantToName.set(v, name);
  }
  const all = [...variantToName.keys()].sort((a, b) => b.length - a.length).join('|');
  const m = message.toLowerCase();
  const out: PlanMention[] = [];
  for (const hit of m.matchAll(new RegExp(`\\b(${all})\\b`, 'g'))) {
    const name = variantToName.get(hit[1]) || hit[1];
    // A negated plan ("Advanced nahi chahiye") is not asked about.
    const after = m.slice((hit.index || 0) + hit[1].length, (hit.index || 0) + hit[1].length + 24);
    const before = m.slice(Math.max(0, (hit.index || 0) - 24), hit.index || 0);
    if (/^\s*(plan\s+)?(nahi|nahin|not)\b/.test(after)
      || /\b(nahi|nahin|not|no)\b[^?,;]{0,16}$/.test(before)) continue;
    // Attribute nouns are not plan mentions: "kitne team
    // members" is not the Team plan, "business hours" is not
    // the Business plan.
    if (name === 'Team' && /^\s+members?\b/.test(after)) continue;
    if (name === 'Business' && /^\s+hours?\b/.test(after)) continue;
    out.push({ name, index: hit.index || 0, length: hit[1].length });
  }
  return out;
}

function namedPlansInOrder(message: string): string[] {
  const out: string[] = [];
  for (const hit of namedPlanMentions(message)) {
    if (!out.includes(hit.name)) out.push(hit.name);
  }
  return out;
}

/**
 * Grammatical role of each plan mention. The SUBJECT plan (the
 * one whose price/features are asked) is not always mentioned
 * first: "starter se zyada kya milta hai pro mein, aur pro ki
 * price?" mentions the baseline (Starter, "se zyada" = than)
 * before the subject (Pro, "mein" + price possessor). Binding
 * by mention order answers the baseline plan — the hunt-0253
 * wrong-entity class in feature-first shape.
 */
function planMentionRoles(message: string): Map<string, Set<string>> {
  const m = message.toLowerCase();
  const roles = new Map<string, Set<string>>();
  for (const hit of namedPlanMentions(message)) {
    const after = m.slice(hit.index + hit.length, hit.index + hit.length + 32);
    const before = m.slice(Math.max(0, hit.index - 32), hit.index);
    const set = roles.get(hit.name) || new Set<string>();
    // Baseline: "starter se zyada", "over Starter", "than Pro".
    if (/^\s*(plan\s+)?(se|ke muqable|compared to)\b/.test(after)
      || /\b(over|than|versus|vs\.?)\s+(the\s+)?$/.test(before)) set.add('baseline');
    // Container subject: "pro mein kya milta", "in Pro", "on Pro".
    if (/^\s*(plan\s+)?(mein|main|par|per)\b/.test(after)
      || /\b(in|on|with)\s+(the\s+)?$/.test(before)) set.add('container');
    // Price possessor/subject: "pro ki price", "Pro cost",
    // "price of Pro", "how much is Pro".
    if (/^\s*(plan\s+)?(ki|ka|ke)?\s*(price|qeemat|keemat|cost)\b/.test(after)
      || /^\s*(plan\s+)?(costs?|charges?)\b/.test(after)
      || /\b(price|cost)\s+of\s+(the\s+)?$/.test(before)
      || /\bhow much is\s+(the\s+)?$/.test(before)) set.add('price-subject');
    // Feature subject: "what does Pro add/include/give".
    if (/\bwhat does\s+(the\s+)?$/.test(before)
      && /^\s*(plan\s+)?(add|include|give|offer|get)\b/.test(after)) set.add('container');
    roles.set(hit.name, set);
  }
  return roles;
}

type PlanAttrKind = 'conversations' | 'team-members' | 'knowledge-bases' | 'support' | 'analytics';

/** Typed per-plan attribute values read from this tenant's KB. */
function planAttrValues(kb: string, planName: string, ru: boolean): Map<PlanAttrKind, string> {
  const attrs = new Map<PlanAttrKind, string>();
  const esc = planName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const conv = kb.match(new RegExp(
    `\\b${esc}\\b(?:\\s+plan)?[^.\\n]{0,40}?(\\d[\\d,]*)\\s*conversations?\\s*(?:/\\s*month|per month|monthly)?`, 'i'));
  if (conv) attrs.set('conversations', ru ? `mahine ki ${conv[1]} conversations` : `${conv[1]} conversations/month`);
  const team = kb.match(new RegExp(`\\b${esc}\\s+plan\\s+(\\d[\\d,]*)\\s*team members?`, 'i'))
    || kb.match(new RegExp(`\\b${esc}\\b[^.\\n]{0,30}?(\\d[\\d,]*)\\s*(?:team members?|seats?)`, 'i'));
  if (team) attrs.set('team-members', `${team[1]} team members`);
  const kbs = kb.match(/knowledge bases per plan:([^.\n]+)/i)?.[1]
    ?.match(new RegExp(`\\b${esc}\\s+(\\d+)`, 'i'));
  if (kbs) attrs.set('knowledge-bases', `${kbs[1]} knowledge bases`);
  const support = kb.match(new RegExp(
    `\\b${esc}\\s+(community|email|priority|dedicated|phone|chat)\\s+support`, 'i'));
  if (support) attrs.set('support', `${support[1].toLowerCase()} support`);
  if (new RegExp(`\\b${esc}\\s+plan\\s+lists?\\s+advanced analytics`, 'i').test(kb)) {
    attrs.set('analytics', 'advanced analytics');
  }
  return attrs;
}

function planAttrs(kb: string, planName: string, ru: boolean): string[] {
  return [...planAttrValues(kb, planName, ru).values()];
}

const fmtAmount = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

function planRecordFor(records: PlanRecord[], name: string): PlanRecord | undefined {
  return records.find((r) => r.name.toLowerCase() === name.toLowerCase()
    || (name === 'Professional' && r.name === 'Pro')
    || (name === 'Pro' && r.name === 'Professional'));
}

/**
 * Named plans + comparison/price ask: the SUBJECT plan binds
 * the price answer (role-based, not mention order — see
 * planMentionRoles), every named plan is compared (a third
 * named plan is never silently dropped), and their listed
 * difference is stated from typed plan records. Returns the
 * composed answer plus the part of the original reply that is
 * not a mere restatement of a compared plan's price, else null
 * when the reply already covers every named plan.
 */
function planComparisonRepair(
  message: string, body: string, kb: string, ru: boolean,
): { text: string; restBody: string } | null {
  const m = message.toLowerCase();
  const named = namedPlansInOrder(message);
  if (named.length < 2) return null;
  // Brain2053: an annual/yearly price ask binds yearly
  // records (annualPlanRepair), never a monthly comparison
  // lead — monthly amounts beside it are the saving basis,
  // not the answer.
  if (/\b(annual|annually|yearly|saal ka|saal ki|per year)\b/.test(m)
    && kbYearlyPlanRecords(kb).length) return null;
  const diffCue = /\b(zyada|extra|more|additional|farq|difference|different|compare|comparison|versus|vs\.?|milta|milti|milega|included|inclusions?|features?|better|behtar|konsa|kaunsa|which one|what do i get|get over)\b/.test(m);
  const priceCue = /\b(price|cost|kitna|kitne|kitni|qeemat|keemat|how much|monthly|mahina)\b/.test(m);
  if (!diffCue && !priceCue) return null;
  // Upgrade/downgrade mechanics keep their own composer unless
  // the visitor also asks what extra they get.
  if (/\b(upgrade|downgrade|switch|plan change)\b/.test(m)
    && !/\b(zyada|extra|more|milta|milti|what do i get)\b/.test(m)) return null;
  const records = kbPlanRecords(kb);
  const picked: PlanRecord[] = [];
  for (const n of named.slice(0, 4)) {
    const r = planRecordFor(records, n);
    if (r && !picked.some((p) => p.name === r.name)) picked.push(r);
  }
  if (picked.length < 2) return null;
  const hasAmount = (r: PlanRecord) =>
    new RegExp(`\\$\\s*${fmtAmount(r.amount)}\\b`).test(body);
  const diffPresent = /\b(conversations|team members|knowledge bases|support|analytics|farq|difference)\b/i.test(body);
  if (picked.every(hasAmount) && (!diffCue || diffPresent)) return null;

  // Subject resolution: cheaper/pricier verdict asks lead with
  // the verdict plan; else the price possessor; else the
  // container ("pro mein…"); a baseline-only mention ("starter
  // se zyada") never leads over a subject. Mention order is
  // only the final tie-break.
  const roles = planMentionRoles(message);
  const roleOf = (r: PlanRecord) =>
    roles.get(r.name) || roles.get(r.name === 'Pro' ? 'Professional' : 'Pro') || new Set<string>();
  let subject: PlanRecord | undefined;
  if (/\b(sasta|sasti|cheaper|cheapest|less expensive|kam qeemat)\b/.test(m)) {
    subject = [...picked].sort((a, b) => a.amount - b.amount)[0];
  } else if (/\b(mehenga|mehengi|expensive|pricier|dearer)\b/.test(m)) {
    subject = [...picked].sort((a, b) => b.amount - a.amount)[0];
  }
  subject = subject
    || picked.find((r) => roleOf(r).has('price-subject'))
    || picked.find((r) => roleOf(r).has('container') && !roleOf(r).has('baseline'))
    || picked.find((r) => !roleOf(r).has('baseline'))
    || picked[0];
  const ordered = [subject, ...picked.filter((r) => r !== subject)];

  const lines = ordered.map((r) => {
    const attrs = planAttrs(kb, r.name, ru);
    return `• ${r.name} plan — $${fmtAmount(r.amount)}/month${attrs.length ? `: ${attrs.join(', ')}` : ''}`;
  });
  let lead: string;
  if (ordered.length === 2) {
    const [first, second] = ordered;
    const diff = Math.abs(first.amount - second.amount);
    lead = ru
      ? `${first.name} plan ki listed price $${fmtAmount(first.amount)}/month hai, ${second.name} $${fmtAmount(second.amount)}/month hai — farq $${fmtAmount(diff)}/month hai.`
      : `The ${first.name} plan is listed at $${fmtAmount(first.amount)}/month, ${second.name} $${fmtAmount(second.amount)}/month — a difference of $${fmtAmount(diff)}/month.`;
  } else {
    const prices = ordered.map((r) => `${r.name} $${fmtAmount(r.amount)}/month`).join(', ');
    lead = ru
      ? `${subject.name} plan ki listed price $${fmtAmount(subject.amount)}/month hai. Muqabla: ${prices}.`
      : `The ${subject.name} plan is listed at $${fmtAmount(subject.amount)}/month. Compared: ${prices}.`;
  }

  // Drop original sentences that merely restate a compared
  // plan's price (or dump all plans): keeping them duplicates
  // the composed answer, and a wrong-plan latch sentence must
  // not survive beside the correction. Other content stays.
  const restBody = body.split(/(?<=[.!?])\s+/)
    .filter((s) => {
      if (/^(plans ye hain|the listed plans|here are the plans)\b/i.test(s.trim())) return false;
      return !picked.some((r) => new RegExp(
        `\\b${r.name}\\b[^.]{0,40}\\$\\s*${fmtAmount(r.amount)}\\b`, 'i').test(s)
        && /\b(listed price|is listed at|price hai|ki price)\b/i.test(s));
    })
    .join(' ').trim();
  return { text: `${lead}\n${lines.join('\n')}`, restBody };
}

const PLAN_ATTR_ASKS: Array<{ kind: PlanAttrKind; ask: RegExp; labelRu: string; labelEn: string }> = [
  {
    kind: 'team-members',
    ask: /\b(kitne|kitni|how many)\b[^?]{0,30}\b(team members?|seats?|users?)\b|\b(team members?|seats?)\b[^?]{0,25}\b(kitne|how many|included|milte|milti)\b/i,
    labelRu: 'team members', labelEn: 'team members',
  },
  {
    kind: 'conversations',
    ask: /\b(kitni|kitne|how many)\b[^?]{0,30}\b(conversations?|messages?|chats?)\b|\b(conversations?|messages?)\b[^?]{0,25}\b(kitni|kitne|how many|included|milti|milte)\b/i,
    labelRu: 'conversations', labelEn: 'conversations',
  },
  {
    kind: 'knowledge-bases',
    ask: /\b(kitne|kitni|how many)\b[^?]{0,30}\bknowledge bases?\b|\bknowledge bases?\b[^?]{0,25}\b(kitne|how many|included|milte)\b/i,
    labelRu: 'knowledge bases', labelEn: 'knowledge bases',
  },
  {
    kind: 'support',
    ask: /\b(konsi|kaisa|kya|what|which)\b[^?]{0,25}\bsupport\b|\bsupport\b[^?]{0,25}\b(konsi|kaisa|kya|what|which|included|milti)\b/i,
    labelRu: 'support', labelEn: 'support',
  },
];

/**
 * Plan price + plan feature two-part ask ("pro ki price aur
 * us mein kitne team members?"): the feature half binds the
 * named plan's typed attribute record — never the company
 * team-size facet — and is answered from the KB or honestly
 * declined by plan+attribute name.
 */
function planAttrRepair(
  message: string, body: string, kb: string, ru: boolean,
): string[] {
  const named = namedPlansInOrder(message);
  if (!named.length) return [];
  const clauses = facetClauses(message);
  const compound = clauses.length >= 2
    || /\b(price|cost|qeemat|kitna|kitni|features?)\b/i.test(message);
  if (!compound) return [];
  const records = kbPlanRecords(kb);
  const out: string[] = [];
  for (const attr of PLAN_ATTR_ASKS) {
    const clause = clauses.find((c) => attr.ask.test(c)) || (attr.ask.test(message) ? message : null);
    if (!clause) continue;
    // "support ka naam kya hai" asks a person's name, not the
    // plan's support tier.
    if (attr.kind === 'support' && /\b(naam|name)\b/i.test(clause)) continue;
    // The plan named in the attribute clause binds; otherwise
    // the subject/first named plan ("us mein kitne…").
    const clausePlans = namedPlansInOrder(clause);
    const planName = clausePlans[0] || named[0];
    const record = planRecordFor(records, planName);
    const displayName = record?.name || planName;
    const value = planAttrValues(kb, displayName, ru).get(attr.kind);
    if (value) {
      if (body.toLowerCase().includes(value.toLowerCase())
        || out.some((s) => s.toLowerCase().includes(value.toLowerCase()))) continue;
      // Numeric value already stated for this plan counts too.
      const num = value.match(/\d[\d,]*/)?.[0];
      if (num && new RegExp(`\\b${num}\\b[^.]{0,30}\\b${attr.labelEn}\\b`, 'i').test(body)) continue;
      out.push(ru
        ? `${displayName} plan mein ${value} listed hain.`
        : `The ${displayName} plan lists ${value}.`);
    } else {
      if (new RegExp(`\\b${attr.labelEn}\\b[^.]{0,40}\\b(listed nahi|not listed)\\b`, 'i').test(body)) continue;
      out.push(ru
        ? `${displayName} plan ke ${attr.labelRu} yahan listed nahi hain, is liye main andaza nahi lagaunga.`
        : `The ${displayName} plan's ${attr.labelEn} are not listed here, so I will not guess them.`);
    }
  }
  return out;
}

/**
 * Single named plan + features ask ("free plann mein kya kya
 * milta hai, aur us ki price zero hi hai na?" hunt 03:53
 * 2026-12-31): the price half answered, the features half
 * silently dropped. The named plan's typed attribute records
 * (conversations / team members / knowledge bases / support /
 * analytics) are the listed features — state them, plus the
 * listed price when the reply missed it; no attribute records
 * means an honest features decline, never invented features.
 */
function planFeaturesRepair(
  message: string, body: string, kb: string, ru: boolean,
): string[] {
  const m = message.toLowerCase();
  if (!/\b(kya kya milta|kya milta hai|kya kya hai|features?|what'?s included|what is included|what do i get|included hai|mein kya hai|kya shamil)\b/.test(m)) return [];
  const named = namedPlansInOrder(message);
  // Two or more named plans is comparison territory
  // (planComparisonRepair owns it, including its untouched
  // guard for complete replies).
  if (named.length !== 1) return [];
  // "free" alone is an adjective (free shipping); the Free
  // plan binds only with plan wording beside it.
  const plans = named.filter((n) => n !== 'Free' || /\bfree\s+(plan|plann|planm)\b/.test(m));
  if (!plans.length) return [];
  const records = kbPlanRecords(kb);
  const out: string[] = [];
  for (const planName of plans) {
    const record = planRecordFor(records, planName);
    const displayName = record?.name || planName;
    const attrs = planAttrs(kb, displayName, ru);
    const priceMissing = record
      && !new RegExp(`\\$\\s*${fmtAmount(record.amount)}\\b`).test(body);
    if (attrs.length) {
      const already = attrs.filter((a) => body.toLowerCase().includes(a.toLowerCase()));
      if (already.length >= Math.min(2, attrs.length) && !priceMissing) continue;
      const priceBit = priceMissing
        ? (ru ? ` Listed price $${fmtAmount(record!.amount)}/month hai.` : ` The listed price is $${fmtAmount(record!.amount)}/month.`)
        : '';
      out.push(ru
        ? `${displayName} plan mein ye listed hai: ${attrs.join(', ')}.${priceBit}`
        : `The ${displayName} plan lists: ${attrs.join(', ')}.${priceBit}`);
    } else if (!/\bfeatures?\b[^.]{0,40}\b(listed nahi|not listed)\b/i.test(body)) {
      out.push(ru
        ? `${displayName} plan ke features ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.`
        : `The ${displayName} plan's feature details are not listed here, so I will not guess them.`);
    }
  }
  return out;
}

/** Typed yearly plan records ("Starter plan $278/year"). */
function kbYearlyPlanRecords(kb: string): PlanRecord[] {
  const names = PLAN_VARIANTS.map(([n]) => n).join('|');
  const found = new Map<string, number>();
  const yearly = new RegExp(
    `\\b(${names})\\b(?:\\s+plan)?\\s*(?::|—|–|-)?\\s*\\$\\s*([\\d,]+(?:\\.\\d+)?)\\s*(?:\\/\\s*(?:year|yr|annually)|per year|a year|yearly)`, 'gi');
  for (const m of kb.matchAll(yearly)) {
    const name = PLAN_VARIANTS.find(([n]) => n.toLowerCase() === m[1].toLowerCase())?.[0] || m[1];
    if (!found.has(name)) found.set(name, Number(m[2].replace(/,/g, '')));
  }
  return [...found.entries()].map(([name, amount]) => ({ name, amount }));
}

/**
 * Brain2053 annual compound ("annual plan par Starter aur
 * Pro ki price kya hai, aur monthly ke muqable mein kitni
 * bachat hoti hai?"): the first named plan's yearly rate +
 * saving answered, the second named plan dropped ("pro ki
 * price listed nahi" / monthly-only restatement). Every
 * named plan binds its own typed yearly record, with the
 * saving against its listed monthly rate stated — no plan
 * silently dropped, no yearly rate invented when the KB
 * lists none. Returns sentences to append plus a strip for
 * false price declines / monthly-only dumps beside them.
 */
function annualPlanRepair(
  message: string, body: string, kb: string, ru: boolean,
): { sentences: string[]; strip: RegExp | null } {
  const annualAsk = /\b(annual|annually|yearly|saal ka|saal ki|per year|year plan)\b/i.test(message)
    && /\b(price|cost|qeemat|kitna|kitni|kitne|rate|bachat|saving|save)\b/i.test(message);
  if (!annualAsk) return { sentences: [], strip: null };
  const yearly = kbYearlyPlanRecords(kb);
  if (!yearly.length) return { sentences: [], strip: null };
  const monthly = kbPlanRecords(kb);
  const named = namedPlansInOrder(message)
    .filter((n) => n !== 'Free' || /\bfree\s+(plan|plann)\b/i.test(message));
  const picked: PlanRecord[] = [];
  for (const n of (named.length ? named : yearly.map((r) => r.name)).slice(0, 4)) {
    const r = planRecordFor(yearly, n);
    if (r && !picked.some((p) => p.name === r.name)) picked.push(r);
  }
  if (!picked.length) return { sentences: [], strip: null };
  const sentences: string[] = [];
  for (const r of picked) {
    const yearStated = new RegExp(
      `\\b${r.name}\\b[^.]{0,90}\\$\\s*${fmtAmount(r.amount)}\\s*(?:\\/\\s*(?:year|yr)|per year|yearly|saal)`, 'i')
      .test(body)
      || new RegExp(`\\$\\s*${fmtAmount(r.amount)}\\s*\\/\\s*year`, 'i').test(body)
        && new RegExp(`\\b${r.name}\\b`, 'i').test(body);
    const month = planRecordFor(monthly, r.name);
    const saving = month ? month.amount * 12 - r.amount : null;
    const savingStated = saving !== null && saving > 0
      && new RegExp(`\\b(saving|bachat|save|bachega|bachte)\\b[^.]{0,40}\\$\\s*${fmtAmount(saving)}\\b|\\$\\s*${fmtAmount(saving)}\\b[^.]{0,40}\\b(saving|bachat|bachega)\\b`, 'i')
        .test(body);
    if (yearStated && (saving === null || saving <= 0 || savingStated)) continue;
    if (!yearStated) {
      sentences.push(ru
        ? (month && saving !== null && saving > 0
          ? `${r.name}: saal ka $${fmtAmount(r.amount)}/year, listed monthly $${fmtAmount(month.amount)}/month ke hisab se 12 mahine $${fmtAmount(month.amount * 12)} bante hain, yani saving $${fmtAmount(saving)} bachega.`
          : `${r.name} plan ka yearly rate $${fmtAmount(r.amount)}/year listed hai.`)
        : (month && saving !== null && saving > 0
          ? `${r.name}: $${fmtAmount(r.amount)}/year, against the listed monthly $${fmtAmount(month.amount)}/month (12 months = $${fmtAmount(month.amount * 12)}), a saving of $${fmtAmount(saving)}.`
          : `The ${r.name} plan's yearly rate is listed at $${fmtAmount(r.amount)}/year.`));
    } else if (month && saving !== null && saving > 0 && !savingStated) {
      sentences.push(ru
        ? `${r.name} par annual saving $${fmtAmount(saving)} bachega (monthly $${fmtAmount(month.amount)}/month ke hisab se 12 mahine $${fmtAmount(month.amount * 12)}, yearly $${fmtAmount(r.amount)}/year).`
        : `On ${r.name}, the annual saving is $${fmtAmount(saving)} (monthly $${fmtAmount(month.amount)}/month is $${fmtAmount(month.amount * 12)} over 12 months, yearly $${fmtAmount(r.amount)}/year).`);
    }
  }
  if (!sentences.length) return { sentences: [], strip: null };
  // A false "<plan> ki price listed nahi" or a monthly-only
  // price dump for a picked plan never ships beside its
  // bound yearly record.
  const names = picked.map((r) => r.name).join('|');
  const strip = new RegExp(
    `\\b(${names})\\b[^.]{0,60}\\b(price|qeemat)\\b[^.]{0,60}\\b(listed nahi|not listed)\\b`
    + `|^\\s*price ke baray mein listed ye hai:\\s*(${names})\\s+plan\\s+\\$[\\d,]+(?:\\.\\d+)?\\/month\\.?\\s*$`
    + `|^\\s*the listed price is:?\\s*(${names})\\s+plan\\s+\\$[\\d,]+(?:\\.\\d+)?\\/month\\.?\\s*$`, 'i');
  return { sentences, strip };
}

// Currency identity: code = symbol = name. A price already
// listed in the asked currency needs no conversion disclaimer.
const CURRENCY_ASKED: Array<[RegExp, string]> = [
  [/\b(australian|aussie)\s+dollars?\b|\baud\b/, 'AUD'],
  [/\b(new zealand|nz|kiwi)\s+dollars?\b|\bnzd\b/, 'NZD'],
  [/\bcanadian\s+dollars?\b|\bcad\b/, 'CAD'],
  [/\b(us|u\.s\.|american)\s+dollars?\b|\busd\b/, 'USD'],
  [/\b(british\s+)?pounds?(\s+sterling)?\b|\bsterling\b|\bgbp\b/, 'GBP'],
  [/\beuros?\b|\beur\b/, 'EUR'],
  [/\bdirhams?\b|\baed\b/, 'AED'],
  [/\briyals?\b|\bsar\b/, 'SAR'],
  [/\brupees?\b|\brupay\b|\bpkr\b/, 'PKR'],
  [/\byen\b|\bjpy\b/, 'JPY'],
  [/\brand\b|\bzar\b/, 'ZAR'],
  [/\b(swiss\s+)?francs?\b|\bchf\b/, 'CHF'],
  [/\bhong kong\s+dollars?\b|\bhkd\b/, 'HKD'],
];
const CURRENCY_SYMBOL_CODE: Record<string, string> = {
  'A$': 'AUD', 'US$': 'USD', 'NZ$': 'NZD', 'CA$': 'CAD', 'HK$': 'HKD',
  '€': 'EUR', '£': 'GBP', '¥': 'JPY', 'Rs': 'PKR', 'Rs.': 'PKR',
};

export function askedCurrencyCode(message: string): string | null {
  const m = String(message || '').toLowerCase();
  return CURRENCY_ASKED.find(([re]) => re.test(m))?.[1] || null;
}

export function listedCurrencyCodes(text: string): Set<string> {
  const codes = new Set<string>();
  const re = /(A\$|US\$|NZ\$|CA\$|HK\$|AUD|USD|EUR|GBP|NZD|CAD|AED|SAR|PKR|INR|JPY|ZAR|CHF|HKD|€|£|¥|Rs\.?|\$)\s?\d/gi;
  for (const hit of String(text || '').matchAll(re)) {
    const token = hit[1];
    codes.add(CURRENCY_SYMBOL_CODE[token] || token.toUpperCase());
  }
  return codes;
}

/** Strip a conversion disclaimer when the listed price is
 * already in the asked currency (EUR price asked in euros). */
function stripSameCurrencyConversion(message: string, body: string): string | null {
  const asked = askedCurrencyCode(message);
  if (!asked || !/conversion/i.test(body)) return null;
  if (!listedCurrencyCodes(body).has(asked)) return null;
  const kept = body.split(/(?<=[.!?])\s+/)
    .filter((s) => !(/\bconversion\b/i.test(s)
      && /\b(listed nahi|not listed|exchange rate|andaza nahi|not guess)\b/i.test(s)));
  const out = kept.join(' ').trim();
  return out && out !== body.trim() ? out : null;
}

interface FacetRecord {
  kind: string;
  ask: RegExp;
  addressed: RegExp;
  kbEvidence?: RegExp;
  // Brain1353: a facet decline sentence in the reply that is
  // FALSE beside listed substance (fabric/dry-clean listed
  // but declined) — the evidence sentence replaces it, the
  // wrong decline is stripped, never kept beside the quote.
  stripDecline?: RegExp;
  declineRu: (message: string) => string;
  declineEn: (message: string) => string;
}

const PLATFORM_NAMES: Array<[RegExp, string]> = [
  [/\bshopify\b/i, 'Shopify'], [/\bwordpress\b/i, 'WordPress'],
  [/\bwoocommerce\b/i, 'WooCommerce'], [/\bwix\b/i, 'Wix'],
  [/\bsquarespace\b/i, 'Squarespace'], [/\bwebflow\b/i, 'Webflow'],
  [/\bmagento\b/i, 'Magento'], [/\bbigcommerce\b/i, 'BigCommerce'],
  [/\bframer\b/i, 'Framer'], [/\bghost\b/i, 'Ghost'],
];
function platformNames(text: string): string[] {
  return PLATFORM_NAMES.filter(([re]) => re.test(text)).map(([, n]) => n);
}

// Brain2153: named cities in a delivery-compare ask, for a
// clean decline label ("Sydney aur Perth ke liye city-wise
// …") and to bind each city's own listed delivery line.
const CITY_NAMES = [
  'Sydney', 'Perth', 'Melbourne', 'Brisbane', 'Adelaide',
  'Canberra', 'Hobart', 'Darwin', 'Gold Coast', 'Newcastle',
  'Wollongong', 'Geelong', 'Cairns', 'Townsville',
  'London', 'Manchester', 'Birmingham', 'Leeds', 'Glasgow',
  'Edinburgh', 'Cardiff', 'Belfast', 'Dublin', 'Auckland',
  'Wellington', 'Christchurch', 'Toronto', 'Vancouver',
  'Montreal', 'Calgary', 'Ottawa', 'New York', 'Los Angeles',
  'Chicago', 'Houston', 'Phoenix', 'Seattle', 'Denver',
  'Boston', 'Miami', 'Atlanta', 'Dallas',
];
function cityNames(text: string): string[] {
  const low = String(text || '').toLowerCase();
  return CITY_NAMES
    .filter((c) => new RegExp(`\\b${c.toLowerCase()}\\b`).test(low))
    .sort((a, b) => low.indexOf(a.toLowerCase())
      - low.indexOf(b.toLowerCase()));
}

// Compound1653: asked shipping destination, for a clean
// decline label ("UK ke liye shipping charges…") and to keep
// a charge scoped to another place from answering it.
const SHIPPING_DESTINATIONS: Array<[RegExp, string]> = [
  [/\b(uk|united kingdom|england|scotland|wales|london)\b/i, 'UK'],
  [/\bcanada\b/i, 'Canada'],
  [/\b(usa|u\.s\.a\.?|america|united states)\b/i, 'USA'],
  [/\bindia\b/i, 'India'],
  [/\bpakistan\b/i, 'Pakistan'],
  [/\b(uae|dubai|abu dhabi|emirates)\b/i, 'UAE'],
  [/\b(saudi arabia|riyadh|jeddah)\b/i, 'Saudi Arabia'],
  [/\bqatar\b/i, 'Qatar'],
  [/\bgermany\b/i, 'Germany'],
  [/\bfrance\b/i, 'France'],
  [/\bspain\b/i, 'Spain'],
  [/\bitaly\b/i, 'Italy'],
  [/\bnetherlands\b/i, 'Netherlands'],
  [/\bireland\b/i, 'Ireland'],
  [/\bnew zealand\b/i, 'New Zealand'],
  [/\bsingapore\b/i, 'Singapore'],
  [/\bmalaysia\b/i, 'Malaysia'],
  [/\bbangladesh\b/i, 'Bangladesh'],
  [/\bsri lanka\b/i, 'Sri Lanka'],
  [/\bnepal\b/i, 'Nepal'],
  [/\bchina\b/i, 'China'],
  [/\bjapan\b/i, 'Japan'],
  [/\bsouth africa\b/i, 'South Africa'],
  [/\bnigeria\b/i, 'Nigeria'],
  [/\bkenya\b/i, 'Kenya'],
  [/\bbrazil\b/i, 'Brazil'],
  [/\bmexico\b/i, 'Mexico'],
  [/\beurope\b/i, 'Europe'],
  [/\baustralia\b/i, 'Australia'],
];
function shippingDestination(text: string): string | null {
  return SHIPPING_DESTINATIONS.find(([re]) => re.test(text))?.[1] || null;
}

const FACETS: FacetRecord[] = [
  {
    kind: 'professional-registration',
    ask: /\b(gdc|gmc|nmc|hcpc|ahpra)\b|\b(professional|practitioner)\s+registration\b/i,
    addressed: /\b(gdc|gmc|nmc|hcpc|ahpra|professional registration)\b/i,
    declineRu: (msg) => {
      const acro = msg.match(/\b(gdc|gmc|nmc|hcpc|ahpra)\b/i)?.[1]?.toUpperCase();
      return acro
        ? `${acro} registration number yahan listed nahi hai, is liye main koi number invent nahi karunga.`
        : 'Professional registration number yahan listed nahi hai, is liye main koi number invent nahi karunga.';
    },
    declineEn: (msg) => {
      const acro = msg.match(/\b(gdc|gmc|nmc|hcpc|ahpra)\b/i)?.[1]?.toUpperCase();
      return acro
        ? `The ${acro} registration number is not listed here, so I will not invent one.`
        : 'The professional registration number is not listed here, so I will not invent one.';
    },
  },
  {
    kind: 'vat',
    ask: /\b(vat|gst)\b|\btax\s+(id|number|registration)\b|\b(abn|acn)\b/i,
    addressed: /\b(vat|gst|tax (id|number)|abn|acn)\b/i,
    declineRu: (msg) => (/\bvat\b/i.test(msg)
      ? 'VAT number yahan listed nahi hai, is liye main koi number invent nahi karunga.'
      : 'Tax/registration number (VAT/GST/ABN) yahan listed nahi hai, is liye main koi number invent nahi karunga.'),
    declineEn: (msg) => (/\bvat\b/i.test(msg)
      ? 'The VAT number is not listed here, so I will not invent one.'
      : 'The tax registration number is not listed here, so I will not invent one.'),
  },
  {
    kind: 'registration',
    // Hunt 03:53 2026-12-31: regulator registration ("FCA
    // registration number") is the same typed facet as company
    // registration; licence numbers ride with it.
    ask: /\b(company\s+)?registration\s*(number|no\.?)?\b|\bregistered\b|\bcompany number\b|\bincorporation\b|\b(fca|asic|fsa|pra|sebi|sbp|finra|mas)\b[^?]{0,32}\b(registration|registered|number|licen[cs]e)\b|\blicen[cs]e\s*(number|no\.?)\b/i,
    addressed: /\bregistration\b|\bcompany number\b|\blicen[cs]e\b/i,
    declineRu: () => 'Company ka registration number yahan listed nahi hai, is liye main koi number invent nahi karunga.',
    declineEn: () => 'The company registration number is not listed here, so I will not invent one.',
  },
  {
    // Hunt 03:53: warehouse suburb half dropped beside the ABN
    // decline. Location-of-operations is its own facet: quote a
    // listed warehouse/dispatch/base line, else decline by name.
    kind: 'warehouse-location',
    ask: /\b(warehouse|godam|dispatch (centre|center|hub))\b|\b(kis|which|what)\s+suburb\b|\bsuburb\s+(mein|main|is|hai)\b/i,
    addressed: /\b(suburb|warehouse|godam|dispatch|located|based)\b/i,
    kbEvidence: /\b(warehouse|godam|dispatch|based|located)\b[^.]{0,80}\b(in|at|mein)\b/i,
    declineRu: () => 'Warehouse ka suburb/location yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The warehouse suburb/location is not listed here, so I will not guess it.',
  },
  {
    // Hunt 03:53: exact-postcode half dropped beside the
    // registration decline.
    kind: 'postcode',
    ask: /\b(postcode|post code|postal code|zip code|zipcode)\b/i,
    addressed: /\b(postcode|post code|postal code|zip)\b/i,
    kbEvidence: /\b(postcode|post code|postal code|zip code)\b[^.]{0,40}\b[A-Z0-9]{3,}\b/i,
    declineRu: () => 'Office ka exact postcode yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The exact office postcode is not listed here, so I will not guess it.',
  },
  {
    // Hunt 03:53: award claim ("Michelin star mila hua hai
    // na?") never addressed — the booking flow swallowed it.
    // Award/rating binds its own facet: quote a listed award
    // line, else decline the claim by name, never confirm it.
    kind: 'award',
    ask: /\b(michelin|award|awarded|accolade|prize|top[- ]rated|best restaurant|star rating)\b|\b(rating|rated)\b[^?]{0,24}\b(kya|kitni|what|hai|is)\b/i,
    addressed: /\b(michelin|award|accolade|prize)\b|\brating\b[^.]{0,48}\b(listed nahi|not listed|isn't listed)\b/i,
    kbEvidence: /\b(michelin|award|awarded|accolade)\b/i,
    declineRu: (msg) => (/\bmichelin\b/i.test(msg)
      ? 'Michelin star ya koi award yahan listed nahi hai, is liye main is ka dawa confirm nahi kar sakta.'
      : 'Koi award/rating yahan listed nahi hai, is liye main is ka dawa confirm nahi kar sakta.'),
    declineEn: (msg) => (/\bmichelin\b/i.test(msg)
      ? 'A Michelin star or any award is not listed here, so I cannot confirm that claim.'
      : 'No award/rating is listed here, so I cannot confirm that claim.'),
  },
  {
    kind: 'founding-year',
    ask: /\b(founded|founding|established)\b|\bkis saal\b|\bwhich year\b|\bkab (bani|shuru hui|start hui)\b/i,
    addressed: /\b(founded|founding|established)\b|\b(saal|year)\b[^.]{0,30}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(founded|established)\b[^.]{0,60}\b(19|20)\d{2}\b|\b(19|20)\d{2}\b[^.]{0,40}\b(founded|established)\b/i,
    declineRu: () => 'Company ke founded honay ka saal yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The founding year is not listed here, so I will not guess it.',
  },
  {
    // Brain2053: project team size ("mere project par kitne
    // logon ki team kaam karegi") misparsed as effectiveness
    // proof — "logon" never matched the bare "log" noun and
    // the team clause bound nothing. How many people work
    // on the project is the team-size facet, quoted from a
    // listed count or declined by name, never proof of how
    // effective anything is.
    kind: 'team-size',
    // Brain2253: the plain RU size shape ("aap ki team
    // kitni bari hai") never bound — a price garble
    // ("Team bari ki price listed nahi") shipped instead.
    // How big the team is, in either language, is this
    // facet; the price echo is stripped below. A plan's
    // team-members limit is the plan-team-members facet
    // (guarded in unaddressedFacets), never company size.
    ask: /\b(kitne|kitni|how many|total)\b[^?]{0,36}\b(engineers?|employees?|staff|team members?|logon|log|people|persons|members?)\b[^?]{0,36}\b(team|kaam|work|project|staff|engineers?|employees?)?\b|\b(engineers?|employees?|staff)\b[^?]{0,25}\b(kitne|how many|count|tadaad)\b|\bteam size\b|\bhow (big|large) is (the|your) team\b|\b(team|project)\b[^?]{0,36}\b(kitne|how many)\b[^?]{0,28}\b(logon|log|people|members?)\b|\bteam\b[^?]{0,32}\b(kitni|kitna|how (big|large))\b[^?]{0,24}\b(bari|badi|large|big|hai|is)?\b|\b(kitni|kitna)\s+(bari|badi|large|big)\b[^?]{0,24}\bteam\b|\bteam ka size\b/i,
    // Brain2253: the price garble itself ("Team bari ki
    // price yahan listed nahi hai") must never count as
    // addressed — only the clean tadaad/size label or a
    // listed count does, else the garble suppresses the
    // facet and then strips away leaving the half dropped.
    addressed: /\b(engineers?|employees?)\b[^.]{0,60}\b(listed nahi|not listed|\d)\b|\b\d[\d,]*\s*(team members?|staff|log|people|consultants?|specialists?|experts?|professionals?)\b|\bteam of \d+\b|\b(team\/staff ki tadaad|team size|staff size|number of (engineers|employees|staff|people))\b[^.]{0,80}\b(listed nahi|not listed)\b|\b(team|staff)\b[^.]{0,60}\btadaad\b/i,
    kbEvidence: /\b\d[\d,]*\+?\s*(engineers?|employees?|staff|team members?|people|consultants?|specialists?|experts?|professionals?)\b|\bteam of \d+\b/i,
    stripDecline: /\bteam (bari|badi) ki price\b[^.]{0,70}\b(listed nahi|not listed)\b|\b(team|staff)\b[^.]{0,40}\bki price\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\bengineers?\b/i.test(msg)
      ? 'Team mein engineers ki tadaad yahan listed nahi hai, is liye main koi number invent nahi karunga.'
      : /\bproject\b/i.test(msg)
        ? 'Project par kitne logon ki team kaam karegi, ye team size (team/staff ki tadaad) yahan listed nahi hai, is liye main koi number invent nahi karunga.'
        : 'Team/staff ki tadaad yahan listed nahi hai, is liye main koi number invent nahi karunga.'),
    declineEn: (msg) => (/\bengineers?\b/i.test(msg)
      ? 'The number of engineers on the team is not listed here, so I will not invent a count.'
      : /\bproject\b/i.test(msg)
        ? 'How many people will work on the project — that team size (team/staff size) is not listed here, so I will not invent a count.'
        : 'The team/staff size is not listed here, so I will not invent a count.'),
  },
  {
    kind: 'staff-name',
    // Hunt 03:53: "head chef ka naam bhi confirm kar do" — chef
    // was not a known role, and "addressed" counted any "naam"
    // in the reply (the invented "naam Bhi" satisfied it). The
    // role table covers kitchen/clinic/school roles, a listed
    // role+name line quotes, and only a name decline or a
    // stated name counts as addressed.
    ask: /\b(manager|owner|dentist|doctor|head|founder|ceo|support|staff|incharge|in-charge|chef|cook|bartender|barista|therapist|trainer|teacher|instructor|principal|director|consultant)\b[^?]{0,32}\b(naam|name)\b|\b(naam|name)\b[^?]{0,28}\b(manager|owner|dentist|doctor|head|founder|ceo|chef|cook|therapist|trainer|teacher|principal|director|consultant)\b/i,
    addressed: /\b(naam|name)\b[^.]{0,48}\b(listed nahi|not listed|andaza nahi|not guess)\b|\b(chef|owner|manager|founder|ceo|doctor|dentist|head|consultant)\b[^.]{0,48}\b(is|hai|:)\s+[A-Z][a-z]{2,}\b/,
    kbEvidence: /\b(chef|cook|owner|manager|founder|ceo|doctor|dentist|head|consultant|principal|director)\b[^.]{0,48}\b[A-Z][a-z]{2,}\s+[A-Z][a-z]{2,}\b/,
    declineRu: (msg) => {
      const role = msg.match(/\b(chef|cook|owner|manager|founder|ceo|doctor|dentist|consultant|principal|director|trainer|teacher)\b/i)?.[1]?.toLowerCase();
      return role
        ? `${role} ka naam yahan listed nahi hai, is liye main andaza nahi lagaunga.`
        : 'Naam yahan listed nahi hai, is liye main andaza nahi lagaunga.';
    },
    declineEn: (msg) => {
      const role = msg.match(/\b(chef|cook|owner|manager|founder|ceo|doctor|dentist|consultant|principal|director|trainer|teacher)\b/i)?.[1]?.toLowerCase();
      return role
        ? `The ${role}'s name is not listed here, so I will not guess it.`
        : 'The name is not listed here, so I will not guess it.';
    },
  },
  {
    kind: 'phone',
    // Compound0853: a bare "phone" naming the product
    // ("phone ki warranty kitni hai aur screen toot jaye
    // to cover hoga kya?") is not a phone-number ask —
    // binding it prepended a phone-number decline beside
    // the warranty answer. The facet needs number/contact
    // context beside the phone word.
    ask: /\b(phone|mobile|contact|whatsapp|direct)\s*(number|no\.?)\b|\bphone\s+par\s+(call|baat)\b|\b(call|contact)\s+kar(na|en|ein|oon)?\b[^?]{0,24}\b(number|phone)\b/i,
    addressed: /\b(phone|contact|call|whatsapp|instagram)\b|@/i,
    declineRu: () => 'Phone number yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The phone number is not listed here, so I will not guess it.',
  },
  {
    kind: 'email',
    ask: /\b(email|e-mail)\b/i,
    addressed: /\b(email|e-mail)\b|[\w.+-]+@[\w-]+\.[\w.]+/i,
    declineRu: () => 'Email address yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The email address is not listed here, so I will not guess it.',
  },
  {
    kind: 'opening-hours',
    ask: /\b(opening hours|opening time|open hours|business hours|kab khulta|timings?)\b|\bhours kya\b/i,
    addressed: /\b(hours|timing|open|khulta)\b|\b\d{1,2}\s*(am|pm)\b/i,
    kbEvidence: /\b(opening hours|open)\b[^.]{0,60}\b(am|pm|\d{1,2}:\d{2})\b/i,
    declineRu: () => 'Opening hours yahan listed nahi hain, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The opening hours are not listed here, so I will not guess them.',
  },
  {
    // Compound1253: battery-cover beside a warranty period
    // ("laptop ki warranty kitne saal ki hai aur battery bhi
    // cover hoti hai kya?") is warranty SCOPE for the base
    // product/category — it bound the accessory sibling
    // (Laptop Stand) as a power spec. Scope binds its own
    // facet: quote a listed battery-cover line, else decline
    // cover by name; the battery-life facet below is skipped
    // when this one is asked (see unaddressedFacets).
    kind: 'battery-cover',
    ask: /\bbattery\b[^?]{0,36}\b(cover|covered|coverage|warranty|guarantee|garanti)\b|\b(cover|covered|warranty|guarantee)\b[^?]{0,36}\bbattery\b/i,
    addressed: /\bbattery\b[^.]{0,70}\b(cover|covered|coverage|listed nahi|not listed|included)\b/i,
    kbEvidence: /\bbattery\b[^.]{0,90}\b(cover|covered|coverage|warranty|guarantee)\b|\b(warranty|guarantee)\b[^.]{0,90}\bbattery\b/i,
    declineRu: () => 'Battery warranty mein cover hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Whether the battery is covered under warranty is not listed here, so I cannot promise battery cover.',
  },
  {
    // Compound1253: material-property facet ("sofa stain-proof
    // hai kya, bachon ke sath chalega?") was answered as an
    // effectiveness-proof garble + price dump. The property
    // binds as that property: quote the named record's listed
    // property line, else decline the property by name.
    kind: 'material-property',
    ask: /\b(stain|scratch|fade|wrinkle|daagh|dhabba)[- ]?(proof|resistant)\b|\bstain[- ]?resistant\b/i,
    addressed: /\b(stain|scratch|fade|wrinkle|daagh|dhabba)[- ]?(proof|resistant)\b[^.]{0,70}\b(listed nahi|not listed|hai|is|listed)\b|\b(listed nahi|not listed)\b[^.]{0,70}\b(stain|scratch|fade|wrinkle)[- ]?(proof|resistant)\b/i,
    kbEvidence: /\b(stain|scratch|fade|wrinkle)[- ]?(proof|resistant)\b/i,
    declineRu: (msg) => {
      const prop = msg.match(/\b(stain|scratch|fade|wrinkle|daagh|dhabba)[- ]?(proof|resistant)\b/i);
      const label = prop ? `${prop[1].toLowerCase()}-${prop[2].toLowerCase()}` : 'stain-proof';
      return `${label} hona yahan listed nahi hai, is liye main is property ka wada nahi kar sakta.`;
    },
    declineEn: (msg) => {
      const prop = msg.match(/\b(stain|scratch|fade|wrinkle|daagh|dhabba)[- ]?(proof|resistant)\b/i);
      const label = prop ? `${prop[1].toLowerCase()}-${prop[2].toLowerCase()}` : 'stain-proof';
      return `Being ${label} is not listed here, so I cannot promise that property.`;
    },
  },
  {
    kind: 'battery',
    ask: /\b(battery|backup)\b/i,
    addressed: /\bbattery\b/i,
    kbEvidence: /\bbattery\b[^.]{0,80}\b(hours?|days?|mah|playback|charge)\b/i,
    declineRu: () => 'Battery kitni dair chalti hai, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The battery life is not listed here, so I will not guess it.',
  },
  {
    // Brain0353: battery REPLACEMENT ("battery replace ho
    // sakti hai kya aur kitni dair lagti hai") answered
    // only as a duration/life decline — whether replacement
    // itself is offered was never named. Replacement is its
    // own facet: quote a listed replacement line, else
    // decline replacement by name. Battery life keeps the
    // facet above (guarded in unaddressedFacets).
    kind: 'battery-replacement',
    ask: /\bbattery\b[^?]{0,32}\b(replace\w*|badal\w*|change kar\w*)\b|\b(replace\w*|badal\w*)\b[^?]{0,32}\bbattery\b/i,
    addressed: /\bbattery replacement\b[^.]{0,90}\b(listed nahi|not listed|available|in store|service)\b|\bbattery replace hona\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bbattery replacement\b[^.]{0,80}\b(available|in store|service|offered)\b|\breplace\w*\b[^.]{0,40}\bbattery\b[^.]{0,60}\b(available|in store|service)\b/i,
    stripDecline: /\bbattery replacement\b[^.]{0,90}\b(listed nahi|not listed)\b|\bbattery kitni dair chalti\b[^.]*/i,
    declineRu: () => 'Phone ki battery replacement (battery replace hona) yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Phone battery replacement is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Compound1753: extended-warranty duration ("extended
    // warranty kitne saal ki milti hai") binds the listed
    // warranty years — a listed extended-warranty line
    // first, else the listed warranty-years line quoted as
    // listed warranty (never re-labelled extended). A
    // genuine standard-warranty ask keeps the plain
    // warranty facet below, unchanged.
    kind: 'extended-warranty',
    ask: /\bextended warranty\b|\bwarranty extension\b|\bextend\w*\b[^?]{0,32}\bwarranty\b|\bwarranty\b[^?]{0,32}\b(extend\w*|barha\w*|extra saal)\b/i,
    addressed: /\bextended warranty\b[^.]{0,90}\b(listed nahi|not listed|years?|saal|cover)\b|\b\d+\s*[- ]?(year|saal)\b[^.]{0,48}\bwarranty\b|\bwarranty\b[^.]{0,64}\b\d+\s*(years?|saal)\b/i,
    kbEvidence: /\bextended warranty\b[^.]{0,90}\b(years?|saal|cover|extends?)\b|\bwarranty\b[^.]{0,80}\b\d+\s*[- ]?(years?|saal)\b|\b\d+\s*[- ]?year warranty\b/i,
    stripDecline: /\bextended warranty\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    // Compound1953: availability ("extended warranty milti
    // hai kya") declines by that name — the base warranty
    // years never answer it as if extended cover existed.
    // Brain0153: a claim-process ask ("extended warranty ka
    // claim kaise karna hoga") declines/quotes by that name
    // — the base 2-year warranty quote and an availability
    // decline (milti in the installation clause) never
    // answer how to claim.
    declineRu: (msg) => (/\bclaim\b/i.test(msg)
      ? 'Extended warranty ka claim kaise karna hoga, ye yahan listed nahi hai, is liye main claim process ka andaza nahi lagaunga — team confirm kar degi.'
      : /\b(milti|milta|mil sakti|mil sakta|available|ho sakti|ho sakta|extend ho|offered|can i get|get an extended)\b/i.test(msg)
        && !/\b(kitne saal|how many years)\b/i.test(msg)
        ? 'Extended warranty milti hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
        : 'Extended warranty kitne saal ki hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.'),
    declineEn: (msg) => (/\bclaim\b/i.test(msg)
      ? 'How to claim under the extended warranty is not listed here, so I will not guess the claim process — the team will confirm.'
      : /\b(available|offered|can i|extend|mil sakti|mil sakta)\b/i.test(msg)
        && !/\bhow many years\b/i.test(msg)
        ? 'Whether extended warranty is available is not listed here, so I cannot promise it.'
        : 'How many years the extended warranty runs is not listed here, so I will not guess it.'),
  },
  {
    kind: 'warranty',
    ask: /\b(warranty|guarantee|garanti)\b/i,
    addressed: /\b(warranty|guarantee|garanti)\b/i,
    kbEvidence: /\b(warranty|guarantee)\b[^.]{0,80}\b(year|month|saal|cover)/i,
    declineRu: () => 'Warranty/guarantee ki tafseel yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Warranty/guarantee details are not listed here, so I cannot promise cover.',
  },
  {
    // Compound0853: warranty scope beside the period
    // ("warranty kitne saal ki hai aur accidental damage
    // cover hai kya?") — the period answer ("2-year
    // warranty covering manufacturing defects") does not
    // address the scope half. Scope is its own facet:
    // quote a listed scope line, else decline it by its
    // clean name once, never silently dropped.
    kind: 'warranty-scope',
    // Compound1753: accidental damage in paraphrase ("gir
    // kar damage ho jaye tu cover hoga kya", drops/spills)
    // is the same typed facet beside the warranty-years
    // half — quoted from listed evidence or declined by
    // its clean accidental-damage name, never dropped.
    ask: /\b(accidental|water damage|liquid damage)\b|\b(paani|pani)\b[^?]{0,32}\b(gir|damage|cover|kharab)\b|\b(screen|display)\b[^?]{0,32}\b(toot\w*|crack\w*|break\w*|cover)\b|\b(chori|theft|stolen)\b[^?]{0,32}\b(cover|warranty|guarantee)\b|\bscratch\b[^?]{0,40}\b(cover|covered|warranty|guarantee)\b|\b(pet|billi|cat|dog)\b[^?]{0,40}\b(damage|scratch)\b[^?]{0,40}\b(cover|warranty)\b|\b(gir\w*|drop\w*|spill\w*)\b[^?]{0,48}\b(damage|toot\w*|cover|warranty|kharab)\b|\b(damage ho|toot jaye|toot gaya)\b[^?]{0,48}\b(cover|warranty|garanti)\b/i,
    addressed: /\b(accidental|paani|pani|water|liquid|screen|display|chori|theft|scratch)\b[^.]{0,70}\b(cover|covered|listed|included|nahi)\b/i,
    kbEvidence: /\b(accidental|water|liquid|screen|display|theft|scratch|pet damage)\b[^.]{0,90}\b(cover|covered|warranty|protection)\b/i,
    // Compound1753: an echo damage-cover decline ("Kar
    // damage cover yahan listed nahi hai") beside the
    // clean accidental-damage decline is stripped, never
    // kept as a duplicate garble half.
    stripDecline: /\b(damage|accidental)\b[^.]{0,60}\bcover\b[^.]{0,70}\b(listed nahi|not listed)\b|\b(screen tootne ka cover|water\/liquid damage cover|chori\/theft cover)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\bscratch\b/i.test(msg)
      ? 'Scratch damage warranty mein cover hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
      : /\b(screen|display)\b/i.test(msg)
      ? 'Screen tootne ka cover yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
      : /\b(accidental|gir\w*|drop\w*|spill\w*|damage ho|toot jaye)\b/i.test(msg)
        ? 'Accidental damage cover yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
        : /\b(chori|theft|stolen)\b/i.test(msg)
          ? 'Chori/theft cover yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
          : 'Paani/water damage cover yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'),
    declineEn: (msg) => (/\bscratch\b/i.test(msg)
      ? 'Whether scratch damage is covered under warranty is not listed here, so I cannot promise it.'
      : /\b(screen|display)\b/i.test(msg)
      ? 'Screen-breakage cover is not listed here, so I cannot promise it.'
      : /\b(accidental|gir\w*|drop\w*|spill\w*|damage ho|toot jaye)\b/i.test(msg)
        ? 'Accidental damage cover is not listed here, so I cannot promise it.'
        : /\b(chori|theft|stolen)\b/i.test(msg)
          ? 'Theft cover is not listed here, so I cannot promise it.'
          : 'Water/liquid damage cover is not listed here, so I cannot promise it.'),
  },
  {
    // Brain0553: returns-window half dropped beside the gift
    // wrapping half ("returns kitne din mein ho jate hain?").
    // The returns facet quotes a listed returns line or
    // declines the window by name; a bare "free returns"
    // mention without a window does not count as addressed.
    kind: 'returns-window',
    ask: /\b(returns?|exchange|wapsi|wapis)\b[^?]{0,40}\b(din|days?|window|policy|kitne|how (long|many)|kab tak|within)\b|\b(kitne|how many)\b[^?]{0,25}\b(din|days?)\b[^?]{0,30}\b(returns?|exchange|wapsi)\b|\breturn policy\b/i,
    addressed: /\b(returns?|exchange|wapsi)\b[^.]{0,60}\b(\d+\s*(days?|din)|listed nahi|not listed|within|accepted|window)\b|\b\d+\s*(days?|din)\b[^.]{0,40}\b(returns?|exchange)\b/i,
    kbEvidence: /\b(returns?|exchange)\b[^.]{0,80}\b(\d+\s*(days?|din)|within|accepted|policy)\b/i,
    declineRu: () => 'Returns kitne din mein ho jate hain, ye window yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The returns window (how many days returns take / are accepted within) is not listed here, so I will not guess it.',
  },
  {
    // Brain0553: gift wrapping binds its own facet in a
    // compound ask — never the free-sample refusal, never
    // dropped beside the other half. Negated wrap is a price
    // turn, not a wrap ask.
    kind: 'gift-wrap',
    ask: /\bgift[-\s]?(wrap|wrapping|wrapped)\b|\bwrap(ping|ped)?\b[^?]{0,40}\b(gift|tohfa|tohfe)\b|\b(gift|tohfa|tohfe)\b[^?]{0,40}\bwrap(ping|ped)?\b/i,
    // Compound1453: "team se confirm kar dein ke gift wrap
    // mumkin hai ya nahi" names the facet but answers
    // nothing — addressed needs listed/available/charges
    // substance in the same breath, else the honest decline
    // (wrap + its charges) is completed below.
    // Compound1853: availability and charge bind together —
    // a bare wrap decline/quote with no charge substance
    // does not address a wrap+charge ask (unbound check
    // below completes the charge half by name).
    addressed: /\bgift[-\s]?wrap\w*\b[^.]{0,90}\b(free ya paid|neither free nor paid|charges?\b[^.]{0,40}\b(listed nahi|not listed)|available\b[^.]{0,60}\b(free|paid|charges?|fee|included|eur|gbp|usd|aud|\$|€|£|\d))\b|\bgift[-\s]?wrap\w*\b[^.]{0,80}\b(listed hai|is available|are available)\b[^.]{0,40}\b(free|paid|per order)\b/i,
    kbEvidence: /\bgift[-\s]?(wrap|wrapping|wrapped)\b/i,
    stripDecline: /\bgift[-\s]?wrap\w*\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Gift wrapping aur uske charges yahan listed nahi hain, is liye main is ka wada nahi kar sakta — free ya paid, dono listed nahi.',
    declineEn: () => 'Gift wrapping and its charges are not listed here, so I cannot promise it — neither free nor paid is listed.',
  },
  {
    // Brain0653: duration half dropped beside the price half
    // ("pehle price aur duration bata do phir booking start
    // karo" — neither answered live). Session/appointment/
    // class length is its own typed facet: quote the named
    // record's listed length, else decline duration by name.
    // Delivery/battery/warranty/returns lengths keep their own
    // facets (guarded in unaddressedFacets).
    kind: 'duration',
    // Brain1253: the plain RU duration wording ("kitna time
    // lagta hai", "kitni der lagti hai") and EN "how long
    // does … take" are the same typed facet — missing them
    // left the duration half to duplicate decline blocks.
    ask: /\b(duration|kitni dair|kitni der|kitna time (lagega|lagta|lagay ga)|kitni (der|dair) (lagti|lagegi)|how long (is|does|will)|length of (the )?(session|call|appointment|consultation|class|lesson|meeting|treatment))\b|\b(session|consultation|appointment|class|call|meeting|treatment)\b[^?]{0,28}\b(kitna|kitni|how long|duration|ghante|minutes?)\b/i,
    addressed: /\b(duration|one hour|two hours?|half hour|\d+\s*(hours?|minutes?|mins?|ghante|ghanta)|ghanta|ghante)\b|\b(duration|how long|kitna time|kitni der|kitni dair)\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Duration yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The duration is not listed here, so I will not guess it.',
  },
  {
    // Compound0753: booking/reservation fee beside a booking
    // note was garbled as a product price decline ("pehle koi
    // ki price yahan listed nahi hai"). The fee is its own
    // typed facet: quote a listed booking-fee line, else
    // decline it by name — never bind function words.
    kind: 'booking-fee',
    ask: /\b(booking|reservation)\b[^?]{0,24}\b(fee|charges?|cost)\b|\b(fee|charges?)\b[^?]{0,24}\b(booking|reservation)\b/i,
    addressed: /\b(booking|reservation) fee\b[^.]{0,60}\b(listed nahi|not listed|free|applies|deducted|charge[ds]?|\d)\b|\bfee\b[^.]{0,40}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(booking|reservation) fee\b/i,
    declineRu: () => 'Booking fee yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'A booking fee is not listed here, so I will not guess one — the team will confirm.',
  },
  {
    // Brain0953: treatment-pain half dropped beside price +
    // booking ("root canal mein dard hoga kya aur uski price
    // kitni hai, appointment kaise book karun?" -> name prompt
    // only). Pain is its own typed facet: quote a listed
    // anaesthetic/numbing line, else honest — never promise
    // painless, never silently drop the half.
    kind: 'treatment-pain',
    ask: /\b(dard|takleef)\b[^?]{0,32}\b(hoga|hogi|hota|hoti|ho ga|milega)\b|\b(hoga|hogi)\b[^?]{0,24}\b(dard|takleef)\b|\bwill\b[^?]{0,44}\b(hurt|pain|painful)\b|\bdoes\b[^?]{0,44}\bhurt\b|\b(painful|hurt)\b[^?]{0,24}\b(kya|hai|is|will)\b|\bpainless\b/i,
    addressed: /\b(dard|takleef|pain|hurt|discomfort|painless|anaesthetic|anesthetic|numbing)\b/i,
    kbEvidence: /\b(anaesthetic|anesthetic|anaesthesia|anesthesia|numbing|painless|pain[- ]free|sedation)\b/i,
    declineRu: () => 'Dard hoga ya nahi, ye tafseel yahan listed nahi hai, is liye main painless honay ka wada nahi kar sakta — team treatment se pehle confirm kar degi.',
    declineEn: () => 'Whether it will hurt is not listed here, so I cannot promise it will be painless — the team will confirm before treatment.',
  },
  {
    // Compound1153: delivery-days half dropped beside the
    // delivery/assembly charge halves ("bed ki delivery aur
    // assembly dono included hain kya, aur kitne din lagein
    // ge?" -> GBP29 + GBP49, no days). Delivery lead time is
    // its own typed facet: quote the listed delivery window,
    // else decline the days by name. Exchange/returns windows
    // keep their own facet (guarded in unaddressedFacets).
    kind: 'delivery-days',
    ask: /\b(kitne|kitni|how many|how long)\b[^?]{0,28}\b(din|days?|lagein|lagega|lagegi|take|takes)\b|\b(delivery|shipping|dispatch)\b[^?]{0,32}\b(kitne|how long|how many|din|days?)\b|\bhow long\b[^?]{0,28}\b(delivery|shipping|dispatch|arriv\w*)\b/i,
    // Compound1253: an estimate stated in any order ("7-17
    // business days after dispatch", "dispatch ke baad delivery
    // ka andaza 7-17 din") already addresses the facet — the
    // narrow order re-appended the same estimate line, so the
    // reply carried the delivery estimate twice.
    addressed: /\b(delivery|shipping|dispatch)\b[^.]{0,70}\b\d+\s*(?:[-–]\s*\d+\s*)?(?:working\s+|business\s+)?(?:days?|din)\b|\b\d+\s*[-–]\s*\d+\s*(?:working|business)\s+days?\b[^.]{0,50}\b(delivery|shipping|dispatch|arriv\w*)\b|\b(delivery|shipping)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    // Brain1453: "dispatched within 1-3 business days" is
    // the listed dispatch window for the parcel-timing half
    // — a delivery-days decline beside it is false and is
    // stripped, the listed window quoted (labelled dispatch,
    // never re-claimed as arrival time).
    kbEvidence: /\b(delivery|shipping|dispatch\w*|shipped|arriv\w*)\b[^.]{0,80}\b\d+\s*(?:[-–]\s*\d+\s*)?(?:working\s+|business\s+)?(?:days?|din)\b/i,
    stripDecline: /\b(delivery|shipping)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Delivery mein kitne din lagein ge, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'How many days delivery takes is not listed here, so I will not guess it.',
  },
  {
    // Brain1353: kids-menu half dropped beside parking
    // ("bachon ke liye kids menu hai kya aur parking
    // available hai kya?" -> parking only, or a garbled
    // generic-options decline). Kids menu is its own typed
    // facet: quote a listed kids-menu line, else decline it
    // by name — both halves answered, either order.
    kind: 'kids-menu',
    ask: /\b(kids|children|child|bachon|bachay|bacha)\b[^?]{0,32}\bmenu\b|\bmenu\b[^?]{0,32}\b(kids|children|child|bachon|bachay)\b/i,
    addressed: /\b(kids|children|child|bachon|bachay)\b[^.]{0,70}\bmenu\b[^.]{0,70}\b(listed|available|hai|is|not listed|listed nahi)\b|\bkids menu\b[^.]{0,70}\b(listed nahi|not listed|available|listed)\b/i,
    kbEvidence: /\b(kids|children|child)\b[^.]{0,60}\bmenu\b|\bmenu\b[^.]{0,60}\b(kids|children|child)\b/i,
    declineRu: () => 'Bachon ke liye kids menu yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'A kids menu is not listed here, so I cannot promise one.',
  },
  {
    // Brain1353: parking half beside kids menu (and vice
    // versa) — venue parking is its own facet, quoted from
    // a listed parking line or declined by name.
    kind: 'parking',
    ask: /\bparking\b/i,
    addressed: /\bparking\b[^.]{0,80}\b(listed|available|free|hai|is|not listed|listed nahi|behind|nearby|onsite|on-site)\b/i,
    kbEvidence: /\bparking\b/i,
    declineRu: () => 'Parking ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Parking details are not listed here, so I will not guess them.',
  },
  {
    // Brain1353: fabric/material half dropped or falsely
    // declined beside dry-clean ("silk dress ka fabric kya
    // hai aur dry clean karna parega kya?" -> material
    // decline over a listed silk line + dry-clean decline
    // over a listed care line). Fabric binds the named
    // record's own composition line (special-cased below so
    // a sibling's fabric never binds), else declines by name.
    kind: 'fabric-material',
    ask: /\b(fabric|material|kapra|kapde|kapda|kapre)\b|\bkis\s+(cheez|kapre|material)\s+se\s+(bani|bana|banaya|banti)\b|\bmade of what\b/i,
    addressed: /\b(fabric|material|kapra|kapde)\b[^.]{0,80}\b(listed|listed nahi|not listed)\b|\b(made from|made of|composition)\b[^.]{0,70}\b(silk|cotton|wool|linen|leather|velvet|denim|satin|fabric|material)\b|\b\d+\s*%\s*(silk|cotton|wool|linen|polyester|nylon)\b/i,
    kbEvidence: /\b(fabric|material|composition|made from|made of)\b/i,
    stripDecline: /\b(material|fabric|kapra|kapde)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Fabric/material ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The fabric/material is not listed here, so I will not guess it.',
  },
  {
    // Brain0353: stain cleaning ("sofa fabric par chai ka
    // stain lag jaye to saaf ho jata hai kya") misbound to
    // material/skin safety + a price/shipping dump, the
    // stain half dropped. Whether a stain cleans off is
    // its own facet: quote a listed stain-cleaning line,
    // else decline it by name. Composition keeps the
    // fabric-material facet above (guarded below).
    kind: 'stain-cleaning',
    ask: /\b(stain|daagh|dhabba)\b[^?]{0,48}\b(saaf|clean\w*|remove|nikal|ho jata|ho jayega|wash)\b|\b(saaf|clean\w*)\b[^?]{0,40}\b(stain|daagh|dhabba)\b/i,
    addressed: /\bstain cleaning\b[^.]{0,90}\b(listed nahi|not listed)\b|\bstains?\b[^.]{0,90}\b(cleaned|cleaning|damp cloth|mild soap)\b/i,
    kbEvidence: /\bstains?\b[^.]{0,90}\b(clean\w*|damp cloth|mild soap|remove\w*)\b/i,
    stripDecline: /\bstain cleaning\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Sofa fabric par stain saaf ho jata hai ya nahi — stain cleaning yahan listed nahi hai, is liye main saaf honay ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether a stain cleans off the sofa fabric — stain cleaning is not listed here, so I cannot promise it will come out — the team will confirm.',
  },
  {
    // Brain1353: dry-clean half beside fabric — care method
    // binds a listed dry-clean line (own record or generic
    // care heading), else declines by name; a false decline
    // beside listed care is stripped (stripDecline).
    kind: 'dry-clean',
    ask: /\bdry[- ]?clean\w*\b/i,
    addressed: /\bdry[- ]?clean\w*\b[^.]{0,80}\b(listed|only|available|hai|is|listed nahi|not listed|recommended)\b/i,
    kbEvidence: /\bdry[- ]?clean\w*\b/i,
    stripDecline: /\bdry[- ]?clean\w*\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Dry clean ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Dry cleaning is not listed here, so I will not guess it.',
  },
  {
    // Compound1353: trade-in beside installments shipped two
    // near-identical trade-in declines + a stray bare price.
    // Trade-in is its own typed facet, answered/declined once
    // (dedupe below drops any second copy, whatever composer
    // produced it).
    kind: 'trade-in',
    ask: /\btrade[-\s]?in\b|\b(purana|purani|old)\b[^?]{0,36}\b(exchange|credit|value|de kar|dekar)\b/i,
    addressed: /\btrade[-\s]?in\b[^.]{0,80}\b(listed nahi|not listed|listed hai|credit|exchange)\b|\b(purana item|old item)\b[^.]{0,60}\btrade[-\s]?in\b/i,
    kbEvidence: /\btrade[-\s]?in\b/i,
    declineRu: () => 'Purana item trade-in karke naye ke saath exchange karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Trade-in of an old item towards a new one is not listed here, so I cannot promise it.',
  },
  {
    kind: 'installments',
    // Brain0753: monthly financing and layaway are the
    // same installments facet ("monthly financing/
    // installments par", "Afterpay ya layaway par") —
    // never dropped, never an echo-only decline.
    ask: /\b(qist\w*|installments?|instalments?|emi|afterpay|klarna|layby|layaway|financing|payment plan)\b/i,
    addressed: /\b(qist\w*|installments?|instalments?|emi|afterpay|klarna|layby|layaway|financing|payment plan)\b[^.]{0,80}\b(listed nahi|not listed|listed hai|available|checkout)\b/i,
    kbEvidence: /\b(installments?|instalments?|emi|afterpay|klarna|layby|layaway|financing|payment plans?)\b/i,
    declineRu: (msg) => (/\bpayment plan\b/i.test(msg)
      ? 'Treatment ke liye payment plan ya qistoon (installments) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.'
      : /\bfinancing\b/i.test(msg)
        ? 'Monthly financing/installments par lena yahan listed nahi hai, is liye main financing ka wada nahi kar sakta — team confirm kar degi.'
        : /\b(afterpay|layaway|layby|klarna)\b/i.test(msg)
          ? 'Afterpay/layaway par lena yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.'
          : 'Qistoon (EMI/installments) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'),
    declineEn: (msg) => (/\bpayment plan\b/i.test(msg)
      ? 'A payment plan or paying in installments is not listed here, so I cannot promise it — the team will confirm.'
      : /\bfinancing\b/i.test(msg)
        ? 'Monthly financing/installments are not listed here, so I cannot promise financing — the team will confirm.'
        : /\b(afterpay|layaway|layby|klarna)\b/i.test(msg)
          ? 'Paying with Afterpay/layaway is not listed here, so I cannot promise it — the team will confirm.'
          : 'Paying in installments is not listed here, so I cannot promise it.'),
  },
  {
    // Compound1353: third-floor/no-lift delivery — the access
    // half was dropped, shipping charge + days answered
    // instead, beside a garbled facet-echo price line.
    // Access/stairs is its own facet: quote a listed
    // upstairs/room-of-choice line, else decline it by name.
    kind: 'delivery-access',
    ask: /\b(third|second|fourth|fifth|first|teesri|doosri|dusri|pehli|upper|upar wali)\s+(floor|manzil)\b|\b(floor|manzil)\s+par\b[^?]{0,40}\b(deliver|delivery|le jayenge|le jana|pohncha|pahunch)\b|\b(no lift|lift nahi|lift na ho|bina lift|without (a )?lift|no elevator|stairs|seedhiyan|seedhi se|upstairs|upar wali manzil|room of choice|kamre tak|room tak|andar tak deliver)\b/i,
    addressed: /\b(third floor|second floor|fourth floor|upstairs|stairs|seedhiyan|lift|elevator|manzil|room of choice)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|deliver|le jayenge|carry|included)\b|\b(upar|upstairs)\b[^.]{0,60}\b(listed nahi|not listed|deliver)\b/i,
    kbEvidence: /\b(upstairs|stairs|lift|elevator|room of choice|floor delivery|deliver\w* to (the )?(third|second|fourth|first) floor|carry (it )?up)\b/i,
    declineRu: (msg) => {
      const floor = msg.match(/\b(third|second|fourth|fifth|first)\s+floor\b/i)?.[1]?.toLowerCase();
      const where = floor
        ? `${floor[0].toUpperCase()}${floor.slice(1)} floor`
        : 'Upar wali manzil';
      return `${where} tak delivery (lift ke baghair stairs se le jana) yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.`;
    },
    declineEn: (msg) => {
      const floor = msg.match(/\b(third|second|fourth|fifth|first)\s+floor\b/i)?.[1]?.toLowerCase();
      const where = floor ? `the ${floor} floor` : 'an upstairs floor';
      return `Delivery to ${where} (carrying it up stairs without a lift) is not listed here, so I cannot promise it — the team will confirm.`;
    },
  },
  {
    // Compound1353: consultant retainer + lock-in answered
    // reversed with a facet-echo price decline. Retainer
    // amount and lock-in term are separate typed facets with
    // clean labels, completed in asked order.
    kind: 'retainer',
    ask: /\bretainer\b/i,
    addressed: /\bmonthly advisory\b[^.]{0,90}\b(listed|usd|gbp|eur|aud|\$|£|€|\d|available)\b|\b(monthly retainer ki raqam|retainer amount|retainer plans?)\b[^.]{0,90}\b(listed nahi|not listed|raqam|amount|\$|£|€|usd|gbp|eur|per month)\b|\bretainer\b[^.]{0,60}\b(raqam|amount)\b[^.]{0,60}\b(listed nahi|not listed)\b|\b(monthly advisory|advisory)\b[^.]{0,70}\b(billed monthly|per month|monthly)\b[^.]{0,50}\b(listed nahi|not listed)\b/i,
    // Brain0953: a listed monthly/retainer-like service
    // (Monthly Advisory record) answers a retainer
    // availability ask — declining it ("monthly retainer
    // kaam listed nahi") beside that record is a false
    // decline. Quote the monthly service (special-cased
    // below with its price), never decline it.
    kbEvidence: /\bretainer\b[^.]{0,80}(?:A\$|US\$|\$|£|€|AUD|USD|GBP|EUR)\s?\d|\bretainer plans?\b[^.]{0,60}\b(per month|monthly)\b|\bmonthly advisory\b|\bretainer\b[^.]{0,70}\b(available|offered|service|kaam)\b/i,
    // Brain2353: a false retainer decline beside a listed
    // retainer line is replaced by the quote (no stripDecline
    // meant the decline counted as addressed).
    stripDecline: /\bretainer\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Monthly retainer ki raqam (price) yahan listed nahi hai, is liye main andaza nahi lagaunga — team exact raqam confirm kar degi.',
    declineEn: () => 'The monthly retainer amount is not listed here, so I will not guess it — the team will confirm the exact amount.',
  },
  {
    kind: 'lock-in',
    ask: /\block[-\s]?in\b|\b(contract|agreement)\b[^?]{0,32}\b(period|muddat|term|kitne mahine|how long|minimum)\b|\bminimum (term|contract|commitment)\b/i,
    addressed: /\b(lock[-\s]?in|contract|minimum term)\b[^.]{0,90}\b(listed nahi|not listed|no lock|nahi hai|months?|mahine|cancel anytime)\b/i,
    kbEvidence: /\b(no lock[-\s]?in|lock[-\s]?in (period|contract|term)|minimum (term|contract)|cancel anytime|cancel at any time)\b/i,
    // Brain0153: minimum term is a duration, never a price
    // ("minimum term ki price" garble) — decline it by that
    // name when asked that way.
    declineRu: (msg) => (/\bminimum (term|contract|commitment)\b/i.test(msg)
      ? 'Monthly retainer ka minimum term (contract ki muddat) kitna hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'
      : 'Lock-in period / contract ki muddat yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'),
    declineEn: (msg) => (/\bminimum (term|contract|commitment)\b/i.test(msg)
      ? 'The minimum term (contract duration) is not listed here, so I will not guess one — the team will confirm.'
      : 'A lock-in period / contract term is not listed here, so I will not guess one — the team will confirm.'),
  },
  {
    // Brain0153: human dental/medical X-ray records transfer
    // ("purani X-ray reports doosre dentist se transfer ho
    // sakti hain, aur payment plan…") garbled as a
    // chiropractor X-ray requirement, payment-plan half
    // riding behind it. Records transfer is its own typed
    // facet: quote a listed records/X-ray transfer line,
    // else decline it by name — never another profession's
    // treatment (guarded: an explicit chiropractor ask keeps
    // its own path, the chiropractor sentence strips below).
    kind: 'xray-records-transfer',
    ask: /\b(x-ray|xray)\b[^?]{0,64}\b(transfer|reports?|records?|doosre|dusre|previous|purani|purane|bhej|share|accept)\b|\b(records?|reports?)\b[^?]{0,48}\b(transfer|doosre dentist|previous dentist|previous doctor)\b|\b(x-ray|xray)\b[^?]{0,40}\b(lazmi|required|needed|chahiye)\b/i,
    addressed: /\b(x-ray reports?|x-ray records?|records transfer|purani x-ray)\b[^.]{0,90}\b(transfer|transferred|accept|listed nahi|not listed)\b|\b(accept|transfer)\b[^.]{0,60}\b(x-ray|records)\b|\bx-ray lazmi hai ya nahi\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(x-ray|xray|records?)\b[^.]{0,90}\b(transfer|transferred|accept)\b|\b(accept|transfer)\b[^.]{0,60}\b(x-ray|xray|records?)\b/i,
    stripDecline: /\bchiropractor\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\btransfer|doosre|dusre|previous|purani|purane\b/i.test(msg)
      ? 'Purani X-ray reports/records doosre dentist se transfer ho sakti hain ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.'
      : 'Treatment se pehle X-ray lazmi hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada ya advice nahi kar sakta — team confirm kar degi.'),
    declineEn: (msg) => (/\btransfer|previous|other dentist|other doctor\b/i.test(msg)
      ? 'Whether your previous X-ray reports/records can be transferred from another dentist is not listed here, so I cannot promise it — the team will confirm.'
      : 'Whether an X-ray is required before treatment is not listed here, so I cannot promise or advise on it — the team will confirm.'),
  },
  {
    // Brain1453: human handoff ("jab agent jawab na de sake
    // tu human ko kab transfer hota hai, aur mujhe pata
    // chalega kya?") shipped an address/location decline —
    // the "pata chalega" idiom bound the venue facet and no
    // handoff facet existed. Handoff is its own typed facet
    // on every tenant (homepage included): quote a listed
    // handoff/notification line, else decline it by name and
    // offer lead capture — never an address misparse.
    kind: 'human-handoff',
    ask: /\b(human|insaan|insan|real person|live agent|live chat agent|team member|staff member)\b[^?]{0,48}\b(transfer|handoff|hand over|handover|baat|talk|speak|connect|kab|when|milega|aayega|ayega)\b|\b(transfer|handoff|hand over|handover|escalat\w*)\b[^?]{0,48}\b(human|insaan|team|staff|agent|person)\b|\b(agent|bot|chatbot|ai)\b[^?]{0,48}\b(jawab na|na de sake|nahi de sake|can't answer|cannot answer|can not answer|fail)\b[^?]{0,64}\b(human|insaan|team|transfer|handoff)\b|\bhuman (se|ko|tak)\b/i,
    addressed: /\b(human|insaan|handoff|hand over|transfer)\b[^.]{0,90}\b(listed nahi|not listed|notified|alert|lead|note kar|team tak|team ko|connect|take over|takeover|reply to the visitor|inbox)\b|\b(team|staff)\b[^.]{0,60}\b(notified|alerted|ko khabar|tak pohcha|note kar|take over)\b/i,
    kbEvidence: /\b(human|live agent|team|staff)\b[^.]{0,90}\b(notified|alerted|handoff|hand over|handover|transfer|take over|takes over|contact you|reach out)\b|\b(handoff|handover|escalat\w*)\b[^.]{0,60}\b(human|team|staff|agent)\b|\bhandoff\b[^.]{0,80}\b(available|\d\s*(am|pm))\b/i,
    stripDecline: /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b|\b(human|handoff|transfer)\b[^.]{0,120}\b(listed nahi|not listed)\b/i,
    // Brain0353: an availability-hours ask ("human agent ko
    // handoff kis time available hota hai") names handoff
    // hours, never a lead-capture email ask.
    declineRu: (msg) => (/\b(kis time|kab|available|hours?|timing|what time|when)\b/i.test(msg)
      ? 'Human agent ko handoff kis time available hota hai — handoff hours/availability yahan listed nahi hai, is liye main koi time invent nahi karunga — team confirm kar degi.'
      : 'Human ko transfer/handoff kab hota hai aur aap ko us ka pata chalega ya nahi, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Aap apna naam aur email ya phone de dein, main yahin note karke team ke liye chhor dunga taake team aap se rabta kar sake.'),
    declineEn: (msg) => (/\b(kis time|kab|available|hours?|timing|what time|when)\b/i.test(msg)
      ? 'At what times human agent handoff is available — handoff hours/availability is not listed here, so I will not invent a time — the team will confirm.'
      : 'When a human takes over and whether you would be told is not listed here, so I will not guess. Leave your name and email or phone and I will note it here for the team so they can contact you.'),
  },
  {
    // Brain1453: order tracking ("order karne ke baad
    // tracking number kab milega aur parcel kitne din mein
    // ayega?") misparsed as restock + a duration decline.
    // Tracking is its own typed facet: quote a listed
    // tracking line, else one clean decline by name — never
    // a restock/duration misparse. Visitor-behaviour
    // tracking (homepage analytics) is a different facet
    // and never binds here.
    kind: 'order-tracking',
    ask: /\btracking\s*(number|no\.?|id|link|code)?\b(?![^?]{0,24}\b(visitor|consent|analytics|behaviour|behavior)\b)|\b(order|parcel|package|shipment)\b[^?]{0,36}\b(track|tracking|status|kahan pohncha|kahan hai)\b|\btrack\s+(my|mera|the)\s+(order|parcel|package)\b/i,
    addressed: /\btracking\b[^.]{0,90}\b(listed nahi|not listed|dispatch|sent|emailed|milti|milega|provided|shared|available)\b/i,
    kbEvidence: /\btracking\b[^.]{0,90}\b(provided|sent|emailed|shared|available|milti|dispatch)\b|\b(provided|sent|emailed)\b[^.]{0,40}\btracking\b/i,
    stripDecline: /\brestock\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Tracking number kab milega, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga — order number bhej dein, team tracking confirm kar degi.',
    declineEn: () => 'When the tracking number is sent is not listed here, so I will not guess — send your order number and the team will confirm the tracking.',
  },
  {
    // Brain1453: one item used across distinct contexts
    // ("car hammock … do alag cars mein use ho sakta hai
    // aur price kya hai?") shipped a bare-token decline
    // ("car" listed nahi) + catalogue dump, no hammock
    // price. Transferability is its own typed facet: quote
    // a listed transferable/fits line from the named
    // record's neighbourhood, else decline it by name —
    // the named product and its price bind separately.
    kind: 'transferability',
    ask: /\b(do|two|teen|three|alag|different|mukhtalif|doosri|dusri|doosre|dusre|another|second|multiple|dono)\b[^?]{0,40}\b(cars?|gaari\w*|gari\w*|vehicles?|rooms?|kamr\w*|houses?|ghar\w*|homes?|devices?|jagah\w*|places?)\b[^?]{0,40}\b(use|chal\w*|istamal|istemaal|lag\w*|fit)\b|\b(use|chal\w*|istamal)\b[^?]{0,40}\b(alag|different|doosri|dusri|another|multiple)\b|\b(transferable|move (it )?between|switch between|reusable (in|across)|ek hi\b[^?]{0,32}\b(do|dono|alag|different)\b)/i,
    addressed: /\b(alag|different|doosri|dusri|another|transfer\w*|move between|switch)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|fits|chalega|chal sakta|use ho sakta|wada nahi|cannot promise)\b|\b(use karna|use kar sakte|chalana)\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(transferable|removable|move (it )?between|use (it )?in (another|different|multiple|two)|fits? (most|all|standard|any)|alag (cars?|gaari)|doosri (car|gaari))\b/i,
    declineRu: () => 'Ek hi item ko do alag jagah (maslan do alag cars) mein use karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi ke ye transfer ho sakta hai ya nahi.',
    declineEn: () => 'Using the same item in two different places (for example two different cars) is not listed here, so I cannot promise it transfers — the team will confirm whether it can be moved between them.',
  },
  {
    // Compound1453: pet-scratch durability ("sofa par billi
    // scratch kare tu fabric kharab hoga kya, aur warranty
    // mein ye cover hai kya?") misparsed as Scratch classes
    // for children + a fabric dump, warranty half dropped.
    // Scratch beside a pet/fabric/furniture noun is damage
    // durability: quote a listed scratch-resistance line,
    // else decline durability by name; the warranty-cover
    // half is the warranty-scope facet above. A bare
    // scratch-proof property ask stays material-property.
    kind: 'pet-scratch-durability',
    ask: /\bscratch\w*\b[^?]{0,48}\b(billi|cat|dog|kutte|kutta|pet|nakhun|claws?|fabric|sofa|leather|upholstery|kharab|damage)\b|\b(billi|cat|dog|kutte|kutta|pet|nakhun|claws?)\b[^?]{0,48}\bscratch\w*\b|\bscratch\w*\b[^?]{0,32}\b(kharab|damage|hoga|hogi)\b/i,
    addressed: /\bscratch\w*\b[^.]{0,80}\b(listed nahi|not listed|resistant|resistance|durability|damage|kharab|fabric)\b/i,
    kbEvidence: /\bscratch[-\s]?(resistant|proof)\b|\bscratch\w*\b[^.]{0,80}\b(resistant|resistance|withstand|durable|durability)\b/i,
    declineRu: () => 'Billi/pet ke scratch se fabric kharab hoga ya nahi — scratch-resistance/durability yahan listed nahi hai, is liye main fabric ke mehfooz rehne ka wada nahi kar sakta.',
    declineEn: () => 'Whether pet scratching will damage the fabric — scratch resistance/durability is not listed here, so I cannot promise the fabric will stay unharmed.',
  },
  {
    // Compound1453: first-visit process half dropped beside
    // the fee ("bachay ki pehli dental visit hai, kya hoga
    // aur fees kitni hai?" -> free-meeting misparse + fee).
    // What-happens at a visit/appointment is its own facet:
    // quote the listed examination/assessment/process line,
    // else decline the process by name; the fee binds its
    // named record through the price completion. Guarded to
    // visit context in unaddressedFacets.
    kind: 'visit-process',
    // Brain2153: the present-tense shape ("pehli visit par
    // kya hota hai", "pehli appointment mein kya hota hai")
    // is the same facet — missing it dropped the first-
    // visit half beside the insurance answer + dump.
    ask: /\bkya hoga\b|\bwhat happens\b|\bwhat to expect\b|\b(visit|appointment|checkup|session|consultation|treatment)\b[^?]{0,32}\b(process|kaise hota|kaise hoti|procedure)\b|\bprocess\b[^?]{0,32}\b(visit|appointment|checkup|session)\b|\b(pehli|first|initial)\b[^?]{0,32}\b(visit|appointment|checkup|consultation|session)\b[^?]{0,40}\b(kya hota|kya hoga|what happens|expect|process)\b|\b(visit|appointment|checkup)\b[^?]{0,32}\b(par|mein|at)\b[^?]{0,24}\b(kya hota|kya hoga)\b/i,
    addressed: /\b(visit|appointment|checkup|session|consultation)\b[^.]{0,80}\b(kya hoga|what happens|listed nahi|not listed|examination|assessment)\b|\b(examination|assessment)\b[^.]{0,60}\b(listed|hai|is)\b|\bpehli visit\b[^.]{0,80}\b(listed|examination|assessment)\b/i,
    kbEvidence: /\b(examination|assessment|what happens|first visit|initial visit)\b/i,
    declineRu: (msg) => (/\b(pehli|first)\b/i.test(msg)
      ? 'Pehli visit mein kya hoga, is ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga — team visit se pehle confirm kar degi.'
      : 'Visit mein kya hoga, is ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga — team visit se pehle confirm kar degi.'),
    declineEn: (msg) => (/\b(pehli|first)\b/i.test(msg)
      ? 'What happens at the first visit is not listed here, so I will not guess it — the team will confirm before the visit.'
      : 'What happens at the visit is not listed here, so I will not guess it — the team will confirm before the visit.'),
  },
  {
    // Compound1453: custom-domain/branding half dropped
    // beside a channels answer ("agent mere apne domain aur
    // email se reply karega ya BurFlow ke naam se?" ->
    // channels only). Sender domain/branding is its own
    // facet: quote a listed custom-domain/white-label line,
    // else decline it by name — never silently dropped.
    kind: 'custom-domain-branding',
    // Brain0153: white-label/branding and custom domain are
    // separate halves ("apni branding laga sakta hoon logo
    // hata kar, aur custom domain use ho sakta hai kya?" ->
    // white-label decline only, domain dropped). This facet
    // owns branding + sender-domain; the custom-domain facet
    // below owns the domain half by name.
    ask: /\b(white[-\s]?label|branding)\b|\bdomain\b[^?]{0,40}\b(reply|email|send|bheje|naam)\b|\b(apne|apna|own)\b[^?]{0,32}\b(email|naam)\b[^?]{0,32}\b(reply|se|from)\b|\bburflow ke naam\b|\blogo hata\b[^?]{0,32}\b(apni|apna|own|branding)\b/i,
    // Brain1053: a widget-customisation quote ("branding
    // listed hai: customize colours/logo") never addresses
    // white-label — bare "branding" is not addressed; the
    // white-label/custom-domain name itself must be answered.
    addressed: /\b(custom domain|own domain|apne domain|white[-\s]?label)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|included|support)\b|\bdomain\b[^.]{0,70}\b(listed nahi|not listed)\b|\bcustom domain\/branding\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(custom domain|own domain|white[-\s]?label|your own branding|send from your|reply from your)\b/i,
    // Brain0753: an echo decline ("widget burflow
    // branding hata yahan listed nahi") beside the clean
    // white-label answer/decline is stripped, never kept
    // as a duplicate garble half.
    stripDecline: /\bwidget burflow branding hata\b[^.]{0,70}\b(listed nahi|not listed)\b|\b(white[-\s]?label|branding)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\bwhite[-\s]?label/i.test(msg)
      ? 'White-label (apni branding ke saath widget lagana, product ka naam hatana) yahan listed nahi hai, is liye main white-label ka wada nahi kar sakta — team confirm kar degi.'
      : 'Agent aap ke apne domain/email se reply karega ya BurFlow ke naam se — custom domain/branding (apne domain se bhejna) yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'),
    declineEn: (msg) => (/\bwhite[-\s]?label/i.test(msg)
      ? 'White-label (running the widget under your own branding, removing the product name) is not listed here, so I cannot promise white-label — the team will confirm.'
      : 'Whether replies come from your own domain/email or under the BurFlow name — custom domain/branding (sending from your own domain) is not listed here, so I cannot promise it.'),
  },
  {
    // Brain0153: custom domain beside white-label/branding
    // (see above) — quote a listed custom-domain line, else
    // decline it by name; a white-label answer never covers
    // the domain half. Sender-domain-only asks (reply from
    // own domain) stay with the branding facet (guarded).
    kind: 'custom-domain',
    ask: /\b(custom domain|own domain|apna domain|apne domain|your domain)\b|\bdomain\b[^?]{0,40}\b(use|connect|lagana|laga sakta|dashboard|widget)\b/i,
    addressed: /\b(custom domain|own domain|apna domain|apne domain)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|connected|connect|included|support)\b/i,
    kbEvidence: /\b(custom domain|own domain)\b[^.]{0,90}\b(connected|connect|available|included|supported|use)\b|\b(connect|use)\b[^.]{0,40}\b(custom domain|own domain)\b/i,
    stripDecline: /\b(custom domain|own domain)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Custom domain use ho sakta hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether a custom domain can be used is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Compound1453: NDA half beside confidentiality — both
    // are trust facets answered/declined by name, and a
    // service-catalogue dump never trails clean declines
    // (stripCatalogueDumpAfterDeclines below).
    kind: 'nda',
    ask: /\bnda\b|\bnon[-\s]?disclosure\b|\bconfidentiality agreement\b/i,
    // Compound1753: an echo fragment declined as a thing
    // ("engagement pehle nda sign yahan listed nahi hai")
    // does not address the facet — addressed needs the
    // clean named shape or listed substance; the echo is
    // stripped and the facet answers by its clean name.
    addressed: /\b(nda|non[-\s]?disclosure)\b[^.]{0,80}\b(sign karna yahan listed nahi|sign karna listed nahi|is not listed|listed hai|available hai|is available|sign karte hain|we sign|can sign|will sign)\b|\bsigning an nda\b[^.]{0,60}\b(not listed|listed|available)\b|\b(we|will|can) sign an nda\b|\bsign an nda before\b/i,
    kbEvidence: /\b(nda|non[-\s]?disclosure)\b/i,
    stripDecline: /\b(nda|non[-\s]?disclosure)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'NDA sign karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Signing an NDA is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    kind: 'confidentiality',
    ask: /\b(confidential|confidentiality|khufiya|raaz)\b|\b(information|data|baat)\b[^?]{0,36}\b(private|confidential|mehfooz)\b/i,
    addressed: /\b(confidential|confidentiality|khufiya)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|wada|guarantee|policy)\b|\bdata\b[^.]{0,60}\bconfidential\b[^.]{0,60}\b(listed|nahi)\b/i,
    kbEvidence: /\b(confidential|confidentiality)\b[^.]{0,90}\b(policy|agreement|kept|protected|secure)\b/i,
    declineRu: () => 'Aap ki information ka confidential rehna yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Keeping your information confidential is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Compound1553: delivery-days + assembly ("sofa delivery
    // mein kitne din lagenge, aur assembly aap karte hain ya
    // mujhe khud karni hogi?") shipped an invented buy total
    // + garble decline + catalogue dump. Assembly (who does
    // it / is it a listed service) is its own facet: quote a
    // listed assembly line, else decline it by name; a false
    // decline beside a listed assembly service is stripped.
    kind: 'assembly',
    ask: /\bassembly\b|\bassemble\b|\bkhud\b[^?]{0,32}\b(karni|karna|jorna|jodni|assemble)\b|\b(jorna|jodni|fit karna)\b[^?]{0,32}\b(khud|aap)\b/i,
    addressed: /\bassembly\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|included|service|charge|free)\b|\b(listed nahi|not listed)\b[^.]{0,60}\bassembly\b/i,
    kbEvidence: /\bassembly\b[^.]{0,90}\b(service|available|included|charge|fee|free|required|self[- ]assembly)\b|\b(self[- ]assembly|fully assembled|pre[- ]assembled|no assembly needed)\b/i,
    // Compound1953: the echo decline uses the verb shape
    // (\"furniture assemble yahan listed nahi\") beside the
    // quoted assembly service — same facet, stripped.
    stripDecline: /\bassembl\w*\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Assembly hum karte hain ya aap ko khud karni hogi — assembly service yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Whether we assemble it or you have to do it yourself — an assembly service is not listed here, so I cannot promise it.',
  },
  {
    // Compound1553: cancel-fee half ("cancel karne par
    // charges lagenge kya?") shipped a facet-echo garble +
    // pricing dump beside good quotes. Cancellation charges
    // are their own facet: quote cancel-anytime / no-fee
    // evidence, else decline the fee cleanly by name.
    kind: 'cancel-fee',
    ask: /\bcancel\w*\b[^?]{0,48}\b(charges?|fee|fees|lagenge|lagega|lagegi|penalty|cost)\b|\b(charges?|fee|fees|penalty)\b[^?]{0,48}\bcancel\w*\b|\bcancellation fee\b/i,
    addressed: /\bcancel anytime\b|\bcancel at any time\b|\bno cancellation fee\b|\bcancel\w*\b[^.]{0,80}\b(charges?|fee)\b[^.]{0,60}\b(listed nahi|not listed|nahi|no|free)\b|\b(cancellation fee|cancel karne par charges)\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bcancel anytime\b|\bcancel at any time\b|\bno cancellation fee\b|\bcancellation fee\b/i,
    declineRu: () => 'Cancel karne par charges lagenge ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Whether cancelling carries any charges is not listed here, so I will not guess — the team will confirm.',
  },
  {
    // Compound1553: size-exchange half dropped beside the
    // return-postage decline ("dress ka size galat aa gaya
    // tu exchange ho jayega kya, aur wapas bhejne ka kharcha
    // kon dega?" -> postage only). Exchange availability and
    // who pays return postage are separate typed facets;
    // each half is quoted or declined by name.
    kind: 'exchange',
    ask: /\bexchange\b|\bbadal\w*\b[^?]{0,32}\b(size|dress|item|product)\b/i,
    addressed: /\bexchange\b[^.]{0,90}\b(listed nahi|not listed|available|within|days|din|ho jayega|accepted)\b/i,
    kbEvidence: /\bexchange\b[^.]{0,90}\b(available|within|accepted|days|policy)\b/i,
    declineRu: () => 'Size exchange ho jayega ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Whether a size exchange is possible is not listed here, so I cannot promise it.',
  },
  {
    kind: 'return-postage',
    ask: /\breturn postage\b|\b(wapas|return)\b[^?]{0,40}\b(kharcha|postage|charges?|cost)\b|\b(kharcha|postage)\b[^?]{0,40}\b(wapas|return|kon dega|kis ko|who pays)\b|\bwho pays\b[^?]{0,32}\b(return|postage)\b/i,
    addressed: /\b(return postage|wapas bhejne ka kharcha|return ka kharcha)\b[^.]{0,90}\b(listed nahi|not listed|you pay|aap ko|khud deni|free|we pay|hum dete)\b|\bpostage\b[^.]{0,70}\b(aap ko khud|you pay|listed nahi|not listed)\b/i,
    kbEvidence: /\breturn postage\b|\bpostage\b[^.]{0,70}\b(you pay|free|covered|label)\b/i,
    declineRu: () => 'Wapas bhejne ka kharcha (return postage) kon deta hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Who pays the return postage is not listed here, so I will not guess it.',
  },
  {
    // Compound1553: group-booking advance half dropped
    // ("10 logon ki booking ho jayegi kya Saturday raat ko,
    // aur advance dena parega kya?" -> capacity only, or a
    // canned decline). Group capacity and advance/deposit
    // are separate typed facets, each answered by name.
    kind: 'group-booking',
    // Brain2253: a private-party ask ("20 logon ki private
    // party ho sakti hai kya") carries no booking/table
    // noun, so the party half dropped beside the corkage
    // decline. Private party/dining/function capacity is
    // this same facet, quoted or declined by name.
    // Brain1253: word-number party size ("table for eight
    // people on Friday") never matched the digit grammar,
    // and a generic capacity decline that never names the
    // table does not address a table request.
    ask: /\bgroup booking\b|\b\d+\s*(logon|log|people|persons|guests|members|bandon|bande)\b[^?]{0,48}\b(booking|table|reserve|reservation|party|function|private)\b|\b(booking|table|reserve)\b[^?]{0,48}\b\d+\s*(logon|people|guests)\b|\b(table|booking|reserve|reservation)\b[^?]{0,48}\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|ek|do|teen|char|paanch|chhe|saat|aath|nau|das)\s+(people|persons|guests|logon|log)\b|\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(people|persons|guests)\b[^?]{0,48}\b(table|booking|reserve|reservation)\b|\bbari (group )?booking\b|\b(private (party|dining|area|room|event)|birthday party|party booking|group (party|dining|event))\b|\b(party|function)\b[^?]{0,48}\b(ho sakti|ho sakta|book|reserve|private|logon|people|guests)\b/i,
    addressed: /\b(group booking|bari group booking|private party|private dining|group)\b[^.]{0,90}\b(capacity|listed nahi|not listed|up to|guests|welcome|confirm nahi|available)\b|\btable\b[^.]{0,90}\b(request|noted|booking|capacity|listed nahi|not listed|confirm|people|guests)\b/i,
    kbEvidence: /\bgroup bookings?\b[^.]{0,90}\b(up to|welcome|guests|maximum|max)\b|\bgroups? of up to\b|\bprivate (dining|party|room|area)\b[^.]{0,90}\b(up to|guests|available|welcome|max)\b/i,
    stripDecline: /\b(large group booking capacity|bari group booking)\b[^.]{0,140}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\bprivate (dining|room|area)\b/i.test(msg)
      ? 'Private dining room book ho sakta hai ya nahi aur us ki capacity (kitne logon ke liye hai) — private dining ki ye tafseel yahan listed nahi hai, is liye main private dining confirm nahi kar sakta.'
      : /\btable\b/i.test(msg)
        ? 'Table request aur group/table capacity yahan listed nahi hai, is liye main table confirm nahi kar sakta — apna naam, din aur group size bhej dein, team table request confirm kar degi.'
        : 'Bari group booking (private party/group, kitne log tak, birthday/function) ki capacity yahan listed nahi hai, is liye main private party/group booking confirm nahi kar sakta.'),
    declineEn: (msg) => (/\bprivate (dining|room|area)\b/i.test(msg)
      ? 'Whether a private dining room can be booked and its capacity (how many people it seats) — private dining details are not listed here, so I cannot confirm private dining.'
      : /\btable\b/i.test(msg)
        ? 'Table availability and group/table capacity are not listed here, so I cannot confirm the table — send your name, day and group size and the team will confirm the table request.'
        : 'Large group booking capacity (private party/group, how many people, birthdays/functions) is not listed here, so I cannot confirm a private party/group booking.'),
  },
  {
    // Compound2153: payment terms dropped/misrouted beside
    // advance + NDA ("payment terms kya hain, advance kitna
    // dena padta hai, aur kya aap NDA sign karte hain?" ->
    // checkout-total sentence + echo garble + services
    // dump). Invoice/payment terms are their own facet:
    // quote a listed payment-terms/net-days line, else
    // decline terms by name — never a checkout total, never
    // a generic payment-details decline. An installments/
    // payment-plan ask keeps its own facet (no "terms").
    kind: 'payment-terms',
    ask: /\bpayment terms\b|\bterms of payment\b|\bpayment ki terms\b|\b(invoice|billing) terms\b|\bterms\b[^?]{0,24}\b(payment|invoice|billing)\b|\b(payment|invoice|billing)\b[^?]{0,32}\b(terms|sharaait|shartein)\b/i,
    addressed: /\bpayment terms\b[^.]{0,90}\b(listed nahi|not listed|net\s*\d+|days|din|invoice|due|payable)\b|\bnet\s*\d+\s*(days|din)\b[^.]{0,60}\b(invoice|payment)\b/i,
    kbEvidence: /\bpayment terms\b[^.]{0,90}\b(net|days|din|invoice|due|within|payable)\b|\bnet\s*\d+\s*days?\b[^.]{0,60}\b(invoice|payment)\b|\binvoices?\b[^.]{0,60}\b(due|payable|within)\b[^.]{0,40}\b(days|din)\b/i,
    stripDecline: /\bpayment (terms|details)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Payment terms (invoice kab aur kitne din mein pay karna hai) yahan listed nahi hain, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Payment terms (when and within how many days an invoice is payable) are not listed here, so I will not guess them — the team will confirm.',
  },
  {
    // Compound2153: the advance AMOUNT half ("advance kitna
    // dena padta hai") garbled as a price echo ("advance
    // dena padta ki price listed nahi") and counted as
    // addressed, beside a listed 50% advance it never
    // quoted. Addressed now needs the clean named shape or
    // listed substance (a % / required line); the echo
    // decline is stripped and replaced by the quote or the
    // clean amount decline. Booking-context asks keep the
    // booking wording.
    kind: 'advance-deposit',
    ask: /\badvance\b[^?]{0,48}\b(dena|dein|dete|payment|parega|padega|padta|pay|required|kitna|kitni|percent|%)\b|\b(kitna|kitni|how much)\b[^?]{0,32}\b(advance|deposit|upfront)\b|\b(dena|pay|payment)\b[^?]{0,32}\badvance\b|\bdeposit\b|\bupfront\b[^?]{0,40}\b(payment|pay|kitna|kitni|percent|dena|chahiye)\b|\bprepay\w*\b|\badvance payment\b/i,
    addressed: /\badvance\/deposit kitna dena\b[^.]{0,90}\b(listed nahi|not listed)\b|\bbooking ke liye advance\/deposit\b[^.]{0,90}\b(listed nahi|not listed)\b|\bhow much advance\/deposit\b[^.]{0,90}\b(not listed|listed nahi)\b|\bwhether an advance\/deposit is needed\b[^.]{0,90}\b(not listed|listed nahi)\b|\b\d+\s*%\s*(advance|deposit)\b|\b(advance|deposit) of \d+\s*%\b|\b(advance|deposit)\b[^.]{0,60}\b(is required|required hai|dena parega|dena padega|dena hoga|no advance|no deposit|not required)\b/i,
    kbEvidence: /\b\d+\s*%\s*(advance|deposit)\b|\b(advance|deposit)\b[^.]{0,90}\b(required|deducted|per person|per guest|booking|before work|upfront)\b|\b(require[sd]?|required)\b[^.]{0,60}\b(deposit|advance)\b|\bno (advance|deposit)\b/i,
    stripDecline: /\b(advance|deposit)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\b(booking|table|group|reserve|reservation)\b/i.test(msg)
      && !/\b(kitna|kitni|percent|how much)\b/i.test(msg)
      ? 'Booking ke liye advance/deposit dena parega ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'
      // No "percentage" word here: the effectiveness-
      // misparse strip below eats any sentence naming a
      // percentage beside a non-effectiveness ask.
      : 'Advance/deposit kitna dena padta hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'),
    declineEn: (msg) => (/\b(booking|table|group|reserve|reservation)\b/i.test(msg)
      && !/\b(how much|percent|%)\b/i.test(msg)
      ? 'Whether an advance/deposit is needed to book is not listed here, so I will not guess — the team will confirm.'
      : 'How much advance/deposit is payable is not listed here, so I will not guess it — the team will confirm.'),
  },
  {
    // Compound1553: platform-compatibility half dropped
    // beside a multi-workspace quote ("mera store Shopify
    // par hai aur blog WordPress par, dono par agent chalega
    // kya ek hi plan mein?" -> workspace quote + per-website
    // decline, platforms never named). Named-platform
    // compatibility is its own facet: quote a listed
    // platform line naming the asked platforms, else decline
    // them by name (special-cased evidence below).
    kind: 'platform-compatibility',
    ask: /\b(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce|framer|ghost)\b|\b(kis|which|what) platforms?\b|\bplatforms?\b[^?]{0,32}\b(chalega|support|works|compatible)\b/i,
    addressed: /\b(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce|platform)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|works|supported|support|compatible|chalega|snippet|plugin)\b/i,
    kbEvidence: /\b(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce)\b/i,
    declineRu: (msg) => {
      const names = platformNames(msg);
      const label = names.length ? names.join('/') : 'Platform';
      return `${label} par agent chalega ya nahi — ${label} compatibility yahan listed nahi hai, is liye main is ka wada nahi kar sakta.`;
    },
    declineEn: (msg) => {
      const names = platformNames(msg);
      const label = names.length ? names.join('/') : 'Platform';
      return `Whether the agent works on ${label} — ${label} compatibility is not listed here, so I cannot promise it.`;
    },
  },
  {
    // Brain1653: results guarantee ("results ki guarantee
    // dete hain") is a service-outcome facet, never a tax
    // refund or a product warranty. Quote a listed results/
    // money-back line, else decline it by name.
    kind: 'results-guarantee',
    ask: /\b(results?|outcome|faida|benefit)\b[^?]{0,40}\b(guarantee|guaranteed|garanti)\b|\b(guarantee|garanti)\b[^?]{0,40}\b(results?|outcome|faida|benefit)\b|\bmoney[-\s]?back guarantee\b/i,
    addressed: /\b(results? guarantee|results ki guarantee|money[-\s]?back guarantee|guaranteed results?)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|action plan|refund)\b|\bresults?\b[^.]{0,60}\bguarantee\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(results? guarantee|guaranteed results?|money[-\s]?back guarantee)\b/i,
    declineRu: () => 'Results ki guarantee yahan listed nahi hai, is liye main results ka wada nahi kar sakta.',
    declineEn: () => 'A results guarantee is not listed here, so I cannot promise results.',
  },
  {
    // Brain1653: refund beside a guarantee / no-benefit
    // context ("agar faida na ho tu refund milega kya") is
    // the service refund policy, never a tax refund. A
    // genuine tax ask keeps its tax framing (guarded in
    // unaddressedFacets); a bare product refund keeps its
    // existing policy path.
    kind: 'service-refund',
    ask: /\brefund\b[^?]{0,64}\b(guarantee|garanti|faida|benefit|results?|help|madad)\b|\b(guarantee|garanti|faida|benefit|results?|no benefit|faida na|does not help|doesn't help|kaam na)\b[^?]{0,64}\b(refund|paisay wapas|money back)\b|\b(paisay wapas|money[-\s]?back)\b[^?]{0,48}\b(faida|benefit|guarantee|results?|consultation|service|session|audit)\b/i,
    addressed: /\b(refund policy|service refund|money[-\s]?back|refund milega|refund is available|full refund)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|within|days|din)\b|\brefund\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(refund policy|money[-\s]?back guarantee)\b|\brefund\b[^.]{0,80}\b(available|within|full|policy)\b/i,
    declineRu: () => 'Agar faida na ho tu refund milega ya nahi — service refund policy yahan listed nahi hai, is liye main refund ka wada nahi kar sakta.',
    declineEn: () => 'Whether you get a refund if it does not help — a service refund policy is not listed here, so I cannot promise a refund.',
  },
  {
    // Brain1653: return collection ("return pickup aap
    // karenge, charge kitna") is its own facet, never store
    // pickup. Quote a listed collection line (with the
    // listed returns policy beside it, once), else quote
    // the returns policy and decline collection/charge by
    // name (special-cased evidence below).
    kind: 'return-collection',
    ask: /\b(return|returns|wapsi|wapas)\b[^?]{0,40}\b(pickup|pick up|collect\w*|collection|utha\w*|le jayenge|le jana)\b|\b(pickup|collect\w*|collection)\b[^?]{0,40}\b(return|returns|wapsi)\b|\bcollect the return\b/i,
    addressed: /\b(return pickup|return collection|collection charge)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|charge|gbp|usd|aud|eur|\$|£|€)\b/i,
    kbEvidence: /\b(return collection|return pickup|collection of returns?|collect\w* (the )?returns?)\b/i,
    declineRu: () => 'Return pickup/collection hum karenge ya nahi aur us ka charge kitna hoga, ye yahan listed nahi hai, is liye main return collection ka wada nahi kar sakta.',
    declineEn: () => 'Whether we collect the return and what the collection charge is — return collection is not listed here, so I cannot promise a return pickup.',
  },
  {
    // Brain1653: duration-of-effect ("cooling vest kitni
    // dair chalta hai", "how long does the cooling last")
    // is how long the effect runs, never product lifespan/
    // durability (future "kitne saal chalega" / mazboot
    // keeps the durability facet, guarded below). Quote a
    // listed effect-duration line, else decline by name.
    kind: 'effect-duration',
    ask: /\b(cooling|thandak|thanda|effect|asar|heating|warmth)\b[^?]{0,48}\b(kitni dair|kitni der|how long|lasts?|rehti|rehta|chalta|chalti|duration|ghante|hours?)\b|\b(kitni dair|kitni der|how long|how many hours)\b[^?]{0,40}\b(cooling|thandak|thanda|effect|asar|stays? cool|lasts?)\b|\bkitni (dair|der)\s+(chalta|chalti)\b/i,
    // Addressed needs duration substance beside the effect
    // noun — a product title carrying "Cooling" beside a
    // wash decline ("Dog Cooling Vest ko dhone ki tafseel
    // listed nahi") never addresses the duration half.
    addressed: /\b(duration-of-effect|duration of effect|cooling duration|stays cool|thanda rakhta|thandak kitni|cooling kitni)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|lasts|hours?|ghante|up to)\b|\b(cooling|thandak|effect)\b[^.]{0,48}\b(kitni dair|kitni der|how long|lasts|duration)\b[^.]{0,70}\b(listed nahi|not listed|hours?|ghante)\b|\b(kitni dair|how long)\b[^.]{0,48}\b(thanda|cooling|thandak)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(cooling|thandak|effect)\b[^.]{0,80}\b(lasts?|duration|hours?|ghante|up to)\b|\b(stays? cool|cool for up to|hours? of cooling)\b/i,
    declineRu: () => 'Cooling/thandak kitni dair chalta hai — duration-of-effect yahan listed nahi hai, is liye main ghanton ka andaza nahi lagaunga.',
    declineEn: () => 'How long the cooling/effect lasts — the duration of effect is not listed here, so I will not guess at hours.',
  },
  {
    // Brain1653: care/wash method ("wash kaise karun, machine
    // wash ho sakta hai kya") is its own facet beside the
    // duration half — a machine-only decline does not name
    // the wash method, so it is replaced by the full facet
    // answer (stripDecline). Dry-clean keeps its own facet.
    kind: 'care-wash',
    ask: /\bwash(ing|able)?\b|\b(dhona|dhone|dho|dhul\w*)\b|\bmachine mein (dal|daal)\b/i,
    addressed: /\b(wash|dhone|dhona)\b[^.]{0,90}\b(method|tareeqa|listed hai|machine washable|hand wash|gentle cycle|washable)\b|\b(wash\/care method|wash kaise|wash method)\b[^.]{0,70}\b(listed nahi|not listed)\b|\b(home wash|ghar par dho\w*|wash at home)\b[^.]{0,80}\b(listed nahi|not listed|dry clean only|do not wash)\b|\bdo not wash at home\b/i,
    kbEvidence: /\b(machine wash\w*|hand wash\w*|washable|gentle (wash|cycle)|wash (gently|cold|separately)|do not machine wash)\b/i,
    stripDecline: /\bmachine wash\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    // Brain1953: a garment-care ask ("dry clean karwana
    // hoga ya ghar par dho sakte hain") declines the home-
    // wash half by that name — never a dry-cleaning
    // service framing (stripped below), never dropped.
    declineRu: (msg) => /\b(ghar par|home wash|wash at home)\b/i.test(msg)
      ? 'Ghar par dho sakte hain ya nahi (home wash) — ye care tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.'
      : 'Wash kaise karna hai, machine wash ho sakta hai ya nahi — wash/care method yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: (msg) => /\b(ghar par|home wash|wash at home|wash it at home)\b/i.test(msg)
      ? 'Whether you can wash it at home (home wash) is not listed here, so I will not guess it.'
      : 'How to wash it and whether it can go in the machine — the wash/care method is not listed here, so I will not guess it.',
  },
  {
    // Compound1653: extra/alag charge beside a channel ask
    // ("WhatsApp par bhi jawab de sakta hai, aur us ke liye
    // alag charge hai kya?") shipped the verb-fragment echo
    // "Liye alag ki price yahan listed nahi hai". An extra
    // charge is its own facet with a clean name: quote a
    // listed extra-charge line, else decline it by name.
    kind: 'extra-charge',
    // Brain0753: travel expenses included in fees or
    // charged separately ("on-site kaam mein travel
    // expenses fees mein shamil hote hain kya") is this
    // facet by its travel name — never garble-echoed,
    // never a remote/onsite work-mode answer.
    ask: /\b(extra|additional|separate|alag|add[-\s]?on)\b[^?]{0,32}\b(charge|charges|fee|fees|cost|kharcha)\b|\b(charge|charges|fee|fees)\b[^?]{0,32}\b(extra|additional|separate|alag)\b|\bcharged separately\b|\btravel\b[^?]{0,40}\b(expenses?|charges?|costs?)\b[^?]{0,48}\b(shamil|included|separate|alag|extra|fees?)\b|\btravel (expenses?|charges?|costs?)\b/i,
    addressed: /\b(extra|additional|separate|alag)\s+(charge|charges|fee|fees)\b[^.]{0,90}\b(listed nahi|not listed|applies|hai|hain|is|are|nahi)\b|\bcharged separately\b[^.]{0,70}\b(listed nahi|not listed)\b|\btravel (charges?|expenses?|costs?)\b[^.]{0,110}\b(listed nahi|not listed|included|separately|separate|alag|shamil)\b/i,
    kbEvidence: /\b(extra|additional|separate) charge\b|\bcharged separately\b|\badd[-\s]?on\b[^.]{0,70}\b(charge|fee)\b|\bno extra charge\b|\btravel (charges?|expenses?|costs?)\b[^.]{0,80}\b(separately|separate|billed|at cost|included)\b/i,
    stripDecline: /\b(extra|additional|separate|alag)\s+(charge|charges|fee|fees)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => {
      // Compound1853: an upstairs/floor extra-charge ask
      // declines by that name — the standard delivery charge
      // never answers it as if it were the floor fee.
      if (/\b(manzil|floor|lift|stairs|seedhiyan|upstairs|room tak|kamre tak)\b/i.test(msg)) {
        return 'Upar wali manzil tak delivery ka extra charge (alag charge) kitna hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.';
      }
      // Brain0153: travel charges decline by that name,
      // never a bare generic extra-charge label.
      if (/\btravel\b/i.test(msg)) {
        return 'On-site visit ke travel charges alag se hain ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.';
      }
      const channel = msg.match(/\b(whatsapp|instagram|email|sms)\b/i)?.[1];
      const label = channel
        ? `${channel[0].toUpperCase()}${channel.slice(1).toLowerCase()} ke liye extra charge (alag charge)`
        : 'Extra charge (alag charge)';
      return `${label} hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.`;
    },
    declineEn: (msg) => {
      if (/\b(manzil|floor|lift|stairs|seedhiyan|upstairs|room of choice)\b/i.test(msg)) {
        return 'The extra charge for upstairs-floor delivery is not listed here, so I will not guess it — the team will confirm.';
      }
      if (/\btravel\b/i.test(msg)) {
        return 'Whether travel charges for an on-site visit are charged separately is not listed here, so I will not guess — the team will confirm.';
      }
      const channel = msg.match(/\b(whatsapp|instagram|email|sms)\b/i)?.[1];
      const label = channel
        ? `an extra charge for ${channel[0].toUpperCase()}${channel.slice(1).toLowerCase()}`
        : 'an extra charge';
      return `Whether there is ${label} is not listed here, so I will not guess — the team will confirm.`;
    },
  },
  {
    // Compound1653: shipping charges beside a destination
    // ask ("main UK mein hoon, wahan deliver karte hain aur
    // shipping charges kitne honge?") shipped "honge ki
    // price…" + a product dump beside the correct AU-only
    // core. Shipping charges are their own facet: a listed
    // charge scoped to another place never answers the
    // asked destination (special-cased evidence below).
    kind: 'shipping-charges',
    ask: /\b(shipping|delivery)\s+(charges?|cost|fee|fees)\b|\bshipping\b[^?]{0,28}\b(kitne|kitni|how much|lagegi|lagenge)\b/i,
    // Brain1153: the singular answered shape ("Shipping
    // charge GBP 29 hai") is addressed too — plural-only
    // matching let a "Shipping charges listed nahi" decline
    // ship beside the answered charge (answered+decline
    // contradiction, same class as the pricing chip).
    addressed: /\bshipping charges?\b[^.]{0,90}\b(listed nahi|not listed|hai|hain)\b|\bshipping charges?\b[^.]{0,40}(?:A\$|US\$|\$|€|£|AUD|USD|EUR|GBP)\s?\d|\bshipping charges? (is|are) (free|listed)\b/i,
    kbEvidence: /\b(shipping|delivery)\s+(charges?|cost|fee)\b|\bfree shipping\b|\bshipping is free\b/i,
    stripDecline: /\bshipping charges?\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => {
      const dest = shippingDestination(msg);
      return dest
        ? `${dest} ke liye shipping charges yahan listed nahi hain, is liye main andaza nahi lagaunga — team confirm kar degi.`
        : 'Shipping charges yahan listed nahi hain, is liye main andaza nahi lagaunga — team confirm kar degi.';
    },
    declineEn: (msg) => {
      const dest = shippingDestination(msg);
      return dest
        ? `Shipping charges for ${dest} are not listed here, so I will not guess them — the team will confirm.`
        : 'Shipping charges are not listed here, so I will not guess them — the team will confirm.';
    },
  },
  {
    // Compound1653: return pickup + its charge ("sofa pasand
    // na aaya tu return pickup aap karenge kya, aur us ka
    // charge kitna hoga?") shipped "Hoga ki price…" + a
    // store-pickup misparse + duplicate returns lines.
    // Return-pickup availability and the pickup charge are
    // separate typed facets with clean names.
    kind: 'return-pickup',
    ask: /\breturn pickup\b|\bpickup\b[^?]{0,36}\b(return|wapas)\b|\b(return|wapas)\b[^?]{0,36}\b(pickup|collect)\b|\bcollect\b[^?]{0,36}\breturn\b/i,
    addressed: /\breturn pickup\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|arranged|ho sakta|karenge|nahi)\b/i,
    kbEvidence: /\breturn pickup\b|\bpickup\b[^.]{0,60}\breturn\b/i,
    stripDecline: /\breturn pickup\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Return pickup hum karenge ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether we can arrange a return pickup is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    kind: 'pickup-charge',
    ask: /\bpickup\s+(charge|charges|fee|fees|cost)\b|\b(charge|charges|fee|cost)\b[^?]{0,28}\bpickup\b/i,
    addressed: /\bpickup charge\b[^.]{0,90}\b(listed nahi|not listed|free|hai|is)\b|\bpickup charge\b[^.]{0,40}(?:A\$|US\$|\$|€|£|AUD|USD|EUR|GBP)\s?\d/i,
    kbEvidence: /\breturn pickup\b[^.]{0,90}(?:A\$|US\$|\$|€|£|AUD|USD|EUR|GBP)\s?\d|\bpickup\s+(charge|fee)\b/i,
    stripDecline: /\bpickup charge\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Pickup charge kitna hoga, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'The pickup charge is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Compound1653: gift-card availability dropped beside
    // its expiry ("gift card milta hai kya, aur us ki expiry
    // kitni hoti hai?" -> expiry only). Availability and
    // expiry are separate typed facets, each quoted or
    // declined by name; a false decline beside listed
    // gift-card substance is stripped.
    kind: 'gift-card',
    ask: /\bgift\s*(cards?|vouchers?)\b|\bvouchers?\b[^?]{0,32}\b(milta|milti|available|sell|hai)\b/i,
    addressed: /\bgift\s*(cards?|vouchers?)\b[^.]{0,90}\b(listed nahi|not listed|available|milta|milti|hai|hain|is|are)\b|\bvoucher\b[^.]{0,60}\b(not listed|listed nahi|available)\b/i,
    kbEvidence: /\bgift\s*(cards?|vouchers?)\b/i,
    stripDecline: /\bgift\s*(cards?|vouchers?)\b[^.]{0,90}\b(listed nahi|not listed)\b|\bvoucher\b[^.]{0,60}\b(not listed|listed nahi)\b/i,
    // Brain0353: a balance-check ask ("gift card ka balance
    // kaise check karoon") declined as bare availability,
    // the balance half never named. The decline names the
    // asked sub-half (balance check vs availability).
    declineRu: (msg) => (/\bbalance\b/i.test(msg)
      ? 'Gift card ka balance check karna yahan listed nahi hai, is liye main balance check ka tareeqa invent nahi karunga — team confirm kar degi.'
      : 'Gift card milta hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.'),
    declineEn: (msg) => (/\bbalance\b/i.test(msg)
      ? 'Checking a gift card balance is not listed here, so I will not invent a way to check it — the team will confirm.'
      : 'Whether gift cards are available is not listed here, so I cannot promise one — the team will confirm.'),
  },
  {
    kind: 'gift-card-expiry',
    ask: /\b(expiry|expire|expires|validity|valid)\b/i,
    addressed: /\b(expiry|expire|expires|validity)\b[^.]{0,90}\b(listed nahi|not listed|months?|mahine|years?|saal|din|days?)\b/i,
    kbEvidence: /\b(gift\s*(cards?|vouchers?)|expiry)\b[^.]{0,90}\b(expire|expiry|valid|months?|mahine)\b|\bexpire[sd]?\b[^.]{0,60}\b(months?|mahine|purchase)\b/i,
    stripDecline: /\bexpiry\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Expiry kitni hoti hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The expiry period is not listed here, so I will not guess it.',
  },
  {
    // Compound1653: gluten-free half beside the kids menu —
    // its own facet so neither half depends on the composer
    // remembering it (kids-menu facet above owns its half).
    kind: 'gluten-free',
    ask: /\bgluten[-\s]?free\b/i,
    addressed: /\bgluten[-\s]?free\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|options|hai|hain|is|are|request)\b/i,
    kbEvidence: /\bgluten[-\s]?free\b/i,
    stripDecline: /\bgluten[-\s]?free\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Gluten-free options yahan listed nahi hain, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Gluten-free options are not listed here, so I will not guess them.',
  },
  {
    // Compound1653: treatment sensitivity beside price
    // ("teeth whitening ki price kitni hai, aur kya us se
    // sensitivity ho sakti hai?" -> price only). Sensitivity
    // is its own facet: quote a listed sensitivity line,
    // else decline it by name — never promise none.
    kind: 'treatment-sensitivity',
    ask: /\bsensitivity\b|\bsensitive\b[^?]{0,32}\b(teeth|dantoon|daant|skin|treatment|whitening)\b/i,
    addressed: /\bsensitivity\b[^.]{0,90}\b(listed nahi|not listed|temporary|ho sakti|hoti|hota|side[-\s]?effect|nahi|hours?|ghante)\b/i,
    kbEvidence: /\bsensitivity\b/i,
    stripDecline: /\bsensitivity\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Sensitivity ho sakti hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team treatment se pehle confirm kar degi.',
    declineEn: () => 'Whether sensitivity can occur is not listed here, so I will not guess — the team will confirm before treatment.',
  },
  {
    // Compound1653: gift delivery to the recipient's address
    // ("vest gift karna hai dost ko, kya delivery seedha us
    // ke address par ho sakti hai…?") was misread as the
    // shop's address/location and dropped. Recipient-address
    // delivery is its own facet; the address/location
    // decline beside it is a misparse and is stripped
    // (stripDecline + misparse guard below), never an answer.
    kind: 'gift-recipient-delivery',
    ask: /\b(gift|tohfa|tohfe)\b[^?]{0,64}\b(recipient|address|dost|friend|seedha|directly|direct)\b|\b(recipient|dost|friend)\b[^?]{0,48}\b(address|delivery|deliver|bhej)\b|\bdeliver\w*\b[^?]{0,40}\b(recipient|friend'?s address|dost ke address)\b|\bsend\b[^?]{0,48}\bgift\b[^?]{0,48}\b(address|friend|recipient)\b/i,
    addressed: /\brecipient\b[^.]{0,90}\b(address|deliver\w*|listed|nahi)\b|\bgift\b[^.]{0,80}\b(recipient|dost ke address|friend'?s address)\b[^.]{0,80}\b(deliver\w*|listed nahi|not listed|ho sakti|can)\b|\bdeliver\w*\b[^.]{0,60}\b(recipient|friend'?s address|dost ke address)\b/i,
    kbEvidence: /\brecipient\b|\bgift orders?\b[^.]{0,80}\b(deliver\w*|address)\b/i,
    stripDecline: /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Gift seedha recipient (dost) ke address par deliver ho sakta hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — order se pehle team se confirm kar lein.',
    declineEn: () => 'Whether a gift can be delivered directly to the recipient\'s address is not listed here, so I cannot promise it — please confirm with the team before ordering.',
  },
  {
    // Compound1653: price-tag/invoice-in-parcel half beside
    // gift delivery — its own facet, quoted or declined by
    // name, never a "tag nahi ki price" echo.
    // Compound1853: the no-price slip/parchi wording
    // ("baghair price wali slip ke gift bhej sakta hoon")
    // is the same facet — never an echo price garble, and
    // a tax-invoice sentence beside it is a misparse.
    kind: 'gift-price-tag',
    ask: /\bprice\s*tag\b|\btag\b[^?]{0,32}\b(lagega|lagegi|included|parcel|gift)\b|\binvoice\b[^?]{0,40}\b(parcel|gift|included|ayega)\b|\b(price|qeemat)\b[^?]{0,32}\b(slip|parchi|invoice|receipt)\b|\b(slip|parchi)\b[^?]{0,48}\b(price|qeemat|gift|tohfa|tohfe|parcel|baghair|without|nahi|na bhejein|na jayegi|na bhejna)\b|\bbaghair price\b|\bwithout (a )?price (slip|invoice|tag)\b|\bno price (slip|invoice|tag)\b/i,
    addressed: /\b(price[-\s]?tag|price slip|slip|parchi|invoice)\b[^.]{0,90}\b(listed nahi|not listed|included|nahi|no|without|baghair|parcel)\b|\bno price (tag|slip|invoice)\b|\bwithout a price (slip|invoice|tag)\b/i,
    kbEvidence: /\bprice (tag|slip)\b|\bwithout a price\b|\b(slip|invoice)\b[^.]{0,60}\b(parcel|included|gift)\b|\bgift orders?\b[^.]{0,80}\b(slip|invoice|price tag)\b/i,
    stripDecline: /\b(price[-\s]?tag|price slip|slip|parchi)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Gift parcel mein price wali slip/invoice ya price tag ayega ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — order se pehle team se confirm kar lein.',
    declineEn: () => 'Whether a price slip/invoice or price tag is included in the gift parcel is not listed here, so I will not guess — please confirm with the team before ordering.',
  },
  {
    // Compound1853: gift note/message half beside the slip
    // half ("gift note add ho sakta hai kya?") — its own
    // facet, quoted or declined by name. A note card is
    // not a gift-card product (guarded below), and a
    // shipping dump never answers it.
    kind: 'gift-note',
    ask: /\bgift\s*(note|message)\b|\b(personal|handwritten|haath se likha|hath se likha)\b[^?]{0,32}\b(message|note|card)\b|\bmessage card\b|\bgift card\b[^?]{0,32}\b(note|message|likh\w*)\b|\bcard par (note|message)\b|\b(note|message)\b[^?]{0,40}\b(gift|tohfa|tohfe|add|likh\w*|card)\b|\b(gift|tohfa|tohfe)\b[^?]{0,56}\b(note|message)\b/i,
    addressed: /\bgift\s*(note|message)\b[^.]{0,90}\b(listed nahi|not listed|added|add ho|available|can be added|likh)\b|\b(personal message|message card|handwritten note)\b[^.]{0,90}\b(listed nahi|not listed|added|add ho|available|can be added)\b/i,
    kbEvidence: /\bgift\s*(note|message)\b/i,
    stripDecline: /\bgift\s*(note|message)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    // Brain1053: name the gift message itself, not only
    // note/message — the asked half must read as answered.
    declineRu: () => 'Gift message card / gift note add ho sakta hai ya nahi — gift message yahan listed nahi hai, is liye main gift message ka wada nahi kar sakta — order se pehle team se confirm kar lein.',
    declineEn: () => 'Whether a gift message card / gift note can be added — a gift message is not listed here, so I cannot promise a gift message — please confirm with the team before ordering.',
  },
  {
    // Compound1653: coding-needed beside setup time ("agent
    // setup karne mein kitna time lagta hai, aur kya mujhe
    // coding aani chahiye?") duplicated the setup line
    // instead of answering. Coding requirement is its own
    // facet: quote a listed no-coding line (a false decline
    // beside it is stripped), else decline it by name.
    kind: 'coding-required',
    ask: /\bcoding\b[^?]{0,40}\b(aani|chahiye|need|needed|required|require|know|seekhni|aati)\b|\b(need|needed|required|require|know|chahiye|aani)\b[^?]{0,40}\bcoding\b|\bcode likhna\b|\bdeveloper\b[^?]{0,32}\b(chahiye|need|required)\b|\bno[-\s]?code\b/i,
    addressed: /\bcoding\b[^.]{0,90}\b(listed nahi|not listed|no coding|not required|nahi chahiye|needed|required|chahiye ya nahi)\b|\bno coding\b/i,
    kbEvidence: /\bno coding\b|\bwithout coding\b|\bcoding (is )?not (required|needed)\b|\bno[-\s]?code\b/i,
    stripDecline: /\bcoding\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Coding aani chahiye ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Whether coding skill is needed is not listed here, so I will not guess — the team will confirm.',
  },
  {
    // Compound1653: insurance accept + claim filing shipped
    // the same decline twice plus a services dump. Insurance
    // is its own facet (accept + who files the claim in one
    // clean sentence); duplicate insurance declines dedupe
    // below and the dump never trails a compound answer.
    // Compound1853: claim papers/documents asked by name
    // ("insurance claim ke papers bana dete hain?") must be
    // named in the answer — a generic insurance decline
    // that never mentions papers is replaced, once.
    kind: 'insurance',
    ask: /\binsurance\b|\bhealth fund\b/i,
    addressed: /\b(insurance|health fund)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|accept|claim|nahi|plans?)\b/i,
    kbEvidence: /\binsurance\b|\bhealth fund\b/i,
    stripDecline: /\b(insurance|health fund)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\b(papers?|documents?|forms?|kagaz\w*)\b/i.test(msg)
      ? 'Insurance claim ke papers/documents bana dete hain ya nahi aur insurance accept/claim filing, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'
      : 'Insurance accept karte hain ya nahi aur claim kon file karega, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'),
    declineEn: (msg) => (/\b(papers?|documents?|forms?)\b/i.test(msg)
      ? 'Whether insurance claim papers/documents are prepared, and insurance acceptance/claim filing, is not listed here, so I will not guess — the team will confirm.'
      : 'Whether insurance is accepted and who files the claim is not listed here, so I will not guess — the team will confirm.'),
  },
  {
    // Brain1753: agent-training misparse ("agent ko apni PDF
    // aur documents se train kar sakta hoon…?" answered as
    // TEAM training / AI training data, both halves dropped).
    // Training the agent on the owner's own documents is a
    // knowledge facet, never staff training: quote a listed
    // train-on-your-documents line, else decline it by name;
    // a team-training sentence beside it is stripped below.
    // A genuine staff/team training ask (no agent/docs
    // context) never binds here.
    kind: 'knowledge-training',
    ask: /\b(train|training|trained)\b[^?]{0,64}\b(agent|bot|ai|chatbot|knowledge|pdf|documents?|docs|website|data)\b|\b(agent|bot|ai|chatbot)\b[^?]{0,64}\b(train|training)\b|\b(pdf|documents?|docs)\b[^?]{0,48}\b(train|training|knowledge base|upload)\b|\bknowledge base\b[^?]{0,48}\b(pdf|documents?|upload|train)\b/i,
    addressed: /\b(knowledge training|train\w* (the )?(agent|bot|ai)|agent ko[^.]{0,48}train|apni pdf|own (pdfs?|documents?)|pdfs? (aur|and) documents? se train)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|upload|knowledge base|available)\b|\b(pdf|documents?)\b[^.]{0,60}\b(knowledge base|train)\b[^.]{0,60}\b(listed|upload)\b/i,
    kbEvidence: /\btrain\w*\b[^.]{0,90}\b(pdf|documents?|knowledge base|your (own )?(data|content|website))\b|\b(pdf|documents?)\b[^.]{0,90}\b(knowledge base|train\w*|upload)\b|\bupload\b[^.]{0,60}\b(pdf|documents?)\b/i,
    stripDecline: /\bteam training\b/i,
    declineRu: () => 'Agent ko apni PDF/documents se train karna — knowledge training yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Training the agent on your own PDFs/documents — knowledge training is not listed here, so I cannot promise it.',
  },
  {
    // Brain1753: knowledge-refresh half dropped beside the
    // training ask ("website update ho to agent khud refresh
    // ho jata hai kya?"). Auto-refresh/rescan on site change
    // is its own facet: quote a listed re-scan/refresh line,
    // else decline it by name.
    kind: 'knowledge-refresh',
    ask: /\b(website|site|pages?|knowledge|content)\b[^?]{0,64}\b(update|change|refresh|rescan|re-scan|sync)\b[^?]{0,48}\b(agent|khud|automatically|auto|refresh|update)\b|\b(agent|bot|ai)\b[^?]{0,48}\b(refresh|rescan|re-scan|update ho|khud update|automatically update)\b|\b(refresh|rescan|re-scan|auto[-\s]?update|automatically (refresh|update|rescan))\b/i,
    addressed: /\b(knowledge refresh|auto[-\s]?refresh|re[-\s]?scan|refresh ho|automatically (refresh|update|re[-\s]?scan)|website update[^.]{0,60}(refresh|rescan|update ho))\b[^.]{0,90}\b(listed nahi|not listed|listed hai|automatically|khud|available|up to date)\b/i,
    // Evidence needs the refresh/rescan verb itself beside
    // the site/content noun — a data-retention line
    // ("knowledge base … not automatically purged") is not
    // refresh evidence and must never quote for this half.
    kbEvidence: /\b(re[-\s]?scan\w*|refresh\w*|auto[-\s]?update\w*)\b[^.]{0,70}\b(website|site|pages?|content|catalog)\b|\b(website|site|pages?|content|catalog)\b[^.]{0,70}\b(re[-\s]?scan\w*|refresh\w*|auto[-\s]?update\w*)\b|\bautomatically (refresh\w*|re[-\s]?scan\w*|update\w*)\b/i,
    stripDecline: /\b(refresh|rescan|re-scan|auto-update)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Website update ho to agent ka khud refresh/rescan ho jana — knowledge refresh (auto-update) yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'The agent refreshing/re-scanning itself when the website updates — knowledge refresh (auto-update) is not listed here, so I cannot promise it.',
  },
  {
    // Brain1753: size-by-measurement dropped ("chest 55cm
    // hai, vest ka konsa size loon, do sizes ke beech hoon
    // tu bara ya chota?" -> between-sizes decline + wrong-
    // size exchange policy dump, no chart/recommendation).
    // Which-size for a stated measurement binds the listed
    // size chart (chart + between-sizes guidance quoted
    // together), else declines by name asking the
    // measurement; the wrong-size exchange policy beside a
    // which-size ask is stripped (a genuine exchange ask
    // keeps it, guarded below).
    kind: 'size-by-measurement',
    ask: /\b(chest|neck|waist|bust|hip|girth|measurement|naap)\b[^?]{0,48}\b(\d+\s*(cm|inch|inches|in)\b|size|konsa|which)\b|\b(konsa|which|what) size\b|\bsize\b[^?]{0,40}\b(loon|lu|lena|choose|pick|recommend|behtar|bara|chota|between|beech)\b|\b(do sizes|two sizes|between sizes|sizes ke beech)\b|\bsize (chart|guide)\b|\b(inches|inch)\b[^?]{0,24}\b(ya|or)\b[^?]{0,16}\bcm\b|\bcm\b[^?]{0,24}\b(ya|or)\b[^?]{0,16}\b(inches|inch)\b/i,
    addressed: /\bsize (chart|guide)\b[^.]{0,120}\b(listed|chest|cm|inches|centimetres?|between)\b|\b(chest|measurement)\b[^.]{0,60}\b(size (s|m|l|xl|xs)\b|recommend|listed nahi|not listed)\b|\bsize-by-measurement\b|\bmeasurement ke hisab se size\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bsize (chart|guide)\b[^.]{0,90}\b(cm|inches|centimetres?|centimeters?|chest)\b|\bsize chart\b|\b(chest|neck|waist|girth)\b[^.]{0,60}\b\d+\s*[-–]\s*\d+\s*(cm|in|inches)\b|\bbetween sizes\b[^.]{0,60}\b(larger|smaller|bigger|size up|size down)\b/i,
    stripDecline: /\bwrong[-\s]?size exchange\b|\bdo sizes ke beech\b[^.]{0,90}\b(listed nahi|recommend nahi)\b|\bbetween sizes\b[^.]{0,90}\b(not listed|no guidance)\b/i,
    // Brain0353: a size-guide UNITS ask ("size guide mein
    // chest measurement inches mein hai ya cm mein")
    // dropped beside the gift-card decline. Units decline
    // by that name; between-sizes/measurement keeps the
    // guidance decline.
    declineRu: (msg) => (/\bsize guide\b|\b(inches|inch)\b[^?]{0,24}\b(ya|or)\b[^?]{0,16}\bcm\b|\bcm\b[^?]{0,24}\b(ya|or)\b[^?]{0,16}\b(inches|inch)\b/i.test(msg)
      && !/\b(between|beech|bara loon|chota loon)\b/i.test(msg)
      ? 'Size guide mein chest measurement kis unit mein hai (inches ya cm) — size guide ke units yahan listed nahi hain, is liye main andaza nahi lagaunga — team confirm kar degi.'
      : 'Measurement (chest waghera) ke hisab se size (size-by-measurement) aur do sizes ke beech hon to bara ya chota lena — size chart/guidance yahan listed nahi hai, is liye main andaze se size recommend nahi karunga. Apni measurement (cm) bhej dein, team size confirm kar degi.'),
    declineEn: (msg) => (/\bsize guide\b|\b(inches|inch)\b[^?]{0,24}\b(ya|or)\b[^?]{0,16}\bcm\b|\bcm\b[^?]{0,24}\b(ya|or)\b[^?]{0,16}\b(inches|inch)\b/i.test(msg)
      && !/\b(between|beech|bara loon|chota loon)\b/i.test(msg)
      ? 'Which unit the size guide uses for chest measurement (inches or cm) — the size guide units are not listed here, so I will not guess them — the team will confirm.'
      : 'Which size fits your measurement (size-by-measurement), and whether to go larger or smaller between sizes — a size chart/guidance is not listed here, so I will not recommend a size by guesswork. Send your measurement (cm) and the team will confirm the size.'),
  },
  {
    // Brain1753: sedation half dropped beside the child-age
    // half ("dental treatment se anxiety hoti hai, sedation
    // available hai aur bachon ka first checkup kis age
    // se?" -> age decline only; base queue answers it as
    // anxious-dog/muzzle sedation). Sedation for treatment
    // anxiety is its own facet, answered/declined by name;
    // the dog/muzzle sentence beside a dental ask is
    // stripped. A genuine pet sedation ask keeps its path
    // (guarded below).
    kind: 'sedation-anxiety',
    ask: /\bsedation\b|\bsedate\w*\b|\b(behosh|behoshi)\b[^?]{0,40}\b(treatment|kar|karke|dental|clinic)\b|\b(nitrous|laughing gas)\b|\b(anxiety|anxious|ghabrahat|darr|dar lagta)\b[^?]{0,48}\b(treatment|dental|dentist|clinic|doctor|procedure|surgery|available|sedation)\b|\b(treatment|dental|procedure)\b[^?]{0,48}\b(anxiety|anxious|ghabrahat)\b/i,
    addressed: /\b(dental sedation|sedation \(anxiety|sedation\/anxiety|anxiety ke liye sedation|sedation for anxious|iv sedation|sedation is available|sedation available hai)\b[^.]{0,80}\b(listed nahi|not listed|available|listed hai|patients)\b|\bsedation\/anxiety\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bsedation\b[^.]{0,90}\b(available|anxious|patients|iv|offered)\b|\b(anxious|anxiety)\b[^.]{0,60}\bsedation\b/i,
    stripDecline: /\b(anxious \/ aggressive dog|aggressive dog|muzzle)\b[^.]{0,90}\bsedation\b|\bsedation\b[^.]{0,90}\b(muzzle|aggressive dog)\b/i,
    declineRu: () => 'Dental treatment ki anxiety ke liye sedation (sedation/anxiety) yahan listed nahi hai, is liye main sedation ka wada nahi kar sakta — team treatment se pehle confirm kar degi.',
    declineEn: () => 'Sedation for dental-treatment anxiety (sedation/anxiety) is not listed here, so I cannot promise sedation — the team will confirm before treatment.',
  },
  {
    // Brain1753: the age half beside sedation — a listed
    // first-checkup age replaces a false age decline; an
    // honest age decline already in the reply counts as
    // addressed and is never doubled.
    kind: 'child-checkup-age',
    ask: /\b(bachon|bachay|bacha|children|child|kids?)\b[^?]{0,64}\b(first checkup|pehla checkup|checkup|visit|appointment)\b[^?]{0,48}\b(age|umar|kis age|saal|years? old)\b|\b(first checkup|pehla checkup)\b[^?]{0,48}\b(age|umar|kis age|saal)\b|\bkis age se\b/i,
    addressed: /\b(first checkup|pehla checkup|bachon ka checkup|children'?s first)\b[^.]{0,90}\b(age|umar|saal|years?|listed nahi|not listed)\b|\b(age suitability|umar \(age)\b[^.]{0,70}\b(listed nahi|not listed)\b|\bchildren\b[^.]{0,90}\bcheckup\b[^.]{0,60}\bage \d+\b|\bfrom age \d+\b/i,
    kbEvidence: /\b(first checkup|first visit|children|bachon)\b[^.]{0,90}\b(age|from age|years? old|saal)\b|\bfrom age \d+\b/i,
    stripDecline: /\b(umar \(age suitability\)|age suitability|bachon checkup kis umar)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Bachon ka first checkup kis age se hota hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'From what age children can have their first checkup is not listed here, so I will not guess it.',
  },
  {
    // Brain1753: old-item removal dropped beside the
    // assembly quote ("assembly kar dete hain, aur purana
    // sofa uthane ki service hai kya?" -> assembly GBP 49
    // only, plus a false assembly decline + catalogue dump
    // live). Removal/disposal of the old item is its own
    // facet: quote a listed removal line, else decline it
    // by name. Return collection keeps its own facet.
    kind: 'old-item-removal',
    ask: /\b(old|purana|purani|purane|existing)\b[^?]{0,48}\b(removal|remove|disposal|dispose|utha\w*|uthwa\w*|take away|le jayenge|collect)\b|\b(removal|disposal)\b[^?]{0,40}\b(service|sofa|furniture|item|old|purana)\b|\b(sofa|furniture|bed|mattress|fridge|washing machine|item)\b[^?]{0,40}\b(removal|disposal|dispose|utha\w*|uthwa\w*)\b|\btake away\b[^?]{0,40}\b(old|purana|sofa|furniture)\b|\b(purana|purani|purane|old)\b[^?]{0,48}\b(hata\w*|le jana|le jate|le jayenge|remove kar\w*)\b|\b(sofa|furniture|bed|mattress)\b[^?]{0,40}\b(hata kar|hata ke|remove kar ke|remove karke)\b[^?]{0,32}\b(le jate|le jayenge|le jana|dispose)\b/i,
    addressed: /\b(old[-\s]?item removal|purana (sofa|item|furniture) (uthane|removal)|removal\/disposal|removal and disposal|old sofa removal)\b[^.]{0,90}\b(listed nahi|not listed|available|listed hai|gbp|usd|aud|eur|\$|£|€)\b/i,
    kbEvidence: /\b(removal|disposal|dispose|take away)\b[^.]{0,90}\b(old|sofa|furniture|item|available|service)\b|\bold\b[^.]{0,60}\b(removal|disposal)\b/i,
    // Brain2153: the echo garble ("away old sofa is not in
    // the listed details") beside the clean removal decline
    // is stripped as a misparse (below), never kept.
    stripDecline: /\b(old[-\s]?item removal|removal\/disposal|purana sofa uthane)\b[^.]{0,80}\b(listed nahi|not listed)\b|\baway old \w+ is not in the listed\b/i,
    declineRu: () => 'Purana item/sofa uthane ki service (old-item removal/disposal) yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Removal/disposal of your old item/sofa (old-item removal) is not listed here, so I cannot promise it.',
  },
  {
    // Brain1753: price-match + claim window ("yehi laptop
    // kahin aur sasta mil jaye tu price match karte hain,
    // aur kitne din ke andar claim karna hota hai?" ->
    // match decline + stray sibling price + shipping +
    // duration garble, claim window dropped). Price match
    // is a policy facet, never a named-item price ask: a
    // listed policy quotes (claim window named from it or
    // declined beside it), else both halves decline by
    // name and the bare match decline is replaced.
    kind: 'price-match',
    ask: /\bprice[-\s]?match\w*\b|\bmatch\b[^?]{0,32}\b(price|qeemat)\b|\b(price|qeemat)\b[^?]{0,32}\bmatch\b/i,
    // Compound1953: proof-required is the second half — a
    // sentence naming price match + proof together
    // addresses it; an effectiveness/percentage proof
    // garble (no price-match noun) never does.
    addressed: /\b(price[-\s]?match claim window|claim window)\b[^.]{0,90}\b(listed nahi|not listed|within|days|din)\b|\bprice[-\s]?match\w*\b[^.]{0,110}\b(within \d+ (days|din)|proof|screenshot)\b/i,
    kbEvidence: /\bprice[-\s]?match\b/i,
    stripDecline: /\bprice[-\s]?match\w*\b[^.]{0,90}\b(listed nahi|not listed|wada nahi)\b/i,
    declineRu: (msg) => (/\b(proof|screenshot|link bhejna)\b/i.test(msg)
      ? 'Price match aur us ke liye proof (kya proof chahiye hoga) yahan listed nahi hain, is liye main dusri jagah ki price match karne ka wada nahi kar sakta.'
      : /\b(claim|kitne din|within|window)\b/i.test(msg)
        ? 'Price match aur claim window (kitne din ke andar claim karna hota hai) yahan listed nahi hain, is liye main dusri jagah ki price match karne ka wada nahi kar sakta.'
        : 'Price match yahan listed nahi hai, is liye main dusri jagah ki price match karne ka wada nahi kar sakta.'),
    declineEn: (msg) => (/\b(proof|screenshot)\b/i.test(msg)
      ? 'Price matching and the proof needed for it (what proof you must send) are not listed here, so I cannot promise to match another store\'s price.'
      : /\b(claim|kitne din|within|window)\b/i.test(msg)
        ? 'Price matching and its claim window (within how many days you must claim) are not listed here, so I cannot promise to match another store\'s price.'
        : 'Price matching is not listed here, so I cannot promise to match another store\'s price.'),
  },
  {
    // Compound1753: alterations/tailoring + its charge
    // ("kapron ki alterations ya tailoring karte hain, aur
    // us ka charge kitna hota hai?") shipped an echo garble
    // ("Hota ki price…") + an echo decline + a catalogue
    // dump. Availability and the alteration charge are
    // separate typed facets with clean names, each quoted
    // from listed evidence or declined by name; echo
    // declines beside them are stripped, never kept.
    kind: 'alterations',
    ask: /\balterations?\b|\bhemming\b|\btailoring\b|\bdarzi\b|\bsilai\b|\b(kapra|kapray|kapron)\b[^?]{0,32}\b(chota|chhota|bara|bada|tight|loose)\b[^?]{0,24}\b(karwa|karwana|kar sakte)\b|\balter karwa\b/i,
    addressed: /\b(alterations?|hemming|tailoring)\b[^.]{0,80}\b(karte hain ya nahi|service yahan listed nahi|service is not listed|available hai|is available|are available|offered|in store|in-store)\b|\b(offer|provide|karte hain)\b[^.]{0,48}\b(alterations?|hemming|tailoring)\b|\b(alterations?|hemming|tailoring)\s+(are|is)\s+(available|offered)\b/i,
    kbEvidence: /\b(alterations?|hemming|tailoring)\b/i,
    stripDecline: /\b(alterations?|tailoring)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Alterations/tailoring karte hain ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether alterations/tailoring are offered is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    kind: 'alteration-charge',
    ask: /\b(alterations?|hemming|tailoring|silai)\b[^?]{0,48}\b(charge|charges|fee|fees|cost|price|kitna|kitni|how much)\b|\b(charge|charges|fee|fees|cost|price)\b[^?]{0,48}\b(alterations?|hemming|tailoring|silai)\b/i,
    addressed: /\b(alteration|tailoring)\s+(charge|charges|fee|fees|cost)\b[^.]{0,90}\b(listed nahi|not listed|hai|is|per garment|per item)\b|\b(alteration|tailoring)\s+(charge|fee)\b[^.]{0,40}(?:A\$|US\$|\$|€|£|AUD|USD|EUR|GBP)\s?\d/i,
    kbEvidence: /\b(alterations?|tailoring)\b[^.]{0,90}\b(charge|charges|fee|fees|cost)\b|\b(charge|fee)\b[^.]{0,60}\b(alterations?|tailoring)\b/i,
    stripDecline: /\b(alteration|tailoring)\s+(charge|charges|fee|fees|cost)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Alteration charge kitna hota hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'The alteration charge is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Compound1753: client references beside an NDA ask
    // ("NDA sign karte hain, aur purane clients ke
    // references le sakta hoon?") — the references half was
    // dropped behind a services dump. References are their
    // own facet: quote a listed references line, else
    // decline them by name. An order/reference number is
    // not a client reference (client context required).
    kind: 'client-references',
    ask: /\bclient references?\b|\breferences?\b[^?]{0,48}\b(clients?|purane|previous|past|le sakta|mil sakte|share|provide|de sakte|speak|baat)\b|\b(clients?|purane clients?|previous clients?|past clients?)\b[^?]{0,48}\breferences?\b/i,
    addressed: /\b(client references?|references from|purane clients ke references)\b[^.]{0,90}\b(listed nahi|not listed|available|on request|mil sakte|le sakte|share)\b|\breferences?\b[^.]{0,64}\b(available on request|not listed|listed nahi)\b/i,
    kbEvidence: /\b(client references?|references from (previous|past|former) clients?)\b/i,
    stripDecline: /\b(client references?|references)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Purane clients ke references mil sakte hain ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether references from previous clients are available is not listed here, so I cannot promise them — the team will confirm.',
  },
  {
    // Compound1753: visitor-tracking consent ("visitor ki
    // consent ke baghair bhi tracking hoti hai?") was
    // dropped behind an echo decline ("visitor tracking
    // mein exactly yahan listed nahi hai") beside quoted
    // analytics data. Consent-without-tracking is its own
    // facet: quote the listed consent line, else decline
    // it by name; the echo decline is stripped.
    kind: 'tracking-consent',
    ask: /\bconsent\b[^?]{0,72}\b(tracking|visitor|data|collect\w*|analytics)\b|\b(tracking|visitor|data|analytics)\b[^?]{0,72}\bconsent\b|\b(opt[-\s]?out|opt[-\s]?in)\b[^?]{0,56}\b(tracking|visitor|analytics)\b|\b(tracking|visitor)\b[^?]{0,56}\b(opt[-\s]?out|opt[-\s]?in)\b/i,
    addressed: /\bonly after\b[^.]{0,72}\bconsent\b|\bconsent\b[^.]{0,90}\b(only after|explicit|before consent|opt[-\s]?out|opt[-\s]?in)\b|\bconsent ke baghair\b[^.]{0,80}\b(nahi hoti|nahi hota|not|no tracking|listed nahi)\b|\bwithout (visitor )?consent\b[^.]{0,80}\b(not|no tracking|nothing|listed nahi|not listed)\b|\bconsent ke baghair tracking hoti hai ya nahi\b[^.]{0,60}\b(listed nahi|not listed)\b|\btracking without consent\b[^.]{0,60}\b(not listed|listed nahi|does not|never)\b/i,
    kbEvidence: /\bconsent\b[^.]{0,90}\b(tracking|visitor|collect\w*|analytics|opt[-\s]?out)\b|\b(tracking|visitor|analytics)\b[^.]{0,90}\bconsent\b/i,
    stripDecline: /\bvisitor tracking\b[^.]{0,70}\b(listed nahi|not listed)\b|\bconsent\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Visitor ki consent ke baghair tracking hoti hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Whether tracking happens without visitor consent is not listed here, so I will not guess — the team will confirm.',
  },
  {
    // Brain1853: wet-use half dropped beside rain use
    // ("cooling vest ko geela kar ke pehnana hota hai kya,
    // aur barish mein use karna safe hai ya nahi?" -> mat
    // sibling + stray price live, rain only locally). How
    // to use it wet is its own facet, bound to the NAMED
    // product's own usage line (special-cased evidence
    // below — a sibling's wet-use line never binds), else
    // declined by name. A wet-food/product-type ask with
    // no use/wear context never binds here.
    kind: 'wet-use',
    ask: /\b(geela|geeli|bhigo\w*)\b|\b(wet|dampen\w*|soak\w*)\b[^?]{0,56}\b(before|pehle|wear\w*|use|using|putting|lagana|apply)\b|\b(before|pehle)\b[^?]{0,48}\b(wet|dampen\w*|soak\w*|geela)\b|\b(geela|wet|dampen\w*)\b[^?]{0,32}\b(kar ke|karke|karna|kar ke pehnana)\b/i,
    addressed: /\b(geela|geeli|wet|dampen\w*|soak\w*)\b[^.]{0,100}\b(listed nahi|not listed|before|pehle|pehnana|wear\w*|use|using|water|paani)\b/i,
    kbEvidence: /\b(dampen\w*|wet|soak\w*)\b[^.]{0,90}\b(before|wear\w*|use|using|water)\b|\bbefore (wearing|use|using)\b[^.]{0,70}\b(wet|dampen\w*|soak\w*)\b/i,
    stripDecline: /\b(geela|geeli|wet|dampen\w*)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Isay geela (wet/dampen) kar ke pehnana/use karna hota hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Whether you wet/dampen it before wearing/using it is not listed here, so I will not guess.',
  },
  {
    // Brain1853: rain-use half beside wet use — safe use
    // in rain binds the named product's own line, else
    // declines by name; never a sibling product's answer.
    kind: 'rain-use',
    ask: /\b(barish|rain)\b[^?]{0,56}\b(use|safe|chalega|chalegi|pehnana|wear\w*|istamal|istemaal|mein|chal sakta)\b|\b(use|wear\w*|safe|used)\b[^?]{0,48}\b(barish|rain)\b/i,
    addressed: /\b(barish|rain)\b[^.]{0,100}\b(listed nahi|not listed|safe|use|used|using|chalega|can be used|light rain)\b|\bistemal \(barish\)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(use|used|using|safe|wear\w*)\b[^.]{0,70}\b(rain|barish)\b|\b(rain|barish)\b[^.]{0,70}\b(use|safe|wear\w*)\b/i,
    stripDecline: /\b(barish|rain)\b[^.]{0,90}\b(listed nahi|not listed)\b|\bistemal \(barish\)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Barish (rain) mein use karna safe hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Whether it is safe to use in the rain is not listed here, so I will not guess.',
  },
  {
    // Brain1853: data-transfer/migration service misparsed
    // as personal-data/privacy ("naye laptop par data
    // transfer ki service hai kya?" -> privacy decline +
    // stray sibling price, transfer half dropped). Moving
    // the customer's files to a new device is a service
    // facet, never data collection; the privacy sentence
    // beside it is stripped below. A genuine privacy/
    // collection ask keeps its framing (guarded there).
    kind: 'data-transfer',
    ask: /\bdata[-\s]?(transfer|migration)\b|\b(transfer|migrate|migration|move)\b[^?]{0,48}\b(data|files?|photos?|contacts?|settings)\b|\b(data|files?|photos?|contacts?)\b[^?]{0,48}\b(transfer|migrate|migration)\b/i,
    addressed: /\bdata[-\s]?(transfer|migration)\b[^.]{0,100}\b(listed nahi|not listed|listed hai|service|available|transfer your|files)\b|\btransfer your (files|data)\b/i,
    kbEvidence: /\bdata[-\s]?(transfer|migration)\b|\btransfer\w*\b[^.]{0,80}\b(files?|settings|data)\b[^.]{0,80}\b(new|naye|device|laptop|phone)\b/i,
    stripDecline: /\bdata[-\s]?(transfer|migration)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Naye device par data transfer/migration ki service yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'A data transfer/migration service to your new device is not listed here, so I cannot promise it.',
  },
  {
    // Brain1853: sample/swatch misparsed as material/skin
    // safety ("sofa ka fabric sample pehle mangwa sakta
    // hoon, sample free hai ya charge?" -> material decline
    // + full sofa price). Sample availability and its
    // free/charge are one typed facet, quoted from a listed
    // sample line or declined by name — never the full
    // product price, never material composition (the
    // fabric-material facet is suppressed beside it below).
    kind: 'sample-swatch',
    ask: /\bswatch(es)?\b|\b(samples?)\b[^?]{0,56}\b(fabric|material|kapra|kapde|sofa|order|mangwa\w*|mil sakta|milta|free|charge|available|pehle|first|bhej\w*)\b|\b(fabric|material|kapra|kapde|sofa)\b[^?]{0,48}\bsamples?\b/i,
    addressed: /\b(samples?|swatch(?:es)?)\b[^.]{0,100}\b(listed nahi|not listed|available|free|charge|milta|mil sakta|before you order)\b/i,
    kbEvidence: /\b(fabric samples?|samples?|swatch(?:es)?)\b[^.]{0,100}\b(available|free|charge|order|before)\b|\b(free|charge)\b[^.]{0,70}\b(samples?|swatch(?:es)?)\b/i,
    stripDecline: /\b(samples?|swatch(?:es)?)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Sample/swatch pehle mangwana aur sample free hai ya charge lagta hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Ordering a sample/swatch first, and whether the sample is free or charged, is not listed here, so I will not guess.',
  },
  {
    // Brain1853: remote/onsite delivery mode misparsed as
    // a media/picture request ("consultation remote video
    // call par hoti hai ya onsite aana hoga…?" -> "tasveer/
    // video main yahan se nahi bhej sakta" + stray price).
    // How a session is held is its own facet, bound to the
    // named service's own line (special-cased evidence
    // below); the media sentence beside it is stripped. A
    // genuine picture/video-send ask never binds here.
    kind: 'remote-delivery',
    // Brain2053: onsite-vs-remote project work ("kya aap
    // hamari office aa kar bhi kaam karte hain ya sab
    // remote hota hai?") is the same delivery-mode facet —
    // the office noun sits before the remote noun, so the
    // session-only shapes never bound and an echo garble
    // shipped. Office-visit / come-to-our-office shapes
    // bind here; the decline names project work, not a
    // consultation, when no session was asked about.
    // Compound2053: same facet — hamari-office-aa-kar /
    // sab-remote shapes bind, work-mode decline, evidence
    // binds a remote/onsite work line only.
    ask: /\b(remote|remotely|onsite|on-site|video call|online)\b[^?]{0,72}\b(consultation|session|appointment|meeting|call|hoti|hogi|hota|hote|held|aana|come|office|par|kaam|work|project)\b|\b(consultation|session|appointment|meeting)\b[^?]{0,64}\b(remote|remotely|onsite|on-site|video call|online)\b|\b(office|daftar)\b[^?]{0,48}\b(aa kar|aa ke|aakar|come|visit)\b[^?]{0,48}\b(kaam|work|remote|onsite|on-site)\b|\b(come|visit)\b[^?]{0,40}\b(our|your|the) office\b|\b(hamari office|office aa kar|office aakar|onsite|on-site)\b[^?]{0,64}\b(kaam|work|remote)\b|\b(sab|all|fully|completely)\s+remote\b|\bwork (onsite|on-site|remotely)\b|\b(kaam|work)\b[^?]{0,40}\b(onsite|on-site|remote|remotely)\b|\b(on-site|onsite)\b[^?]{0,40}\b(aate|aata|aati|come|visit)\b|\bin[- ]person\b|\b(sirf|only)\s+remote\b/i,
    addressed: /\b(remote|remotely|onsite|on-site|video call|online)\b[^.]{0,110}\b(listed nahi|not listed|listed hai|held|hoti|hogi|available|senior consultant|with a|par hoti|par hogi|kaam|work)\b/i,
    kbEvidence: /\b(video call|remote|remotely|onsite|on-site|zoom|google meet|microsoft teams)\b|\bonline (session|consultation|meeting)\b/i,
    stripDecline: /\b(remote|remotely|onsite|on-site|video call)\b[^.]{0,90}\b(listed nahi|not listed)\b|\b(hamari office kaam|office kaam sab)\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\b(consultation|session|appointment|meeting)\b/i.test(msg)
      ? 'Consultation/session remote video call par hoti hai ya onsite aana hoga — remote/onsite delivery mode yahan listed nahi hai, is liye main andaza nahi lagaunga.'
      : 'Project par onsite (hamari office aa kar) kaam hota hai ya sab remote hota hai — remote/onsite work mode (onsite-vs-remote working mode) yahan listed nahi hai, is liye main andaza nahi lagaunga.'),
    declineEn: (msg) => (/\b(consultation|session|appointment|meeting)\b/i.test(msg)
      ? 'Whether the consultation/session is held remotely by video call or onsite — the remote/onsite delivery mode is not listed here, so I will not guess.'
      : 'Whether project work is done onsite at your office or all remotely — the remote/onsite work mode (onsite-vs-remote working mode) is not listed here, so I will not guess.'),
  },
  {
    // Brain1853: deliverables half dropped beside the
    // remote/onsite half. What the customer receives at
    // the end (written summary/action plan/report) is its
    // own facet, bound to the named service's own line,
    // else declined by name — never silently dropped.
    kind: 'deliverables',
    ask: /\bdeliverables?\b|\b(akhir|end|afterwards?|baad)\b[^?]{0,56}\b(kya milta|kya milenge|kya milega|what (do i|will i) (get|receive)|milta hai|milte hain)\b|\b(written summary|action plan|written report)\b[^?]{0,48}\b(milta|milte|included|milega|get|receive)\b/i,
    addressed: /\b(deliverables?|written summary|action plan|written report|summary included)\b[^.]{0,100}\b(listed nahi|not listed|included|milta|milte|milega|get|receive|available)\b|\bwritten summary included\b/i,
    kbEvidence: /\b(deliverables?|written summary|action plan|written report|summary included|report included)\b/i,
    stripDecline: /\bdeliverables?\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Akhir mein deliverables kya milte hain, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'What deliverables you receive at the end is not listed here, so I will not guess.',
  },
  {
    // Brain1853: cross-contamination protocol dropped
    // beside peanut presence + kids menu ("peanut allergy
    // ho tu kitchen mein cross contamination se kaise
    // bachte hain, aur kids menu hai kya?" -> presence
    // only). The kitchen protocol is its own facet: quote
    // a listed protocol line, else decline it by name —
    // never invent a protocol, never claim safe.
    kind: 'cross-contamination',
    ask: /\bcross[-\s]?contamination\b|\b(allergen|allergy)\b[^?]{0,64}\b(protocol|kitchen|prevent|bachte|bacha|separate|precaution)\b|\bkitchen\b[^?]{0,56}\b(allergen|allergy|peanut)\b[^?]{0,48}\b(bachte|protocol|prevent|separate)\b/i,
    addressed: /\bcross[-\s]?contamination\b[^.]{0,110}\b(listed nahi|not listed|protocol|separate|prepared|prevent|bachne)\b|\ballergen protocol\b[^.]{0,90}\b(listed nahi|not listed|separate|prepared)\b/i,
    kbEvidence: /\bcross[-\s]?contamination\b|\ballergen\b[^.]{0,80}\b(protocol|separate|prepared)\b/i,
    stripDecline: /\bcross[-\s]?contamination\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Kitchen mein cross contamination se bachne ka protocol yahan listed nahi hai, is liye main koi protocol invent nahi karunga — order se pehle team se confirm kar lein.',
    declineEn: () => 'The kitchen cross-contamination protocol is not listed here, so I will not invent one — please confirm with the team before ordering.',
  },
  {
    // Brain1953: drying half dropped beside wash ("cooling
    // vest ko washing machine mein dho sakte hain kya, aur
    // sukhane ka sahi tareeqa kya hai?" -> bandana sibling +
    // stray price live, drying gone). How to dry it is its
    // own care facet, bound to the NAMED product's own care
    // line (block evidence below), else declined by name.
    // "Dry clean" is garment care, never drying.
    kind: 'care-drying',
    ask: /\b(sukhane|sukhana|sukhaya|sukhayen|sukhne|sukhta|sukhti|drying)\b|\b(how|kaise|tareeqa|way)\b[^?]{0,40}\bdry\b(?!\s*clean)|\bdry (it|them)\b|\bdry\b(?!\s*clean)[^?]{0,40}\b(kitna time|kitni der|kitni dair|how long|time lagega|karne mein)\b|\b(kitna time|kitni der|kitni dair|how long)\b[^?]{0,40}\bdry\b(?!\s*clean)|\b(drying|dry)\b[^?]{0,24}\b(after washing|dhone ke baad)\b|\b(tumble dry|air dry|hang dry|dry flat)\b/i,
    addressed: /\b(sukhane|sukhana|sukhne|drying|dry karne|air dry|tumble dry|dry flat|hang to dry)\b[^.]{0,100}\b(listed nahi|not listed|listed hai|in shade|do not|flat|hang|time|der|dair|hours?|ghante)\b|\bdo not tumble dry\b/i,
    kbEvidence: /\b(air dry|dry flat|tumble dry|hang to dry|do not tumble|drying)\b/i,
    stripDecline: /\b(sukhane|sukhana|drying)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\b(kitna time|kitni der|kitni dair|how long|time lagega)\b/i.test(msg)
      ? 'Dry karne mein kitna time lagega (drying time / sukhne mein kitni der) aur sukhane ka sahi tareeqa — ye care tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.'
      : 'Sukhane ka sahi tareeqa (drying — air dry/tumble dry) yahan listed nahi hai, is liye main andaza nahi lagaunga.'),
    declineEn: (msg) => (/\b(kitna time|kitni der|kitni dair|how long|time lagega)\b/i.test(msg)
      ? 'How long it takes to dry (drying time) and how to dry it are not listed here, so I will not guess them.'
      : 'How to dry it (drying — air dry or tumble dry) is not listed here, so I will not guess it.'),
  },
  {
    // Brain1953: in-store exchange half dropped beside the
    // exchange window ("size exchange store par ja kar ho
    // sakta hai kya?" -> 30-day window only). Where the
    // exchange happens is its own facet: quote a listed
    // in-store line, else decline the store route by name —
    // a postal/window policy never answers it silently.
    kind: 'in-store-exchange',
    ask: /\b(exchange|return|badal\w*)\b[^?]{0,56}\b(in[-\s]?store|store par|store mein|dukaan par|shop par|store ja kar|dukaan ja kar)\b|\b(in[-\s]?store|store par ja kar|dukaan par ja kar)\b[^?]{0,48}\b(exchange|return|badal\w*)\b/i,
    addressed: /\b(in[-\s]?store|store par|dukaan par)\b[^.]{0,100}\b(exchange|return|listed nahi|not listed|receipt|ho sakta|can be done|available)\b|\bexchange can be done in store\b/i,
    kbEvidence: /\b(in[-\s]?store|in store)\b[^.]{0,80}\b(exchange|return)\b|\b(exchange|return)\b[^.]{0,80}\b(in[-\s]?store|in store)\b/i,
    stripDecline: /\b(in[-\s]?store|store par ja kar|dukaan par ja kar)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Size exchange store par ja kar (in-store) ho sakta hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Whether a size exchange can be done in store is not listed here, so I cannot promise it.',
  },
  {
    // Brain1953: competitor-conflict misparsed as competitor
    // names/prices ("competitor ke saath tu kaam nahi kar
    // rahe, check karte hain?" -> names/prices refusal +
    // services dump, NDA half dropped beside it). Whether
    // the business also works for the visitor's competitor
    // is a conflict-of-interest facet, quoted or declined
    // by name. A genuine names/prices/compare ask keeps its
    // refusal (guarded in stripMisparseSentences).
    kind: 'competitor-conflict',
    ask: /\bconflict of interest\b|\bcompetitors?\b[^?]{0,72}\b(kaam|working|work|check|saath|same time)\b|\b(check|kaam|working|work)\b[^?]{0,64}\bcompetitors?\b/i,
    addressed: /\b(conflict of interest|competitor ke saath|competitor conflict)\b[^.]{0,110}\b(listed nahi|not listed|check|do not work|nahi karte|listed hai)\b|\bdo not work with (direct )?competitors?\b/i,
    kbEvidence: /\bconflict of interest\b|\b(do not|don't|never) work with\b[^.]{0,60}\bcompetitors?\b|\bcompetitors?\b[^.]{0,70}\b(same time|conflict)\b/i,
    stripDecline: /\b(conflict of interest|competitor ke saath|competitor conflict)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Aap ke competitor ke saath kaam kar rahe hain ya nahi, is ka conflict-of-interest check hota hai ya nahi — ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Whether we also work with your competitor, and whether a conflict-of-interest check is run, is not listed here, so I cannot promise it.',
  },
  {
    // Brain1953: custom/made-to-order misparsed as size-fit
    // ("sofa custom size mein ban sakta hai?" -> "size listed
    // nahi, exact fit ka wada nahi" + stray £799). Whether
    // it can be made custom/bespoke is its own facet, quoted
    // from a listed custom line or declined by name — never
    // a standard-size fit answer, never the standard price.
    // Custom domain/branding keeps its own facet (guarded).
    kind: 'custom-order',
    ask: /\bcustom\b[^?]{0,48}\b(size|order|made|ban\w*|milega|milta|available|dimensions?|measurements?)\b|\b(size|order)\b[^?]{0,40}\bcustom\b|\bmade[- ]to[- ]order\b|\bbespoke\b|\b(apni )?marzi ke size\b|\bsize mein banwa\b|\bbanwa sakte\b[^?]{0,32}\bsize\b/i,
    addressed: /\b(custom|made[- ]to[- ]order|bespoke)\b[^.]{0,110}\b(listed nahi|not listed|available|made to order|listed hai|ban sakta|can be made)\b/i,
    kbEvidence: /\bcustom\b[^.]{0,90}\b(made to order|available|sizes?|orders?)\b|\bmade[- ]to[- ]order\b|\bbespoke\b/i,
    stripDecline: /\b(custom|made[- ]to[- ]order|bespoke)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Custom size mein ban sakta hai ya nahi (custom/made-to-order) — ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Whether it can be made in a custom size (custom/made-to-order) is not listed here, so I cannot promise it.',
  },
  {
    // Brain1953: custom lead time garbled as session
    // duration ("custom order banne mein kitna time lagta
    // hai?" -> "Fabric Sofa ki duration listed nahi"). How
    // long a custom/made-to-order item takes to make is a
    // lead-time facet, quoted or declined by name; the
    // duration and delivery-days facets never double it
    // (guarded in unaddressedFacets).
    kind: 'custom-lead-time',
    ask: /\blead time\b|\b(custom|made[- ]to[- ]order|bespoke)\b[^?]{0,72}\b(kitna time|how long|kitne|haftay|weeks?|din|days?|banne|take|takes|lagta|lagein)\b|\b(banne mein|banne me)\b[^?]{0,48}\b(kitna|kitne|haftay|weeks?|din|time|lagein|lagta)\b/i,
    addressed: /\b(lead time|custom order banne|banne mein kitna)\b[^.]{0,110}\b(listed nahi|not listed|weeks?|haftay|days?|din)\b|\b\d+\s*(to|-)\s*\d+\s*(weeks?|haftay)\b/i,
    kbEvidence: /\blead time\b[^.]{0,90}\b(weeks?|days?|haftay|din)\b|\bcustom\b[^.]{0,90}\b(weeks?|lead time)\b/i,
    stripDecline: /\b(lead time|custom order banne)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Custom order banne mein kitna time lagta hai (lead time), ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'How long a custom order takes to make (lead time) is not listed here, so I will not guess it.',
  },
  {
    // Compound1853: team login/seats beside a per-website
    // agent ask ("ek hi account mein team ke multiple log
    // login kar sakte hain…?") was answered from workspaces/
    // team roles, then a contradictory echo decline was
    // appended. Team login/seats is its own facet: quote a
    // listed seats/login line (a roles-only answer does not
    // bind a listed seat count), else decline it by name;
    // an echo decline beside the positive answer is stripped
    // by the answered+decline contradiction guard below.
    kind: 'team-login-seats',
    ask: /\b(team|multiple|members?|log|logon|users?)\b[^?]{0,56}\b(login|log in|seats?)\b|\b(login|log in|seats?)\b[^?]{0,56}\b(team|account|members?)\b|\bteam seats?\b|\balag login\b|\bseparate logins?\b/i,
    addressed: /\b(team roles|team seats?|team members? log|multiple (log|members?|users?)|alag login|separate logins?)\b[^.]{0,90}\b(listed|available|login|roles|seats?|members?|hoti hain|hai|hain|is|are|included)\b|\b\d+\s*team members?\b|\bteam login\/seats\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(team seats?|team members? log|team roles|multiple (users?|members?)|separate logins?|own login)\b/i,
    stripDecline: /(?:^|[.!?]\s*)(account mein team|team multiple|team plan|multiple log)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Team login/seats (ek account mein team ke multiple log login kar sakte hain ya nahi) yahan listed nahi hai, is liye main seat count invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'Team logins/seats (whether multiple team members can log in to one account) are not listed here, so I will not invent a seat count — the team will confirm.',
  },
  {
    // Compound1853: per-website agent half ("har website
    // ke liye alag agent banana hoga kya?") — answered via
    // workspaces (each workspace its own knowledge base) or
    // a listed separate-agent line, else declined by name;
    // never dropped beside the team-login half.
    kind: 'per-website-agent',
    ask: /\b(har|each|every|doosri|dusri|second|another|alag|separate|naya|new)\b[^?]{0,48}\b(website|site|brand)\b[^?]{0,56}\b(agent|workspace)\b|\b(agent|workspace)\b[^?]{0,48}\b(har|each|every|per)\b[^?]{0,32}\b(website|site|brand)\b|\bseparate agent\b|\balag agent\b/i,
    addressed: /\b(har workspace ki apni|each workspace has its own|separate agent|alag agent|agent for each website|per-website agent)\b[^.]{0,90}\b(knowledge base|listed|website|workspace|hoti hain|hai|is|created|banana)\b|\bper-website agent\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bseparate agent\b|\bagent\b[^.]{0,60}\b(each|every|per)\s+(website|site|brand)\b|\b(each|har) workspace\b[^.]{0,60}\b(own|apni)\b[^.]{0,40}\bknowledge base\b/i,
    stripDecline: /(?:^|[.!?]\s*)(har website|website alag agent|alag agent banana)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Per-website agent (har website ke liye alag agent) banana hoga ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Whether a per-website agent (a separate agent for each website) is needed is not listed here, so I will not guess — the team will confirm.',
  },
  {
    // Compound1953: packaging disposal dropped beside the
    // assembly quote ("packaging ka kachra bhi saath le
    // jate hain ya mujhe khud dispose karna hoga?" ->
    // assembly only). Packaging/cardboard removal is its
    // own facet: quote a listed take-away/disposal line,
    // else decline it by name. Old-item removal keeps its
    // own facet (packaging is not the old item).
    kind: 'packaging-removal',
    ask: /\b(packaging|cardboard|boxes|dabbe|dabbon)\b[^?]{0,56}\b(le jate|le jayenge|le jana|take away|dispose|disposal|kachra|phenkn\w*|remove|removal|utha\w*)\b|\b(dispose|disposal|kachra|take away)\b[^?]{0,48}\b(packaging|cardboard|boxes)\b|\bpackaging ka kachra\b/i,
    // An echo decline (\"packaging away dispose myself is
    // not in the listed details\") is not addressed — the
    // clean packaging-removal decline replaces it.
    addressed: /\b(packaging|cardboard)\b[^.]{0,90}\b(listed nahi|not listed|takes away|take away|taken away|disposal|removed|removal|le jate)\b/i,
    kbEvidence: /\b(packaging|cardboard)\b[^.]{0,90}\b(take away|takes away|taken away|disposal|dispose|removed|removal)\b|\b(take away|takes away|removal|disposal)\b[^.]{0,60}\b(packaging|cardboard)\b/i,
    stripDecline: /\b(packaging|cardboard)\b[^.]{0,90}\b(listed nahi|not listed|not in the listed)\b/i,
    declineRu: () => 'Packaging/cardboard ka kachra hum saath le jate hain ya aap ko khud dispose karna hoga — packaging removal/disposal yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Whether we take the packaging/cardboard away or you dispose of it yourself — packaging removal/disposal is not listed here, so I cannot promise it.',
  },
  {
    // Compound1953: split bill beside a group deposit
    // shipped the split decline twice + a menu dump, and
    // in paraphrase ("har banda apna bill alag pay") the
    // half dropped entirely. Split bill is its own facet:
    // quote a listed split line, else decline it once by
    // name; the deposit half keeps its own facet.
    kind: 'split-bill',
    ask: /\bbill split\b|\bsplit\b[^?]{0,32}\bbill\b|\bbill\b[^?]{0,32}\bsplit\b|\b(alag alag|alag|separately|separate)\b[^?]{0,32}\b(pay|payment|bill)\b|\b(pay|bill)\b[^?]{0,32}\b(alag|separately|separate)\b|\bapna bill\b/i,
    addressed: /\b(bill split|split the bill|split between|bill can be split|split karna|alag alag pay|pay separately)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|guests|ho sakta|kar sakte|can)\b|\bsplit\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bbill\b[^.]{0,60}\bsplit\b|\bsplit\b[^.]{0,60}\bbill\b|\bpay separately\b/i,
    stripDecline: /\b(bill split|split karna|split the bill|alag pay)\b[^.]{0,90}\b(listed nahi|not listed|wada nahi)\b/i,
    declineRu: () => 'Bill split kar ke alag alag pay kar sakte hain ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Whether the bill can be split so everyone pays separately is not listed here, so I will not guess — the team will confirm.',
  },
  {
    // Compound1953: replacement arrival dropped beside the
    // exchange-postage answer ("naya size kitne din mein
    // milega?" -> postage + shipping dump). Replacement
    // timeframe is its own facet: quote a listed
    // replacement dispatch/arrival window, else decline
    // the timeframe by name. The exchange window (30 days
    // to exchange) never answers when the replacement
    // arrives, and standard delivery days keep their facet.
    kind: 'replacement-arrival',
    ask: /\b(replacement|naya size|new size|badla hua|exchange wala)\b[^?]{0,56}\b(kitne din|kab|milega|milegi|arriv\w*|pohnch\w*|days|how long|how many|timeframe|time lagega)\b|\b(kitne din|kab tak|how many days|how long)\b[^?]{0,48}\b(replacement|naya size|new size|milega|pohnchega|arriv\w*)\b/i,
    // The exchange window in the same sentence (\"replacement
    // free bheja jata hai — exchange delivery ke 30 din ke
    // andar\") is not an arrival timeframe — only a
    // dispatch/arrival window or the clean decline counts.
    addressed: /\b(replacement|naya size)\b[^.]{0,90}\b(listed nahi|not listed|timeframe)\b|\b(replacement|naya size)\b[^.]{0,90}\b(arriv\w*|dispatched|bheja\w*|pohnch\w*)\b[^.]{0,40}\b(within|in|mein)?\s*\d+\s*(business\s+|working\s+)?(days|din)\b/i,
    kbEvidence: /\breplacement\b[^.]{0,90}\b(arriv\w*|dispatched|bheja\w*|pohnch\w*)\b[^.]{0,40}\b(within|in|mein)?\s*\d+\s*(business\s+|working\s+)?(days|din)\b|\breplacement\b[^.]{0,60}\btimeframe\b/i,
    stripDecline: /\b(replacement|naya size)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Replacement/naya size kitne din mein milega, ye timeframe yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'How many days the replacement takes to arrive — that timeframe is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Compound2053: takeaway-by-phone dropped/garbled beside
    // pickup-time + delivery-radius ("takeaway order phone
    // yahan listed nahi" echo). Phone ordering is its own
    // facet: quote a listed takeaway/phone-order line, else
    // decline it by its clean name once. A phone-NUMBER ask
    // keeps the phone facet; this is ordering by phone.
    kind: 'takeaway-phone-order',
    ask: /\b(take[- ]?away|takeout|collection)\b[^?]{0,48}\b(phone|order)\b|\b(phone|order)\b[^?]{0,48}\b(take[- ]?away|takeout)\b|\bphone par order\b|\border by phone\b|\bphone order\b/i,
    addressed: /\b(take[- ]?away|takeout)\b[^.]{0,80}\b(phone par de|phone par order|order by phone|available|listed hai)\b|\bphone par\b[^.]{0,60}\b(take[- ]?away|order)\b[^.]{0,60}\b(listed nahi|not listed|available|listed hai|de sakte)\b|\btakeaway order phone par de sakte hain ya nahi\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(take[- ]?away|takeout|collection)\b[^.]{0,80}\b(phone|order|available)\b|\bphone orders?\b|\border by phone\b/i,
    stripDecline: /(?:^|[.!?]\s*)(takeaway|take[- ]?away) order phone (yahan )?listed nahi\b/i,
    declineRu: () => 'Takeaway order phone par de sakte hain ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether you can place a takeaway order by phone is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Compound2053: pickup ready-time ("pickup mein kitna
    // time lagta hai") was answered as a specific-time
    // availability decline + a generic duration decline.
    // Ready time is its own facet: quote a listed pickup/
    // collection ready window, else decline ready time by
    // name. Return pickup keeps its own facets.
    kind: 'pickup-time',
    ask: /\b(pickup|pick up|collection)\b[^?]{0,48}\b(kitna time|kitni der|kitni dair|how long|ready|time lagta|time lagega|kab ready)\b|\b(kitna time|how long)\b[^?]{0,40}\b(pickup|collection|ready)\b|\bready honay mein kitna\b/i,
    addressed: /\b(pickup|collection) ready\b[^.]{0,80}\b(listed nahi|not listed|minutes?|mint|within)\b|\bready honay mein kitna time\b[^.]{0,80}\b(listed nahi|not listed)\b|\b(pickup|collection)\b[^.]{0,60}\b\d+\s*(minutes?|mins?|mint)\b/i,
    kbEvidence: /\b(pickup|collection)\b[^.]{0,80}\b(ready|within|takes?)\b[^.]{0,40}\b\d+\s*(minutes?|mins?)\b|\bready (for pickup|in|within)\b[^.]{0,40}\b\d+\s*(minutes?|mins?)\b/i,
    stripDecline: /\b(us time par pickup|pickup ho jayega ya nahi)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Pickup ready honay mein kitna time lagta hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'How long pickup takes to be ready is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Compound2053: delivery radius ("home delivery kitni
    // door tak hoti hai") garbled into a price echo beside
    // the listed delivery scope. Radius/area is its own
    // facet: a listed delivery scope (within Berlin) quotes
    // as scope, and an unstated exact radius/distance is
    // declined by name beside it — never a price, never a
    // duplicate shipping charge.
    kind: 'delivery-radius',
    ask: /\b(delivery|deliver)\b[^?]{0,56}\b(kitni door|how far|radius|kin areas?|which areas?|area kya|door tak)\b|\b(kitni door|how far|radius)\b[^?]{0,48}\b(delivery|deliver|home delivery)\b|\bdelivery area\b/i,
    addressed: /\b(delivery radius|radius|kitni door|door tak|delivery area|exact distance)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|within|km|miles?)\b|\bdelivery\b[^.]{0,60}\b\d+\s*(km|miles?|kilometres?|kilometers?)\b/i,
    kbEvidence: /\bdelivery within\b|\bdelivery (radius|area)\b|\bdeliver\w*\b[^.]{0,60}\b(within|radius|km|miles?|areas?)\b|\b\d+\s*(km|miles?)\b[^.]{0,40}\b(delivery|deliver)\b/i,
    stripDecline: /\b(home door tak|delivery radius|kitni door)\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Home delivery kitni door tak hoti hai — exact delivery radius/distance yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'How far home delivery reaches — the exact delivery radius/distance is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain2053: a generic repair-service ask ("agar laptop
    // kharab ho jaye tu repair service aap dete hain kya")
    // misparsed as smash repair (a different vertical's
    // service) with an excess/warranty decline list. Repair
    // service availability is its own facet: quote a listed
    // repair-service line, else decline it by name. A
    // genuine smash-repair ask keeps its own framing (the
    // misparse strip is guarded on no "smash" in the ask).
    kind: 'repair-service',
    // Brain1253: verb-first repair asks ("do you repair
    // cracked laptop screens in store") never matched the
    // service-noun grammar, so a returns/warranty dump
    // shipped and repair dropped. Repairing a named thing
    // (screen/device, in store) is this same facet.
    ask: /\brepair(ing|s)?\b[^?]{0,48}\b(service|karte|kar dein|kar sakte|karwa|milti|milta|available|offer|dete|deti|hoti|hoga|ho jayega|ho jayegi|in store|in-store|on site|on-site)\b|\b(service|facility)\b[^?]{0,32}\brepair\b|\bdo you (offer|provide|do|repair)\b[^?]{0,40}\brepairs?\b|\bcan you repair\b|\brepair kar\w*\b|\brepair\b[^?]{0,56}\b(kitne din|timeframe|how long|days)\b|\b(kharab|broken|breaks?|cracked|damaged)\b[^?]{0,56}\brepair\b|\brepair\b[^?]{0,40}\b(cracked|broken|damaged|screen\w*|laptop|phone|tablet|device)\b/i,
    addressed: /\brepair service\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|offered|included|dete hain|offer)\b|\brepairs? (are|is) (available|offered|included)\b|\bwe (offer|provide|do|repair) repairs?\b|\brepair\w*\b[^.]{0,90}\b(not listed|listed nahi|available in store|repair is available)\b/i,
    kbEvidence: /\brepair service\b[^.]{0,90}\b(available|offered|included|in-house|authorised|authorized)\b|\bwe (offer|provide|do|carry out) repairs?\b|\brepairs? (are|is) (available|offered|included|carried out)\b|\brepair service\b|\bwe (repair|offer repairs?)\b|\brepairs?\b[^.]{0,70}\b(available|take|takes|within|days|timeframe)\b/i,
    stripDecline: /\b(smash repair|repair service)\b[^.]{0,90}\b(listed nahi|not listed|confirm nahi)\b|\bagar\b[^.]{0,40}\bkharab\b[^.]{0,40}\blisted nahi\b/i,
    // Compound2053 smash framing kept; the timeframe half
    // is owned by repair-turnaround below, never doubled
    // inside this decline.
    declineRu: (msg) => (/\bsmash repair\b/i.test(msg)
      ? 'Smash repair service yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.'
      : 'Repair service aap dete hain ya nahi, ye yahan listed nahi hai, is liye main repair service ka wada nahi kar sakta — team confirm kar degi.'),
    declineEn: (msg) => (/\bsmash repair\b/i.test(msg)
      ? 'Smash repair service is not listed here, so I cannot promise it — the team will confirm.'
      : 'Whether a repair service is offered is not listed here, so I cannot promise a repair service — the team will confirm.'),
  },
  {
    // Brain2053: repair turnaround ("kitne din lagte hain"
    // beside the repair-service half) bound a sibling
    // product's duration ("Laptop Stand ki duration listed
    // nahi"). Turnaround is the repair facet's second half:
    // quote a listed repair-timeframe line, else decline
    // the timeframe by name — never a product duration, a
    // delivery-days window or a session length. Guarded in
    // unaddressedFacets to repair context only.
    kind: 'repair-turnaround',
    ask: /\b(turnaround|repair time|repair timeframe)\b|\b(kitne din|kitna time|how many days|how long)\b[^?]{0,36}\b(lagte|lagein|lagega|lagta|repair|take|takes|theek)\b|\brepair\b[^?]{0,48}\b(kitne din|kitna time|how long|how many days|turnaround|timeframe|time lagta|time lagega|din lagein)\b|\b(time lagta|time lagega)\b[^?]{0,36}\brepair\b/i,
    addressed: /\b(repair turnaround|turnaround|repair time|repair timeframe)\b[^.]{0,90}\b(listed nahi|not listed|days|din|working days)\b|\brepairs?\b[^.]{0,70}\b(within|in)\s+\d+\s*(working\s+|business\s+)?(days|din)\b/i,
    kbEvidence: /\b(repair turnaround|turnaround|repairs?)\b[^.]{0,90}\b(within|in|takes?|lagte)\b[^.]{0,32}\b\d+\s*(working\s+|business\s+)?(days|din)\b|\brepair timeframe\b[^.]{0,60}\b\d+\s*(days|din)\b/i,
    stripDecline: /\b(repair turnaround|turnaround)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Repair mein kitne din lagte hain (repair turnaround), ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'How many days a repair takes (repair turnaround) is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain2053: loaner half dropped beside repair service
    // + turnaround ("us doran loaner laptop milta hai
    // kya?"). A loaner/replacement device during repair is
    // its own facet: quote a listed loaner line, else
    // decline it by name.
    kind: 'loaner-device',
    ask: /\bloaner\b|\b(replacement|arzi|temporary|spare)\b[^?]{0,40}\b(laptop|device|phone|machine|unit)\b[^?]{0,40}\b(repair|doran|during|while|milta|milega|dete)\b|\b(repair|doran|during)\b[^?]{0,48}\b(loaner|replacement device|arzi)\b|\b(temporary replacement|udhaar|borrow)\b|\b(us doran|during (the )?repair|repair ke doran)\b[^?]{0,56}\b(milta|milega|replacement|laptop|device|phone)\b/i,
    addressed: /\b(loaner|temporary replacement)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|provided|included|milta)\b|\b(loaner|replacement device) (is|are) (available|provided|included)\b/i,
    kbEvidence: /\b(loaner|temporary replacement)\b[^.]{0,90}\b(available|provided|included|offered)\b|\b(provide|offer|include)\b[^.]{0,48}\bloaner\b/i,
    stripDecline: /\b(loaner|temporary replacement)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Repair ke doran loaner laptop/device (temporary replacement) milta hai ya nahi, ye yahan listed nahi hai, is liye main loaner ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether a loaner laptop/device (temporary replacement) is provided during a repair is not listed here, so I cannot promise a loaner — the team will confirm.',
  },
  {
    // Brain2053: mattress trial nights dropped beside the
    // firmness half ("mattress par trial nights milti hain
    // kya ghar par test karne ke liye" -> firmness echo +
    // services dump). A home/sleep trial is its own facet:
    // quote a listed trial line, else decline trial nights
    // by name. A free-trial (SaaS) ask keeps its own path —
    // trial binds here only with nights/home/sleep/product
    // context.
    kind: 'trial-nights',
    ask: /\btrial nights?\b|\bsleep trial\b|\bhome trial\b|\btrial\b[^?]{0,48}\b(nights?|ghar par|ghar|home|test karne|test|period|sleep|mattress|sofa|bed)\b|\b(ghar par|at home)\b[^?]{0,40}\b(test|try|trial)\b|\bghar par test\b[^?]{0,40}\b(trial|mattress|bed|sofa)\b|\btry (it )?at home\b/i,
    addressed: /\b(trial nights?|sleep trial|home trial|trial period)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|included|nights?|days)\b/i,
    kbEvidence: /\b(trial nights?|sleep trial|home trial)\b|\btrial\b[^.]{0,60}\b\d+\s*(nights?|days)\b|\b\d+\s*-?\s*(night|day)s?\s+trial\b|\btrial period\b/i,
    stripDecline: /\b(trial nights?|sleep trial|home trial)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Mattress par trial nights (ghar par test karne ka trial / home trial) milti hain ya nahi, ye yahan listed nahi hai, is liye main trial ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether trial nights (a home/sleep trial to test it at home) are offered is not listed here, so I cannot promise a trial — the team will confirm.',
  },
  {
    // Brain2053: firmness choice garbled as an echo decline
    // ("firmness soft hard choose yahan listed nahi hai").
    // Soft/medium/hard firmness options are their own
    // facet: quote listed firmness options, else decline
    // the choice by its clean name — the echo shape never
    // counts as addressed (see addressed below).
    kind: 'firmness-choice',
    ask: /\bfirmness\b|\b(soft|hard|firm)\b[^?]{0,40}\b(choose|choice|option|select|sakta|sakti|sakte)\b|\bchoose\b[^?]{0,40}\b(soft|hard|firm|firmness)\b/i,
    addressed: /\bfirmness\b[^.]{0,90}\b(options?|soft\s*\/\s*medium|medium\s*\/\s*firm|available|listed hai|choose kar sakte hain ya nahi|can (you|i) choose)\b|\bfirmness (soft ya hard choose karna|soft|medium|firm)\b[^.]*\b(listed nahi|not listed|available|options? hain|options? are)\b|\b(soft|medium|firm|hard) firmness options?\b/i,
    kbEvidence: /\bfirmness\b[^.]{0,90}\b(soft|medium|firm|hard|options?|choose)\b|\b(soft|medium|firm) firmness\b/i,
    stripDecline: /\bfirmness\b[^.]{0,90}\b(listed nahi|not listed)\b|(?:^|[.!?]\s*)firmness soft hard choose\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Firmness soft ya hard choose karna (firmness options) yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Whether you can choose soft or hard firmness (firmness options) is not listed here, so I will not guess them — the team will confirm.',
  },
  {
    // Brain2053: loyalty points + birthday discount merged
    // into one generic loyal/repeat discount decline — both
    // halves lost their names. Loyalty points are their own
    // facet: quote a listed points line, else decline
    // points by name. A plain loyal/repeat-discount ask
    // (no points) keeps its own handler.
    kind: 'loyalty-points',
    ask: /\bloyalty (points?|program\w*|scheme|card|rewards?)\b|\breward points?\b|\bpoints?\b[^?]{0,40}\b(purchase|order|earn|milte|milta|har|collect|jama)\b|\b(earn|collect|jama)\b[^?]{0,32}\bpoints?\b/i,
    addressed: /\bloyalty (points?|program\w*|scheme|rewards?)\b[^.]{0,90}\b(listed nahi|not listed|listed hain|listed hai|earn|milte|available)\b|\bpoints? (are|is) (earned|available)\b/i,
    kbEvidence: /\bloyalty\b[^.]{0,90}\b(points?|earn|program\w*|scheme)\b|\b(earn|collect)\b[^.]{0,48}\bpoints?\b/i,
    stripDecline: /\bloyalty points?\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    // Brain0253: earn + redeem are the asked halves — both
    // named in the decline, never earn-only.
    declineRu: (msg) => (/\bredeem\b/i.test(msg)
      ? 'Loyalty points kaise earn aur redeem hote hain, ye yahan listed nahi hai, is liye main points earn/redeem honay ka wada nahi kar sakta.'
      : /\bprogram\b/i.test(msg)
        ? 'Loyalty points ka program yahan listed nahi hai, is liye main loyalty points ka wada nahi kar sakta.'
        : 'Har purchase par loyalty points milte hain ya nahi, ye yahan listed nahi hai, is liye main points ka wada nahi kar sakta.'),
    declineEn: (msg) => (/\bredeem\b/i.test(msg)
      ? 'How loyalty points are earned and redeemed is not listed here, so I cannot promise points can be earned or redeemed.'
      : 'Whether loyalty points are earned on each purchase is not listed here, so I cannot promise points.'),
  },
  {
    // Brain2053: birthday discount is its own facet beside
    // loyalty points — quote a listed birthday offer, else
    // decline it by name. A birthday party/group-booking
    // ask (no discount/offer) keeps its own facet.
    kind: 'birthday-discount',
    ask: /\bbirthday\b[^?]{0,48}\b(discount|offer|special|deal|code|voucher|gift)\b|\b(discount|offer|special)\b[^?]{0,40}\bbirthday\b/i,
    addressed: /\bbirthday\b[^.]{0,90}\b(discount|offer)\b[^.]{0,70}\b(listed nahi|not listed|listed hai|available|off|%)\b|\bbirthday (discount|offer)\b[^.]{0,70}\b(listed nahi|not listed|available)\b/i,
    kbEvidence: /\bbirthday\b[^.]{0,90}\b(discount|offer|% off|voucher|code)\b/i,
    stripDecline: /\bbirthday\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Birthday par koi special discount/offer hota hai ya nahi, ye yahan listed nahi hai, is liye main birthday discount ka wada nahi kar sakta.',
    declineEn: () => 'Whether there is a special birthday discount/offer is not listed here, so I cannot promise a birthday discount.',
  },
  {
    // Brain2053: chew-safety half dropped beside cat
    // suitability ("agar dog vest ko chaba le tu kya woh
    // safe hai?" -> cat answer only). Whether chewing the
    // product is safe/toxic is its own facet: quote a
    // listed chew-safe/non-toxic line, else decline safety
    // by name with a vet/team steer — never claim safe. A
    // chew-damage replacement/refund ask (no safety half)
    // keeps its own handler.
    kind: 'chew-safety',
    ask: /\b(chaba\w*|chew\w*|kaat\w*|bite|bitten)\b[^?]{0,56}\b(safe|safety|toxic|nuksan|nuqsan|harm\w*|danger\w*|theek|khatra|phat\w*|durab\w*|mazboot)\b|\b(safe|safety|toxic)\b[^?]{0,48}\b(chaba\w*|chew\w*|kaat\w*)\b|\bchew[- ]?(proof|resistant|safe)\b|\bchaba\b[^?]{0,40}\bphat\w*\b/i,
    addressed: /\b(chaba\w*|chew\w*|chewing|chaat\w*|zehreela)\b[^.]{0,100}\b(safety|toxic|safe honay|listed nahi|not listed|non[- ]?toxic|vet|guarantee|durability|chew-proof)\b|\bchew[- ]?(proof|resistant|safe)\b[^.]{0,70}\b(listed|available|hai|is|fabric|ripstop)\b|\bchew-resistant\b/i,
    kbEvidence: /\b(chew[- ]?(proof|resistant|safe)|non[- ]?toxic|safe if chewed|chewing)\b[^.]{0,90}\b(safe|toxic|material|fabric)\b|\bnon[- ]?toxic\b/i,
    stripDecline: /\b(chaba\w*|chew\w*)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Chew-proof/durability aur dog ke vest chabane (chew karne) par safety/toxicity yahan listed nahi hai, is liye main safe honay ka dawa nahi kar sakta — team ya vet se confirm kar lein.',
    declineEn: () => 'Chew-proof/durability and whether it is safe if a dog chews it (chew safety/toxicity) is not listed here, so I cannot claim it is safe — please confirm with the team or a vet.',
  },
  {
    // Brain2053: pet-species suitability half dropped when
    // the chew-safety handler owned the reply ("vest billi
    // ke liye bhi hai kya, aur dog chaba le tu toxic tu
    // nahi hai?" -> chew only). Whether the named product
    // suits the asked species is its own facet: quote a
    // listed species line, else decline suitability by
    // species name — never claim it suits another species.
    kind: 'pet-suitability',
    ask: /\b(billi|cat|cats|kutte|kutta|dog|dogs|puppy|kitten)\b[^?]{0,56}\b(pehna|pehna sakte|use|chalega|chalegi|suitable|suitability|ke liye|for)\b|\b(pehna|use|suitable)\b[^?]{0,48}\b(billi|cat|kutte|kutta|dog)\b/i,
    addressed: /\b(billi|cat|kutte|kutta|dog)\b[^.]{0,100}\b(suitability|suitable|listed product|ke liye listed|for dogs|for cats)\b|\b(suitable|designed|made) for (dogs|cats)\b/i,
    kbEvidence: /\b(suitable|designed|made) for (dogs|cats|pets)\b|\bfor (dogs|cats) (only|and cats|and dogs)\b/i,
    stripDecline: /\b(billi|cat|kutte|kutta|dog)\b[^.]{0,90}\b(suitability|suitable)\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\b(billi|cat|kitten)\b/i.test(msg)
      ? 'Billi (cat) ke liye is product ki suitability yahan listed nahi hai, is liye main safe honay ka dawa nahi kar sakta — order se pehle team ya vet se confirm kar lein.'
      : 'Dog ke liye is product ki suitability yahan listed nahi hai, is liye main safe honay ka dawa nahi kar sakta — order se pehle team ya vet se confirm kar lein.'),
    declineEn: (msg) => (/\b(billi|cat|kitten)\b/i.test(msg)
      ? 'Suitability for a cat is not listed here, so I cannot claim it is safe for cats — please confirm with the team or a vet before ordering.'
      : 'Suitability for a dog is not listed here, so I cannot claim it is safe for dogs — please confirm with the team or a vet before ordering.'),
  },
  {
    // Brain2153: post-cancel access timing dropped beside
    // the refund half ("cancel karne ke baad widget foran
    // band ho jata hai ya month end tak chalta hai?" ->
    // cancel-anytime + refund decline only). How long the
    // widget/access stays live after cancelling is its own
    // facet: quote a listed post-cancel access period,
    // else decline that half by name — never invent
    // immediate-stop or month-end. Guarded to cancel
    // context in unaddressedFacets.
    kind: 'post-cancel-access',
    ask: /\bcancel\w*\b[^?]{0,64}\b(baad|after)\b[^?]{0,64}\b(widget|access|band|chalta|chalti|active|stop|month end|billing)\b|\b(widget|access)\b[^?]{0,48}\b(foran band|stop immediately|stops immediately|stay active|stays active|month end|end of the month|kab tak)\b|\bcancel\w*\b[^?]{0,64}\b(foran band|month end tak|end of the (month|billing)|stay active|stays active|stop immediately|access kab tak)\b|\bafter cancellation\b|\bpost[- ]cancel/i,
    addressed: /\b(cancel karne ke baad|after cancellation|post[- ]cancel)\b[^.]{0,100}\b(listed nahi|not listed|billing period|month end|immediately|foran|active until|stays active|access timing)\b|\b(widget|access)\b[^.]{0,60}\b(stays active until|remains active until|active until the end)\b/i,
    kbEvidence: /\b(after cancellation|post[- ]cancel\w*|cancel\w*[^.]{0,40}\b(baad|after)\b)\b[^.]{0,100}\b(widget|access|active|billing period|end of)\b|\b(widget|access)\b[^.]{0,60}\b(stays|remains|stay|remain)\b[^.]{0,40}\b(active|until|end of)\b|\baccess continues until\b/i,
    stripDecline: /\b(cancel karne ke baad|after cancellation|post[- ]cancel)\b[^.]{0,100}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Cancel karne ke baad widget foran band hota hai ya billing period ke end tak chalta hai — ye post-cancel access timing yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Whether the widget stops immediately after cancellation or stays active until the end of the billing period — that post-cancel access timing is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain2153: city-compare half dropped beside the
    // delivery estimate ("Sydney aur Perth dono mein same
    // time hai kya?" -> dispatch + estimate, compare never
    // addressed, delivery line duplicated). Whether named
    // cities share a delivery time is its own facet: quote
    // each city's listed line, else decline city-wise
    // times by name — never claim same time unlisted.
    // Guarded to delivery context in unaddressedFacets.
    kind: 'delivery-city-compare',
    ask: /\b(same time|utna hi time|same delivery time|dono mein same|city[- ]?wise|sheher ke hisab|per[- ]city)\b|\b(same|utna hi|barabar)\b[^?]{0,32}\b(time|din|days?)\b[^?]{0,40}\b(sydney|perth|melbourne|brisbane|adelaide|canberra|hobart|darwin|london|dublin)\b/i,
    addressed: /\b(city[- ]?wise|sheher ke hisab se|per[- ]city)\b[^.]{0,90}\b(listed nahi|not listed|alag|different|same)\b|\b(sydney|perth|melbourne|brisbane|adelaide|canberra|hobart|darwin|london|manchester|dublin|auckland)\b[^.]{0,60}\b\d+\s*[-–]\s*\d+\s*(business\s+|working\s+)?(days?|din)\b/i,
    kbEvidence: /\b(delivery|shipping)\b[^.]{0,60}\b(sydney|perth|melbourne|brisbane|adelaide|canberra|hobart|darwin|london|manchester|dublin|auckland)\b[^.]{0,60}\b\d+\s*[-–]\s*\d+\b|\b(sydney|perth|melbourne|brisbane|adelaide|canberra|hobart|darwin)\b[^.]{0,60}\b\d+\s*[-–]\s*\d+\s*(business\s+|working\s+)?(days?|din)\b/i,
    stripDecline: /\b(city[- ]?wise|sheher ke hisab se)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => {
      const cities = cityNames(msg);
      const label = cities.length >= 2
        ? `${cities.slice(0, -1).join(', ')} aur ${cities[cities.length - 1]}`
        : 'In shehron';
      return `${label} ke liye city-wise (sheher ke hisab se) alag delivery time yahan listed nahi hai, is liye main same time honay ka dawa nahi kar sakta — team confirm kar degi.`;
    },
    declineEn: (msg) => {
      const cities = cityNames(msg);
      const label = cities.length >= 2
        ? `for ${cities.slice(0, -1).join(', ')} and ${cities[cities.length - 1]}`
        : 'for these cities';
      return `Separate city-wise delivery times ${label} are not listed here, so I cannot claim the time is the same — the team will confirm.`;
    },
  },
  {
    // Brain2153: home installation misparsed as a charge
    // ("kya aap ghar par installation bhi kar dete hain?"
    // -> "Installation charge listed nahi" + services
    // dump; EN shape -> install-duration/steps garble).
    // Installation-service availability is its own facet:
    // quote a listed installation service, else decline
    // availability by name — no charge assumed either way.
    // A genuine charge-only ask never binds here.
    kind: 'installation-service',
    ask: /\binstallation\b[^?]{0,48}\b(service|ghar|home|kar dete|karte|kar dein|milti|milta|available|offer|included)\b|\b(ghar par|at home|home)\b[^?]{0,40}\binstall\w*\b|\bdo you\b[^?]{0,32}\binstall\b|\binstall\b[^?]{0,40}\b(at home|ghar par|for (me|us|you))\b/i,
    addressed: /\binstallation service\b[^.]{0,90}\b(listed nahi|not listed|available|offered|included|listed hai)\b|\bhome installation\b[^.]{0,90}\b(available|listed|offered|included)\b|\binstallation\b[^.]{0,40}\b(ghar par|at home)\b[^.]{0,60}\b(listed nahi|not listed|available)\b/i,
    kbEvidence: /\b(home )?installation service\b[^.]{0,90}\b(available|offered|included)\b|\bhome installation\b[^.]{0,60}\b(available|offered|included|booked)\b|\bwe (install|offer installation)\b[^.]{0,60}\b(home|ghar)\b/i,
    stripDecline: /\binstallation (charge|fee|cost)\b[^.]{0,70}\b(listed nahi|not listed)\b|\binstallation service\b[^.]{0,90}\b(listed nahi|not listed)\b|\bhow long setup\/installation takes\b|\bexact install steps\b/i,
    declineRu: () => 'Ghar par installation service milti hai ya nahi, ye yahan listed nahi hai, is liye main installation service ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether a home installation service is offered is not listed here, so I cannot promise installation — the team will confirm.',
  },
  {
    // Brain2153: Arabic RTL half not explicit beside the
    // language count ("widget kitni languages support
    // karta hai, aur Arabic RTL bhi hai kya?" -> 26
    // languages + a price garble tail). RTL layout support
    // is its own facet: quote a listed RTL line, else
    // decline it by name; a language-count ask never gains
    // a price half.
    kind: 'language-rtl',
    ask: /\brtl\b|\bright[- ]to[- ]left\b|\b(arabic|urdu)\b[^?]{0,40}\b(layout|rtl|right[- ]to[- ]left)\b/i,
    addressed: /\b(rtl|right[- ]to[- ]left)\b[^.]{0,90}\b(listed nahi|not listed|supported|support|available|layout|listed hai)\b/i,
    kbEvidence: /\b(rtl|right[- ]to[- ]left)\b[^.]{0,80}\b(support\w*|layout|arabic|urdu|available)\b|\b(arabic|urdu)\b[^.]{0,60}\b(rtl|right[- ]to[- ]left)\b/i,
    stripDecline: /\b(arabic |urdu )?(rtl|right[- ]to[- ]left)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => {
      const lang = /\barabic\b/i.test(msg) ? 'Arabic '
        : /\burdu\b/i.test(msg) ? 'Urdu ' : '';
      return `${lang}RTL (right-to-left layout) support yahan listed nahi hai, is liye main RTL ka wada nahi kar sakta — team confirm kar degi.`;
    },
    declineEn: (msg) => {
      const lang = /\barabic\b/i.test(msg) ? 'Arabic '
        : /\burdu\b/i.test(msg) ? 'Urdu ' : '';
      return `${lang}RTL (right-to-left layout) support is not listed here, so I cannot promise RTL — the team will confirm.`;
    },
  },
  {
    // Brain0353: languages answered in ("widget kin
    // languages mein jawab de sakta hai") hijacked by
    // English lead capture, both halves dropped. Which
    // languages are supported is its own facet: quote a
    // listed language count/list, else decline it by name
    // — never invent a count or a list. RTL layout keeps
    // the language-rtl facet above.
    kind: 'languages-supported',
    ask: /\b(kin|kis|which|what|how many|kitni|kitne)\b[^?]{0,32}\blanguages?\b|\blanguages?\b[^?]{0,48}\b(jawab|answer|support\w*|available|mein|in)\b|\blanguage support\b/i,
    addressed: /\b\d+\s*languages?\b|\blanguages?\b[^.]{0,90}\b(listed nahi|not listed|supported|support)\b/i,
    kbEvidence: /\b\d+\s*languages?\b|\blanguages?\b[^.]{0,80}\b(supported|support|include|jawab|answer)\b/i,
    stripDecline: /\blanguages?\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Widget kin languages mein jawab de sakta hai — supported languages ki list/count yahan listed nahi hai, is liye main koi count ya list invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'Which languages the widget can answer in — the supported languages list/count is not listed here, so I will not invent a count or a list — the team will confirm.',
  },
  {
    // Brain2253: industries/sectors worked in dropped
    // beside the team-size garble ("kin industries mein
    // kaam kiya hai" -> nothing). Which industries/sectors
    // the business works in is its own facet: quote a
    // listed industries/clients line, else decline it by
    // name — never a services dump, never a price garble.
    kind: 'industries-served',
    // Brain0953: industry specialization asked by that name
    // ("kis industry mein specialization hai" / "which
    // industry do you specialise in") is this same facet.
    ask: /\b(kin|kis|kis kis|which|what)\b[^?]{0,32}\b(industries|industry|sectors?|fields?)\b|\b(industries|sectors?)\b[^?]{0,48}\b(kaam|work|worked|working|serve|serves|clients?|experience|tajurba)\b|\b(kaam|work|worked|working)\b[^?]{0,40}\b(industries|sectors?)\b|\b(industry|industries|sector)\b[^?]{0,48}\bspeciali[sz]\w*\b|\bspeciali[sz]\w*\b[^?]{0,48}\b(industry|industries|sector)\b/i,
    addressed: /\b(industries|sectors?)\b[^.]{0,90}\b(listed nahi|not listed)\b|\bworks with\b[^.]{0,90}\bclients?\b|\bindustries (served|we serve|include)\b/i,
    kbEvidence: /\bworks with\b[^.]{0,90}\bclients?\b|\b(industries|sectors?)\b[^.]{0,90}\b(retail|healthcare|health care|fintech|finance|hospitality|education|real estate|e-?commerce|manufacturing|technology|legal|construction|logistics)\b|\b(retail|healthcare|fintech|hospitality|education|real estate|manufacturing|logistics)\b[^.]{0,60}\b(clients?|industries|sectors?)\b/i,
    stripDecline: /\b(industries|sectors?)\b[^.]{0,80}\b(listed nahi|not listed)\b|\bkis sector mein kaam\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Kin industries/sectors mein kaam kiya hai, ye yahan listed nahi hai, is liye main kisi industry ka dawa invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'Which industries/sectors we have worked in is not listed here, so I will not invent an industry claim — the team will confirm.',
  },
  {
    // Brain2253: BYO/corkage beside a private-party ask —
    // the corkage decline shipped with a duplicate echo
    // ("apna bottle la sakte hain ya nahi, ye listed nahi")
    // and beside a listed corkage fee the echo contradicted
    // the quote. BYO/corkage is its own facet: quote a
    // listed corkage line, else decline it once by name;
    // the bottle echo is stripped (misparse strip below).
    kind: 'byo-corkage',
    ask: /\bcorkage\b|\bbyo\b|\b(apni|apna|own)\b[^?]{0,32}\b(bottle|wine|alcohol|sharab|drink|drinks)\b|\bbring (your|our) own\b|\b(bottle|wine|alcohol|sharab)\b[^?]{0,40}\b(la sakte|la sakta|bring|allowed|charge|fee)\b/i,
    addressed: /\b(corkage|byo)\b[^.]{0,90}\b(listed nahi|not listed|per bottle|fee|charge|gbp|usd|eur|aud|\$|£|€|allowed|available)\b|\bbringing your own (alcohol|bottle|wine)\b[^.]{0,90}\b(listed nahi|not listed|fee|charge)\b|\bapni (alcohol|bottle|sharab) laana\b[^.]{0,80}\b(listed nahi|not listed|corkage)\b/i,
    kbEvidence: /\bcorkage\b[^.]{0,90}\b(per bottle|fee|charge|gbp|usd|eur|aud|\$|£|€|\d)\b|\bbyo\b[^.]{0,70}\b(allowed|welcome|available)\b|\bbring your own\b[^.]{0,70}\b(allowed|welcome|corkage)\b/i,
    stripDecline: /\b(corkage|byo)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Apni bottle laana (BYO) aur corkage charge kitna hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Bringing your own bottle (BYO) and any corkage charge is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain2253: data storage location dropped beside the
    // GDPR/delete answers in paraphrase ("data kis mulk ke
    // servers par rehta hai" -> delete only). Where data
    // is stored/hosted (country/region/servers) is its own
    // facet: quote a listed storage/hosting line, else
    // decline the location by name — a delete/collect
    // answer never covers it, and a quoted hosting line
    // already in the reply counts as addressed.
    kind: 'data-storage-location',
    ask: /\bdata\b[^?]{0,48}\b(kahan|where|kis (mulk|country|region|sheher)|which (country|region|servers?))\b[^?]{0,48}\b(store|stored|storage|host|hosted|rehta|rakha|servers?)\b|\b(where|kahan)\b[^?]{0,40}\b(data|information)\b[^?]{0,40}\b(stored|store|hosted|kept)\b|\bdata (storage|hosting) (location|region|country)\b|\b(servers?|data)\b[^?]{0,40}\b(kis mulk|which country|kis region)\b/i,
    addressed: /\b(data|storage|stored|hosted|hosting|servers?)\b[^.]{0,100}\b(listed nahi|not listed|listed hai|is listed|stored on|stored in|hosted on|frankfurt|european union|region)\b|\bwhere data is (processed|stored|hosted)\b/i,
    kbEvidence: /\b(data|information)\b[^.]{0,80}\b(stored|hosted|kept)\b[^.]{0,80}\b(in|on|at|region|servers?|frankfurt|europe|eu|uk|us|usa)\b|\bservers? in\b[^.]{0,60}\b(region|frankfurt|europe|eu|uk|us)\b|\bstorage (location|region)\b/i,
    stripDecline: /\b(data|storage)\b[^.]{0,80}\b(store|storage|host)\w*\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Customer data kahan store/host hota hai (kis mulk/region ke servers par) — data storage location yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Where customer data is stored/hosted (which country/region the servers are in) — the data storage location is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain2253: websites-per-plan half vague beside the
    // exact team-members quote, with an irrelevant setup
    // dump trailing ("ek plan mein kitni websites par
    // widget lag sakta hai" -> "Websites/team ki exact
    // limit listed nahi" + team sizes + setup time). How
    // many websites one plan covers is its own facet:
    // quote a listed websites-per-plan line, else decline
    // the websites limit by name; the vague combined
    // sentence and the setup dump are stripped (below)
    // when setup was never asked.
    kind: 'websites-per-plan',
    ask: /\b(kitni|kitne|how many)\b[^?]{0,40}\b(websites?|sites?|domains?)\b|\b(websites?|sites?)\b[^?]{0,48}\b(plan|widget|cover|lag sakta|lag sakti|allowed|limit|per plan)\b|\bwebsites? per plan\b|\bplan\b[^?]{0,40}\b(kitni|how many)\b[^?]{0,32}\b(websites?|sites?)\b/i,
    addressed: /\bwebsites? per plan\b[^.]{0,100}\b(listed nahi|not listed|website|unlimited)\b|\b\d+\s*websites?\b|\bunlimited websites?\b|\bwebsites? (ki|ka) (limit|exact limit)\b[^.]{0,70}\b(listed nahi|not listed)\b|\bkitni websites\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bwebsites? per plan\b|\b(plan|plans)\b[^.]{0,60}\b\d+\s*websites?\b|\b\d+\s*websites?\b[^.]{0,60}\b(plan|included|cover)\b|\bunlimited websites?\b/i,
    stripDecline: /\bwebsites?\/team ki exact limit\b[^.]{0,80}\b(listed nahi|not listed)\b|\bexact websites?\/team limit\b[^.]{0,80}\b(listed nahi|not listed)\b|\bsites cover\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Ek plan mein kitni websites par widget lag sakta hai — websites per plan ki limit yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'How many websites one plan covers — the websites-per-plan limit is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain2253: a plan's team-members limit ("team ke
    // kitne members dashboard use kar sakte hain") bound
    // the company team-size facet and declined beside a
    // listed per-plan count. Plan team members is its own
    // facet: quote the listed per-plan team-members line,
    // else decline it by name — never the company size.
    kind: 'plan-team-members',
    ask: /\b(team ke|team mein|team)\b[^?]{0,40}\b(kitne|kitni|how many)\b[^?]{0,36}\b(members?|log|users?|bande|bandon)\b|\b(kitne|how many)\b[^?]{0,36}\b(team members?|members?|seats?)\b[^?]{0,56}\b(dashboard|plan|account|use|dekh|workspace|add|invite|included)\b|\bteam members?\b[^?]{0,40}\b(plan|dashboard|per plan|included|workspace)\b|\b(workspace|account|plan)\b[^?]{0,48}\b(kitne|how many)\b[^?]{0,32}\b(team members?|members?|seats?|log)\b|\b(kitni|how many)\b[^?]{0,24}\bseats\b|\bseats\b[^?]{0,32}\b(kitni|how many|included|milti|milte)\b|\bseat count\b/i,
    addressed: /\b\d+\s*team members?\b|\bteam members?\b[^.]{0,90}\b(listed nahi|not listed|per plan|plan mein|plan lists)\b/i,
    kbEvidence: /\bteam members?\b[^.]{0,90}\b(plan|free|starter|pro|advanced)\b|\b(free|starter|pro|advanced) plan\b[^.]{0,60}\b\d+\s*team members?\b/i,
    stripDecline: /\bteam\/staff ki tadaad\b[^.]{0,80}\b(listed nahi|not listed)\b|\bteam members?\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Workspace/plan mein team ke kitne members add ho sakte hain — team seats (per-plan team members) ki exact tadaad yahan listed nahi hai, is liye main seat count invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'How many team members can be added to a workspace/plan — the exact team seats (per-plan team members) count is not listed here, so I will not invent a seat count — the team will confirm.',
  },
  {
    // Brain2353: uptime/SLA guarantee garbled as a backup
    // photographer (\"uptime guarantee kitni hai, aur data
    // backup/export\" -> \"Backup photographer ki guarantee
    // listed nahi\", both halves lost). Service uptime/SLA
    // is its own facet: quote a listed uptime line, else
    // decline it by name — never a photographer, never a
    // product warranty. Battery/warranty facets are guarded
    // off this ask in unaddressedFacets.
    kind: 'uptime-sla',
    ask: /\buptime\b|\bsla\b|\b(service|website|site|system|platform)\b[^?]{0,40}\b(down|band ho|offline)\b[^?]{0,40}\b(guarantee|garanti|wada)\b|\bdowntime\b[^?]{0,40}\b(guarantee|garanti|kitna)\b/i,
    // Brain0153: an "SLA credits listed nahi" sentence (or
    // an SLA-credits label on the quote) never addresses an
    // uptime-% ask — addressed needs uptime named with its
    // guarantee/%/clean decline; the credits garble strips
    // below when credits were never asked.
    addressed: /\buptime\b[^.]{0,90}\b(listed nahi|not listed|guarantee|garanti|%|percent)\b|\bsla guarantee\b[^.]{0,80}\b(listed nahi|not listed|%|percent)\b|\b\d{2,3}(\.\d+)?%\s*(uptime|sla)\b/i,
    kbEvidence: /\b(uptime|sla)\b[^.]{0,80}\b(\d{2,3}(\.\d+)?%|guarantee|guaranteed)\b/i,
    stripDecline: /\b(uptime|sla)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Service ki uptime guarantee (SLA) kitni hai, ye yahan listed nahi hai, is liye main uptime ka koi wada invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'The service uptime guarantee (SLA) is not listed here, so I will not invent an uptime promise — the team will confirm.',
  },
  {
    // Brain2353: data backup/export half lost in the same
    // garble (\"mera data backup ya export kar sakta hoon\"
    // -> photographer + battery declines). Workspace data
    // backup/export is its own facet: quote the listed
    // export/backup line (owners can export leads and
    // conversations), decline whichever sub-half (backup
    // guarantee vs export) is unlisted beside the quote —
    // never a battery, never a photographer.
    kind: 'data-backup-export',
    ask: /\b(data|workspace|leads?|conversations?|chat data|csv)\b[^?]{0,56}\b(backup|export)\b|\b(backup|export)\b[^?]{0,56}\b(data|workspace|leads?|conversations?|chat|csv)\b|\bexport (my|mera|apna)\b/i,
    addressed: /\bexport\b[^.]{0,90}\b(leads?|conversations?|data)\b|\bbackups?\b[^.]{0,90}\b(daily|kept for|retention)\b|\bdata backup\/export\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bexport\b[^.]{0,80}\b(leads?|conversations?|data)\b|\bbackups?\b[^.]{0,80}\b(daily|kept for)\b/i,
    stripDecline: /\bdata backup\/export\b[^.]{0,90}\b(listed nahi|not listed)\b|\b(data|workspace)\b[^.]{0,60}\b(backup|export)\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Apna data backup ya export karna — data backup/export yahan listed nahi hai, is liye main is ka wada invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'Backing up or exporting your data — data backup/export is not listed here, so I will not invent a promise — the team will confirm.',
  },
  {
    // Brain0353: deletion timeline dropped beside the
    // export quote ("account delete karne par data kitne
    // din mein permanently delete hota hai" -> export only).
    // How long until permanent deletion is its own facet:
    // quote a listed deletion window, else decline the
    // timeline by name — never invent days.
    kind: 'data-deletion-timeline',
    ask: /\b(delete|deletion)\b[^?]{0,64}\b(kitne din|how many days|how long|permanently|permanent|timeline|kab tak)\b|\b(permanently|permanent)\b[^?]{0,48}\b(delete|deletion|deleted)\b|\bkitne din\b[^?]{0,48}\b(delete|deletion)\b/i,
    addressed: /\b(permanent\w* delete\w*|deletion timeline|delete[^.]{0,40}kitne din)\b[^.]{0,90}\b(listed nahi|not listed)\b|\bpermanently deleted within\b|\bdeletion\b[^.]{0,60}\bwithin \d+\b/i,
    kbEvidence: /\bpermanently deleted within \d+\s*(days?|din)\b|\b(deletion|deleted|delete)\b[^.]{0,80}\bwithin \d+\s*(days?|din)\b|\b\d+\s*(days?|din)\b[^.]{0,60}\b(permanently deleted|deletion)\b/i,
    stripDecline: /\b(permanent\w* delete\w*|deletion timeline)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Account delete karne par data kitne din mein permanently delete hota hai — deletion timeline yahan listed nahi hai, is liye main koi din invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'How many days until data is permanently deleted after account deletion — the deletion timeline is not listed here, so I will not invent a number of days — the team will confirm.',
  },
  {
    // Brain2353: setup duration declined beside the listed
    // \"deploy in under 10 minutes\" chunk in the same reply
    // (onboarding compound). Setup/install time is its own
    // facet: quote the listed setup-time line, strip a
    // contradictory duration decline beside it.
    kind: 'setup-time',
    ask: /\b(setup|install\w*|deploy\w*|onboarding)\b[^?]{0,48}\b(kitna time|kitni der|how long|time lagta|time lagega|duration)\b|\b(kitna time|how long)\b[^?]{0,40}\b(setup|install\w*|deploy\w*)\b/i,
    addressed: /\b(setup|install\w*|deploy\w*)\b[^.]{0,100}\b(under \d+ minutes?|\d+\s*minutes?|listed nahi|not listed|setup time)\b/i,
    kbEvidence: /\bsetup time\b|\bdeploy\w*\b[^.]{0,60}\bunder \d+ minutes?\b|\b(setup|install\w*)\b[^.]{0,80}\b\d+\s*minutes?\b/i,
    stripDecline: /\b(setup|install\w*)\b[^.]{0,80}\b(duration|time)\b[^.]{0,60}\b(listed nahi|not listed)\b|\bsetup support kis mein\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Setup mein kitna time lagta hai, ye setup time yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'How long setup takes — the setup time is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain2353: support hours half beside setup/training —
    // quote listed support hours, else decline them by
    // name; a support response-time sentence never answers
    // the hours half (stripped below when unasked).
    kind: 'support-hours',
    ask: /\bsupport\b[^?]{0,48}\b(hours?|kis time|kab|available|milti|milta|raat|24\/7|timing|schedule)\b|\b(hours?|timing)\b[^?]{0,32}\bsupport\b/i,
    addressed: /\bsupport hours\b[^.]{0,100}\b(listed nahi|not listed here|listed hai|monday|friday|\d\s*(am|pm)|available)\b|\bsupport\b[^.]{0,80}\b(monday to friday|9am|24\/7)\b/i,
    kbEvidence: /\bsupport hours\b|\bsupport team is available\b|\bsupport\b[^.]{0,70}\b(monday|24\/7|9am)\b/i,
    stripDecline: /\bsupport hours\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Support kis time available hoti hai — support hours yahan listed nahi hain, is liye main koi schedule ya 24/7 ka dawa invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'What hours support is available — support hours are not listed here, so I will not invent a schedule or a 24/7 claim — the team will confirm.',
  },
  {
    // Brain2353: human onboarding/team training misrouted
    // to an AI-training-data chunk (\"training bhi milti hai
    // kya\" -> \"Use it for documentation, content migration,
    // AI training data...\"). Training for the owner's team
    // is its own facet: quote a listed onboarding-training
    // line, else decline it by name; the AI-training-data
    // dump is stripped below. Agent/docs training keeps
    // the knowledge-training facet (guarded).
    kind: 'onboarding-training',
    ask: /\btraining\b|\btrain kar\w*\b[^?]{0,32}\b(team|staff|hamari|hamare)\b/i,
    addressed: /\b(onboarding training|training session|team training|training for (the|your|our) team)\b[^.]{0,100}\b(listed nahi|not listed|available|session|free|hour|milti|milegi)\b|\btraining\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bonboarding training\b|\btraining session\b|\btraining for (the|your|our|new) (team|workspace|staff)\b/i,
    stripDecline: /\b(onboarding training|team training|training)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Team ke liye onboarding training milti hai ya nahi, ye training yahan listed nahi hai, is liye main is ka wada invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'Whether onboarding training for your team is offered — that training is not listed here, so I will not invent a promise — the team will confirm.',
  },
  {
    // Brain2353: delivery-address change dropped beside the
    // cancel workflow (\"delivery address change ho sakta
    // hai kya, aur dispatch se pehle cancel\" -> cancel
    // only). Address change after ordering is its own
    // facet: quote a listed address-change line, else
    // decline it by name and route order number + new
    // address to the team — never a size-change misparse.
    kind: 'address-change',
    ask: /\b(delivery )?address\b[^?]{0,40}\b(change|badal|badalna|update|theek)\b|\b(change|badal\w*)\b[^?]{0,40}\b(delivery )?address\b|\bghalat address\b[^?]{0,48}\b(change|theek|badal)\b/i,
    addressed: /\b(delivery )?address\b[^.]{0,100}\b(listed nahi|not listed|accepted|change ho|change kar|before dispatch|dispatch se pehle)\b/i,
    kbEvidence: /\baddress changes?\b[^.]{0,80}\b(accepted|before dispatch|contact)\b|\bchange\b[^.]{0,60}\baddress\b[^.]{0,60}\b(before dispatch|order number)\b/i,
    stripDecline: /\b(delivery )?address\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Order ke baad delivery address change ho sakta hai ya nahi, ye yahan listed nahi hai, is liye main address change ka wada nahi kar sakta — apna order number aur naya address bata dein, team dispatch se pehle check karke confirm kar degi.',
    declineEn: () => 'Whether the delivery address can be changed after ordering is not listed here, so I cannot promise an address change — share your order number and the new address and the team will check before dispatch and confirm.',
  },
  {
    // Brain2353: order cancellation before dispatch is its
    // own facet beside address change — route a cancel
    // request to the team with the order number, quote a
    // listed order-cancellation line when present. A
    // subscription/plan cancel keeps its own path (guarded).
    kind: 'order-cancel',
    ask: /\border\b[^?]{0,40}\bcancel\b|\bcancel\b[^?]{0,48}\b(order|dispatch)\b|\bdispatch se pehle\b[^?]{0,40}\bcancel\b/i,
    addressed: /\bcancel\w*\b[^.]{0,100}\b(order number|team ko|team se|request|listed nahi|not listed|before dispatch|dispatch se pehle)\b/i,
    kbEvidence: /\bcancel\w*\b[^.]{0,80}\b(order|before dispatch|dispatch se pehle)\b/i,
    stripDecline: /\border cancel\w*\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Dispatch se pehle order cancel karne ke liye main cancellation request team ko bhej sakta hoon — apna order number bata dein, jo confirmation par hota hai (masalan #1234), team confirm kar degi.',
    declineEn: () => 'To cancel the order before dispatch, I can pass a cancellation request to the team — what is your order number? It is on your confirmation (for example #1234).',
  },
  {
    // Brain2353: monogram/embroidery dropped beside the
    // alterations decline (single generic decline live).
    // Monogram/embroidery is its own facet: quote a listed
    // monogram line, else decline it by name.
    kind: 'monogram-embroidery',
    ask: /\bmonogram\b|\bembroidery\b|\binitials\b[^?]{0,40}\b(embroider\w*|shirt|kapra|kapron)\b|\bnaam ki embroidery\b/i,
    addressed: /\b(monogram|embroidery)\b[^.]{0,100}\b(listed nahi|not listed|available|eur|gbp|usd|aud|\$|€|£|karwa|ho sakti)\b/i,
    kbEvidence: /\b(monogram|embroidery)\b/i,
    stripDecline: /\b(monogram|embroidery)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Monogram/embroidery karwa sakte hain ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether monogram/embroidery is offered is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain2353: weekend/out-of-hours emergency misparsed
    // as weekend dispatch + a stray booking decline
    // (dentist insurance + weekend emergency). Weekend
    // emergency availability is its own facet: quote a
    // listed weekend-emergency line, else decline it by
    // name — dispatch and booking-method sentences beside
    // it are stripped below when unasked.
    kind: 'weekend-emergency',
    // Brain1253: a dental problem landing on a weekend day
    // ("crown falls out on a Sunday, what should I do") is
    // weekend-emergency availability even with no
    // emergency/appointment noun — it dropped beside a bare
    // crown decline. The problem noun + weekend day binds.
    ask: /\b(weekend|hafta itwaar|saturdays?|sundays?|itwaar|hafta)\b[^?]{0,56}\b(emergenc\w*|appointment|open|khula|aa sakte|mil sakti|milti|available|appointments?)\b|\bemergenc\w*\b[^?]{0,56}\b(weekend|saturdays?|sundays?|itwaar|hafta|out[- ]of[- ]hours)\b|\bout[- ]of[- ]hours\b[^?]{0,48}\b(emergenc\w*|appointment|open)\b|\bopen\b[^?]{0,48}\b(emergenc\w*)\b[^?]{0,32}\b(sundays?|saturdays?|weekend)\b|\b(crown|tooth|teeth|dental|pain|falls out|fell out|broken tooth|chipped)\b[^?]{0,64}\b(sundays?|saturdays?|weekend|itwaar)\b|\b(sundays?|saturdays?|weekend|itwaar)\b[^?]{0,64}\b(crown|tooth|pain|falls out|fell out|broken|emergenc\w*)\b/i,
    addressed: /\b(weekend|out[- ]of[- ]hours)\b[^.]{0,70}\b(appointment|emergency|availability)\b[^.]{0,90}\b(listed nahi|not listed|available|open|saturday|sunday|registered)\b|\b(emergency|weekend) appointments?\b[^.]{0,80}\b(saturday|sunday|weekend|available|listed nahi|not listed)\b|\b(sunday|saturday|weekend)\b[^.]{0,90}\b(emergency|appointment|crown)\b[^.]{0,90}\b(listed nahi|not listed|available)\b/i,
    kbEvidence: /\bweekend emergency\b|\b(emergency|weekend) appointments?\b[^.]{0,70}\b(saturday|sunday|weekend|available)\b|\bappointments?\b[^.]{0,70}\b(saturday|sunday|weekend)\b[^.]{0,50}\b(available|mornings?|open)\b|\bopen\b[^.]{0,60}\b(weekend|saturday|sunday)\b|\b(sunday|saturday|weekend) emergency\b[^.]{0,70}\b(available|appointments?)\b/i,
    stripDecline: /\b(weekend|out[- ]of[- ]hours)\b[^.]{0,110}\b(listed nahi|not listed)\b/i,
    // Brain0553: a plain weekend-appointment question
    // ("weekend par appointment milti hai kya") is weekend
    // availability, never emergency framing — only an
    // emergency ask declines as emergency.
    declineRu: (msg) => (/\bcrown\b/i.test(msg)
      ? 'Sunday/weekend par crown gir jaye to emergency appointment mil sakti hai ya nahi — weekend emergency availability yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'
      : /\bemergenc\w*|out[- ]of[- ]hours\b/i.test(msg)
        ? 'Weekend par emergency appointment mil sakti hai ya nahi — weekend/out-of-hours emergency availability yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'
        : 'Weekend par appointment milti hai ya nahi — weekend appointment availability yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'),
    declineEn: (msg) => (/\bcrown\b/i.test(msg)
      ? 'If a crown falls out on a Sunday, whether a weekend emergency appointment is available — weekend emergency availability is not listed here, so I will not guess it — the team will confirm.'
      : /\bemergenc\w*|out[- ]of[- ]hours\b/i.test(msg)
        ? 'Whether a weekend emergency appointment is available — weekend/out-of-hours emergency availability is not listed here, so I will not guess it — the team will confirm.'
        : 'Whether weekend appointments are available — weekend appointment availability is not listed here, so I will not guess it — the team will confirm.'),
  },
  {
    // Brain2353: minimum engagement garbled as an
    // engagement price (\"minimum engagement kitna hota
    // hai\" -> \"engagement ki price listed nahi\") beside
    // retainer + on-site/remote. Minimum engagement/
    // contract length is its own facet: quote a listed
    // minimum-engagement line, else decline it by name —
    // never a price, never a services dump.
    kind: 'minimum-engagement',
    ask: /\bminimum engagement\b|\bengagement\b[^?]{0,40}\b(kitna|kitne|minimum|mahine|months?|duration|muddat)\b|\bminimum (contract|commitment)\b[^?]{0,40}\b(length|kitna|mahine|months?)?\b|\bkam az kam\b[^?]{0,40}\b(mahine|months?|contract|engagement)\b/i,
    addressed: /\bminimum engagement\b[^.]{0,100}\b(listed nahi|not listed|months?|mahine|is|hai)\b|\bminimum contract\b[^.]{0,80}\b(months?|mahine|listed nahi|not listed)\b/i,
    kbEvidence: /\bminimum engagement\b|\bminimum contract\b[^.]{0,70}\b(months?|mahine)\b|\bengagement\b[^.]{0,60}\b\d+\s*(months?|mahine)\b/i,
    stripDecline: /\bengagement ki price\b[^.]{0,80}\b(listed nahi|not listed)\b|\bminimum engagement\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Minimum engagement kitna hota hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'What the minimum engagement is — that is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain2353: high chair dropped beside the kids-menu
    // decline (gluten-free + kids menu/high chair -> kids
    // menu only). A high chair for a toddler is its own
    // facet: quote a listed high-chair line, else decline
    // it by name beside the dietary/kids answers.
    kind: 'high-chair',
    ask: /\bhigh ?chairs?\b|\bchoti kursi\b|\b(bachay|bacha|toddler|baby)\b[^?]{0,40}\b(kursi|chair|seat)\b/i,
    addressed: /\b(high ?chairs?|choti kursi)\b[^.]{0,100}\b(listed nahi|not listed|available|provided|milta|milti|hai|hain)\b/i,
    kbEvidence: /\bhigh ?chairs?\b/i,
    stripDecline: /\b(high ?chairs?|choti kursi)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Bachay ke liye high chair milta hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether a high chair is available is not listed here, so I cannot promise one — the team will confirm.',
  },
  {
    // Brain0053: API access half beside webhook/CRM/rate
    // limit — listed API access is named as listed, an
    // unlisted API is declined by name, never dropped
    // behind the rate-limit answer.
    kind: 'api-access',
    ask: /\bapi\b/i,
    addressed: /\bapi access\b[^.]{0,90}\b(listed|available|included|listed nahi|not listed|hai|is)\b|\bapi\b[^.]{0,60}\b(listed features|available hai|is available|included hai)\b/i,
    kbEvidence: /\bapi access\b|\bapi\b[^.]{0,60}\b(available|included|access)\b/i,
    stripDecline: /\bapi access\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'API access yahan listed nahi hai, is liye main API ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'API access is not listed here, so I cannot promise an API — the team will confirm.',
  },
  {
    // Brain0053: webhook half dropped beside API/CRM/rate
    // limit. Webhooks are their own facet: quote a listed
    // webhook line, else decline webhooks by name — an API
    // answer never silently covers them.
    kind: 'webhook',
    ask: /\bwebhooks?\b/i,
    addressed: /\bwebhooks?\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|supported|milta|milte|hai|hain|is|are)\b/i,
    // Brain0253: "signed lead webhooks" / "leads can be sent
    // via webhook" is listed webhook substance — declining
    // it beside the API answer was a false decline.
    kbEvidence: /\b(signed|lead) webhooks?\b|\bvia webhook\b|\bwebhooks?\b[^.]{0,90}\b(available|supported|events?|send|sent|receive|included|alerts?)\b|\bwebhooks? (are|is) (available|supported)\b/i,
    stripDecline: /\bwebhooks?\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Webhook milta hai ya nahi, ye yahan listed nahi hai, is liye main webhook ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether webhooks are available is not listed here, so I cannot promise webhooks — the team will confirm.',
  },
  {
    // Brain0053: CRM-connect half dropped beside API/
    // webhook. Connecting a CRM (named or generic) is its
    // own integration facet, quoted from a listed CRM/
    // integration line or declined by name.
    kind: 'crm-integration',
    ask: /\bcrm\b|\b(hubspot|salesforce|pipedrive|zoho|monday\.com|close\.io)\b/i,
    addressed: /\b(crm|hubspot|salesforce|pipedrive|zoho)\b[^.]{0,100}\b(listed nahi|not listed|connect|integration|integrat\w*|available|supported|sync)\b|\bconnect\w*\b[^.]{0,60}\bcrm\b[^.]{0,60}\b(listed|available|supported)\b/i,
    kbEvidence: /\b(crm|hubspot|salesforce|pipedrive|zoho)\b[^.]{0,90}\b(integration|integrat\w*|connect|sync|supported|available)\b|\bintegrat\w*\b[^.]{0,60}\b(crm|hubspot|salesforce)\b/i,
    stripDecline: /\b(crm|hubspot|salesforce|pipedrive|zoho)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => {
      const named = msg.match(/\b(hubspot|salesforce|pipedrive|zoho)\b/i)?.[1];
      const label = named ? `${named[0].toUpperCase()}${named.slice(1).toLowerCase()} (CRM)` : 'CRM';
      return `Native ${label} integration (${label} se direct connect) yahan listed nahi hai, is liye main CRM integration ka wada nahi kar sakta — team confirm kar degi.`;
    },
    declineEn: (msg) => {
      const named = msg.match(/\b(hubspot|salesforce|pipedrive|zoho)\b/i)?.[1];
      const label = named ? `${named[0].toUpperCase()}${named.slice(1).toLowerCase()} (CRM)` : 'a CRM';
      return `A native ${label} integration (connecting ${label} directly) is not listed here, so I cannot promise a CRM integration — the team will confirm.`;
    },
  },
  {
    // Brain0053: API rate limit is a limit facet, never a
    // priced thing ("limit ki price" garble tail). Quote a
    // listed requests-per-minute limit, else decline the
    // rate limit by name with no invented number.
    kind: 'api-rate-limit',
    ask: /\brate limit\b|\brequests? per minute\b|\bapi\b[^?]{0,40}\blimit\b|\blimit\b[^?]{0,32}\b(api|requests?)\b/i,
    addressed: /\b(rate limit|api limit|requests per minute)\b[^.]{0,100}\b(listed nahi|not listed|per minute|\d|hai|is)\b/i,
    kbEvidence: /\brate limit\b[^.]{0,90}\b(\d|per minute|requests?)\b|\b\d+\s*requests? per minute\b/i,
    stripDecline: /\b(rate limit|api limit)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'API rate limit (per minute kitni requests) yahan listed nahi hai, is liye main koi number invent nahi karunga — exact limit team confirm kar degi.',
    declineEn: () => 'The API rate limit (how many requests per minute) is not listed here, so I will not invent a number — the team will confirm the exact limit.',
  },
  {
    // Brain0053: roles/permissions half beside team seats —
    // quoted from a listed roles line or declined by name;
    // a seat-count answer never silently covers roles.
    kind: 'roles-permissions',
    ask: /\broles?\b|\bpermissions?\b|\baccess levels?\b|\b(admin|member|viewer)\b[^?]{0,36}\b(access|role|permission|alag)\b/i,
    addressed: /\b(roles?|permissions?)\b[^.]{0,100}\b(listed nahi|not listed|listed hai|available|milte|milti|hai|hain|admin|member)\b/i,
    kbEvidence: /\b(roles?|permissions?)\b[^.]{0,90}\b(admin|member|viewer|available|included|access)\b/i,
    stripDecline: /\b(roles?|permissions?)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Team mein alag alag roles aur permissions milte hain ya nahi, ye yahan listed nahi hai, is liye main admin/member jaisi roles ka wada nahi kar sakta — team se confirm kar dein.',
    declineEn: () => 'Whether the team gets separate roles and permissions is not listed here, so I cannot promise admin/member roles — please confirm with the team.',
  },
  {
    // Brain0053: student-discount half beside loyalty
    // points — quote a listed student offer, else decline
    // the student discount (and its percent) by name.
    kind: 'student-discount',
    ask: /\bstudent\b[^?]{0,40}\b(discount|offer|price|rate|deal)\b|\b(discount|offer)\b[^?]{0,32}\bstudents?\b/i,
    addressed: /\bstudent\b[^.]{0,90}\b(discount|offer)\b[^.]{0,70}\b(listed nahi|not listed|listed hai|available|off|%)\b|\bstudent discount\b[^.]{0,70}\b(listed nahi|not listed|available|%)\b/i,
    kbEvidence: /\bstudent\b[^.]{0,90}\b(discount|offer|% off|percent)\b/i,
    stripDecline: /\bstudent\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Student discount hai ya nahi aur kitna percent hai, ye yahan listed nahi hai, is liye main student discount ka wada nahi kar sakta.',
    declineEn: () => 'Whether there is a student discount and what percent it is — that is not listed here, so I cannot promise a student discount.',
  },
  {
    // Brain0053: case-study / past-client-results half
    // dropped beside the NDA decline, services dump in its
    // place. Proof of past work is its own facet: quote a
    // listed case-study/results line, else decline it by
    // name — never a services catalogue.
    kind: 'case-studies',
    ask: /\bcase stud\w*\b|\bpast client\b[^?]{0,40}\b(results?|work|examples?)\b|\bclient (results?|examples?|stories|success)\b|\bportfolio\b[^?]{0,40}\b(results?|client|work)\b|\b(previous|past|purane) (clients?|kaam)\b[^?]{0,48}\b(results?|dikha|examples?|saboot|proof)\b/i,
    addressed: /\b(case stud\w*|past client results?|client results?|client examples?)\b[^.]{0,100}\b(listed nahi|not listed|listed hai|available|dikha|show|hai|hain|is|are)\b/i,
    kbEvidence: /\bcase stud\w*\b|\bclient results?\b[^.]{0,80}\b(\d|%|increased|grew|improved)\b/i,
    stripDecline: /\b(case stud\w*|past client results?|client results?)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Koi case study ya past client results dikha sakte hain ya nahi, ye yahan listed nahi hai, is liye main case study ka wada nahi kar sakta — team se maang lein.',
    declineEn: () => 'Whether we can show a case study or past client results is not listed here, so I cannot promise a case study — please ask the team.',
  },
  {
    // Brain0053: FAQ/knowledge import half dropped beside
    // a contacts/data decline when switching from another
    // chatbot. Importing existing FAQs/knowledge is its
    // own facet, quoted or declined by name.
    kind: 'faq-import',
    ask: /\b(faqs?|knowledge|knowledge base|purani maloomat)\b[^?]{0,48}\bimport\b|\bimport\b[^?]{0,48}\b(faqs?|knowledge|data|contacts?)\b|\b(doosre|dusre|another|existing|purane|purana)\b[^?]{0,40}\b(chatbot|bot|tool|system)\b[^?]{0,56}\b(import|data|faqs?|knowledge)\b/i,
    addressed: /\b(faqs?|knowledge)\b[^.]{0,90}\bimport\b[^.]{0,70}\b(listed nahi|not listed|listed hai|available|ho sakta|ho sakte|can be)\b|\bimport\b[^.]{0,60}\b(faqs?|knowledge)\b[^.]{0,70}\b(listed nahi|not listed|available|ho sakta)\b/i,
    kbEvidence: /\bimport\b[^.]{0,90}\b(faqs?|knowledge|csv|documents?)\b|\b(faqs?|knowledge)\b[^.]{0,60}\bimport(ed|s)?\b/i,
    stripDecline: /\b(faqs?|knowledge)\b[^.]{0,90}\bimport\b[^.]{0,60}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Purane FAQs/knowledge import ho sakte hain ya nahi, ye yahan listed nahi hai, is liye main FAQ import ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether your existing FAQs/knowledge can be imported is not listed here, so I cannot promise an FAQ import — the team will confirm.',
  },
  {
    // Brain0053: migration-help half dropped beside the
    // import decline. Help switching/migrating from another
    // tool is its own facet (never a device data-transfer
    // service), quoted or declined by name.
    // Brain0253: migrating old CONVERSATIONS from another
    // chatbot is the same typed facet — a documentation/
    // content-migration chunk never answers it (evidence
    // and addressed both require conversation/chatbot
    // substance, the content chunk strips below).
    kind: 'migration-help',
    ask: /\bmigration\b[^?]{0,40}\b(help|madad|assistance|support|milti|milegi)\b|\b(help|madad|assistance)\b[^?]{0,40}\b(migration|migrate|switch)\b|\b(migrate|switch)\b[^?]{0,48}\b(help|madad|karne mein|karwa)\b|\bswitching\b[^?]{0,40}\b(help|assistance|support)\b|\b(conversations?|chats?)\b[^?]{0,56}\b(migrat\w*|import\w*|transfer|aa sakti|aa sakte|le aa)\b|\b(migrat\w*|import\w*)\b[^?]{0,48}\b(conversations?|chats?)\b|\b(doosre|dusre|another|purane|purana|old)\b[^?]{0,40}\b(chatbot|bot|tool)\b[^?]{0,72}\b(migrat\w*|conversations?)\b/i,
    addressed: /\b(migration|switching|switch)\b[^.]{0,90}\b(help|madad|assistance)\b[^.]{0,70}\b(listed nahi|not listed|listed hai|available|milti|provided|free)\b|\bmigration help\b[^.]{0,70}\b(listed nahi|not listed|available)\b|\b(conversations?|purani conversations?)\b[^.]{0,90}\b(migrat\w*|import\w*)\b[^.]{0,70}\b(listed nahi|not listed|supported|available|ho sakti|can be)\b|\bconversation migration\b[^.]{0,70}\b(listed nahi|not listed|supported|available)\b/i,
    kbEvidence: /\bmigration\b[^.]{0,90}\b(help|assistance|support|assisted|free|included)\b|\b(assisted|free) migration\b|\bswitching\b[^.]{0,60}\b(help|assistance|support)\b|\bconversation migration\b[^.]{0,90}\b(supported|available|import\w*)\b|\bconversations?\b[^.]{0,80}\b(migrat\w*|imported|import)\b[^.]{0,60}\b(supported|available|another|old|previous)\b|\b(migrat\w*|import)\b[^.]{0,60}\bconversations?\b/i,
    stripDecline: /\b(migration|switching)\b[^.]{0,90}\b(help|madad|assistance)\b[^.]{0,60}\b(listed nahi|not listed)\b|\b(conversations?|conversation migration)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => (/\bconversations?\b/i.test(msg)
      ? 'Purani conversations doosre chatbot se migrate/import ho sakti hain ya nahi, ye conversation migration yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.'
      : 'Doosre chatbot/tool se migration mein help milti hai ya nahi, ye yahan listed nahi hai, is liye main migration help ka wada nahi kar sakta — team confirm kar degi.'),
    declineEn: (msg) => (/\bconversations?\b/i.test(msg)
      ? 'Whether your old conversations can be migrated/imported from another chatbot — conversation migration is not listed here, so I cannot promise it — the team will confirm.'
      : 'Whether migration help is available when switching from another chatbot/tool is not listed here, so I cannot promise migration help — the team will confirm.'),
  },
  {
    // Brain0253: click-and-collect / store pickup half
    // dropped beside the return-window quote (the label
    // sentence led, pickup never named). Store pickup is
    // its own facet: quote a listed click-and-collect
    // line, else decline it by name. Return pickup keeps
    // its own facets (guarded below).
    kind: 'store-pickup',
    ask: /\bclick\s*(and|&)\s*collect\b|\bstore pickup\b|\b(pickup|collect|utha\w*)\b[^?]{0,40}\b(store|shop|dukaan)\b|\b(store|shop)\b[^?]{0,40}\b(pickup|collect kar|se le|se utha)\b/i,
    addressed: /\b(click\s*(and|&)\s*collect|store pickup|pickup)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|ho sakta|can)\b/i,
    kbEvidence: /\bclick\s*(and|&)\s*collect\b[^.]{0,90}\b(available|store|orders?)\b|\bstore pickup\b[^.]{0,80}\b(available|offered)\b|\bcollect\b[^.]{0,48}\bfrom (the )?store\b/i,
    stripDecline: /\b(click\s*(and|&)\s*collect|store pickup)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Store se click and collect (store pickup) yahan listed nahi hai, is liye main store pickup ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Click and collect from the store (store pickup) is not listed here, so I cannot promise store pickup — the team will confirm.',
  },
  {
    // Brain0453: logo + brand colours ask ("widget par apna
    // logo aur brand colours laga sakta hoon kya") led with
    // an unasked white-label decline — customisation is its
    // own facet: quote the listed logo/colours line, else
    // decline it by name. White-label (naam hatana) keeps
    // the custom-domain-branding facet above.
    kind: 'widget-branding-customisation',
    ask: /\blogo\b[^?]{0,48}\b(colours?|colors?|brand|widget|laga|customi[sz]e|change)\b|\b(brand colours?|brand colors?|apna logo|own logo|widget colours?|widget colors?)\b/i,
    addressed: /\blogo\b[^.]{0,120}\b(colours?|colors?|brand colour|brand color|customi[sz]e|listed nahi|not listed)\b/i,
    kbEvidence: /\bcustomi[sz]e\b[^.]{0,90}\b(logo|colours?|colors?)\b|\b(logo|colours?|colors?)\b[^.]{0,90}\bcustomi[sz]e\b/i,
    stripDecline: /\b(logo|brand colours?|brand colors?)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Widget par apna logo aur brand colours lagana — widget branding customisation yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Putting your own logo and brand colours on the widget — widget branding customisation is not listed here, so I cannot promise it.',
  },
  {
    // Brain0453: mobile slow/performance half ("mobile par
    // widget site ko slow to nahi karega") misbound to the
    // setup-time line. Widget performance is its own facet:
    // quote a listed lightweight/does-not-slow line, else
    // decline performance by name — setup time never
    // answers it (stripped below).
    kind: 'widget-mobile-performance',
    ask: /\b(mobile|site|website|page|widget)\b[^?]{0,48}\b(slow|performance|speed|heavy|bhari)\b|\b(slow|performance)\b[^?]{0,40}\b(mobile|site|website|widget)\b/i,
    addressed: /\b(mobile performance|mobile par|performance|lightweight|does not slow|slow karega|slow down)\b[^.]{0,90}\b(listed nahi|not listed|lightweight|does not slow)\b|\b(does not slow|lightweight)\b/i,
    kbEvidence: /\b(lightweight|does not slow|doesn't slow|no impact on (page )?(speed|performance)|mobile performance|page speed)\b/i,
    stripDecline: /\b(mobile|performance|slow)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Mobile par widget site ko slow karega ya nahi — widget mobile performance yahan listed nahi hai, is liye main speed ka wada nahi kar sakta.',
    declineEn: () => 'Whether the widget slows the site on mobile — widget mobile performance is not listed here, so I cannot promise anything about speed.',
  },
  {
    // Brain0453: wear duration ("ek dafa mein dog ko kitni
    // dair pehnaya ja sakta hai") misread as cooling
    // duration + a price dump. How long it can be worn is
    // its own facet: quote a listed wear-time line, else
    // decline wear duration by name.
    kind: 'wear-duration',
    ask: /\b(pehnaya|pehna|pehnana|pehne|wear|wearing|worn)\b[^?]{0,48}\b(kitni dair|kitni der|how long|hours?|ghante)\b|\b(kitni dair|kitni der|how long)\b[^?]{0,40}\b(pehnaya|pehna|pehnana|wear|wearing)\b/i,
    addressed: /\b(pehnaya|pehna|wear|wearing|worn)\b[^.]{0,100}\b(listed nahi|not listed|hours?|ghante|up to)\b/i,
    kbEvidence: /\b(wear|wearing|worn)\b[^.]{0,80}\b(hours?|ghante|up to)\b|\bup to \d+\s*hours?\b[^.]{0,60}\b(wear|wearing)\b/i,
    stripDecline: /\b(pehnaya|wear duration|wear)\b[^.]{0,90}\b(listed nahi|not listed)\b|\bthanda rakhta hai\b[^.]*/i,
    declineRu: () => 'Ek dafa mein dog ko kitni dair pehnaya ja sakta hai — wear duration yahan listed nahi hai, is liye main ghanton ka andaza nahi lagaunga.',
    declineEn: () => 'How long a dog can wear it at a time — the wear duration is not listed here, so I will not guess at hours.',
  },
  {
    // Brain0453: refund METHOD ("refund original payment
    // method par aata hai ya store credit milta hai")
    // misbound to refund timing + an order-number workflow.
    // Where the money goes is its own facet: quote a listed
    // original-payment/store-credit line, else decline the
    // method by name. Timing keeps its own path (stripped
    // below when only the method was asked).
    kind: 'refund-method',
    ask: /\brefund\b[^?]{0,64}\b(original payment|store credit|payment method|method|card par|account mein)\b|\b(original payment method|store credit)\b/i,
    addressed: /\b(refund method|original payment|store credit)\b[^.]{0,100}\b(listed nahi|not listed|paid back|method|original payment|store credit)\b/i,
    kbEvidence: /\brefunds?\b[^.]{0,90}\b(original payment|store credit|payment method)\b|\b(original payment method|store credit)\b[^.]{0,70}\b(refund|paid|issued|given)\b/i,
    stripDecline: /\b(refund method|original payment|store credit)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Refund original payment method par aata hai ya store credit milta hai — refund method yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Whether the refund goes to the original payment method or as store credit — the refund method is not listed here, so I will not guess it.',
  },
  {
    // Brain0453: screen protector free with the phone
    // misbound to screen-breakage cover + a generic
    // free-gift decline. The named accessory is its own
    // facet: quote a listed screen-protector line, else
    // decline it specifically by name.
    kind: 'screen-protector',
    ask: /\bscreen protector\b/i,
    // Brain1053: fitting ("screen protector bhi laga dete
    // hain kya") is the same named accessory, not only
    // free-with-phone — a listed fitting/available line
    // quotes, else the fitting half declines by name.
    addressed: /\bscreen protector\b[^.]{0,100}\b(listed nahi|not listed|free|included|comes with|available|fitting|service)\b/i,
    kbEvidence: /\bscreen protector\b[^.]{0,80}\b(free|included|comes with|with every|with each|fitting|available|service|fitted|apply|applied)\b/i,
    stripDecline: /\bscreen protector\b[^.]{0,90}\b(listed nahi|not listed)\b|\bscreen tootne ka cover\b[^.]*|\bdoosri cheez free\b[^.]*|\bjo bachat listed hai\b[^.]*|\boptions ki tafseel\b[^.]*/i,
    declineRu: (msg) => (/\bfree\b/i.test(msg)
      ? 'Phone ke saath screen protector free milta hai ya nahi, ye yahan listed nahi hai, is liye main screen protector free honay ka wada nahi kar sakta.'
      : 'Screen protector laga dena (fitting service) yahan listed nahi hai, is liye main screen protector lagane ka wada nahi kar sakta — team confirm kar degi.'),
    declineEn: (msg) => (/\bfree\b/i.test(msg)
      ? 'Whether a free screen protector comes with the phone is not listed here, so I cannot promise a free screen protector.'
      : 'Screen protector fitting (applying it for you) is not listed here, so I cannot promise screen protector fitting — the team will confirm.'),
  },
  {
    // Brain0453: first-visit documents/insurance card
    // ("pehli visit par koi documents ya insurance card
    // lana hoga") dropped beside the parking decline (and
    // misbound to insurance-claim papers locally). What to
    // bring is its own facet: quote a listed bring line,
    // else decline documents by name.
    kind: 'first-visit-documents',
    ask: /\b(pehli|first|initial)\b[^?]{0,32}\b(visit|appointment)\b[^?]{0,64}\b(documents?|insurance card|id|papers?|lana|bring)\b|\b(documents?|insurance card)\b[^?]{0,48}\b(pehli visit|first visit|lana|bring)\b/i,
    addressed: /\b(first visit|pehli visit|documents?|insurance card)\b[^.]{0,110}\b(listed nahi|not listed|bring|photo id|insurance card)\b/i,
    kbEvidence: /\b(first visit|initial visit)\b[^.]{0,90}\b(bring|documents?|insurance card|photo id)\b|\bbring\b[^.]{0,70}\b(documents?|insurance card|photo id)\b/i,
    stripDecline: /\b(first visit|pehli visit|documents?|insurance card)\b[^.]{0,90}\b(listed nahi|not listed)\b|\binsurance claim ke papers\b[^.]*|\blive stock\b[^.]*/i,
    declineRu: () => 'Pehli visit par koi documents ya insurance card lana hoga ya nahi — first-visit documents yahan listed nahi hain, is liye main andaza nahi lagaunga, team confirm kar degi.',
    declineEn: () => 'Whether to bring documents or an insurance card on the first visit — first-visit documents are not listed here, so I will not guess; the team will confirm.',
  },
  {
    // Brain0453: workshop mode ("workshop on-site hoti hai
    // ya remote bhi ho sakti hai") dropped beside the NDA
    // decline + a service dump, and locally answered as a
    // generic work-mode decline that never names the
    // workshop or quotes its listed line. Workshop mode is
    // its own facet.
    kind: 'workshop-mode',
    ask: /\bworkshops?\b[^?]{0,56}\b(on-site|onsite|remote|online|in[- ]person|hoti|held)\b|\b(on-site|onsite|remote|online)\b[^?]{0,40}\bworkshops?\b/i,
    addressed: /\bworkshops?\b[^.]{0,110}\b(listed nahi|not listed|on-site|onsite|remote|online|held)\b/i,
    kbEvidence: /\bworkshops?\b[^.]{0,90}\b(on-site|onsite|remote|online|in[- ]person|held)\b/i,
    stripDecline: /\bworkshops?\b[^.]{0,90}\b(listed nahi|not listed)\b|\bremote\/onsite (work|delivery) mode\b[^.]*|\blisted services ye hain\b[^.]*|\bkaam shuru karne pehle yahan listed nahi\b[^.]*/i,
    declineRu: () => 'Workshop on-site hoti hai ya remote bhi ho sakti hai — workshop mode yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'Whether the workshop is on-site or can be remote — the workshop mode is not listed here, so I will not guess it.',
  },
  {
    // Brain0453: set menu per head dropped beside the group
    // capacity decline (and garbled as a price echo when
    // listed). Set-menu price is its own facet: quote the
    // listed per-head line, else decline it by name.
    kind: 'set-menu',
    ask: /\bset menu\b/i,
    addressed: /\bset menu\b[^.]{0,100}\b(listed nahi|not listed|per head|per person|gbp|usd|eur|\$|£|€|\d)\b/i,
    kbEvidence: /\bset menu\b[^.]{0,90}\b(per head|per person|gbp|usd|eur|\$|£|€)\b/i,
    stripDecline: /\bset menu\b[^.]{0,90}\b(listed nahi|not listed)\b|\boptions ki tafseel\b[^.]*/i,
    declineRu: () => 'Set menu per head kitne ka padta hai, ye yahan listed nahi hai, is liye main set menu ki price ka andaza nahi lagaunga.',
    declineEn: () => 'What the set menu costs per head is not listed here, so I will not guess the set menu price.',
  },
  {
    // Brain0453: visitor-tracking detail ("visitors kis
    // page se aaye aur kitni dair ruke ye dikhta hai kya")
    // dropped behind a plans dump + a duration garble;
    // consent alone never answers which page / how long.
    // Page-from/to + time-stayed detail is its own facet:
    // quote only a listed dashboard line naming that
    // substance, else decline it by name — no marketing
    // claim is hardcoded here.
    kind: 'visitor-tracking-detail',
    // Brain0653: "visitor tracking mein kya kya dikhata
    // hai" (what does tracking show) dropped behind a
    // generic cover garble — the what-it-shows ask is this
    // same facet: quote listed tracking facts, else
    // decline visitor tracking by name, never invent.
    // Brain1153: "visitor tracking kaise kaam karta hai" /
    // "how does visitor tracking work" beside a features ask
    // is this same facet — facet selection must bind
    // consistently, never vary by phrasing. A decline naming
    // add-to-cart/bought signals is this facet's decline too
    // (stripped when the KB lists those signals, see the
    // signals-unbound check below).
    ask: /\b(visitors?|visitor tracking|tracking)\b[^?]{0,72}\b(kis page|which page|page se|page from|kitni dair ruke|how long (they|visitors?) stayed|time (stayed|on page)|dair ruke)\b|\b(dashboard|visitors?)\b[^?]{0,56}\b(kis page se|which page|kitni dair ruke|how long stayed)\b|\bvisitor tracking\b[^?]{0,56}\b(kya kya|kya|dikha\w*|show\w*|cover|detail|mein kya|kaise kaam|kaise hota|work)\b|\bwhat does\b[^?]{0,40}\bvisitor tracking\b[^?]{0,32}\b(show|cover)\b|\bhow does\b[^?]{0,40}\bvisitor tracking\b[^?]{0,32}\bwork\b/i,
    addressed: /\b(visitor tracking|dashboard)\b[^.]{0,110}\b(page\/time detail|which page|how long they stayed|time on page|entry pages?)\b|\banalytics dashboard\b[^.]*\b(time on page|entry pages?|exit pages?)\b|\badd[- ]to[- ]cart\b[^.]*\b(bought|purchase)\b[^.]*\b(dikhte|dikhta|shows?|dashboard)\b|\bpage\/time detail\b[^.]{0,70}\b(listed nahi|not listed)\b|\bvisitor tracking\b[^.]{0,90}\b(listed nahi|not listed)\b|\bvisitor tracking (shows|mein ye cover hota hai)\b/i,
    kbEvidence: /\b(dashboard|visitor tracking|visitors?)\b[^.]{0,120}\b(which page|page (from|to)|how long they stayed|time on page|entry pages?|exit pages?)\b|\bvisitor tracking shows\b[^.]{0,160}\b(how many|which page|how long|add-to-cart|purchases?)\b/i,
    stripDecline: /\b(visitor tracking|visitors?|dashboard)\b[^.]{0,90}\b(listed nahi|not listed)\b|\b(add[- ]to[- ]cart|bought|purchase)(?:\s*\([^)]*\))?\s+signals?\b[^.]{0,90}\b(listed nahi|not listed)\b|\bdashboard visitors kis\b[^.]*|\bhow long dashboard show page\b[^.]*|\bplans ye hain\b[^.]*/i,
    declineRu: (msg) => (/\b(kis page|which page|kitni dair|how long|page se|page par)\b/i.test(msg)
      ? 'Dashboard mein visitors kis page se aaye, kis page par gaye aur kitni dair ruke — visitor tracking ki ye page/time detail yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
      : 'Visitor tracking mein kya kya dikhata hai, ye yahan listed nahi hai, is liye main visitor tracking ki tafseel invent nahi karunga — team confirm kar degi.'),
    declineEn: (msg) => (/\b(which page|how long|kis page|kitni dair)\b/i.test(msg)
      ? 'Whether the dashboard shows which page visitors came from, which page they went to and how long they stayed — that visitor tracking page/time detail is not listed here, so I cannot promise it.'
      : 'What visitor tracking shows is not listed here, so I will not invent visitor tracking details — the team will confirm.'),
  },
  {
    // Brain0453: international shipping countries dropped
    // behind a product price + free-shipping dump. Which
    // countries is its own facet: quote a listed
    // international-shipping line, else decline countries
    // by name — a domestic free-shipping line never
    // answers it.
    kind: 'international-shipping-countries',
    ask: /\binternational shipping\b|\bshipping\b[^?]{0,40}\b(kin countries|which countries|countries mein|countries me)\b|\b(kin countries|which countries)\b[^?]{0,40}\b(shipping|delivery|deliver)\b/i,
    addressed: /\b(international shipping|countries)\b[^.]{0,120}\b(listed nahi|not listed|available to|united kingdom|norway|switzerland|european union|eu\b)\b/i,
    kbEvidence: /\binternational shipping\b[^.]{0,100}\b(available|to|countries)\b|\bshipping\b[^.]{0,80}\b(available to|to the united kingdom|countries)\b/i,
    stripDecline: /\b(international shipping|countries)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'International shipping kin countries mein hai, ye countries yahan listed nahi hain, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Which countries international shipping covers is not listed here, so I will not guess the countries — the team will confirm.',
  },
  {
    // Brain0453: customs duty who-pays dropped beside the
    // same dump. Customs is its own facet: quote a listed
    // customs line, else decline it by name.
    kind: 'customs-duty',
    ask: /\bcustoms?\b[^?]{0,48}\b(duty|tax|charges?|deni|pay|paid|shamil|included)\b|\b(customs duty|import duty|import tax)\b/i,
    addressed: /\bcustoms?( duty)?\b[^.]{0,110}\b(listed nahi|not listed|paid by|payable|included|shamil|customer)\b/i,
    kbEvidence: /\bcustoms?( duty)?\b[^.]{0,90}\b(paid by|payable by|included|not included|customer|buyer)\b/i,
    stripDecline: /\bcustoms?( duty)?\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Customs duty customer ko deni padti hai ya price mein shamil hai, ye yahan listed nahi hai, is liye main customs duty ka andaza nahi lagaunga.',
    declineEn: () => 'Whether customs duty is paid by the customer or included in the price is not listed here, so I will not guess the customs duty.',
  },
  {
    // Brain0453: multi-dog discount ("3 dogs ke liye vest
    // loon to koi multi-dog discount hai kya") unnamed
    // behind an options dump with garble prices. The
    // multi-dog discount is its own facet: quote a listed
    // multi-dog line, else decline it specifically.
    kind: 'multi-dog-discount',
    ask: /\bmulti[- ]?dog\b|\b(multiple|several|\d+)\s+dogs?\b[^?]{0,48}\b(discount|offer|price)\b|\bdiscount\b[^?]{0,40}\b(multi[- ]?dog|multiple dogs?|\d+ dogs?)\b/i,
    addressed: /\bmulti[- ]?dog\b[^.]{0,110}\b(listed nahi|not listed|discount|%|off)\b/i,
    kbEvidence: /\bmulti[- ]?dog\b[^.]{0,90}\b(discount|%|off|applies)\b|\bdiscount\b[^.]{0,70}\bmulti[- ]?dog\b/i,
    stripDecline: /\bmulti[- ]?dog\b[^.]{0,90}\b(listed nahi|not listed)\b|\blisted options ye hain\b[^.]*|\bdog ke liye is product ki suitability\b[^.]*/i,
    declineRu: () => '3 dogs ke liye multi-dog discount hai ya nahi, ye yahan listed nahi hai, is liye main multi-dog discount ka wada nahi kar sakta.',
    declineEn: () => 'Whether there is a multi-dog discount for multiple dogs is not listed here, so I cannot promise a multi-dog discount.',
  },
  {
    // Brain0453: subscription/repeat-order option declined
    // by name live but trailing a shipping/tracking dump
    // (and an options dump). Subscription is its own
    // facet: quote a listed subscription line, else keep
    // the named decline with no dump beside it.
    kind: 'subscription-option',
    // Brain1253: autoship wording is this same facet.
    ask: /\bsubscription\b|\bautoship\w*\b|\bauto[- ]ship\w*\b|\brepeat order\b[^?]{0,40}\b(auto|har mahine|monthly|option)\b/i,
    // Brain0953: "confirm whether a subscription option
    // exists" beside a shipping dump is not an answer —
    // bare "option" never addresses the half.
    addressed: /\bsubscription\b[^.]{0,110}\b(listed nahi|not listed|auto-ship|available|listed hai)\b/i,
    kbEvidence: /\bsubscription\b[^.]{0,90}\b(available|auto-ship|every month|monthly|repeat)\b/i,
    stripDecline: /\bsubscription\b[^.]{0,110}\b(listed nahi|not listed)\b|\bshipping free hai\b[^.]*|\btracking bhi listed\b[^.]*|\blisted options ye hain\b[^.]*|\bteam se confirm kar dein ke subscription\b[^.]*|\bjo listed hai woh ye hai: australia mein shipping\b[^.]*|\bshipping is free in australia\b[^.]*|\btracking after dispatch is also listed\b[^.]*|\bwhat is listed is: shipping\b[^.]*/i,
    declineRu: () => 'Repeat order ke liye subscription option yahan listed nahi hai, is liye main subscription auto-ship ka wada nahi kar sakta.',
    declineEn: () => 'A subscription option for repeat orders is not listed here, so I cannot promise subscription auto-shipping.',
  },
  {
    // Brain0553: gift receipt dropped beside gift wrap and
    // misbound to a tax invoice + order-number workflow
    // ("gift receipt bhi milti hai kya jisme price na
    // dikhe?" -> garble + GST invoice). A price-hidden gift
    // receipt is its own facet: quote a listed gift-receipt
    // line, else decline it by name — never a tax invoice.
    kind: 'gift-receipt',
    ask: /\bgift receipt\b|\breceipt\b[^?]{0,48}\b(price na|without prices?|no prices?|price nahi|prices? (hidden|na dikhe))\b|\b(tohfe|tohfa|gift)\b[^?]{0,40}\breceipt\b/i,
    addressed: /\bgift receipt\b[^.]{0,110}\b(listed nahi|not listed|without prices?|included|available|on request|price na dikhe)\b/i,
    kbEvidence: /\bgift receipt\b[^.]{0,90}\b(without prices?|included|available|on request|no prices?)\b/i,
    stripDecline: /\bgift receipt\b[^.]{0,110}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Gift receipt jisme price na dikhe, ye yahan listed nahi hai, is liye main gift receipt ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'A gift receipt without prices is not listed here, so I cannot promise a gift receipt — the team will confirm.',
  },
  {
    // Brain0553: pilot dropped beside fixed/hourly pricing
    // ("pehle chhota pilot project se start kar sakte hain
    // kya?" -> price list only). Starting with a small
    // pilot is its own facet: quote a listed pilot line,
    // else decline it by name beside the pricing answer.
    kind: 'pilot-project',
    ask: /\bpilot\b[^?]{0,48}\b(project|programme|program|engagement|start|trial|se start|available|ho sakta|kar sakte)\b|\b(chhota|small|pehle)\b[^?]{0,32}\bpilot\b|\bpilot project\b/i,
    addressed: /\bpilot( project)?\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|before a full|start)\b/i,
    kbEvidence: /\bpilot( project)?\b[^.]{0,90}\b(available|before a full|offered|start)\b/i,
    stripDecline: /\bpilot( project)?\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Pehle chhota pilot project se start kar sakte hain ya nahi — pilot project yahan listed nahi hai, is liye main pilot ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether we can start with a small pilot project — a pilot project is not listed here, so I cannot promise a pilot — the team will confirm.',
  },
  {
    // Brain0553: wheelchair accessibility had no typed
    // facet, so its half rode on the composer beside the
    // kids-menu half. Venue wheelchair/step-free access is
    // its own facet: quote a listed access line, else
    // decline it by name.
    kind: 'wheelchair-accessibility',
    ask: /\bwheelchair\b|\bstep[- ]free\b[^?]{0,40}\b(entry|access|accessible|hai|available)\b/i,
    addressed: /\bwheelchair\b[^.]{0,110}\b(listed nahi|not listed|accessible|accessibility|available|step-free)\b|\bstep[- ]free entry\b/i,
    kbEvidence: /\bwheelchair (accessible|access)\b|\bstep[- ]free entry\b/i,
    stripDecline: /\bwheelchair\b[^.]{0,110}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Wheelchair accessibility (step-free entry) yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Wheelchair accessibility (step-free entry) is not listed here, so I will not guess it — the team will confirm.',
  },
  {
    // Brain0553: voice-message half unnamed behind a
    // generic "sawal handle karega" garble beside the Urdu
    // answer. Whether visitor voice messages/notes are
    // understood is its own facet: quote a listed voice
    // line, else decline voice by name — never invent
    // voice support, never a generic handle sentence. A
    // voice CALL ask keeps its own path (no message/note).
    kind: 'voice-message',
    ask: /\bvoice (messages?|notes?|audio)\b|\b(audio|voice) message\b|\bvisitor\b[^?]{0,40}\bvoice\b/i,
    addressed: /\bvoice (messages?|notes?|audio)\b[^.]{0,110}\b(listed nahi|not listed|understands?|supported|available|samajh)\b|\bunderstands? voice\b/i,
    kbEvidence: /\bvoice (messages?|notes?)\b[^.]{0,90}\b(understands?|supported|available|send)\b|\b(send|understands?)\b[^.]{0,60}\bvoice (messages?|notes?)\b/i,
    stripDecline: /\bvoice (messages?|notes?|audio)\b[^.]{0,110}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Visitor voice message bheje to wo samajh leta hai ya nahi — voice message support yahan listed nahi hai, is liye main voice samajhne ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether visitor voice messages/notes are understood — voice message support is not listed here, so I cannot promise voice understanding — the team will confirm.',
  },
  {
    // Brain0653: lead email notification dropped/garbled
    // beside the CRM half ("Email alerts ke liye istemal
    // hoti hai, aur leads signed webhooks...; har lead par
    // email ka wada yahan listed nahi hai"). An email
    // notification/alert for each new lead is its own
    // facet: quote a listed lead-alert line, else decline
    // email notification by name — never the garble lead-in.
    kind: 'lead-email-notification',
    ask: /\bemail (notification|alerts?)\b|\b(nayi lead|new lead|lead aaye|leads?)\b[^?]{0,56}\bemail\b|\bemail\b[^?]{0,48}\b(nayi lead|new lead|har lead|each lead|every lead)\b/i,
    addressed: /\bemail (notification|alerts?)\b[^.]{0,70}\b(listed nahi|not listed|available|for every|for each|har nayi lead|new lead|milegi|milti hai)\b|\bemail notification for every new lead\b/i,
    kbEvidence: /\bemail (notification|alerts?)\b[^.]{0,90}\b(every|each|new lead|leads?)\b|\b(get|receive|send)\b[^.]{0,48}\bemail (notification|alert)\b[^.]{0,48}\blead\b/i,
    stripDecline: /\bemail (notification|alerts?)\b[^.]{0,90}\b(listed nahi|not listed)\b|\bhar lead par email ka wada\b[^.]*|\bemail alerts ke liye istemal hoti hai\b[^.]*/i,
    declineRu: () => 'Nayi lead aaye to email notification milegi ya nahi — email notification yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether you get an email notification for each new lead — email notification is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0653: bulk discount dropped beside price-match
    // ("10 vest ek saath lun to bulk discount milega kya"
    // -> price-match decline + shipping dump). A quantity/
    // bulk discount is its own facet: quote a listed bulk
    // line, else decline bulk discount by name.
    kind: 'bulk-discount',
    // Brain0853: corporate/bulk PRICING and a shelter
    // wholesale rate are this same facet ("office ke liye
    // corporate/bulk pricing hai kya" -> price dump;
    // "animal shelter ke liye wholesale/bulk discount" ->
    // shelter-rate decline + misbound single price). A
    // shelter/bulk-rate decline counts as addressed when
    // nothing is listed; beside a listed wholesale line it
    // is false and strips for the quote.
    ask: /\b(bulk|quantity|wholesale|volume) discount\b|\bdiscount\b[^?]{0,48}\b(bulk|quantity|zyada quantity|ek saath)\b|\b(zyada|bari) quantity\b[^?]{0,48}\bdiscount\b|\b(corporate|bulk|wholesale|volume)\b[^?]{0,32}\b(pricing|rates?|discount)\b|\b(pricing|rates?)\b[^?]{0,32}\b(corporate|bulk|wholesale|office)\b/i,
    addressed: /\b(bulk|quantity|wholesale|volume) discount\b[^.]{0,100}\b(listed nahi|not listed|available|off|%|milta|milega)\b|\b(bulk|wholesale|corporate)\b[^.]{0,60}\b(rate|pricing)\b[^.]{0,80}\b(listed nahi|not listed|available|listed hai)\b/i,
    kbEvidence: /\b(bulk|quantity|wholesale|volume) discount\b[^.]{0,90}\b(%|off|available|orders? of|or more)\b|\b(corporate|bulk|wholesale)\b[^.]{0,60}\b(pricing|rates?)\b[^.]{0,80}\b(available|offered|orders?)\b/i,
    stripDecline: /\b(bulk|quantity|wholesale|volume) discount\b[^.]{0,90}\b(listed nahi|not listed)\b|\bshelter\b[^.]{0,90}\b(special rate|kam rate)\b[^.]{0,70}\b(listed nahi|not listed|wada nahi)\b|\b(bulk|wholesale|corporate)\b[^.]{0,60}\b(rate|pricing)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Bulk discount (zyada quantity ek saath lene par discount) yahan listed nahi hai, is liye main bulk discount ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'A bulk discount for buying a larger quantity together is not listed here, so I cannot promise a bulk discount — the team will confirm.',
  },
  {
    // Brain0653: same-day delivery garbled as "Parso/aaj
    // tak delivery ka wada..." beside alterations, with a
    // products-as-services dump. Same-day delivery is its
    // own facet: quote a listed same-day line, else
    // decline same-day delivery by name — never a
    // tomorrow/day-after paraphrase the customer never asked.
    kind: 'same-day-delivery',
    ask: /\bsame[- ]day (delivery|dispatch)\b|\b(aaj hi|usi din|same day)\b[^?]{0,32}\b(delivery|deliver|mil jaye|pohanch)\b/i,
    addressed: /\bsame[- ]day delivery\b[^.]{0,100}\b(listed nahi|not listed|available|listed hai)\b/i,
    kbEvidence: /\bsame[- ]day delivery\b[^.]{0,90}\b(available|orders? placed|before|offered)\b/i,
    stripDecline: /\bsame[- ]day delivery\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Same-day delivery ka option yahan listed nahi hai, is liye main same-day delivery ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Same-day delivery is not listed here, so I cannot promise same-day delivery — the team will confirm.',
  },
  {
    // Brain0653: second opinion / free consultation dropped
    // beside payment plan, behind a pet-insurance type
    // garble at a dentist. A second-opinion consultation is
    // its own facet: quote a listed line, else decline it
    // by name.
    kind: 'second-opinion',
    ask: /\bsecond opinion\b|\b(doosri|dusri) (raaye|opinion)\b/i,
    addressed: /\bsecond opinion\b[^.]{0,110}\b(listed nahi|not listed|free consultation|available|listed hai)\b|\bfree consultation for a second opinion\b/i,
    kbEvidence: /\bsecond opinion\b[^.]{0,90}\b(free|available|consultation|offered)\b|\bfree consultation\b[^.]{0,60}\bsecond opinion\b/i,
    stripDecline: /\bsecond opinion\b[^.]{0,110}\b(listed nahi|not listed|is not in the listed)\b|\bfree consultation second opinion is not in the listed\b[^.]*/i,
    declineRu: (msg) => (/\bfree consultation\b/i.test(msg)
      ? 'Second opinion ke liye free consultation milti hai ya nahi — second opinion consultation yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.'
      : 'Second opinion mil sakta hai ya nahi — second opinion yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.'),
    declineEn: (msg) => (/\bfree consultation\b/i.test(msg)
      ? 'Whether a free consultation for a second opinion is offered — a second opinion consultation is not listed here, so I cannot promise it — the team will confirm.'
      : 'Whether a second opinion is offered — a second opinion is not listed here, so I cannot promise it — the team will confirm.'),
  },
  {
    // Brain0653: reserve-in-store garbled as an echo
    // decline ("item store mein reserve yahan listed nahi
    // hai") beside click-and-collect, with a services dump.
    // Reserving/holding an item in store is its own facet
    // (a table reservation keeps its own path): quote a
    // listed reserve line, else decline it by clean name.
    kind: 'reserve-in-store',
    ask: /\breserve\b[^?]{0,56}\b(store|item|in store)\b|\b(store|item)\b[^?]{0,56}\breserve\b|\bhold\b[^?]{0,40}\b(item|in store|store mein)\b/i,
    addressed: /\b(item ko store mein reserve karna|reserving an item in store|reserve karna)\b[^.]{0,80}\b(listed nahi|not listed)\b|\breserve\b[^.]{0,110}\b(available|\d+ hours|in store for)\b|\breserve an item in store\b/i,
    kbEvidence: /\breserve\b[^.]{0,90}\b(store|\d+ hours|available|hold)\b|\bhold\b[^.]{0,60}\bitem\b[^.]{0,40}\bstore\b/i,
    stripDecline: /\breserve\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Item ko store mein reserve karna yahan listed nahi hai, is liye main reserve ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Reserving an item in store is not listed here, so I cannot promise a reserve — the team will confirm.',
  },
  {
    // Brain0753: audit log dropped beside the SSO decline
    // ("team ke actions ka audit log bhi hota hai kya" ->
    // SSO only). An audit log/trail of team actions is
    // its own facet: quote a listed audit-log line, else
    // decline it by name.
    kind: 'audit-log',
    ask: /\baudit (log|trail|logs)\b|\bactivity log\b[^?]{0,40}\b(team|actions?)\b/i,
    addressed: /\baudit (log|trail)\b[^.]{0,100}\b(listed nahi|not listed|available|listed hai|in workspace|settings)\b/i,
    kbEvidence: /\baudit (log|trail)\b[^.]{0,90}\b(available|team actions|workspace|settings|included)\b/i,
    stripDecline: /\baudit (log|trail)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Team ke actions ka audit log hota hai ya nahi — audit log yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether there is an audit log of team actions — an audit log is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0753: SSO/SAML login is its own facet beside
    // the audit-log half — quote a listed SSO line, else
    // decline SSO/SAML login by name, never dropped
    // behind the neighbouring half.
    kind: 'sso-login',
    ask: /\bsso\b|\bsaml\b|\bsingle sign[- ]?on\b/i,
    addressed: /\b(sso|saml|single sign[- ]?on)\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|login is|login ki tafseel)\b/i,
    kbEvidence: /\b(saml sso|sso login|single sign[- ]?on)\b[^.]{0,90}\b(available|included|plan|supported)\b/i,
    stripDecline: /\b(sso|saml)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'SSO/SAML login milta hai ya nahi — SSO/SAML login yahan listed nahi hai, is liye main is feature ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether SSO/SAML login is available — SSO/SAML login is not listed here, so I cannot promise that feature — the team will confirm.',
  },
  {
    // Brain0753: equity/shares instead of fees garbled as
    // an equity price ("Badle equity shares lete ki price
    // yahan listed nahi") beside travel expenses. Paying
    // in equity is its own facet: quote a listed equity
    // line, else decline equity by its clean name; the
    // garble echo never counts as addressed.
    kind: 'equity-fees',
    ask: /\bequity\b|\bshares\b[^?]{0,48}\b(fees?|badle|instead|payment|le lete|accept)\b|\b(fees? ke badle|instead of fees?)\b[^?]{0,40}\b(equity|shares)\b/i,
    addressed: /\b(equity\/shares le lete|equity mein payment|paying in equity|equity\/shares are accepted|accept equity|equity is available|equity\/shares as part of)\b[^.]{0,110}\b(listed nahi|not listed|accept|available|fees)\b|\bwe accept equity\b/i,
    kbEvidence: /\b(equity|shares)\b[^.]{0,90}\b(accept|fees?|part of|instead)\b|\baccept\b[^.]{0,48}\b(equity|shares)\b/i,
    stripDecline: /\bbadle equity shares lete ki price\b[^.]*|\bequity shares instead fees is not in the listed\b[^.]*|\bequity\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Fees ke badle equity/shares le lete hain ya nahi — equity mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether equity/shares are accepted instead of fees — paying in equity is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0753: personalise/name-print dropped or falsely
    // declined beside Afterpay ("cooling vest par pet ka
    // naam print/personalise ho sakta hai kya" -> mat
    // price misbind + stale sale dump). Personalisation
    // is its own facet: quote a listed personalisation
    // line, else decline it by name.
    kind: 'personalisation',
    ask: /\bpersonalis\w*\b|\bpersonaliz\w*\b|\b(naam|name)\b[^?]{0,40}\b(print|likh\w*|embroider\w*)\b|\bprint\b[^?]{0,40}\b(naam|name)\b/i,
    addressed: /\b(personalis\w*|personaliz\w*|naam likhwana|name print\w*)\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|print your)\b/i,
    kbEvidence: /\b(personalisation|personalization|personalis\w*|personaliz\w*)\b[^.]{0,90}\b(available|print|name|offered)\b|\bprint your (pet )?name\b/i,
    stripDecline: /\b(naam likhwana|personalis\w*|personaliz\w*)\b[^.]{0,110}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Pet ka naam print/personalise ho sakta hai ya nahi — personalisation yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether it can be personalised with a printed name — personalisation is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0753: battery/device recycling dropped beside
    // data transfer, answered as battery life + privacy
    // ("purani battery recycle karne ki service hai kya").
    // Recycling is its own facet: quote a listed
    // recycling line, else decline it by name — never
    // battery life, never privacy.
    kind: 'recycling-service',
    ask: /\brecycl\w*\b/i,
    addressed: /\brecycl\w*\b[^.]{0,110}\b(listed nahi|not listed|available|service|listed hai)\b/i,
    kbEvidence: /\brecycl\w*\b[^.]{0,90}\b(service|available|in store|offered|accepted)\b/i,
    stripDecline: /\brecycl\w*\b[^.]{0,90}\b(listed nahi|not listed)\b|\bbattery recycling is not in the listed\b[^.]*/i,
    declineRu: () => 'Purana device/battery recycling ke liye wapas lena — recycling service yahan listed nahi hai, is liye main recycling ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether old devices/batteries are taken back for recycling — recycling is not listed here, so I cannot promise recycling — the team will confirm.',
  },
  {
    // Brain0753: same-day emergency appointment beside a
    // whitening-guarantee half — quote a listed emergency
    // line, else decline the emergency slot by name; a
    // whitening price dump never answers either half.
    // Weekend/out-of-hours emergency keeps its own facet
    // (guarded in unaddressedFacets).
    kind: 'emergency-appointment',
    ask: /\bemergency\b[^?]{0,56}\b(appointment|slot|same[- ]day|mil jayega|available)\b|\bsame[- ]day\b[^?]{0,40}\bemergency\b|\b(dard|pain)\b[^?]{0,48}\bemergency\b/i,
    addressed: /\bemergency\b[^.]{0,140}\b(same[- ]day|listed nahi|not listed|slot|severe tooth pain|contact us)\b/i,
    kbEvidence: /\bemergency\b[^.]{0,110}\b(same[- ]day|slot|contact|severe)\b/i,
    stripDecline: /\bemergency (appointment|slot)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Same-day emergency appointment mil jayega ya nahi — emergency slot yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether a same-day emergency appointment is available — an emergency slot is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0853: self-host/on-premise half dropped beside
    // the data-residency answer ("apne server par
    // self-host/on-premise chala sakte hain kya, aur data
    // EU region mein hi rakha ja sakta hai kya" -> residency
    // only). Self-hosting is its own facet: quote a listed
    // self-host line, else decline it by name.
    kind: 'self-host',
    ask: /\bself[-\s]?host\w*\b|\bon[-\s]?premise\w*\b|\b(apne|own|your own) server\b[^?]{0,48}\b(chala|run|host|install|deploy)\b|\b(run|host|install|deploy)\b[^?]{0,48}\b(own server|apne server|on[-\s]?premise)\b/i,
    addressed: /\b(self[-\s]?host\w*|on[-\s]?premise\w*)\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|supported|offered)\b/i,
    kbEvidence: /\b(self[-\s]?host\w*|on[-\s]?premise\w*)\b[^.]{0,90}\b(available|supported|offered|deployment|plan)\b/i,
    stripDecline: /\b(self[-\s]?host\w*|on[-\s]?premise\w*)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Apne server par self-host/on-premise chalana — self-hosting yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Self-hosting on your own server (on-premise deployment) is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0853: data residency beside self-host — quote a
    // listed residency/region line, else decline residency
    // by name; neither half covers the other.
    kind: 'data-residency',
    ask: /\bdata residency\b|\bresidency\b[^?]{0,48}\b(data|region|country|server)\b|\b(data|region)\b[^?]{0,48}\bresidency\b/i,
    addressed: /\b(data residency|residency)\b[^.]{0,120}\b(listed nahi|not listed|listed hai|available|kept|region|country|servers?)\b/i,
    kbEvidence: /\bdata residency\b[^.]{0,90}\b(kept|region|available|eu|europe)\b|\bdata\b[^.]{0,60}\bkept in the (eu|europe)\b/i,
    stripDecline: /\bdata residency\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Data residency (data kis region/country mein rakha ja sakta hai) yahan listed nahi hai, is liye main koi region ka dawa nahi karunga — team confirm kar degi.',
    declineEn: () => 'Data residency (which region/country data can be kept in) is not listed here, so I will not claim a region — the team will confirm.',
  },
  {
    // Brain0853: white-glove delivery misbound to sofa
    // COLOUR ("white-glove service hai kya matlab sofa
    // kamre tak rakh kar dein" -> "white colour ka wada
    // nahi kar sakta" + price/shipping dump, removal half
    // dropped too). White-glove (room placement) is its
    // own facet: quote a listed white-glove line, else
    // decline it by name — never a colour.
    kind: 'white-glove-delivery',
    ask: /\bwhite[-\s]?glove\b/i,
    addressed: /\bwhite[-\s]?glove\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|service|delivery)\b/i,
    kbEvidence: /\bwhite[-\s]?glove\b[^.]{0,90}\b(available|service|delivery|room|place)\b/i,
    stripDecline: /\bwhite[-\s]?glove\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'White-glove delivery (sofa kamre tak rakh kar dena) yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'White-glove delivery (placing the sofa in your room) is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0853: virtual try-on / size-quiz availability
    // hijacked by the shopping quiz itself ("online
    // virtual try-on ya size quiz hai kya" -> "Quick quiz
    // so I only suggest things that fit...", repair half
    // dropped beside it). Try-on availability is its own
    // facet: quote a listed try-on line, else decline it
    // by name — never start a quiz the customer only
    // asked about.
    kind: 'virtual-try-on',
    ask: /\bvirtual try[-\s]?on\b|\bonline try[-\s]?on\b|\btry[-\s]?on\b[^?]{0,40}\b(online|virtual|size|available|hai kya|is there)\b|\bsize quiz\b/i,
    addressed: /\b(virtual try[-\s]?on|try[-\s]?on|size quiz)\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|online)\b/i,
    kbEvidence: /\b(virtual try[-\s]?on|try[-\s]?on|size quiz)\b[^.]{0,90}\b(available|online|offered)\b/i,
    stripDecline: /\b(virtual try[-\s]?on|try[-\s]?on|size quiz)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Online virtual try-on / size quiz hai ya nahi — virtual try-on yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether a virtual try-on / size quiz is available online — virtual try-on is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0853: open-box/refurbished half dropped beside
    // corporate pricing, a five-product price dump in its
    // place. Open-box/refurbished availability/discount is
    // its own facet: quote a listed open-box line, else
    // decline it by name.
    kind: 'open-box-refurbished',
    ask: /\bopen[-\s]?box\b|\brefurbished\b|\bpre[-\s]?owned\b[^?]{0,40}\b(discount|items?|available|milta|hai kya)\b/i,
    addressed: /\b(open[-\s]?box|refurbished)\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|discount)\b/i,
    kbEvidence: /\b(open[-\s]?box|refurbished)\b[^.]{0,90}\b(available|discount|offered|items?)\b/i,
    stripDecline: /\b(open[-\s]?box|refurbished)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Open-box ya refurbished items par discount milta hai ya nahi — open-box/refurbished yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether open-box or refurbished items get a discount — open-box/refurbished is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0953: plans/monthly-prices half answered with
    // only the Free plan beside the trial garble ("plans
    // aur un ki monthly prices kya hain" -> "Free $0/month"
    // only, paid plans dropped). Plan pricing is its own
    // facet: quote EVERY plan/price record in this tenant's
    // KB verbatim (values are whatever the KB says, never
    // hardcoded), else decline plans/prices by name. A
    // single named plan's price/comparison keeps its path
    // (guarded below: plural plans or pricing-plans shape).
    kind: 'plan-pricing',
    ask: /\bplans\b[^?]{0,56}\b(price|prices|pricing|monthly|per month|cost|kitne|kitni)\b|\b(monthly prices|plan prices|pricing plans|plans and their|plans aur un ki)\b|\b(prices|pricing)\b[^?]{0,40}\bplans\b|\bwhat are your pricing\b/i,
    // Brain1153: the plan LIST shape ("Plans: Free $0/month,
    // Starter $29/month, ..." / chip "Here are the plans:
    // Free $0/month, ...") is the same typed record as
    // "Starter plan $29/month" — addressed/evidence must
    // recognise both, or the list never counts as answered
    // (decline preamble shipped beside it) and the KB list
    // never completes a Free-only reply.
    addressed: /\b\w+ plan\b[^.]{0,40}(?:\$|£|€|usd|gbp|eur)\s?\d[^.]*\b\w+ plan\b[^.]{0,40}(?:\$|£|€|usd|gbp|eur)\s?\d|\b\w+\s+(?:\$|£|€|usd|gbp|eur)\s?\d[\d.,]*\s*\/\s*month\b[^.]*\b\w+\s+(?:\$|£|€|usd|gbp|eur)\s?\d|\b(plans|pricing)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b\w+ plan\b[^.]{0,40}(?:\$|£|€|usd|gbp|eur)\s?\d|\b\w+\s+(?:\$|£|€|usd|gbp|eur)\s?\d[\d.,]*\s*\/\s*month\b[^.]*\b\w+\s+(?:\$|£|€|usd|gbp|eur)\s?\d/i,
    stripDecline: /\b(plans|pricing|plan prices)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Plans aur un ki monthly prices yahan listed nahi hain, is liye main koi price invent nahi karunga — team confirm kar degi.',
    declineEn: () => 'The plans and their monthly prices are not listed here, so I will not invent a price — the team will confirm.',
  },
  {
    // Brain0953: free-trial length garbled beside pricing
    // ("free trial kitne din ka milta hai" -> trial-period/
    // end-date echo, no named answer). SaaS free trial is
    // its own facet: quote a listed trial line, else decline
    // the trial by name. A trial lesson/class/nights ask
    // keeps its own path (guarded below).
    kind: 'free-trial',
    ask: /\bfree trial\b[^?]{0,48}\b(kitne|kitna|din|days?|period|milta|milti|hai|available|long)\b|\b(kitne|how many)\b[^?]{0,32}\b(days?|din)\b[^?]{0,32}\btrial\b|\btrial\b[^?]{0,40}\b(kitne din|how many days|period)\b|\bis there a (free )?trial\b|\bdo you (offer|have) a (free )?trial\b/i,
    // Brain1153: an explicit no-trial record ("there is no
    // trial and no paid trial period") IS the trial answer —
    // addressed/evidence recognise it, so the quote is never
    // replaced by a "trial listed nahi" decline beside it.
    addressed: /\b(free trial|trial)\b[^.]{0,100}\b(listed nahi|not listed|\d+[- ]?(day|din)|din ka|days?|available|listed hai)\b|\bthere is no (free |paid )?trial\b|\bno (free |paid )?trial (period|available)\b|\btrial nahi (milta|hai)\b/i,
    kbEvidence: /\bfree trial\b[^.]{0,90}\b(\d+[- ]?(day|din)|days?|available|offered)\b|\b\d+[- ]day free trial\b/i,
    stripDecline: /\b(free trial|trial period)\b[^.]{0,90}\b(listed nahi|not listed)\b|\bthere is no trial\b[^.]*|\bno (free )?trial period\b[^.]*/i,
    declineRu: () => 'Free trial kitne din ka milta hai — free trial yahan listed nahi hai, is liye main trial ke dinon ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'How many days the free trial lasts — a free trial is not listed here, so I cannot promise trial days — the team will confirm.',
  },
  {
    // Brain0953: catering half dropped beside private
    // dining, a group-booking capacity decline in its place
    // ("ghar ke liye catering service bhi dete hain kya" ->
    // group booking only). Catering is its own facet: quote
    // a listed catering line, else decline it by name.
    kind: 'catering-service',
    // Brain1253: verb form ("do you cater wedding banquets
    // off-site") never matched the noun-only ask, so
    // catering dropped beside the corkage decline.
    ask: /\bcater(ing|ed|s)?\b/i,
    addressed: /\bcater\w*\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|service|offered|off-site|guests)\b/i,
    kbEvidence: /\bcater\w*\b[^.]{0,90}\b(available|service|offered|events?|home|off-site|guests|banquets?)\b/i,
    stripDecline: /\bcater\w*\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Catering service milti hai ya nahi — catering yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether a catering service is offered — catering is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0953: wishlist half dropped beside loyalty
    // points ("wishlist mein item save kar ke baad mein
    // khareed sakte hain kya" -> loyalty only). Wishlist is
    // its own facet: quote a listed wishlist line, else
    // decline it by name.
    kind: 'wishlist',
    ask: /\bwish ?list\b/i,
    addressed: /\bwish ?list\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|save)\b/i,
    kbEvidence: /\bwish ?list\b[^.]{0,90}\b(available|save|later|offered)\b/i,
    stripDecline: /\bwish ?list\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Wishlist mein item save kar ke baad mein khareedna — wishlist yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Saving an item in a wishlist to buy later — a wishlist is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain0953: Zapier named alone live while API/webhooks
    // dropped; the reverse (API/webhook answered, Zapier
    // dropped) is the same class. A named Zapier integration
    // is its own facet: quote a listed Zapier line, else
    // decline Zapier by name — an API/webhook answer never
    // silently covers it, and vice versa.
    kind: 'zapier-integration',
    ask: /\bzapier\b/i,
    addressed: /\bzapier\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|integration|supported)\b/i,
    kbEvidence: /\bzapier\b[^.]{0,90}\b(available|integration|supported|connect)\b/i,
    stripDecline: /\bzapier\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Zapier integration hai ya nahi — Zapier yahan listed nahi hai, is liye main Zapier integration ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Whether there is a Zapier integration — Zapier is not listed here, so I cannot promise a Zapier integration — the team will confirm.',
  },
  {
    // Brain1053: WhatsApp as an agent CHANNEL dropped beside
    // white-label, a setup-time dump substituted ("WhatsApp
    // par bhi agent chal sakta hai kya" -> setup quote). The
    // channel half is its own facet: quote a listed WhatsApp
    // channel line (incl. an honest operator-configured line),
    // else decline WhatsApp by name. A WhatsApp NUMBER /
    // contact ask is the phone facet, never this channel.
    kind: 'whatsapp-channel',
    ask: /\bwhatsapp\b[^?]{0,56}\b(agent|channel|chal\w*|run|running|available|integration|support|par bhi|pe bhi|bhi chal)\b|\b(agent|channel|integration|run|running)\b[^?]{0,56}\bwhatsapp\b|\bwhatsapp (par|pe|channel)\b/i,
    addressed: /\bwhatsapp\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|operator-configured|not self-serve|channel|integration|supported)\b/i,
    kbEvidence: /\bwhatsapp\b[^.]{0,110}\b(available|run|running|channel|agent|supported|integration|operator-configured|not self-serve)\b|\b(agent|channel|run|running|available|supported)\b[^.]{0,80}\bwhatsapp\b/i,
    // An operator-configured/not-self-serve caveat beside a
    // listed WhatsApp-available line is a false decline —
    // the listed line replaces it (falseDecline1353).
    stripDecline: /\bwhatsapp\b[^.]{0,110}\b(listed nahi|not listed|operator-configured|not self-serve)\b/i,
    declineRu: () => 'WhatsApp par bhi agent chalana — WhatsApp channel yahan listed nahi hai, is liye main WhatsApp par agent ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Running the agent on WhatsApp too — a WhatsApp channel is not listed here, so I cannot promise a WhatsApp agent — the team will confirm.',
  },
  {
    // Brain1053: room measurement dropped beside a quoted
    // assembly service ("room measurement ke liye banda
    // bhejte hain kya" -> assembly GBP 49 only). A home/room
    // measurement visit is its own facet: quote a listed
    // measurement line, else decline it by name. Clothing
    // size-by-measurement (chest/waist) keeps its own facet.
    kind: 'room-measurement',
    ask: /\broom measurement\b|\bmeasure (your |the )?room\b|\broom\b[^?]{0,40}\b(measure|measurement|naap)\b|\b(measurement|naap)\b[^?]{0,48}\b(room|kamra|kamre|ghar|banda|visit|bhej\w*)\b|\b(ghar|room|kamre)\b[^?]{0,40}\b(naap|measurement)\b/i,
    addressed: /\b(room measurement|measurement service|room measure)\b[^.]{0,110}\b(listed nahi|not listed|available|listed hai|service|send|bhej)\b|\bmeasurement\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(room measurement|measurement service)\b[^.]{0,110}\b(available|service|send|visit|offered)\b|\bmeasure your room\b/i,
    stripDecline: /\b(room measurement|measurement service)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Room measurement ke liye banda bhejna — room measurement service yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Sending someone for room measurement — a room measurement service is not listed here, so I cannot promise it — the team will confirm.',
  },
  {
    // Brain1253: voice CALLS in a named language dropped
    // beside the refund decline ("handle voice calls in
    // Arabic" -> refund only). Voice/phone-call handling is
    // its own facet, distinct from voice messages/notes:
    // quote a listed voice-call line, else decline voice
    // calls (and the named language) by name.
    kind: 'voice-call',
    ask: /\bvoice calls?\b|\bphone calls?\b[^?]{0,48}\b(handle|answer|take|support|available|in)\b|\b(handle|answer|take)\b[^?]{0,40}\b(voice|phone) calls?\b|\bcalls?\b[^?]{0,40}\b(arabic|urdu|hindi|spanish|french|german)\b/i,
    addressed: /\bvoice calls?\b[^.]{0,110}\b(listed nahi|not listed|available|supported|handle|answer)\b|\bphone calls?\b[^.]{0,90}\b(listed nahi|not listed|available|supported)\b/i,
    kbEvidence: /\bvoice calls?\b[^.]{0,90}\b(available|supported|handle|answer|in arabic|in urdu|in english)\b|\b(handle|answer|take)s?\b[^.]{0,60}\bvoice calls?\b/i,
    stripDecline: /\bvoice calls?\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: (msg) => {
      const lang = /\barabic\b/i.test(msg) ? 'Arabic mein ' : '';
      return `${lang}voice calls handle karna — voice call support yahan listed nahi hai, is liye main voice calls ka wada nahi kar sakta — team confirm kar degi.`;
    },
    declineEn: (msg) => {
      const lang = /\barabic\b/i.test(msg) ? ' in Arabic' : '';
      return `Handling voice calls${lang} — voice call support is not listed here, so I cannot promise voice calls — the team will confirm.`;
    },
  },
  {
    // Brain1253: an AUTOMATIC refund without owner approval
    // was read as a money-back guarantee. Refund automation
    // / approval-free refunds are their own facet: quote a
    // listed automatic-refund line, else decline automatic
    // refunds without approval by name — a generic refund
    // policy/guarantee sentence never covers it.
    kind: 'automatic-refund',
    ask: /\bautomatically\b[^?]{0,48}\brefund\w*\b|\brefund\w*\b[^?]{0,64}\b(automatically|automatic|without (owner |your |team )?approval|no approval)\b|\bauto[- ]?refund\w*\b|\bwithout (owner |your |team )?approval\b[^?]{0,48}\brefund\w*\b/i,
    addressed: /\b(automatic|automatically|auto[- ]?refund\w*)\b[^.]{0,110}\brefund\w*\b[^.]{0,90}\b(listed nahi|not listed|available|approval|processed)\b|\brefund\w*\b[^.]{0,90}\b(automatically|automatic|without (owner )?approval)\b[^.]{0,90}\b(listed nahi|not listed|available|approval)\b/i,
    kbEvidence: /\b(automatic|automatically)\b[^.]{0,80}\brefund\w*\b[^.]{0,80}\b(available|processed|issued|without approval|owner approval)\b|\bauto[- ]?refund\w*\b[^.]{0,80}\b(available|processed|issued)\b/i,
    stripDecline: /\bautomatic\w*\b[^.]{0,90}\brefund\w*\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Customer ko owner approval ke baghair automatically refund karna — automatic refund yahan listed nahi hai, is liye main automatic refund ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Automatically refunding a customer without owner approval — automatic refunds are not listed here, so I cannot promise an automatic refund — the team will confirm.',
  },
  {
    // Brain1253: dress rental dropped beside the student
    // discount decline ("rent formal dresses for weddings"
    // -> student only + price echo). Renting/hiring an item
    // is its own facet: quote a listed rental line, else
    // decline rental by name — never a price echo.
    kind: 'item-rental',
    ask: /\b(rent|rental|hire)\b[^?]{0,56}\b(dress\w*|sofa|car|outfit|gown|suit|equipment|item|furniture|for (a|the|six|two|three|\d+)|instead of buying|wedding|party|weekend|month)\b|\b(dress\w*|sofa|outfit|gown|suit)\b[^?]{0,40}\b(rent|rental|hire)\b|\bdo you (rent|hire)\b|\bcan i (rent|hire)\b|\brental (service|option|available)\b/i,
    addressed: /\b(rent\w*|rental|hire)\b[^.]{0,110}\b(listed nahi|not listed|available|offered|per weekend|per month|per day|from (eur|gbp|usd|aud|\$|£|€))\b/i,
    kbEvidence: /\b(rental|rent|hire)\b[^.]{0,90}\b(available|offered|from (eur|gbp|usd|aud|\$|£|€)|per (weekend|month|day|week))\b|\b(rent|hire) (a|an|our|formal|wedding)\b[^.]{0,80}\b(available|from|per)\b/i,
    stripDecline: /\b(rental|rent\w*)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Item rent/rental par lena yahan listed nahi hai, is liye main rental ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Renting an item (rental) is not listed here, so I cannot promise a rental — the team will confirm.',
  },
  {
    // Brain1253: general anaesthesia answered, the pets
    // half dropped — and the reverse shape (anaesthesia
    // named only inside a generic decline) is the same
    // class. General anaesthesia is its own facet, distinct
    // from sedation-for-anxiety: quote a listed anaesthesia
    // line, else decline it by name.
    kind: 'general-anaesthesia',
    ask: /\b(general )?(anaesthesia|anesthesia)\b/i,
    addressed: /\b(anaesthesia|anesthesia)\b[^.]{0,110}\b(listed nahi|not listed|not in the listed|available|provided|offered)\b/i,
    kbEvidence: /\b(anaesthesia|anesthesia)\b[^.]{0,90}\b(available|provided|offered|in[- ]house|hospital)\b/i,
    stripDecline: /\b(anaesthesia|anesthesia)\b[^.]{0,90}\b(listed nahi|not listed|not in the listed)\b/i,
    declineRu: () => 'General anaesthesia yahan listed nahi hai, is liye main anaesthesia ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'General anaesthesia is not listed here, so I cannot promise anaesthesia — the team will confirm.',
  },
  {
    // Brain1253: "do you also treat pets' teeth" dropped
    // beside the anaesthesia decline. Treating pets /
    // veterinary treatment at a human clinic is its own
    // facet: quote a listed pet-treatment line, else
    // decline treating pets by name — never claim it, never
    // leak a pet template into a human vertical.
    kind: 'pet-treatment',
    ask: /\b(treat|treating|see|accept)\b[^?]{0,40}\b(pets?|dogs?|cats?|animals?)\b|\b(pets?|dogs?|cats?)\b[^?]{0,40}\b(teeth|dental|treatment|treated|clinic|vet)\b|\bveterinary\b[^?]{0,40}\b(treatment|care|clinic|dentist\w*)\b/i,
    addressed: /\b(pets?|veterinary|animals?)\b[^.]{0,110}\b(listed nahi|not listed|not in the listed|treated|treat|available|accepted|welcome)\b/i,
    kbEvidence: /\b(pets?|veterinary|animals?)\b[^.]{0,90}\b(treated|treat|welcome|accepted|available|care)\b/i,
    stripDecline: /\b(pets?|veterinary)\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Pets ka ilaaj (pets ke teeth/treatment) yahan listed nahi hai, is liye main pets ke treatment ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => "Treating pets (including pets' teeth) is not listed here, so I cannot promise pet treatment — the team will confirm.",
  },
  {
    // Brain1253: legal representation duplicated with an
    // echo decline while the tax half dropped. Court/legal
    // representation is its own facet: quote a listed legal
    // line, else decline legal representation once by name.
    kind: 'legal-representation',
    ask: /\blegal representation\b|\bcourt representation\b|\brepresent\w*\b[^?]{0,48}\b(court|legal|tribunal)\b|\blegal\b[^?]{0,40}\b(representation|represent\w*|advice in court)\b/i,
    addressed: /\b(legal representation|court representation)\b[^.]{0,110}\b(listed nahi|not listed|not in the listed|available|provided|offered|solicitors?|lawyers?)\b|\bwhether court representation\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(legal representation|court representation)\b[^.]{0,90}\b(provided|available|offered|solicitors?|lawyers?|partner)\b/i,
    stripDecline: /\b(legal representation|court representation)\b[^.]{0,90}\b(listed nahi|not listed|not in the listed)\b/i,
    declineRu: () => 'Court mein legal representation yahan listed nahi hai, is liye main legal representation ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Legal representation in court is not listed here, so I cannot promise legal representation — the team will confirm.',
  },
  {
    // Brain1253: tax-return audit dropped beside the legal
    // declines. Auditing tax returns is its own facet:
    // quote a listed tax-audit line, else decline a tax
    // audit by name — a generic accountant/audit echo or a
    // return-for-refund sentence never covers it.
    kind: 'tax-audit',
    ask: /\btax\b[^?]{0,48}\b(audit\w*|returns?)\b[^?]{0,32}\b(audit\w*)?\b|\baudit\w*\b[^?]{0,56}\btax\b/i,
    addressed: /\btax\b[^.]{0,90}\baudit\w*\b[^.]{0,90}\b(listed nahi|not listed|available|provided|offered|reports?)\b|\baudit\w*\b[^.]{0,90}\btax (returns?|audit)\b[^.]{0,90}\b(listed nahi|not listed|available|provided|offered)\b/i,
    kbEvidence: /\baudit\w*\b[^.]{0,80}\btax returns?\b|\btax audit\w*\b[^.]{0,80}\b(available|provided|offered|reports?|service)\b/i,
    stripDecline: /\btax\b[^.]{0,90}\baudit\w*\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Company ke tax returns ka audit (tax audit) yahan listed nahi hai, is liye main tax audit ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => "Auditing your company's tax returns (a tax audit) is not listed here, so I cannot promise a tax audit — the team will confirm.",
  },
  {
    // Brain1253: birthday cake dropped beside the table
    // request ("table for eight … birthday cake with a name
    // written on it" -> table only). A birthday/custom cake
    // is its own facet: quote a listed cake line, else
    // decline the birthday cake by name beside the booking.
    kind: 'birthday-cake',
    ask: /\bbirthday cake\b|\bcake\b[^?]{0,56}\b(name written|written on it|custom|personalised|personalized|birthday)\b|\b(make|order|bake)\b[^?]{0,40}\bcake\b/i,
    addressed: /\bbirthday cake\w*\b[^.]{0,110}\b(listed nahi|not listed|available|ordered|order|ahead|can be)\b|\bcake\b[^.]{0,90}\b(name written|listed nahi|not listed|ordered)\b/i,
    kbEvidence: /\bbirthday cakes?\b[^.]{0,90}\b(ordered|available|ahead|can be|name)\b|\bcakes?\b[^.]{0,80}\b(name written|written on|ordered .* ahead)\b/i,
    stripDecline: /\bbirthday cake\w*\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Naam likha hua birthday cake banana yahan listed nahi hai, is liye main birthday cake ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Making a birthday cake with a name written on it is not listed here, so I cannot promise a birthday cake — the team will confirm.',
  },
  {
    // Brain1253: walk-ins dropped beside the crown decline
    // ("accept walk-ins without an appointment" -> crown
    // only). Walk-in acceptance is its own facet: quote a
    // listed walk-in line, else decline walk-ins by name.
    kind: 'walk-in',
    ask: /\bwalk[- ]?ins?\b|\bwithout an appointment\b[^?]{0,48}\b(accept|come|visit|seen|aa sakte)\b|\b(accept|come|visit)\b[^?]{0,48}\bwithout an appointment\b/i,
    addressed: /\bwalk[- ]?ins?\b[^.]{0,110}\b(listed nahi|not listed|accepted|available|welcome|chair is free|without an appointment)\b/i,
    kbEvidence: /\bwalk[- ]?ins?\b[^.]{0,90}\b(accepted|available|welcome|chair is free|without an appointment)\b/i,
    stripDecline: /\bwalk[- ]?ins?\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Baghair appointment walk-in accept karna yahan listed nahi hai, is liye main walk-in ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Accepting walk-ins without an appointment is not listed here, so I cannot promise walk-ins — the team will confirm.',
  },
  {
    // Brain1253: abandoned-cart email follow-up misrouted
    // into demo-booking capture ("visitor abandons a cart
    // at midnight, will BurFlow send an email follow-up"
    // -> demo request noted: midnight). An email follow-up
    // (incl. abandoned-cart) is its own capability facet:
    // quote a listed follow-up line, else decline email
    // follow-up by name — never an email-address decline,
    // never a booking capture.
    kind: 'email-follow-up',
    ask: /\bemail follow[- ]?up\b|\bfollow[- ]?up email\b|\b(abandon\w*|abandoned) cart\b[^?]{0,64}\bemail\b|\bemail\b[^?]{0,64}\b(abandon\w* cart|follow[- ]?up)\b/i,
    addressed: /\bemail follow[- ]?up\b[^.]{0,110}\b(listed nahi|not listed|available|sent|send|automation|automated)\b|\bfollow[- ]?up email\b[^.]{0,90}\b(listed nahi|not listed|available|sent)\b/i,
    kbEvidence: /\bemail follow[- ]?up\b[^.]{0,90}\b(sent|send|available|automation|automated|abandoned cart)\b|\babandoned cart\b[^.]{0,80}\bemail\b[^.]{0,60}\b(sent|available|follow)\b/i,
    stripDecline: /\bemail follow[- ]?up\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Abandoned cart par email follow-up bhejna yahan listed nahi hai, is liye main email follow-up ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Sending an email follow-up (for example after an abandoned cart) is not listed here, so I cannot promise an email follow-up — the team will confirm.',
  },
  {
    // Brain1253: "automatically book a demo call" is a
    // capability question, never the visitor booking a demo
    // now. Automatic booking is its own facet: quote a
    // listed automatic-booking line, else decline automatic
    // demo booking by name — no name/time capture.
    kind: 'automatic-booking',
    ask: /\bautomatically\b[^?]{0,48}\b(book|schedule|arrange)\b|\b(book|schedule)\b[^?]{0,48}\bautomatically\b|\bautomatic booking\b/i,
    addressed: /\bautomatically\b[^.]{0,90}\b(book\w*|demo|appointment|call)\b[^.]{0,90}\b(listed nahi|not listed|available|booked|scheduled)\b|\bautomatic booking\b[^.]{0,90}\b(listed nahi|not listed|available)\b/i,
    kbEvidence: /\bautomatically\b[^.]{0,80}\b(book\w*|schedule\w*)\b[^.]{0,80}\b(demo|appointment|call|available)\b|\bautomatic booking\b[^.]{0,80}\b(available|demo|appointment)\b/i,
    stripDecline: /\bautomatically\b[^.]{0,90}\b(book\w*|demo)\b[^.]{0,80}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Automatically demo call book karna yahan listed nahi hai, is liye main automatic demo booking ka wada nahi kar sakta — team confirm kar degi.',
    declineEn: () => 'Automatically booking a demo call is not listed here, so I cannot promise automatic demo booking — the team will confirm.',
  },
  {
    kind: 'head-office',
    ask: /\b(head office|office address|exact address|address kya|kis sheher|which city)\b/i,
    addressed: /\b(address|office|located|sheher|city)\b/i,
    declineRu: () => 'Company ka office/address yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    declineEn: () => 'The company office/address is not listed here, so I will not guess it.',
  },
];

function facetClauses(message: string): string[] {
  return String(message || '')
    .split(/\s+\b(?:aur|and|also)\b\s+|;|,|\?\s+/i)
    .map((c) => c.replace(/\?+$/, '').trim())
    .filter((c) => c.length >= 3);
}

/**
 * Asked facets (typed records) that the reply never addressed.
 * Compound gate: 2+ clauses, or 2+ facets, or a facet riding
 * with a price/info clause — a lone single-part ask is untouched.
 */
function unaddressedFacets(
  message: string, body: string, kb: string, ru: boolean,
  suppressed: Set<SuppressedFacet> = new Set(),
): Array<{ kind: string; text: string; firstClause: boolean; strip?: RegExp }> {
  const clauses = facetClauses(message);
  const asked: Array<{ facet: FacetRecord; clauseIdx: number }> = [];
  for (const facet of FACETS) {
    let idx = clauses.findIndex((c) => facet.ask.test(c));
    // Compound1453: the damage noun and the cover noun can
    // sit in different clauses ("billi scratch kare tu fabric
    // kharab hoga kya, aur warranty mein ye cover hai kya?")
    // — warranty scope binds across the compound, anchored
    // at the warranty/cover clause.
    if (idx < 0 && facet.kind === 'warranty-scope'
      && /\b(scratch|accidental|water damage|liquid damage|screen|theft|chori)\b/i.test(message)
      && /\b(warranty|guarantee|garanti|cover|covered)\b/i.test(message)) {
      idx = Math.max(0, clauses.findIndex((c) =>
        /\b(warranty|guarantee|garanti|cover|covered)\b/i.test(c)));
    }
    // Compound1653: the pickup noun and the charge noun can
    // sit in different clauses ("return pickup aap karenge
    // kya, aur us ka charge kitna hoga?") — the pickup
    // charge binds across the compound, anchored at the
    // charge clause.
    // Brain0253: "click and collect" splits across the
    // clause splitter's "and" — bind across the compound,
    // anchored at the click/store clause.
    if (idx < 0 && facet.kind === 'store-pickup'
      && /\bclick\s*(and|&)\s*collect\b|\bstore pickup\b/i.test(message)) {
      idx = Math.max(0, clauses.findIndex((c) =>
        /\b(click|collect|store|pickup)\b/i.test(c)));
    }
    if (idx < 0 && facet.kind === 'pickup-charge'
      && /\breturn pickup\b|\bpickup\b[^?]{0,36}\b(return|wapas)\b/i.test(message)
      && /\b(charge|charges|fee|cost|kitna|kitni|how much)\b/i.test(message)) {
      idx = Math.max(0, clauses.findIndex((c) =>
        /\b(charge|charges|fee|cost|kitna|kitni|how much)\b/i.test(c)));
    }
    // Compound1753: the alterations noun and the charge
    // noun can sit in different clauses ("alterations ya
    // tailoring karte hain, aur us ka charge kitna hota
    // hai?") — the alteration charge binds across the
    // compound, anchored at the charge clause.
    if (idx < 0 && facet.kind === 'alteration-charge'
      && /\balterations?\b|\bhemming\b|\btailoring\b|\bsilai\b/i.test(message)
      && /\b(charge|charges|fee|fees|cost|price|kitna|kitni|how much)\b/i.test(message)) {
      idx = Math.max(0, clauses.findIndex((c) =>
        /\b(charge|charges|fee|fees|cost|price|kitna|kitni|how much)\b/i.test(c)));
    }
    // Brain1153: "plans aur pricing" splits across the
    // clause splitter's "aur/and" ("BurFlow ke plans" |
    // "pricing kya hai" | "free trial milta hai kya") — the
    // plan-pricing facet binds across the compound when
    // plans + pricing words sit in different clauses,
    // anchored at the pricing clause. Facet selection must
    // not depend on clause order/phrasing.
    if (idx < 0 && facet.kind === 'plan-pricing'
      && /\bplans\b/i.test(message)
      && /\b(pricing|prices|monthly|per month)\b/i.test(message)) {
      idx = Math.max(0, clauses.findIndex((c) =>
        /\b(pricing|prices|monthly|per month)\b/i.test(c)));
    }
    // Brain2153: the cancel noun and the widget/access
    // timing can sit in different clauses ("if I cancel …
    // refund, and does the widget stop immediately or stay
    // active until the end of the month?") — post-cancel
    // access binds across the compound, anchored at the
    // widget/access clause.
    if (idx < 0 && facet.kind === 'post-cancel-access'
      && /\bcancel\w*\b/i.test(message)
      && /\b(widget|access)\b[^?]{0,64}\b(stop|active|band|chalta|month end|end of the month|immediately|foran)\b/i.test(message)) {
      idx = Math.max(0, clauses.findIndex((c) =>
        /\b(widget|access)\b/i.test(c)));
    }
    if (idx < 0) continue;
    // Brain2153 guards: post-cancel access binds only with
    // a cancel ask; a city compare binds only with delivery
    // context (a restaurant same-time ask keeps its path);
    // widget/snippet installation (SaaS setup) is never a
    // home installation service.
    if (facet.kind === 'post-cancel-access'
      && !/\bcancel\w*\b/i.test(message)) continue;
    if (facet.kind === 'delivery-city-compare'
      && !/\b(delivery|shipping|dispatch|din|days?)\b/i.test(message)) continue;
    if (facet.kind === 'installation-service'
      && /\b(widget|snippet|code|script)\b/i.test(message)
      && !/\b(ghar|home)\b/i.test(message)) continue;
    // Brain2253 guards: a plan/dashboard team-members ask
    // is the per-plan limit, never the company team size;
    // a websites-per-plan ask needs plan/widget context (a
    // bare "kitni websites hain" about a portfolio keeps
    // its path); industries needs work/client context.
    if (facet.kind === 'team-size'
      && /\b(plan|dashboard|widget|account)\b/i.test(message)
      && /\b(team members?|members? dashboard|dashboard use)\b/i.test(message)) continue;
    if (facet.kind === 'websites-per-plan'
      && !/\b(plan|widget|dashboard|account|subscription)\b/i.test(message)) continue;
    if (facet.kind === 'plan-team-members'
      && !/\b(plan|dashboard|widget|account|subscription|workspace|seats?|add|invite)\b/i.test(message)) continue;
    if (facet.kind === 'plan-team-members'
      && /\b(private dining|dining|restaurant|table|guests?|baith\w*)\b/i.test(message)
      && !/\b(workspace|plan|dashboard|account|team members?)\b/i.test(message)) continue;
    if (facet.kind === 'industries-served'
      && !/\b(kaam|work|worked|working|serve|serves|clients?|experience|tajurba|team|company|aap)\b/i.test(message)) continue;
    // Brain2353 guards: data backup is never a battery, an
    // uptime/SLA guarantee is never a product warranty,
    // human onboarding training is never agent/docs
    // training (and vice versa), a subscription cancel is
    // never an order cancel, a setup/custom clause is
    // never a session duration, and a custom-size lead
    // time is never a replacement arrival.
    if (facet.kind === 'battery'
      && !/\bbattery\b/i.test(message)
      && /\b(data|workspace|export|uptime|sla)\b/i.test(message)) continue;
    if (facet.kind === 'warranty'
      && /\b(uptime|sla|service down|downtime)\b/i.test(message)
      && !/\bwarranty\b/i.test(message)) continue;
    if (facet.kind === 'onboarding-training'
      && /\b(agent|bot|chatbot|pdf|documents?|docs|knowledge base|ai training data)\b/i.test(message)
      && !/\b(team|staff|onboarding|hamari team|our team)\b/i.test(message)) continue;
    if (facet.kind === 'knowledge-training'
      && /\b(onboarding|team|staff)\b/i.test(message)
      && !/\b(agent|bot|chatbot|pdf|documents?|docs|knowledge base)\b/i.test(message)) continue;
    if (facet.kind === 'order-cancel'
      && /\b(subscription|plan|widget|account|membership)\b/i.test(message)
      && !/\b(order|dispatch|parcel)\b/i.test(message)) continue;
    if (facet.kind === 'duration'
      && /\b(setup|install|deploy|custom|bespoke|marzi ke size|banwa)\b/i.test(clauses[idx] || '')) continue;
    if (facet.kind === 'lock-in'
      && /\bminimum (engagement|contract)\b/i.test(message)
      && !/\block[-\s]?in\b/i.test(message)) continue;
    // Brain0053 guards: a workspace/seats team-members ask
    // is the per-plan seats limit, never company team size;
    // a private-dining capacity ask (kitne logon) is never
    // team size either; a drying-time clause is care-drying,
    // never generic duration; switching-chatbot migration
    // is FAQ-import/migration-help, never a device
    // data-transfer service.
    if (facet.kind === 'team-size'
      && (/\b(workspace|seats?|roles?|permissions?)\b/i.test(message)
        || /\b(team members?|members?)\b[^?]{0,40}\b(add|invite|dashboard|workspace|plan|account)\b/i.test(message)
        || /\bprivate (dining|room|area|party)\b/i.test(message)
        || (/\b(kitne logon|how many people|capacity|guests?)\b/i.test(message)
          && /\b(dining|room|table|restaurant|book|baith\w*)\b/i.test(message)))) continue;
    if (facet.kind === 'duration'
      && /\b(dry|sukh\w*|drying)\b/i.test(clauses[idx] || '')
      && !/\b(session|consultation|appointment|class|lesson|treatment)\b/i.test(message)) continue;
    if (facet.kind === 'data-transfer'
      && /\b(chatbot|faqs?|knowledge base|widget|saas|software)\b/i.test(message)
      && !/\b(laptop|phone|device|naya phone|naye laptop)\b/i.test(message)) continue;
    if (facet.kind === 'plan-team-members'
      && !/\b(plan|dashboard|widget|account|subscription|workspace|seats?|add|invite)\b/i.test(message)) continue;
    if (facet.kind === 'replacement-arrival'
      && /\b(custom|bespoke|marzi ke size|banwa)\b/i.test(message)
      && !/\b(replacement|exchange|naya size|new size|badla)\b/i.test(message)) continue;
    // Brain1953: custom domain/branding is never a custom
    // product order; a custom lead-time ask is never a
    // session duration or a delivery-days window.
    if ((facet.kind === 'custom-order' || facet.kind === 'custom-lead-time')
      && /\b(custom domain|apne domain|white[-\s]?label|branding)\b/i.test(message)
      && !/\b(custom size|custom order|made[- ]to[- ]order|bespoke|lead time)\b/i.test(message)) continue;
    if (facet.kind === 'duration'
      && /\b(custom|made[- ]to[- ]order|bespoke|lead time|banne mein)\b/i.test(message)
      && !/\b(session|consultation|appointment|class|lesson|treatment)\b/i.test(message)) continue;
    if (facet.kind === 'delivery-days'
      && /\b(custom|made[- ]to[- ]order|bespoke|lead time|banne mein)\b/i.test(message)
      && !/\b(delivery|shipping|dispatch|deliver)\b/i.test(message)) continue;
    // Brain1853: a fabric-sample ask is the sample facet,
    // never material composition — "sofa ka fabric sample"
    // bound fabric-material and dropped the sample half. A
    // genuine composition ask beside it keeps its facet.
    if (facet.kind === 'fabric-material'
      && /\b(samples?|swatch(?:es)?)\b/i.test(message)
      && !/\b(kis cheez se bani|made of|made from|composition|material kya|fabric kya hai|kapra kya hai)\b/i.test(message)) continue;
    // Brain1753: sedation for a pet/dog (grooming, muzzle)
    // keeps its pet path — the dental sedation facet binds
    // only with human treatment context or no pet context.
    if (facet.kind === 'sedation-anxiety'
      && /\b(dog|cat|pet|grooming|muzzle|kutte|kutta|billi)\b/i.test(message)
      && !/\b(dental|dentist|treatment|clinic|doctor|procedure|surgery|mujhe|patient)\b/i.test(message)) continue;
    // Compound1653: expiry is the gift-card facet's second
    // half only beside a gift card/voucher ask — a bare
    // expiry/validity ask elsewhere keeps its own path.
    // Compound2053: a return-pickup timing ask keeps the
    // return facets — pickup ready-time is takeaway/order
    // collection only, never a returns collection window.
    if (facet.kind === 'pickup-time'
      && /\b(return|returns|wapsi|wapas)\b/i.test(message)
      && !/\b(take[- ]?away|takeout|order ready|food|khana)\b/i.test(message)) continue;
    // Compound2053: a loaner/temporary device during repair
    // is never the replacement-arrival timeframe.
    if (facet.kind === 'replacement-arrival'
      && /\b(loaner|temporary replacement|us doran|during (the )?repair|repair ke doran)\b/i.test(message)) continue;
    if (facet.kind === 'gift-card-expiry'
      && !/\bgift\s*(cards?|vouchers?)\b|\bvouchers?\b/i.test(message)) continue;
    // Brain0253: a return-pickup/collection ask is never
    // store pickup, and a click-and-collect ask never
    // binds the return-pickup facets.
    if (facet.kind === 'store-pickup'
      && /\breturn (pickup|collection)\b|\b(pickup|collect)\b[^?]{0,36}\breturn\b/i.test(message)
      && !/\bclick\s*(and|&)\s*collect\b|\bstore pickup\b/i.test(message)) continue;
    // Compound1853: a note card ("gift card par note likh
    // sakta hoon") is the gift-note facet, never a gift-card
    // product ask; a bare slip/invoice with no gift/price
    // context keeps its own (tax/order) path.
    if (facet.kind === 'gift-card'
      && /\b(note|message|likh\w*)\b/i.test(message)
      && !/\b(gift card milta|gift card available|gift card ki price|gift card khareed|buy a gift card|gift card expiry)\b/i.test(message)) continue;
    if (facet.kind === 'gift-price-tag'
      && !/\b(gift|tohfa|tohfe|parcel|price tag|price slip|parchi)\b/i.test(message)) continue;
    // Compound1453: a confidentiality guarantee is not a
    // product warranty ("confidentiality ki guarantee hai
    // kya?" beside an NDA ask) — the trust facets own it.
    if (facet.kind === 'warranty'
      && /\b(confidential|confidentiality|nda|non[-\s]?disclosure)\b/i.test(message)
      && !/\b(warranty|garanti)\b/i.test(message)) continue;
    // Compound1453: what-happens is a visit-process facet
    // only beside visit/appointment context — a bare
    // "kya hoga" about delivery/orders keeps its own path.
    if (facet.kind === 'visit-process'
      && !/\b(visit|appointment|checkup|dental|clinic|treatment|session|consultation)\b/i.test(message)) continue;
    // Compound1453: a scratch-proof property ask with no
    // damage/warranty half is material-property alone —
    // never two declines for one property.
    if (facet.kind === 'pet-scratch-durability'
      && asked.some((a) => a.facet.kind === 'material-property')
      && !/\b(kharab|damage|cover|warranty)\b/i.test(message)) continue;
    // Compound1453: "apne domain aur email se reply karega"
    // asks sender branding, not the contact email address —
    // the domain facet owns it, no email-address decline.
    if (facet.kind === 'email'
      && /\b(domain|branding|white[-\s]?label)\b/i.test(message)
      && !/\b(email address|contact email|email kya|email batao)\b/i.test(message)) continue;
    // Brain1253: an email follow-up/notification capability
    // ask is never a contact-email-address ask — the typed
    // email-follow-up / lead-notification facets own it, no
    // "email address is not listed" sentence beside them.
    if (facet.kind === 'email'
      && /\b(email follow[- ]?up|follow[- ]?up email|email (notification|alerts?)|send an email|email bhejna|abandon\w* cart)\b/i.test(message)
      && !/\b(email address|contact email|email kya|email batao|your email|aap ka email)\b/i.test(message)) continue;
    // "GDC registration number" is the professional facet, not
    // also the generic company-registration facet.
    if (facet.kind === 'registration'
      && asked.some((a) => a.facet.kind === 'professional-registration')
      && !/\bcompany\b/i.test(clauses[idx])) continue;
    // Compound1253: battery-cover is warranty scope, not
    // battery life — never complete both facets for one ask.
    if (facet.kind === 'battery'
      && asked.some((a) => a.facet.kind === 'battery-cover')) continue;
    // Brain0353: a battery-replacement ask is never battery
    // life; a stain-cleaning ask naming the fabric is never
    // fabric composition (a genuine composition ask beside
    // it keeps its facet).
    if (facet.kind === 'battery'
      && /\bbattery\b[^?]{0,32}\b(replace\w*|badal\w*)\b|\b(replace\w*|badal\w*)\b[^?]{0,32}\bbattery\b/i.test(message)
      && !/\b(kitni dair chalti|kitni der chalti|battery life|backup kitna|hours? backup)\b/i.test(message)) continue;
    // Brain0753: a battery-recycling ask is never battery
    // life; a same-day emergency ask naming the weekend
    // is the weekend-emergency facet, never doubled.
    if (facet.kind === 'battery'
      && /\brecycl\w*\b/i.test(message)
      && !/\b(kitni dair chalti|kitni der chalti|battery life|backup kitna|hours? backup)\b/i.test(message)) continue;
    if (facet.kind === 'emergency-appointment'
      && /\b(weekend|saturdays?|sundays?|itwaar|hafta|out[- ]of[- ]hours)\b/i.test(message)) continue;
    // Brain0753: name embroidery/monogram is the
    // monogram facet, never also personalisation — only
    // a personalise/print-name ask binds personalisation.
    if (facet.kind === 'personalisation'
      && /\b(monogram|embroidery)\b/i.test(message)
      && !/\b(personalis\w*|personaliz\w*|print)\b/i.test(message)) continue;
    // Brain0853 guards: white-glove room placement is
    // never upstairs/stairs delivery access (no floor/
    // lift/stairs in the ask); a virtual try-on / size-
    // quiz availability ask is never size-by-measurement
    // (no measurement/between-sizes in the ask).
    if (facet.kind === 'delivery-access'
      && /\bwhite[-\s]?glove\b/i.test(message)
      && !/\b(floor|manzil|stairs|seedhiyan|lift|elevator|upstairs|upar wali)\b/i.test(message)) continue;
    if (facet.kind === 'size-by-measurement'
      && /\b(virtual try[-\s]?on|size quiz)\b/i.test(message)
      && !/\b(measurement|naap|chest|between sizes|do sizes|cm|inch)\b/i.test(message)) continue;
    if (facet.kind === 'fabric-material'
      && /\b(stain|daagh|dhabba)\b/i.test(message)
      && !/\b(kis cheez se bani|made of|made from|composition|material kya|fabric kya hai|kapra kya hai)\b/i.test(message)) continue;
    // Brain0453 guards: a wear-duration ask is never
    // cooling/effect duration or a session duration; a
    // workshop-mode ask is owned by the workshop facet,
    // never generic remote work mode; first-visit
    // documents are never insurance-claim papers; a screen
    // protector is never screen-breakage cover; a
    // multi-dog discount ask is never pet suitability; a
    // visitor page/time ask is never a session duration.
    if (facet.kind === 'effect-duration'
      && /\b(pehnaya|pehna|pehnana|wear|wearing)\b/i.test(message)
      && !/\b(thanda rakhta|thandak|cooling lasts|stays? cool|effect lasts)\b/i.test(message)) continue;
    if (facet.kind === 'duration'
      && (/\b(pehnaya|pehna|pehnana|wear|wearing)\b/i.test(clauses[idx] || '')
        || /\b(visitors?|visitor tracking|dashboard)\b/i.test(message)
          && /\b(kis page|which page|kitni dair ruke|how long stayed|dair ruke)\b/i.test(message))) continue;
    if (facet.kind === 'remote-delivery'
      && /\bworkshops?\b/i.test(message)) continue;
    if (facet.kind === 'insurance'
      && /\b(pehli|first|initial)\b[^?]{0,32}\b(visit|appointment)\b/i.test(message)
      && !/\b(claim|accept|filing|cover hota|insurance accept)\b/i.test(message)) continue;
    if (facet.kind === 'warranty-scope'
      && /\bscreen protector\b/i.test(message)
      && !/\b(toot\w*|crack\w*|break\w*|accidental|damage cover)\b/i.test(message)) continue;
    if (facet.kind === 'pet-suitability'
      && /\bmulti[- ]?dog\b|\b\d+\s+dogs?\b[^?]{0,48}\bdiscount\b/i.test(message)
      && !/\b(safe|suitab\w*|chalega|theek rahega)\b/i.test(message)) continue;
    // Compound1753: an extended-warranty ask is owned by
    // the extended-warranty facet — the plain warranty
    // facet never doubles it. A genuine standard ask (no
    // extended wording) keeps the plain facet unchanged.
    if (facet.kind === 'warranty'
      && asked.some((a) => a.facet.kind === 'extended-warranty')) continue;
    // Compound1553: an exchange-window ask ("exchange kitne
    // din mein hoga") is the returns-window facet; the plain
    // exchange-availability facet never doubles it.
    if (facet.kind === 'exchange'
      && asked.some((a) => a.facet.kind === 'returns-window')) continue;
    // Brain1653: a results guarantee is not a product
    // warranty — the warranty facet never doubles it, and a
    // tax-context refund keeps its tax framing (the service
    // refund facet is guarantee/no-benefit only).
    if (facet.kind === 'warranty'
      && asked.some((a) => a.facet.kind === 'results-guarantee')
      && !/\bwarranty\b/i.test(message)) continue;
    if (facet.kind === 'service-refund'
      && /\btax\b/i.test(message)) continue;
    // Brain1653: battery runtime ("battery kitni dair chalti
    // hai") is battery life, never duration-of-effect; a
    // future lifespan ask ("cooling vest kitni der chalega",
    // kitne saal, mazboot) is durability, never effect
    // duration — only present-tense/effect-noun shapes bind.
    if (facet.kind === 'effect-duration'
      && (/\b(battery|backup|charge|charging)\b/i.test(message)
        || (/\b(chalega|chalegi|kitne saal|kitne arse|mazboot\w*|durable|durability|lifespan)\b/i.test(message)
          && !/\b(kitni (dair|der)\s+(chalta|chalti)|thandak|cooling lasts|stays? cool|effect lasts|asar)\b/i.test(message))
        // EN future lifespan ("how long will the cooling
        // vest last") is durability, never effect duration.
        || (/\bhow long will\b[^?]{0,48}\blast\b/i.test(message)
          && !/\b(cooling lasts|stays? cool|effect lasts)\b/i.test(message)))) continue;
    // Brain2053 guards: repair turnaround binds only in
    // repair context (a bare "kitne din lagte hain" beside
    // delivery keeps delivery-days); a session/product
    // duration never doubles the repair turnaround; a
    // restaurant capacity ask ("kitne log table par") is
    // never the company team size; a SaaS free-trial ask is
    // never mattress trial nights.
    if (facet.kind === 'repair-turnaround'
      && !/\b(repair|loaner|kharab ho jaye|theek kar)\b/i.test(message)) continue;
    if (facet.kind === 'duration'
      && /\b(repair|loaner)\b/i.test(message)
      && !/\b(session|consultation|appointment|class|lesson|treatment)\b/i.test(message)) continue;
    if (facet.kind === 'team-size'
      && /\b(booking|table|reserve|reservation|restaurant|baithne|seats? available)\b/i.test(message)
      && !/\b(team|project|staff|engineers?|employees?|company)\b/i.test(message)) continue;
    if (facet.kind === 'trial-nights'
      && /\b(free trial|trial plan|software|saas|subscription trial)\b/i.test(message)
      && !/\b(mattress|sofa|bed|nights?|sleep)\b/i.test(message)) continue;
    // Brain0953 guards: a trial lesson/class/nights ask is
    // never the SaaS free-trial facet; a single named plan
    // comparison ("Starter aur Pro ki monthly price") keeps
    // its comparison path, never the all-plans quote.
    if (facet.kind === 'free-trial'
      && /\b(lesson|class|nights?|mattress|sleep|swim|karate)\b/i.test(message)) continue;
    if (facet.kind === 'plan-pricing'
      && /\b(farq|difference|compare|comparison|vs\.?|versus)\b/i.test(message)
      && !/\bplans\b/i.test(message)) continue;
    // Compound2153: a confidentiality AGREEMENT is the NDA
    // facet's half — the plain confidentiality facet never
    // doubles it with a second decline. A genuine
    // confidential-information ask beside it keeps both.
    // Brain0153 guards: a sender-domain-only ask ("apne
    // domain se reply karega") is the branding facet's half,
    // never doubled by the custom-domain facet; a retainer
    // minimum-term ask with no amount/price half never gains
    // an unasked retainer-amount decline (term = duration);
    // an on-site visit named only for travel charges is not
    // a remote/onsite work-mode ask.
    if (facet.kind === 'xray-records-transfer'
      && /\bchiropractor\b/i.test(message)) continue;
    if (facet.kind === 'custom-domain'
      && /\b(reply|email se|send|bheje|naam se)\b/i.test(message)
      && !/\b(custom domain|use ho|connect|dashboard)\b/i.test(message)) continue;
    if (facet.kind === 'remote-delivery'
      && (/\btravel\b[^?]{0,48}\b(charge|charges|fee|fees|cost|costs|expenses?|kharcha)\b/i.test(message)
        || /\b(charge|charges|fee|fees|cost|costs|expenses?)\b[^?]{0,40}\btravel\b/i.test(message))
      && !/\b(remote|remotely|video call|in[- ]person|ya sirf|or only)\b/i.test(message)) continue;
    if (facet.kind === 'confidentiality'
      && /\bconfidentiality agreement\b/i.test(message)
      && !/\b(information|data|baat)\b[^?]{0,36}\b(confidential|private|mehfooz)\b|\bconfidential rahegi\b|\bkhufiya\b/i.test(message)) continue;
    asked.push({ facet, clauseIdx: idx });
  }
  if (!asked.length) return [];
  // Compound1353: access/trade-in/installment/retainer/
  // lock-in facets complete even as a lone ask when the
  // reply never addressed them (a shipping-charge answer
  // to a third-floor ask is a dropped facet, compound or
  // not). Other facets keep the compound gate.
  const standalone = asked.some((a) => [
    'delivery-access', 'trade-in', 'installments',
    'retainer', 'lock-in', 'xray-records-transfer',
    // Brain1453: handoff/tracking/transferability complete
    // even as a lone ask — an address/restock/bare-token
    // decline is a dropped facet, compound or not.
    'human-handoff', 'order-tracking', 'transferability',
    // Compound1453: same dropped-facet class — a fabric
    // dump answering a pet-scratch ask, a channels answer
    // dropping domain/branding, a fee dropping the visit
    // process, or a catalogue dump trailing NDA declines
    // are dropped facets compound or not.
    'pet-scratch-durability', 'visit-process',
    'custom-domain-branding', 'custom-domain', 'nda', 'confidentiality',
    'gift-wrap',
    // Compound1553: same dropped-facet class — assembly,
    // cancel charges, exchange/postage, group capacity,
    // advance/deposit and named-platform compatibility
    // complete even as a lone ask.
    'assembly', 'cancel-fee', 'exchange', 'return-postage',
    'group-booking', 'advance-deposit',
    'platform-compatibility',
    // Brain1653: same dropped-facet class — results
    // guarantee, service refund, return collection,
    // duration-of-effect and care/wash complete even as a
    // lone ask (a tax/store-pickup/durability misparse is a
    // dropped facet, compound or not).
    'results-guarantee', 'service-refund', 'return-collection',
    'effect-duration', 'care-wash',
    // Compound1653: same dropped-facet class — extra/
    // shipping/pickup charges, gift card + expiry, gluten-
    // free, kids menu, sensitivity, gift recipient/price
    // tag, coding-required and insurance complete even as
    // a lone ask.
    'extra-charge', 'shipping-charges', 'return-pickup',
    'pickup-charge', 'gift-card', 'gift-card-expiry',
    'gluten-free', 'kids-menu', 'treatment-sensitivity',
    'gift-recipient-delivery', 'gift-price-tag',
    'coding-required', 'insurance',
    // Brain1753: same dropped-facet class — knowledge
    // training/refresh, size-by-measurement, sedation,
    // old-item removal and price-match complete even as a
    // lone ask.
    'knowledge-training', 'knowledge-refresh',
    'size-by-measurement', 'sedation-anxiety',
    'old-item-removal', 'price-match',
    // Compound1753: same dropped-facet class — alterations
    // + alteration charge, client references, tracking
    // consent, extended-warranty years and accidental-
    // damage cover complete even as a lone ask.
    'alterations', 'alteration-charge', 'client-references',
    'tracking-consent', 'extended-warranty', 'warranty-scope',
    // Brain1853: same dropped-facet class — wet/rain use,
    // data transfer, sample/swatch, remote/onsite mode,
    // deliverables and cross-contamination protocol
    // complete even as a lone ask.
    'wet-use', 'rain-use', 'data-transfer', 'sample-swatch',
    'remote-delivery', 'deliverables', 'cross-contamination',
    // Compound1853: same dropped-facet class — team
    // login/seats, per-website agent and gift note complete
    // even as a lone ask.
    'team-login-seats', 'per-website-agent', 'gift-note',
    // Brain1953: same dropped-facet class — drying,
    // in-store exchange, competitor conflict and custom
    // order + lead time complete even as a lone ask.
    'care-drying', 'in-store-exchange',
    'competitor-conflict', 'custom-order',
    'custom-lead-time',
    // Compound1953: same dropped-facet class — packaging
    // removal, split bill and replacement arrival complete
    // even as a lone ask.
    'packaging-removal', 'split-bill', 'replacement-arrival',
    // Brain2053 + Compound2053: same dropped-facet class —
    // repair service + turnaround + loaner, trial nights
    // (home trial) + firmness, loyalty points + birthday
    // discount, chew safety, takeaway phone order, pickup
    // ready time, delivery radius and team size complete
    // even as a lone ask. (Remote/onsite mode already in
    // this list above — not duplicated.)
    'repair-service', 'repair-turnaround', 'loaner-device',
    'trial-nights', 'firmness-choice', 'loyalty-points',
    'birthday-discount', 'chew-safety', 'pet-suitability',
    'takeaway-phone-order', 'pickup-time', 'delivery-radius',
    'team-size',
    // Brain2153: same dropped-facet class — post-cancel
    // access timing, delivery city compare, home
    // installation service and language RTL complete even
    // as a lone ask.
    'post-cancel-access', 'delivery-city-compare',
    'installation-service', 'language-rtl',
    // Compound2153: payment terms complete even as a lone
    // ask (a checkout-total sentence answering it is a
    // dropped facet, compound or not). Advance/deposit and
    // NDA/confidentiality are already in this list above.
    'payment-terms',
    // Brain2253: same dropped-facet class — industries
    // served, BYO/corkage, data storage location,
    // websites-per-plan and per-plan team members complete
    // even as a lone ask.
    'industries-served', 'byo-corkage',
    'data-storage-location', 'websites-per-plan',
    'plan-team-members',
    // Brain2353: same dropped-facet class — uptime/SLA,
    // data backup/export, setup time, support hours,
    // onboarding training, address change, order cancel,
    // monogram, weekend emergency, minimum engagement
    // and high chair complete even as a lone ask.
    'uptime-sla', 'data-backup-export', 'setup-time',
    'support-hours', 'onboarding-training',
    'address-change', 'order-cancel',
    'monogram-embroidery', 'weekend-emergency',
    'minimum-engagement', 'high-chair',
    // Brain0053: same dropped-facet class — API access,
    // webhook, CRM integration, rate limit, roles/
    // permissions, student discount, case studies, FAQ
    // import and migration help complete even as a lone ask.
    'api-access', 'webhook', 'crm-integration',
    'api-rate-limit', 'roles-permissions',
    'student-discount', 'case-studies', 'faq-import',
    'migration-help',
    // Brain0253: click-and-collect/store pickup completes
    // even as a lone ask.
    'store-pickup',
    // Brain0353: battery replacement, stain cleaning,
    // supported languages and deletion timeline complete
    // even as a lone ask.
    'battery-replacement', 'stain-cleaning',
    'languages-supported', 'data-deletion-timeline',
    // Brain0453: same dropped-facet class — branding
    // customisation, mobile performance, wear duration,
    // refund method, screen protector, first-visit
    // documents, workshop mode, set menu, visitor-tracking
    // detail, international countries, customs duty,
    // multi-dog discount and subscription complete even
    // as a lone ask.
    'widget-branding-customisation', 'widget-mobile-performance',
    'wear-duration', 'refund-method', 'screen-protector',
    'first-visit-documents', 'workshop-mode', 'set-menu',
    'visitor-tracking-detail', 'international-shipping-countries',
    'customs-duty', 'multi-dog-discount', 'subscription-option',
    // Brain0553: same dropped-facet class — gift receipt,
    // pilot project, wheelchair accessibility and voice
    // message complete even as a lone ask.
    'gift-receipt', 'pilot-project',
    'wheelchair-accessibility', 'voice-message',
    // Brain0653: same dropped-facet class — lead email
    // notification, bulk discount, same-day delivery,
    // second opinion and reserve-in-store complete even as
    // a lone ask.
    'lead-email-notification', 'bulk-discount',
    'same-day-delivery', 'second-opinion',
    'reserve-in-store',
    // Brain0753: same dropped-facet class — audit log,
    // SSO login, equity fees, personalisation, recycling
    // and same-day emergency complete even as a lone ask.
    'audit-log', 'sso-login', 'equity-fees',
    'personalisation', 'recycling-service',
    'emergency-appointment',
    // Brain0853: same dropped-facet class — self-host,
    // data residency, white-glove delivery, virtual
    // try-on and open-box/refurbished complete even as a
    // lone ask.
    'self-host', 'data-residency', 'white-glove-delivery',
    'virtual-try-on', 'open-box-refurbished',
    // Brain0953: same dropped-facet class — plan pricing,
    // free trial, catering, wishlist and Zapier complete
    // even as a lone ask.
    'plan-pricing', 'free-trial', 'catering-service',
    'wishlist', 'zapier-integration',
    // Brain1053: same dropped-facet class — WhatsApp
    // channel and room measurement complete even as a
    // lone ask.
    'whatsapp-channel', 'room-measurement',
    // Brain1253: same dropped-facet class — voice calls,
    // automatic refund/booking, item rental, anaesthesia,
    // pet treatment, legal representation, tax audit,
    // birthday cake, walk-ins and email follow-up complete
    // even as a lone ask.
    'voice-call', 'automatic-refund', 'item-rental',
    'general-anaesthesia', 'pet-treatment',
    'legal-representation', 'tax-audit', 'birthday-cake',
    'walk-in', 'email-follow-up', 'automatic-booking',
  ].includes(a.facet.kind));
  const compound = standalone || clauses.length >= 2 || asked.length >= 2
    || /\b(price|cost|qeemat|kitna|kitni|features?|options?|book|reserve|order|demo)\b/i.test(message);
  if (!compound) return [];
  // Compound1353: facet answers render in ASKED order, not
  // FACETS table order (retainer asked first must not trail
  // the lock-in answer).
  asked.sort((a, b) => a.clauseIdx - b.clauseIdx);
  // Brain0653 sequencing: "pehle price aur duration bata do
  // phir booking start karo" asks the info halves BEFORE the
  // action, so facet answers lead the booking prompt instead
  // of trailing after its question. Typed sequencing only —
  // pehle/first … phir/then with an action after it.
  const infoBeforeAction =
    /\b(pehle|pahle|first)\b[^?]*\b(phir|then)\b[^?]*\b(book|booking|reserve|schedule|order|start|shuru)\b/i
      .test(message);
  const out: Array<{ kind: string; text: string; firstClause: boolean; strip?: RegExp }> = [];
  // Brain1353 fabric/dry-clean evidence binds the named
  // record's own block (or a generic care heading for
  // dry-clean) — a sibling product's fabric/care line never
  // answers for the named thing.
  const fabricDryEvidence = (facet: FacetRecord, clause: string): string | null => {
    const subject = subjectWords(clause).filter((w) => w.length >= 3
      && !/^(fabric|material|kapra|kapde|kapda|kapre|dry|clean|cleaning|karna|parega|chalega|kis|cheez|bani|bana|machine|washable|washing|dhona|dhone)$/.test(w));
    const lineRe = facet.kind === 'fabric-material'
      ? /\b(material|fabric|mesh|cotton|polyester|nylon|silk|wool|linen|leather|velvet|denim|satin|chiffon|rayon|viscose|composition|made from|made of)\b/i
      : facet.kind === 'care-wash'
        ? /\b(machine wash\w*|hand wash\w*|washable|gentle (wash|cycle)|wash (gently|cold|separately)|do not machine wash|dry[- ]?clean only)\b/i
        : /\bdry[- ]?clean\w*\b/i;
    // Records may share one block separated only by their
    // heading line ("[Products] Product: Silk Scarf" after
    // the dress record) — split there too so a sibling
    // record is never the named thing's own block.
    for (const block of String(kb || '')
      .replace(/\n(?=\[[^\]]+\]\s*(?:product|service|dish)\s*:)/gi, '\n\n')
      .split(/\n\s*\n/)) {
      const heading = block.match(/^\s*\[([^\]]+)\]/)?.[1]?.trim() || '';
      const product = block
        .match(/^\s*(?:\[[^\]]*\]\s*)?(?:product|service|dish)\s*:\s*(.+)$/im)?.[1]?.trim() || '';
      const genericCare = (facet.kind === 'dry-clean' || facet.kind === 'care-wash')
        && /\b(care|washing|laundry)\b/i.test(heading) && !product;
      // Brain1653 care-wash: a shared head word alone
      // ("cooling" in Cooling Mat) never makes a sibling
      // block the named thing's own — two subject overlaps
      // (cooling + vest) or a generic care heading bind.
      const ownBlock = facet.kind === 'care-wash'
        ? subject.length > 0
          && subject.filter((w) => overlap(heading, [w]) > 0
            || overlap(product, [w]) > 0).length
            >= Math.min(2, subject.length)
        : subject.length > 0 && subject.some((w) =>
          overlap(heading, [w]) > 0 || overlap(product, [w]) > 0);
      // Heading-shape records pack price + care into one
      // line ("[Dog Cooling Vest] Price: AUD 59.95. Hand
      // wash cold and air dry.") — sentence-split so the
      // care sentence binds, never skipped as a price line.
      for (const rawLine of block.split(/\n+/)
        .flatMap((l) => l.split(/(?<=[.!?])\s+/))) {
        const line = rawLine.replace(/^\s*\[[^\]]*\]\s*/, '')
          .replace(/\s+/g, ' ').trim();
        if (line.length < 10 || line.length > 280 || /\?/.test(line)) continue;
        if (/^(product|service|dish|price|variant|url)\s*:/i.test(line)) continue;
        const clean = line.replace(/^details:\s*/i, '').trim();
        if (!lineRe.test(clean)) continue;
        const namesSubject = subject.some((w) => overlap(clean, [w]) > 0);
        if (!ownBlock && !genericCare && !namesSubject) continue;
        if (facet.kind === 'dry-clean' && !ownBlock && !genericCare
          && !namesSubject) continue;
        return /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    }
    return null;
  };
  // Brain1853: wet/rain usage and remote/deliverables
  // evidence binds the NAMED record's own block — a
  // sibling's usage/session line (cooling mat beside the
  // vest, a discovery call beside the consultation) never
  // answers for the named thing. Two subject overlaps
  // (cooling + vest) or the whole short subject bind; a
  // generic heading naming the subject binds too.
  const blockEvidence1853 = (facet: FacetRecord): string | null => {
    if (!facet.kbEvidence) return null;
    const subject = subjectWords(message).filter((w) => w.length >= 3
      && !/^(geela|geeli|barish|pehnana|pehnane|safe|rain|wet|dampen|paani|pani|water|remote|remotely|onsite|online|video|call|deliverables|deliverable|akhir|milte|milenge|hoti|hogi|aana|office|consultation|session|sukhane|sukhana|drying|dry|tareeqa|sahi|washing|machine|dhone|dhona)$/.test(w));
    // Consultation/session are the service class, not a
    // distinctive record name — keep them only when no
    // distinctive subject remains ("consultation remote…"
    // binds the consultation record, not a sibling call).
    const classWords = subjectWords(message)
      .filter((w) => /^(consultation|session)$/.test(w));
    const bindWords = subject.length ? subject : classWords;
    for (const block of String(kb || '')
      .replace(/\n(?=\[[^\]]+\]\s*(?:product|service|dish)\s*:)/gi, '\n\n')
      .split(/\n\s*\n/)) {
      const heading = block.match(/^\s*\[([^\]]+)\]/)?.[1]?.trim() || '';
      const product = block
        .match(/^\s*(?:\[[^\]]*\]\s*)?(?:product|service|dish)\s*:\s*(.+)$/im)?.[1]?.trim() || '';
      const ownBlock = bindWords.length > 0
        && bindWords.filter((w) => overlap(heading, [w]) > 0
          || overlap(product, [w]) > 0).length
          >= Math.min(2, bindWords.length);
      for (const rawLine of block.split(/\n+/)
        .flatMap((l) => l.split(/(?<=[.!?])\s+/))) {
        const line = rawLine.replace(/^\s*\[[^\]]*\]\s*/, '')
          .replace(/\s+/g, ' ').trim();
        if (line.length < 10 || line.length > 320 || /\?/.test(line)) continue;
        if (/^(product|service|dish|price|variant|url)\s*:/i.test(line)) continue;
        const clean = line.replace(/^details:\s*/i, '').trim();
        if (!facet.kbEvidence.test(clean)) continue;
        const namesSubject = bindWords.length > 0
          && bindWords.filter((w) => overlap(clean, [w]) > 0).length
            >= Math.min(2, bindWords.length);
        if (!ownBlock && !namesSubject) continue;
        return /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    }
    return null;
  };
  for (const { facet, clauseIdx } of asked) {
    // Brain0153: a retainer minimum-term ask with no
    // amount/price half never gains an unasked retainer-
    // amount decline (term = duration, not price) — strip
    // that sentence if a composer made it, complete nothing.
    if (facet.kind === 'retainer'
      && /\b(minimum term|lock[-\s]?in|contract term|minimum contract|muddat)\b/i.test(message)
      && !/\b(price|raqam|amount|cost|fee|per month|monthly fee|kitne (dollar|usd|pound|euro))\b/i.test(message)) {
      const amountDecline0153 = /\b(monthly retainer ki raqam|retainer amount)\b[^.]{0,90}\b(listed nahi|not listed)\b/i;
      if (amountDecline0153.test(body)) {
        out.push({
          kind: facet.kind, text: '', firstClause: false,
          strip: amountDecline0153,
        });
      }
      continue;
    }
    // Compound0753: a suppressed facet is never completed
    // back in ("duration nahi chahiye" beside a price ask).
    if (facet.kind === 'duration' && suppressed.has('duration')) continue;
    // Brain1453: a negated handoff ("insan se baat nahi
    // karni, pricing batao") is not a handoff ask.
    if (facet.kind === 'human-handoff'
      && /\b(human|insaan|insan|live agent|real person)\b[^?]{0,40}\b(nahi|nahin|not|don't|do not|never)\b|\b(nahi|nahin|not|don't|do not|never)\b[^?]{0,40}\b(human|insaan|insan|live agent|real person)\b/i
        .test(message)) continue;
    // Compound1553: negated assembly ("assembly nahi
    // chahiye, sirf price batao") is not an assembly ask.
    if (facet.kind === 'assembly'
      && /\bassembly\b[^?]{0,24}\b(nahi|nahin|not|no)\b|\b(nahi|nahin|don't|do not|no)\b[^?]{0,24}\bassembly\b/i
        .test(message)) continue;
    // Brain1653: negated wash ("wash nahi karna, sirf price
    // batao") is not a care ask.
    if (facet.kind === 'care-wash'
      && /\b(wash|dhona|dhone)\b[^?]{0,24}\b(nahi|nahin|not|no)\b[^?]{0,24}\b(karna|karni|chahiye|batao|bata)\b|\b(nahi|nahin|don't|do not|no)\b[^?]{0,24}\b(wash|dhona)\b/i
        .test(message)) continue;
    // Brain1753: a bare which-size chip already answered
    // with the listed sizes + a measurement request keeps
    // its flow — the facet completes only when a stated
    // measurement, a between-sizes half, or a size-chart
    // ask was dropped, or size was never addressed.
    if (facet.kind === 'size-by-measurement'
      && !/\d+\s*(cm|inch|inches)\b/i.test(message)
      && !/\b(between|beech|bara loon|chota loon|size chart|size guide)\b/i.test(message)
      && /\b(sizes listed are|listed sizes|size chart|listed sizes ye hain)\b/i.test(body)) continue;
    // Brain1753: a price-match ask with no claim-window
    // half already answered (declined or quoted) by the
    // primary handler is complete — never doubled. With a
    // window half, the facet owns both halves by name.
    // Compound1953: with a proof half asked, a bare match
    // decline does not complete the ask — the proof half
    // binds by name below (an effectiveness garble naming
    // proof is stripped as a misparse, never addressed).
    // Brain0253: a price-match DECLINE beside a listed
    // price-match line is false — the facet completes with
    // the quote and strips the decline (never both). Only
    // a decline with no listed line, or a positive answer,
    // is already complete.
    if (facet.kind === 'price-match'
      && !/\b(claim|kitne din|within|window|proof|screenshot)\b/i.test(message)
      && /\bprice[-\s]?match\w*\b[^.]{0,90}\b(listed nahi|not listed|available|within|policy)\b/i.test(body)
      && !(/\bprice[-\s]?match\w*\b[^.]{0,90}\b(listed nahi|not listed)\b/i.test(body)
        && facet.kbEvidence
        && kbUnits(kb).some((u) => facet.kbEvidence!.test(u) && !/\?/.test(u)))) continue;
    // Brain1453: visitor-behaviour tracking is the homepage
    // analytics facet, never order tracking.
    if (facet.kind === 'order-tracking'
      && /\b(visitor|behaviour|behavior|consent|analytics)\b/i.test(message)
      && !/\b(order|parcel|package|shipment)\b/i.test(message)) continue;
    const evidence1853 = ['wet-use', 'rain-use', 'remote-delivery', 'deliverables', 'care-drying']
      .includes(facet.kind) ? blockEvidence1853(facet) : null;
    // Brain2053: a generic working-model line ("We work
    // onsite at client offices and remotely") answers the
    // onsite-vs-remote half even when it sits in no named
    // service block — scoped to onsite/remote + office/
    // client/project/work wording, so a sibling call's
    // video-call line never binds as project delivery mode.
    const remoteWorkEvidence2053 = facet.kind === 'remote-delivery'
      && !evidence1853
      && !/\b(consultation|session|appointment|meeting)\b/i.test(message)
      ? kbUnits(kb).find((u) => !/\?/.test(u)
        && /\b(onsite|on-site|remote|remotely)\b/i.test(u)
        && /\b(office|client|project|work|working)\b/i.test(u))
      : undefined;
    const evidence1353 = evidence1853 || ((facet.kind === 'fabric-material' || facet.kind === 'dry-clean')
      ? fabricDryEvidence(facet, clauses[clauseIdx] || message)
      // Brain1653: care-wash evidence binds the named
      // record's own block (subject may sit in another
      // clause) or a generic care heading — a sibling's
      // care line never answers for the named thing.
      : facet.kind === 'care-wash'
        ? fabricDryEvidence(facet, message) : null);
    // Compound1553 assembly evidence is ask-type matched and
    // sibling-safe (sup2232): a need line ("Assembly
    // required") never answers a charge ask, a service
    // charge never answers a need ask, and a sibling
    // product's assembly line never answers for the named
    // thing. Who-does-it asks bind the service line.
    const assemblyEvidence = facet.kind === 'assembly' ? (() => {
      const chargeAsk = /\b(how much|charge|fee|cost|kitne|kitni|price)\b/i.test(message)
        && !/\b(khud|aap karte|aap kar|myself|yourself|included|shamil)\b/i.test(message);
      const needAsk = /\b(need|needs|required|come assembled|jorna parega|karni paregi|karna parega)\b/i.test(message)
        && !/\b(aap karte|aap kar dein|do you assemble|included|shamil)\b/i.test(message);
      const titles = [...String(kb || '').matchAll(
        /(?:Product|Service):\s*([^\n]+)/gi)].map((m) => m[1].trim());
      const msgLow = message.toLowerCase();
      const siblingNamed = (unit: string) => titles.some((t) => {
        const toks = t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/).filter((w) => w.length >= 3);
        return toks.length >= 2
          && toks.every((w) => new RegExp(`\\b${w}\\b`).test(unit.toLowerCase()))
          && !toks.every((w) => new RegExp(`\\b${w}\\b`).test(msgLow));
      });
      const unit = kbUnits(kb).find((u) => {
        if (/\?/.test(u) || siblingNamed(u)) return false;
        if (chargeAsk) {
          return /\bassembly\b[^.]{0,90}\b(service|charge|fee|available)\b/i.test(u)
            && MONEY_RE.test(u);
        }
        if (needAsk) {
          return /\bassembly (is )?(required|needed)\b|\b(requires?|needs?) assembly\b|\b(fully|pre[- ])?assembled\b|\bno assembly (needed|required)\b|\bself[- ]assembly\b/i.test(u);
        }
        return /\bassembly\b[^.]{0,90}\b(service|available|included|charge|fee|free)\b|\b(self[- ]assembly|fully assembled|pre[- ]assembled|no assembly needed)\b/i.test(u);
      });
      if (!unit) return null;
      const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
      return /[.!?]$/.test(clean) ? clean : `${clean}.`;
    })() : null;
    // Brain1453: a listed evidence line beside a facet
    // decline makes the decline false (dispatch window
    // beside a delivery-days decline, tracking line beside
    // a restock decline) — evidence replaces it.
    const genericEvidence1453 = !evidence1353 && facet.stripDecline
      && facet.kbEvidence && facet.kind !== 'assembly'
      && facet.kind !== 'care-wash'
      // Brain1853: block-bound kinds never take a generic
      // sibling unit as evidence (mat usage, sibling call).
      && !['wet-use', 'rain-use', 'remote-delivery', 'deliverables', 'care-drying']
        .includes(facet.kind)
      ? kbUnits(kb).find((u) => facet.kbEvidence!.test(u) && !/\?/.test(u))
      : undefined;
    // A false decline beside listed substance is not
    // "addressed" — the evidence replaces it (strip below).
    const falseDecline1353 = !!(evidence1353 || genericEvidence1453
      || assemblyEvidence)
      && !!facet.stripDecline && facet.stripDecline.test(body);
    // Brain2153 misparse strips: an installation-charge /
    // install-duration / install-steps decline beside an
    // availability ask (no genuine charge/steps ask), and
    // the away-old-item echo beside the removal facet, are
    // never answers — strip them even when the facet half
    // is otherwise addressed, so no garble trails the clean
    // facet sentence.
    const misparseStripRe2153: RegExp | null =
      // Brain0653 misparse strips: a garbled email-alerts
      // lead-in beside a lead-notification ask, an unasked
      // shipping dump beside a bulk-discount ask, a
      // tomorrow/day-after ("Parso/aaj") paraphrase +
      // options/services dumps beside a same-day ask (no
      // tomorrow asked), a pet-insurance/surgery-estimate
      // type garble beside a payment-plan or second-opinion
      // ask (no insurance/surgery asked — a genuine listed
      // insurance quote the customer asked about is never
      // stripped), an echo reserve decline + services dump
      // beside reserve-in-store, a generic cover garble
      // beside visitor tracking, and an "Honest mein
      // shipping" garble/shipping dump beside gift card
      // (no shipping asked) are never answers.
      // Brain0753 misparse strips: a phone-number decline
      // + echo trade-in decline + services dump + stray
      // bare price beside a trade-in ask (no number/price
      // asked); an echo data-transfer decline + services
      // dump beside data transfer; a channels dump + echo
      // branding decline beside white-label/custom-domain
      // (no channels asked); a whitening price dump beside
      // a guarantee/emergency ask (no price asked); a
      // remote-work-mode sentence + generic included
      // garble beside travel expenses (no remote asked);
      // a sibling mat price + services/sale bundle dumps
      // beside personalisation (no price/sale asked — a
      // stale sale bundle never quotes unasked); an echo
      // installments decline beside a clean installments
      // answer. Genuine asks keep their sentences.
      facet.kind === 'trade-in'
        && !/\b(phone number|contact number|number batao|number kya)\b/i.test(message)
        ? /\bphone number\b[^.]*|\bpurana phone trade mein\b[^.]*|\blisted services ye hain\b[^.]*|\bin mein se kisi ke baray mein poochein\b[^.]*|\blisted price\b[^.]*|\breturn karke refund ya replacement\b[^.]*/i
        : facet.kind === 'data-transfer'
          ? /\bnaye laptop mein purane\b[^.]*\b(listed nahi|not listed)\b[^.]*|\blisted services ye hain\b[^.]*|\bin mein se kisi ke baray mein poochein\b[^.]*|\bbattery kitni dair chalti\b[^.]*/i
          : (facet.kind === 'custom-domain-branding'
              || facet.kind === 'custom-domain')
            && !/\b(channels?|whatsapp|instagram|email channel)\b/i.test(message)
            ? /\blisted ye hai:\s*channels:\b[^.]*|\bchannels: the website chat widget\b[^.]*|\bwidget burflow branding hata\b[^.]*/i
            : (facet.kind === 'results-guarantee'
                || facet.kind === 'emergency-appointment'
                || facet.kind === 'warranty')
              && /\b(whitening|guarantee|emergency)\b/i.test(message)
              && !/\b(price|qeemat|cost|kitni hai|kitna hai|how much)\b/i.test(message)
              ? /\blisted ye hai:[^.]*\b(teeth whitening|whitening)\b[^.]*|\bteeth whitening\s*[—-]\s*[£$€][^.]*|\b(guarantee ki muddat|guarantee period)\b[^.]*/i
              : facet.kind === 'extra-charge'
                && /\btravel\b/i.test(message)
                && !/\b(remote|remotely|video call|in[- ]person)\b/i.test(message)
                ? /\bremote\/onsite (work|delivery) mode\b[^.]*|\bonsite-vs-remote\b[^.]*|\bwhat is included in this is not listed\b[^.]*|\bon-site kaam travel expenses shamil hote ki price\b[^.]*/i
                : facet.kind === 'personalisation'
                  && !/\b(price|qeemat|cost|sale|bundle|kitna|kitni|how much)\b/i.test(message)
                  ? /\bki listed price\b[^.]*|\blisted services ye hain\b[^.]*|\bin mein se kisi ke baray mein poochein\b[^.]*|\blisted ye hai:[^.]*\b(sale|bundle|2-pack)\b[^.]*|\bchristmas sale\b[^.]*/i
                  : facet.kind === 'installments'
                    // Brain0953: the pet-insurance/surgery-
                    // estimate template beside a payment-plan
                    // ask (dentist live leak) strips here too —
                    // this branch matches before the older
                    // pet-template branch below, so it never
                    // fired for installments. A genuine
                    // insurance/surgery/pet ask keeps it.
                    ? (/\b(insurance|surgery|operation|pet|dog|cat)\b/i.test(message)
                      ? /\b(afterpay layaway|monthly financing installments|afterpay ya layaway)\b[^.]*\b(listed nahi|not listed)\b[^.]*|\blisted ye hai:[^.]*\b(sale|bundle|2-pack)\b[^.]*|\bchristmas sale\b[^.]*|\blisted services ye hain\b[^.]*|\bin mein se kisi ke baray mein poochein\b[^.]*/i
                      : /\b(afterpay layaway|monthly financing installments|afterpay ya layaway)\b[^.]*\b(listed nahi|not listed)\b[^.]*|\blisted ye hai:[^.]*\b(sale|bundle|2-pack)\b[^.]*|\bchristmas sale\b[^.]*|\blisted services ye hain\b[^.]*|\bin mein se kisi ke baray mein poochein\b[^.]*|\b(surgery estimate|pet insurance)\b[^.]*/i)
                    : facet.kind === 'recycling-service'
                    && !/\b(battery life|kitni dair chalti|backup)\b/i.test(message)
                    ? /\bbattery\/power details\b[^.]*|\bbattery kitni dair chalti\b[^.]*/i
                    : facet.kind === 'equity-fees'
                      ? /\bbadle equity shares lete ki price\b[^.]*|\bequity shares instead fees is not in the listed\b[^.]*/i
                      :
      facet.kind === 'lead-email-notification'
        ? /\bemail alerts ke liye istemal hoti hai\b[^.]*|\bemail is used for alerts\b[^.]*|\bhar lead par email ka wada\b[^.]*/i
        : facet.kind === 'bulk-discount'
          && !/\b(shipping|delivery charge|free shipping)\b/i.test(message)
          ? /\b(australia mein shipping free hai|shipping free hai|shipping charge nahi lagta|free shipping)\b[^.]*/i
          : facet.kind === 'same-day-delivery'
            && !/\b(parso|tomorrow|next day|day after)\b/i.test(message)
            ? /\bparso\/aaj tak delivery\b[^.]*|\bdelivery by tomorrow\/the day after\b[^.]*|\boptions ki tafseel\b[^.]*|\blisted services ye hain\b[^.]*|\bin mein se kisi ke baray mein poochein\b[^.]*|\blisted delivery andaza\b[^.]*/i
            : (facet.kind === 'installments'
                || facet.kind === 'second-opinion')
              && !/\b(insurance|surgery|operation)\b/i.test(message)
              ? /\b(pet insurance|surgery estimate)\b[^.]*/i
              : facet.kind === 'reserve-in-store'
                ? /\blisted services ye hain\b[^.]*|\bin mein se kisi ke baray mein poochein\b[^.]*|\bitem store mein reserve yahan listed nahi\b[^.]*/i
                : facet.kind === 'visitor-tracking-detail'
                  ? /\bis mein kya kya cover hota hai\b[^.]*/i
                  : facet.kind === 'gift-card'
                    && !/\b(shipping|delivery charge|free shipping)\b/i.test(message)
                    ? /\bhonest mein shipping\b[^.]*|\bjo listed hai woh ye hai: honest\b[^.]*|\border dispatch ke baad tracking bhi listed\b[^.]*/i
                    :
      // Brain0553 misparse strips: a converter-tool sentence
      // beside a chat/data CSV export ask (no converter
      // asked), an echo platform decline ("burflow shopify
      // ilawa woocommerce listed nahi"), a tax-invoice /
      // order-number workflow beside a gift-receipt ask, a
      // material/skin-safety misbind beside fabric samples,
      // an echo size decline beside a custom-size ask, a
      // booking capture + options garble beside a plain
      // weekend-availability question (no booking request),
      // animal sedation terms beside a human sedation ask,
      // and a generic "sawal handle karega" beside a voice
      // ask are never answers.
      facet.kind === 'data-backup-export'
        && !/\b(convert|converter|markdown|html)\b/i.test(message)
        ? /\bconvert pasted\b[^.]*|\bstructured markdown\b[^.]*|\blive preview\b[^.]*|\bbackup photographer\b[^.]*|\bbattery kitni dair\b[^.]*|\bguarantee ki muddat\b[^.]*|\bsla credits\b[^.]*\b(listed nahi|not listed)\b[^.]*/i
        : facet.kind === 'platform-compatibility'
          ? /\b(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce)\s+(ilawa|ke ilawa|besides|apart from)\s+(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce)\b[^.]*\b(listed nahi|not listed)\b[^.]*/i
          : facet.kind === 'gift-receipt'
            && !/\b(tax invoice|gst|invoice milta|invoice chahiye|invoice bhej\w*\s+(dein|do|kar dein))\b/i.test(message)
            ? /\b(tax invoice|gst invoice|invoice ka wada|invoice bheja ja sakta|order number bhej dein)\b[^.]*/i
            : facet.kind === 'sample-swatch'
              && !/\b(kis cheez se bani|made of|composition|material kya|fabric kya hai|skin)\b/i.test(message)
              ? /\bmaterial aur skin safety\b[^.]*|\bfabric sofa (ka|ke) material\b[^.]*/i
              : facet.kind === 'custom-order'
                && !/\b(size chart|size guide|standard size|konsa size)\b/i.test(message)
                ? /\bka size\b[^.]*\b(listed nahi|not listed)\b[^.]*|\bsofa pehle fabric\b[^.]*|\bshipping charge\b[^.]*|\bsize yahan listed nahi hai, is liye main exact fit\b[^.]*|\bexact fit ka wada nahi kar sakta\b[^.]*|\bteam se size confirm karwa dun\b[^.]*|\bduration \(kitna time lagta hai\) yahan listed nahi\b[^.]*/i
                : facet.kind === 'weekend-emergency'
                  && !/\b(book karna|booking kar|appointment book|book kar dein|reserve karna|appointment chahiye|book an appointment|please book|book kar do)\b/i.test(message)
                  ? (/\bdispatch\b/i.test(message)
                    ? /\bappointment request note\b[^.]*|\bnaam aur phone\b[^.]*|\bname and phone\b[^.]*|\boptions ki tafseel\b[^.]*|\bweekend appointments is not in the listed details\b[^.]*/i
                    : /\bappointment request note\b[^.]*|\bnaam aur phone\b[^.]*|\bname and phone\b[^.]*|\boptions ki tafseel\b[^.]*|\bexact tafseel team confirm kar degi\b[^.]*|\bweekend appointments is not in the listed details\b[^.]*|\bweekend par dispatch\b[^.]*|\bbooking ka listed tareeqa\b[^.]*/i)
                  : facet.kind === 'sedation-anxiety'
                    && !/\b(dog|cat|pet|grooming|muzzle|kutte|kutta|billi)\b/i.test(message)
                    ? /\b(anxious \/ aggressive dog|aggressive dog|muzzle)\b[^.]*\b(listed nahi|not listed)\b[^.]*/i
                    : facet.kind === 'voice-message'
                      ? /\bsawal handle karega\b[^.]*|\bhar business apni listed knowledge\b[^.]*/i
                      : facet.kind === 'kids-menu'
                        ? /\boptions ki tafseel\b[^.]*/i
                        :
      // Brain0453 misparse strips: an unasked white-label
      // decline + setup-time misbind beside a logo/colours
      // or mobile-performance ask, a refund-timing/order-
      // number/card-payment misbind beside a refund-method
      // ask, and a product-price/free-shipping dump beside
      // an international-countries ask are never answers.
      (facet.kind === 'widget-branding-customisation'
        || facet.kind === 'widget-mobile-performance')
        && !/\b(white[-\s]?label|naam hata\w*|remove (the )?(name|logo)|setup|install|deploy|embed)\b/i.test(message)
        ? /\bwhite label\b[^.]*|\bsetup time\b[^.]*|\bdeploy in under\b[^.]*|^team se confirm kar dein\.?$/i
        : facet.kind === 'refund-method'
          && !/\b(kitne din mein (paisay|paise|refund)|kab (milega|aayega)|refund timing|card payment)\b/i.test(message)
          ? /\brefund ki pakki date\b[^.]*|\border number bhej dein\b[^.]*|\bcard payment is not listed\b[^.]*|\bconnect you with the team to confirm\b[^.]*/i
          : facet.kind === 'international-shipping-countries'
            && !/\b(kitna|kitni|how much|free shipping|delivery muft)\b/i.test(message)
            ? /\bki listed price\b[^.]*|\bdelivery muft hai\b[^.]*|\bfree shipping yahan listed hai\b[^.]*|\baur kuch janna hai to bata dein\b[^.]*/i
            : facet.kind === 'installation-service'
        && !/\b(charge|charges|fee|fees|cost|kitna|kitni|how much)\b/i.test(message)
        ? /\binstallation (charge|fee|cost)\b[^.]{0,70}\b(listed nahi|not listed)\b|\bhow long setup\/installation takes\b[^.]*|\bexact install steps\b[^.]*/i
        : facet.kind === 'installation-service'
          && /\b(charge|charges|fee|fees|cost|kitna|kitni|how much)\b/i.test(message)
          ? /\bhow long setup\/installation takes\b[^.]*|\bexact install steps\b[^.]*/i
          : facet.kind === 'group-booking'
            && /\bprivate (dining|room|area)\b/i.test(message)
            ? /\blarge group booking capacity\b[^.]*|\bsend your date and group size\b[^.]*|\bcapacity \(kitne logon[^.]*|\bprivate room guests ki tafseel\b[^.]*/i
          : facet.kind === 'old-item-removal'
            ? /\baway old \w+ is not in the listed\b[^.]*/i
            // Brain2253 misparse strips: a tax-invoice
            // sentence beside a gift-wrap/gift-receipt ask
            // (no genuine invoice ask — "gift receipt"
            // misparsed as tax invoice), the duplicate
            // bottle echo beside a corkage answer/decline,
            // and a setup-time dump beside a websites/team
            // ask (setup never asked) are never answers.
            : facet.kind === 'gift-wrap'
              && !/\b(tax invoice|gst|invoice milta|invoice chahiye|invoice bhej\w*\s+(dein|do|kar dein))\b/i.test(message)
              ? /\b(tax invoice|gst invoice|invoice ka wada|invoice bheja ja sakta)\b[^.]*/i
              : facet.kind === 'byo-corkage'
                ? /\b(apna|apni) (bottle|sharab|wine|alcohol) la sakte hain ya nahi\b[^.]*|\bwhether bringing your own (bottle|wine|alcohol) is allowed\b[^.]*/i
                : (facet.kind === 'websites-per-plan'
                    || facet.kind === 'plan-team-members')
                  && !/\b(setup|install|embed|lagane mein|deploy)\b[^?]{0,40}\b(time|kitna|kitni|how long|kaise)\b/i.test(message)
                  ? /\bsetup time\b[^.]*|\bdeploy in under\b[^.]*|\bembed script\b[^.]*/i
                  // Brain2353 misparse strips: a backup-
                  // photographer/battery garble beside an
                  // uptime or data backup/export ask, the
                  // AI-training-data dump + unasked Shopify
                  // tail beside human training, a support
                  // response-time sentence beside support
                  // hours, a size-change sentence beside an
                  // address change, an unasked shipping
                  // charge / size-fit sentence beside a
                  // custom-size ask, and weekend-dispatch +
                  // stray booking sentences beside a weekend
                  // emergency ask are never answers.
                  : (facet.kind === 'uptime-sla'
                      || facet.kind === 'data-backup-export')
                    ? /\bbackup photographer\b[^.]*|\bbattery kitni dair\b[^.]*|\bexact tafseel team confirm kar degi\b[^.]*|\bguarantee ki muddat\b[^.]*|\bguarantee period is not listed\b[^.]*|\bgaranti yahan listed nahi hai\b[^.]*|\bsla credits\b[^.]*\b(listed nahi|not listed)\b[^.]*/i
                    : facet.kind === 'onboarding-training'
                      ? /\bteam training ke baray mein ye listed hai\b[^.]*|\buse it for documentation\b[^.]*|\bai training data\b[^.]*|\bno native shopify\b[^.]*|\btraining [^.]*is not in the listed details\b[^.]*/i
                      : facet.kind === 'support-hours'
                        && !/\b(response time|jawab kitni der|reply kitni der)\b/i.test(message)
                        ? /\bsupport response time\b[^.]*|\bno native shopify\b[^.]*/i
                        : facet.kind === 'address-change'
                          && !/\bsize\b/i.test(message)
                          ? /\bsize ya order change karne ka listed tareeqa\b[^.]*/i
                          : facet.kind === 'custom-order'
                            ? /\bshipping charge\b[^.]*|\bsize yahan listed nahi hai, is liye main exact fit\b[^.]*|\bexact fit ka wada nahi kar sakta\b[^.]*|\bteam se size confirm karwa dun\b[^.]*|\bduration \(kitna time lagta hai\) yahan listed nahi\b[^.]*/i
                            : facet.kind === 'weekend-emergency'
                              ? /\bweekend par dispatch\b[^.]*|\bbooking ka listed tareeqa\b[^.]*/i
                              : (facet.kind === 'monogram-embroidery'
                                  || facet.kind === 'alterations')
                                && !/\b(material|fabric|skin|kapra kis|kis cheez)\b/i.test(message)
                                ? /\bmaterial aur skin safety\b[^.]*|\bproduct ka naam bata dein\b[^.]*/i
                                : facet.kind === 'xray-records-transfer'
                                  && !/\bchiropractor\b/i.test(message)
                                  ? /\bchiropractor\b[^.]*/i
                                  // Brain0253: the named-vendor
                                  // sentence beside a generic
                                  // CRM ask, and the content-
                                  // migration chunk beside a
                                  // conversation-migration ask,
                                  // are misbinds — stripped, the
                                  // facet answers by name.
                                  : facet.kind === 'crm-integration'
                                    && /\bcrm\b/i.test(message)
                                    && !/\b(hubspot|salesforce|pipedrive|zoho)\b/i.test(message)
                                    ? /\bno native hubspot\b[^.]*/i
                                    // Brain0353: material/skin
                                  // misbind + unasked shipping
                                  // charge beside a stain ask
                                  // (no genuine material/shipping
                                  // ask) are never answers.
                                  : facet.kind === 'stain-cleaning'
                                    && !/\b(kis cheez se bani|made of|composition|shipping|delivery charge)\b/i.test(message)
                                    ? /\bfabric\/material ki tafseel\b[^.]*|\bmaterial aur skin safety\b[^.]*|\bfabric sofa (ka|ke) material\b[^.]*|\bmaterial ke baray mein\b[^.]*\bstain[^.]*|\bshipping charge\b[^.]*|\bproduct page ya team se confirm\b[^.]*/i
                                  : facet.kind === 'migration-help'
                                      && /\bconversations?\b/i.test(message)
                                      ? /\bmigration\/switch ke baray mein ye listed hai:[^.]*(?:content migration|documentation)[^.]*|\buse it for documentation\b[^.]*|\bcontent migration\b[^.]*/i
                                      : null;
    // Brain2153 unbound half: one city's listed time (or a
    // bare estimate naming neither city) does not address a
    // two-city compare — every asked city binds its own
    // line or the city-wise decline completes below.
    const askedCities2153 = facet.kind === 'delivery-city-compare'
      ? cityNames(message) : [];
    const cityCompareAddressed2153 = askedCities2153.length < 2
      || /\b(city[- ]?wise|sheher ke hisab se)\b[^.]{0,90}\b(listed nahi|not listed)\b/i.test(body)
      || askedCities2153.every((c) => body.split('\n')
        .flatMap((line) => line.split(/(?<=[.!?])\s+/).filter(Boolean))
        .some((sent) =>
        sent.toLowerCase().includes(c.toLowerCase())
        && /(\d|listed nahi|not listed)/.test(sent)));
    const unbound2153 = facet.kind === 'delivery-city-compare'
      && askedCities2153.length >= 2 && !cityCompareAddressed2153;
    // Brain1453 misparse strip: an address decline beside a
    // handoff ask (no genuine address ask) or a restock
    // decline beside a tracking ask (no genuine restock
    // ask) is never an answer — strip it even when the
    // facet half is otherwise addressed.
    const misparseStrip1453 = (!!misparseStripRe2153
        && misparseStripRe2153.test(body))
      || (!!facet.stripDecline
      && ((facet.kind === 'human-handoff'
          && /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b/i.test(body)
          && !/\b(address|location|kahan hai|shop ka pata|office ka pata|aapka pata|apka pata)\b/i.test(message))
        || (facet.kind === 'order-tracking'
          && facet.stripDecline.test(body)
          && !/\b(restock\w*|stock|back in stock|out of stock)\b/i.test(message))
        // Compound1653: an address/location decline beside a
        // gift-to-recipient ask (no genuine shop-address ask)
        // is the same misparse — strip it, the recipient
        // facet answers its half by name.
        || (facet.kind === 'gift-recipient-delivery'
          && /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b/i.test(body)
          && !/\b(shop ka pata|office ka pata|aapka pata|apka pata|your address|shop address|store address|address kya hai)\b/i.test(message))));
    // Compound1753: a standard warranty-years quote does
    // not address an extended-warranty ask when a listed
    // extended-warranty line exists and the body never
    // names it — the extended line binds instead. With no
    // extended line listed, the quoted listed years (the
    // 2-year line) address the ask as listed warranty.
    const extendedUnit1753 = facet.kind === 'extended-warranty'
      ? kbUnits(kb).find((u) => !/\?/.test(u)
        && /\bextended warranty\b/i.test(u)
        && /\b(years?|saal|cover|extends?)\b/i.test(u))
      : undefined;
    const extendedUnbound1753 = !!extendedUnit1753
      && !/\bextended warranty\b/i.test(body);
    // Compound1853 unbound halves: a facet answered in one
    // shape does not address the asked sub-half when listed
    // substance for that sub-half exists (team seats beside
    // a roles answer, separate-agent beside workspaces), or
    // when the sub-half was asked and never named (wrap
    // charge beside a wrap quote, insurance papers beside a
    // generic insurance decline, upstairs extra charge
    // beside the standard delivery charge, slip beside a
    // price-tag-only decline). The sub-half completes below
    // by name; the generic/template sentence is stripped.
    const accessContext1853 = /\b(manzil|floor|lift|stairs|seedhiyan|upstairs|room tak|kamre tak|room of choice)\b/i
      .test(message);
    const bodySentences1853 = body.split('\n').flatMap((line) =>
      line.split(/(?<=[.!?])\s+/).filter(Boolean));
    const seatsUnit1853 = facet.kind === 'team-login-seats'
      ? kbUnits(kb).find((u) => !/\?/.test(u)
        && /\b(team seats?|team members? log|own login|separate logins?|\d+\s*team members?)\b/i.test(u))
      : undefined;
    const separateAgentUnit1853 = facet.kind === 'per-website-agent'
      ? kbUnits(kb).find((u) => !/\?/.test(u)
        && (/\bseparate agent\b/i.test(u)
          || /\bagent\b[^.]{0,60}\b(each|every|per)\s+(website|site|brand)\b/i.test(u)))
      : undefined;
    const wrapChargeAsked1853 = facet.kind === 'gift-wrap'
      && /\b(charge|charges|fee|fees|cost|price|kitna|kitni|how much|free|paid)\b/i.test(message);
    const wrapChargeAddressed1853 = bodySentences1853.some((s) =>
      /\bgift[-\s]?wrap\w*\b/i.test(s)
      && /\b(free ya paid|neither free nor paid|free|paid|charges?|fee|cost|included|eur|gbp|usd|aud|\$|€|£)\b/i.test(s)
      && !/^\s*team se confirm\b/i.test(s));
    const insurancePapersAsked1853 = facet.kind === 'insurance'
      && /\b(papers?|documents?|forms?|kagaz\w*)\b/i.test(message);
    // An echo decline naming papers ("insurance claim
    // papers bana yahan listed nahi") does not address the
    // papers half — only a clean papers sentence does.
    const insurancePapersAddressed1853 = bodySentences1853.some((s) =>
      /\b(papers?|documents?)\b/i.test(s)
      && /\b(bana dete hain ya nahi|are prepared|prepare|prepared|provided|available|listed hai|papers\/documents)\b/i.test(s));
    const extraBound1853 = bodySentences1853.some((s) =>
      /\b(extra|additional|separate|alag)\s+(charge|charges|fee|fees)\b/i.test(s)
      && (/\b(upstairs|floor|manzil|lift|stairs|seedhiyan|room)\b/i.test(s)
        || /\b(listed nahi|not listed|no extra charge)\b/i.test(s)));
    // Compound1953 unbound halves: a price-match decline
    // that never names the asked proof, and a base-warranty
    // years quote beside an extended-availability ask that
    // never names extended cover, do not address those
    // sub-halves — they complete below by name.
    const proofAsked1953 = facet.kind === 'price-match'
      && /\b(proof|screenshot)\b/i.test(message);
    const proofAddressed1953 = bodySentences1853.some((s) =>
      /\bprice[-\s]?match\w*\b/i.test(s)
      && /\b(proof|screenshot)\b/i.test(s)
      && !/\b(effective|effectiveness|percentage)\b/i.test(s));
    const extendedAvailAsked1953 = facet.kind === 'extended-warranty'
      // Brain0653: "extended warranty mil sakti hai kya" /
      // "can I get an extended warranty" is the same
      // availability ask — the base 2-year quote alone
      // never addresses it.
      && /\b(milti|milta|mil sakti|mil sakta|available|ho sakti|ho sakta|extend ho|offered|can i get|get an extended|add an extended)\b/i.test(message)
      && !/\b(kitne saal|how many years)\b/i.test(message);
    // Brain2353: an echo decline ("hamari office kaam
    // remote yahan listed nahi") never addresses the
    // on-site/remote half — the clean labelled decline
    // completes and the echo strips via stripDecline.
    // Brain2353: an export quote does not address the
    // backup sub-half (and vice versa) — the unlisted
    // sub-half completes by name beside the quote.
    const backupExportUnbound2353 = facet.kind === 'data-backup-export'
      && ((/\bbackup\b/i.test(message)
          && !/\bbackups?\b[^.]{0,90}\b(daily|kept for|listed nahi|not listed)\b/i.test(body))
        || (/\bexport\b/i.test(message)
          && !/\bexport\b[^.]{0,90}\b(leads?|conversations?|data|listed nahi|not listed)\b/i.test(body)));
    const remoteEcho2353 = facet.kind === 'remote-delivery'
      && /\b(hamari office kaam|office kaam sab|office kaam remote)\b[^.]{0,70}\b(listed nahi|not listed)\b/i.test(body)
      && !/\b(remote\/onsite (work|delivery) mode|onsite-vs-remote)\b/i.test(body);
    // Brain0053: a generic group-booking decline that never
    // names private dining does not address a private-
    // dining ask — the private-dining capacity decline
    // completes by name (generic sentence stripped below).
    const privateDiningUnbound0053 = facet.kind === 'group-booking'
      && /\bprivate (dining|room|area)\b/i.test(message)
      && !/\bprivate (dining|room|area)\b/i.test(body);
    // Brain1253: same class for a table request — a generic
    // group-capacity decline that never names the table
    // does not address "table for eight people".
    const tableUnbound1253 = facet.kind === 'group-booking'
      && /\btable\b/i.test(message)
      && !/\btable\b/i.test(body);
    // Brain0153: a claim-process half never named in the
    // body (base warranty quote only) completes by name.
    const extendedClaimUnbound0153 = facet.kind === 'extended-warranty'
      && /\bclaim\b/i.test(message)
      && !/\bclaim\b/i.test(body);
    // Brain0253: a generic CRM ask answered only by a
    // named-vendor sentence ("No native HubSpot, Salesforce
    // … integration") never names the CRM half — it
    // completes by name. A named-CRM ask keeps that answer.
    const crmUnbound0253 = facet.kind === 'crm-integration'
      && /\bcrm\b/i.test(message)
      && !/\bcrm\b/i.test(body);
    // Brain0253: a content/documentation migration chunk
    // never addresses conversation migration.
    const convMigrationUnbound0253 = facet.kind === 'migration-help'
      && /\bconversations?\b/i.test(message)
      && !/\bconversations?\b[^.]{0,90}\b(migrat\w*|import\w*)\b/i.test(body);
    // Brain0353: a bare gift-card availability decline never
    // names an asked balance check; a stain quote framed
    // as material composition never addresses stain
    // cleaning (the clean quote replaces it, strip below).
    const giftBalanceUnbound0353 = facet.kind === 'gift-card'
      && /\bbalance\b/i.test(message)
      && !/\bbalance\b/i.test(body);
    const stainFramingUnbound0353 = facet.kind === 'stain-cleaning'
      && /\bmaterial ke baray mein\b[^.]*\bstain/i.test(body);
    // Brain0353: a takeover sentence ("team member agent
    // inbox se conversation take over kar sakta hai") never
    // names asked handoff availability hours — the hours
    // half completes by name beside it (quote or decline).
    const handoffHoursUnbound0353 = facet.kind === 'human-handoff'
      && /\b(kis time|kab|available|hours?|timing|what time|when)\b/i.test(message)
      && !bodySentences1853.some((sent) =>
        /\b(handoff|human agent)\b/i.test(sent)
        && /\b(\d\s*(am|pm)|hours?|listed nahi|not listed)\b/i.test(sent));
    // Brain0453 unbound halves: a wrong-size exchange
    // window never addresses a return-window ask (return
    // days complete by name, quoted only from a returns
    // line); a warranty extension OPTION ask ("extend
    // karne ka option hai kya aur kitne saal tak") is never
    // answered by the base 2-year quote alone; a
    // subscription decline trailing a shipping/tracking/
    // options dump is replaced by the clean named decline.
    const returnWindowUnbound0453 = facet.kind === 'returns-window'
      && /\breturns?\b/i.test(message)
      && !/\bexchange\b/i.test(message)
      && !bodySentences1853.some((sent) =>
        /\breturns?\b/i.test(sent)
        && !/\bexchange\b/i.test(sent)
        && /\b(\d+\s*(days?|din)|listed nahi|not listed|accepted within)\b/i.test(sent));
    const extendedOptionUnbound0453 = facet.kind === 'extended-warranty'
      && /\b(extend karne ka option|extension option|extend.*option hai|option hai kya)\b/i.test(message)
      && !extendedUnit1753
      && !/\bextended warranty\b|\bwarranty extension\b/i.test(body);
    const subscriptionDumpUnbound0453 = facet.kind === 'subscription-option'
      && /\b(shipping free hai|tracking bhi listed|listed options ye hain|australia mein shipping|shipping is free in australia|tracking after dispatch)\b/i.test(body);
    const platformEchoOnly0553 = facet.kind === 'platform-compatibility'
      && /\b(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce)\s+(ilawa|ke ilawa|besides|apart from)\s+(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce)\b[^.]*\b(listed nahi|not listed)\b/i.test(body)
      && !bodySentences1853.some((sent) =>
        /\b(compatibility|native app|native plugin|embed snippet)\b/i.test(sent)
        && !/\bilawa\b/i.test(sent));
    const weekendEmergencyFraming0553 = facet.kind === 'weekend-emergency'
      && !/\bemergenc\w*|out[- ]of[- ]hours\b/i.test(message)
      && /\bweekend\b[^.]*\bemergency\b[^.]*\b(listed nahi|not listed)\b/i.test(body)
      && !/\bweekend appointments? are available\b|\bweekend appointment availability\b/i.test(body);
    const weekendEcho0553 = facet.kind === 'weekend-emergency'
      && /\bweekend appointments is not in the listed details\b/i.test(body);
    // Brain0653: a payment-plan sentence garbled with
    // pet-insurance/surgery-estimate terms (never asked)
    // does not address the installments half — stripping
    // the garble must complete the half clean (quote when
    // listed, else named decline), never leave it dropped.
    const installmentsGarbleUnbound0653 = facet.kind === 'installments'
      && !/\b(insurance|surgery|operation)\b/i.test(message)
      && /\b(pet insurance|surgery estimate)\b/i.test(body);
    // Brain0753: an echo-only installments decline
    // ("afterpay layaway yahan listed nahi hai") with no
    // clean installments sentence does not address the
    // half — the clean named decline completes and the
    // echo strips above. A clean qist/installments
    // sentence beside the echo keeps addressed (echo
    // strips, no duplicate completion).
    const installmentsEchoUnbound0753 = facet.kind === 'installments'
      && /\b(afterpay layaway|monthly financing installments|afterpay ya layaway)\b[^.]*\b(listed nahi|not listed)\b/i.test(body)
      && !/\b(qistoon|qist\/installment|payment in installments|installments mein payment|monthly financing\/installments par lena|afterpay\/layaway par lena)\b/i.test(body);
    // Brain0953: quoting only one plan (Free $0) beside a
    // plans/prices ask does not address it when the KB
    // lists more plan records — every listed plan completes.
    // Brain1153: plan names bind in BOTH record shapes —
    // "Starter plan $29/month" and the list shape "Starter
    // $29/month" — and a not-listed preamble beside a
    // partial list never suppresses completion (the decline
    // strips, every listed plan completes).
    const planNames0953 = (t: string) => new Set([
      ...[...t.matchAll(/\b(\w+) plan\b[^.]{0,40}(?:\$|£|€|usd|gbp|eur)\s?\d/gi)]
        .map((m) => m[1].toLowerCase()),
      ...[...t.matchAll(/\b(\w+)\s+(?:\$|£|€|usd|gbp|eur)\s?\d[\d.,]*\s*\/\s*month\b/gi)]
        .map((m) => m[1].toLowerCase()),
      // "Free plan at $0/month" — grammar words are never
      // plan names (they made every answered list look
      // incomplete and duplicated it).
    ].filter((n) => !/^(at|is|are|the|per|from|only|now|plan|plans|month|monthly|price|pricing)$/.test(n)));
    const kbPlanPrices0953 = facet.kind === 'plan-pricing'
      ? planNames0953(kbUnits(kb).filter((u) => !/\?/.test(u)
        && facet.kbEvidence!.test(u)
        && !/\/year|per year|yearly/i.test(u)).join(' ')) : new Set<string>();
    const bodyPlanPrices0953 = facet.kind === 'plan-pricing'
      ? planNames0953(body) : new Set<string>();
    const planPricingUnbound0953 = facet.kind === 'plan-pricing'
      && [...kbPlanPrices0953].some((n) => !bodyPlanPrices0953.has(n));
    // Brain1153: KB lists add-to-cart/bought tracking
    // signals but the body declines them (or never states
    // them positively) — the signals half is unbound even
    // when page/time detail is addressed; completion quotes
    // the listed signals record and strips the decline.
    const visitorSignalsUnbound1153 = facet.kind === 'visitor-tracking-detail'
      && /\b(features?|kaise kaam|how does|add[- ]to[- ]cart|bought|purchase)\b/i.test(message)
      && /\badd[- ]to[- ]cart\b/i.test(kb)
      && /\b(bought|purchases?)\b/i.test(kb)
      && (!/\badd[- ]to[- ]cart\b/i.test(body)
        || /\b(add[- ]to[- ]cart|bought)(?:\s*\([^)]*\))?\s+signals?\b[^.]{0,90}\b(listed nahi|not listed)\b/i.test(body));
    const unbound1953 =
      planPricingUnbound0953
      || visitorSignalsUnbound1153
      || installmentsEchoUnbound0753
      || installmentsGarbleUnbound0653
      || weekendEcho0553
      || platformEchoOnly0553
      || weekendEmergencyFraming0553
      || returnWindowUnbound0453
      || extendedOptionUnbound0453
      || subscriptionDumpUnbound0453
      || giftBalanceUnbound0353
      || stainFramingUnbound0353
      || handoffHoursUnbound0353
      || crmUnbound0253
      || convMigrationUnbound0253
      || extendedClaimUnbound0153
      || privateDiningUnbound0053
      || tableUnbound1253
      || backupExportUnbound2353
      || remoteEcho2353
      || (proofAsked1953 && !proofAddressed1953)
      || (extendedAvailAsked1953 && !extendedUnit1753
        && !/\bextended warranty\b|\bwarranty extend\b/i.test(body));
    const unbound1853 =
      (facet.kind === 'team-login-seats' && !!seatsUnit1853
        && !/\b(team seats?|log in|login|\d+\s*team members?)\b/i.test(body))
      || (facet.kind === 'per-website-agent' && !!separateAgentUnit1853
        && !/\b(separate agent|alag agent|agent for each website)\b/i.test(body))
      || (wrapChargeAsked1853 && !wrapChargeAddressed1853)
      || (insurancePapersAsked1853 && !insurancePapersAddressed1853)
      || (facet.kind === 'extra-charge' && accessContext1853
        && !extraBound1853)
      || (facet.kind === 'gift-price-tag'
        && /\b(slip|parchi)\b/i.test(message)
        && !/\b(slip|parchi)\b/i.test(body));
    // A wrap ask with no charge half keeps its bare
    // availability answer/decline as addressed.
    const addressed1853 = facet.addressed.test(body)
      || (facet.kind === 'gift-wrap' && !wrapChargeAsked1853
        && /\bgift[-\s]?wrap\w*\b[^.]{0,80}\b(listed nahi|not listed|available|listed hai)\b/i.test(body));
    // Compound1853 answered+decline contradiction (generic):
    // a facet answered positively in the body is never also
    // declined for the same facet — the echo/generic decline
    // sentence is stripped, the positive answer stays, and
    // no duplicate evidence quote is appended. A decline
    // naming a distinct sub-half (claim window, charge,
    // expiry, papers…) the positive sentence never mentions
    // is not a contradiction and stays.
    const declineMarkers1853 = /\b(listed nahi|not listed|wada nahi|cannot promise|can not promise|andaza nahi lagaunga|will not guess)\b/i;
    const positiveAddressed1853 = bodySentences1853.some((s) =>
      facet.addressed.test(s) && !declineMarkers1853.test(s));
    // Brain1153: add-to-cart/bought signals are a distinct
    // sub-half of visitor tracking — an honest signals
    // decline beside page/time detail stays when the KB
    // does not list them (only the false decline strips,
    // via the signals-unbound completion above).
    const subHalf1853 = /\b(claim window|expiry|papers?|documents?|window|seats?|login|add[- ]to[- ]cart|bought)\b/i;
    const contradictionDeclines1853 = positiveAddressed1853
      && facet.stripDecline
      ? bodySentences1853.filter((s) => facet.stripDecline!.test(s)
        && declineMarkers1853.test(s)
        && !(subHalf1853.test(s)
          && !bodySentences1853.some((p) =>
            facet.addressed.test(p) && !declineMarkers1853.test(p)
            && subHalf1853.test(p)
            && (p.match(subHalf1853)?.[1]?.toLowerCase()
              === s.match(subHalf1853)?.[1]?.toLowerCase()))))
      : [];
    if (addressed1853 && !extendedUnbound1753 && !unbound1853
      && !unbound1953 && !unbound2153
      && (positiveAddressed1853 || !falseDecline1353)) {
      if (contradictionDeclines1853.length) {
        const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out.push({
          kind: facet.kind, text: '', firstClause: false,
          strip: new RegExp(
            contradictionDeclines1853.map(esc).join('|'), 'i'),
        });
      } else if (misparseStrip1453) {
        out.push({
          kind: facet.kind, text: '', firstClause: false,
          strip: misparseStripRe2153
            || (facet.kind === 'human-handoff'
              ? /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b/i
              : facet.stripDecline),
        });
      }
      continue;
    }
    // Delivery/battery/warranty/returns lengths are their own
    // facets, never the session-duration facet.
    if (facet.kind === 'duration'
      && /\b(delivery|shipping|dispatch|battery|backup|warranty|guarantee|returns?|exchange|chalti|chalta)\b/i
        .test(clauses[clauseIdx] || '')) continue;
    // Compound2053: pickup ready-time and repair timeframe
    // clauses are those facets' halves, never a generic
    // session duration ("pickup mein kitna time lagta hai"
    // -> "Duration yahan listed nahi hai").
    if (facet.kind === 'duration'
      && /\b(pickup|pick up|collection|take[- ]?away|repair|kharab)\b/i
        .test(clauses[clauseIdx] || '')) continue;
    // Brain1653: an effect-duration clause ("thandak kitni
    // dair rehti hai") is the effect facet, never the
    // generic session-duration facet — completing both
    // deduped the named effect decline away.
    if (facet.kind === 'duration'
      && /\b(thandak|cooling|effect|asar|stays? cool)\b/i
        .test(clauses[clauseIdx] || '')) continue;
    // Compound1553: "how long is my data kept" beside a
    // cancellation fee is data retention, never the
    // session-duration facet (it quoted setup time live).
    if (facet.kind === 'duration'
      && /\b(data|retention|delete|deletion|cancel\w*)\b/i
        .test(clauses[clauseIdx] || '')) continue;
    // Compound1153: a bare "kitne din" clause is delivery
    // lead time only when the ask carries delivery context;
    // exchange/returns/warranty day counts keep their own
    // facets and never gain a delivery-days decline.
    if (facet.kind === 'delivery-days'
      && (!/\b(delivery|shipping|dispatch|parcel|order|custom|bespoke|marzi ke size|banwa)\b/i.test(message)
        || (/\b(exchange|returns?|refund|warranty|guarantee)\b/i.test(message)
          && !/\b(delivery|shipping|dispatch)\b/i.test(message)))) continue;
    let text: string | null = evidence1353 || assemblyEvidence
      || (remoteWorkEvidence2053
        ? (() => {
          const clean = remoteWorkEvidence2053
            .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
          return /[.!?]$/.test(clean) ? clean : `${clean}.`;
        })()
        : null);
    if (text) {
      // Fabric/dry-clean listed substance quoted verbatim.
    } else if (facet.kind === 'team-size') {
      // The asked noun binds its own record: plan seat counts
      // ("Starter plan 5 team members") are NOT the company's
      // engineer/employee count and must never answer it.
      const noun = /\bengineers?\b/i.test(message) ? 'engineers?'
        : /\bemployees?\b/i.test(message) ? 'employees?'
        : '(?:staff|team members?|people|consultants?|specialists?|experts?|professionals?)';
      const unit = kbUnits(kb).find((u) =>
        new RegExp(`\\b\\d[\\d,]*\\+?\\s*${noun}\\b`, 'i').test(u)
        && !/\bplan\b/i.test(u) && !/\?/.test(u));
      if (unit) text = /[.!?]$/.test(unit) ? unit : `${unit}.`;
    } else if (facet.kind === 'duration') {
      // The named record's own length line binds: a unit with
      // a duration quantity that either names a subject word
      // from the ask ("strategy session lasts one hour") or
      // sits inside the record block beside its Price: line
      // (seeded shape: title / Price: USD 150 / Details: One
      // hour video call…). A sibling record's length, a
      // delivery estimate or a battery line never binds.
      const units = kbUnits(kb);
      const durQty = /\b(one|two|three|four|five|six|half|\d+(?:\.\d+)?)\s*-?\s*(hours?|hrs?|minutes?|mins?)\b/i;
      const subject = subjectWords(message)
        .filter((w) => w.length >= 4
          && !/^(duration|session|consultation|appointment|class|call|meeting|treatment|price|book|booking)$/.test(w));
      for (let i = 0; i < units.length && !text; i += 1) {
        const unit = units[i];
        if (!durQty.test(unit) || /\?/.test(unit)) continue;
        if (/\b(delivery|shipping|dispatch|battery|warranty|returns?)\b/i.test(unit)) continue;
        const neighbours = [units[i - 3], units[i - 2], units[i - 1],
          unit, units[i + 1]].filter(Boolean).join(' ');
        // A named subject binds only its own record: the
        // sibling Discovery Call's "Free 30 minute" Details
        // line must never answer a strategy-session duration
        // ask. The bare Details-beside-Price shape binds only
        // when the ask names no subject at all.
        const ownRecord = subject.length
          ? subject.some((w) => overlap(neighbours, [w]) > 0)
          : (/^details\s*:/i.test(unit)
            && [units[i - 1], units[i - 2]].some((u) => u && /^price\s*:/i.test(u)));
        if (!ownRecord) continue;
        const clean = unit
          .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = ru
          ? `Duration listed ye hai: ${/[.!?]$/.test(clean) ? clean : `${clean}.`}`
          : `The listed duration: ${/[.!?]$/.test(clean) ? clean : `${clean}.`}`;
      }
    } else if (facet.kind === 'plan-pricing') {
      // Brain0953: quote EVERY plan/price record in the KB
      // verbatim — whatever names/values the tenant lists,
      // never a hardcoded ladder, never Free-only.
      const seen0953 = new Set<string>();
      const candidateUnits1153 = kbUnits(kb).filter((u) => {
        if (/\?/.test(u) || !facet.kbEvidence!.test(u)) return false;
        if (/\/year|per year|yearly/i.test(u)
          && !/\b(yearly|annual|per year)\b/i.test(message)) return false;
        const key = u.toLowerCase().replace(/\s+/g, ' ').trim();
        if (seen0953.has(key)) return false;
        seen0953.add(key);
        return true;
      });
      // Brain1153: one ladder only — a KB carrying two plan
      // ladders (tenant records + a supplement/stale list)
      // quoted both, contradicting itself. Last record for
      // a plan name wins; a unit re-pricing a plan against
      // the final map, or repeating only already-quoted
      // plans, never quotes.
      const planAmounts1153 = (u: string) => [
        ...u.matchAll(/\b(\w+)(?:\s+plan)?\s+(?:at\s+)?(?:\$|£|€|usd|gbp|eur)\s?(\d[\d.,]*)/gi),
      ].map((m) => [m[1].toLowerCase(), m[2]] as const)
        .filter(([n]) => !/^(at|is|are|the|per|from|only|now|plan|plans|month|monthly|price|pricing)$/.test(n));
      const finalPlan1153 = new Map<string, string>();
      for (const u of candidateUnits1153) {
        for (const [n, a] of planAmounts1153(u)) finalPlan1153.set(n, a);
      }
      // A multi-plan list unit conflicting with single-plan
      // sentence records is the stale/supplement ladder —
      // sentence records win regardless of corpus order
      // (joined corpora duplicate both in either order).
      const sentencePlan1153 = new Map<string, string>();
      for (const u of candidateUnits1153) {
        const amounts = planAmounts1153(u);
        if (amounts.length === 1) sentencePlan1153.set(amounts[0][0], amounts[0][1]);
      }
      for (const [n, a] of sentencePlan1153) finalPlan1153.set(n, a);
      const quotedPlan1153 = new Set<string>();
      const units = candidateUnits1153.filter((u) => {
        const amounts = planAmounts1153(u);
        if (!amounts.length) return true;
        if (amounts.some(([n, a]) => finalPlan1153.get(n) !== a)) return false;
        if (amounts.every(([n]) => quotedPlan1153.has(n))) return false;
        amounts.forEach(([n]) => quotedPlan1153.add(n));
        return true;
      });
      if (units.length) {
        const quoted = units.map((u) => {
          const clean = u.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
          return /[.!?]$/.test(clean) ? clean : `${clean}.`;
        }).join(' ');
        text = ru ? `Plans aur monthly prices listed ye hain: ${quoted}`
          : `The listed plans and monthly prices are: ${quoted}`;
      }
    } else if (facet.kind === 'retainer') {
      // Brain0953: a listed monthly/retainer-like service
      // answers the retainer ask with its own name and the
      // price record beside it — never a false decline.
      const units = kbUnits(kb);
      const idx = units.findIndex((u) => !/\?/.test(u)
        && facet.kbEvidence!.test(u));
      if (idx >= 0) {
        const clean = units[idx]
          .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const priceUnit = [units[idx + 1], units[idx + 2]]
          .find((u) => u && /^price\s*:/i.test(u) && MONEY_RE.test(u));
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        text = priceUnit
          ? (ru
            ? `Monthly retainer ke tor par listed ye hai: ${quoted} ${priceUnit.replace(/\s+/g, ' ').trim()}.`
            : `Listed as a monthly retainer-style service: ${quoted} ${priceUnit.replace(/\s+/g, ' ').trim()}.`)
          : quoted;
      }
    } else if (facet.kind === 'email') {
      const email = kb.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0];
      if (email) text = ru ? `Listed email ye hai: ${email}.` : `The listed email is ${email}.`;
    } else if (facet.kind === 'platform-compatibility') {
      // Compound1553: a listed platform line answers only
      // the platforms it names — quote it for those, decline
      // any asked platform it does not name, never imply
      // the unnamed one works.
      const askedNames = platformNames(message);
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && platformNames(u).some((n) => askedNames.includes(n))
        && /\b(works|supported|support|install\w*|snippet|plugin|compatible|available)\b/i.test(u));
      if (unit) {
        const listedNames = platformNames(unit);
        const missing = askedNames.filter((n) => !listedNames.includes(n));
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        text = missing.length
          ? `${quoted} ${ru
            ? `${missing.join('/')} compatibility yahan listed nahi hai, is liye main us ka wada nahi kar sakta.`
            : `${missing.join('/')} compatibility is not listed here, so I cannot promise it.`}`
          : quoted;
      }
    } else if (facet.kind === 'return-collection') {
      // Brain1653: the listed returns policy rides beside
      // the collection answer exactly once — quoted here
      // only when the body does not already carry it, so a
      // duplicate return line never ships. Collection
      // itself quotes its listed line or declines by name.
      const collectUnit = kbUnits(kb).find((u) =>
        facet.kbEvidence!.test(u) && !/\?/.test(u));
      const returnsUnit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\breturns?\b[^.]{0,90}\b(accepted|within|\d+\s*(days?|din)|policy)\b/i.test(u)
        && !facet.kbEvidence!.test(u));
      const parts: string[] = [];
      if (returnsUnit
        && !/\breturns? (are )?accepted\b|\b\d+\s*(days?|din)\b[^.]{0,50}\breturns?\b/i.test(body)) {
        const clean = returnsUnit
          .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        parts.push(ru
          ? `Returns ke baray mein listed ye hai: ${quoted}`
          : `On returns, this is listed: ${quoted}`);
      }
      if (collectUnit) {
        const clean = collectUnit
          .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        parts.push(/[.!?]$/.test(clean) ? clean : `${clean}.`);
      } else {
        parts.push(ru ? facet.declineRu(message) : facet.declineEn(message));
      }
      text = parts.join(' ');
    } else if (facet.kind === 'size-by-measurement') {
      // Brain1753: the chart row and the between-sizes
      // guidance are separate listed units — quote both so
      // neither half (which size for the measurement, larger
      // or smaller between sizes) is dropped.
      const units = kbUnits(kb)
        .filter((u) => facet.kbEvidence!.test(u) && !/\?/.test(u))
        .slice(0, 2);
      if (units.length) {
        text = units.map((u) => {
          const clean = u
            .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
          return /[.!?]$/.test(clean) ? clean : `${clean}.`;
        }).join(' ');
      }
    } else if (facet.kind === 'crm-integration') {
      // Brain0253: a generic CRM ask binds only a unit
      // naming CRM; a named-vendor ask binds a unit naming
      // that vendor. A "No native HubSpot…" vendor sentence
      // never quotes as the generic CRM answer — the half
      // declines by its CRM name instead.
      const namedVendor = message.match(
        /\b(hubspot|salesforce|pipedrive|zoho)\b/i)?.[1]?.toLowerCase();
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && facet.kbEvidence!.test(u)
        && (namedVendor
          ? new RegExp(`\\b${namedVendor}\\b`, 'i').test(u)
          : /\bcrm\b/i.test(u)));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'price-match') {
      // Brain1753: a listed price-match policy quotes; a
      // claim window it does not state is declined beside
      // it by name, never silently dropped.
      const unit = kbUnits(kb).find((u) =>
        facet.kbEvidence!.test(u) && !/\?/.test(u));
      if (unit) {
        const clean = unit
          .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        const windowAsked = /\b(claim|kitne din|within|window)\b/i.test(message);
        const windowStated = /\bwithin \d+ (days|din)\b|\bclaim window\b/i.test(clean);
        // Compound1953: a listed policy that never states
        // the proof needed declines the proof half beside
        // the quote, never silently dropped.
        const proofAsked = /\b(proof|screenshot)\b/i.test(message);
        const proofStated = /\b(proof|screenshot|link)\b/i.test(clean);
        text = proofAsked && !proofStated
          ? `${quoted} ${ru
            ? 'Us ke liye kya proof chahiye hoga, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.'
            : 'What proof is needed for it is not listed here, so I will not guess it.'}`
          : windowAsked && !windowStated
            ? `${quoted} ${ru
              ? 'Claim window (kitne din ke andar claim karna hota hai) yahan listed nahi hai, is liye main andaza nahi lagaunga.'
              : 'The claim window (within how many days you must claim) is not listed here, so I will not guess it.'}`
            : quoted;
      }
    } else if (facet.kind === 'extended-warranty') {
      // Compound1753: bind the listed extended-warranty
      // line first; with none listed, quote the listed
      // warranty-years line labelled as listed warranty —
      // never re-labelled as extended cover.
      const unit = extendedUnit1753 || kbUnits(kb).find((u) =>
        !/\?/.test(u)
        && (/\bwarranty\b[^.]{0,80}\b\d+\s*[- ]?(years?|saal)\b/i.test(u)
          || /\b\d+\s*[- ]?year warranty\b/i.test(u)));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        // Compound1953: no extended line listed beside an
        // availability ask — decline extended by name; the
        // base years quote rides only when the body does
        // not already carry it (never duplicated, never
        // re-labelled as extended cover).
        // Brain0153: a claim-process ask binds a listed
        // extended-warranty claim line, else declines the
        // claim by name — availability wording in another
        // clause ("installation service milti hai kya")
        // never re-labels it an availability ask.
        const claimAsked0153 = /\bclaim\b/i.test(message);
        const claimUnit0153 = claimAsked0153
          ? kbUnits(kb).find((u) => !/\?/.test(u)
            && /\bextended warranty\b/i.test(u)
            && /\b(claim|register|process)\b/i.test(u))
          : undefined;
        const availAsked = !claimAsked0153
          && (/\b(extend karne ka option|extension option|extend.*option hai|option hai kya)\b/i.test(message)
            || (/\b(milti|milta|mil sakti|mil sakta|available|ho sakti|ho sakta|extend ho|offered|can i get|get an extended|add an extended)\b/i.test(message)
              && !/\b(kitne saal|how many years)\b/i.test(message)));
        const alreadyQuoted = /\d+\s*[- ]?(year|saal)\b[^.]{0,48}\bwarranty\b|\bwarranty\b[^.]{0,64}\b\d+\s*(years?|saal)\b/i.test(body);
        const availDecline = ru
          ? 'Extended warranty milti hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
          : 'Whether extended warranty is available is not listed here, so I cannot promise it.';
        text = claimAsked0153
          ? (claimUnit0153
            ? (() => {
              const c = claimUnit0153.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
              return /[.!?]$/.test(c) ? c : `${c}.`;
            })()
            : (ru
              ? 'Extended warranty ka claim kaise karna hoga, ye yahan listed nahi hai, is liye main claim process ka andaza nahi lagaunga — team confirm kar degi.'
              : 'How to claim under the extended warranty is not listed here, so I will not guess the claim process — the team will confirm.'))
          : extendedUnit1753 ? quoted
          : availAsked
            ? (alreadyQuoted ? availDecline
              : `${availDecline} ${ru ? `Listed warranty ye hai: ${quoted}` : `The listed warranty is: ${quoted}`}`)
            : (ru ? `Listed warranty ye hai: ${quoted}`
              : `The listed warranty is: ${quoted}`);
      }
    } else if (facet.kind === 'team-login-seats'
      || facet.kind === 'per-website-agent') {
      // Compound1853: bind the asked sub-half's own listed
      // line first (seats/login, separate agent), else the
      // workspaces/team-roles line that answers it in shape.
      const unit = (facet.kind === 'team-login-seats'
        ? seatsUnit1853 : separateAgentUnit1853)
        || kbUnits(kb).find((u) => facet.kbEvidence!.test(u) && !/\?/.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'gift-wrap') {
      // Compound1853: quote the listed wrap line; a charge
      // it does not state is declined beside it by name. A
      // wrap quote already in the body is never duplicated —
      // only the missing charge half completes.
      const unit = kbUnits(kb).find((u) =>
        facet.kbEvidence!.test(u) && !/\?/.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        const chargeStated = /\b(free|paid|charges?|fee|cost|included|eur|gbp|usd|aud|\$|€|£)\b/i.test(clean)
          && MONEY_RE.test(clean) || /\b(free|no charge|included)\b/i.test(clean);
        const alreadyQuoted = /\bgift[-\s]?wrap\w*\b[^.]{0,80}\b(available|listed hai)\b/i.test(body);
        const chargeDecline = ru
          ? 'Gift wrapping ka charge kitna hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — free ya paid, dono listed nahi.'
          : 'The gift wrapping charge is not listed here, so I will not guess it — neither free nor paid is listed.';
        text = alreadyQuoted
          ? (wrapChargeAsked1853 && !chargeStated ? chargeDecline : quoted)
          : (wrapChargeAsked1853 && !chargeStated
            ? `${quoted} ${chargeDecline}` : quoted);
      }
    } else if (facet.kind === 'insurance') {
      // Compound1853: bind the claim-papers line first; a
      // generic insurance line quoted beside a papers ask
      // still declines the papers half by name.
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\b(insurance|health fund)\b/i.test(u)
        && /\b(papers?|documents?|forms?)\b/i.test(u))
        || kbUnits(kb).find((u) => facet.kbEvidence!.test(u) && !/\?/.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        text = insurancePapersAsked1853
          && !/\b(papers?|documents?)\b/i.test(clean)
          ? `${quoted} ${ru
            ? 'Insurance claim ke papers/documents bana dete hain ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'
            : 'Whether insurance claim papers/documents are prepared is not listed here, so I will not guess — the team will confirm.'}`
          : quoted;
      }
    } else if (facet.kind === 'extra-charge' && accessContext1853) {
      // Compound1853: only an access-scoped extra-charge
      // line (upstairs/floor/lift, or no-extra-charge for
      // upstairs) answers the floor extra-charge half; a
      // standard delivery charge or an unrelated extra
      // charge never binds — the half declines by name.
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\b(extra|additional|separate)\s+(charge|charges|fee|fees)\b|\bno extra charge\b/i.test(u)
        && /\b(upstairs|floor|manzil|lift|stairs|seedhiyan|room)\b/i.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'shipping-charges') {
      // Compound1653: a listed shipping charge answers only
      // the destination it is scoped to — "Free shipping
      // Australia-wide / Australian addresses only" never
      // answers UK shipping charges; the asked destination
      // is declined by name instead. An unscoped listed
      // charge, or one naming the asked destination, quotes.
      const dest = shippingDestination(message);
      const unit = kbUnits(kb).find((u) => {
        if (!facet.kbEvidence!.test(u) || /\?/.test(u)) return false;
        if (!dest) return true;
        const unitDest = shippingDestination(u);
        if (unitDest && unitDest !== dest) return false;
        if (/\bonly\b/i.test(u) && unitDest !== dest) return false;
        return true;
      });
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'delivery-radius') {
      // Compound2053: quote the listed delivery scope once;
      // an exact radius/distance the scope never states is
      // declined beside it. A scope already quoted in the
      // body is never duplicated — only the radius half
      // completes. A stated distance (km/miles) quotes alone.
      const unit = kbUnits(kb).find((u) =>
        facet.kbEvidence!.test(u) && !/\?/.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        const distanceStated = /\b\d+\s*(km|miles?|kilometres?|kilometers?)\b/i.test(clean);
        const scopeInBody = /\bdelivery within\b/i.test(body)
          || body.toLowerCase().includes(clean.toLowerCase().slice(0, 40));
        const radiusDecline = ru
          ? 'Home delivery kitni door tak hoti hai — exact delivery radius/distance yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.'
          : 'How far home delivery reaches — the exact delivery radius/distance is not listed here, so I will not guess it — the team will confirm.';
        text = distanceStated ? quoted
          : scopeInBody ? radiusDecline
            : `${ru ? `Delivery ke baray mein listed ye hai: ${quoted}` : `On delivery, this is listed: ${quoted}`} ${radiusDecline}`;
      }
    } else if (facet.kind === 'repair-service') {
      // Compound2053: quote a listed repair line. The
      // timeframe half is owned by the repair-turnaround
      // facet (Brain2053), which quotes its own listed
      // window or declines it by name — never appended
      // here, so a stated turnaround is never contradicted
      // by a timeframe decline beside the quote.
      const unit = kbUnits(kb).find((u) =>
        facet.kbEvidence!.test(u) && !/\?/.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'remote-delivery'
      && !/\b(consultation|session|appointment|meeting)\b/i.test(message)) {
      // Compound2053: a project-work mode ask binds only a
      // remote/onsite/office line — a sibling service's
      // video-call line never answers how the work is done.
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\b(remote|remotely|onsite|on-site)\b/i.test(u)
        && /\b(work|working|kaam|office|team|project|deliver\w*)\b/i.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'delivery-city-compare') {
      // Brain2153: each asked city binds its own listed
      // delivery line; a city with no listed line declines
      // city-wise beside the quoted one(s), never silently
      // dropped and never claimed same-time. A city line
      // already in the body is never duplicated.
      const cities = cityNames(message);
      const quoted: string[] = [];
      const missing: string[] = [];
      for (const city of cities) {
        const unit = kbUnits(kb).find((u) => !/\?/.test(u)
          && u.toLowerCase().includes(city.toLowerCase())
          && /\b(delivery|shipping|takes?|din|days?)\b/i.test(u)
          && /\d+\s*[-–]\s*\d+/.test(u));
        if (!unit) { missing.push(city); continue; }
        const range = unit.match(/\d+\s*[-–]\s*\d+/)?.[0] || '';
        const alreadyInBody = body.toLowerCase().includes(city.toLowerCase())
          && range && body.replace(/\s+/g, '').includes(range.replace(/\s+/g, ''));
        if (alreadyInBody) continue;
        const clean = unit
          .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        quoted.push(/[.!?]$/.test(clean) ? clean : `${clean}.`);
      }
      if (quoted.length) {
        text = missing.length
          ? `${quoted.join(' ')} ${ru
            ? `${missing.join(' aur ')} ke liye city-wise (sheher ke hisab se) alag delivery time yahan listed nahi hai, is liye main same time honay ka dawa nahi kar sakta — team confirm kar degi.`
            : `Separate city-wise delivery times for ${missing.join(' and ')} are not listed here, so I cannot claim the time is the same — the team will confirm.`}`
          : quoted.join(' ');
      }
    } else if (facet.kind === 'data-backup-export') {
      // Brain2353: quote the listed export/backup line;
      // whichever sub-half it does not state (backup
      // guarantee beside an export quote, export beside a
      // backup quote) declines beside it by name.
      const exportUnit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\bexport\b[^.]{0,80}\b(leads?|conversations?|data)\b/i.test(u));
      const backupUnit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\bbackups?\b[^.]{0,80}\b(daily|kept for)\b/i.test(u));
      const backupAsked = /\bbackup\b/i.test(message);
      const exportAsked = /\bexport\b/i.test(message);
      const cleanUnit = (u: string) => {
        const clean = u.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        return /[.!?]$/.test(clean) ? clean : `${clean}.`;
      };
      const parts: string[] = [];
      if (exportUnit && exportAsked
        && !/\bexport\b[^.]{0,90}\b(leads?|conversations?)\b/i.test(body)) {
        parts.push(cleanUnit(exportUnit));
      }
      if (backupUnit && backupAsked
        && !/\bbackups?\b[^.]{0,90}\b(daily|kept for)\b/i.test(body)) {
        parts.push(cleanUnit(backupUnit));
      }
      if (backupAsked && !backupUnit && (exportUnit || !exportAsked)) {
        parts.push(ru
          ? 'Data backup ki guarantee yahan listed nahi hai, is liye main backup ka wada invent nahi karunga — team confirm kar degi.'
          : 'A data backup guarantee is not listed here, so I will not invent a backup promise — the team will confirm.');
      }
      if (exportAsked && !exportUnit && (backupUnit || !backupAsked)) {
        parts.push(ru
          ? 'Data export karna yahan listed nahi hai, is liye main export ka wada invent nahi karunga — team confirm kar degi.'
          : 'Exporting your data is not listed here, so I will not invent an export promise — the team will confirm.');
      }
      if (parts.length) text = parts.join(' ');
    } else if (facet.kind === 'human-handoff'
      && /\b(kis time|kab|available|hours?|timing|what time|when)\b/i.test(message)) {
      // Brain0353: only a listed handoff-hours line answers
      // an availability ask — a takeover-mechanism line
      // never quotes as the hours answer.
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\b(handoff|human agent)\b/i.test(u)
        && /\b(\d\s*(am|pm)|hours?|available from)\b/i.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'gift-card' && /\bbalance\b/i.test(message)) {
      // Brain0353: only a listed balance-check line answers
      // a balance ask — a generic gift-card availability
      // line never quotes as the balance answer.
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\bgift\s*(cards?|vouchers?)\b/i.test(u)
        && /\bbalance\b/i.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'international-shipping-countries') {
      // Brain0453: a listed international-shipping line
      // quotes first; a listed delivery-scope line (EU
      // addresses) quotes as scope beside a specific-
      // countries decline — never a domestic free-shipping
      // line, never invented countries.
      const intlUnit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\binternational shipping\b/i.test(u));
      const scopeUnit = !intlUnit ? kbUnits(kb).find((u) => !/\?/.test(u)
        && /\bshipping\b[^.]{0,80}\b(available to|delivery addresses)\b/i.test(u)
        && !/\bfree shipping\b/i.test(u)) : undefined;
      const cleanUnit = (u: string) => {
        const clean = u.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        return /[.!?]$/.test(clean) ? clean : `${clean}.`;
      };
      if (intlUnit) text = cleanUnit(intlUnit);
      else if (scopeUnit) {
        text = `${ru ? `Delivery scope listed ye hai: ${cleanUnit(scopeUnit)}` : `The listed delivery scope is: ${cleanUnit(scopeUnit)}`} ${ru ? facet.declineRu(message) : facet.declineEn(message)}`;
      }
    } else if (facet.kind === 'returns-window'
      && /\breturns?\b/i.test(message)
      && !/\bexchange\b/i.test(message)) {
      // Brain0453: only a returns line (never the wrong-size
      // exchange window) quotes for a return-window ask.
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && /\breturns?\b/i.test(u)
        && !/\bexchange\b/i.test(u)
        && /\b(accepted|within|\d+\s*(days?|din))\b/i.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kind === 'weekend-emergency') {
      // Brain1253: Saturday opening hours never answer a
      // Sunday problem ("crown falls out on a Sunday" ->
      // "Open Monday to Saturday" quoted as the answer).
      // Evidence must name the asked day or emergency care;
      // otherwise the weekend half declines by name.
      const askedDay1253 = /\bsundays?\b/i.test(message) ? /sunday/i
        : /\bsaturdays?\b/i.test(message) ? /saturday/i : null;
      const unit = kbUnits(kb).find((u) => !/\?/.test(u)
        && facet.kbEvidence!.test(u)
        && (!askedDay1253 || askedDay1253.test(u)
          || /\bemergenc\w*\b/i.test(u)));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    } else if (facet.kbEvidence
      && facet.kind !== 'fabric-material' && facet.kind !== 'dry-clean'
      && facet.kind !== 'care-wash'
      && !['wet-use', 'rain-use', 'remote-delivery', 'deliverables', 'care-drying']
        .includes(facet.kind)) {
      // Brain1153: visitor-tracking completion prefers the
      // record naming the commerce signals (add-to-cart /
      // bought) over a generic analytics line — quoting only
      // the analytics dump left the signals half declined.
      const unit = (facet.kind === 'visitor-tracking-detail'
        ? kbUnits(kb).find((u) => !/\?/.test(u)
          && /\bvisitor tracking\b/i.test(u)
          && /\badd[- ]to[- ]cart\b/i.test(u))
        : undefined)
        || kbUnits(kb).find((u) => facet.kbEvidence!.test(u) && !/\?/.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        const quoted = /[.!?]$/.test(clean) ? clean : `${clean}.`;
        // Brain1453: a dispatch window quoted for the
        // parcel-timing half is labelled dispatch, never
        // re-claimed as the arrival time.
        text = facet.kind === 'delivery-days'
          && /\b(dispatch\w*|shipped)\b/i.test(clean)
          && !/\b(delivery|arriv\w*)\b/i.test(clean)
          ? (ru ? `Dispatch ke baray mein listed ye hai: ${quoted}`
            : `On dispatch, this is listed: ${quoted}`)
          // Compound1453: a bare examination line does not say
        // which half it answers — label the visit-process
        // quote so the process half reads answered.
          : facet.kind === 'visit-process'
          ? (ru
            ? `${/\b(pehli|first)\b/i.test(message) ? 'Pehli visit' : 'Visit'} mein listed tafseel ye hai: ${quoted}`
            : `At the ${/\b(pehli|first)\b/i.test(message) ? 'first visit' : 'visit'}, the listed details are: ${quoted}`)
          : quoted;
      }
    }
    if (!text) text = ru ? facet.declineRu(message) : facet.declineEn(message);
    // Brain1753 strip guards: a genuine exchange ask keeps
    // its wrong-size exchange policy (only the between-sizes
    // decline is replaced), and a genuine team/staff
    // training ask beside the agent-training ask keeps its
    // team-training sentence.
    const facetStrip1753 = facet.kind === 'size-by-measurement'
      ? new RegExp([
        /\b(exchange|return|wrong size|galat size|size galat)\b/i.test(message)
          ? '' : 'wrong[-\\s]?size exchange|',
        'do sizes ke beech[^.]{0,90}(listed nahi|recommend nahi)',
        '|between sizes[^.]{0,90}(not listed|no guidance)',
        // Measurement already stated: asking for it again
        // beside the chart/decline is a duplicate prompt.
        /\d+\s*(cm|inch|inches)\b/i.test(message)
          ? '|chest measurement bhej dein, team size confirm' : '',
      ].join(''), 'i')
      : facet.kind === 'knowledge-training'
        && /\b(team|staff|employees?)\b[^?]{0,32}\btraining\b|\btraining\b[^?]{0,32}\b(team|staff|employees?)\b/i.test(message)
        ? undefined
        // Compound1853: the included-vs-extra template
        // quoting the standard delivery charge beside a
        // floor extra-charge ask is replaced by the honest
        // floor extra-charge answer, never kept beside it.
        : facet.kind === 'extra-charge' && accessContext1853
          ? /\b(extra|additional|separate|alag)\s+(charge|charges|fee|fees)\b[^.]{0,90}\b(listed nahi|not listed)\b|\bprice\/package mein shamil hai ya extra\/alag charge hai\b/i
          : facet.stripDecline;
    // Brain2153: a misparse garble (installation charge /
    // steps, away-old-item echo) strips beside the facet
    // answer, combined with any false-decline strip so
    // neither garble nor a false decline ships.
    const strip2153 = misparseStripRe2153
      && misparseStripRe2153.test(body)
      ? (facetStrip1753 && facetStrip1753.test(body)
        && facetStrip1753.source !== misparseStripRe2153.source
        ? new RegExp(
          `${misparseStripRe2153.source}|${facetStrip1753.source}`, 'i')
        : misparseStripRe2153)
      : undefined;
    out.push({
      kind: facet.kind, text,
      firstClause: clauseIdx === 0 || infoBeforeAction,
      strip: strip2153 || (falseDecline1353 ? facetStrip1753
        : misparseStrip1453
          ? (facet.kind === 'human-handoff'
            ? /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b/i
            : facetStrip1753)
          // Brain1653: a partial decline that never addressed
          // the facet (machine-wash-only beside a wash-method
          // ask) is replaced by the full facet answer, never
          // kept beside it as a duplicate half-decline.
          : (facetStrip1753 && facetStrip1753.test(body)
            ? facetStrip1753 : undefined)),
    });
  }
  return out;
}

// ─── Compound0753: facet suppression + duplicate guard ──────
//
// Final-answer choke point for two live classes:
// (1) explicit facet suppression ("price nahi chahiye" /
//     "sirf duration batao") — a pure price/duration sentence
//     a composer appended beside the kept facet is removed;
//     a mixed sentence loses only its suppressed clause.
// (2) a repeated policy sentence rendered truncated
//     ("...replacement free of." after the full "...free of
//     charge.") — the duplicate/truncated copy is dropped,
//     the fuller sentence stays. Distinct sentences that
//     merely share a prefix are both kept.

const PRICE_SENTENCE_RE = /\b(price|qeemat|keemat|cost|charges?|fee|listed at)\b/i;
const DURATION_SENTENCE_RE = /\b(duration|one hour|two hours?|half hour|\d+\s*(?:hours?|minutes?|mins?|ghante|ghanta))\b/i;

function stripSuppressedFacets(
  text: string, suppressed: Set<SuppressedFacet>, ru: boolean,
): string {
  if (!suppressed.size) return text;
  const isSuppressedSentence = (sentence: string): boolean => {
    if (suppressed.has('price') && PRICE_SENTENCE_RE.test(sentence)
      && (MONEY_RE.test(sentence) || /\b(listed nahi|not listed)\b/i.test(sentence))
      && !DURATION_SENTENCE_RE.test(sentence)) return true;
    if (suppressed.has('duration') && DURATION_SENTENCE_RE.test(sentence)
      && !MONEY_RE.test(sentence)) return true;
    return false;
  };
  const stripMixedClauses = (sentence: string): string => {
    // Mixed sentence ("One hour session, listed price
    // US$150"): drop only the suppressed facet's clause.
    const clauses = sentence.split(/(?<!\d),(?!\d)|;|\s+—\s+/);
    if (clauses.length < 2) return sentence;
    const kept = clauses.filter((c) => !isSuppressedSentence(c)
      && !(suppressed.has('price') && MONEY_RE.test(c)
        && PRICE_SENTENCE_RE.test(c))
      && !(suppressed.has('duration') && DURATION_SENTENCE_RE.test(c)
        && !MONEY_RE.test(c)));
    if (!kept.length || kept.length === clauses.length) return sentence;
    const joined = kept.join(', ').trim();
    return /[.!?]$/.test(joined) ? joined : `${joined}.`;
  };
  const out = text.split('\n').map((line) => line
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !isSuppressedSentence(sentence))
    .map(stripMixedClauses)
    .join(' ').trim()).filter(Boolean).join('\n').trim();
  if (out) return out;
  // The composer answered only the suppressed facet: state
  // the kept facet honestly instead of rendering the declined
  // one or an empty reply.
  if (suppressed.has('price') && !suppressed.has('duration')) {
    return ru
      ? 'Duration yahan listed nahi hai, is liye main andaza nahi lagaunga.'
      : 'The duration is not listed here, so I will not guess it.';
  }
  return ru
    ? 'Price yahan listed nahi hai, is liye main andaza nahi lagaunga.'
    : 'The price is not listed here, so I will not guess it.';
}

function dedupeDuplicateSentences(text: string): string {
  const norm = (sentence: string) => sentence.toLowerCase()
    .replace(/\s+/g, ' ').trim().replace(/[.!?:;,]+$/, '');
  // Compound1253: identical facet lines duplicated across
  // lines / in different wordings (Perth delivery estimate
  // stated twice in one reply). The per-line pass below
  // cannot see a copy on another line, and a reworded
  // estimate is not a substring. Cross-line: exact copies
  // keep the first; a delivery-estimate sentence (delivery/
  // shipping + day range) repeating an earlier estimate's
  // range set is the same facet line — drop the later copy.
  // Dispatch-only ranges are a different facet and stay.
  {
    const deliveryRanges = (s: string): string[] => {
      // Brain2153: a duplicated dispatch line in dispatch
      // wording is the same timing facet again — dispatch
      // ranges dedupe like delivery ranges (a combined
      // dispatch+delivery line registers both ranges, so a
      // later copy of either half drops).
      if (!/\b(delivery|shipping|dispatch)\b/i.test(s)) return [];
      return [...new Set([...s.matchAll(/\b(\d+)\s*[-–]\s*(\d+)\b/g)]
        .map((r) => `${r[1]}-${r[2]}`))];
    };
    const seenExact = new Set<string>();
    const seenDelivery = new Set<string>();
    // Compound1353: duplicate facet decline blocks in
    // different wordings (two trade-in declines from two
    // composers) — a typed facet declined once is never
    // declined again, across lines too. Specific facets
    // bind before generic ones (trade-in before exchange,
    // battery-cover before warranty). A listed/positive
    // sentence is not a decline and never dedupes.
    const FACET_DECLINE: Array<[string, RegExp]> = [
      ['trade-in', /\btrade[-\s]?in\b/i],
      ['installments', /\b(qist\w*|installments?|instalments?|emi|afterpay|klarna|layby|layaway|financing)\b/i],
      // Brain0753: audit-log/SSO/equity/personalisation/
      // recycling/emergency declines dedupe like every
      // other typed facet.
      ['audit-log', /\baudit (log|trail)\b/i],
      ['sso-login', /\b(sso|saml|single sign[- ]?on)\b/i],
      ['equity-fees', /\bequity\b/i],
      ['personalisation', /\b(personalis\w*|personaliz\w*|naam likhwana)\b/i],
      ['recycling-service', /\brecycl\w*\b/i],
      ['emergency-appointment', /\bemergency (appointment|slot)\b|\bsame[- ]day emergency\b/i],
      // Brain0153: minimum-term decline names the retainer
      // too — lock-in binds before retainer or dedupe eats
      // the term half as a second retainer decline.
      ['lock-in', /\b(lock[-\s]?in|minimum term|contract ki muddat)\b/i],
      ['retainer', /\bretainer\b/i],
      // Compound1853: a floor extra-charge decline names
      // the manzil too — extra-charge binds before
      // delivery-access or dedupe eats it as a duplicate
      // access decline.
      ['extra-charge', /\b(extra|additional|separate|alag)\s+(charge|charges|fee|fees)\b/i],
      ['delivery-access', /\b(third floor|second floor|fourth floor|upstairs|stairs|seedhiyan|lift|elevator|manzil tak|room of choice)\b/i],
      ['battery-cover', /\bbattery\b[^.]{0,60}\b(cover|covered|warranty)\b/i],
      ['gift-receipt', /\bgift receipt\b/i],
      ['gift-wrap', /\bgift[-\s]?wrap/i],
      ['pilot-project', /\bpilot( project)?\b/i],
      ['wheelchair-accessibility', /\bwheelchair\b/i],
      ['voice-message', /\bvoice (messages?|notes?)\b/i],
      ['lead-email-notification', /\bemail (notification|alerts?)\b/i],
      ['bulk-discount', /\b(bulk|quantity|wholesale|volume) discount\b/i],
      ['same-day-delivery', /\bsame[- ]day delivery\b/i],
      ['second-opinion', /\bsecond opinion\b/i],
      ['reserve-in-store', /\breserve\b[^.]{0,60}\b(store|item)\b|\b(store|item)\b[^.]{0,60}\breserve\b/i],
      ['student-discount', /\bstudent\b[^.]{0,60}\bdiscount\b|\bdiscount\b[^.]{0,60}\bstudent\b/i],
      ['booking-fee', /\b(booking|reservation) fee\b/i],
      // Compound1453: trust/domain/process/durability facet
      // declines dedupe like every other typed facet.
      ['nda', /\b(nda|non[-\s]?disclosure)\b/i],
      ['confidentiality', /\b(confidential|confidentiality)\b/i],
      // Brain0153: white-label/branding and custom domain
      // are separate halves — each decline dedupes only
      // against itself, never eats the other half.
      ['white-label', /\b(white[-\s]?label|branding|logo)\b/i],
      ['custom-domain', /\b(custom domain|own domain|apne domain)\b/i],
      ['scratch-cover', /\bscratch damage\b[^.]{0,70}\bcover\b|\bwarranty\b[^.]{0,70}\bscratch\b/i],
      ['pet-scratch', /\bscratch[-\s]?(resistance|resistant)\b/i],
      ['visit-process', /\b(pehli visit|first visit|visit mein kya hoga|what happens at the)\b/i],
      // Compound1553: assembly/cancel/exchange/postage/
      // group/advance/platform declines dedupe like every
      // other typed facet (postage + exchange bind before
      // the generic returns kind below).
      ['return-postage', /\b(return postage|wapas bhejne ka kharcha)\b/i],
      ['exchange', /\b(size exchange|exchange ho jayega|exchange is possible)\b/i],
      ['assembly', /\bassembl\w*\b/i],
      ['cancel-fee', /\b(cancel karne par charges|cancellation fee|cancelling carries)\b/i],
      ['advance-deposit', /\b(advance\/deposit|advance or deposit)\b/i],
      ['group-booking', /\b(group booking|bari group booking)\b/i],
      ['platform-compatibility', /\b(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce)\b[^.]{0,60}\bcompatibility\b/i],
      // Brain1653: guarantee/refund/collection/effect/wash
      // declines dedupe like every other typed facet.
      ['results-guarantee', /\b(results ki guarantee|results guarantee)\b/i],
      ['service-refund', /\b(service refund|refund policy|refund milega ya nahi)\b/i],
      ['return-collection', /\b(return pickup|return collection)\b/i],
      ['effect-duration', /\b(duration-of-effect|cooling\/thandak kitni dair|duration of effect)\b/i],
      ['care-wash', /\b(wash\/care method|wash kaise karna)\b/i],
      // Compound1653: insurance/gift/gluten/kids/sensitivity/
      // coding/charge facet declines dedupe like every other
      // typed facet (insurance decline shipped twice live).
      // Expiry binds before gift-card, pickup charge before
      // return pickup, so the second half is never eaten.
      ['insurance', /\b(insurance|health fund)\b/i],
      ['gift-card-expiry', /\b(expiry|expire|expires)\b/i],
      ['gift-card', /\bgift\s*(cards?|vouchers?)\b|\bvoucher\b/i],
      ['kids-menu', /\bkids menu\b|\bbachon ke liye\b[^.]{0,40}\bmenu\b/i],
      ['gluten-free', /\bgluten[-\s]?free\b/i],
      ['treatment-sensitivity', /\bsensitivity\b/i],
      ['coding-required', /\bcoding\b/i],
      ['extra-charge', /\b(extra|additional|separate|alag)\s+(charge|charges|fee|fees)\b/i],
      ['shipping-charges', /\bshipping charges\b/i],
      ['pickup-charge', /\bpickup charge\b/i],
      ['store-pickup', /\b(click\s*(and|&)\s*collect|store pickup)\b/i],
      ['return-pickup', /\breturn pickup\b/i],
      ['gift-recipient-delivery', /\brecipient\b/i],
      ['gift-price-tag', /\bprice[-\s]?tag\b/i],
      // Brain1753: knowledge/size/sedation/removal/price-
      // match facet declines dedupe like every other typed
      // facet (training before refresh, claim window rides
      // with price-match).
      ['knowledge-training', /\bknowledge training\b/i],
      ['knowledge-refresh', /\bknowledge refresh\b/i],
      ['size-by-measurement', /\bsize-by-measurement\b/i],
      ['sedation-anxiety', /\bsedation\b/i],
      ['child-checkup-age', /\b(first checkup kis age|umar \(age suitability\)|bachon checkup kis umar|age suitability)\b/i],
      ['battery-replacement', /\bbattery replacement\b/i],
      ['stain-cleaning', /\bstain cleaning\b/i],
      ['languages-supported', /\b(supported languages|languages ki list)\b/i],
      ['data-deletion-timeline', /\b(deletion timeline|permanently delete)\b/i],
      ['old-item-removal', /\bold-item removal\b/i],
      ['price-match', /\bprice[-\s]?match\w*\b/i],
      // Compound1753: alterations/charge, references,
      // tracking-consent, extended-warranty and accidental-
      // damage declines dedupe like every other typed facet
      // (charge before availability, extended/accidental
      // before plain warranty, so no half is eaten).
      ['alteration-charge', /\b(alteration|tailoring)\s+(charge|charges|fee|fees|cost)\b/i],
      ['alterations', /\b(alterations?|tailoring)\b/i],
      // Compound1853: team-login/per-website/gift-note/slip
      // declines dedupe like every other typed facet (note
      // and slip before gift-card/gift-wrap, so no half is
      // eaten by a neighbouring gift kind).
      ['team-login-seats', /\b(team login\/seats|team ke multiple log login|team seats|multiple team members can log in)\b/i],
      ['per-website-agent', /\b(per-website agent|har website ke liye alag agent|separate agent for each website)\b/i],
      ['gift-note', /\bgift\s*(note|message)\b/i],
      ['gift-slip', /\b(price wali slip|price slip|gift parcel mein price)\b/i],
      ['client-references', /\b(client references?|purane clients ke references|references from previous clients)\b/i],
      ['tracking-consent', /\bconsent\b[^.]{0,80}\btracking\b|\btracking\b[^.]{0,80}\bconsent\b/i],
      ['extended-warranty', /\bextended warranty\b/i],
      ['accidental-damage', /\b(accidental damage|damage cover|screen tootne ka cover|water\/liquid damage cover|chori\/theft cover|scratch damage)\b/i],
      // Compound1953: packaging/split/replacement declines
      // dedupe like every other typed facet (split before
      // returns, replacement before returns, so a second
      // copy never ships and no half is eaten).
      ['packaging-removal', /\b(packaging|cardboard)\b/i],
      ['split-bill', /\b(bill split|split the bill|split karna|alag alag pay)\b/i],
      ['replacement-arrival', /\b(replacement\/naya size|replacement timeframe|naya size kitne din)\b/i],
      // Compound2053: takeaway/pickup-time/radius/repair/
      // loaner/trial/firmness/team-size/remote declines
      // dedupe like every other typed facet (pickup ready
      // time before generic duration, loaner before
      // replacement, so no half is eaten).
      ['takeaway-phone-order', /\btakeaway order phone\b/i],
      ['pickup-time', /\bpickup ready\b/i],
      ['delivery-radius', /\bdelivery radius\b/i],
      ['loaner-device', /\b(loaner|temporary replacement)\b/i],
      ['repair-turnaround', /\b(repair turnaround|turnaround)\b/i],
      ['repair-service', /\brepair\b/i],
      ['trial-nights', /\b(trial nights|home trial)\b/i],
      ['firmness-choice', /\bfirmness\b/i],
      ['team-size', /\b(team\/staff ki tadaad|team size|number of engineers)\b/i],
      ['remote-mode', /\bremote\/onsite\b/i],
      // Brain2153: post-cancel/city-compare/installation/
      // RTL declines dedupe like every other typed facet
      // (city-wise before generic delivery/returns kinds).
      ['post-cancel-access', /\b(post-cancel access|cancel karne ke baad widget)\b/i],
      ['delivery-city-compare', /\b(city[- ]?wise|sheher ke hisab se)\b/i],
      ['installation-service', /\binstallation service\b/i],
      ['language-rtl', /\brtl\b/i],
      // Compound2153: payment-terms declines dedupe like
      // every other typed facet (advance/NDA labels above).
      ['payment-terms', /\bpayment terms\b/i],
      // Brain2253: industries/corkage/storage/websites/
      // plan-members declines dedupe like every other
      // typed facet (websites + plan members before any
      // generic team/plan kind, corkage before party).
      ['industries-served', /\b(industries\/sectors|industries served|which industries)\b/i],
      ['byo-corkage', /\b(byo|corkage)\b/i],
      ['data-storage-location', /\b(data storage location|data kahan store|where customer data is stored)\b/i],
      ['websites-per-plan', /\b(websites per plan|websites-per-plan|kitni websites)\b/i],
      ['plan-team-members', /\b(per-plan team members|per-plan team-members|team ke kitne members)\b/i],
      ['private-party', /\b(private party|private dining)\b/i],
      // Brain2353: uptime/backup declines name guarantee —
      // they bind before the generic warranty kind or
      // dedupe eats the backup half as a second guarantee
      // decline. Same for the other new typed facets.
      ['uptime-sla', /\b(uptime|sla)\b/i],
      ['data-backup-export', /\b(data backup|backup ki guarantee|data export|backup\/export)\b/i],
      ['migration-help', /\b(migration|migrate\/switch|conversation migration)\b/i],
      ['crm-integration', /\bcrm\b/i],
      ['webhook', /\bwebhooks?\b/i],
      ['loyalty-points', /\bloyalty points?\b/i],
      ['case-studies', /\bcase stud\w*\b/i],
      // Brain0853: self-host/residency/white-glove/try-on/
      // open-box declines dedupe like every typed facet.
      ['self-host', /\b(self[-\s]?host\w*|on[-\s]?premise\w*)\b/i],
      ['data-residency', /\bdata residency\b/i],
      ['white-glove-delivery', /\bwhite[-\s]?glove\b/i],
      ['virtual-try-on', /\b(virtual try[-\s]?on|size quiz)\b/i],
      ['open-box-refurbished', /\b(open[-\s]?box|refurbished)\b/i],
      // Brain0953: plan-pricing/trial/catering/wishlist/
      // Zapier declines dedupe like every typed facet.
      ['plan-pricing', /\b(plans|pricing)\b/i],
      ['free-trial', /\bfree trial\b/i],
      ['catering-service', /\bcatering\b/i],
      ['wishlist', /\bwish ?list\b/i],
      ['zapier-integration', /\bzapier\b/i],
      ['setup-time', /\bsetup (time|mein kitna)\b/i],
      ['support-hours', /\bsupport hours\b/i],
      ['onboarding-training', /\b(onboarding training|team ke liye onboarding)\b/i],
      ['address-change', /\b(delivery address change|address change ho sakta)\b/i],
      ['order-cancel', /\b(order cancel|cancellation request)\b/i],
      ['monogram-embroidery', /\b(monogram|embroidery)\b/i],
      ['weekend-emergency', /\b(weekend|out[- ]of[- ]hours) (emergency|appointment)/i],
      ['minimum-engagement', /\bminimum engagement\b/i],
      ['high-chair', /\b(high ?chair|choti kursi)\b/i],
      ['warranty', /\b(warranty|guarantee|garanti)\b/i],
      ['returns', /\b(returns?|exchange|wapsi)\b/i],
    ];
    const facetDeclineKind = (s: string): string | null => {
      if (!/\b(listed nahi|not listed|wada nahi|cannot promise|can not promise|andaza nahi lagaunga|will not guess)\b/i.test(s)) return null;
      return FACET_DECLINE.find(([, re]) => re.test(s))?.[0] || null;
    };
    const seenFacetDecline = new Set<string>();
    // Brain0353: the same return-postage policy stated in
    // Roman Urdu and then quoted again in English ("Return
    // bhejne ki postage aap ko khud deni hoti hai… You pay
    // the return postage, and we will send the replacement
    // free of charge.") is one answer — the later copy in
    // the other language drops, whichever came first.
    let seenPostageRu = false;
    let seenPostageEn = false;
    const seenDeliveryCharge = new Set<string>();
    // Brain1653: the same listed policy quoted twice under
    // two labels ("Exchange/return ke baray mein listed ye
    // hai: Returns are accepted…" beside "Return/refund ke
    // baray mein listed ye hai: Returns are accepted…") is
    // one quote — the identical substance tail after the
    // label colon keeps only its first copy, across lines.
    const seenQuotedTail = new Set<string>();
    // Compound1653: the same listed line quoted twice under
    // two labels ("Setup ke time ke baray mein yahan ye
    // listed hai: Setup time: most teams deploy…" beside
    // "Coding ke baray mein: listed setup mein ye hai —
    // Setup time: most teams deploy…") is one answer, not
    // two. A later sentence whose word set is ≥85% contained
    // in an earlier long sentence (and carrying no different
    // money amount) is the duplicate copy — drop it, keep
    // the first. Distinct sentences sharing vocabulary stay.
    const seenLongSentences: Array<{ words: Set<string>; money: string }> = [];
    const moneyKey = (s: string) => [...s.matchAll(
      /(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?(\d[\d,]*(?:\.\d+)?)/gi)]
      .map((a) => a[1].replace(/,/g, '')).sort().join(',');
    let crossChanged = false;
    const lines = text.split('\n').map((line) => {
      const sentences = line.split(/(?<=[.!?])\s+/).filter(Boolean);
      const kept = sentences.filter((sentence) => {
        const n = norm(sentence);
        if (n.split(' ').length >= 4) {
          if (seenExact.has(n)) { crossChanged = true; return false; }
          seenExact.add(n);
        }
        const wordSet = new Set(n.replace(/[^a-z0-9\s-]/g, ' ')
          .split(/\s+/).filter((w) => w.length >= 2));
        // Decline boilerplate ("…yahan listed nahi hai, is
        // liye main is ka wada nahi kar sakta") is shared by
        // every facet decline — near-dup is for quoted listed
        // lines only, never for declines (facet dedupe above
        // owns those), and only for genuinely long lines.
        if (wordSet.size >= 16
          && !/\b(listed nahi|not listed)\b/i.test(sentence)) {
          const money = moneyKey(sentence);
          const nearDup = seenLongSentences.some((prev) => {
            if (prev.money && money && prev.money !== money) return false;
            const shared = [...wordSet].filter((w) => prev.words.has(w)).length;
            return shared / Math.min(wordSet.size, prev.words.size) >= 0.85;
          });
          if (nearDup) { crossChanged = true; return false; }
          seenLongSentences.push({ words: wordSet, money });
        }
        const ranges = deliveryRanges(sentence);
        if (ranges.length) {
          // Same estimate again (possibly the delivery half of
          // an earlier combined dispatch+delivery line).
          if (ranges.every((r) => seenDelivery.has(r))) {
            crossChanged = true; return false;
          }
          ranges.forEach((r) => seenDelivery.add(r));
        }
        const postageRu = /\bpostage\b[^.]{0,70}\b(aap ko khud|khud deni)\b/i.test(sentence);
        const postageEn = /\byou pay the return postage\b/i.test(sentence);
        if ((postageEn && seenPostageRu) || (postageRu && seenPostageEn)) {
          crossChanged = true; return false;
        }
        if (postageRu) seenPostageRu = true;
        if (postageEn) seenPostageEn = true;
        const facetKind = facetDeclineKind(sentence);
        if (facetKind) {
          if (seenFacetDecline.has(facetKind)) {
            crossChanged = true; return false;
          }
          seenFacetDecline.add(facetKind);
        }
        const colonAt = sentence.indexOf(': ');
        if (colonAt > 0) {
          const tail = norm(sentence.slice(colonAt + 2));
          if (tail.length >= 35) {
            if (seenQuotedTail.has(tail)) {
              crossChanged = true; return false;
            }
            seenQuotedTail.add(tail);
          }
        }
        // Compound1353: same delivery/shipping charge stated
        // twice ("Delivery charge is GBP 29. Delivery within
        // UK mainland costs GBP 29 per order.") — one brief
        // charge line stays. A product price with the same
        // amount is a different facet (no delivery word).
        if (/\b(delivery|shipping)\b/i.test(sentence)
          && /\b(charge|costs?|fee|hai|is)\b/i.test(sentence)) {
          const amounts = [...sentence.matchAll(
            /(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?(\d[\d,]*(?:\.\d+)?)/gi)]
            .map((a) => a[1].replace(/,/g, ''));
          if (amounts.length
            && amounts.every((a) => seenDeliveryCharge.has(a))) {
            crossChanged = true; return false;
          }
          amounts.forEach((a) => seenDeliveryCharge.add(a));
        }
        return true;
      });
      return kept.join(' ');
    }).filter((line) => line.trim().length > 0);
    if (crossChanged) text = lines.join('\n').trim();
  }
  let changed = false;
  const out = text.split('\n').map((line) => {
    const sentences = line.split(/(?<=[.!?])\s+/).filter(Boolean);
    if (sentences.length < 2) return line;
    const norms = sentences.map(norm);
    // Compound1153 duplicate blocks in different wordings:
    // (a) two sentences quoting the same listed substance
    // after a label colon ("Box contents listed ye hai: Four
    // consultation hours…" beside "Monthly Advisory mein ye
    // cover hota hai: Four consultation hours…") — keep the
    // sentence naming a record, drop the generic-labelled or
    // later copy; (b) two price declines naming the same
    // subject ("price for monthly advisory is not listed"
    // beside "price of monthly advisory is not in the listed
    // details") — the facet is declined once.
    const substanceTail = (s: string) => {
      const idx = s.indexOf(': ');
      return idx > 0 ? norm(s.slice(idx + 2)) : '';
    };
    // Brain1253: duplicate decline blocks are a facet class,
    // not price-only — braces price+duration shipped two
    // duration declines in different wordings ("How long the
    // Braces takes is not listed…" beside "The duration is
    // not listed…"). A facet (price/duration) declined once
    // for a subject is never declined again.
    const priceDeclineSubject = (s: string) => {
      // Compound2053: a typed facet decline naming its facet
      // (pickup ready time, takeaway phone order, repair,
      // loaner, trial, firmness, delivery radius) is never
      // a generic price/duration block — facet-kind dedupe
      // above owns its duplicates.
      if (/\b(pickup ready|takeaway order phone|repair service|loaner|trial nights|firmness|delivery radius|post-cancel access|city[- ]?wise|installation service|rtl)\b/i.test(s)) return null;
      const facet = /\bprice\b/i.test(s) ? 'price'
        : /\b(duration|how long|kitna time|kitni der|kitni dair)\b/i.test(s)
          ? 'duration' : null;
      if (!facet
        || !/\b(not listed|listed nahi|not in the listed)\b/i.test(s)) return null;
      const stopDecline = new Set(['price', 'listed', 'details',
        'guess', 'will', 'for', 'the', 'here', 'this', 'that',
        'yahan', 'nahi', 'hai', 'is', 'not', 'andaza', 'lagaunga',
        'duration', 'long', 'takes', 'take', 'kitna', 'time',
        'lagta', 'lagti', 'both', 'either',
        // Compound1653: generic decline vocabulary is not a
        // shared subject — "included in the price/package or
        // an extra charge is not listed" beside "whether a
        // price tag … is included … is not listed" shared
        // only whether/included, and the price-tag half was
        // deduped away. Distinctive subject words only.
        'whether', 'included', 'include', 'includes', 'please',
        'confirm', 'before', 'ordering', 'order', 'team',
        'cannot', 'promise', 'extra', 'charge', 'charges',
        'package', 'parcel',
        // Compound2053: decline grammar (mein/main/liye/
        // honay/degi) is shared by every RU facet decline —
        // a pickup ready-time decline beside a delivery
        // duration decline shared only grammar and was
        // deduped away as the same duration block.
        'mein', 'main', 'liye', 'honay', 'hoga', 'hogi',
        'sakta', 'sakti', 'degi', 'dein', 'karte', 'karna',
        'ready', 'pickup', 'delivery']);
      return {
        facet,
        words: new Set(norm(s).split(' ')
          .filter((w) => w.length > 3 && !stopDecline.has(w))),
      };
    };
    const kept = sentences.filter((sentence, i) => {
      const n = norms[i];
      if (n.split(' ').length < 4) return true;
      const dup = norms.some((other, j) => {
        if (j === i || other.length < n.length) return false;
        if (other === n) return j < i;
        // Truncated copy of a fuller sentence (possibly
        // inside a labelled quote): substring of the fuller.
        return n.length >= 25 && other.includes(n);
      });
      if (dup) { changed = true; return false; }
      const tail = substanceTail(sentence);
      if (tail.length >= 35) {
        const genericLabel = /^(box|contents|what is included in the box|listed ye hai|what is listed)/i
          .test(sentence.trim());
        const shared = sentences.some((other, j) => j !== i
          && substanceTail(other) === tail
          && (genericLabel
            || (j < i && !/^(box|contents|what is included in the box|listed ye hai|what is listed)/i
              .test(other.trim()))));
        if (shared) { changed = true; return false; }
      }
      const subject = priceDeclineSubject(sentence);
      if (subject) {
        const repeated = sentences.slice(0, i).some((other) => {
          const otherSubject = priceDeclineSubject(other);
          if (!otherSubject || otherSubject.facet !== subject.facet) return false;
          // A generic repeat ("The duration is not listed
          // here") after a subject-named decline of the same
          // facet is the same block again — drop it.
          if (subject.words.size === 0) return true;
          const sharedWords = [...subject.words]
            .filter((w) => otherSubject.words.has(w)).length;
          return sharedWords >= Math.min(2, subject.words.size);
        });
        if (repeated) { changed = true; return false; }
      }
      return true;
    });
    return kept.join(' ');
  }).join('\n');
  return changed ? out.trim() : text;
}

// ─── Repair ───────────────────────────────────────────────────────

export interface CompoundCompletion {
  text: string;
  repaired: CompoundInfoKind[];
}

// ─── Compound1353 final guards ──────────────────────────────
//
// (1) Facet-echo garble: "<echo words> ki price listed nahi"
//     where the echo is a verb/function fragment ("honge ki
//     price…") is dropped; where it is a typed facet phrase
//     ("monthly retainer ki price…") it is rewritten with the
//     facet's clean label. A real named thing's price decline
//     ("wireless earbuds ki price yahan listed nahi hai")
//     stays untouched.
// (2) Stray price dump: a bare "Listed price X hai." (or a
//     titled price for a thing never named) beside facet
//     answers when no product/price was asked is dropped.
// (3) Asked order: typed facet answer blocks render in the
//     order the visitor asked them, not composer order.

const ECHO_VERB_TOKENS = new Set([
  'honge', 'hoga', 'hogi', 'hota', 'hoti', 'hote', 'chalega',
  'chalegi', 'chalta', 'chalti', 'rahega', 'rahegi', 'karta',
  'karti', 'karte', 'sakta', 'sakti', 'sakte', 'milta', 'milti',
  'milte', 'milega', 'milegi', 'lagta', 'lagti', 'lagega',
  'lagegi', 'parega', 'paregi', 'karne', 'karna', 'shamil',
  'cover', 'included', 'theek', 'wala', 'wali', 'wale', 'bhi',
  'waise', 'pehle', 'koi', 'kuch', 'upar', 'andar', 'tak',
  // Compound1453: pronoun/age/first-visit echoes ("uske ki
  // price listed nahi", "saal bachay pehli dental visit ki
  // price…") are facet grammar, never a named thing.
  'uske', 'iske', 'uski', 'iski', 'unke', 'inke', 'saal',
  'bachay', 'bachon', 'bacha', 'pehli', 'pehla', 'jayega',
  'jayegi',
  // Compound1553: cancel/assembly echo grammar ("cancel
  // karne par lagenge ki price…", "subscription cancel kar
  // dun lagenge ki price…", "assembly mujhe khud karni
  // yahan listed nahi") is facet grammar, never a named
  // thing being priced or declined.
  'lagenge', 'lagega', 'lagegi', 'dun', 'doon', 'khud',
  'karni', 'mujhe', 'kar', 'par',
  // Brain1653: return-collection / guarantee echo grammar
  // ("sofa pasand aaya return pickup aap karenge ki price…")
  // is facet grammar, never a named thing being priced.
  'karenge', 'karenga', 'pasand', 'aaya', 'aayi', 'pickup',
  'collect', 'collection', 'guarantee', 'refund', 'faida',
  'utha', 'uthayenge', 'lein', 'ghar', 'return',
  // Compound1653: extra-charge / price-tag echoes ("Liye
  // alag ki price…", "tag nahi ki price…") are facet
  // grammar, never a named thing being priced.
  'liye', 'alag', 'nahi', 'nahin', 'ilawa', 'wahan',
  // Compound1853: gift slip/note echoes ("vest kisi bhej
  // hoon baghair slip ki price…", "parchi ki price…",
  // "wrap ki price…") and orphan pronoun price garble
  // ("Is ki price yahan listed nahi hai") are facet
  // grammar / no subject at all, never a named thing.
  'bhej', 'bhejein', 'bhejna', 'hoon', 'parchi', 'slip',
  'wrap', 'is', 'us', 'yeh', 'ye', 'it', 'this',
  // Brain2253: "team bari ki price listed nahi" — bari/
  // badi is team-size grammar, never a priced thing.
  'bari', 'badi',
]);
const ECHO_FACET_LABELS: Array<[RegExp, string, string]> = [
  [/\bmonthly retainer\b|\bretainer\b/i,
    'Monthly retainer ki raqam (price) yahan listed nahi hai, is liye main andaza nahi lagaunga — team exact raqam confirm kar degi.',
    'The monthly retainer amount is not listed here, so I will not guess it — the team will confirm the exact amount.'],
  [/\bbooking fee\b|\breservation fee\b/i,
    'Booking fee yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    'A booking fee is not listed here, so I will not guess one — the team will confirm.'],
  [/\b(trade[-\s]?in|installments?|qist\w*|emi)\b/i,
    'Trade-in / qistoon ki tafseel yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    'Trade-in / installment details are not listed here, so I cannot promise them.'],
  [/\block[-\s]?in\b/i,
    'Lock-in period / contract ki muddat yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    'A lock-in period / contract term is not listed here, so I will not guess one — the team will confirm.'],
  // Compound1453: a gift-wrap charges echo ("dress gift wrap
  // jayega ki price…") rewrites to the facet's clean label.
  [/\bgift[-\s]?wrap/i,
    'Gift wrapping aur uske charges yahan listed nahi hain, is liye main is ka wada nahi kar sakta — free ya paid, dono listed nahi.',
    'Gift wrapping and its charges are not listed here, so I cannot promise it — neither free nor paid is listed.'],
  // Compound1553: a cancel-charges echo ("cancel karne par
  // lagenge ki price…", "the price of cancellation is not
  // in the listed details") rewrites to the facet's clean
  // label — unless cancel-anytime evidence already answers
  // it in the same reply, when the echo is dropped below.
  [/\bcancel\w*\b/i,
    'Cancel karne par charges lagenge ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    'Whether cancelling carries any charges is not listed here, so I will not guess — the team will confirm.'],
  // Brain1653: a return-collection charges echo ("the price
  // for collection is not listed", "return pickup karenge
  // ki price…") rewrites to the facet's clean label.
  [/\b(return pickup|return collection|collection|pickup)\b/i,
    'Return pickup/collection hum karenge ya nahi aur us ka charge kitna hoga, ye yahan listed nahi hai, is liye main return collection ka wada nahi kar sakta.',
    'Whether we collect the return and what the collection charge is — return collection is not listed here, so I cannot promise a return pickup.'],
  // Compound1653: a bare facet-noun echo ("shipping ki
  // price…", "pickup ki price…", "expiry ki price…",
  // "sensitivity ki price…", "insurance ki price…",
  // "coding ki price…") rewrites to that facet's clean
  // decline name. Anchored to the bare echo only — a named
  // thing containing the word keeps its own decline.
  [/^(shipping|delivery)( charges?| cost| fee)?$/i,
    'Shipping charges yahan listed nahi hain, is liye main andaza nahi lagaunga — team confirm kar degi.',
    'Shipping charges are not listed here, so I will not guess them — the team will confirm.'],
  [/^(return )?pickup( charge| fee)?$/i,
    'Pickup charge kitna hoga, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    'The pickup charge is not listed here, so I will not guess it — the team will confirm.'],
  [/^expiry$/i,
    'Expiry kitni hoti hai, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    'The expiry period is not listed here, so I will not guess it.'],
  [/^sensitivity$/i,
    'Sensitivity ho sakti hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team treatment se pehle confirm kar degi.',
    'Whether sensitivity can occur is not listed here, so I will not guess — the team will confirm before treatment.'],
  [/^(dental |health |medical )?insurance$/i,
    'Insurance accept karte hain ya nahi aur claim kon file karega, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    'Whether insurance is accepted and who files the claim is not listed here, so I will not guess — the team will confirm.'],
  [/^coding$/i,
    'Coding aani chahiye ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    'Whether coding skill is needed is not listed here, so I will not guess — the team will confirm.'],
  [/^(extra|additional|separate|alag)( charge| charges| fee)?$/i,
    'Extra charge (alag charge) hai ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    'Whether there is an extra charge is not listed here, so I will not guess — the team will confirm.'],
];

function stripFacetEchoGarble(
  text: string, ru: boolean, message = '',
): string {
  const sentences = text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean));
  if (sentences.length < 1) return text;
  let changed = false;
  const kept: string[] = [];
  // Brain0053: duplicate corkage declines (two wordings of
  // the same unlisted half) ship once — first kept, later
  // corkage-decline sentences dropped.
  let seenCorkageDecline = false;
  for (const sentence of sentences) {
    if (/\b(corkage|apni (alcohol|bottle|sharab) laana|bringing your own (alcohol|bottle|wine))\b/i.test(sentence)
      && /\b(listed nahi|not listed)\b/i.test(sentence)
      && /\b(corkage|byo|apni bottle|own bottle)\b/i.test(message)) {
      if (seenCorkageDecline) { changed = true; continue; }
      seenCorkageDecline = true;
    }
    const ruEcho = sentence.match(
      /^(.{1,60}?)\s+ki price (?:yahan )?listed nahi(?: hai)?\b/i);
    const enEcho = sentence.match(
      /^the price (?:for|of) (.{1,60}?) is not (?:listed|in the listed)/i);
    const echo = (ruEcho?.[1] || enEcho?.[1] || '').trim();
    if (echo) {
      // Compound1553: cancel echo beside listed cancel-
      // anytime evidence in the same reply is a duplicate
      // garble — drop it, the quote already answers.
      if (/\bcancel\w*\b/i.test(echo)
        && /\b(cancel anytime|cancel at any time|no cancellation fee)\b/i.test(text)) {
        changed = true;
        continue;
      }
      // Compound1753: a price echo naming a typed facet
      // the visitor actually asked ("aap kapron alterations
      // tailoring ki price…", "Hota ki price…" beside an
      // alterations ask) is dropped — the alterations +
      // alteration-charge facets answer both halves by
      // their clean names, in asked order. A named thing's
      // price decline with no facet ask stays untouched.
      if (/\b(alterations?|tailoring|silai)\b/i.test(message)
        && (/\b(alterations?|tailoring|kapron|silai)\b/i.test(echo)
          || /^(hota|hoti|hote)$/i.test(echo.trim()))) {
        changed = true;
        continue;
      }
      // Brain0053: a rate-limit price echo ("limit ki
      // price listed nahi") beside a rate-limit ask is
      // facet grammar — the rate-limit facet/decline owns
      // the half, the garble tail never ships.
      if (/^(rate\s+)?limit$/i.test(echo.trim())
        && /\b(rate limit|api|webhook|crm)\b/i.test(message)) {
        changed = true;
        continue;
      }
      // Brain0153: a "term ki price" echo beside a minimum-
      // term ask is facet grammar (term = duration) — the
      // lock-in facet declines it by its clean name.
      if (/^(minimum\s+)?term$/i.test(echo.trim())
        && /\b(minimum term|lock[-\s]?in|contract term)\b/i.test(message)) {
        changed = true;
        continue;
      }
      const facetLabel = ECHO_FACET_LABELS.find(([re]) => re.test(echo));
      if (facetLabel) {
        kept.push(ru ? facetLabel[1] : facetLabel[2]);
        changed = true;
        continue;
      }
      const tokens = echo.toLowerCase().replace(/[^a-z\s-]/g, ' ')
        .split(/\s+/).filter(Boolean);
      if (tokens.some((t) => ECHO_VERB_TOKENS.has(t))) {
        changed = true;
        continue; // verb-fragment echo: drop, facet owns it
      }
    }
    // Compound1553: non-price echo decline — a clause
    // fragment declined as a thing ("assembly mujhe khud
    // karni yahan listed nahi hai, is liye main is ka wada
    // nahi kar sakta"). The typed facet completes its half
    // cleanly; a named thing's decline ("Return postage kon
    // deta hai, ye tafseel yahan listed nahi") has no verb/
    // pronoun fragment directly before the decline and stays.
    const bareEcho = sentence.match(
      /^(.{1,60}?)\s+(?:yahan )?listed nahi(?: hai)?\b/i);
    if (bareEcho && !echo) {
      // Narrow: a short comma-free fragment carrying a
      // pronoun/verb ("assembly mujhe khud karni"). Clean
      // facet declines are longer, comma/dash-bearing, or
      // name the facet ("Gift wrapping aur uske charges
      // yahan listed nahi hain") and always stay.
      const tokens = bareEcho[1].toLowerCase()
        .replace(/[^a-z\s-]/g, ' ').split(/\s+/).filter(Boolean);
      const fragmentVerbs = new Set(['mujhe', 'khud', 'karni',
        'karne', 'lagenge', 'lagega', 'lagegi', 'dun', 'doon',
        // Compound1653: "wahan deliver yahan listed nahi
        // hai" beside the AU-only shipping answer.
        'wahan', 'deliver', 'karenge', 'honge', 'hoga',
        // Compound1753: "visitor tracking mein exactly
        // yahan listed nahi hai" and "engagement pehle nda
        // sign yahan listed nahi hai" are echo fragments —
        // the tracking-consent / NDA facets answer cleanly.
        'exactly', 'pehle', 'engagement']);
      if (tokens.length <= 6
        && !/[,;:—]/.test(bareEcho[1])
        && tokens.some((t) => fragmentVerbs.has(t))) {
        changed = true;
        continue;
      }
      // Brain2053 generic clause echo: a short comma-free
      // fragment whose every content word is copied from
      // the visitor's own clause ("firmness soft hard
      // choose…", "hamari office kaam sab…", "agar laptop
      // kharab jaye…") is facet grammar declined as a
      // thing, never an answer — the typed facet completes
      // its half by its clean name. A clean decline carries
      // a label word the visitor never said ("tadaad",
      // "options", "timeframe") or a comma, and stays.
      const echoStop = new Set(['yahan', 'listed', 'nahi', 'nahin',
        'hai', 'hain', 'is', 'liye', 'main', 'ka', 'ki', 'ke',
        'wada', 'sakta', 'sakti', 'andaza', 'lagaunga', 'not',
        'the', 'a', 'an', 'in', 'details']);
      const content = tokens.filter((t) => !echoStop.has(t));
      const msgTokens = new Set(String(message || '').toLowerCase()
        .replace(/[^a-z\s-]/g, ' ').split(/\s+/).filter(Boolean));
      const echoVerbs = new Set(['agar', 'jaye', 'jayega', 'choose',
        'sab', 'hota', 'hoti', 'hote', 'karte', 'karta', 'karti',
        'milega', 'milta', 'milti', 'lagte', 'lagta', 'chahiye',
        'hoga', 'hogi', 'honge', 'aana', 'aa',
        // Brain1053: "naya phone lein purane yahan listed
        // nahi" beside a data-transfer ask is the same
        // clause-echo garble — lein/lena/laga/bhej are the
        // ask's own verbs, never a named thing.
        'lein', 'lena', 'lete', 'leta', 'laga', 'lagate',
        'bhej', 'bhejte', 'bhejna', 'kar', 'karke', 'dete',
        'deta', 'deti', 'sakte', 'sakta', 'sakti']);
      if (content.length >= 3 && tokens.length <= 7
        && !/[,;:—()/]/.test(bareEcho[1])
        && content.some((t) => echoVerbs.has(t))
        && message && content.every((t) => msgTokens.has(t))) {
        changed = true;
        continue;
      }
    }
    // Brain0053: a shop-heading wash garble ("Shop the
    // Cooling Vest ko dhone... listed nahi") beside a wash
    // ask is a heading echo — the care-wash facet answers
    // by its clean name, the garbled product name drops.
    if (/^\s*shop the\b[^.]*\b(wash|dhone|dhona|machine wash)\b[^.]*\blisted nahi\b/i
        .test(sentence)
      && /\b(wash|dhona|dhone|machine wash)\b/i.test(message)) {
      changed = true;
      continue;
    }
    // Access-echo decline ("building delivery mere paas
    // listed nahi hai — shipping sirf …") names no access
    // answer; the delivery-access facet sentence replaces it.
    if (/^\s*(building|third floor|second floor|upstairs|floor)\s+delivery\b[^.]*\blisted nahi\b/i
      .test(sentence)) {
      changed = true;
      continue;
    }
    kept.push(sentence);
  }
  if (!changed || !kept.length) return text;
  return kept.join(' ').trim();
}

/**
 * Compound1453 misparse sentences, whatever composer made
 * them: (1) Scratch-classes decline beside a pet/fabric
 * damage ask; (2) bare garanti decline for a confidentiality
 * guarantee; (3) free-first-meeting prefix when free/paid
 * was never asked (the bound fee after the semicolon stays).
 * Each guard needs the ask context that makes it a misparse,
 * so the genuine class/warranty/free-meeting answers stay.
 */
function stripMisparseSentences(
  message: string, text: string, allowEmpty = false,
): string {
  const msg = String(message || '');
  const petScratch = /\bscratch\b/i.test(msg)
    && /\b(billi|cat|dog|kutte|pet|nakhun|claws?|fabric|sofa|leather|kharab|damage|furniture)\b/i.test(msg)
    && !/\b(class|classes|coding|programming|sikhate|seekh\w*|lessons?|course)\b/i.test(msg);
  const trustGuarantee = /\b(confidential|confidentiality|nda|non[-\s]?disclosure)\b/i.test(msg)
    && !/\b(warranty|garanti)\b/i.test(msg);
  const noFreeAsk = !/\b(free|paid)\b/i.test(msg);
  // Brain1653 misparses, whatever composer made them:
  // (1) tax-refund framing beside a results-guarantee /
  //     no-benefit refund ask with no tax in the ask;
  // (2) store-pickup decline beside a return-collection
  //     ask (collection from home is not self-pickup);
  // (3) durability/mazbooti decline beside a duration-of-
  //     effect ask (present-tense kitni dair chalta / how
  //     long the cooling lasts, no lifespan words).
  const guaranteeRefundAsk = /\b(guarantee|garanti|faida|benefit|results?)\b/i.test(msg)
    && /\b(refund|paisay wapas|money[-\s]?back|guarantee|garanti)\b/i.test(msg)
    && !/\btax\b/i.test(msg);
  // Brain0253: a genuine click-and-collect / store-pickup
  // ask beside a return-window half ("store se click and
  // collect … aur return window kitne din") is not a
  // return-collection ask — its store-pickup decline is
  // the asked half, never a misparse to strip.
  const returnCollectAsk = (/\b(return|returns|wapsi|wapas)\b[^?]{0,40}\b(pickup|pick up|collect\w*|collection|utha\w*)\b|\b(pickup|collect\w*|collection)\b[^?]{0,40}\b(return|returns|wapsi)\b/i.test(msg))
    && !/\bclick\s*(and|&)\s*collect\b|\bstore pickup\b|\bstore se\b[^?]{0,24}\b(click|pickup|collect)\b/i.test(msg);
  const effectDurationAsk = (/\b(kitni (dair|der)\s+(chalta|chalti)|thandak|cooling lasts|stays? cool|how long does the cooling|effect lasts)\b/i.test(msg)
    || (/\b(cooling|thandak)\b/i.test(msg)
      && /\b(kitni dair|kitni der|how long)\b/i.test(msg)))
    && !/\b(kitne saal|kitne arse|mazboot\w*|durable|durability|lifespan|chalega|chalegi)\b/i.test(msg)
    // EN future lifespan keeps its durability sentence.
    && !/\bhow long will\b[^?]{0,48}\blast\b/i.test(msg)
    && !/\b(battery|backup)\b/i.test(msg);
  // Brain1853 misparses, whatever composer made them:
  // (1) personal-data/privacy sentence beside a data-
  //     transfer service ask with no privacy in the ask;
  // (2) material/skin-safety sentence + sample-price echo
  //     beside a sample/swatch ask with no composition ask;
  // (3) media/picture sentence beside a remote/onsite
  //     delivery-mode ask with no genuine media ask;
  // (4) durability/mazbooti sentence beside a wet/rain
  //     usage ask with no lifespan ask ("barish mein
  //     chalega" is rain use, never how long it lasts);
  // (5) allergen echo garble beside a cross-contamination
  //     ask; (6) trade echo beside a clean trade-in answer.
  const dataTransferAsk = /\bdata[-\s]?(transfer|migration)\b|\b(transfer|migrate|migration)\b[^?]{0,48}\b(data|files?|photos?|contacts?)\b/i.test(msg)
    && !/\b(privacy|personal data|collect|gdpr|data protection)\b/i.test(msg);
  const sampleAsk1853 = /\b(samples?|swatch(?:es)?)\b/i.test(msg)
    && !/\b(kis cheez se bani|made of|made from|composition|material kya|fabric kya hai|skin safety|skin-safe)\b/i.test(msg);
  const remoteAsk1853 = /\b(remote|remotely|onsite|on-site|video call)\b/i.test(msg)
    && /\b(consultation|session|appointment|meeting|hoti|hogi|held|aana|onsite|on-site|remote)\b/i.test(msg)
    && !/\b(tasveer|tasveerein|photo|picture|image|media)\b[^?]{0,40}\b(bhej|send|dikhao|show)\b|\b(bhej|send|dikhao|show)\b[^?]{0,40}\b(tasveer|photo|picture|image|video)\b/i.test(msg);
  const wetRainAsk = (/\b(geela|geeli|barish|rain)\b/i.test(msg)
      || /\b(wet|dampen\w*)\b[^?]{0,56}\b(before|wear|use|putting)\b/i.test(msg))
    && !/\b(kitne saal|kitne arse|mazboot\w*|durable|durability|lifespan|how long will)\b/i.test(msg);
  const crossAsk1853 = /\bcross[-\s]?contamination\b/i.test(msg);
  const tradeInAsk1853 = /\btrade[-\s]?in\b/i.test(msg);
  // Brain1953 misparses, whatever composer made them:
  // (1) dry-cleaning SERVICE decline list (price/
  //     turnaround/stain/damage) beside a garment-care ask
  //     (dry clean vs ghar par/home wash, no service words);
  // (2) competitor names/prices refusal + compare steer +
  //     catalogue bullets beside a competitor-conflict ask
  //     (no names/prices/compare in the ask);
  // (3) size-fit / session-duration / origin / delivery-
  //     days / echo declines beside a custom/made-to-order
  //     ask (custom domain keeps its own framing).
  const garmentCareAsk1953 = /\bdry[- ]?clean\w*\b/i.test(msg)
    && /\b(ghar par|home|dho\w*|wash)\b/i.test(msg)
    && !/\b(service|price|rate|turnaround|stain|per item|laundry|pickup|same[- ]day)\b/i.test(msg);
  const conflictAsk1953 = (/\bconflict of interest\b/i.test(msg)
      || (/\bcompetitors?\b/i.test(msg)
        && /\b(kaam|working|work|check|saath|same time)\b/i.test(msg)))
    && !/\b(naam|names?|prices?|compare|comparison|versus|vs|cheaper|sasta|rate)\b/i.test(msg);
  const customAsk1953 = /\b(custom|made[- ]to[- ]order|bespoke)\b/i.test(msg)
    && /\b(size|order|ban\w*|made|sofa|furniture|dimensions?|lead time|haftay|weeks?)\b/i.test(msg)
    && !(/\b(custom domain|apne domain|white[-\s]?label|branding)\b/i.test(msg)
      && !/\b(custom size|custom order|made[- ]to[- ]order|bespoke|lead time)\b/i.test(msg));
  const exchangePostageAsk1953 = /\b(exchange|return postage|postage|replacement)\b/i.test(msg)
    && !/\b(shipping|delivery charges?|delivery cost)\b/i.test(msg);
  // Brain2053 misparses, whatever composer made them:
  // (1) smash-repair decline list + sibling-product duration
  //     beside a generic repair-service/turnaround/loaner
  //     ask with no smash/session in the ask;
  // (2) effectiveness/percentage proof garble beside a
  //     project team-size ask with no effectiveness ask;
  // (3) generic loyal/repeat discount + pack-saving steer
  //     beside a loyalty-points / birthday-discount ask —
  //     the two typed facets answer each half by name.
  const repairAsk2053 = (/\brepair(ing|s)?\b/i.test(msg) && !/\bsmash repair\b/i.test(msg))
    || (/\bloaner\b/i.test(msg) && !/\bsmash\b/i.test(msg));
  const teamSizeAsk2053 = /\b(kitne|how many)\b[^?]{0,36}\b(logon|log|people|team|staff|engineers?|employees?)\b|\bteam size\b/i.test(msg)
    && !/\b(effective|effectiveness|percentage|proof|asar)\b/i.test(msg);
  const loyaltyBirthdayAsk2053 = /\bloyalty (points?|program\w*|scheme|card)\b|\bbirthday\b[^?]{0,48}\b(discount|offer|special)\b/i.test(msg);
  // Compound2053 misparses, whatever composer made them:
  // (1) smash-repair / duration-echo / broken-thing echo
  //     declines beside a plain repair ask (no smash, no
  //     session duration in the ask);
  // (2) effectiveness/percentage proof garble beside an
  //     ask with no effectiveness/proof/results claim in it
  //     (team-size + remote mode bound it live);
  // (3) listed opening hours beside a takeaway/pickup/
  //     delivery-radius ask with no hours ask in it.
  const noEffectivenessAsk2053 = !/\b(effective|effectiveness|asar|proof|percentage|results? guarantee|guarantee)\b/i.test(msg);
  const takeawayAsk2053 = /\b(take[- ]?away|takeout|pickup|home delivery)\b/i.test(msg)
    && !/\b(opening hours|hours kya|kab khulta|timings?|open hours|business hours)\b/i.test(msg);
  // Compound2053: order collection ("collection ready
  // honay mein kitna time") is never personal-data
  // collection, and a delivery-duration decline beside a
  // pickup-time ask with no delivery-time ask is the
  // pickup half misbound.
  const collectionAsk2053 = /\b(pickup|collection)\b/i.test(msg)
    && /\b(ready|kitna time|how long|take[- ]?away)\b/i.test(msg)
    && !/\b(privacy|personal data|data collect|gdpr)\b/i.test(msg)
    && !/\bdelivery\b[^?]{0,40}\b(kitna time|kitne din|how long|how many days)\b/i.test(msg);
  // Compound2153 misparses, whatever composer made them:
  // a checkout-total sentence, a generic payment-details
  // decline or tax-invoice framing beside a payment-terms /
  // advance / NDA ask with no genuine checkout-total or
  // tax-invoice-receipt ask in it — the typed facets answer
  // each half by name, never a checkout misroute.
  const paymentAsk2153 = (/\bpayment terms\b|\bterms of payment\b|\bpayment ki terms\b|\b(invoice|billing) terms\b/i.test(msg)
      || (/\b(advance|deposit|upfront)\b/i.test(msg)
        && /\b(nda|non[-\s]?disclosure|confidentiality|payment)\b/i.test(msg)))
    && !/\bcheckout\b/i.test(msg)
    && !/\b(tax invoice|gst invoice|invoice (milega|milta hai|bheja|issue|receipt)|receipt milega)\b/i.test(msg);
  // Brain1053 misparses, whatever composer made them:
  // (1) pet-template sedation sentence (anxious/aggressive
  //     dog, muzzle) beside ANY human ask with no pet
  //     context — not dent only, every human vertical;
  // (2) setup-time dump beside a white-label/WhatsApp/
  //     channel ask with no setup/time ask in it;
  // (3) returns/exchange dump beside an extended-warranty
  //     / recycling ask with no returns ask in it.
  const petTemplateNoPetAsk1053 = !/\b(dog|cat|pet|grooming|muzzle|kutte|kutta|billi|vet|veterinary)\b/i.test(msg);
  const setupDumpUnasked1053 = /\b(white[-\s]?label|whatsapp|channels?|branding)\b/i.test(msg)
    && !/\b(setup|install|deploy|embed|kitna time|how long|kitni dair|minutes?)\b/i.test(msg);
  const returnsDumpUnasked1053 = /\b(extended warranty|recycl\w*)\b/i.test(msg)
    && !/\b(return|returns|exchange|refund|wapsi|wapas karna)\b/i.test(msg);
  if (!petScratch && !trustGuarantee && !noFreeAsk
    && !(petTemplateNoPetAsk1053
      && /\b(anxious \/ aggressive dog|aggressive dog|muzzle)\b/i.test(text))
    && !setupDumpUnasked1053 && !returnsDumpUnasked1053
    && !guaranteeRefundAsk && !returnCollectAsk
    && !effectDurationAsk && !dataTransferAsk && !sampleAsk1853
    && !remoteAsk1853 && !wetRainAsk && !crossAsk1853
    && !tradeInAsk1853 && !garmentCareAsk1953
    && !conflictAsk1953 && !customAsk1953
    && !exchangePostageAsk1953 && !repairAsk2053
    && !teamSizeAsk2053 && !loyaltyBirthdayAsk2053
    && !takeawayAsk2053 && !collectionAsk2053
    && !paymentAsk2153) return text;
  // Compound1653: a store-pickup decline beside a return-
  // pickup ask ("return pickup aap karenge kya?" -> "Store
  // pickup yahan listed nahi hai — listed tareeqa delivery
  // hai") answers a question never asked; the return-pickup
  // facet answers its half by name. A genuine store-pickup
  // ask keeps its decline.
  const returnPickupAsk = /\breturn pickup\b|\bpickup\b[^?]{0,36}\b(return|wapas)\b|\b(return|wapas)\b[^?]{0,36}\b(pickup|collect)\b/i.test(msg)
    && !/\bstore pickup\b|\bpickup from (the )?store\b|\bstore se pickup\b|\bclick\s*(and|&)\s*collect\b/i.test(msg);
  // Compound1653: the included-vs-extra-charge template
  // beside an ask that never mentioned an extra charge
  // (gift price-tag ask) is a misparse, not an answer.
  const noExtraChargeAsk = !/\b(extra|additional|separate|alag)\b[^?]{0,32}\b(charge|charges|fee|fees|cost)\b|\bcharged separately\b/i.test(msg);
  // Brain1753 misparses, whatever composer made them:
  // (1) team-training sentence beside an agent-training ask
  //     with no genuine team/staff training ask;
  // (2) anxious-dog/muzzle sedation sentence beside a
  //     dental/human sedation ask with no pet context;
  // (3) wrong-size exchange policy beside a which-size ask
  //     with no genuine exchange/return ask;
  // (4) water-capacity decline beside a private-dining /
  //     group capacity ask with no water/bottle context;
  // (5) duration-echo decline beside a price-match claim
  //     window ask (kitne din ke andar claim is a claim
  //     window, never a session/product duration).
  const agentTrainingAsk = /\b(train|training)\b[^?]{0,64}\b(agent|bot|ai|chatbot|pdf|documents?|knowledge)\b|\b(agent|bot|ai|chatbot|pdf|documents?)\b[^?]{0,64}\b(train|training)\b/i.test(msg)
    && !/\b(team|staff|employees?)\b[^?]{0,32}\btraining\b|\btraining\b[^?]{0,32}\b(team|staff|employees?)\b/i.test(msg);
  // Brain0853 misparses, whatever composer made them:
  // (1) sofa-colour / upstairs-access decline beside a
  //     white-glove room-placement ask (no colour, no
  //     floor/stairs in the ask);
  // (2) shopping-quiz hijack + size-chart decline beside
  //     a virtual try-on / size-quiz AVAILABILITY ask
  //     (asking whether it exists, not starting a quiz);
  // (3) discovery-call / first-meeting services dump
  //     beside an NDA / references / case-studies ask
  //     (no discovery/free-call/booking ask in it);
  // (4) SLA-credits / guarantee-period garble beside a
  //     SOC2/ISO + uptime-SLA ask (no credits, no
  //     warranty period in the ask).
  const whiteGloveAsk0853 = /\bwhite[-\s]?glove\b/i.test(msg)
    && !/\b(colour|color|rang|floor|manzil|stairs|seedhiyan|lift|elevator|upstairs)\b/i.test(msg);
  const tryOnAsk0853 = /\b(virtual try[-\s]?on|size quiz)\b/i.test(msg)
    && !/\b(start|shuru|quiz karna hai|quiz karo|take the quiz|measurement|naap|chest)\b/i.test(msg);
  const trustAsk0853 = /\b(nda|non[-\s]?disclosure|references|case stud\w*)\b/i.test(msg)
    && !/\b(discovery call|free (call|consultation|meeting)|book|booking|schedule)\b/i.test(msg);
  const socSlaAsk0853 = /\b(soc ?2|iso|sla|uptime)\b/i.test(msg)
    && !/\b(credits?|muddat|warranty period|guarantee period)\b/i.test(msg);
  const dentalSedationAsk = /\bsedation\b/i.test(msg)
    && /\b(dental|dentist|treatment|clinic|doctor|procedure|surgery|mujhe|patient|anxiety)\b/i.test(msg)
    && !/\b(dog|cat|pet|grooming|muzzle|kutte|kutta|billi)\b/i.test(msg);
  const whichSizeAsk = /\b(konsa|which|what) size\b|\bchest\b[^?]{0,40}\bsize\b|\bsize\b[^?]{0,40}\b(loon|choose|pick|bara|chota|between|beech)\b/i.test(msg)
    && !/\b(exchange|return|wrong size|galat size|size galat)\b/i.test(msg);
  const venueCapacityAsk = /\b(private dining|group booking|capacity)\b/i.test(msg)
    && /\b(logon|log|people|guests|persons|seats?|baithne|dining|group|booking|table)\b/i.test(msg)
    && !/\b(paani|pani|water|bottle|tank|litres?|liters?|fountain)\b/i.test(msg);
  const priceMatchAsk1753 = /\bprice[-\s]?match\w*\b/i.test(msg)
    && !/\b(duration|session|appointment|how long (does|will|is)|kitna time lagta|kitni der lagti)\b/i.test(msg);
  // Compound1853 misparses, whatever composer made them:
  // (1) shipping/recipient-address dump beside a gift
  //     slip/note/wrap ask with no shipping or recipient-
  //     address ask — shipping never dumps unasked;
  // (2) tax-invoice framing beside a gift slip/invoice ask
  //     with no tax ask;
  // (3) gift-card product decline beside a note-card ask,
  //     and a gift-wrap+message decline beside a gift-note
  //     ask with no wrap ask (the note facet answers clean);
  // (4) live-stock decline beside a gift facet ask with no
  //     stock ask, and a wrap-confirm steer beside the bound
  //     wrap answer;
  // (5) included-vs-extra template quoting the standard
  //     delivery charge beside a floor extra-charge ask.
  // Compound1953 misparses, whatever composer made them:
  // (1) effectiveness/percentage proof garble beside a
  //     price-match proof ask with no effectiveness ask —
  //     proof-required is a policy half, never a claim
  //     about how effective anything is;
  // (2) shipping dump beside an exchange-postage /
  //     replacement ask with no shipping-charge ask —
  //     postage paid by the customer is not a shipping
  //     charge answer, shipping never dumps unasked.
  const giftFacetAsk1853 = /\bgift[-\s]?(wrap|wrapping|note|message)\b|\b(price|qeemat)\b[^?]{0,32}\b(slip|parchi|invoice|tag)\b|\b(slip|parchi)\b[^?]{0,48}\b(gift|tohfa|tohfe|parcel|price|baghair)\b|\b(note|message)\b[^?]{0,40}\b(gift|tohfa|tohfe|add|likh\w*)\b/i.test(msg);
  const shippingAsked1853 = /\b(shipping|delivery charges?|delivery cost|postage|dispatch)\b|\b(recipient|dost|friend)\b[^?]{0,48}\b(address|delivery|deliver)\b|\baddress par (deliver|bhej|delivery)\b|\bdeliver\w*\b[^?]{0,40}\b(address|recipient|friend|dost)\b|\bkahan (deliver|shipping)\b|\bshipping kitne\b/i.test(msg);
  const giftNoteAsk1853 = /\bgift\s*(note|message)\b|\bgift card\b[^?]{0,32}\b(note|message|likh\w*)\b|\bcard par (note|message)\b|\b(note|message)\b[^?]{0,40}\b(gift|tohfa|tohfe|add|likh\w*)\b/i.test(msg);
  const giftWrapAsk1853 = /\bgift[-\s]?(wrap|wrapping|wrapped)\b/i.test(msg);
  const floorExtraAsk1853 = /\b(manzil|floor|lift|stairs|seedhiyan|upstairs|room tak|kamre tak)\b/i.test(msg)
    && /\b(extra|additional|separate|alag)\b[^?]{0,32}\b(charge|charges|fee|fees|cost)\b/i.test(msg);
  if (!petScratch && !trustGuarantee && !noFreeAsk && !returnPickupAsk
    && !noExtraChargeAsk && !agentTrainingAsk && !dentalSedationAsk
    && !whichSizeAsk && !venueCapacityAsk && !priceMatchAsk1753
    && !dataTransferAsk && !sampleAsk1853 && !remoteAsk1853
    && !wetRainAsk && !crossAsk1853 && !tradeInAsk1853
    && !garmentCareAsk1953 && !conflictAsk1953
    && !customAsk1953
    && !giftFacetAsk1853 && !floorExtraAsk1853
    && !(petTemplateNoPetAsk1053
      && /\b(anxious \/ aggressive dog|aggressive dog|muzzle)\b/i.test(text))
    && !setupDumpUnasked1053 && !returnsDumpUnasked1053
    && !exchangePostageAsk1953 && !repairAsk2053
    && !teamSizeAsk2053 && !loyaltyBirthdayAsk2053
    && !takeawayAsk2053 && !collectionAsk2053
    && !paymentAsk2153) return text;
  let changed = false;
  const kept: string[] = [];
  for (const sentence of text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean))) {
    if (giftFacetAsk1853 && !shippingAsked1853
      && (/\bshipping\b[^.]{0,90}\b(listed hai|free hai|delivery addresses|free shipping)\b/i.test(sentence)
        || /\bfree shipping\b/i.test(sentence)
        || /\bcheckout par koi shipping charge\b/i.test(sentence)
        || /\bcheckout par gift lene wale ka delivery address\b/i.test(sentence)
        || /\bgift (seedha|ke liye product seedha) lene wale ke address\b/i.test(sentence)
        || /\bseedha recipient\b[^.]{0,60}\baddress par bhejna listed\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (giftFacetAsk1853 && !/\btax\b/i.test(msg)
      && (/\btax invoice\b/i.test(sentence)
        || /\binvoice can be issued\b/i.test(sentence))) {
      changed = true; continue;
    }
    // Compound2153: a confidentiality-agreement echo
    // decline ("confidentiality agreement sign yahan
    // listed nahi") beside the clean NDA decline is a
    // duplicate half — the NDA facet owns it by name.
    if (/\bconfidentiality agreement\b/i.test(msg)
      && /\bconfidentiality agreement sign\b[^.]{0,60}\b(listed nahi|not listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    // Compound2153: checkout-total / generic payment-
    // details / tax-invoice sentences beside a payment-
    // terms + advance + NDA ask are misroutes, never
    // answers to those halves.
    if (paymentAsk2153
      && (/\bcheckout\b[^.]{0,60}\btotal\b/i.test(sentence)
        || /\bpayment details\b[^.]{0,60}\b(listed nahi|not listed|listed)\b/i.test(sentence)
        || /\btax invoice\b/i.test(sentence)
        || /\binvoice can be issued\b/i.test(sentence)
        // The order-number steer trailing a stripped tax-
        // invoice sentence, and a data-confidential decline
        // beside a confidentiality-AGREEMENT (NDA) ask with
        // no data-confidentiality half, are the same
        // misparse family.
        || /\border number\b[^.]{0,80}\binvoice\b/i.test(sentence)
        || (/\bconfidentiality agreement\b/i.test(msg)
          && !/\b(information|data|baat)\b[^?]{0,36}\b(confidential|private|mehfooz)\b|\bkhufiya\b/i.test(msg)
          && /\bdata confidential rehna\b/i.test(sentence)))) {
      changed = true; continue;
    }
    if (giftNoteAsk1853
      && (/^\s*gift card\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)
        || (!giftWrapAsk1853
          && /\bgift wrap (ya|or) gift message\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)))) {
      changed = true; continue;
    }
    if (giftFacetAsk1853 && !/\b(stock|inventory)\b/i.test(msg)
      && /\b(live stock|stock\/availability)\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (giftWrapAsk1853
      && /\bteam se confirm kar dein ke gift wrap mumkin hai ya nahi\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (floorExtraAsk1853
      && /\bprice\/package mein shamil hai ya extra\/alag charge hai\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (guaranteeRefundAsk && /\btax refund\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (dataTransferAsk
      && (/\bpersonal data\b[^.]{0,90}\b(collect|listed nahi|not listed)\b/i.test(sentence)
        || /\b(exact privacy|privacy tafseel|privacy details)\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (sampleAsk1853
      && (/\b(material|fabric)\b[^.]{0,80}\b(skin safety|skin-safe)\b/i.test(sentence)
        || /^\s*fabric\/material ki tafseel\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)
        || /\bthe fabric\/material is not listed\b/i.test(sentence)
        || /\bsamples?\b[^.]{0,48}\bprice\b[^.]{0,70}\b(listed nahi|not listed)\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (remoteAsk1853
      && (/\btasveer\/video\b[^.]{0,90}\b(nahi bhej|listed nahi|not listed)\b/i.test(sentence)
        || /\bmedia\b[^.]{0,80}\b(listed nahi|not listed|listed tafseel mein nahi)\b/i.test(sentence)
        || /\btasveerein dekh sakte\b/i.test(sentence)
        || /\b(picture|photo|image)s?\b[^.]{0,80}\b(cannot send|can't send|not listed|product page)\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (wetRainAsk
      && /\b(mazboot\w*|durability|kitne arse chalega|how durable)\b/i.test(sentence)
      && /\b(listed nahi|not listed|invent nahi|will not invent)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (crossAsk1853
      && /\ballergen ki tafseel ki tafseel\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (tradeInAsk1853
      && /\btrade is not in the listed details\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (garmentCareAsk1953
      && (/\bdry cleaning karwana\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)
        || /\bdry cleaning\b[^.]*\b(turnaround|stain removal|damage compensation)\b[^.]*\b(confirm nahi|listed nahi|not listed)\b/i.test(sentence)
        || /\bwashing guidance for\b[^.]*\b(not listed|listed nahi)\b/i.test(sentence)
        || /\bko dhulne\/wash karne ki tafseel\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (conflictAsk1953
      && (/\bcompetitors ke naam\b|\bcan'?t name competitors\b|\bcannot name competitors\b/i.test(sentence)
        || /\b(jo yahan listed hai|what is listed here)\b[^.]*\b(compare|khud compare)\b/i.test(sentence)
        || /\bkisi cheez ki tafseel chahiye\b/i.test(sentence)
        || /\bwant detail on any of these\b/i.test(sentence)
        || /^\s*check competitor\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)
        || /^\s*[•\-*]\s/.test(sentence))) {
      changed = true; continue;
    }
    if (customAsk1953
      && ((/\bexact fit\b/i.test(sentence)
          && /\b(wada nahi|cannot promise|can not promise|listed nahi|not listed)\b/i.test(sentence))
        || /\bki duration\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)
        || /\bhow long the\b[^.]*\btakes is not listed\b/i.test(sentence)
        || /\borigin \/ where it is made\b/i.test(sentence)
        || /\b(banne|haftay lagein)\b[^.]*\bki tafseel\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)
        || /\b(team se size confirm|confirm the size)\b/i.test(sentence)
        || (!/\b(delivery|shipping|dispatch|deliver)\b/i.test(msg)
          && /\b(delivery mein kitne din|how many days delivery takes)\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)))) {
      changed = true; continue;
    }
    if (agentTrainingAsk && /\bteam training\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (dentalSedationAsk
      && /\b(anxious \/ aggressive dog|aggressive dog|muzzle)\b/i.test(sentence)
      && /\bsedation\b/i.test(sentence)) {
      changed = true; continue;
    }
    // Brain1053: pet template on any human vertical.
    if (petTemplateNoPetAsk1053
      && /\b(anxious \/ aggressive dog|aggressive dog|muzzle)\b/i.test(sentence)
      && /\bsedation\b/i.test(sentence)) {
      changed = true; continue;
    }
    // Brain1053: setup-time dump substituted for the
    // WhatsApp/white-label half.
    if (setupDumpUnasked1053
      && (/\bsetup time\b/i.test(sentence)
        || /\bdeploy in under\b/i.test(sentence)
        || /\bmost teams deploy\b/i.test(sentence))) {
      changed = true; continue;
    }
    // Brain1053: returns dump substituted for the
    // recycling half beside extended warranty.
    if (returnsDumpUnasked1053
      && (/\breturns are accepted\b/i.test(sentence)
        || /\bexchange\/return ke baray mein\b/i.test(sentence)
        || /\breturn(s)? (policy|window)\b[^.]*\b(listed hai|is listed)\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (whiteGloveAsk0853
      && (/\b(colour|color) options\b/i.test(sentence)
        || /\bwhite (colour|color)\b[^.]*\b(wada|promise|listed nahi|not listed)\b/i.test(sentence)
        || /\b(upar wali manzil|upstairs floor)\b[^.]*\bdelivery\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (tryOnAsk0853
      && (/^\s*quick quiz\b/i.test(sentence)
        || /\bwhat are you shopping for\b/i.test(sentence)
        || /\bsize (chart|guidance)\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)
        || /\bsize-by-measurement\b/i.test(sentence)
        || /\bmeasurement \(cm\) bhej dein\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (trustAsk0853
      && (/\bdiscovery call\b[^.]*\b(listed hai|is listed|free|introductory)\b/i.test(sentence)
        || /\b(alag listed service|separate listed service)\b/i.test(sentence)
        || /\b(request note kar dun|note a request for it)\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (socSlaAsk0853
      && (/\bsla credits\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)
        || /\bguarantee ki muddat\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (whichSizeAsk && /\bwrong[-\s]?size exchange\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (venueCapacityAsk
      && /\bcapacity \(kitna paani|kitna paani aata hai|how much water it holds\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (priceMatchAsk1753
      && /\bduration\b[^.]{0,70}\b(listed nahi|not listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (priceMatchAsk1753
      && !/\b(effective|effectiveness|percentage|asar)\b/i.test(msg)
      && /\b(kitna effective|how effective|effectiveness|percentage)\b/i.test(sentence)
      && /\bproof\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (repairAsk2053
      && (/\bsmash repair\b/i.test(sentence)
        || /\bduration\b[^.]{0,80}\b(listed nahi|not listed)\b/i.test(sentence)
        || /^\s*agar\b[^.]{0,48}\bkharab\b[^.]{0,48}\blisted nahi\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (noEffectivenessAsk2053
      && /\b(kitna effective|how effective|effectiveness|percentage)\b/i.test(sentence)
      && /\b(proof|listed nahi|not listed|invent)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (takeawayAsk2053
      && /^\s*(listed hours|opening hours|hours listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (collectionAsk2053
      && (/\bpersonal data\b/i.test(sentence)
        || /\b(privacy tafseel|exact privacy|privacy details)\b/i.test(sentence)
        || (/\b(takeaway|order)\b/i.test(sentence)
          && /\bduration\b[^.]{0,60}\b(listed nahi|not listed)\b/i.test(sentence)
          && !/\bpickup ready\b/i.test(sentence))
        || (/\bdelivery\b/i.test(sentence)
          && /\b(duration|how many days delivery|delivery mein kitne din)\b[^.]{0,60}\b(listed nahi|not listed)\b/i.test(sentence)))) {
      changed = true; continue;
    }
    if (exchangePostageAsk1953
      && (/\bfree shipping\b/i.test(sentence)
        || /\bshipping ke baray mein listed\b/i.test(sentence)
        || /\bestimated delivery\b[^.]{0,60}\bfree shipping\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (repairAsk2053
      && (/\bsmash repair\b/i.test(sentence)
        || (/\bduration\b/i.test(sentence)
          && /\b(listed nahi|not listed)\b/i.test(sentence)
          && !/\b(session|consultation|appointment|class|lesson|treatment)\b/i.test(msg))
        || /\bexact tafseel team confirm kar degi\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (teamSizeAsk2053
      && ((/\b(kitna effective|how effective|effectiveness|percentage)\b/i.test(sentence)
          && /\b(proof|listed nahi|not listed|dawa)\b/i.test(sentence))
        // Venue seating capacity beside a project team-size
        // ask ("how many people will work on my project" ->
        // "capacity (how many people it seats)") is the same
        // misparse class; a genuine capacity/booking ask
        // keeps its sentence (guarded by teamSizeAsk2053's
        // no-effectiveness shape plus no booking in the ask).
        || (/\bcapacity\b[^.]{0,60}\b(seats?|baithne|how many people it)\b/i.test(sentence)
          && !/\b(booking|table|reserve|capacity|seats?)\b/i.test(msg)))) {
      changed = true; continue;
    }
    if (loyaltyBirthdayAsk2053
      && (/\bloyal ya dobara order\b/i.test(sentence)
        || /\bno separate loyal\b/i.test(sentence)
        || /\bjo bachat listed hai woh pack\/bundle\b/i.test(sentence)
        || /\blisted saving is in pack\/bundle\b/i.test(sentence))) {
      changed = true; continue;
    }
    if (returnCollectAsk && /\bstore pickup\b/i.test(sentence)
      && /\b(listed nahi|not listed|wada nahi|cannot promise)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (effectDurationAsk
      && /\b(mazboot\w*|durability|kitne arse chalega|how durable)\b/i.test(sentence)
      && /\b(listed nahi|not listed|invent nahi|will not invent)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (petScratch
      && /\bscratch classes\b|\bclasses for children\b/i.test(sentence)
      && /\b(listed nahi|not listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (trustGuarantee
      && /^\s*(garanti|guarantee)\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (returnPickupAsk
      && /^\s*store pickup\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (noExtraChargeAsk
      && /\bincluded in the price\/package or an extra charge\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (noFreeAsk
      && /\bfree (pehli|pehla|first|initial|introductory)\b[^;.]*\b(meeting|visit|consultation|call)\b[^;.]*\b(listed nahi|not listed)\b/i.test(sentence)) {
      const rest = sentence.split(/;\s*/).slice(1).join('; ').trim();
      changed = true;
      if (rest) kept.push(rest[0].toUpperCase() + rest.slice(1));
      continue;
    }
    kept.push(sentence);
  }
  if (!changed || (!kept.length && !allowEmpty)) return text;
  return kept.join(' ').trim();
}

/**
 * Compound1453: a full service/product catalogue dump
 * trailing clean facet declines ("NDA … listed nahi.
 * Confidential … listed nahi. Yahan listed services ye
 * hain: … In mein se kisi ke baray mein poochein…") is
 * noise, not an answer. Suppressed when trust facets were
 * asked or 2+ facets already declined cleanly — a lone
 * service-scope decline keeps its listed-services steer,
 * and an explicit services/options ask keeps its list.
 */
function stripCatalogueDumpAfterDeclines(
  message: string, text: string,
): string {
  const msg = String(message || '');
  if (/\b(kya kya|what|which|list)\b[^?]{0,32}\b(services?|products?|options?|features?)\b|\b(services?|products?)\b[^?]{0,24}\b(kya kya|list|batao|bata dein)\b/i.test(msg)) {
    return text;
  }
  const sentences = text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean));
  const declines = sentences.filter((s) =>
    /\b(listed nahi|not listed|wada nahi|cannot promise)\b/i.test(s)).length;
  const trustAsk = /\b(nda|non[-\s]?disclosure|confidential|confidentiality)\b/i.test(msg)
    // Brain1653: a catalogue dump trailing guarantee/refund
    // or return-collection facet answers is noise, never an
    // answer to those halves.
    || (/\b(guarantee|garanti|faida|benefit|results?)\b/i.test(msg)
      && /\b(refund|paisay wapas|money[-\s]?back)\b/i.test(msg)
      && !/\btax\b/i.test(msg))
    || /\b(return|returns|wapsi)\b[^?]{0,40}\b(pickup|collect\w*|collection)\b/i.test(msg)
    // Compound1753: a catalogue dump trailing alterations,
    // client-references, tracking-consent or extended-
    // warranty/accidental-damage facet answers is noise,
    // never an answer to those halves.
    || /\b(alterations?|tailoring|silai)\b/i.test(msg)
    || /\bclient references?\b|\breferences?\b[^?]{0,48}\b(clients?|purane|previous|past)\b/i.test(msg)
    || (/\bconsent\b/i.test(msg)
      && /\b(tracking|visitor|analytics)\b/i.test(msg))
    || /\b(extended warranty|accidental damage)\b/i.test(msg)
    // Compound1853: a catalogue dump trailing gift slip/
    // note/wrap, insurance-papers, team-login/per-website
    // or floor-delivery facet answers is noise.
    || /\bgift[-\s]?(wrap|wrapping|note|message)\b|\b(slip|parchi)\b[^?]{0,40}\b(gift|parcel|price)\b/i.test(msg)
    || /\binsurance\b|\bhealth fund\b/i.test(msg)
    || /\b(team|multiple)\b[^?]{0,48}\b(login|seats?)\b|\bhar website\b[^?]{0,48}\bagent\b/i.test(msg)
    || (/\b(manzil|floor|lift|stairs|upstairs)\b/i.test(msg)
      && /\b(extra|alag)\b[^?]{0,32}\bcharge\b/i.test(msg))
    // Brain1953: a catalogue dump trailing competitor-
    // conflict or custom-order facet answers is noise.
    || /\bconflict of interest\b/i.test(msg)
    || (/\bcompetitors?\b/i.test(msg)
      && /\b(kaam|working|work|check|saath)\b/i.test(msg)
      && !/\b(naam|names?|prices?|compare|versus|vs)\b/i.test(msg))
    || /\b(custom size|custom order|made[- ]to[- ]order|bespoke)\b/i.test(msg)
    // Compound1953: a catalogue/menu dump trailing
    // packaging, split-bill, replacement-arrival or
    // price-match facet answers is noise.
    || /\b(packaging|cardboard)\b/i.test(msg)
    || /\bbill split\b|\bsplit\b[^?]{0,32}\bbill\b/i.test(msg)
    || /\b(replacement|naya size)\b/i.test(msg)
    || /\bprice[-\s]?match\w*\b/i.test(msg)
    // Brain2053 + Compound2053: a catalogue/menu/services
    // dump trailing repair/loaner, trial/firmness,
    // team-size/onsite-remote, loyalty/birthday,
    // chew-safety, takeaway, pickup-time or
    // delivery-radius facet answers is noise.
    || /\brepair(ing|s)?\b|\bloaner\b/i.test(msg)
    || /\btrial nights?\b|\bsleep trial\b|\bhome trial\b|\bfirmness\b/i.test(msg)
    || /\b(kitne|how many)\b[^?]{0,36}\b(logon|log|people|members?)\b[^?]{0,36}\b(team|project)\b/i.test(msg)
    || (/\b(remote|onsite|on-site)\b/i.test(msg)
      && /\b(office|kaam|work|consultation|session)\b/i.test(msg))
    || /\bloyalty (points?|program\w*)\b|\bbirthday\b[^?]{0,48}\b(discount|offer)\b/i.test(msg)
    || /\b(chaba\w*|chew\w*)\b[^?]{0,56}\b(safe|toxic)\b/i.test(msg)
    || /\b(take[- ]?away|takeout)\b/i.test(msg)
    || (/\b(pickup|collection)\b/i.test(msg)
      && /\b(kitna time|how long|ready)\b/i.test(msg))
    || (/\b(delivery|deliver)\b/i.test(msg)
      && /\b(kitni door|how far|radius|delivery area)\b/i.test(msg))
    // Brain2153: a catalogue/services dump trailing post-
    // cancel, city-compare, installation, first-visit or
    // RTL facet answers is noise, never an answer.
    || (/\bcancel\w*\b/i.test(msg)
      && /\b(widget|access|refund)\b/i.test(msg))
    || /\b(same time|utna hi time|city[- ]?wise)\b/i.test(msg)
    || /\binstallation\b|\binstall\b[^?]{0,32}\b(home|ghar)\b/i.test(msg)
    || /\b(pehli|first)\b[^?]{0,32}\b(visit|appointment)\b/i.test(msg)
    || /\brtl\b|\bright[- ]to[- ]left\b/i.test(msg)
    // Compound2153: a catalogue/services dump trailing a
    // payment-terms/advance/NDA answer or a priced
    // multi-buy basket (total + buy link asked) is noise,
    // never an answer to those halves.
    || /\bpayment terms\b|\bterms of payment\b|\bpayment ki terms\b/i.test(msg)
    || (/\b(advance|deposit|upfront)\b/i.test(msg)
      && /\b(nda|non[-\s]?disclosure|confidentiality|payment)\b/i.test(msg))
    || (/\b(buy link|order link|link bhej|link do)\b/i.test(msg)
      && /\btotal\b/i.test(msg))
    // Brain2253: a catalogue/services dump trailing team-
    // size/industries, private-party/corkage, storage or
    // websites/team-members facet answers is noise.
    || /\bteam\b[^?]{0,32}\b(kitni|how (big|large))\b/i.test(msg)
    || /\b(industries|sectors?)\b/i.test(msg)
    || /\b(private party|private dining|corkage|byo)\b/i.test(msg)
    || (/\bdata\b/i.test(msg)
      && /\b(store|stored|storage|host|servers?|gdpr)\b/i.test(msg))
    || (/\b(websites?|sites?)\b/i.test(msg)
      && /\b(plan|widget)\b/i.test(msg))
    // Brain2353: a catalogue/services dump trailing
    // uptime/backup, onboarding, chew/cat, address/cancel,
    // alteration/monogram, custom-size, weekend-emergency,
    // retainer/engagement or kids/high-chair facet answers
    // is noise.
    || /\b(uptime|sla|monogram|embroidery|high ?chair|choti kursi)\b/i.test(msg)
    || (/\b(data|workspace)\b/i.test(msg)
      && /\b(backup|export)\b/i.test(msg))
    || (/\b(setup|support|training)\b/i.test(msg)
      && /\b(time|hours|kis time|milti|milegi|available)\b/i.test(msg))
    || /\b(chew[- ]?(proof|resistant)|chaba\b[^?]*\bphat)/i.test(msg)
    || (/\baddress\b/i.test(msg) && /\b(change|badal)\b/i.test(msg))
    || /\b(custom size|bespoke|marzi ke size)\b/i.test(msg)
    || (/\b(weekend|saturday|sunday|itwaar)\b/i.test(msg)
      && /\bemergenc\w*\b/i.test(msg))
    || /\b(minimum engagement|retainer)\b/i.test(msg);
  // Compound1553: a catalogue/pricing dump trailing a
  // compound answer (delivery+assembly, cancel+data) is
  // noise even when the halves were quoted, not declined —
  // the compound gate covers it; a lone scope decline
  // (single clause) keeps its listed-services steer.
  const compoundAsk = facetClauses(msg)
    .filter((c) => c.split(/\s+/).filter(Boolean).length >= 3).length >= 2;
  if (!trustAsk && declines < 2 && !compoundAsk) return text;
  const pricingAsked = /\bpricing\b|\bplans? ki price\b|\bprice of (the )?plans?\b/i.test(msg);
  let changed = false;
  const kept = sentences.filter((sentence) => {
    if (/^\s*(yahan\s+)?listed (services|products|features|cheezein|items|options) (ye hain|here are)\b/i.test(sentence)
      || /^\s*the listed (services|products|features|items) are\b/i.test(sentence)
      || /\bin mein se kisi\b[^.]*\b(poochein|bata dun|bata dein)\b/i.test(sentence)
      || /\bask (me )?about any of (these|them)\b/i.test(sentence)
      // Compound1853: catalogue/plan-price steers trailing
      // a facet answer ("Chahein to listed products bata
      // dun?", "Kisi listed plan ki price chahiye…").
      || /\bchahein to listed (products|services|cheezein|items) bata dun\b/i.test(sentence)
      || (!pricingAsked
        && /\bkisi listed plan ki price chahiye\b/i.test(sentence))
      // Compound1553: pricing dump beside a cancel/data
      // answer when pricing was never asked.
      || (!pricingAsked
        && /^\s*pricing listed ye hai\b/i.test(sentence))
      || (!pricingAsked
        && /^\s*the listed pricing is\b/i.test(sentence))) {
      changed = true; return false;
    }
    return true;
  });
  if (!changed || !kept.length) return text;
  return kept.join(' ').trim();
}

function stripUnaskedPriceDump(
  message: string, text: string, kb: string,
): string {
  const msg = String(message || '').toLowerCase();
  const titles = [...String(kb || '').matchAll(
    /(?:Product|Service):\s*([^\n]+)/gi)].map((m) => m[1].trim());
  const namedTitle = titles.some((title) => {
    const toks = title.toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/).filter((w) => w.length >= 4);
    return toks.some((t) => t.length >= 5 && msg.includes(t));
  });
  const priceAsked = /\b(price|cost|qeemat|keemat|how much|kitna|kitni|kitne)\b/i
    .test(msg)
    && !/\b(retainer|lock[-\s]?in|trade[-\s]?in|installments?|qist\w*|emi|booking fee)\b/i
      .test(msg);
  // Brain1653: kitna/kitni alone is not a named-item price
  // ask — "trade-in par discount kitna", "kitni dair chalta
  // hai", "return pickup charge kitna hoga" ask a facet
  // quantity, so a pure listed-price sentence beside the
  // facet decline is a stray sibling price and never ships.
  // A price asked for a named listed item (price/qeemat/how
  // much/kitne ka beside a named title) and a genuine buy
  // ask keep their price.
  const namedTitleRelaxed = titles.some((title) => title
    .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 4)
    .some((t) => new RegExp(`\\b${t}\\b`).test(msg)));
  // An explicit price/fee ask keeps its bound price even
  // when the priced record is bound by context, not named
  // ("pehli dental visit, fees kitni hai" binds the checkup
  // fee) — unless the price word is bound to a facet noun
  // (assembly/booking/collection/cancel fee, price tag),
  // which is that facet's quantity, never an item price.
  // Brain1753: bare "price … booking" across clauses
  // ("pizza ki price kitni hai aur private dining booking
  // ke liye deposit…") is a named-item price beside a
  // booking/deposit clause, never a booking fee — booking
  // binds only fee-first ("booking fee") or booking-first
  // ("booking ki price") shapes below.
  const facetBoundPrice = /\b(assembly|booking|reservation|delivery|collection|return pickup|cancel\w*|retainer|gift[-\s]?wrap|trade[-\s]?in|price tag)\b[^?]{0,32}\b(price|fee|fees|cost|charge|charges)\b|\b(price|fee|fees|cost|charge|charges)\b[^?]{0,32}\b(assembly|delivery|collection|return pickup|cancel\w*|retainer|gift[-\s]?wrap|trade[-\s]?in|tag)\b/i
      .test(msg)
    // Brain1753: a price-match ask is a policy ask, never a
    // named-item price ask ("price match karte hain" bound
    // the Laptop Stand sibling price + shipping live); a
    // private-dining capacity/deposit ask likewise carries
    // no item price.
    || /\bprice[-\s]?match\w*\b/i.test(msg)
    // Brain1853: wet/rain usage, data-transfer, sample,
    // remote/deliverables and cross-contamination asks are
    // facet asks, never a named-item price ask — a bare
    // sibling price beside their decline never ships. An
    // explicit named-item price word keeps its price.
    || ((/\b(geela|barish|data[-\s]?(transfer|migration)|samples?|swatch(?:es)?|remote|onsite|on-site|deliverables?|cross[-\s]?contamination)\b/i.test(msg)
        || /\bvideo call\b[^?]{0,64}\b(consultation|session|onsite|remote)\b/i.test(msg))
      && !/\b(price|qeemat|keemat|cost|how much)\b/i.test(msg))
    || (/\b(private dining|capacity|deposit|advance)\b/i.test(msg)
      && !/\b(price|qeemat|keemat|cost|how much)\b/i.test(msg))
    // Brain1953: drying, in-store exchange, competitor-
    // conflict and custom-order/lead-time asks are facet
    // asks, never a named-item price ask — a bare sibling/
    // standard price beside their decline never ships. An
    // explicit named-item price word keeps its price.
    || ((/\b(sukhane|sukhana|drying|competitors?|conflict of interest|custom|made[- ]to[- ]order|bespoke)\b/i.test(msg)
        || /\b(exchange|return)\b[^?]{0,56}\b(in[-\s]?store|store par|dukaan par)\b/i.test(msg))
      && !/\b(price|qeemat|keemat|cost|how much)\b/i.test(msg))
    // Brain2053: repair/loaner, trial/firmness, loyalty/
    // birthday and chew-safety asks are facet asks, never a
    // named-item price ask — a bare sibling price beside
    // their decline never ships.
    || ((/\b(repair|loaner|trial nights?|sleep trial|firmness|loyalty points?|birthday discount|chew|chaba\w*)\b/i.test(msg))
      && !/\b(price|qeemat|keemat|cost|how much)\b/i.test(msg))
    // Brain2153: post-cancel, city-compare, installation,
    // old-item removal, first-visit and languages/RTL asks
    // are facet asks, never a named-item price ask — a bare
    // sibling/sofa price beside their answer never ships.
    // An explicit named-item price word keeps its price.
    || ((/\b(post[- ]cancel|cancel karne ke baad|same time|utna hi time|city[- ]?wise|installation|purana|old[- ]item removal|pehli visit|first visit|languages?|zubanein|rtl)\b/i.test(msg))
      && !/\b(price|qeemat|keemat|cost|how much)\b/i.test(msg))
    // Brain0553: gift-receipt, pilot, wheelchair, voice,
    // weekend, sedation, loyalty/student and kids-menu asks
    // are facet asks, never a named-item price ask — a bare
    // sibling price beside their decline never ships. (A
    // gift receipt's "price na dikhe" is price-hidden, not
    // a price ask, so it never keeps a stray price.)
    || /\b(gift receipt|pilot project|wheelchair|voice message|voice note|weekend|sedation|loyalty|student discount|kids menu)\b/i.test(msg);
  const namedItemPriceAsked = !facetBoundPrice
    && (/\b(price|qeemat|keemat|cost|fees?)\b/i.test(msg)
      // "how much credit/discount/charge" is a facet
      // quantity, never the named item's price.
      || (/\bhow much\b/i.test(msg)
        && !/\bhow much\b[^?]{0,32}\b(credit|discount|charge|refund|guarantee)\b/i.test(msg))
      || (namedTitleRelaxed
        && /\bkitn[ae]\s+(ka|ki|ke)\s+(hai|hain|hoga|hogi|parega|padega)\b/i.test(msg)));
  const buyIntent = /\b(buy|order karna|order karun|purchase|khareed\w*|checkout|add to cart)\b/i
    .test(msg);
  const declineBeside = /\b(listed nahi|not listed|wada nahi|cannot promise|can not promise)\b/i
    .test(text);
  const strayPriceBesideDecline = declineBeside
    && !namedItemPriceAsked && !buyIntent;
  if (priceAsked && namedTitle && !strayPriceBesideDecline) return text;
  // Compound1553: an invented buy total ("Total £848 hoga
  // — Fabric Sofa + assembly") beside a delivery/assembly
  // ask that never asked to buy or for a total. A genuine
  // total/buy ask keeps its total.
  const totalAsked = /\b(total|buy|order|purchase|khareed\w*|checkout|mila kar|kitna hoga|kitne ka|kitni ki)\b/i
    .test(msg);
  // Compound2253: a stray price tail often carries a steer
  // clause ("Listed price £799.00 hai — product page par
  // dekh lein", "Fabric Sofa ki listed price £799 hai —
  // team se confirm kar dein") or a colon ("Listed price:
  // US$12.99") — same stray catalogue price beside a facet
  // decline, never an answer. The steer tail is restricted
  // to page/team/confirm wording so a price sentence that
  // also carries real facet substance still ships.
  const steerTail2253 = String.raw`(?:\s*(?:—|--|-)\s*(?:product page|order page|page par|team|dekh|confirm|check)[^.!?]{0,60})?`;
  const money2253 = String.raw`(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?[\d,]+(?:\.\d+)?`;
  const barePrice2253 = new RegExp(
    String.raw`^(?:the )?listed price\s*:?\s*(?:is\s+)?${money2253}\s*(?:hai|is)?${steerTail2253}\.?$`, 'i');
  const titledPrice2253 = new RegExp(
    String.raw`^(.{2,60}?)\s+ki (?:listed )?price\s*:?\s*${money2253}\s+hai${steerTail2253}\.?$`, 'i');
  const titledPriceEn2253 = new RegExp(
    String.raw`^the listed price for (?:the )?(.{2,60}?) is ${money2253}${steerTail2253}\.?$`, 'i');
  let changed = false;
  const kept = text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean)).filter((sentence) => {
    const s = sentence.trim();
    if (!totalAsked && /^total\b/i.test(s) && MONEY_RE.test(s)) {
      changed = true; return false;
    }
    // Brain1753: a pure shipping/delivery charge sentence
    // beside a facet decline when shipping was never asked
    // ("Shipping charge USD 6.99 hai" beside a price-match
    // decline) is a stray sibling charge, never an answer.
    // A genuine shipping ask keeps its charge.
    if (strayPriceBesideDecline
      && /^(shipping|delivery) (charge|charges|cost|fee)\b/i.test(s)
      && MONEY_RE.test(s)
      // Brain0853: a delivery-SERVICE ask (white-glove
      // room placement) is not a shipping-charge ask —
      // only shipping/postage/dispatch or a delivery
      // charge/fee/cost in the ask keeps the charge.
      && !/\b(shipping|postage|dispatch)\b/i.test(msg)
      && !/\b(delivery|shipping)\b[^?]{0,32}\b(charge|charges|cost|fee|fees)\b/i.test(msg)) {
      changed = true; return false;
    }
    // Brain0853: a bare single-price sentence beside a
    // facet decline (gift-wrap/wholesale ask -> "Listed
    // single price A$69.95 hai", misbound from a sibling
    // record) is a stray price, never an answer — the
    // named item's own price still answers a price ask
    // (strayPriceBesideDecline is false then).
    if (strayPriceBesideDecline
      && /^listed single price\b/i.test(s) && MONEY_RE.test(s)) {
      changed = true; return false;
    }
    // Brain0853: a whole-catalogue pricing dump ("Pricing
    // fixed listed hai: A USD 89.99, B USD 149.99, ...")
    // beside an open-box/corporate facet ask that never
    // asked for a price list is noise, not an answer. An
    // explicit price-list/catalogue ask keeps it.
    if (/^pricing\b/i.test(s)
      && (s.match(/\b(?:A\$|US\$|\$|€|£|AUD|USD|EUR|GBP)\s?[\d,]+(?:\.\d+)?/g) || []).length >= 2
      && !/\b(price list|pricing list|catalogue|catalog|saari prices|all prices|prices bata|price bata)\b/i.test(msg)) {
      changed = true; return false;
    }
    // Bare price with no named thing: never an answer to a
    // facet ask, and unbound even beside a price ask.
    if (barePrice2253.test(s)
      || /^listed price\s*:?\s*(?:is )?[\d,]+(?:\.\d+)?\s*(?:€|£|\$)\s*(?:hai|is)?\.?$/i
        .test(s)) {
      if (!priceAsked || !namedTitle || strayPriceBesideDecline) {
        changed = true; return false;
      }
      return true;
    }
    // Brain1653: a pure price sentence (titled or bare, any
    // composer wording) beside a facet decline when no
    // price was asked for a named listed item is a stray
    // sibling price — "Wireless Headphones ki listed price
    // USD 129.99 hai" beside a trade-in decline, "It is
    // listed at A$59.95" beside a wash/duration decline.
    if (strayPriceBesideDecline
      && (titledPrice2253.test(s)
        || titledPriceEn2253.test(s)
        || /^(?:it is|it's|listed at|ye listed hai:?)\s*(?:listed at\s*)?(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?[\d,]+(?:\.\d+)?\.?$/i.test(s)
        // Tempered subject: "The Business Assessment is not
        // listed as free — its listed fee is US$249" is a
        // free/fee answer, never a pure price sentence.
        || /^the (?:(?! is | listed | fee | free | — ).){2,60}? is (?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?[\d,]+(?:\.\d+)?\.?$/i.test(s)
        // Brain1953: "The Fabric Sofa is listed at £799.00"
        // beside a custom-order decline is the same stray
        // standard price in listed-at wording.
        || /^the .{2,60}? is listed at (?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?[\d,]+(?:\.\d+)?\.?$/i.test(s))) {
      changed = true; return false;
    }
    // Titled price dump for a thing never named, when no
    // product price was asked at all.
    if (!priceAsked) {
      const titled = s.match(titledPrice2253)
        || s.match(titledPriceEn2253);
      if (titled) {
        const toks = titled[1].toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
          .filter((w) => w.length >= 4);
        if (toks.length && !toks.some((t) => msg.includes(t))) {
          changed = true; return false;
        }
      }
    }
    return true;
  });
  if (!changed || !kept.length) return text;
  return kept.join(' ').trim();
}

/**
 * Compound0153 page-title garble: scanned page titles ship
 * as product names ("Shop the Cooling Vest", "Shop summer
 * cooling Sale Summer cooling Dog Cooling Vest — Wet,
 * Wring & Wear"). "Shop the X" is X; a "Shop <category>
 * Sale <category repeat> X" prefix is page chrome, never
 * part of the product — drop it and the repeated category
 * tokens, keep the real title.
 */
function cleanShopTitleGarble0153(text: string): string {
  let out = String(text || '');
  out = out.replace(
    /\bShop\s+(.+?)\s+Sale\s+([A-Z][A-Za-z]*(?:\s+[A-Za-z]+){0,3}?)\s+(?=[A-Z])/g,
    (_m, prefix: string, repeat: string) => {
      const prefixToks = new Set(prefix.toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean));
      const kept = repeat.split(/\s+/)
        .filter((w) => !prefixToks.has(w.toLowerCase()));
      return kept.length ? `${kept.join(' ')} ` : '';
    });
  out = out.replace(/\bShop the (?=[A-Z])/g, '');
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Compound0153 size-measurement + exchange compound: the
 * honest size decline and the exact wrong-size exchange
 * policy shipped, then unrelated listed-facts records were
 * appended (a 2-pack price line, a stale "Christmas Sale"
 * bundle record) beside a garble product name and an
 * unasked price. In a measurement+exchange ask, appended
 * listed-facts sentences that answer neither half — any
 * product/bundle/price record, stale sale-dated records
 * above all — never ship; the garble name is cleaned and
 * a price nobody asked for is dropped. The measurement
 * answer/decline and the exchange policy stay verbatim.
 */
function stripSizeExchangeDump0153(
  message: string, text: string,
): string {
  const msg = String(message || '');
  const measurementAsked = /\b(measurement|measurements|dimensions?|chest|naap|size chart)\b/i.test(msg)
    || /\bkitne\s*cm\b|\bhow many cm\b|\bcm mein\b/i.test(msg)
    || (/\bsize\b/i.test(msg)
      && /\b(cm|inch|inches|length|width|lambai|chorai)\b/i.test(msg));
  const exchangeAsked = /\b(exchange|return|wapsi|badal\w*)\b/i.test(msg);
  if (!measurementAsked || !exchangeAsked) return text;
  const priceAsked = /\b(price|cost|qeemat|keemat|how much)\b/i.test(msg)
    || /\bkitn[ae]\s+(ka|ki|ke)\b/i.test(msg);
  const staleSale = /\b(christmas|black friday|cyber monday|boxing day|new year|eid|diwali|valentine\w*|mother'?s day|father'?s day|halloween|thanksgiving|easter|summer sale|winter sale|spring sale|autumn sale|fall sale|flash sale|clearance)\b[^.]{0,24}\bsale\b|\bsale\s*:/i;
  let changed = false;
  const kept: string[] = [];
  for (const raw of text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean))) {
    const s = raw.trim();
    // Exchange/return policy and the measurement answer or
    // decline are the two asked halves — always kept.
    const isExchange = /\b(exchange|return|wrong size|galat size)\b/i.test(s)
      && !/^\s*(listed ye hai|listed:|description:)/i.test(s);
    const isMeasurement = /\b(size|dimensions?|measurement|chest|cm|inch|lambai|chorai)\b/i.test(s)
      && /\b(listed nahi|not listed|andaza|confirm)\b/i.test(s);
    if (!isExchange && !isMeasurement) {
      // Appended listed-facts dump: a bare "Listed ye hai:"
      // / "Description:" record answering neither half.
      if (/^\s*(listed ye hai|listed:|description:)/i.test(s)
        && (MONEY_RE.test(s) || staleSale.test(s)
          || /\b(bundle|pack|included)\b/i.test(s))) {
        changed = true; continue;
      }
      // A stale sale-dated record never ships in this
      // compound, whatever label it arrived under.
      if (staleSale.test(s) && MONEY_RE.test(s)) {
        changed = true; continue;
      }
      // Unasked price beside a measurement+exchange ask.
      if (!priceAsked
        && /^(?:the )?listed price\b/i.test(s) && MONEY_RE.test(s)) {
        changed = true; continue;
      }
    }
    const cleaned = cleanShopTitleGarble0153(s);
    if (cleaned !== s) changed = true;
    kept.push(cleaned);
  }
  if (!changed || !kept.length) return text;
  return kept.join(' ').trim();
}

const ORDER_FACETS: Array<[string, RegExp]> = [
  ['trade-in', /\btrade[-\s]?in\b/i],
  ['installments', /\b(qist\w*|installments?|instalments?|emi)\b/i],
  ['retainer', /\bretainer\b/i],
  ['lock-in', /\block[-\s]?in\b/i],
  ['delivery-access', /\b(third floor|second floor|fourth floor|upstairs|stairs|seedhiyan|lift|elevator|manzil tak)\b/i],
  ['battery-cover', /\bbattery\b[^.]{0,60}\bcover\b/i],
  ['warranty', /\b(warranty|guarantee|garanti)\b/i],
];

function reorderFacetBlocks(message: string, text: string): string {
  if (text.includes('\n•') || text.includes('\n- ')) return text;
  const msg = String(message || '').toLowerCase();
  const askedOrder = ORDER_FACETS
    .map(([kind, re]) => ({ kind, re, at: msg.search(re) }))
    .filter((f) => f.at >= 0)
    .sort((a, b) => a.at - b.at);
  if (askedOrder.length < 2) return text;
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length < 2 || sentences.length > 10) return text;
  // Assign each sentence to at most one asked facet; a
  // sentence naming two facets makes order ambiguous.
  const assign = sentences.map((s) => {
    const hits = ORDER_FACETS.filter(([, re]) => re.test(s))
      .map(([kind]) => kind);
    if (hits.length !== 1) return null;
    if (!askedOrder.some((f) => f.kind === hits[0])) return null;
    if (!/\b(listed nahi|not listed|wada nahi|cannot promise|andaza nahi|will not guess|listed hai|listed ye hai|ye listed hai|is listed|no lock-in|cancel anytime)\b/i
      .test(s)) return null;
    return hits[0];
  });
  const slots = assign
    .map((kind, i) => (kind ? i : -1)).filter((i) => i >= 0);
  const kindsInBody = slots.map((i) => assign[i] as string);
  const uniqueKinds = [...new Set(kindsInBody)];
  if (uniqueKinds.length < 2) return text;
  const wanted = askedOrder.map((f) => f.kind)
    .filter((k) => uniqueKinds.includes(k));
  const bodyOrder = uniqueKinds;
  if (wanted.every((k, i) => bodyOrder[i] === k)) return text;
  // Blocks: facet sentence + an attached team-confirm
  // question immediately after it.
  const blocks = new Map<string, string[]>();
  const consumed = new Set<number>();
  for (const i of slots) {
    if (consumed.has(i)) continue;
    const kind = assign[i] as string;
    if (blocks.has(kind)) return text; // duplicate: dedupe owns it
    const block = [sentences[i]];
    consumed.add(i);
    const next = sentences[i + 1];
    if (next && !assign[i + 1]
      && /\b(team se confirm|team confirm|connect kar|connect you|confirm karwa)\b/i.test(next)
      && /\?\s*$/.test(next.trim())) {
      block.push(next);
      consumed.add(i + 1);
    }
    blocks.set(kind, block);
  }
  const firstSlot = Math.min(...slots);
  const lastConsumed = Math.max(...consumed);
  const before = sentences.slice(0, firstSlot);
  const after = sentences.slice(lastConsumed + 1)
    .filter((_, j) => !consumed.has(lastConsumed + 1 + j));
  const middle = sentences.slice(firstSlot, lastConsumed + 1)
    .filter((s, j) => !consumed.has(firstSlot + j) && !assign[firstSlot + j]);
  const ordered = wanted.flatMap((k) => blocks.get(k) || []);
  return [...before, ...ordered, ...middle, ...after].join(' ').trim();
}

/**
 * Brain1453 misparse-decline strip, whatever composer
 * produced the body:
 * (1) tracking ask + duration-echo decline ("order karne
 *     baad mein kitna time lagta hai, ye duration yahan
 *     listed nahi hai") — the echo is not a duration ask.
 * (2) named listed product declined by a bare token of its
 *     own title ('"car" yahan listed nahi hai' for the Dog
 *     Car Hammock) beside a catalogue dump — the exact
 *     named product binds instead (price completion below
 *     quotes its listed price), the dump never ships.
 * A genuine duration/address/restock ask keeps its decline.
 */
function stripMisparsedDeclines1453(
  message: string, text: string, kb: string,
): string {
  const msg = String(message || '').toLowerCase();
  const trackingAsk = /\btracking\b|\b(order|parcel|package|shipment)\b[^?]{0,36}\b(track|status)\b/i.test(msg)
    && !/\b(visitor|behaviour|behavior|consent|analytics)\b/i.test(msg);
  const genuineDuration = /\b(duration|session|consultation|appointment|class|lesson|treatment|battery|backup)\b/i.test(msg);
  const titles = [...String(kb || '').matchAll(
    /(?:Product|Service):\s*([^\n]+)/gi)].map((m) => m[1].trim());
  const titleTokens = (t: string) => t.toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 3);
  const namedTitles = titles.filter((t) => {
    // Compound0053: distinct tokens only, plural-aware —
    // "Cooling Vest + Cooling Bandana Bundle" counted
    // "cooling" twice and became the sole named title for
    // "3 cooling vests and 2 cat hammocks", so the sibling
    // bind below dropped the whole multi-buy equation
    // sentence (it names "Dog Cooling Vest") and the
    // basket verifier never saw it.
    const toks = [...new Set(titleTokens(t))];
    return toks.filter((w) =>
      new RegExp(`\\b${w}s?\\b`).test(msg)).length >= 2;
  });
  const namedTokens = new Set(namedTitles.flatMap(titleTokens));
  const transferAsk1453 = FACETS.find((f) => f.kind === 'transferability')
    ?.ask.test(message) || false;
  let bareTokenDecline = [...namedTokens].some((w) =>
    new RegExp(`["“]${w}["”]\\s+(?:yahan\\s+)?(?:listed nahi|is not listed)`, 'i').test(text));
  const keptLines: string[] = [];
  for (const line of text.split('\n')) {
    const sentences = line.split(/(?<=[.!?])\s+/).filter(Boolean);
    const kept = sentences.filter((sentence) => {
      const s = sentence.trim();
      if (trackingAsk && !genuineDuration
        && /\bduration\b[^.]{0,60}\b(listed nahi|not listed)\b/i.test(s)) {
        return false;
      }
      const bare = s.match(/^["“]?([a-z][a-z-]{2,20})["”]?\s+(?:yahan\s+)?listed nahi hai\b/i)
        || s.match(/^["“]([a-z][a-z-]{2,20})["”]\s+is not listed\b/i);
      if (bare && namedTokens.has(bare[1].toLowerCase())
        && !namedTitles.some((t) => t.toLowerCase() === bare[1].toLowerCase())) {
        bareTokenDecline = true;
        return false;
      }
      if (namedTitles.length && (bareTokenDecline || transferAsk1453)
        && /\b(listed cheezein ye hain|yahan listed cheezein|items listed here are|listed items are|ye listed hain)\b/i.test(s)) {
        return false;
      }
      // Brain1453 sibling bind: the visitor named one listed
      // title ("car hammock" = Dog Car Hammock) but the body
      // answers for a same-head sibling (Cat Window Hammock
      // durability + its bare price). Sentences naming an
      // unnamed sibling title, and bare listed-price
      // sentences carrying an amount that is not the named
      // title's listed price, never ship — price completion
      // below binds the named title instead.
      // Compound0053: a priced basket equation (total +
      // money) is never a sibling answer — the multi-buy
      // verifier owns its binding, garble and links.
      if (namedTitles.length === 1
        && !(/\btotal\b/i.test(s) && MONEY_RE.test(s))) {
        const sibling = titles.find((t) => t !== namedTitles[0]
          && s.toLowerCase().includes(t.toLowerCase()));
        if (sibling) return false;
        const money = s.match(MONEY_RE)?.[0]?.replace(/[^0-9.]/g, '');
        const namedPrice = kbPriceFor(kb, titleTokens(namedTitles[0]))
          ?.amount.replace(/[^0-9.]/g, '');
        if (money && namedPrice && money !== namedPrice
          && /^listed price\b/i.test(s)) return false;
      }
      return true;
    });
    if (kept.length) keptLines.push(kept.join(' '));
    else if (!sentences.length && line.trim()) keptLines.push(line);
  }
  let out = keptLines.join('\n').trim();
  // Catalogue bullet dump beside the bare-token decline:
  // bullet rows naming products the visitor never named.
  if (bareTokenDecline && out.includes('\n')) {
    out = out.split('\n').filter((line) => {
      if (!/^\s*[•\-*]/.test(line)) return true;
      const toks = titleTokens(line);
      return toks.some((w) => namedTokens.has(w)
        && namedTitles.some((t) => titleTokens(t).includes(w)));
    }).join('\n').trim();
  }
  // Empty is a valid repair (bare-token decline + dump was
  // the whole body): facet/price completion below fills it.
  // The caller guards a still-empty assembly.
  return out;
}


/**
 * Compound2053: the same charge stated twice in delivery
 * wording and shipping wording ("Delivery within Berlin
 * costs EUR 2.95 … Shipping charge EUR 2.95 hai — EUR 30
 * se zyada par shipping free") is one listed charge, never
 * two. Keep the wording the visitor asked about (delivery
 * ask keeps delivery, shipping ask keeps shipping), drop
 * the same-amount duplicate. Distinct amounts stay.
 */
function dedupeDeliveryShippingCharge(
  message: string, text: string,
): string {
  const msg = String(message || '');
  const sentences = text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean));
  const amountOf = (s: string) =>
    s.match(/(?:A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP)\s?([\d,]+(?:\.\d+)?)/i)?.[1]
      ?.replace(/,/g, '');
  const isDelivery = (s: string) =>
    /\bdelivery\b/i.test(s) && !/\bshipping\b/i.test(s) && !!amountOf(s);
  const isShipping = (s: string) =>
    /\bshipping (charge|charges|cost|fee)\b/i.test(s) && !!amountOf(s);
  const deliveryAmounts = new Set(
    sentences.filter(isDelivery).map(amountOf));
  const shippingAmounts = new Set(
    sentences.filter(isShipping).map(amountOf));
  const shared = [...deliveryAmounts]
    .filter((a) => a && shippingAmounts.has(a));
  if (!shared.length) return text;
  const dropShipping = /\bdelivery\b/i.test(msg)
    || !/\bshipping\b/i.test(msg);
  let changed = false;
  const kept = sentences.filter((s) => {
    if (dropShipping && isShipping(s) && shared.includes(amountOf(s))) {
      changed = true; return false;
    }
    if (!dropShipping && isDelivery(s)
      && /\b(delivery (charge|charges|cost|fee)|delivery within)\b/i.test(s)
      && shared.includes(amountOf(s))) {
      changed = true; return false;
    }
    return true;
  });
  if (!changed || !kept.length) return text;
  return kept.join(' ').trim();
}

interface KbRecord2053 {
  title: string;
  variants: Array<{ name: string; amount: number }>;
  price: number | null;
  priceHigh0353: number | null;
  url: string | null;
  currency: string;
}
function kbRecords2053(kb: string): KbRecord2053[] {
  const records: KbRecord2053[] = [];
  // Compound0253: a KB whose records are not blank-line
  // separated is still one record per Product:/Service:
  // heading — never one mega-block pooling every
  // product's variants under the first title (a bandana
  // Default A$24.95 priced as the vest single).
  const normalized0253 = String(kb || '')
    .replace(/\n(?=\[[^\]]+\]\s*(?:product|service|dish)\s*:)/gi, '\n\n');
  for (const block of normalized0253.split(/\n\s*\n/)) {
    const title = block
      .match(/(?:^|\n)\s*(?:\[[^\]]*\]\s*)?(?:product|service|dish)\s*:\s*(.+)$/im)?.[1]?.trim()
      || block.match(/^\s*\[([^\]]+)\]/)?.[1]?.trim() || '';
    if (!title) continue;
    const variants: Array<{ name: string; amount: number }> = [];
    let currency = '';
    for (const m of block.matchAll(
      /variant\s*:\s*([^|\n]+)\|\s*price\s*:\s*(AUD|USD|EUR|GBP|NZD|CAD|A\$|US\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)/gi)) {
      currency = currency || m[2];
      variants.push({ name: m[1].trim(), amount: parseFloat(m[3].replace(/,/g, '')) });
    }
    const priceM = block.match(
      /(?:^|\n)\s*price\s*:\s*(AUD|USD|EUR|GBP|NZD|CAD|A\$|US\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)/i);
    if (priceM) currency = currency || priceM[1];
    // Compound1253: a scanned record can carry its listed
    // price only inside the Description ("Summer Sale:
    // A$24.95", no Price: line, no variant lines — the
    // bandana 2-pack live). The composer binds that price
    // from the knowledge text, but this parser read none,
    // so the item never matched here and its basket line
    // was replaced by a partial total. A description amount
    // is the listed price only when the record prices
    // nothing else, and never a per-unit amount
    // ("A$49.98/vest"), a compare-at/was amount, or a
    // bought-separately bundle sum.
    let descPrice1253: number | null = null;
    if (!priceM && !variants.length) {
      const descM1253 = block.match(
        /(?:^|\n)\s*description\s*:\s*([^\n]+)/i);
      if (descM1253) {
        for (const m1253 of descM1253[1].matchAll(
          /(AUD|USD|EUR|GBP|NZD|CAD|A\$|US\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)(\s*\/\s*[a-z]+)?/gi)) {
          if (m1253[3]) continue;
          const before1253 = descM1253[1].slice(
            Math.max(0, (m1253.index || 0) - 32), m1253.index || 0);
          const after1253 = descM1253[1].slice(
            (m1253.index || 0) + m1253[0].length,
            (m1253.index || 0) + m1253[0].length + 24);
          if (/\b(was|rrp|compare|save|saving|off)\b/i.test(before1253)
            || /\bbought separately\b/i.test(after1253)) continue;
          currency = currency || m1253[1];
          descPrice1253 = parseFloat(m1253[2].replace(/,/g, ''));
          break;
        }
      }
    }
    const url = block.match(/url\s*:\s*(https?:\/\/\S+)/i)?.[1]
      ?.replace(/[.,;]+$/, '') || null;
    // Compound0353: a range headline ("Price: AUD 79.95 -
    // AUD 94.95") carries both bounds — the high bound is
    // never silently dropped into a definite low total.
    const priceHighM0353 = block.match(
      /(?:^|\n)\s*price\s*:[^\n]*?[-–]\s*(?:AUD|USD|EUR|GBP|NZD|CAD|A\$|US\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)/i);
    records.push({
      title, variants, url, currency,
      price: priceM ? parseFloat(priceM[2].replace(/,/g, ''))
        : descPrice1253,
      priceHigh0353: priceHighM0353
        ? parseFloat(priceHighM0353[1].replace(/,/g, '')) : null,
    });
  }
  return records;
}

/**
 * Compound2053 multi-buy equation verifier (final-answer
 * choke point; the composer in advanced-sales owns the
 * first binding, this repairs its equation class):
 * qty-1 bound to a 2-pack variant ("1 cooling vest aur 1
 * cat hammock" -> 2-pack A$99.95, total A$169.90, garble
 * label prefixes, no buy link). Each asked item binds its
 * own KB record: qty 1 binds the single/default form,
 * qty N binds the listed N-pack form when one exists
 * (never N x pack, never a pack for qty 1), a pack-named
 * record binds ceil(qty/packSize) packs. Clean record
 * titles only, exact total equation, listed buy links
 * when a link/buy was asked and none shipped. A correct
 * equation with links is untouched.
 *
 * Compound2153: qty>=2 bound "2 x 2-pack A$99.95 +
 * hammock A$69.95 = A$269.85" (qty applied to the pack
 * count instead of covered by ONE 2-pack), garble prefix,
 * no buy link — and an equation-only body with no "total"
 * word never reached the verifier at all. Qty N binds
 * the cheapest pack combination covering N (qty 2 = one
 * 2-pack, qty 3 = 2-pack+single, qty 4 = 2 x 2-pack),
 * each mixed-basket item's qty applied once; a stated
 * pack-count claim that is not the bound form is garble
 * even when the total happens to be right.
 *
 * Compound2353: the same class shipped again on live
 * ("2 x edit 2-pack value Dog Cooling Vest A$99.95 +
 * AEDT WagBreeze Australia Cat Window Hammock A$69.95 —
 * total A$269.85", no buy link) against the older live
 * backend. Locally the composer already binds qty=pack
 * size to ONE pack; the verifier gaps left were: a
 * correct total carrying lowercase garble ("edit",
 * "pack value") or a wrong multiplier claim ("2 x" for
 * one 2-pack, garble words between the multiplier and
 * the pack), prices swapped between named products, a
 * pack price bound to a bare title with the pack form
 * unnamed, and a single-item qty>=2 equation never
 * reaching the verifier (matched<2). Every price must
 * sit in its named product's segment at the bound line
 * total with its pack form named; a single asked item
 * with qty>=2 binds the same cheapest cover.
 *
 * Compound0053: the same class shipped again on live
 * ("3 x edit 2-pack value Dog Cooling Vest A$99.95 + 2 x
 * AEDT WagBreeze Australia Cat Window Hammock A$69.95 —
 * total A$439.75", no buy link; cheapest correct 2-pack +
 * single A$159.90 + 2 hammock A$139.90 = A$299.80)
 * because the live KB is duplicate/stale/garble-named
 * records, not one clean variant record per product: the
 * 2-pack sits in its own garble-titled record, the single
 * in another, the hammock under a timezone+brand prefix.
 * Garble tokens diluted the title-hit ratio so those
 * records never matched, and duplicate records for one
 * product double-counted as separate basket items.
 * Records for the same product (same URL, or same clean
 * core title) pool every listed form — variant, pack-
 * titled and plain-price records alike — and the cheapest
 * exact cover of the asked qty wins across the pool;
 * display titles are cleaned of garble tokens (edit,
 * timezone, pack value, brand-country prefix) wherever
 * they ship, equation or buy-link label.
 *
 * Compound0153: qty 5 alone shipped the CORRECT total
 * (2 x 2-pack + single A$259.85) with NO buy link — only
 * a pet-weight question — because the pooled group's
 * display title ("Shop the Cooling Vest") never appeared
 * in the equation, which named the product by another
 * pooled record's title, so the single-item guard bailed
 * before the missing-link repair. A basket item is named
 * by any pooled record title or its core tokens, page-
 * title garble ("Shop the …", "Shop … Sale …") cleans
 * like the other garble classes, and a correct equation
 * missing only its asked buy link keeps its exact
 * total/equation and gains the bound forms' listed
 * link(s) — a size/weight question may follow, never
 * replace the link.
 *
 * Compound0353: "1 cooling vest aur 1 cat water fountain"
 * shipped "Edit 2-pack value Dog Cooling Vest A$99.95 +
 * water, offered easily on the go A$29.95 — total
 * A$129.90", no links. Three class gaps: (a) a variant-
 * priced item (fountain Standard/Premium) collapsed to
 * its cheapest variant as a definite total — the basket
 * now carries the honest range (segment + total) unless
 * the visitor named the variant, which binds that
 * variant alone; a range headline keeps both bounds.
 * (b) When the asked item's record is absent from the
 * KB handed over, a priced equation segment naming no
 * bound item (a description-fragment record sharing one
 * token, a same-head sibling) shipped untouched because
 * the lone bound item was qty 1 — that segment now
 * triggers repair to the bound items + an honest
 * not-found note + bound links only, never a wrong
 * product at a wrong total. A segment naming an asked
 * phrase in full ("vest", "do pepperoni") or sharing
 * no word with the ask (context item) is the composer's
 * binding and is never overridden. (c) Qty-1 vest
 * beside it binds the single form from pooled records.
 *
 * Compound0953: three lone-item shapes shipped on live
 * (backend ab76f27) while the composer/timeout paths
 * already bound them: (a) qty 4 total mislabelled as
 * one form's listed price ("2-Pack ki listed price
 * A$199.90") with the ask-grammar "bhej dein" read as an
 * unlisted item and an unasked harness link trailing;
 * (b) 2 vest + 2 mat at A$249.80 + harness link (already
 * repaired here, pinned); (c) qty 3 as bare arithmetic
 * "3 x A$59.95 = A$179.85. Total: $0" naming no product,
 * which bailed at the single-item naming guard. A
 * listed-price claim at a qty>1 line total matching no
 * listed form amount is garble, an unbound sibling link
 * trails no covered basket however many items matched,
 * and bare qty x form-price arithmetic beside one
 * covered asked segment is that basket's equation.
 *
 * Compound1253: "mujhe teen cooling bandana aur do splash
 * pad chahiyein, sab ka total … buy link bhej dein"
 * shipped the splash-only total A$99.90 beside the
 * bandana pack-cover note and one link. The bandana
 * 2-pack's listed price lived only in its record
 * Description (no Price: line), so this verifier matched
 * only the splash pad, read the composer's correct
 * "2 x Cooling Bandana 2-Pack" line as pack-count garble
 * against its lone matched form, and replaced the whole
 * equation with the partial total — the first asked
 * segment was invisible because its quantity does not
 * start the segment ("mujhe teen …"). A description-only
 * listed price now binds, asked qty segments count
 * wherever the quantity sits, a body total above the
 * bound sum beside an uncovered asked segment stands
 * (partial-match protection), an unpriced remaining item
 * is honestly stated with no contradictory pack note,
 * and an over-cover line ships its pack-cover note.
 */
function multiBuyEquationRepair(
  message: string, body: string, kb: string, ru: boolean,
): string | null {
  const msg = String(message || '');
  if (!/\b(total|buy|order|khareed\w*|lene hain|lena hai|chahiye|link)\b/i.test(msg)) return null;
  // Compound2153: an equation-only body ("... = A$269.85",
  // no "total" word) is still a priced basket equation.
  const equationShape2153 = /(?:=|—|–|-)\s*(?:A\$|US\$|NZ\$|CA\$|\$|€|£)\s?[\d,]+(?:\.\d+)?/;
  // Compound0153: a priced basket sentence with no "total"
  // word and no equation sign ("… 2-Pack + … single ki
  // listed price A$259.85 hai") is still the basket
  // equation — the matched-item binding below decides,
  // never the wording alone.
  // Compound0553: money is no longer required up front —
  // a mixed-basket total/link ask answered with a
  // shipping dump + one buy link and no price at all
  // ("ek vest ek fountain … total … buy links") never
  // reached this verifier. A moneyless body only repairs
  // when two asked items bind below; a lone item's
  // clarifier/price answer is never replaced.
  const bodyHadMoney0553 = MONEY_RE.test(body);
  // Compound1053: word quantities above five (chhe/saat/
  // aath, six/seven/eight) were missing, so a word-qty
  // lone basket bound qty 1 and shipped garble equations
  // while digit qty bound the exact cover.
  const qtyWords: Record<string, number> = {
    ek: 1, aik: 1, one: 1, do: 2, two: 2, teen: 3, three: 3,
    char: 4, chaar: 4, four: 4, paanch: 5, panch: 5, five: 5,
    chhe: 6, chay: 6, cheh: 6, chhey: 6, six: 6,
    saat: 7, seven: 7, aath: 8, eight: 8, nau: 9, nine: 9,
    das: 10, dus: 10, ten: 10, gyarah: 11, eleven: 11,
    barah: 12, twelve: 12,
  };
  const bundleAsked = /\b(bundle|combo)\b/i.test(msg);
  // Compound0053: garble tokens in scanned record titles
  // ("edit 2-pack value …", "AEDT WagBreeze Australia …")
  // are never product words — they neither dilute the
  // title-hit ratio nor ship in a segment/link label.
  const GARBLE_TOKENS_0053 = new Set([
    'edit', 'value', 'aedt', 'aest', 'acdt', 'acst', 'awst',
    'australia', 'india', 'pakistan', 'canada', 'america',
  ]);
  const cleanTitle0053 = (raw: string): string => {
    // Compound0153: page-title chrome ("Shop the …",
    // "Shop … Sale …") is garble like edit/timezone.
    let t = cleanShopTitleGarble0153(
      String(raw || '').split('|')[0].replace(/\s+/g, ' ').trim());
    t = t.replace(/\bpack value\b/gi, 'pack');
    // Leading garble tokens and brand-country page-title
    // prefixes, in any order ("edit …", "AEDT WagBreeze
    // Australia Cat Window Hammock").
    for (;;) {
      const before = t;
      const m = t.match(/^([A-Za-z]+)\s+(.+)$/);
      if (m && GARBLE_TOKENS_0053.has(m[1].toLowerCase())) {
        t = m[2].trim();
      }
      t = t.replace(/^\S+\s+(?:Australia|India|Pakistan|Canada|America)\s+(?=[A-Z])/i, '');
      if (t === before) break;
    }
    // Garble tokens anywhere else in the title.
    t = t.split(' ')
      .filter((w) => !GARBLE_TOKENS_0053.has(w.toLowerCase()))
      .join(' ').replace(/\s+/g, ' ').trim();
    // Compound1153: a scanned duplicate record can carry
    // only the tail of a title, dash first ("— Wet, Wring
    // & Wear" for "Dog Cooling Vest — Wet, Wring &
    // Wear"). The leading dash is never part of a product
    // name and never ships in a segment/link label.
    t = t.replace(/^[—–-]+\s*/, '').trim();
    return t || String(raw || '').trim();
  };
  const coreToks0053 = (title: string): string[] =>
    [...new Set(cleanTitle0053(title).toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/)
      .filter((w) => w.length >= 3
        && !/^(the|and|for|with|pack|single|default)$/.test(w)
        && !GARBLE_TOKENS_0053.has(w)))];
  const packOf = (name: string) => {
    const m = name.match(/(\d+)\s*[- ]?pack/i);
    return m ? parseInt(m[1], 10) : 1;
  };
  // Compound0053: pool duplicate/stale/garble-named records
  // for the same product (same URL, or same clean core
  // title) into one basket item carrying every listed
  // form, so qty 3 binds 2-pack + single across split
  // records instead of 3 x the pack record, and duplicate
  // copies never double-count as separate items.
  interface Group0053 {
    records: KbRecord2053[];
    title: string;
    url: string | null;
    currency: string;
    forms: Array<{
      size: number; amount: number; url: string | null;
      name0353: string; recordKey0353: string; spread0353: number;
    }>;
    coreKey: string;
  }
  const groups0053: Group0053[] = [];
  for (const record of kbRecords2053(kb)) {
    if (!bundleAsked && (/\+/.test(record.title)
      || /\bbundle\b/i.test(record.title))) continue;
    // Currency0832: a marketing-qualifier duplicate record
    // ("Sale Dog Cooling Vest" A$84.95 beside the plain
    // A$59.95 record) is the same product recorded twice
    // (hunt1253 class) — pool it with the plain record so
    // the cheapest listed form binds even when the visitor
    // names the qualifier ("3 sale vest ka total" totalled
    // 3 x the stale duplicate). Only marketing qualifiers
    // leave the key: a distinguishing term (Premium) or a
    // species swap (Cat vs Dog) keeps its own group, and a
    // lone sale record pools with nothing and stands.
    const coreKey = coreToks0053(record.title)
      .filter((t) => !/^(sale|shop|buy|get|new|best|top|official|online|store)$/.test(t))
      .slice().sort().join('|');
    if (!coreKey) continue;
    let group = groups0053.find((g) =>
      (record.url && g.url === record.url) || g.coreKey === coreKey);
    if (!group) {
      group = {
        records: [], title: cleanTitle0053(record.title),
        url: record.url, currency: record.currency,
        forms: [], coreKey,
      };
      groups0053.push(group);
    }
    group.records.push(record);
    if (!group.url && record.url) group.url = record.url;
    if (!group.currency && record.currency) {
      group.currency = record.currency;
    }
    // Display title: cleanest record title in the group —
    // no garble, no pack phrase when a plain title exists,
    // then shortest. Compound1153: a dash-first fragment
    // title ("— Wet, Wring & Wear") is the tail of the
    // full title, never the display name — it won the
    // shortest-title race live, so the equation shipped
    // the fragment and matching (keyed on the display
    // title) never bound the product at all.
    const titleScore = (t: string, raw?: string) =>
      (/\b(edit|aedt|aest|acdt|acst|awst)\b/i.test(t) ? 4 : 0)
      + (/\d+\s*[- ]?pack/i.test(t) ? 2 : 0)
      + (/^\s*[—–-]/.test(raw ?? t) ? 10 : 0)
      + t.split(' ').length / 100;
    for (const r of group.records) {
      const cand = cleanTitle0053(r.title);
      if (titleScore(cand, r.title) < titleScore(group.title)) {
        group.title = cand;
      }
    }
    // Pool every listed form: variant lines, a pack-titled
    // record's price at its pack size, a plain record's
    // price as the single. A variant record's headline
    // price is a range bound, never a form of its own.
    for (const v of record.variants) {
      // A variant with no pack/single marker of its own
      // ("Default") on a pack-titled product IS that pack
      // ("Cooling Bandana 2-Pack", Default A$24.95) — never
      // a single at the pack price.
      const size = /\d+\s*[- ]?pack|\bsingle\b/i.test(v.name)
        ? packOf(v.name) : packOf(record.title);
      group.forms.push({
        size, amount: v.amount, url: record.url,
        name0353: v.name, recordKey0353: record.title,
        spread0353: 0,
      });
    }
    if (record.price !== null && !record.variants.length) {
      group.forms.push({
        size: packOf(record.title), amount: record.price,
        url: record.url, name0353: '',
        recordKey0353: record.title,
        spread0353: record.priceHigh0353 !== null
          && record.priceHigh0353 > record.price
          ? record.priceHigh0353 - record.price : 0,
      });
    }
  }
  // Compound1153: settle each group's display title once
  // every pooled record is known, scoring the RAW title
  // (the in-loop comparison scored the incumbent cleaned,
  // so a dash-fragment first record kept the title).
  for (const g of groups0053) {
    let bestTitle1153 = g.title;
    let bestScore1153 = Infinity;
    for (const r of g.records) {
      const cand = cleanTitle0053(r.title);
      const score = (/\b(edit|aedt|aest|acdt|acst|awst)\b/i.test(cand) ? 4 : 0)
        + (/\d+\s*[- ]?pack/i.test(cand) ? 2 : 0)
        + (/^\s*[—–-]/.test(r.title) ? 10 : 0)
        + cand.split(' ').length / 100;
      if (score < bestScore1153) {
        bestScore1153 = score;
        bestTitle1153 = cand;
      }
    }
    g.title = bestTitle1153;
  }
  // Compound0553: title-token ownership across pooled
  // groups — a head noun owned by exactly one group
  // ("vest", "fountain") can name that product alone in
  // a quantity segment; a shared head ("hammock" across
  // car/cat records, "cooling" across vest/mat) never
  // binds by itself.
  const tokenOwners0553 = new Map<string, number>();
  for (const g of groups0053) {
    const owned0553 = new Set(g.records.flatMap((r) =>
      coreToks0053(r.title)));
    for (const t of owned0553) {
      tokenOwners0553.set(t, (tokenOwners0553.get(t) || 0) + 1);
    }
  }
  const matched: Array<{
    record: KbRecord2053; qty: number; at: number;
    unit: number; lineTotal: number; lineTotalHigh0353: number; form: string;
    aliases: string[]; coreToks: string[];
    formLinks: Array<{ label: string; url: string }>;
    hits0253: string[]; relaxed0253: boolean;
    formAmounts0953: number[];
    fragmentAliases1153: string[];
    coverUnits1253: number;
  }> = [];
  for (const group of groups0053) {
    // Currency0832: pooled marketing-qualifier tokens stay
    // matchable ("sale vest" names the pooled product) even
    // though the display title is the plain record's.
    // Compound1153: binding is judged per pooled record
    // title, never only on the chosen display title — a
    // fragment duplicate ("— Wet, Wring & Wear") pooled by
    // URL made the display title a fragment, so "cooling
    // vest" hit zero display tokens and the whole basket
    // (pack cover, mislabel repair, links) never bound,
    // while the same-head harness sibling bound instead.
    // The record title naming the ask best (most hits,
    // then tightest ratio) decides; coreToks stays the
    // union so any pooled naming counts downstream.
    const msgLow = msg.toLowerCase();
    const unionToks1153 = [...new Set([
      ...group.records.flatMap((r) => coreToks0053(r.title)),
    ])];
    const recordToks1153 = group.records.map((r) => {
      const rt = coreToks0053(r.title);
      const rh = rt.filter((t) =>
        new RegExp(`\\b${t}s?\\b`).test(msgLow));
      return { rt, rh };
    }).filter((x) => x.rt.length);
    if (!recordToks1153.length) continue;
    recordToks1153.sort((a, b) =>
      b.rh.length - a.rh.length
      || (b.rh.length / b.rt.length) - (a.rh.length / a.rt.length)
      || a.rt.length - b.rt.length);
    const toks = recordToks1153[0].rt;
    const hits = recordToks1153[0].rh;
    // Compound0253: a long catalogue title dilutes the
    // hit ratio ("Dog Car Hammock & Waterproof Seat
    // Cover" asked as "1 car hammock" = 2/6 hits), so the
    // qty-1 item dropped out of the mixed basket and the
    // total priced the vest alone beside a shipping dump.
    // An adjacent asked phrase naming two title tokens
    // ("car hammock", "cooling vest") is a naming, not a
    // coincidence — it binds however long the title is.
    // A relaxed match whose hit set another matched item
    // already covers is dropped below, so a long-titled
    // sibling ("…Cooling Vest Harness…") never joins a
    // basket that named only the plain product.
    let relaxed0253 = false;
    if (hits.length < Math.min(2, toks.length)
      || hits.length < Math.ceil(toks.length / 2)) {
      // Compound0553: short-name basket segments name a
      // product by its head noun alone ("ek vest ek
      // fountain", "1 vest aur 1 fountain") — one hit,
      // so neither item bound and the basket shipped as
      // a shipping dump / definite cheapest-variant total
      // with one link. A single hit binds when it is the
      // title's head noun, owned by no other pooled
      // group, stated with a quantity ("ek vest"), in a
      // total/link ask. Modifier-only hits ("cooling",
      // "cat") and shared heads ("hammock") never bind.
      const head0553 = toks[toks.length - 1];
      const headBound0553 = hits.length === 1
        && hits[0] === head0553
        && tokenOwners0553.get(head0553) === 1
        && /\b(total|link|links|buy|order)\b/i.test(msg)
        && new RegExp(
          `\\b(?:\\d+|ek|aik|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|chay|cheh|chhey|six|saat|seven|aath|eight|nau|nine|das|dus|ten|gyarah|eleven|barah|twelve)\\s+${head0553}s?\\b`,
        ).test(msgLow);
      if (hits.length < 2 && !headBound0553) continue;
      if (headBound0553) {
        // Typed binding, not a relaxed guess: the qty
        // segment names this product uniquely.
      } else {
      const hitSet0253 = new Set(hits);
      const msgToks0253 = msgLow.replace(/[^a-z0-9 ]/g, ' ')
        .split(/\s+/).filter(Boolean)
        .map((w) => w.replace(/s$/, ''));
      const adjacent0253 = msgToks0253.some((w, i) =>
        i + 1 < msgToks0253.length
        && hitSet0253.has(w) && hitSet0253.has(msgToks0253[i + 1]));
      if (!adjacent0253) continue;
      relaxed0253 = true;
      }
    }
    // Quantity sits just before the item phrase ("1 cooling
    // vest", "2 bandanas"); default 1 when none stated.
    // Compound0653: anchor at the occurrence that actually
    // names THIS item — the hit-token cluster ("cooling
    // mat"), never the earliest hit of a shared modifier:
    // "1 cooling vest aur 2 cooling mat" anchored the mat
    // at the vest's "cooling", bound qty 1, and shipped
    // 59.95 + 64.95 = 124.90 (live: vest dropped beside a
    // claimed mat 2-pack). Reversed, the same mis-anchor
    // inflated the bound total so the correct body total
    // read as a discount and garble shipped unrepaired.
    const hitOccurrences0653: number[] = [];
    for (const t of hits) {
      const re0653 = new RegExp(`\\b${t}s?\\b`, 'g');
      let m0653: RegExpExecArray | null;
      while ((m0653 = re0653.exec(msgLow)) !== null) {
        hitOccurrences0653.push(m0653.index);
      }
    }
    let firstHitAt = Math.min(...hitOccurrences0653);
    {
      let bestCluster0653 = -1;
      for (const at0653 of [...hitOccurrences0653].sort((a, b) => a - b)) {
        const window0653 = msgLow.slice(at0653, at0653 + 20);
        const cluster0653 = hits.filter((t) =>
          new RegExp(`\\b${t}s?\\b`).test(window0653)).length;
        if (cluster0653 > bestCluster0653) {
          bestCluster0653 = cluster0653;
          firstHitAt = at0653;
        }
      }
    }
    const before = msgLow.slice(Math.max(0, firstHitAt - 28), firstHitAt);
    const qtyM = before.match(
      /(\d+|ek|aik|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|chay|cheh|chhey|six|saat|seven|aath|eight|nau|nine|das|dus|ten|gyarah|eleven|barah|twelve)\s*(?:x\s*)?$/)
      || before.match(
        /(\d+|ek|aik|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|chay|cheh|chhey|six|saat|seven|aath|eight|nau|nine|das|dus|ten|gyarah|eleven|barah|twelve)\s+\w{0,14}\s*$/);
    const qty = qtyM
      ? (qtyWords[qtyM[1]] || parseInt(qtyM[1], 10) || 1) : 1;
    // Cheapest exact cover of the asked quantity from the
    // pooled forms (single + packs, cheapest listed price
    // per size so a stale duplicate never wins): qty 1 is
    // the single, qty 2 the listed 2-pack when cheaper,
    // qty 3 a 2-pack + single — never a pack for qty 1
    // when a single is listed, never N x pack. Only when
    // no exact cover exists (pack-only product, qty below
    // pack size) does the smallest over-cover bind.
    // Compound0353: a named variant ("premium cat water
    // fountain", "XL cooling mat") binds that variant
    // alone; unnamed, same-size variants of one record at
    // different prices (Standard/Premium) are a range,
    // never a definite cheapest-variant total.
    const variantToks0353 = (name: string) => name.toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/)
      .filter((w) => w.length >= 2
        && !/^(pack|single|default|the|and|for|with)$/.test(w)
        && !/^\d+$/.test(w) && !toks.includes(w));
    const namedVariantToks0353 = new Set<string>();
    for (const f of group.forms) {
      for (const w of variantToks0353(f.name0353)) {
        const at0353 = msgLow.search(new RegExp(`\\b${w}\\b`));
        if (at0353 >= 0 && Math.abs(at0353 - firstHitAt) <= 48) {
          namedVariantToks0353.add(w);
        }
      }
    }
    const namedSizes0353 = new Set(group.forms
      .filter((f) => variantToks0353(f.name0353)
        .some((w) => namedVariantToks0353.has(w)))
      .map((f) => f.size));
    const eligibleForms0353 = group.forms.filter((f) => {
      if (!namedSizes0353.has(f.size)) return true;
      return variantToks0353(f.name0353)
        .some((w) => namedVariantToks0353.has(w));
    });
    const spreadBySize0353 = new Map<number, number>();
    {
      const byRecordSize0353 = new Map<string, typeof eligibleForms0353>();
      for (const f of eligibleForms0353) {
        if (!f.name0353) continue;
        const key0353 = `${f.recordKey0353}|${f.size}`;
        byRecordSize0353.set(key0353,
          [...(byRecordSize0353.get(key0353) || []), f]);
      }
      for (const list0353 of byRecordSize0353.values()) {
        if (new Set(list0353.map((f) => f.name0353)).size < 2) continue;
        const amounts0353 = list0353.map((f) => f.amount);
        const spread0353 = Math.max(...amounts0353)
          - Math.min(...amounts0353);
        const size0353 = list0353[0].size;
        if (spread0353 > (spreadBySize0353.get(size0353) || 0)) {
          spreadBySize0353.set(size0353, spread0353);
        }
      }
    }
    const cheapestBySize = new Map<
      number, { amount: number; url: string | null; spread0353: number }>();
    for (const f of eligibleForms0353) {
      const spread0353 = Math.max(f.spread0353,
        spreadBySize0353.get(f.size) || 0);
      if (!cheapestBySize.has(f.size)
        || f.amount < cheapestBySize.get(f.size)!.amount) {
        cheapestBySize.set(f.size,
          { amount: f.amount, url: f.url, spread0353 });
      }
    }
    const forms = [...cheapestBySize.entries()]
      .map(([size, v]) => ({
        size, amount: v.amount, url: v.url, spread0353: v.spread0353,
      }))
      .sort((a, b) => a.size - b.size);
    if (!forms.length) continue;
    const maxSize = Math.max(...forms.map((f) => f.size));
    const cap = qty + maxSize - 1;
    const best: Array<{ cost: number; picks: number[] } | null> =
      Array.from({ length: cap + 1 }, () => null);
    best[0] = { cost: 0, picks: [] };
    for (let n = 1; n <= cap; n += 1) {
      for (let i = 0; i < forms.length; i += 1) {
        if (forms[i].size > n) continue;
        const prev = best[n - forms[i].size];
        if (!prev) continue;
        const cost = prev.cost + forms[i].amount;
        if (!best[n] || cost < best[n]!.cost) {
          best[n] = { cost, picks: [...prev.picks, i] };
        }
      }
    }
    let coverN = qty;
    if (!best[qty]) {
      coverN = -1;
      for (let n = qty + 1; n <= cap; n += 1) {
        if (best[n] && (coverN < 0
          || best[n]!.cost < best[coverN]!.cost)) coverN = n;
      }
      if (coverN < 0) continue;
    }
    const lineTotal = best[coverN]!.cost;
    const lineTotalHigh0353 = lineTotal + best[coverN]!.picks
      .reduce((sum, i) => sum + forms[i].spread0353, 0);
    const counts = new Map<number, number>();
    for (const i of best[coverN]!.picks) {
      counts.set(i, (counts.get(i) || 0) + 1);
    }
    const parts = [...counts.entries()]
      .sort((a, b) => forms[b[0]].size - forms[a[0]].size)
      .map(([i, c]) => {
        if (forms[i].size > 1) {
          // A pack-only product whose clean title already
          // names the pack ("Cooling Bandana 2-Pack") is
          // not prefixed with the same pack form again.
          if (c === 1 && new RegExp(
            `${forms[i].size}\\s*[- ]?pack`, 'i').test(group.title)
            && counts.size === 1) return '';
          return `${c > 1 ? `${c} x ` : ''}${forms[i].size}-pack`;
        }
        // Compound2353: qty 3 = "2-pack + single" — the
        // single half is named, never dropped, or the
        // segment reads as one 2-pack at the qty-3 price.
        return c > 1 ? `${c} x single`
          : (counts.size > 1 ? 'single' : '');
      });
    let form = parts.filter(Boolean).length
      ? `${parts.filter(Boolean).join(' + ')} ` : '';
    if (qty > 1 && parts.every((x) => !x)
      && !/\d+\s*[- ]?pack/i.test(group.title)) form = `${qty} x `;
    // Compound0153: every pooled record title names this
    // item (the equation may use any of them), and each
    // bound form carries its own listed buy link — a
    // 2-pack + single combo links both forms, even when
    // they share one product URL.
    const aliases = [...new Set(group.records
      .map((r) => cleanTitle0053(r.title)).filter(Boolean))];
    const formLinks = [...counts.keys()]
      .sort((a, b) => forms[b].size - forms[a].size)
      .flatMap((i) => {
        const url = forms[i].url || group.url;
        if (!url) return [];
        const label = forms[i].size > 1
          ? `${forms[i].size}-pack`
          : (counts.size > 1 ? 'single' : '');
        return [{ label, url }];
      });
    matched.push({
      record: {
        title: group.title, variants: [], price: null, priceHigh0353: null,
        url: group.url, currency: group.currency,
      },
      qty, at: firstHitAt, unit: lineTotal / qty, lineTotal, lineTotalHigh0353, form,
      aliases, coreToks: unionToks1153, formLinks,
      hits0253: hits, relaxed0253,
      formAmounts0953: forms.map((f) => f.amount),
      fragmentAliases1153: [...new Set(group.records
        .filter((r) => /^\s*[—–-]/.test(r.title))
        .map((r) => cleanTitle0053(r.title))
        .filter((a) => a && a.toLowerCase()
          !== group.title.toLowerCase()))],
      coverUnits1253: coverN,
    });
  }
  if (!matched.length) return null;
  // Compound0253: drop a relaxed (adjacent-phrase) match
  // whose named tokens another matched item already
  // covers — the long-titled sibling of a named product
  // is not a second basket item.
  {
    const kept0253 = matched.filter((m) => !m.relaxed0253
      || !matched.some((o) => o !== m
        && m.hits0253.every((h) => o.hits0253.includes(h))
        && (o.hits0253.length > m.hits0253.length
          || o.coreToks.length < m.coreToks.length
          || !o.relaxed0253)));
    // A relaxed match only joins a basket: beside a
    // ratio-matched item, or in a conjunction ask naming
    // two items. A lone long-titled product ("two
    // cooling vests, how much total?") keeps the
    // composer's quantity answer untouched.
    const basket0253 = kept0253.some((m) => !m.relaxed0253)
      || /\b(aur|and|plus)\b|\+/i.test(msg);
    const final0253 = basket0253
      ? kept0253
      : kept0253.filter((m) => !m.relaxed0253);
    matched.length = 0;
    matched.push(...final0253);
  }
  if (!matched.length) return null;
  // Compound0553: a moneyless body repairs only as a
  // bound basket whose total/link ask went unanswered
  // (shipping dump / lone link / false link-not-listed
  // decline) — decided at the no-equation branch below;
  // anything else keeps the composer's answer as before.
  // Compound2353: a single asked item with qty>=2 binds
  // the same cheapest pack cover ("2 cooling vest" = one
  // 2-pack, never 2 x pack / 2 singles). Compound0353:
  // qty 1 alone is no longer a bail — a correct plain
  // price answer is protected by alreadyCorrect below,
  // while a wrong-form/wrong-segment equation beside a
  // lone bound item (vest + unbound fountain segment)
  // must still repair instead of shipping untouched.
  matched.sort((a, b) => a.at - b.at);
  const prefixOf = (cur: string) => ({
    AUD: 'A$', USD: 'US$', NZD: 'NZ$', CAD: 'CA$',
    EUR: '€', GBP: '£',
  } as Record<string, string>)[cur.toUpperCase()] || cur;
  const bodyPrefix = body.match(/(A\$|US\$|NZ\$|CA\$|\$|€|£)\s?\d/)?.[1];
  const prefix = bodyPrefix
    || prefixOf(matched[0].record.currency || 'AUD');
  const fmt = (n: number) => `${prefix}${n.toFixed(2)}`;
  const total = matched.reduce((sum, m) => sum + m.lineTotal, 0);
  const totalHigh0353 = matched.reduce(
    (sum, m) => sum + m.lineTotalHigh0353, 0);
  const range0353 = totalHigh0353 > total + 0.005;
  const segments = matched.map((m) =>
    `${m.form}${m.record.title} ${fmt(m.lineTotal)}${
      m.lineTotalHigh0353 > m.lineTotal + 0.005
        ? `–${fmt(m.lineTotalHigh0353)}` : ''}`);
  let equation = ru
    ? `${segments.join(' + ')} — total ${fmt(total)}${range0353 ? `–${fmt(totalHigh0353)}` : ''} bane ga, listed prices ke hisaab se.`
    : `${segments.join(' + ')} — total ${fmt(total)}${range0353 ? `–${fmt(totalHigh0353)}` : ''}, at the listed prices.`;
  // Compound1253: an over-cover line (pack-only product,
  // qty 3 covered by two 2-packs = 4 units) ships its
  // pack-cover note beside the repaired equation whenever
  // the body does not already state it — the timeout
  // basket shipped the equation with the note dropped.
  const packNotes1253 = matched
    .filter((m) => m.coverUnits1253 > m.qty)
    .map((m) => (ru
      ? `Alag single listed nahi hai, is liye ${m.record.title} wala price liya hai (${m.qty} ke liye ${m.coverUnits1253} ho jayenge).`
      : `A separate single is not listed here, so the ${m.record.title} price is used (${m.coverUnits1253} units for the ${m.qty} asked).`))
    .filter((note) => !body.includes(note)
      && !/ho jayenge|units for the \d+ asked/i.test(body));
  // Compound0253: shipping/dispatch/tracking facets the
  // visitor never asked about never ride along on a
  // buy/total basket answer (live: free-shipping +
  // dispatch days + tracking dump replaced the total).
  // A shipping/delivery/dispatch/tracking ask keeps its
  // sentence; the equation/total sentence and buy-link
  // sentences are never stripped.
  let strippedDump0253 = false;
  if (!/\b(shipping|delivery|dispatch|tracking|postage|ship|deliver|pohnch\w*|pahunch\w*)\b/i.test(msg)) {
    const keptSentences0253 = body.split('\n').flatMap((line) =>
      line.split(/(?<=[.!?])\s+/).filter(Boolean)).filter((s) => {
      if (!/\b(shipping|dispatch|tracking|delivery|postage)\b/i.test(s)) {
        return true;
      }
      if (s.includes(fmt(total)) || /https?:\/\//.test(s)) return true;
      if (/\btotal\b/i.test(s) && MONEY_RE.test(s)) return true;
      strippedDump0253 = true;
      return false;
    });
    if (strippedDump0253 && keptSentences0253.length) {
      body = keptSentences0253.join(' ').trim();
    } else {
      strippedDump0253 = false;
    }
  }
  // A discounted/bundle total below the listed sum is the
  // composer's priced offer, never rewritten back up.
  const bodyTotalM = body.match(
    /\btotal\b[^.]{0,40}?(?:A\$|US\$|NZ\$|CA\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)/i);
  if (bodyTotalM
    && parseFloat(bodyTotalM[1].replace(/,/g, '')) < total - 0.005
    && /\b(discount|bundle|sale|bachat|save|saving|off)\b/i.test(body)) {
    return null;
  }
  const linkAsked = /\b(buy link|order link|link bhej|link do|buy|order karna|khareed\w*|lene hain)\b/i.test(msg);
  const urls = [...new Set(matched.flatMap((m) =>
    m.formLinks.map((l) => l.url)))];
  const linksMissing = linkAsked && urls.length > 0
    && !urls.every((u) => body.includes(u));
  // Compound0153: a combo-bound item (2-pack + single)
  // labels each form's link; a plain item keeps the bare
  // listed URL exactly as before.
  const linkEntries = matched.flatMap((m) => {
    const labelled = m.formLinks.filter((l) => l.label);
    if (labelled.length > 1
      || (labelled.length === 1 && m.formLinks.length > 1)) {
      return m.formLinks.map((l) =>
        `${l.label ? `${l.label} ` : ''}${m.record.title} — ${l.url}`);
    }
    return m.formLinks.slice(0, 1).map((l) => l.url);
  });
  const linksSentenceAll0353 = ru
    ? ` Order yahan se kar sakte hain: ${[...new Set(linkEntries)].join('; ')}.`
    : ` You can order here: ${[...new Set(linkEntries)].join('; ')}.`;
  const linksSentence = linksMissing ? linksSentenceAll0353 : '';
  // Already correct: every clean segment + total + links
  // present — leave the composer's answer untouched.
  const bodyNorm = body.replace(/\s+/g, ' ');
  const bodySentences0153 = body.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean));
  // Compound0153: an item is named by any pooled record
  // title, or by its core tokens together ("cooling vest"
  // for "Shop the Cooling Vest" / "Dog Cooling Vest —
  // Wet, Wring & Wear") — never only by the group's
  // chosen display title.
  const namesItem0153 = (
    m: (typeof matched)[number], text: string,
  ): boolean => {
    const low = text.toLowerCase();
    if (m.aliases.some((a) => a && low.includes(a.toLowerCase()))) {
      return true;
    }
    const hits = m.coreToks.filter((t) =>
      new RegExp(`\\b${t}s?\\b`).test(low)).length;
    return hits >= Math.min(2, m.coreToks.length)
      && hits >= Math.ceil(m.coreToks.length / 2);
  };
  let eqSentence = bodySentences0153
    .find((x) => (/\btotal\b/i.test(x) || equationShape2153.test(x))
      && MONEY_RE.test(x))
    // Compound0153: priced basket sentence, no total word
    // ("… single ki listed price A$259.85 hai").
    || bodySentences0153.find((x) => MONEY_RE.test(x)
      && matched.some((m) => namesItem0153(m, x))
      && (x.includes(fmt(total))
        || matched.some((m) => x.includes(fmt(m.lineTotal)))))
    || '';
  // Compound0953: a qty>1 line total mislabelled as one
  // form's listed price ("Wet, Wring & Wear 2-Pack ki
  // listed price A$199.90 hai" for qty 4 bound as
  // 2 x 2-pack — the 2-pack's listed price is A$99.95,
  // A$199.90 is the basket total) is garble even when the
  // number itself is the correct total: it reads as one
  // pack costing the whole basket. The sentence may name
  // the item only by an alias fragment ("Wet, Wring &
  // Wear") or its pack form, so it never became
  // eqSentence above. A listed-price claim at the line
  // total matching no single listed form amount, with no
  // combo ('+') and no count multiplier naming the cover,
  // never ships. A true form price ("2-Pack ki listed
  // price A$99.95", qty 2) and a combo claim ("2-pack +
  // single ki listed price A$159.90") stay.
  const mislabelSentence0953 = bodySentences0153.find((s) => {
    // Compound1053: a '+' alone is not a combo claim — the
    // live qty-6 sentence prefixed the mislabel with the
    // cover form ("2-Pack + Dog Cooling Vest — 2-Pack ki
    // listed price A$299.85") and the blanket '+' exclusion
    // let it ship whenever no sibling link also trailed.
    // Only a sentence naming the pack+single combo itself
    // ("2-pack + single ki listed price A$159.90") stays.
    if (/(?:\d+\s*[- ]?pack|single)\s*\+\s*(?:single|\d+\s*[- ]?pack)/i.test(s)
      || /\d+\s*(?:x|×)\b/i.test(s)) return false;
    // Compound1153: the English shape of the same
    // mislabel — "The Dog Cooling Vest — Wet, Wring &
    // Wear 2-Pack + Dog Cooling Vest — Wet, Wring & Wear
    // 2-Pack is listed at A$199.90" for qty 4 — claims
    // the basket total as a listed-at price with a
    // duplicated title; "listed at" is the same claim.
    const claim0953 = s.match(
      /\b(?:listed price|is listed at|listed at)\b[^0-9]{0,24}?(?:A\$|US\$|NZ\$|CA\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)/i)
      || s.match(
        /(?:A\$|US\$|NZ\$|CA\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)[^.]{0,24}?\blisted price\b/i);
    if (!claim0953) return false;
    const amount0953 = parseFloat(claim0953[1].replace(/,/g, ''));
    const sLow0953 = s.toLowerCase();
    return matched.some((m) => {
      if (m.qty <= 1
        || Math.abs(amount0953 - m.lineTotal) >= 0.005
        || m.formAmounts0953.some((a) =>
          Math.abs(a - amount0953) < 0.005)) return false;
      if (namesItem0153(m, s)) return true;
      if ([...m.form.matchAll(/(\d+)-pack/g)].some((x) =>
        new RegExp(`${x[1]}\\s*[- ]?pack`, 'i').test(s))) return true;
      const aliasToks0953 = [...new Set(m.aliases.flatMap((a) =>
        a.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ')
          .split(/[\s-]+/).filter((w) => w.length >= 3
            && !/^(pack|single|default|the|and|for|with)$/.test(w))))];
      return aliasToks0953.filter((t) =>
        new RegExp(`\\b${t}s?\\b`).test(sLow0953)).length >= 2;
    });
  }) || '';
  const listedPriceMislabel0953 = !!mislabelSentence0953;
  if (mislabelSentence0953 && eqSentence !== mislabelSentence0953
    && !eqSentence.includes(fmt(total))) {
    eqSentence = mislabelSentence0953;
  }
  // Compound0353: a priced '+' segment in the equation
  // naming no bound item is an unbound asked item bound
  // to a wrong record by the composer (description
  // fragment sharing one token, same-head sibling) or an
  // item whose record never reached this KB. Either way
  // its price/total never ships: repair to the bound
  // items + honest not-found note + bound links only.
  // An asked qty segment covered by a bound item means
  // the wrong segment is a mis-binding of a bound item —
  // plain equation repair, no not-found note.
  // Compound1253: the quantity need not start its segment
  // ("mujhe teen cooling bandana aur do splash pad …") —
  // counting only qty-initial segments made the first
  // asked item invisible, so a verifier that could not
  // bind it shipped the second item's total as the basket
  // total. A segment naming a quantity before the
  // total/link clause is an asked item segment.
  const askedQtySegs0353 = msg.toLowerCase()
    .split(/\b(?:aur|and|plus)\b|,/).map((x) => x.trim())
    .filter((x) => !/\b(total|kitna|kitne|link|links|buy|order)\b/.test(x)
      && /\b(?:\d+|ek|aik|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|chay|cheh|chhey|six|saat|seven|aath|eight|nau|nine|das|dus|ten|gyarah|eleven|barah|twelve)\s+[a-z]{3,}/.test(x));
  const askedUncovered0353 = !askedQtySegs0353.length
    || askedQtySegs0353.some((seg) => !matched.some((m) =>
      m.hits0253.filter((h) =>
        new RegExp(`\\b${h}s?\\b`).test(seg)).length
        >= Math.min(2, m.hits0253.length)
      // Compound1253: a segment naming the bound item by
      // its head noun alone ("mujhe 2 bandanas" for
      // Cooling Bandana 2-Pack, whose other hit "cooling"
      // sits in the vest segment) is covered; a shared
      // modifier alone ("cooling" for an unbound bandana
      // beside a bound vest) never covers.
      || (m.coreToks.length > 0
        && new RegExp(`\\b${m.coreToks[m.coreToks.length - 1]}s?\\b`)
          .test(seg))));
  const unboundSegment0353 = askedUncovered0353
    && eqSentence.includes('+')
    && eqSentence.split('+').some((seg) => {
      if (!MONEY_RE.test(seg)) return false;
      const words0353 = seg.toLowerCase()
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/[^a-z\s]/g, ' ').split(/\s+/)
        .filter((w) => w.length >= 3
          && !/^(total|bane|listed|prices|hisaab|order|here|the|and|for|with|hai|hoga|ki|ka|ke|single|pack|value)$/.test(w));
      if (words0353.length < 2) return false;
      if (matched.some((m) => namesItem0153(m, seg))) return false;
      const msgLow0353 = msg.toLowerCase();
      const absent0353 = words0353.filter((w) =>
        !new RegExp(`\\b${w}s?\\b`).test(msgLow0353));
      // Zero shared words is a context item from an
      // earlier turn, never a wrong binding — a wrong
      // binding shares the token that mis-bound it.
      if (absent0353.length === words0353.length) return false;
      // A segment containing every content word of an
      // asked phrase ("vest", "do pepperoni") names that
      // asked item however long its catalogue title is.
      // Wrong bindings contain only one word of the asked
      // phrase ("cat" / "water" of "cat water fountain").
      const askedPhrases0353 = msgLow0353
        .split(/\b(?:aur|and|plus)\b|,/).map((part) => part
          .replace(/[^a-z\s]/g, ' ').split(/\s+/)
          .filter((w) => w.length >= 3
            && !/^(total|kitna|kitni|hoga|dono|bhi|loon|lena|lene|hai|hain|buy|link|links|bhej|dein|please|want|what|price|chahiye|kar|karo|the|for|with|send|order|ek|do|teen|one|two|three)$/.test(w)))
        .filter((toks) => toks.length >= 1 && toks.length <= 4);
      const segWordSet0353 = new Set(words0353);
      if (askedPhrases0353.some((toks) => toks.every((w) =>
        segWordSet0353.has(w) || segWordSet0353.has(`${w}s`)
        || segWordSet0353.has(w.replace(/s$/, ''))))) return false;
      return absent0353.length * 2 > words0353.length;
    });
  if (unboundSegment0353) {
    equation = ru
      ? `${segments.join(' + ')} — ye listed item ka total hai. Baqi cheez ki listed price yahan nahi mili, is liye combined total main nahi bana sakta.`
      : `${segments.join(' + ')} — that is the listed item total. I could not find a listed price for the remaining item here, so I cannot give a combined total.`;
  }
  // Compound0453: an asked qty segment covered by no bound
  // item whose record is absent from this KB, beside a body
  // total that prices only the bound items ("2 cooling mat
  // aur 1 dog car hammock" -> "Do XL Pet Cooling Mat ka
  // total A$129.90" + mat link, hammock silently dropped) —
  // the bound total must not ship as the basket total: bound
  // items + honest not-found note + bound links only. A body
  // total above the bound sum priced more than this verifier
  // matched (partial-match protection) and stands.
  const droppedItem0453 = !unboundSegment0353
    && askedQtySegs0353.length >= 2 && askedUncovered0353
    && !!bodyTotalM
    && parseFloat(bodyTotalM[1].replace(/,/g, '')) <= total + 0.005;
  if (droppedItem0453) {
    equation = ru
      ? `${segments.join(' + ')} — ye listed item ka total hai. Baqi cheez ki listed price yahan nahi mili, is liye combined total main nahi bana sakta.`
      : `${segments.join(' + ')} — that is the listed item total. I could not find a listed price for the remaining item here, so I cannot give a combined total.`;
  }
  // Compound1253 partial-match protection: an asked qty
  // segment this verifier could not bind, beside a body
  // total ABOVE the bound sum, means the composer priced
  // more than the verifier matched (the bandana line
  // live) — its equation stands; a partial bound equation
  // never replaces it, however garbled the unmatched
  // line's form claim reads against the matched forms.
  if (!unboundSegment0353 && askedQtySegs0353.length >= 2
    && askedUncovered0353 && !!bodyTotalM
    && parseFloat(bodyTotalM[1].replace(/,/g, '')) > total + 0.005) {
    return strippedDump0253 ? body : null;
  }
  // Compound0453: a buy-link list carrying a KB product URL
  // that is no bound basket item (vest+fountain basket
  // linking the cooling mat on the shared "cooling" token)
  // never ships — bound items' links only.
  // Compound0953: the same trailing sibling link shipped
  // beside a LONE bound item ("4 cooling vest … total …
  // buy link bhej dein" -> correct total + vest link, then
  // "Buy karne ke liye listed link ye hai: Dog Cooling
  // Vest Harness <url>") because this guard required two
  // matched items. A lone item whose asked qty segments
  // are all covered is the whole basket, so an unbound KB
  // link trails it just as wrongly — unless the visitor
  // named that sibling (a distinguishing title token in
  // the ask), which keeps its link. An uncovered asked
  // segment keeps partial-match protection: its link may
  // be the composer's binding for the unmatched item.
  // One covered asked item: exactly one qty stated in
  // the ask ("4 cooling vest …", "I want 4 cooling
  // vests …", "char cooling vest …" — the qty need not
  // start its segment) and no conjunction joining a
  // second item before the total clause ("2 vest aur
  // hammock …" may name an unmatched second item whose
  // link is the composer's binding).
  const qtyCount0953 = (msg.toLowerCase().match(
    /\b(?:\d+|ek|aik|one|two|teen|three|char|chaar|four|paanch|panch|five|chhe|chay|cheh|chhey|six|saat|seven|aath|eight|nau|nine|das|dus|ten|gyarah|eleven|barah|twelve)\b/g)
    || []).length
    + (groups0053.some((g) => coreToks0053(g.title).some((t) =>
      new RegExp(`\\bdo\\s+${t}s?\\b`).test(msg.toLowerCase()))) ? 1 : 0);
  const singleCovered0953 = matched.length === 1
    && qtyCount0953 === 1
    && !/\b(aur|and|plus)\b|\+/i.test(msg.split(/\btotal\b/i)[0]);
  const extraLink0453 = (matched.length >= 2 || singleCovered0953)
    && groups0053.some((g) => {
      if (!g.url || urls.includes(g.url) || !body.includes(g.url)) {
        return false;
      }
      if (matched.length >= 2) return true;
      const boundToks0953 = new Set(matched.flatMap((m) => m.coreToks));
      const distinguishing0953 = coreToks0053(g.title)
        .filter((t) => t.length >= 4 && !boundToks0953.has(t));
      return !distinguishing0953.some((t) =>
        new RegExp(`\\b${t}s?\\b`).test(msg.toLowerCase()));
    });
  // Compound2153: a stated "N x M-pack" claim that is not
  // a bound form ("2 x 2-pack" for qty 2, bound as ONE
  // 2-pack) is garble even beside a correct total; the
  // legit qty-4 form "2 x 2-pack" is a bound form and
  // stays. Compound2353: garble words between the
  // multiplier and the pack ("2 x edit 2-pack value")
  // do not hide the claim.
  const packCountGarble2153 = [...eqSentence.matchAll(
    /(\d+)\s*(?:x|×)\s*(?:[a-z]+\s+){0,2}?(\d+)\s*[- ]?pack/gi)]
    .some((m) => !matched.some((x) =>
      x.form.trim().toLowerCase() === `${m[1]} x ${m[2]}-pack`));
  // Compound2353: any multiplier claim in the equation
  // that is not a bound form's count ("2 x Dog Cooling
  // Vest A$99.95" for qty 2 bound as ONE 2-pack) is
  // garble even beside a correct total + links.
  const allowedMultipliers2353 = new Set<number>();
  for (const m of matched) {
    // Every count in the bound form ("2 x 2-pack + single",
    // "2 x single"), not only a leading one.
    for (const fm of m.form.matchAll(/(\d+)\s*x\b/g)) {
      allowedMultipliers2353.add(parseInt(fm[1], 10));
    }
  }
  const multiplierGarble2353 = [...eqSentence.matchAll(
    /(\d+)\s*(?:x|×)\b/gi)]
    .some((m) => !allowedMultipliers2353.has(parseInt(m[1], 10)));
  const garble2053 = packCountGarble2153
    || multiplierGarble2353
    || listedPriceMislabel0953
    // Compound1153: a priced sentence opening on a dash
    // fragment ("— Wet, Wring & Wear single ki listed
    // price A$159.90 hai"), or naming a bound item only
    // by its fragment alias beside money, is garble even
    // when the number is the correct basket total — the
    // repair restates the clean breakdown with the full
    // product title, never a basket total as one form's
    // listed price.
    || bodySentences0153.some((s) => MONEY_RE.test(s)
      && (/^\s*[—–-]/.test(s)
        || matched.some((m) => m.fragmentAliases1153.some((a) =>
          s.toLowerCase().includes(a.toLowerCase()))
          && !s.toLowerCase().includes(m.record.title.toLowerCase()))))
    || /\b(AEDT|AEST|ACDT|ACST|AWST|edit)\b/i.test(eqSentence)
    || /\bpack value\b/i.test(eqSentence)
    // Compound0053: garble in a buy-link label beside a
    // correct equation ("AEDT WagBreeze Australia Cat
    // Window Hammock — <url>") never ships either.
    || /\b(AEDT|AEST|ACDT|ACST|AWST)\b/.test(body)
    // Compound0153: page-title garble in the equation
    // ("Shop the Cooling Vest", "Shop summer cooling Sale
    // Summer cooling Dog Cooling Vest") never ships.
    || /\bShop the (?=[A-Z])/.test(eqSentence)
    || /\bShop\b[^.]{0,64}\bSale\b/.test(eqSentence)
    || /\bedit\s+\d+\s*[- ]?pack\b/i.test(body)
    || /\bpack value\b/i.test(body)
    || body.split(/(?<=[.!?])\s+/).some((s) =>
      matched.some((m) => (m.record.url && s.includes(m.record.url))
        || s.toLowerCase().includes(m.record.title.toLowerCase()))
      && /\b[A-Z][A-Za-z]+\s+(?:Australia|India|Pakistan|Canada|America)\s+(?=[A-Z])/.test(s))
    || (matched.some((m) => m.qty === 1 && !m.form
        && !/\d+\s*[- ]?pack/i.test(m.record.title))
      && /\b\d+\s*[- ]?pack\b/i.test(eqSentence)
      && !matched.some((m) => /pack/i.test(m.form)
        || /\d+\s*[- ]?pack/i.test(m.record.title)));
  // Compound2353: every price bound to its named product
  // — the bound line total must sit in the same
  // '+'-segment as the clean title (prices swapped
  // between products, or a unit price standing in for
  // the line total, never ship beside a correct total),
  // and a pack-bound price must name its pack form next
  // to the title (qty 2 at the 2-pack price bound to a
  // bare title reads as one item at pack price).
  const bodySegments2353 = bodyNorm.split('+');
  const bindingOk2353 = matched.every((m) => {
    // Compound0153: any pooled alias / core-token naming
    // binds, not only the display title. A single-item
    // equation-after-colon shape ("2 x … 2-Pack aur ek
    // single hai: A$99.95 + A$99.95 + A$59.95 = A$259.85")
    // binds by name + exact total in the equation
    // sentence — no second product exists to swap with.
    const amountBound = bodySegments2353.some((seg) =>
      namesItem0153(m, seg) && seg.includes(fmt(m.lineTotal)))
      || (matched.length === 1
        && namesItem0153(m, eqSentence)
        && eqSentence.includes(fmt(total)));
    if (!amountBound) return false;
    const packSizes = [...m.form.matchAll(/(\d+)-pack/g)]
      .map((x) => x[1]);
    if (!packSizes.length) return true;
    const occurrences: Array<{ idx: number; len: number }> = [];
    for (const alias of m.aliases) {
      const aliasLow = alias.toLowerCase();
      let from = 0;
      for (;;) {
        const idx = bodyNorm.toLowerCase().indexOf(aliasLow, from);
        if (idx < 0) break;
        occurrences.push({ idx, len: alias.length });
        from = idx + aliasLow.length;
      }
    }
    if (!occurrences.length && namesItem0153(m, eqSentence)) {
      const idx = bodyNorm.indexOf(eqSentence.trim().slice(0, 24));
      if (idx >= 0) occurrences.push({ idx, len: eqSentence.length });
    }
    return packSizes.every((size) => occurrences.some((o) =>
      new RegExp(`${size}\\s*[- ]?pack`, 'i').test(bodyNorm.slice(
        Math.max(0, o.idx - 24), o.idx + o.len + 32))));
  });
  const alreadyCorrect = !garble2053 && !linksMissing
    && !unboundSegment0353 && !droppedItem0453 && !extraLink0453
    && bindingOk2353
    && bodyNorm.includes(fmt(total))
    && (!range0353 || bodyNorm.includes(fmt(totalHigh0353)));
  // Compound0253: a correct basket carrying only the
  // unasked shipping dump ships dump-free.
  if (alreadyCorrect) return strippedDump0253 ? body : null;
  // Compound2353: a single-item repair only replaces an
  // equation that names that item — never an equation
  // about something else. Compound0153: naming by any
  // pooled alias / core tokens counts.
  // Compound0953: a bare arithmetic equation naming NO
  // product at all ("3 x A$59.95 = A$179.85. Total: $0"
  // for "3 cooling vest … total … buy link bhej dein")
  // is this basket's equation when the ask is one covered
  // qty segment, the multiplier is the asked qty and the
  // unit amount is a listed form price of the bound item
  // — it prices qty x single, ignoring the cheaper pack
  // cover, and the trailing zero/wrong total claim ships
  // beside it. An equation naming another product, or a
  // correct arithmetic total with its asked link present,
  // keeps the bail.
  const arith0953 = bodySentences0153
    .map((s) => ({ s, m: s.match(
      /^\s*(\d+)\s*(?:x|×)\s*(?:A\$|US\$|NZ\$|CA\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)\s*=\s*(?:A\$|US\$|NZ\$|CA\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)/i) }))
    .find((x) => x.m);
  const wrongTotalSentence0953 = (s: string): boolean => {
    const tm0953 = s.match(
      /^\s*total\b[^.]{0,24}?(?:A\$|US\$|NZ\$|CA\$|\$|€|£)\s?([\d,]+(?:\.\d+)?)/i);
    return !!tm0953 && !/https?:\/\//.test(s)
      && !/\b(discount|bundle|sale|bachat|save|saving|off)\b/i.test(s)
      && Math.abs(parseFloat(tm0953[1].replace(/,/g, '')) - total) > 0.005;
  };
  const unnamedArith0953 = singleCovered0953
    && !!arith0953
    && parseInt(arith0953.m![1], 10) === matched[0].qty
    && matched[0].formAmounts0953.some((a) =>
      Math.abs(a - parseFloat(arith0953.m![2].replace(/,/g, ''))) < 0.005)
    && (Math.abs(parseFloat(arith0953.m![3].replace(/,/g, ''))
        - matched[0].lineTotal) > 0.005
      || linksMissing
      || bodySentences0153.some(wrongTotalSentence0953));
  if (matched.length === 1 && bodyHadMoney0553
    && !namesItem0153(matched[0], eqSentence)
    && !unnamedArith0953 && !listedPriceMislabel0953) return null;
  // Replace only the equation sentence; keep any other
  // sentence the composer shipped (dedupe owns repeats).
  const sentences = bodySentences0153.slice();
  let eqIdx = eqSentence ? sentences.indexOf(eqSentence) : -1;
  // Compound0953: the bare arithmetic sentence is the
  // equation to replace even when a trailing "Total: $0"
  // was picked as eqSentence first.
  if (unnamedArith0953 && arith0953) {
    const arithIdx0953 = sentences.indexOf(arith0953.s);
    if (arithIdx0953 >= 0) eqIdx = arithIdx0953;
  }
  if (eqIdx < 0) {
    // Compound0553: moneyless bound-basket body — the
    // total/link ask was answered with an unasked
    // shipping dump, one item's link, or a false
    // link-not-listed decline, and no equation sentence
    // exists to replace. Ship the bound equation +
    // bound links; keep only sentences that answer
    // another asked facet (never the dump or a
    // lone/duplicate product link). A size/weight
    // clarifier never trails a two-item basket (0453)
    // but may follow a lone item's price+link (0153).
    // A lone item whose body carries a real facet
    // answer beside the dump is left untouched.
    if (bodyHadMoney0553
      || !/\b(total|link|links)\b/i.test(msg)) return null;
    const shippingAsked0553 = /\b(shipping|delivery|dispatch|tracking|postage|ship|deliver|pohnch\w*|pahunch\w*)\b/i.test(msg);
    const clarifier0553 = sentences.filter((s) =>
      /(pet ka weight|pet weigh|right size ships|size sahi bheja)/i.test(s));
    const kept0553 = sentences.filter((s) => {
      if (/https?:\/\//.test(s)) return false;
      if (!shippingAsked0553
        && /\b(shipping|dispatch|tracking|delivery|postage)\b/i.test(s)) {
        return false;
      }
      if (clarifier0553.includes(s)) return false;
      // False link-not-listed decline beside a bound
      // item whose listed link exists in this KB.
      if (urls.length
        && /\b(link|url)\b[^.]*\b(listed nahi|not listed|nahi hai)\b/i.test(s)) {
        return false;
      }
      // Compound0753: a pure generic human-handoff
      // deflection ("I want to get this right for you.
      // Would you like me to have someone from our team
      // reach out…", the timeout/degraded shape) is not
      // an answer to another facet — beside a bound
      // basket total + links it never trails. A decline
      // sentence naming what is not listed is a real
      // facet answer and stays.
      if (!/\b(listed|not listed)\b/i.test(s)
        && (/\b(get this right for you|make sure i give you an accurate answer|not fully confident)\b/i.test(s)
          || /\b(have someone from our team reach out|connect you (?:directly )?with (?:our|the) team|get you connected with someone)\b/i.test(s))) {
        return false;
      }
      return true;
    });
    if (matched.length < 2 && kept0553.length) return null;
    return [equation + (linkAsked ? linksSentenceAll0353 : ''),
      ...packNotes1253,
      ...kept0553,
      ...(matched.length < 2 ? clarifier0553 : [])].join(' ').trim();
  }
  // Compound0153: correct total/equation, missing only
  // the asked buy link — keep the composer's exact
  // equation and insert the bound forms' listed link(s)
  // right after it; a following size/weight question
  // stays, but never replaces the link.
  if (!garble2053 && bindingOk2353 && linksMissing
    && !unboundSegment0353 && !droppedItem0453 && !extraLink0453
    && bodyNorm.includes(fmt(total))
    && (!range0353 || bodyNorm.includes(fmt(totalHigh0353)))) {
    sentences.splice(eqIdx + 1, 0, linksSentence.trim());
    return sentences
      .map((s) => cleanShopTitleGarble0153(s)).join(' ').trim();
  }
  // Compound0353: a lone qty-1 bound item whose segment
  // already binds at the bound amount never replaces a
  // wider equation this verifier only partially matched
  // ("2 vest aur 1 cat window hammock" — vest named by
  // one token, hammock bound; the composer's exact
  // total stands). Repair of a lone item needs an
  // unbound segment or a wrong bound amount.
  if (matched.length === 1 && matched[0].qty < 2
    && !unboundSegment0353 && !droppedItem0453 && !extraLink0453
    && bindingOk2353) return null;
  sentences[eqIdx] = equation + linksSentence;
  if (packNotes1253.length
    && !unboundSegment0353 && !droppedItem0453) {
    sentences.splice(eqIdx + 1, 0, ...packNotes1253);
  }
  // Compound1253: beside the honest not-found equation, a
  // kept pack-cover note claiming the missing item's pack
  // price was taken contradicts it — the note ships only
  // with a priced line.
  if (unboundSegment0353 || droppedItem0453) {
    for (let i = sentences.length - 1; i >= 0; i -= 1) {
      if (i !== eqIdx
        && /(?:alag single listed nahi hai|a separate single is not listed)/i
          .test(sentences[i])) {
        sentences.splice(i, 1);
      }
    }
  }
  // Compound0953: a pure total claim contradicting the
  // repaired bound total ("Total: $0" trailing the bare
  // arithmetic equation) never ships beside it.
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    if (i !== eqIdx && (wrongTotalSentence0953(sentences[i])
      || (mislabelSentence0953
        && sentences[i] === mislabelSentence0953))) {
      sentences.splice(i, 1);
    }
  }
  // Compound0553: beside a repaired two-item basket, an
  // unasked other-options note pricing a bound item's
  // unbound form ("Note: \"vest\" ke aur listed options:
  // edit 2-pack value Dog Cooling Vest — A$99.95"), an
  // "order link bata dun?" question after links were
  // asked for, and a duplicate lone link sentence for a
  // bound item whose link the equation now carries never
  // ship — the bound total/links are the answer.
  if (matched.length >= 2) {
    for (let i = sentences.length - 1; i >= 0; i -= 1) {
      if (i === eqIdx) continue;
      const s0553 = sentences[i];
      const otherOptions0553 = /\b(aur listed options|other listed options|listed options are)\b/i.test(s0553)
        && MONEY_RE.test(s0553);
      const linkQuestion0553 = linkAsked
        && /\b(order link|buy link)\b[^.?!]*\?/i.test(s0553)
        && !/https?:\/\//.test(s0553);
      const dupLink0553 = linksSentence !== ''
        && urls.some((u) => s0553.includes(u))
        && !MONEY_RE.test(s0553);
      if (otherOptions0553 || linkQuestion0553 || dupLink0553) {
        sentences.splice(i, 1);
      }
    }
  }
  if (unboundSegment0353 || droppedItem0453 || extraLink0453) {
    // Sentences carrying a link that is not a bound
    // item's listed link belong to the wrong binding.
    for (let i = sentences.length - 1; i >= 0; i -= 1) {
      if (i === eqIdx) continue;
      const urlsInSentence0353 = sentences[i]
        .match(/https?:\/\/[^\s;]+/g) || [];
      if (urlsInSentence0353.some((u) =>
        !urls.includes(u.replace(/[.,]+$/, '')))) {
        sentences.splice(i, 1);
      }
    }
  }
  // Compound0353: the replaced equation sentence may
  // itself have carried the buy links (linksMissing was
  // false) — bound links asked for never vanish in repair.
  {
    const joined0353 = sentences.join(' ');
    if (linkAsked && urls.length
      && !urls.every((u) => joined0353.includes(u))) {
      const at0353 = sentences.findIndex(
        (x) => x.startsWith(equation.slice(0, 24)));
      sentences.splice(at0353 >= 0 ? at0353 + 1 : sentences.length,
        0, linksSentenceAll0353.trim());
    }
  }
  // Compound0053: kept sentences (buy-link labels above
  // all) ship cleaned of the same garble tokens — a
  // timezone/brand-country prefix on a product name is
  // never part of the product.
  const cleaned0053 = sentences.map((s) => {
    // Compound0553: identify the equation sentence by
    // content — kept-sentence removal above can shift
    // its index.
    if (s.startsWith(equation.slice(0, 24))) return s;
    if (!matched.some((m) =>
      (m.record.url && s.includes(m.record.url))
      || s.toLowerCase().includes(m.record.title.toLowerCase()))) {
      return s;
    }
    return cleanShopTitleGarble0153(s)
      .replace(/\b(?:AEDT|AEST|ACDT|ACST|AWST)\s+/g, '')
      .replace(/\bedit\s+(?=\d+\s*[- ]?pack\b)/gi, '')
      .replace(/\bpack value\b/gi, 'pack')
      .replace(/\b[A-Z][A-Za-z]+\s+(?:Australia|India|Pakistan|Canada|America)\s+(?=[A-Z])/g, '')
      .replace(/\s+/g, ' ').trim();
  });
  return cleaned0053.join(' ').trim();
}

// ─── Compound2253 final guards ──────────────────────────────
//
// (1) Ask-grammar unlisted note: a mixed-basket total whose
//     basket segmenter read the buy-link ask itself as an
//     item ships "Note: bhej dein yahan listed nahi hai, is
//     liye ye total sirf listed items ka hai — bhej dein is
//     mein shamil nahi" (EN: "Note: send is not listed
//     here…") beside an otherwise exact total + buy links.
//     A note naming only ask grammar (bhej/dein/link/send…)
//     is never a product — drop it. A genuine unlisted item
//     ("keyboard yahan listed nahi hai…") keeps its note.
// (2) Double period: a decline sentence that already ends
//     in "." joined to the next sentence with another "."
//     ships "…wada nahi kar sakta.. Team se confirm…" —
//     collapse ".." to "." (ellipsis "..." untouched).

const ASK_GRAMMAR_NOTE_TOKENS_2253 = new Set([
  'bhej', 'bhejein', 'bhejna', 'bhej dein', 'dein', 'do', 'dena',
  'send', 'share', 'link', 'links', 'buy', 'order', 'please',
  'batao', 'bata', 'bataein', 'kar', 'kardo', 'kar dein', 'give',
  'show', 'me', 'mujhe', 'chahiye', 'bhi', 'also', 'aur', 'and',
  'total', 'price', 'wala', 'wali', 'url', 'page', 'website',
  'checkout', 'khareedne', 'kharidne', 'lene', 'lena', 'hai',
  'hain', 'the', 'a', 'an', 'it', 'this', 'that',
  // Compound1053: "what is the total for all of them and
  // please send the buy link" named "all them, send" as
  // the unlisted item — pronouns/prepositions of the ask
  // are ask grammar, never a product.
  'all', 'them', 'of', 'for', 'sab', 'ka', 'ki', 'ke',
  'what', 'is', 'kitna', 'kitne', 'bane', 'ga', 'hoga',
]);

function stripAskGrammarUnlistedNote2253(text: string): string {
  let changed = false;
  const kept = text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean)).filter((sentence) => {
    const s = sentence.trim();
    // Compound2353: the same ask-grammar-as-item class in
    // the single-item basket shape — "Lekin bhej dein
    // yahan listed nahi hai, is liye dono ka combined
    // total main nahi bana sakta — bhej dein ki price
    // listed honay par hi total banega" (EN: "But send is
    // not listed here, so I cannot give a combined total
    // for both — that needs a listed send price") beside
    // a correct single-item pack price + buy link.
    const m = s.match(/^note:\s*(.+?)\s+(?:yahan listed nahi hai|is not listed here),\s*(?:is liye ye total sirf listed items ka hai|so this total covers the listed items only)\s*—\s*(.+?)\s+(?:is mein shamil nahi|is not included)\.?$/i)
      || s.match(/^lekin\s+(.+?)\s+yahan listed nahi hai,\s*is liye dono ka combined total main nahi bana sakta\s*—\s*(.+?)\s+ki price listed honay par hi total banega\.?$/i)
      || s.match(/^but\s+(.+?)\s+is not listed here,\s*so i cannot give a combined total for both\s*—\s*that needs a listed\s+(.+?)\s+price\.?$/i);
    if (!m) return true;
    const norm = (x: string) => x.toLowerCase()
      .replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
    const named = norm(m[1]);
    const repeated = norm(m[2]);
    if (named.length && named.join(' ') === repeated.join(' ')
      && named.every((w) => ASK_GRAMMAR_NOTE_TOKENS_2253.has(w))) {
      changed = true; return false;
    }
    return true;
  });
  if (!changed || !kept.length) return text;
  return kept.join(' ').trim();
}

function collapseDoublePeriod2253(text: string): string {
  return text.replace(/(?<!\.)\.\.(?!\.)/g, '.');
}

export function completeCompoundAnswer(
  message: string,
  reply: string,
  kb: string,
  language: ChipLanguage = 'en',
): CompoundCompletion {
  const text = String(reply || '');
  const suppressed = suppressedFacets(message);
  if (text.trim().length < 20 && !suppressed.size) return { text, repaired: [] };
  const ru = language === 'roman-urdu';
  const prepends: string[] = [];
  const appends: string[] = [];
  const repaired: CompoundInfoKind[] = [];
  let body = text;

  // Same-currency conversion disclaimer is always wrong, whatever
  // composer produced it (EUR price asked in euros, GBP in pounds).
  const stripped = stripSameCurrencyConversion(message, body);
  if (stripped) {
    body = stripped;
    repaired.push('currency');
  }

  // Brain0853: a listed uptime quote shipped under an
  // "SLA credits" label the customer never asked about
  // ("SLA credits ke baray mein ye listed hai: Uptime SLA
  // guarantee is 99.9%...") — relabel to the asked facet,
  // keep the listed substance verbatim. A genuine credits
  // ask keeps its label.
  if (!/\bcredits?\b/i.test(message)) {
    body = body
      .replace(/\bSLA credits (ke baray mein (?:ye listed hai|listed ye hai))/gi,
        'Uptime SLA $1')
      .replace(/\bOn SLA credits,/gi, 'On uptime SLA,');
  }
  // Brain1153: an unasked booking-capture note ("Aana hai
  // to naam aur din/time bhej dein...") beside a pricing/
  // trial ask, and an unasked included-contents decline
  // ("What is included in this is not listed here") beside
  // a price ask, are misparse garble — strip both when the
  // visitor never asked to book or what is included. A
  // genuine booking/included ask keeps its sentences.
  {
    const bookingAsked1153 = /\b(book|booking|appointment|demo|visit|aana|ana hai|schedule|reserve|table)\b/i.test(message);
    const includedAsked1153 = /\b(included|inclusion|shamil|includes|what'?s in|box mein|package mein kya)\b/i.test(message);
    if (!bookingAsked1153 || !includedAsked1153) {
      const kept1153 = body.split('\n').map((line) => line
        .split(/(?<=[.!?])\s+/)
        .filter((s) => (bookingAsked1153
          || !/\b(Aana hai to naam|naam aur din\/time bhej dein|Send your name and preferred day\/time|name and (preferred )?(day\/time|time) and I will note)\b/i.test(s))
          && (includedAsked1153
            || !/\bwhat is included in this is not listed\b|\bincluded in (the )?price\/package or an extra charge is not listed\b/i.test(s)))
        .join(' ').trim()).filter(Boolean).join('\n').trim();
      if (kept1153 && kept1153 !== body) {
        body = kept1153;
        repaired.push('facet');
      }
    }
  }
  // Brain1253 unasked-dump / capability-misroute / echo-
  // duplicate strip, whatever composer produced the body:
  // (1) installation instructions beside a loyalty/
  //     subscription ask (no install in the ask);
  // (2) returns/warranty/replacement policy dump beside a
  //     repair/trade-in (or legal/tax) ask with no returns/
  //     warranty/replacement in the ask;
  // (3) a capability question ("will it automatically book
  //     a demo / send an email follow-up if a visitor
  //     abandons a cart at midnight") captured as a booking
  //     — capture sentences strip, the typed capability
  //     facets complete below; a genuine first-person
  //     booking ask keeps its capture;
  // (4) an echo decline ("legal representation court is
  //     not in the listed details here…") duplicating an
  //     already-addressed facet sentence;
  // (5) an unasked price-echo decline / Free-plan steer
  //     beside a facet ask with no price/plan in the ask.
  {
    const msg1253 = String(message || '');
    const capability1253 =
      (/\bautomatically\b[^?]{0,64}\b(book|schedule|send|refund)\b/i.test(msg1253)
        || /\b(if|when)\b[^?]{0,80}\b(abandon\w*|visitor|cart)\b/i.test(msg1253)
        || /\bwill\b[^?]{0,64}\b(send|book|refund)\b/i.test(msg1253))
      && !/\b(i want|i need|i would like|i'd like|book me|my name is|reserve for me|table for me)\b/i.test(msg1253);
    const installAsked1253 = /\b(install\w*|setup|mounts?|fitting)\b/i.test(msg1253);
    // "tax returns" is not a returns-policy ask.
    const returnsAsked1253 = /\b(returns?|refund|exchange|warranty|guarantee|replacement|faulty|damaged|wapsi|wapas)\b/i
      .test(msg1253.replace(/\btax returns?\b/gi, 'tax filings')); 
    const priceAsked1253 = /\b(price|pricing|cost|qeemat|kitna|kitni|how much|charge|fee|rate|plans?|trial)\b/i.test(msg1253);
    const sentences1253 = body.split('\n').flatMap((line) =>
      line.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean));
    const kept1253: string[] = [];
    for (const s of sentences1253) {
      if (!installAsked1253
        && /\b(on installing|install it on|installing listed|mounts are secure|press the mounts|included instructions)\b/i.test(s)) continue;
      if (!returnsAsked1253
        && /\b(return policy|returns are accepted|return-for-refund|returns? (is|are) (accepted|not)|on warranty,|warranty, listed here|include a \d+-year warranty|replacement specifically|replacement is not listed)\b/i.test(s)) continue;
      if (capability1253
        && /\b(take that (demo|booking|appointment) request|note your (demo|booking|appointment) request|noted:\s*(midnight|tomorrow|morning|evening|\d)|what name should|name should the team put|tell me your name and (phone|email)|just tell me your name|will not be confirmed yet|not confirmed until they reply|demo request for the team|note the complete request)\b/i.test(s)) continue;
      if (capability1253
        && /\bemail address is not listed\b/i.test(s)
        && /\bemail follow[- ]?up\b/i.test(msg1253)) continue;
      if (!priceAsked1253
        && (/\bthe .{2,60} price is not listed here\b/i.test(s)
          || /\bfree \$0\/month plan is listed to start\b/i.test(s))) continue;
      // Echo duplicate: a bare ask-echo decline whose content
      // words already appear in an earlier kept sentence.
      const echo1253 = s.match(/^([a-z][a-z ]{2,48}?)\s+is not in the listed details here\b/i);
      if (echo1253 && kept1253.length) {
        const words1253 = echo1253[1].toLowerCase().split(/\s+/)
          .filter((w) => w.length >= 4);
        const earlier1253 = kept1253.join(' ').toLowerCase();
        if (words1253.length >= 2
          && words1253.filter((w) => earlier1253.includes(w)).length >= 2) continue;
      }
      kept1253.push(s);
    }
    const joined1253 = kept1253.join(' ').trim();
    if (joined1253 !== body.trim()) {
      body = joined1253;
      repaired.push('facet');
    }
  }
  // Brain1153 accessory misbind verifier: a single-noun
  // price ask ("laptop ki price") answered with an
  // accessory title carrying that noun as a modifier
  // ("Laptop Stand ki price US$39.99 listed hai") never
  // ships — the exact product noun binds only a record
  // whose head noun it is. When the KB lists no such
  // record, the sentence becomes an honest not-listed
  // naming the asked noun, with the accessory offered as a
  // clearly labelled alternative (no amount). When the KB
  // does list a head-matching record, its listed price
  // replaces the accessory quote.
  {
    const noun1153 = (message.match(/\b([a-z]{3,})\s+ki\s+(?:price|qeemat|keemat)\b/i)?.[1]
      || message.match(/\bprice\s+of\s+(?:the\s+|a\s+)?([a-z]{3,})\b/i)?.[1]
      || message.match(/\b([a-z]{3,})\s+price\b/i)?.[1] || '')
      .toLowerCase();
    const facetNoun1153 = /^(shipping|delivery|total|plan|plans|pricing|trial|warranty|booking|session|consulting|menu|table|order|gift|return|exchange)$/.test(noun1153);
    if (noun1153 && !facetNoun1153
      && !new RegExp(`\\b${noun1153}\\b[^.]{0,60}\\b(listed nahi|not listed)\\b`, 'i').test(body)) {
      const sentences1153 = body.split(/(?<=[.!?])\s+/);
      const idx1153 = sentences1153.findIndex((s) => {
        const m = s.match(/^([A-Z][A-Za-z0-9&'’\- ]{2,60}?)\s+(?:ki\s+(?:listed\s+)?price|is listed at|ki price)\s+(?:A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP)\s?\d/i);
        if (!m) return false;
        const toks = m[1].toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
          .split(/\s+/).filter(Boolean);
        return toks.length >= 2 && toks[0] === noun1153
          && toks[toks.length - 1] !== noun1153
          && !new RegExp(`\\b${toks[toks.length - 1]}\\b`, 'i').test(message);
      });
      if (idx1153 >= 0) {
        const title1153 = sentences1153[idx1153]
          .match(/^([A-Z][A-Za-z0-9&'’\- ]{2,60}?)\s+(?:ki\s+(?:listed\s+)?price|is listed at|ki price)\s/i)?.[1]?.trim() || '';
        // Head-matching listed record in the KB, if any:
        // "Product: Laptop\nPrice: US$899.99" / "[Laptop]".
        const exact1153 = [...kb.matchAll(/Product:\s*([^\n|]{2,80})\n[^\n]*?Price:\s*((?:A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP)\s?\d[\d.,]*)/gi)]
          .map((m) => ({ title: m[1].trim(), price: m[2].replace(/\s+/g, '') }))
          .find((r) => {
            const toks = r.title.toLowerCase()
              .split(/\s+[—–-]\s+|\s*\|\s*/)[0]
              .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
            return toks.length >= 1 && toks[toks.length - 1] === noun1153;
          });
        sentences1153[idx1153] = exact1153
          ? (ru
            ? `${exact1153.title} ki price ${exact1153.price} listed hai.`
            : `${exact1153.title} is listed at ${exact1153.price}.`)
          : (ru
            ? `Sirf "${noun1153}" naam ka product yahan listed nahi hai — listed product ${title1153} hai, jo is se alag hai. Kya aap ${title1153} dekhna chahenge, ya koi aur listed cheez bataun?`
            : `A product called just "${noun1153}" is not listed here — the listed product is the ${title1153}, which is a different item. Would you like to see the ${title1153}, or shall I show another listed item?`);
        body = sentences1153.join(' ');
        repaired.push('price');
      }
    }
  }
  // Compound1353: facet-echo garble and stray unasked price
  // dumps never ship, whatever composer produced them.
  const degarbled = stripFacetEchoGarble(body, ru, message);
  if (degarbled !== body) {
    body = degarbled;
    repaired.push('facet');
  }
  const dePriced = stripUnaskedPriceDump(message, body, kb);
  if (dePriced !== body) {
    body = dePriced;
    repaired.push('dedupe');
  }
  // Brain1453: misparse declines (duration echo beside
  // tracking, bare-token product decline + catalogue dump)
  // never ship, whatever composer produced them.
  // Compound1453: misparse sentences and catalogue dumps
  // trailing clean declines never ship, and stripping them
  // before facet completion lets the real facets bind
  // (a classes sentence's "guarantee" no longer counts as
  // the warranty half answered).
  const deMisparsed = stripCatalogueDumpAfterDeclines(
    message, stripMisparseSentences(message,
      stripMisparsedDeclines1453(message, body, kb), true));
  if (deMisparsed !== body) {
    body = deMisparsed;
    repaired.push('facet');
  }

  // Compound2053: multi-buy equation verifier — qty-1 never
  // binds a pack variant, clean titles, exact total, listed
  // buy links when asked.
  const multiBuy = multiBuyEquationRepair(message, body, kb, ru);
  if (multiBuy && multiBuy !== body) {
    body = multiBuy;
    repaired.push('price');
  }

  // Compound0453: a size/weight clarifier sentence never
  // trails a mixed-basket total/buy-link answer (two
  // quantity segments) — live it replaced the second item
  // and both links; after repair it must not ride along.
  // Single-product quantity asks keep it (compound0153).
  {
    const msg0453 = String(message || '').toLowerCase();
    const qtyTokens0453 = msg0453.match(
      /\b(?:\d+|ek|aik|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|chay|cheh|chhey|six|saat|seven|aath|eight|nau|nine|das|dus|ten|gyarah|eleven|barah|twelve)\b/g) || [];
    if (qtyTokens0453.length >= 2
      && /\b(aur|and|plus)\b|\+/.test(msg0453)
      && /\b(total|buy|order|link|khareed\w*|lena|lene)\b/.test(msg0453)) {
      const stripped0453 = body.split('\n').map((line) => line
        .split(/(?<=[.!?])\s+/)
        .filter((s) => !/(pet ka weight|pet weigh|right size ships|size sahi bheja)/i.test(s))
        .join(' ').trim()).filter(Boolean).join('\n').trim();
      if (stripped0453 && stripped0453 !== body) {
        body = stripped0453;
        repaired.push('facet');
      }
    }
  }

  // Named plans: subject plan binds, all compared + difference.
  const planRepair = planComparisonRepair(message, body, kb, ru);
  if (planRepair) {
    body = [planRepair.text, planRepair.restBody].filter(Boolean).join(' ');
    repaired.push('plan-comparison');
  }

  // Plan feature second half binds the named plan's attribute
  // record before generic facets see it (team members in a plan
  // is not the company's team size).
  const attrSentences = planAttrRepair(message, body, kb, ru);
  if (attrSentences.length) {
    body = `${body} ${attrSentences.join(' ')}`.trim();
    repaired.push('facet');
  }

  // Plan features half ("free plann mein kya kya milta hai")
  // binds the named plan's attribute records.
  if (!planRepair) {
    const featureSentences = planFeaturesRepair(message, body, kb, ru);
    if (featureSentences.length) {
      body = `${body} ${featureSentences.join(' ')}`.trim();
      repaired.push('features');
    }
  }

  // Brain2053 annual compound: every named plan binds its
  // yearly record + saving; a false price decline or
  // monthly-only dump for a bound plan is stripped first.
  const annual2053 = annualPlanRepair(message, body, kb, ru);
  if (annual2053.sentences.length) {
    if (annual2053.strip) {
      body = body.split('\n').map((line) => line
        .split(/(?<=[.!?])\s+/)
        .filter((s) => !annual2053.strip!.test(s.trim()))
        .join(' ').trim()).filter(Boolean).join('\n').trim();
    }
    body = `${body} ${annual2053.sentences.join(' ')}`.trim();
    repaired.push('facet');
  }

  // Facet second halves: each asked half answered or declined.
  const facets = unaddressedFacets(message, body, kb, ru, suppressed);
  if (facets.length) {
    const plansDump = /^(plans ye hain|the listed plans|here are the plans)/i.test(body.trim());
    // Hunt 03:53: a generic canned decline sandwiched between
    // the two facet answers ("Michelin … listed nahi. Ye
    // tafseel mere paas … chef ka naam … listed nahi") — the
    // facets answer every asked half by name, so the canned
    // body (no listed amount in it) is replaced, not kept.
    const cannedBody = /\b(ye tafseel mere paas|don't have that in the details|do not have that in the details)\b/i.test(body)
      && !MONEY_RE.test(body);
    if (cannedBody && !planRepair) {
      body = facets.map((f) => f.text).join(' ');
    } else if (facets.length >= 2 && plansDump && !planRepair) {
      // A sales pivot answered neither half; the facet answers
      // replace it instead of sandwiching around the dump.
      body = facets.map((f) => f.text).join(' ');
    } else {
      // Brain1353: drop a false facet decline sentence when
      // listed substance replaces it — never keep both.
      for (const f of facets) {
        if (f.strip) {
          body = body.split('\n').map((line) => line
            .split(/(?<=[.!?])\s+/)
            .filter((s) => !f.strip!.test(s))
            .join(' ').trim()).filter(Boolean).join('\n').trim();
        }
      }
      for (const f of facets) {
        if (f.firstClause) prepends.push(f.text);
        else appends.push(f.text);
      }
    }
    repaired.push('facet');
  }

  const compound = detectCompoundAsk(message);
  for (const part of compound?.info || []) {
    if (part.kind === 'price') {
      // Compound0753: never complete a suppressed price half.
      if (suppressed.has('price')) continue;
      // A comparison clause subject ("dono comparison") is not a
      // product whose price is unlisted (live 2026-12-31).
      if (/\b(comparison|compare|versus|vs|dono|competitor|chatbase|intercom|tidio|drift|zendesk|crisp|sitegpt)\b/i
        .test(part.subjectWords.join(' '))) continue;
      // Compound1353: a typed facet's price clause (retainer,
      // lock-in, trade-in, installments, booking/delivery/
      // assembly fee) is that facet's half — never a named
      // product price to complete by echoing facet words.
      if (/\b(retainer|lock[-\s]?in|trade[-\s]?in|installments?|instalments?|qist\w*|emi|booking fee|reservation fee|delivery (charge|fee)|assembly (charge|fee)|gift[-\s]?wrap\w*)\b/i
        .test(part.clause)) continue;
      // Compound1553: a cancel-charges / advance-deposit /
      // return-postage clause is that facet's half — never a
      // named product price echoed by facet grammar.
      if (/\bcancel\w*\b[^?]{0,48}\b(charges?|fee|lagenge|lagega|lagegi)\b|\b(advance|deposit|return postage)\b/i
        .test(part.clause)) continue;
      // Compound2153: a payment-terms / NDA clause is that
      // facet's half — its kitna/price grammar never binds
      // a named service's price ("advance dena padta ki
      // price" echo beside the payment facets).
      if (/\b(payment terms|terms of payment|payment ki terms|nda|non[-\s]?disclosure|confidentiality agreement)\b/i
        .test(part.clause)) continue;
      // Brain1653: a return-collection / guarantee-refund /
      // wash-duration clause is that facet's half — its
      // charge/kitna grammar never binds a named product's
      // price ("return pickup charge kitna" bound the sofa).
      if (/\b(return pickup|return collection|collection charge|guarantee|refund|wash|kitni dair|kitni der|trade[-\s]?in|discount|credit)\b/i
          .test(part.clause)
        || (/\b(return pickup|return collection|collect the return)\b/i.test(message)
          && /\b(charge|charges|kitna|kitni|fee|cost)\b/i.test(part.clause)
          && !/\b(price|qeemat|keemat)\b/i.test(part.clause))) continue;
      // Compound1653: an extra/shipping/pickup charge clause
      // and a price-tag clause are those facets' halves —
      // never a named product price echoed by facet grammar
      // ("Liye alag ki price…", "honge ki price…", "Hoga ki
      // price…", "tag nahi ki price…"). A charge clause with
      // no subject of its own ("us ka charge kitna hoga?")
      // likewise belongs to the facet named in the other
      // clause, never to the previous clause's subject.
      if (/\b(extra|additional|separate|alag)\b[^?]{0,32}\b(charge|charges|fee|fees|cost)\b|\b(shipping|delivery)\s+(charges?|cost|fee|fees)\b|\bpickup\s+(charge|charges|fee|fees|cost)\b|\bprice\s*tag\b/i
        .test(part.clause)) continue;
      if (!part.subjectWords.length
        && /\b(charge|charges|fee|fees)\b/i.test(part.clause)
        && /\b(return pickup|pickup|shipping|delivery|extra|alag|separate|additional|cancel\w*|booking|reservation|gift[-\s]?wrap|advance|deposit|postage)\b/i
          .test(message)) continue;
      // Compound1753: an alterations/tailoring charge
      // clause is the alteration-charge facet's half —
      // never a named product price echoed by facet grammar
      // ("aap kapron alterations tailoring ki price…").
      if (/\b(alterations?|tailoring|silai)\b/i.test(message)
        && /\b(charge|charges|fee|fees|cost|price|kitna|kitni|how much)\b/i
          .test(part.clause)) continue;
      // Compound1853: a team-login/seats, per-website-agent,
      // gift slip/note, insurance-papers or floor extra-
      // charge clause is that facet's half — its price/kitna
      // grammar never binds a named product's price.
      if (/\b(team login|team seats?|multiple log login|alag login|per-website agent|alag agent|gift note|gift message|price slip|price wali slip|parchi|insurance claim|upar wali manzil)\b/i
          .test(part.clause)
        || (/\b(gift|tohfa|tohfe)\b/i.test(message)
          && /\b(slip|parchi|note|message|wrap|wrapping|invoice|tag)\b/i.test(part.clause))) continue;
      // Compound1453: a pronoun-only charges clause beside a
      // gift-wrap ask ("gift wrap ho jayega kya aur uske
      // charges kitne hain?") is the gift-wrap facet's own
      // half — never the dress price, never an echo decline.
      // Compound1953: a packaging/split-bill/replacement/
      // proof/extended/accidental clause is that facet's
      // half — its kitna/price grammar never binds a named
      // product's price.
      if (/\b(packaging|cardboard|bill split|split the bill|alag alag pay|replacement|naya size|proof|extended warranty|accidental damage)\b/i
          .test(part.clause)) continue;
      // Compound2053: a takeaway/pickup-time/delivery-radius/
      // repair/loaner/trial/firmness/team-size/remote-mode
      // clause is that facet's half — its kitna/time grammar
      // never binds a named product's price ("home door tak
      // ki price" echo).
      if (/\b(take[- ]?away|takeout|pickup|delivery radius|kitni door|repair|loaner|trial nights?|home trial|firmness|remote|onsite)\b/i
          .test(part.clause)
        || (/\b(take[- ]?away|repair|loaner|firmness|trial)\b/i.test(message)
          && /\b(charge|charges|fee|fees|cost|kitna|kitni|how much|how long)\b/i.test(part.clause)
          && !/\b(price|qeemat|keemat)\b/i.test(part.clause))) continue;
      if (!part.subjectWords.length
        && /\bgift[-\s]?wrap/i.test(message)) continue;
      // Brain1753: a price-match / claim-window / knowledge-
      // training / knowledge-refresh / old-item-removal /
      // venue-capacity clause is that facet's half — its
      // kitna/price grammar never binds a named product's
      // price beside the facet decline.
      if (/\b(price[-\s]?match\w*|claim window|knowledge training|knowledge refresh|train kar|refresh ho|rescan|removal|disposal|private dining)\b/i
          .test(part.clause)
        || (/\bprice[-\s]?match\w*\b/i.test(message)
          && /\b(claim|kitne din|within|window)\b/i.test(part.clause)
          && !/\b(price|qeemat|keemat)\b/i.test(part.clause))) continue;
      // Brain1853: a sample free/charge, data-transfer,
      // remote/deliverables, wet/rain usage or cross-
      // contamination clause is that facet's half — its
      // charge/kitna grammar never binds a named product's
      // price ("sample free ki price…" echo).
      if (/\b(samples?|swatch(?:es)?|data[-\s]?(transfer|migration)|deliverables?|cross[-\s]?contamination|geela|barish)\b/i
          .test(part.clause)
        || (/\b(samples?|swatch(?:es)?|data[-\s]?(transfer|migration)|remote|onsite|on-site|deliverables?)\b/i.test(message)
          && /\b(charge|charges|fee|fees|cost|free|kitna|kitni|how much)\b/i.test(part.clause)
          && !/\b(price|qeemat|keemat)\b/i.test(part.clause))) continue;
      // Brain1953: a drying / in-store-exchange /
      // competitor-conflict / custom-order clause is that
      // facet's half — its kitna/time grammar never binds a
      // named product's price beside the facet decline.
      if (/\b(sukhane|sukhana|drying|competitors?|conflict of interest|custom|made[- ]to[- ]order|bespoke|lead time)\b/i
          .test(part.clause)
        || (/\b(sukhane|competitors?|custom|made[- ]to[- ]order)\b/i.test(message)
          && /\b(charge|charges|fee|fees|cost|kitna|kitni|how much|how long)\b/i.test(part.clause)
          && !/\b(price|qeemat|keemat)\b/i.test(part.clause))) continue;
      // Brain2053: a repair/turnaround/loaner, trial/
      // firmness, loyalty/birthday or chew-safety clause is
      // that facet's half — its kitna/price grammar never
      // binds a named product's price beside the decline.
      if (/\b(repair|loaner|trial nights?|sleep trial|firmness|loyalty points?|birthday|chew|chaba\w*|turnaround)\b/i
          .test(part.clause)
        || (/\b(repair|loaner)\b/i.test(message)
          && /\b(kitne din|kitna time|how long|how many days)\b/i.test(part.clause)
          && !/\b(price|qeemat|keemat)\b/i.test(part.clause))) continue;
      // Brain2153: a post-cancel, city-compare, installation,
      // removal, first-visit or languages/RTL clause is that
      // facet's half — its kitni/kitne grammar never binds a
      // named product's price ("widget languages support
      // karta ki price" garble).
      if (/\b(cancel karne ke baad|post[- ]cancel|same time|utna hi time|city[- ]?wise|installation|install|purana|removal|pehli visit|first visit|languages?|zubanein|rtl|arabic)\b/i
          .test(part.clause)
        || (/\b(languages?|zubanein|rtl|installation|cancel\w*)\b/i.test(message)
          && /\b(kitni|kitne|kitna|how many|how long)\b/i.test(part.clause)
          && !/\b(price|qeemat|keemat)\b/i.test(part.clause))) continue;
      // Brain2253: a team-size/industries, party/corkage,
      // storage or websites/team-members clause is that
      // facet's half — its kitni/kitna grammar never binds
      // a named product's price ("team bari ki price").
      if (/\b(team kitni|kitni bari|industries|sectors?|private party|private dining|corkage|byo|apni bottle|data kahan|kis mulk|kitni websites|websites per plan|team ke kitne members|uptime|sla|data backup|backup ya export|support hours|onboarding training|address change|monogram|embroidery|custom size|marzi ke size|weekend emergency|minimum engagement|high chair|choti kursi|chew-proof|webhooks?|crm|rate limit|api access|team seats?|roles|permissions|student discount|loyalty|case stud\w*|faqs? import|migration|message card|sedation|dry karne|private dining room)\b/i
          .test(part.clause)
        || (/\b(team|industries|party|corkage|websites?|storage)\b/i.test(message)
          && /\b(kitni|kitne|kitna|how many|how big|how large)\b/i.test(part.clause)
          && !/\b(price|qeemat|keemat)\b/i.test(part.clause))) continue;
      // Brain0453: a branding/mobile-performance, wear,
      // refund-method, screen-protector, first-visit,
      // workshop, set-menu, visitor-tracking, international/
      // customs, multi-dog or subscription clause is that
      // facet's half — its kitna/kitne grammar never binds
      // a named product's price ("saal tak ki price",
      // "set menu head padta ki price" garble).
      if (/\b(logo|brand colours?|brand colors?|mobile|slow|pehnaya|pehna|refund|store credit|screen protector|pehli visit|first visit|insurance card|workshop|set menu|visitors?|customs|international shipping|multi[- ]?dog|subscription|warranty extend|extend karne)\b/i
        .test(part.clause)) continue;
      // Brain0553: a gift-receipt, pilot, wheelchair, voice,
      // weekend, WooCommerce/CSV-export, loyalty/student or
      // kids-menu clause is that facet's half — its
      // kitna/price grammar never binds a named product's
      // price ("gift receipt jisme price na dikhe" is a
      // price-hidden receipt, never a price ask).
      if (/\b(gift receipt|pilot|wheelchair|voice message|voice note|weekend|woocommerce|csv|export|loyalty|student discount|kids menu|sedation|trade[- ]?in|installments?|fabric samples?|custom size)\b/i
        .test(part.clause)) continue;
      if (!part.subjectWords.length
        && !(part.fallbackSubjectWords || []).length) continue;
      if (MONEY_RE.test(body)) continue;
      if (/\b(price|qeemat)\b[^.]{0,40}\b(listed nahi|not listed|nahi hai)\b/i.test(body)) continue;
      const found = kbPriceFor(kb, part.subjectWords)
        || (part.fallbackSubjectWords?.length
          ? kbPriceFor(kb, part.fallbackSubjectWords) : null);
      if (found) {
        const title = found.title || part.subjectWords.join(' ')
          || (part.fallbackSubjectWords || []).join(' ');
        prepends.push(ru
          ? `${title} ki listed price ${found.amount} hai.`
          : `The listed price for ${title} is ${found.amount}.`);
      } else {
        const subject = part.subjectWords.join(' ')
          || (part.fallbackSubjectWords || []).join(' ') || 'is';
        prepends.push(ru
          ? `${subject} ki price yahan listed nahi hai, is liye main andaza nahi lagaunga.`
          : `The price for ${subject} is not listed here, so I will not guess it.`);
      }
      repaired.push('price');
    } else if (part.kind === 'options') {
      const items = kbMenuItems(kb);
      const pool = part.veg ? items.filter((i) => !MEAT_RE.test(i.name)) : items;
      if (!pool.length) {
        // Hunt 04:53: veg/options half beside a booking prompt was
        // swallowed whole when the KB carried no priced menu items
        // to list. An unlistable half is declined by name, never
        // dropped — unless the body already addresses it.
        if (!/\b(veg|vegetarian|vegan|menu|options?)\b/i.test(body)) {
          prepends.push(part.veg
            ? (ru ? 'Vegetarian options yahan listed nahi hain, is liye main andaza nahi lagaunga.'
              : 'Vegetarian options are not listed here, so I will not guess them.')
            : (ru ? 'Options ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.'
              : 'The options are not listed here, so I will not guess them.'));
          repaired.push('options');
        }
        continue;
      }
      const namedInBody = (list: MenuItem[]) =>
        list.filter((i) => body.toLowerCase().includes(i.name.toLowerCase()));
      const meatNamed = part.veg ? namedInBody(items.filter((i) => MEAT_RE.test(i.name))) : [];
      if (namedInBody(pool).length > 0 && meatNamed.length === 0) continue;
      // A meat item presented inside a veg answer is a wrong claim:
      // drop those sentences, then answer the veg part correctly.
      if (meatNamed.length) {
        body = body.split(/(?<=[.!?])\s+/)
          .filter((s) => !meatNamed.some((i) => s.toLowerCase().includes(i.name.toLowerCase())))
          .join(' ').trim() || body;
      }
      const list = pool.slice(0, 6).map((i) => `${i.name} (${i.amount})`).join(', ');
      prepends.push(part.veg
        ? (ru ? `Veg options mein ye listed hain: ${list}.` : `The listed vegetarian options are: ${list}.`)
        : (ru ? `Listed options ye hain: ${list}.` : `The listed options are: ${list}.`));
      repaired.push('options');
    } else if (part.kind === 'features') {
      const sentence = kbFeatureSentence(kb);
      if (sentence) {
        const distinctive = [...new Set(sentence.toLowerCase()
          .replace(/[^a-z\s]/g, ' ').split(/\s+/)
          .filter((w) => w.length >= 5))];
        const covered = distinctive.filter((w) => body.toLowerCase().includes(w)).length;
        if (covered >= 2) continue;
        prepends.push(ru
          ? `Main features ye listed hain: ${sentence}`
          : `The main features listed are: ${sentence}`);
        repaired.push('features');
      } else if (!/\bfeatures?\b/i.test(body)) {
        prepends.push(ru
          ? 'Features ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.'
          : 'The feature details are not listed here, so I will not guess them.');
        repaired.push('features');
      }
    }
  }

  // Compound0753 final guards, whatever composer produced
  // the body: a suppressed facet never renders, and a
  // repeated/truncated duplicate sentence never ships.
  let assembled = [...prepends, body, ...appends].filter(Boolean).join(' ').trim();
  const stripped0753 = stripSuppressedFacets(assembled, suppressed, ru);
  if (stripped0753 !== assembled) {
    assembled = stripped0753;
    repaired.push('suppression');
  }
  // Compound2053: same charge in delivery + shipping
  // wording ships once, in the asked wording.
  const dedupedCharge2053 = dedupeDeliveryShippingCharge(message, assembled);
  if (dedupedCharge2053 !== assembled) {
    assembled = dedupedCharge2053;
    repaired.push('dedupe');
  }
  const deduped0753 = dedupeDuplicateSentences(assembled);
  if (deduped0753 !== assembled) {
    assembled = deduped0753;
    repaired.push('dedupe');
  }
  // Compound1353: facet blocks in asked order, and no
  // facet-echo garble / stray price reintroduced by assembly.
  const degarbledFinal = stripCatalogueDumpAfterDeclines(
    message, stripMisparseSentences(message, stripUnaskedPriceDump(
      message, stripFacetEchoGarble(assembled, ru, message), kb)));
  if (degarbledFinal !== assembled) {
    assembled = degarbledFinal;
    repaired.push('facet');
  }
  // Compound0153: size-measurement + exchange compounds
  // never ship appended product/bundle/stale-sale records,
  // a garble page-title name, or an unasked price.
  const deDumped0153 = stripSizeExchangeDump0153(message, assembled);
  if (deDumped0153 !== assembled) {
    assembled = deDumped0153;
    repaired.push('facet');
  }
  const reordered = reorderFacetBlocks(message, assembled);
  if (reordered !== assembled) {
    assembled = reordered;
    repaired.push('facet');
  }
  // Compound2253: ask-grammar unlisted notes and double
  // periods never ship, whatever composer produced them.
  const deNoted2253 = stripAskGrammarUnlistedNote2253(assembled);
  if (deNoted2253 !== assembled) {
    assembled = deNoted2253;
    repaired.push('dedupe');
  }
  const dePunctuated2253 = collapseDoublePeriod2253(assembled);
  if (dePunctuated2253 !== assembled) {
    assembled = dePunctuated2253;
    repaired.push('dedupe');
  }
  if (!repaired.length || !assembled) return { text, repaired: [] };
  return { text: assembled, repaired };
}
