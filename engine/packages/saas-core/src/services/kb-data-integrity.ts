/**
 * KB data-integrity primitives (Claude plan section D, 2026-12-30).
 *
 * The live failures behind this module were data-shape failures, not
 * phrasing failures: a sale lived in the KB only as a sentence ("sale
 * ends 31 Dec") with no structured start/end/timezone, so nothing
 * could tell at answer time whether it was still running, and a
 * rescan only purged an EARLIER date — a shortened or removed sale
 * left the superseded record quotable forever. Product prices had
 * the same shape: the same product+pack+currency could exist as two
 * rows from two sources (Shopify vs Whop) at two prices with no
 * conflict ever surfaced to the owner.
 *
 * Everything here is pure and tenant-agnostic; callers bind tenantId.
 */
import { timingSafeEqual } from 'crypto';
import {
  effectiveSaleWindow, formatSaleAutoExtendLines, parseSaleAutoExtend,
  type SaleAutoExtend,
} from './sale-auto-extend';

export {
  effectiveSaleWindow, formatSaleAutoExtendLines, parseSaleAutoExtend,
  formatSaleDateText, formatSaleTimeText, honestSaleWording,
} from './sale-auto-extend';
export type {
  SaleAutoExtend, EffectiveSaleWindow, SaleWindowInput,
} from './sale-auto-extend';

// ─── Structured sale records (problem 17) ─────────────────────────

export interface SaleRecord {
  name?: string;
  /** ISO instant the sale starts, when the source states it. */
  startsAt?: string;
  /** ISO instant the sale ends (date-only ends = end of that day). */
  endsAt: string;
  /** Timezone label as published (AEDT, UTC, Australia/Sydney, …). */
  timezone?: string;
  /** The sentence the record was parsed from. */
  raw: string;
  /** True when parsed from structured `Sale ends at:` lines. */
  structured: boolean;
  /** Published rolling extension (weekly), when the tenant opts in. */
  autoExtend?: SaleAutoExtend | null;
  /** Hard cap instant for the roll, when published. */
  autoExtendUntil?: string;
}

export type SaleStatus = 'active' | 'upcoming' | 'ended';

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/** Fixed offsets (hours east of UTC) for published abbreviations. */
const TZ_OFFSET_HOURS: Record<string, number> = {
  AEDT: 11, AEST: 10, ACDT: 10.5, ACST: 9.5, AWST: 8,
  NZDT: 13, NZST: 12, UTC: 0, GMT: 0, BST: 1, CET: 1, CEST: 2,
  EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6,
  PST: -8, PDT: -7, PKT: 5, IST: 5.5, SGT: 8, HKT: 8, JST: 9,
};

/** IANA names we can resolve without a tz database dependency. */
const IANA_OFFSET_HOURS: Record<string, number> = {
  'Australia/Sydney': 11, 'Australia/Melbourne': 11,
  'Australia/Brisbane': 10, 'Australia/Perth': 8,
  'Australia/Adelaide': 10.5, 'Pacific/Auckland': 13,
  'Asia/Karachi': 5, 'Europe/London': 0, 'Europe/Berlin': 1,
  'America/New_York': -5, 'America/Los_Angeles': -8, UTC: 0,
};

function offsetHours(timezone?: string): number {
  if (!timezone) return 0;
  const upper = timezone.toUpperCase();
  if (upper in TZ_OFFSET_HOURS) return TZ_OFFSET_HOURS[upper];
  return IANA_OFFSET_HOURS[timezone] ?? 0;
}

interface DateParts { day: number; month: number; year?: number }

