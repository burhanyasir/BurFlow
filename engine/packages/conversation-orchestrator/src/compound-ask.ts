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
      && !/\b(kids|children|child|bachon|bachay|bacha)\b[^?]{0,32}\bmenu\b|\bmenu\b[^?]{0,32}\b(kids|children|child|bachon)\b/i.test(clause)) {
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
    kind: 'team-size',
    ask: /\b(kitne|kitni|how many|total)\b[^?]{0,30}\b(engineers?|employees?|staff|team members?|log)\b|\b(engineers?|employees?|staff)\b[^?]{0,25}\b(kitne|how many|count|tadaad)\b/i,
    addressed: /\b(engineers?|employees?)\b|\b\d[\d,]*\s*(team members?|staff|log)\b|\b(team|staff)\b[^.]{0,30}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b\d[\d,]*\+?\s*(engineers?|employees?|staff|team members?)\b/i,
    declineRu: (msg) => (/\bengineers?\b/i.test(msg)
      ? 'Team mein engineers ki tadaad yahan listed nahi hai, is liye main koi number invent nahi karunga.'
      : 'Team/staff ki tadaad yahan listed nahi hai, is liye main koi number invent nahi karunga.'),
    declineEn: (msg) => (/\bengineers?\b/i.test(msg)
      ? 'The number of engineers on the team is not listed here, so I will not invent a count.'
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
    ask: /\b(accidental|water damage|liquid damage)\b|\b(paani|pani)\b[^?]{0,32}\b(gir|damage|cover|kharab)\b|\b(screen|display)\b[^?]{0,32}\b(toot\w*|crack\w*|break\w*|cover)\b|\b(chori|theft|stolen)\b[^?]{0,32}\b(cover|warranty|guarantee)\b|\bscratch\b[^?]{0,40}\b(cover|covered|warranty|guarantee)\b|\b(pet|billi|cat|dog)\b[^?]{0,40}\b(damage|scratch)\b[^?]{0,40}\b(cover|warranty)\b/i,
    addressed: /\b(accidental|paani|pani|water|liquid|screen|display|chori|theft|scratch)\b[^.]{0,70}\b(cover|covered|listed|included|nahi)\b/i,
    kbEvidence: /\b(accidental|water|liquid|screen|display|theft|scratch|pet damage)\b[^.]{0,90}\b(cover|covered|warranty|protection)\b/i,
    declineRu: (msg) => (/\bscratch\b/i.test(msg)
      ? 'Scratch damage warranty mein cover hai ya nahi, ye yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
      : /\baccidental\b/i.test(msg)
      ? 'Accidental damage cover yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
      : /\b(screen|display)\b/i.test(msg)
        ? 'Screen tootne ka cover yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
        : /\b(chori|theft|stolen)\b/i.test(msg)
          ? 'Chori/theft cover yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'
          : 'Paani/water damage cover yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'),
    declineEn: (msg) => (/\bscratch\b/i.test(msg)
      ? 'Whether scratch damage is covered under warranty is not listed here, so I cannot promise it.'
      : /\baccidental\b/i.test(msg)
      ? 'Accidental damage cover is not listed here, so I cannot promise it.'
      : /\b(screen|display)\b/i.test(msg)
        ? 'Screen-breakage cover is not listed here, so I cannot promise it.'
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
    addressed: /\bgift[-\s]?wrap\w*\b[^.]{0,80}\b(listed nahi|not listed|listed hai|available|free|paid|charges?|included)\b|\b(listed nahi|not listed)\b[^.]{0,80}\bgift[-\s]?wrap/i,
    kbEvidence: /\bgift[-\s]?(wrap|wrapping|wrapped)\b/i,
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
    ask: /\b(qist\w*|installments?|instalments?|emi|afterpay|klarna|layby|payment plan)\b/i,
    addressed: /\b(qist\w*|installments?|instalments?|emi|afterpay|klarna|layby|payment plan)\b[^.]{0,80}\b(listed nahi|not listed|listed hai|available|checkout)\b/i,
    kbEvidence: /\b(installments?|instalments?|emi|afterpay|klarna|layby|payment plans?)\b/i,
    declineRu: () => 'Qistoon (EMI/installments) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Paying in installments is not listed here, so I cannot promise it.',
  },
  {
    // Compound1353: third-floor/no-lift delivery — the access
    // half was dropped, shipping charge + days answered
    // instead, beside a garbled facet-echo price line.
    // Access/stairs is its own facet: quote a listed
    // upstairs/room-of-choice line, else decline it by name.
    kind: 'delivery-access',
    ask: /\b(third|second|fourth|fifth|first|teesri|doosri|dusri|pehli)\s+(floor|manzil)\b|\b(floor|manzil)\s+par\b[^?]{0,40}\b(deliver|delivery|le jayenge|le jana|pohncha|pahunch)\b|\b(no lift|lift nahi|bina lift|without (a )?lift|no elevator|stairs|seedhiyan|seedhi se|upstairs|upar wali manzil|room of choice|kamre tak|andar tak deliver)\b/i,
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
    addressed: /\bretainer\b[^.]{0,90}\b(listed nahi|not listed|raqam|amount|\$|£|€|usd|gbp|eur)\b|\b(monthly advisory|advisory)\b[^.]{0,70}\b(billed monthly|per month|monthly)\b[^.]{0,50}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\bretainer\b[^.]{0,80}(?:A\$|US\$|\$|£|€|AUD|USD|GBP|EUR)\s?\d/i,
    declineRu: () => 'Monthly retainer ki raqam (price) yahan listed nahi hai, is liye main andaza nahi lagaunga — team exact raqam confirm kar degi.',
    declineEn: () => 'The monthly retainer amount is not listed here, so I will not guess it — the team will confirm the exact amount.',
  },
  {
    kind: 'lock-in',
    ask: /\block[-\s]?in\b|\b(contract|agreement)\b[^?]{0,32}\b(period|muddat|term|kitne mahine|how long|minimum)\b|\bminimum (term|contract|commitment)\b/i,
    addressed: /\b(lock[-\s]?in|contract|minimum term)\b[^.]{0,90}\b(listed nahi|not listed|no lock|nahi hai|months?|mahine|cancel anytime)\b/i,
    kbEvidence: /\b(no lock[-\s]?in|lock[-\s]?in (period|contract|term)|minimum (term|contract)|cancel anytime|cancel at any time)\b/i,
    declineRu: () => 'Lock-in period / contract ki muddat yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'A lock-in period / contract term is not listed here, so I will not guess one — the team will confirm.',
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
    kbEvidence: /\b(human|live agent|team|staff)\b[^.]{0,90}\b(notified|alerted|handoff|hand over|handover|transfer|take over|takes over|contact you|reach out)\b|\b(handoff|handover|escalat\w*)\b[^.]{0,60}\b(human|team|staff|agent)\b/i,
    stripDecline: /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b|\b(human|handoff|transfer)\b[^.]{0,120}\b(listed nahi|not listed)\b/i,
    declineRu: () => 'Human ko transfer/handoff kab hota hai aur aap ko us ka pata chalega ya nahi, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Aap apna naam aur email ya phone de dein, main yahin note karke team ke liye chhor dunga taake team aap se rabta kar sake.',
    declineEn: () => 'When a human takes over and whether you would be told is not listed here, so I will not guess. Leave your name and email or phone and I will note it here for the team so they can contact you.',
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
    ask: /\bkya hoga\b|\bwhat happens\b|\bwhat to expect\b|\b(visit|appointment|checkup|session|consultation|treatment)\b[^?]{0,32}\b(process|kaise hota|kaise hoti|procedure)\b|\bprocess\b[^?]{0,32}\b(visit|appointment|checkup|session)\b/i,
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
    ask: /\b(custom domain|apne domain|apna domain|own domain|your domain|white[-\s]?label|branding)\b|\bdomain\b[^?]{0,40}\b(reply|email|send|bheje|naam)\b|\b(apne|apna|own)\b[^?]{0,32}\b(email|naam)\b[^?]{0,32}\b(reply|se|from)\b|\bburflow ke naam\b/i,
    addressed: /\b(custom domain|own domain|apne domain|white[-\s]?label|branding)\b[^.]{0,90}\b(listed nahi|not listed|listed hai|available|included|support)\b|\bdomain\b[^.]{0,70}\b(listed nahi|not listed)\b/i,
    kbEvidence: /\b(custom domain|own domain|white[-\s]?label|your own branding|send from your|reply from your)\b/i,
    declineRu: () => 'Agent aap ke apne domain/email se reply karega ya BurFlow ke naam se — custom domain/branding (apne domain se bhejna) yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
    declineEn: () => 'Whether replies come from your own domain/email or under the BurFlow name — custom domain/branding (sending from your own domain) is not listed here, so I cannot promise it.',
  },
  {
    // Compound1453: NDA half beside confidentiality — both
    // are trust facets answered/declined by name, and a
    // service-catalogue dump never trails clean declines
    // (stripCatalogueDumpAfterDeclines below).
    kind: 'nda',
    ask: /\bnda\b|\bnon[-\s]?disclosure\b|\bconfidentiality agreement\b/i,
    addressed: /\b(nda|non[-\s]?disclosure)\b[^.]{0,80}\b(listed nahi|not listed|listed hai|sign|available)\b/i,
    kbEvidence: /\b(nda|non[-\s]?disclosure)\b/i,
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
    stripDecline: /\bassembly\b[^.]{0,90}\b(listed nahi|not listed)\b/i,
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
    ask: /\bgroup booking\b|\b\d+\s*(logon|log|people|persons|guests|members)\b[^?]{0,48}\b(booking|table|reserve|reservation)\b|\b(booking|table|reserve)\b[^?]{0,48}\b\d+\s*(logon|people|guests)\b|\bbari (group )?booking\b/i,
    addressed: /\b(group booking|bari group booking|group)\b[^.]{0,90}\b(capacity|listed nahi|not listed|up to|guests|welcome|confirm nahi)\b/i,
    kbEvidence: /\bgroup bookings?\b[^.]{0,90}\b(up to|welcome|guests|maximum|max)\b|\bgroups? of up to\b/i,
    declineRu: () => 'Bari group booking (kitne log tak, birthday/function) ki capacity yahan listed nahi hai, is liye main group booking confirm nahi kar sakta.',
    declineEn: () => 'Large group booking capacity (how many people, birthdays/functions) is not listed here, so I cannot confirm a group booking.',
  },
  {
    kind: 'advance-deposit',
    ask: /\badvance\b[^?]{0,40}\b(dena|dein|payment|parega|padega|pay|required)\b|\b(dena|pay|payment)\b[^?]{0,32}\badvance\b|\bdeposit\b|\bupfront payment\b|\bprepay\b/i,
    addressed: /\b(advance|deposit)\b[^.]{0,90}\b(listed nahi|not listed|required|deducted|per person|dena parega|nahi)\b|\b(require[sd]?|required)\b[^.]{0,60}\b(deposit|advance)\b|\b\d+%\s*deposit\b/i,
    kbEvidence: /\b(deposit|advance payment)\b[^.]{0,90}\b(required|deducted|per person|per guest|booking)\b|\b(require[sd]?|required)\b[^.]{0,60}\b(deposit|advance)\b/i,
    declineRu: () => 'Booking ke liye advance/deposit dena parega ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga — team confirm kar degi.',
    declineEn: () => 'Whether an advance/deposit is needed to book is not listed here, so I will not guess — the team will confirm.',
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
    if (idx < 0) continue;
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
    // "GDC registration number" is the professional facet, not
    // also the generic company-registration facet.
    if (facet.kind === 'registration'
      && asked.some((a) => a.facet.kind === 'professional-registration')
      && !/\bcompany\b/i.test(clauses[idx])) continue;
    // Compound1253: battery-cover is warranty scope, not
    // battery life — never complete both facets for one ask.
    if (facet.kind === 'battery'
      && asked.some((a) => a.facet.kind === 'battery-cover')) continue;
    // Compound1553: an exchange-window ask ("exchange kitne
    // din mein hoga") is the returns-window facet; the plain
    // exchange-availability facet never doubles it.
    if (facet.kind === 'exchange'
      && asked.some((a) => a.facet.kind === 'returns-window')) continue;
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
    'retainer', 'lock-in',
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
    'custom-domain-branding', 'nda', 'confidentiality',
    'gift-wrap',
    // Compound1553: same dropped-facet class — assembly,
    // cancel charges, exchange/postage, group capacity,
    // advance/deposit and named-platform compatibility
    // complete even as a lone ask.
    'assembly', 'cancel-fee', 'exchange', 'return-postage',
    'group-booking', 'advance-deposit',
    'platform-compatibility',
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
      && !/^(fabric|material|kapra|kapde|kapda|kapre|dry|clean|cleaning|karna|parega|chalega|kis|cheez|bani|bana)$/.test(w));
    const lineRe = facet.kind === 'fabric-material'
      ? /\b(material|fabric|mesh|cotton|polyester|nylon|silk|wool|linen|leather|velvet|denim|satin|chiffon|rayon|viscose|composition|made from|made of)\b/i
      : /\bdry[- ]?clean\w*\b/i;
    for (const block of String(kb || '').split(/\n\s*\n/)) {
      const heading = block.match(/^\s*\[([^\]]+)\]/)?.[1]?.trim() || '';
      const product = block
        .match(/^\s*(?:\[[^\]]*\]\s*)?(?:product|service|dish)\s*:\s*(.+)$/im)?.[1]?.trim() || '';
      const genericCare = facet.kind === 'dry-clean'
        && /\b(care|washing|laundry)\b/i.test(heading) && !product;
      const ownBlock = subject.length > 0 && subject.some((w) =>
        overlap(heading, [w]) > 0 || overlap(product, [w]) > 0);
      for (const rawLine of block.split(/\n+/)) {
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
  for (const { facet, clauseIdx } of asked) {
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
    // Brain1453: visitor-behaviour tracking is the homepage
    // analytics facet, never order tracking.
    if (facet.kind === 'order-tracking'
      && /\b(visitor|behaviour|behavior|consent|analytics)\b/i.test(message)
      && !/\b(order|parcel|package|shipment)\b/i.test(message)) continue;
    const evidence1353 = (facet.kind === 'fabric-material' || facet.kind === 'dry-clean')
      ? fabricDryEvidence(facet, clauses[clauseIdx] || message) : null;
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
      ? kbUnits(kb).find((u) => facet.kbEvidence!.test(u) && !/\?/.test(u))
      : undefined;
    // A false decline beside listed substance is not
    // "addressed" — the evidence replaces it (strip below).
    const falseDecline1353 = !!(evidence1353 || genericEvidence1453
      || assemblyEvidence)
      && !!facet.stripDecline && facet.stripDecline.test(body);
    // Brain1453 misparse strip: an address decline beside a
    // handoff ask (no genuine address ask) or a restock
    // decline beside a tracking ask (no genuine restock
    // ask) is never an answer — strip it even when the
    // facet half is otherwise addressed.
    const misparseStrip1453 = !!facet.stripDecline
      && ((facet.kind === 'human-handoff'
          && /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b/i.test(body)
          && !/\b(address|location|kahan hai|shop ka pata|office ka pata|aapka pata|apka pata)\b/i.test(message))
        || (facet.kind === 'order-tracking'
          && facet.stripDecline.test(body)
          && !/\b(restock\w*|stock|back in stock|out of stock)\b/i.test(message)));
    if (facet.addressed.test(body) && !falseDecline1353) {
      if (misparseStrip1453) {
        out.push({
          kind: facet.kind, text: '', firstClause: false,
          strip: facet.kind === 'human-handoff'
            ? /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b/i
            : facet.stripDecline,
        });
      }
      continue;
    }
    // Delivery/battery/warranty/returns lengths are their own
    // facets, never the session-duration facet.
    if (facet.kind === 'duration'
      && /\b(delivery|shipping|dispatch|battery|backup|warranty|guarantee|returns?|exchange|chalti|chalta)\b/i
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
      && (!/\b(delivery|shipping|dispatch|parcel|order)\b/i.test(message)
        || (/\b(exchange|returns?|refund|warranty|guarantee)\b/i.test(message)
          && !/\b(delivery|shipping|dispatch)\b/i.test(message)))) continue;
    let text: string | null = evidence1353 || assemblyEvidence;
    if (text) {
      // Fabric/dry-clean listed substance quoted verbatim.
    } else if (facet.kind === 'team-size') {
      // The asked noun binds its own record: plan seat counts
      // ("Starter plan 5 team members") are NOT the company's
      // engineer/employee count and must never answer it.
      const noun = /\bengineers?\b/i.test(message) ? 'engineers?'
        : /\bemployees?\b/i.test(message) ? 'employees?'
        : '(?:staff|team members?)';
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
    } else if (facet.kbEvidence
      && facet.kind !== 'fabric-material' && facet.kind !== 'dry-clean') {
      const unit = kbUnits(kb).find((u) => facet.kbEvidence!.test(u) && !/\?/.test(u));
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
    out.push({
      kind: facet.kind, text,
      firstClause: clauseIdx === 0 || infoBeforeAction,
      strip: falseDecline1353 ? facet.stripDecline
        : misparseStrip1453
          ? (facet.kind === 'human-handoff'
            ? /\b(address|location)\b[^.]{0,60}\b(listed nahi|not listed)\b/i
            : facet.stripDecline)
          : undefined,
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
      if (!/\b(delivery|shipping)\b/i.test(s)) return [];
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
      ['installments', /\b(qist\w*|installments?|instalments?|emi|afterpay|klarna|layby)\b/i],
      ['retainer', /\bretainer\b/i],
      ['lock-in', /\block[-\s]?in\b/i],
      ['delivery-access', /\b(third floor|second floor|fourth floor|upstairs|stairs|seedhiyan|lift|elevator|manzil tak|room of choice)\b/i],
      ['battery-cover', /\bbattery\b[^.]{0,60}\b(cover|covered|warranty)\b/i],
      ['gift-wrap', /\bgift[-\s]?wrap/i],
      ['booking-fee', /\b(booking|reservation) fee\b/i],
      // Compound1453: trust/domain/process/durability facet
      // declines dedupe like every other typed facet.
      ['nda', /\b(nda|non[-\s]?disclosure)\b/i],
      ['confidentiality', /\b(confidential|confidentiality)\b/i],
      ['custom-domain', /\b(custom domain|own domain|apne domain|white[-\s]?label|branding)\b/i],
      ['scratch-cover', /\bscratch damage\b[^.]{0,70}\bcover\b|\bwarranty\b[^.]{0,70}\bscratch\b/i],
      ['pet-scratch', /\bscratch[-\s]?(resistance|resistant)\b/i],
      ['visit-process', /\b(pehli visit|first visit|visit mein kya hoga|what happens at the)\b/i],
      // Compound1553: assembly/cancel/exchange/postage/
      // group/advance/platform declines dedupe like every
      // other typed facet (postage + exchange bind before
      // the generic returns kind below).
      ['return-postage', /\b(return postage|wapas bhejne ka kharcha)\b/i],
      ['exchange', /\b(size exchange|exchange ho jayega|exchange is possible)\b/i],
      ['assembly', /\bassembly\b/i],
      ['cancel-fee', /\b(cancel karne par charges|cancellation fee|cancelling carries)\b/i],
      ['advance-deposit', /\b(advance\/deposit|advance or deposit)\b/i],
      ['group-booking', /\b(group booking|bari group booking)\b/i],
      ['platform-compatibility', /\b(shopify|wordpress|woocommerce|wix|squarespace|webflow|magento|bigcommerce)\b[^.]{0,60}\bcompatibility\b/i],
      ['warranty', /\b(warranty|guarantee|garanti)\b/i],
      ['returns', /\b(returns?|exchange|wapsi)\b/i],
    ];
    const facetDeclineKind = (s: string): string | null => {
      if (!/\b(listed nahi|not listed|wada nahi|cannot promise|can not promise|andaza nahi lagaunga|will not guess)\b/i.test(s)) return null;
      return FACET_DECLINE.find(([, re]) => re.test(s))?.[0] || null;
    };
    const seenFacetDecline = new Set<string>();
    const seenDeliveryCharge = new Set<string>();
    let crossChanged = false;
    const lines = text.split('\n').map((line) => {
      const sentences = line.split(/(?<=[.!?])\s+/).filter(Boolean);
      const kept = sentences.filter((sentence) => {
        const n = norm(sentence);
        if (n.split(' ').length >= 4) {
          if (seenExact.has(n)) { crossChanged = true; return false; }
          seenExact.add(n);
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
        const facetKind = facetDeclineKind(sentence);
        if (facetKind) {
          if (seenFacetDecline.has(facetKind)) {
            crossChanged = true; return false;
          }
          seenFacetDecline.add(facetKind);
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
      const facet = /\bprice\b/i.test(s) ? 'price'
        : /\b(duration|how long|kitna time|kitni der|kitni dair)\b/i.test(s)
          ? 'duration' : null;
      if (!facet
        || !/\b(not listed|listed nahi|not in the listed)\b/i.test(s)) return null;
      const stopDecline = new Set(['price', 'listed', 'details',
        'guess', 'will', 'for', 'the', 'here', 'this', 'that',
        'yahan', 'nahi', 'hai', 'is', 'not', 'andaza', 'lagaunga',
        'duration', 'long', 'takes', 'take', 'kitna', 'time',
        'lagta', 'lagti', 'both', 'either']);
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
];

function stripFacetEchoGarble(text: string, ru: boolean): string {
  const sentences = text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean));
  if (sentences.length < 1) return text;
  let changed = false;
  const kept: string[] = [];
  for (const sentence of sentences) {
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
        'karne', 'lagenge', 'lagega', 'lagegi', 'dun', 'doon']);
      if (tokens.length <= 6
        && !/[,;:—]/.test(bareEcho[1])
        && tokens.some((t) => fragmentVerbs.has(t))) {
        changed = true;
        continue;
      }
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
function stripMisparseSentences(message: string, text: string): string {
  const msg = String(message || '');
  const petScratch = /\bscratch\b/i.test(msg)
    && /\b(billi|cat|dog|kutte|pet|nakhun|claws?|fabric|sofa|leather|kharab|damage|furniture)\b/i.test(msg)
    && !/\b(class|classes|coding|programming|sikhate|seekh\w*|lessons?|course)\b/i.test(msg);
  const trustGuarantee = /\b(confidential|confidentiality|nda|non[-\s]?disclosure)\b/i.test(msg)
    && !/\b(warranty|garanti)\b/i.test(msg);
  const noFreeAsk = !/\b(free|paid)\b/i.test(msg);
  if (!petScratch && !trustGuarantee && !noFreeAsk) return text;
  let changed = false;
  const kept: string[] = [];
  for (const sentence of text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean))) {
    if (petScratch
      && /\bscratch classes\b|\bclasses for children\b/i.test(sentence)
      && /\b(listed nahi|not listed)\b/i.test(sentence)) {
      changed = true; continue;
    }
    if (trustGuarantee
      && /^\s*(garanti|guarantee)\b[^.]*\b(listed nahi|not listed)\b/i.test(sentence)) {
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
  if (!changed || !kept.length) return text;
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
  const trustAsk = /\b(nda|non[-\s]?disclosure|confidential|confidentiality)\b/i.test(msg);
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
  if (priceAsked && namedTitle) return text;
  // Compound1553: an invented buy total ("Total £848 hoga
  // — Fabric Sofa + assembly") beside a delivery/assembly
  // ask that never asked to buy or for a total. A genuine
  // total/buy ask keeps its total.
  const totalAsked = /\b(total|buy|order|purchase|khareed\w*|checkout|mila kar|kitna hoga|kitne ka|kitni ki)\b/i
    .test(msg);
  let changed = false;
  const kept = text.split('\n').flatMap((line) =>
    line.split(/(?<=[.!?])\s+/).filter(Boolean)).filter((sentence) => {
    const s = sentence.trim();
    if (!totalAsked && /^total\b/i.test(s) && MONEY_RE.test(s)) {
      changed = true; return false;
    }
    // Bare price with no named thing: never an answer to a
    // facet ask, and unbound even beside a price ask.
    if (/^listed price (?:is )?(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?[\d,]+(?:\.\d+)?\s*(?:hai|is)?\.?$/i
      .test(s)) {
      if (!priceAsked || !namedTitle) { changed = true; return false; }
      return true;
    }
    // Titled price dump for a thing never named, when no
    // product price was asked at all.
    if (!priceAsked) {
      const titled = s.match(/^(.{2,60}?)\s+ki listed price\s+(?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?[\d,]+(?:\.\d+)?\s+hai\.?$/i)
        || s.match(/^the listed price for (?:the )?(.{2,60}?) is (?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£|AUD|USD|EUR|GBP|NZD|CAD)\s?[\d,]+(?:\.\d+)?\.?$/i);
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
    const toks = titleTokens(t);
    return toks.filter((w) => new RegExp(`\\b${w}\\b`).test(msg)).length >= 2;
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
      if (namedTitles.length === 1) {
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

  // Compound1353: facet-echo garble and stray unasked price
  // dumps never ship, whatever composer produced them.
  const degarbled = stripFacetEchoGarble(body, ru);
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
      stripMisparsedDeclines1453(message, body, kb)));
  if (deMisparsed !== body) {
    body = deMisparsed;
    repaired.push('facet');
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
      // Compound1453: a pronoun-only charges clause beside a
      // gift-wrap ask ("gift wrap ho jayega kya aur uske
      // charges kitne hain?") is the gift-wrap facet's own
      // half — never the dress price, never an echo decline.
      if (!part.subjectWords.length
        && /\bgift[-\s]?wrap/i.test(message)) continue;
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
  const deduped0753 = dedupeDuplicateSentences(assembled);
  if (deduped0753 !== assembled) {
    assembled = deduped0753;
    repaired.push('dedupe');
  }
  // Compound1353: facet blocks in asked order, and no
  // facet-echo garble / stray price reintroduced by assembly.
  const degarbledFinal = stripCatalogueDumpAfterDeclines(
    message, stripMisparseSentences(message, stripUnaskedPriceDump(
      message, stripFacetEchoGarble(assembled, ru), kb)));
  if (degarbledFinal !== assembled) {
    assembled = degarbledFinal;
    repaired.push('facet');
  }
  const reordered = reorderFacetBlocks(message, assembled);
  if (reordered !== assembled) {
    assembled = reordered;
    repaired.push('facet');
  }
  if (!repaired.length || !assembled) return { text, repaired: [] };
  return { text: assembled, repaired };
}
