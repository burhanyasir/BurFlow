/**
 * Rolling sale windows (Burhan order 2026-12-30: "sale ko auto pa
 * extend kro ka har week extend ho jae").
 *
 * A tenant opts in by PUBLISHING the extension on their own site —
 * structured `Sale auto-extends: weekly` beside the structured
 * start/end/timezone record, or the human sentence the scanner
 * preserves ("... current period ends 7 Jan, extended week to
 * week ... 11:59pm AEDT"). Nothing here is tenant-specific: no
 * business, product or date is hardcoded, and a sale with no
 * published extension behaves exactly as before (fixed end,
 * answer-time active/upcoming/ended).
 *
 * Honesty rules baked into the mechanism:
 * - The quoted end is always labelled the CURRENT period's end and
 *   the weekly extension is disclosed in the same breath, so the
 *   date can never read as a final deadline the owner quietly
 *   moves. No countdown, no "hurry", no "prices go back up".
 * - An optional hard cap (`Sale auto-extends until:`) stops the
 *   roll; after the cap the sale is ended, full stop. Owners are
 *   steered to set one (or a review date) so a forgotten banner
 *   cannot keep a sale alive forever in the KB.
 * - A 520-extension (10-year) safety valve ends a record whose
 *   anchor is ancient and uncapped instead of rolling it forever.
 * - Rolling is calendar weeks in the sale's own timezone, so a
 *   23:59 AEDT end stays 23:59 local across the April DST change
 *   (AEST) instead of drifting an hour.
 *
 * Pure and tenant-agnostic; callers bind tenantId. Mirror of
 * saas-core/src/services/sale-auto-extend.ts (this package cannot
 * depend on saas-core) — keep the two copies in step.
 */

export type SaleAutoExtend = 'weekly';
export type SaleWindowStatus = 'active' | 'upcoming' | 'ended';

export interface SaleWindowInput {
  startsAt?: string;
  /** Anchor end: the first period's end instant (ISO). */
  endsAt: string;
  /** IANA name (Australia/Sydney) or published abbreviation (AEDT). */
  timezone?: string;
  autoExtend?: SaleAutoExtend | null;
  /** Hard cap instant (ISO): rolling never passes it. */
  autoExtendUntil?: string;
}

export interface EffectiveSaleWindow {
  status: SaleWindowStatus;
  anchorEndsAt: string;
  /** End of the period containing (or next after) `now`. */
  effectiveEndsAt: string;
  /** Start of that same period (anchor period: the sale start). */
  periodStartsAt?: string;
  extensionsApplied: number;
  autoExtend: SaleAutoExtend | null;
  /** True when the cap (or safety valve) bounded the roll. */
  capped: boolean;
}

const WEEK_MS = 7 * 24 * 3_600_000;
const MAX_EXTENSIONS = 520;

/** Abbreviations a banner publishes -> the IANA zone that owns DST. */
const ABBR_TO_IANA: Record<string, string> = {
  AEDT: 'Australia/Sydney', AEST: 'Australia/Sydney',
  ACDT: 'Australia/Adelaide', ACST: 'Australia/Adelaide',
  AWST: 'Australia/Perth',
  NZDT: 'Pacific/Auckland', NZST: 'Pacific/Auckland',
  PKT: 'Asia/Karachi', IST: 'Asia/Kolkata',
  SGT: 'Asia/Singapore', HKT: 'Asia/Hong_Kong', JST: 'Asia/Tokyo',
  UTC: 'UTC', GMT: 'UTC', BST: 'Europe/London',
  CET: 'Europe/Berlin', CEST: 'Europe/Berlin',
  EST: 'America/New_York', EDT: 'America/New_York',
  CST: 'America/Chicago', CDT: 'America/Chicago',
  MST: 'America/Denver', MDT: 'America/Denver',
  PST: 'America/Los_Angeles', PDT: 'America/Los_Angeles',
};

export function saleIanaTimezone(timezone?: string): string {
  if (!timezone) return 'UTC';
  const trimmed = timezone.trim();
  if (trimmed.includes('/')) return trimmed;
  return ABBR_TO_IANA[trimmed.toUpperCase()] || 'UTC';
}

interface WallParts {
  year: number; month: number; day: number;
  hour: number; minute: number; second: number;
}

function wallParts(instantMs: number, timeZone: string): WallParts {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  return {
    year: get('year'), month: get('month'), day: get('day'),
    hour: get('hour') % 24, minute: get('minute'), second: get('second'),
  };
}