function parseDateParts(text: string): DateParts | null {
  const a = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s*,?\s*((?:19|20)\d{2}))?/i);
  if (a) return { day: +a[1], month: MONTHS[a[2].toLowerCase()], year: a[3] ? +a[3] : undefined };
  const b = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*((?:19|20)\d{2}))?/i);
  if (b) return { day: +b[2], month: MONTHS[b[1].toLowerCase()], year: b[3] ? +b[3] : undefined };
  const c = text.match(/\b((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (c) return { day: +c[3], month: +c[2], year: +c[1] };
  return null;
}

/**
 * Yearless dates ("ends 31 Dec") resolve to the occurrence closest
 * to the reference instant: on 3 Jan a 31 Dec end is the one that
 * just passed (ended), in November it is the one coming. Structured
 * records carry an explicit year and never take this path.
 */
function resolveYear(parts: DateParts, reference: Date): number {
  if (parts.year) return parts.year;
  const y = reference.getUTCFullYear();
  let best = y; let bestDist = Infinity;
  for (const cand of [y - 1, y, y + 1]) {
    const t = Date.UTC(cand, parts.month - 1, parts.day);
    const dist = Math.abs(t - reference.getTime());
    if (dist < bestDist) { bestDist = dist; best = cand; }
  }
  return best;
}

function toInstant(
  parts: DateParts, reference: Date, timezone: string | undefined,
  time: { hour: number; minute: number } | null, endOfDay: boolean,
): string {
  const year = resolveYear(parts, reference);
  const hour = time ? time.hour : endOfDay ? 23 : 0;
  const minute = time ? time.minute : endOfDay ? 59 : 0;
  const second = time ? 0 : endOfDay ? 59 : 0;
  const utcMs = Date.UTC(year, parts.month - 1, parts.day, hour, minute, second)
    - offsetHours(timezone) * 3_600_000;
  return new Date(utcMs).toISOString();
}

function parseTimeNear(text: string): { hour: number; minute: number } | null {
  const m = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
    || text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (!m) return null;
  let hour = +m[1];
  const minute = m[2] ? +m[2] : 0;
  const meridiem = (m[3] || '').toLowerCase();
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function parseTimezoneNear(text: string): string | undefined {
  const iana = text.match(/\b(Australia\/[A-Za-z_]+|Pacific\/[A-Za-z_]+|Asia\/[A-Za-z_]+|Europe\/[A-Za-z_]+|America\/[A-Za-z_]+)\b/);
  if (iana) return iana[1];
  const abbr = text.match(/\b(AEDT|AEST|ACDT|ACST|AWST|NZDT|NZST|UTC|GMT|BST|CEST|CET|EST|EDT|CST|CDT|MST|MDT|PST|PDT|PKT|IST|SGT|HKT|JST)\b/);
  return abbr ? abbr[1].toUpperCase() : undefined;
}

const SALE_END_RE = /\b(?:sale|current period) ends?\b[^.!?\n]{0,90}/gi;
const SALE_START_RE = /\bsale (?:starts?|begins?)\b[^.!?\n]{0,60}/gi;

/**
 * Parse every sale record in a text: structured `Sale ends at:`
 * lines first (they carry year+offset), then human sentences.
 */
export function parseSaleRecords(
  text: string,
  opts: { referenceDate?: Date } = {},
): SaleRecord[] {
  const reference = opts.referenceDate || new Date();
  const records: SaleRecord[] = [];

  const structuredEnd = text.match(/Sale ends at:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:[+-]\d{2}:\d{2}|Z)?)/i);
  if (structuredEnd) {
    const ends = new Date(structuredEnd[1]);
    if (!Number.isNaN(ends.getTime())) {
      const structuredStart = text.match(/Sale starts at:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:[+-]\d{2}:\d{2}|Z)?)/i);
      const tz = text.match(/Sale timezone:\s*([A-Za-z_\/]+)/i)?.[1];
      const name = text.match(/\b(Christmas|Boxing Day|Black Friday|Cyber Monday|EOFY|Summer|Winter|Spring|Autumn|Fall|New Year|Easter|Mother'?s Day|Father'?s Day)\s+Sale\b/i)?.[0];
      const auto = parseSaleAutoExtend(text);
      records.push({
        name,
        autoExtend: auto.autoExtend,
        autoExtendUntil: auto.autoExtendUntil,
        startsAt: structuredStart && !Number.isNaN(new Date(structuredStart[1]).getTime())
          ? new Date(structuredStart[1]).toISOString() : undefined,
        endsAt: ends.toISOString(),
        timezone: tz,
        raw: structuredEnd[0],
        structured: true,
      });
      return records;
    }
  }

  // A stated start in the same text belongs to the sale record.
  let startsAt: string | undefined;
  for (const m of text.matchAll(SALE_START_RE)) {
    const parts = parseDateParts(m[0]);
    if (!parts) continue;
    const startClause = m[0].split(/\band\s+sale\s+ends?\b/i)[0];
    startsAt = toInstant(parts, reference, parseTimezoneNear(startClause) || parseTimezoneNear(text),
      parseTimeNear(startClause), false);
    break;
  }

  for (const m of text.matchAll(SALE_END_RE)) {
    const sentence = m[0].trim();
    const parts = parseDateParts(sentence);
    if (!parts || parts.day < 1 || parts.day > 31 || parts.month < 1 || parts.month > 12) continue;
    const timezone = parseTimezoneNear(sentence) || parseTimezoneNear(text.slice(m.index, m.index + 160));
    const endsAt = toInstant(parts, reference, timezone, parseTimeNear(sentence), true);
    const name = text.slice(Math.max(0, m.index - 60), m.index + sentence.length)
      .match(/\b(Christmas|Boxing Day|Black Friday|Cyber Monday|EOFY|Summer|Winter|Spring|Autumn|Fall|New Year|Easter|Mother'?s Day|Father'?s Day)\s+Sale\b/i)?.[0];
    if (records.some((r) => r.endsAt === endsAt)) continue;
    const auto = parseSaleAutoExtend(sentence);
    records.push({
      name, startsAt, endsAt, timezone, raw: sentence, structured: false,
      autoExtend: auto.autoExtend, autoExtendUntil: auto.autoExtendUntil,
    });
  }
  return records;
}

