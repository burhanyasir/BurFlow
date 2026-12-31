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
  info: Array<{ kind: CompoundInfoKind; clause: string; subjectWords: string[]; veg: boolean }>;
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
]);

function subjectWords(clause: string): string[] {
  return [...new Set(
    clause.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  )];
}

const ACTION_RE = /\b(book|booking|reserve|reservation|appointment|table|order|demo|schedule)\b/i;
const PRICE_RE = /\b(price|cost|charges?|fees?|qeemat)\b|\bkitn[iae]\b[^.?!]{0,20}\b(price|cost|charge|fee)\b/i;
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
  for (const clause of clauses) {
    const isAction = ACTION_RE.test(clause)
      && /\b(kaise|how|karun|karoon|karna|chahiye|book|reserve|schedule|order)\b/i.test(clause);
    if (isAction) hasAction = true;
    if (FEATURES_RE.test(clause)) {
      info.push({ kind: 'features', clause, subjectWords: subjectWords(clause), veg: false });
    } else if (OPTIONS_RE.test(clause)) {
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
      info.push({ kind: 'price', clause, subjectWords: subjectWords(clause), veg: false });
    } else if (!isAction) {
      otherInfo = true;
    }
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
  declineRu: (message: string) => string;
  declineEn: (message: string) => string;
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
    ask: /\b(phone|mobile|contact number|direct number|whatsapp number)\b/i,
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
    addressed: /\bgift wrap/i,
    kbEvidence: /\bgift[-\s]?(wrap|wrapping|wrapped)\b/i,
    declineRu: () => 'Gift wrapping yahan listed nahi hai, is liye main is ka wada nahi kar sakta — free ya paid, dono listed nahi.',
    declineEn: () => 'Gift wrapping is not listed here, so I cannot promise it — neither free nor paid is listed.',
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
    ask: /\b(duration|kitni dair|kitni der|kitna time lagega|how long (is|does|will)|length of (the )?(session|call|appointment|consultation|class|lesson|meeting|treatment))\b|\b(session|consultation|appointment|class|call|meeting|treatment)\b[^?]{0,28}\b(kitna|kitni|how long|duration|ghante|minutes?)\b/i,
    addressed: /\b(duration|one hour|two hours?|half hour|\d+\s*(hours?|minutes?|mins?|ghante|ghanta)|ghanta|ghante)\b|\bduration\b[^.]{0,40}\b(listed nahi|not listed)\b/i,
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
): Array<{ kind: string; text: string; firstClause: boolean }> {
  const clauses = facetClauses(message);
  const asked: Array<{ facet: FacetRecord; clauseIdx: number }> = [];
  for (const facet of FACETS) {
    const idx = clauses.findIndex((c) => facet.ask.test(c));
    if (idx < 0) continue;
    // "GDC registration number" is the professional facet, not
    // also the generic company-registration facet.
    if (facet.kind === 'registration'
      && asked.some((a) => a.facet.kind === 'professional-registration')
      && !/\bcompany\b/i.test(clauses[idx])) continue;
    asked.push({ facet, clauseIdx: idx });
  }
  if (!asked.length) return [];
  const compound = clauses.length >= 2 || asked.length >= 2
    || /\b(price|cost|qeemat|kitna|kitni|features?|options?|book|reserve|order|demo)\b/i.test(message);
  if (!compound) return [];
  // Brain0653 sequencing: "pehle price aur duration bata do
  // phir booking start karo" asks the info halves BEFORE the
  // action, so facet answers lead the booking prompt instead
  // of trailing after its question. Typed sequencing only —
  // pehle/first … phir/then with an action after it.
  const infoBeforeAction =
    /\b(pehle|pahle|first)\b[^?]*\b(phir|then)\b[^?]*\b(book|booking|reserve|schedule|order|start|shuru)\b/i
      .test(message);
  const out: Array<{ kind: string; text: string; firstClause: boolean }> = [];
  for (const { facet, clauseIdx } of asked) {
    // Compound0753: a suppressed facet is never completed
    // back in ("duration nahi chahiye" beside a price ask).
    if (facet.kind === 'duration' && suppressed.has('duration')) continue;
    if (facet.addressed.test(body)) continue;
    // Delivery/battery/warranty/returns lengths are their own
    // facets, never the session-duration facet.
    if (facet.kind === 'duration'
      && /\b(delivery|shipping|dispatch|battery|backup|warranty|guarantee|returns?|exchange|chalti|chalta)\b/i
        .test(clauses[clauseIdx] || '')) continue;
    let text: string | null = null;
    if (facet.kind === 'team-size') {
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
    } else if (facet.kbEvidence) {
      const unit = kbUnits(kb).find((u) => facet.kbEvidence!.test(u) && !/\?/.test(u));
      if (unit) {
        const clean = unit.replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '').trim();
        text = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
    }
    if (!text) text = ru ? facet.declineRu(message) : facet.declineEn(message);
    out.push({
      kind: facet.kind, text,
      firstClause: clauseIdx === 0 || infoBeforeAction,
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
  let changed = false;
  const out = text.split('\n').map((line) => {
    const sentences = line.split(/(?<=[.!?])\s+/).filter(Boolean);
    if (sentences.length < 2) return line;
    const norms = sentences.map(norm);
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
      if (dup) changed = true;
      return !dup;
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
      if (MONEY_RE.test(body)) continue;
      if (/\b(price|qeemat)\b[^.]{0,40}\b(listed nahi|not listed|nahi hai)\b/i.test(body)) continue;
      const found = kbPriceFor(kb, part.subjectWords);
      if (found) {
        const title = found.title || part.subjectWords.join(' ');
        prepends.push(ru
          ? `${title} ki listed price ${found.amount} hai.`
          : `The listed price for ${title} is ${found.amount}.`);
      } else {
        const subject = part.subjectWords.join(' ') || 'is';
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
  if (!repaired.length) return { text, repaired: [] };
  return { text: assembled, repaired };
}