/** UTC offset (ms) of `timeZone` at an instant, via Intl. */
function offsetMsAt(instantMs: number, timeZone: string): number {
  const w = wallParts(instantMs, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** Instant for a wall-clock time in `timeZone` (DST-aware, 2 passes). */
function instantForWall(w: WallParts, timeZone: string): number {
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  let instant = asUtc - offsetMsAt(asUtc, timeZone);
  instant = asUtc - offsetMsAt(instant, timeZone);
  return instant;
}

/**
 * Add whole calendar weeks preserving the local wall time, so
 * 23:59 AEDT rolls to 23:59 AEST after DST ends, not 22:59.
 */
export function addCalendarWeeks(instantMs: number, weeks: number, timezone?: string): number {
  if (!weeks) return instantMs;
  const timeZone = saleIanaTimezone(timezone);
  try {
    const w = wallParts(instantMs, timeZone);
    const shifted = new Date(Date.UTC(w.year, w.month - 1, w.day + weeks * 7));
    return instantForWall({
      year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(), hour: w.hour, minute: w.minute, second: w.second,
    }, timeZone) + (instantMs % 1000);
  } catch {
    return instantMs + weeks * WEEK_MS;
  }
}

const NEGATED_EXTENSION = /\b(not|never|no|won'?t|will not|isn'?t|does not|do not)\b[^.!?\n]{0,30}\b(extend|extension|renew)/i;
const HUMAN_WEEKLY = /\b(?:auto[- ]?extends?|extended|extends|renewed|renews|rolls? over|rolling)\b[^.!?\n]{0,40}?\b(?:week[- ]to[- ]week|weekly|every week|each week|every 7 days)\b|\bweek[- ]to[- ]week\b[^.!?\n]{0,30}?\b(?:sale|extension|extended)\b/i;

/**
 * Read the published extension from a sale record's text. The
 * structured line wins; a human phrase only counts inside a
 * sentence that is about the sale, and a negated phrase
 * ("will not be extended") never opts a tenant in. A one-off
 * "extended until 31 Jan" is not weekly and does not count.
 */
export function parseSaleAutoExtend(text: string): {
  autoExtend: SaleAutoExtend | null;
  autoExtendUntil?: string;
} {
  const structured = text.match(/Sale auto-extends:\s*(weekly|none|no|off)\b/i);
  const until = text.match(/Sale auto-extends until:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:[+-]\d{2}:?\d{2}|Z)?)/i);
  const autoExtendUntil = until && !Number.isNaN(new Date(until[1]).getTime())
    ? new Date(until[1]).toISOString() : undefined;
  if (structured) {
    return {
      autoExtend: structured[1].toLowerCase() === 'weekly' ? 'weekly' : null,
      autoExtendUntil,
    };
  }
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    if (!/\b(?:sale|current period ends?)\b/i.test(sentence)) continue;
    if (NEGATED_EXTENSION.test(sentence)) continue;
    if (HUMAN_WEEKLY.test(sentence)) return { autoExtend: 'weekly', autoExtendUntil };
  }
  return { autoExtend: null, autoExtendUntil };
}

/** Structured lines for the typed KB record (scanner/owner publish). */
export function formatSaleAutoExtendLines(input: {
  autoExtend?: SaleAutoExtend | null;
  autoExtendUntil?: string;
}): string[] {
  if (input.autoExtend !== 'weekly') return [];
  const lines = ['Sale auto-extends: weekly'];
  if (input.autoExtendUntil) lines.push(`Sale auto-extends until: ${input.autoExtendUntil}`);
  return lines;
}

/**
 * The window an answer must use at `now`: fixed sales are
 * unchanged; weekly sales roll the anchor forward in calendar
 * weeks until the period containing `now`, bounded by the cap.
 */