export function saleStatusAt(record: SaleRecord, now: Date): SaleStatus {
  // Answer-time check on the EFFECTIVE window: a published weekly
  // extension rolls the anchor, a fixed sale is unchanged.
  return effectiveSaleWindow(record, now).status;
}

/**
 * The record an answer should use: structured beats sentence-only,
 * then an active/upcoming sale beats an ended one, then latest end.
 * Returns null when the text holds no sale record at all.
 */
export function pickSaleRecord(
  text: string,
  now: Date = new Date(),
): { record: SaleRecord; status: SaleStatus } | null {
  const records = parseSaleRecords(text, { referenceDate: now });
  if (!records.length) return null;
  const rank = (r: SaleRecord) => {
    const status = saleStatusAt(r, now);
    return (r.structured ? 4 : 0) + (status === 'active' ? 2 : status === 'upcoming' ? 1 : 0);
  };
  const effectiveEnd = (r: SaleRecord) =>
    new Date(effectiveSaleWindow(r, now).effectiveEndsAt).getTime();
  const best = [...records].sort((a, b) =>
    rank(b) - rank(a) || effectiveEnd(b) - effectiveEnd(a))[0];
  return { record: best, status: saleStatusAt(best, now) };
}

function isoWithOffset(instantIso: string, timezone?: string): string {
  const offset = offsetHours(timezone);
  const local = new Date(new Date(instantIso).getTime() + offset * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  const oh = pad(Math.floor(abs));
  const om = pad(Math.round((abs % 1) * 60));
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`
    + `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`
    + `${sign}${oh}:${om}`;
}

/**
 * Typed sale record for the KB: the human sentence (brain precedence
 * keys on the `Sale policy:` label) PLUS structured fields, so the
 * end instant survives with its year and timezone instead of being
 * re-guessed from a sentence at answer time.
 */
export function formatSalePolicyRecord(sentence: string, reference: Date = new Date()): string {
  const clean = sentence.replace(/[.\\s]+$/, '').trim();
  const [record] = parseSaleRecords(clean, { referenceDate: reference });
  const lines = [`Sale policy: ${clean}.`];
  if (record) {
    if (record.startsAt) lines.push(`Sale starts at: ${isoWithOffset(record.startsAt, record.timezone)}`);
    lines.push(`Sale ends at: ${isoWithOffset(record.endsAt, record.timezone)}`);
    if (record.timezone) lines.push(`Sale timezone: ${record.timezone}`);
    lines.push(...formatSaleAutoExtendLines(record));
  }
  return lines.join('\n');
}

/**
 * Score key for a sale-end date (yyyymmdd-ish, year 0 when unstated)
 * — the identity the rescan purge compares superseded copies by.
 */
export function saleEndScores(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(SALE_END_RE)) {
    const parts = parseDateParts(m[0]);
    if (!parts) continue;
    out.push((parts.year || 0) * 10000 + parts.month * 100 + parts.day);
  }
  // Structured lines carry the same identity with a certain year.
  for (const m of text.matchAll(/Sale ends at:\s*(\d{4})-(\d{2})-(\d{2})/gi)) {
    out.push(+m[1] * 10000 + +m[2] * 100 + +m[3]);
  }
  return out;
}

// ─── Product price records: dedupe + conflicts (problems 16/18) ──

export interface ProductPriceRecord {
  /** Normalised product identity (lowercase, punctuation-folded). */
  productKey: string;
  productName: string;
  /** 'single', '2-pack', or the variant label when neither applies. */
  pack: string;
  currency: string;
  price: number;
  /** Where the record came from: 'shopify', 'whop', 'storefront', … */
  source: string;
  url?: string;
}

export interface PriceConflict {
  productKey: string;
  productName: string;
  pack: string;
  currency: string;
  prices: Array<{ price: number; source: string; url?: string }>;
}

export interface DedupedProductRow {
  productKey: string;
  productName: string;
  pack: string;
  currency: string;
  /** Null while sources disagree — never silently pick a winner. */
  price: number | null;
  conflict: boolean;
  sources: string[];
  prices: Array<{ price: number; source: string; url?: string }>;
}

export function normalizeProductKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/\b(the|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

function packOf(label: string): string {
  const m = label.match(/\b(\d+)[- ]?pack\b/i) || label.match(/\bpack of (\d+)\b/i);
  if (m) return `${m[1]}-pack`;
  if (/\btwin[- ]pack\b|\bdouble[- ]pack\b/i.test(label)) return '2-pack';
  if (/\bsingle\b|\bdefault\b/i.test(label) || !label.trim()) return 'single';
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'single';
}

// Tenant currency (dec30): capture symbol-form prices too. The old
// code-only capture parsed "Price: €59.95" / "£59.95" / "A$59.95" to
// nothing, so a non-AUD tenant's records were invisible to conflict
// detection and duplicate collapse. Bare numbers keep the legacy AUD
// default until callers thread the tenant currency field through.
const PRICE_LINE_RE = /Price:\s*(?:(A\$|US\$|NZ\$|CA\$|HK\$|€|£|₹|\$|[A-Z]{3})\s*)?(\d[\d.,]*)/i;
const PRICE_SYMBOL_TO_CODE: Record<string, string> = {
  'A$': 'AUD', 'US$': 'USD', 'NZ$': 'NZD', 'CA$': 'CAD', 'HK$': 'HKD',
  '€': 'EUR', '£': 'GBP', '₹': 'INR', '$': 'USD',
};
function priceRecordCurrency(token: string | undefined): string {
  if (!token) return 'AUD';
  return PRICE_SYMBOL_TO_CODE[token.toUpperCase()] || token.toUpperCase();
}
function priceRecordValue(raw: string): number {
  // European decimal comma ("€59,95") is 59.95, never 5995; a comma
  // followed by exactly two digits at the end with no dot is decimal,
  // other commas are thousands separators.
  const cleaned = /^\d+,\d{2}$/.test(raw)
    ? raw.replace(',', '.')
    : raw.replace(/,/g, '');
  return parseFloat(cleaned);
}

/**
 * Parse labelled `Product:` records (Shopify feed / JSON-LD / Whop
 * page shape) into one price record per variant pack. The headline
 * `Price:` line is the single/default form unless variants state
 * their own; a range headline is not a quotable price and is skipped
 * when variant prices exist.
 */
export function parseProductPriceRecords(text: string, source: string): ProductPriceRecord[] {
  const records: ProductPriceRecord[] = [];
  const blocks = text.split(/(?=^Product:\s)/im).filter((b) => /^Product:\s/i.test(b.trim()));
  for (const block of blocks) {
    const name = block.match(/^Product:\s*(.+)$/im)?.[1]?.trim();
    if (!name) continue;
    const url = block.match(/^URL:\s*(\S+)$/im)?.[1]?.trim();
    const productKey = normalizeProductKey(name);
    const variantRecords: ProductPriceRecord[] = [];
    for (const line of block.split('\n')) {
      const variant = line.match(/Variant:\s*([^|]+?)\s*(?:\||$)/i);
      if (!variant) continue;
      const price = line.match(PRICE_LINE_RE);
      if (!price) continue;
      const value = priceRecordValue(price[2]);
      if (!Number.isFinite(value) || value <= 0) continue;
      variantRecords.push({
        productKey, productName: name,
        // Variant label wins; a pack named in the product title
        // ("Vest 2-Pack", variant Default) is the pack identity.
        pack: packOf(variant[1]) !== 'single' ? packOf(variant[1])
          : /\b\d+[- ]?pack\b|\bpack of \d+\b|\b(?:twin|double)[- ]pack\b/i.test(name)
            ? packOf(name) : 'single',
        currency: priceRecordCurrency(price[1]),
        price: value, source, url,
      });
    }
    if (variantRecords.length) { records.push(...variantRecords); continue; }
    const headline = block.match(/^Price:\s*(?:(A\$|US\$|NZ\$|CA\$|HK\$|€|£|₹|\$|[A-Z]{3})\s*)?(\d[\d.,]*)\s*$/im);
    if (headline) {
      const value = priceRecordValue(headline[2]);
      if (Number.isFinite(value) && value > 0) {
        records.push({
          productKey, productName: name, pack: /\b\d+[- ]?pack\b|\bpack of \d+\b|\b(?:twin|double)[- ]pack\b/i.test(name) ? packOf(name) : 'single',
          currency: priceRecordCurrency(headline[1]),
          price: value, source, url,
        });
      }
    }
  }
  return records;
}

function groupKey(r: ProductPriceRecord): string {
  return `${r.productKey}|${r.pack}|${r.currency}`;
}

/** Same product+pack+currency at different prices = owner conflict. */
export function detectPriceConflicts(records: ProductPriceRecord[]): PriceConflict[] {
  const groups = new Map<string, ProductPriceRecord[]>();
  for (const r of records) {
    const key = groupKey(r);
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  const conflicts: PriceConflict[] = [];
  for (const group of groups.values()) {
    const distinct = [...new Map(group.map((r) => [r.price.toFixed(2), r])).values()];
    if (distinct.length < 2) continue;
    conflicts.push({
      productKey: group[0].productKey,
      productName: group[0].productName,
      pack: group[0].pack,
      currency: group[0].currency,
      prices: distinct.map((r) => ({ price: r.price, source: r.source, url: r.url })),
    });
  }
  return conflicts;
}

/**
 * One row per product+pack+currency (the caller scopes tenant).
 * Agreeing duplicates collapse; disagreeing sources produce ONE
 * conflicted row with price null — the owner resolves it, the agent
 * never quotes either figure as settled meanwhile.
 */
export function dedupeProductPriceRecords(records: ProductPriceRecord[]): DedupedProductRow[] {
  const groups = new Map<string, ProductPriceRecord[]>();
  for (const r of records) {
    const key = groupKey(r);
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  return [...groups.values()].map((group) => {
    const distinct = [...new Map(group.map((r) => [r.price.toFixed(2), r])).values()];
    const conflict = distinct.length > 1;
    return {
      productKey: group[0].productKey,
      productName: group[0].productName,
      pack: group[0].pack,
      currency: group[0].currency,
      price: conflict ? null : distinct[0].price,
      conflict,
      sources: [...new Set(group.map((r) => r.source))],
      prices: distinct.map((r) => ({ price: r.price, source: r.source, url: r.url })),
    };
  });
}

export function formatPriceConflictAlert(conflict: PriceConflict): string {
  const figures = conflict.prices
    .map((p) => `${p.source} ${conflict.currency} ${p.price.toFixed(2)}`).join(' vs ');
  return `Price conflict needs owner review: ${conflict.productName} (${conflict.pack}, `
    + `${conflict.currency}): ${figures}. No price is settled until the sources agree.`;
}

// ─── Scanner shrink guard (problem 20) ────────────────────────────

export interface ShrinkGuardVerdict {
  blocked: boolean;
  previous: number;
  current: number;
  kind: string;
  alert?: string;
}

/**
 * A crawl that suddenly sees less than half the records the last
 * scan saw is a broken deploy / bot wall until proven otherwise —
 * keep the old knowledge and alert the owner instead of syncing the
 * shrink. Small catalogues are exempt (one page removed from three
 * is ordinary), and the owner can force a legit shrink.
 */
export function evaluateShrinkGuard(input: {
  previous: number; current: number; kind: string;
}): ShrinkGuardVerdict {
  const { previous, current, kind } = input;
  const minPrevious = kind === 'products' ? 4 : 8;
  const blocked = previous >= minPrevious && current < previous / 2;
  return {
    blocked, previous, current, kind,
    alert: blocked
      ? `Scan kept the previous knowledge: ${kind} count shrank from ${previous} to ${current} `
        + '(more than half) in one crawl, which usually means a broken page or bot wall rather '
        + 'than a smaller site. Review the site, then re-run the scan with allowShrink to accept it.'
      : undefined,
  };
}

// ─── Rescan trigger token + last-synced (problem 19) ─────────────

/**
 * Constant-time rescan-token check. Disabled (always false) when no
 * token is configured or it is too short to be a secret — the
 * endpoint must never fall open because env was forgotten.
 */
export function verifyRescanToken(
  provided: string | undefined | null,
  expected: string | undefined | null,
): boolean {
  if (!provided || !expected || expected.length < 16) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** When this tenant's knowledge last actually synced (completed). */
export function lastSyncedAt(
  scans: Array<{ status: string; completedAt?: string }>,
): string | null {
  let latest: string | null = null;
  for (const scan of scans) {
    if (scan.status !== 'completed' || !scan.completedAt) continue;
    if (!latest || scan.completedAt > latest) latest = scan.completedAt;
  }
  return latest;
}

/**
 * Which sale-end scores a fresh crawl evidences as CURRENT.
 * A typed `Sale policy:` record (newest banner) wins over untyped
 * copies still sitting on stale pages — including when the sale
 * was shortened and the stale copy carries the later date. With
 * no typed record, the latest evidenced end wins (extension).
 * Empty = the crawl evidences no sale at all.
 */
export function saleKeepScores(texts: string[]): number[] {
  const typed: number[] = [];
  const all: number[] = [];
  for (const text of texts) {
    all.push(...saleEndScores(text));
    for (const line of text.split('\n')) {
      if (/^\s*Sale policy:/i.test(line) || /^\s*Sale ends at:/i.test(line)) {
        typed.push(...saleEndScores(line));
      }
    }
  }
  if (typed.length) return [...new Set(typed)];
  if (!all.length) return [];
  // Dec->Jan wrap: a Jan/Feb end beside Nov/Dec is next year's.
  const hasLate = all.some((x) => x % 10000 >= 1100);
  const adjusted = all.map((x) => (hasLate && x % 10000 < 300 && x < 10000 ? x + 10000 : x));
  return [all[adjusted.indexOf(Math.max(...adjusted))]];
}
