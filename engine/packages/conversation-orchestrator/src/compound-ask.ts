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

import type { ChipLanguage } from './advanced-sales';

export type CompoundInfoKind = 'price' | 'options' | 'features';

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
    } else if (PRICE_RE.test(clause)) {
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
  return String(kb || '')
    .replace(/\[[^\]]{1,80}\]/g, ' ')
    .split(/\n+|(?<=[.!?])\s+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter((x) => x.length >= 8 && x.length <= 400);
}

function overlap(unit: string, words: string[]): number {
  const low = unit.toLowerCase();
  return words.filter((w) => new RegExp(`\\b${w.replace(/[^a-z0-9]/g, '')}`).test(low)).length;
}

/** Listed price record for the price clause's subject, if any. */
function kbPriceFor(kb: string, words: string[]): { amount: string; title: string } | null {
  if (!words.length) return null;
  let best: { score: number; amount: string; title: string } | null = null;
  for (const unit of kbUnits(kb)) {
    const money = unit.match(MONEY_RE);
    if (!money) continue;
    const score = overlap(unit, words);
    if (score === 0) continue;
    // Title: text before the amount, trimmed of labels/punctuation.
    const title = unit.slice(0, money.index)
      .replace(/^(product|service|details|price|menu|item)\s*:\s*/i, '')
      .replace(/[:\-–—]\s*$/, '').trim();
    if (!best || score > best.score) best = { score, amount: money[0].trim(), title };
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
  const compound = detectCompoundAsk(message);
  if (!compound || text.trim().length < 20) return { text, repaired: [] };
  const ru = language === 'roman-urdu';
  const prepends: string[] = [];
  const repaired: CompoundInfoKind[] = [];
  let body = text;

  for (const part of compound.info) {
    if (part.kind === 'price') {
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
      if (!items.length) continue;
      const pool = part.veg ? items.filter((i) => !MEAT_RE.test(i.name)) : items;
      if (!pool.length) continue;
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

  if (!prepends.length) return { text, repaired: [] };
  return { text: `${prepends.join(' ')} ${body}`.trim(), repaired };
}