export function effectiveSaleWindow(
  input: SaleWindowInput,
  now: Date = new Date(),
): EffectiveSaleWindow {
  const anchorMs = new Date(input.endsAt).getTime();
  const startsMs = input.startsAt ? new Date(input.startsAt).getTime() : NaN;
  const autoExtend = input.autoExtend === 'weekly' ? 'weekly' : null;
  const base: EffectiveSaleWindow = {
    status: 'active',
    anchorEndsAt: new Date(anchorMs).toISOString(),
    effectiveEndsAt: new Date(anchorMs).toISOString(),
    periodStartsAt: Number.isNaN(startsMs) ? undefined : new Date(startsMs).toISOString(),
    extensionsApplied: 0,
    autoExtend,
    capped: false,
  };
  if (Number.isNaN(anchorMs)) return { ...base, status: 'ended' };
  if (!Number.isNaN(startsMs) && now.getTime() < startsMs) {
    return { ...base, status: 'upcoming' };
  }
  if (!autoExtend) {
    return { ...base, status: now.getTime() > anchorMs ? 'ended' : 'active' };
  }
  const capMs = input.autoExtendUntil
    ? new Date(input.autoExtendUntil).getTime() : NaN;
  // Whole weeks needed to reach `now`, then adjust for DST drift
  // (a calendar week is 167/169h across a transition, not 168h).
  let weeks = Math.max(0, Math.ceil((now.getTime() - anchorMs) / WEEK_MS));
  let effectiveMs = addCalendarWeeks(anchorMs, weeks, input.timezone);
  while (effectiveMs < now.getTime() && weeks < MAX_EXTENSIONS) {
    weeks += 1;
    effectiveMs = addCalendarWeeks(anchorMs, weeks, input.timezone);
  }
  while (weeks > 0 && addCalendarWeeks(anchorMs, weeks - 1, input.timezone) >= now.getTime()) {
    weeks -= 1;
    effectiveMs = addCalendarWeeks(anchorMs, weeks, input.timezone);
  }
  let capped = false;
  if (!Number.isNaN(capMs) && effectiveMs > capMs) {
    effectiveMs = capMs;
    capped = true;
  }
  if (weeks >= MAX_EXTENSIONS && effectiveMs < now.getTime()) capped = true;
  const periodStartMs = weeks > 0
    ? addCalendarWeeks(anchorMs, weeks - 1, input.timezone) + 1000
    : startsMs;
  return {
    status: now.getTime() > effectiveMs ? 'ended' : 'active',
    anchorEndsAt: base.anchorEndsAt,
    effectiveEndsAt: new Date(effectiveMs).toISOString(),
    periodStartsAt: Number.isNaN(periodStartMs)
      ? undefined : new Date(periodStartMs).toISOString(),
    extensionsApplied: weeks,
    autoExtend,
    capped,
  };
}

/** "7 Jan 2027" in the sale's timezone (never the server's). */
export function formatSaleDateText(instantIso: string, timezone?: string): string {
  const timeZone = saleIanaTimezone(timezone);
  try {
    const w = wallParts(new Date(instantIso).getTime(), timeZone);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${w.day} ${months[w.month - 1]} ${w.year}`;
  } catch {
    return instantIso.slice(0, 10);
  }
}

/** "11:59pm AEDT" in the sale's timezone, abbreviation included. */
export function formatSaleTimeText(instantIso: string, timezone?: string): string {
  const timeZone = saleIanaTimezone(timezone);
  try {
    const instant = new Date(instantIso);
    const w = wallParts(instant.getTime(), timeZone);
    const hour12 = w.hour % 12 === 0 ? 12 : w.hour % 12;
    const meridiem = w.hour < 12 ? 'am' : 'pm';
    const abbr = new Intl.DateTimeFormat('en-AU', {
      timeZone, timeZoneName: 'short',
    }).formatToParts(instant).find((p) => p.type === 'timeZoneName')?.value;
    return `${hour12}:${String(w.minute).padStart(2, '0')}${meridiem}${abbr ? ` ${abbr}` : ''}`;
  } catch {
    return '';
  }
}

/**
 * The honest sentence for a sale answer. A rolling sale discloses
 * the weekly extension beside the current period's end — the date
 * is never presented as a final deadline, and there is no
 * countdown or urgency wording in any branch.
 */
export function honestSaleWording(input: {
  name?: string;
  window: EffectiveSaleWindow;
  timezone?: string;
  language?: 'en' | 'roman-urdu';
}): string {
  const name = input.name || 'sale';
  const date = formatSaleDateText(input.window.effectiveEndsAt, input.timezone);
  const time = formatSaleTimeText(input.window.effectiveEndsAt, input.timezone);
  const when = time ? `${date}, ${time}` : date;
  const ru = input.language === 'roman-urdu';
  if (input.window.status === 'ended') {
    return ru
      ? `${name} ${when} ko khatam ho chuki hai, is waqt sale nahi chal rahi. Jo prices listed hain wohi current hain.`
      : `The ${name} ended on ${when}, so it is not running now. The prices listed on the product pages are the current ones.`;
  }
  if (input.window.status === 'upcoming') {
    return ru
      ? `${name} abhi shuru nahi hui; is ka pehla period ${when} tak listed hai.`
      : `The ${name} has not started yet; its first period is listed until ${when}.`;
  }
  if (input.window.autoExtend === 'weekly') {
    return ru
      ? `${name} is waqt chal rahi hai. Maujooda sale period ${when} tak hai, aur sale har haftay week to week extend hoti hai jab tak on rahe — ye tareekh maujooda period ka end hai, final deadline nahi. Sale prices product pages par listed hain.`
      : `The ${name} is on now. The current sale period runs until ${when}, and the sale is extended week to week while it remains on, so that date is the end of the current period, not a final deadline. Sale prices are listed on the product pages.`;
  }
  return ru
    ? `${name} is waqt chal rahi hai aur ${when} tak listed hai. Sale prices product pages par listed hain.`
    : `The ${name} is on now and is listed until ${when}. Sale prices are listed on the product pages.`;
}
