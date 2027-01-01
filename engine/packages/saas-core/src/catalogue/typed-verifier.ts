// Typed-plan claim-ledger verifier + failure seam — Phase 3
// slice B (2027-01-01).
//
// Spec: goals/burflow-customer-ready-upgrade/hidden_files/
// phase0-freeze-typed-spec-2027-01-01.md §3.5 (claim-ledger
// verifier) + §3.6 (unverified answer banned) + Phase 3 gate.
//
// The renderer (slice A, built in parallel) is NOT a dependency:
// this module takes rendered text segments + the executor's claim
// ledger as plain input. Every money / date / link / quantity /
// percent / duration claim extractable from the rendered text
// must resolve to a ledger claim with the exact value, currency
// and binding (same subrequest, same record when the segment
// names one, and inside the segment's declared claimIds when it
// declares them). Any unledgered or mismatched claim replaces
// the WHOLE reply with the deterministic handoff template —
// sentence-stripping repair is banned in the new path (§3.5).
// The incident record carries plan summary + ledger + offending
// claims for logging; visitor span text is excluded (no PII).
//
// runGuardedTypedTurn is the §3.6 seam: planner timeout /
// invalid JSON / invalid plan / executor or renderer throw all
// land on clarify/handoff (or the caller's deterministic
// fallback plan), never on legacy prose and never on
// "temporarily unavailable". Pure code, no I/O; logging the
// incident is the caller's job. Nothing imports this yet —
// shadow wiring is a later slice, flag defaults off.

import type { Claim, ExecutorOutput } from './typed-executor';
import type { PlanValidation, TypedPlan } from './typed-plan';

// ─── Input shapes (renderer-agnostic) ────────────────────────────

export interface RenderedSegment {
  /** Subrequest this segment answers ('basket' allowed when it
   *  declares the basket claim in claimIds). */
  subrequestId: string;
  text: string;
  /** Record the segment is about; when set, grounded claims must
   *  belong to this record (basket claims, recordId null, exempt). */
  recordId?: string | null;
  /** Claims the renderer says it printed. When present, extracted
   *  claims may ground ONLY against these — a swapped price from
   *  another product fails even though it exists in the ledger. */
  claimIds?: string[];
  /** CTA / card links rendered with the segment; each must also
   *  resolve to a ledger claim (executor must ledger buyUrls). */
  links?: string[];
}

export interface VerifyRenderedInput {
  segments: RenderedSegment[];
  ledger: Claim[];
  /** For the incident record + expected-segment derivation. */
  plan?: TypedPlan | null;
  /** Every subrequest that must have a segment (executor result
   *  ids incl. 'unresolved-N'). Defaults to plan subrequests +
   *  unresolved spans when a plan is given. */
  expectedSubrequestIds?: string[];
  locale?: string;
  businessName?: string | null;
  leadCaptureAllowed?: boolean;
  /** ISO instant for the incident record; defaults to now. */
  now?: string;
}

// ─── Output shapes ───────────────────────────────────────────────

export type OffendingKind =
  | 'money' | 'date' | 'link' | 'quantity' | 'percent' | 'duration'
  | 'missing-segment' | 'empty-segment' | 'unknown-claim-id'
  | 'claim-binding' | 'ledger-inconsistent' | 'banned-output'
  | 'malformed-input';

export interface OffendingClaim {
  kind: OffendingKind;
  segmentSubrequestId: string | null;
  /** The exact rendered text that failed to ground. */
  text: string;
  reason: string;
  cents?: number;
  currency?: string | null;
  value?: string | number;
}

export interface VerifierIncident {
  kind: 'typed-verifier-incident';
  version: 1;
  at: string;
  stage: 'verify' | 'planner' | 'validate' | 'execute' | 'render';
  /** Machine reason codes, e.g. 'money:unledgered'. */
  reasons: string[];
  offending: OffendingClaim[];
  /** Plan summary WITHOUT visitor span text (no PII). */
  plan: {
    language: string;
    subrequests: Array<{
      id: string; intent: string; candidateIds: string[];
      quantity: number | null;
    }>;
    unresolvedSpanCount: number;
  } | null;
  ledger: Claim[];
  expectedSubrequestIds: string[];
  segmentSubrequestIds: string[];
  /** Error class name only — messages may carry visitor text. */
  errorName?: string;
}

export type VerifyResult =
  | {
      status: 'verified';
      text: string;
      matchedClaimIds: string[];
      incident: null;
    }
  | {
      status: 'handoff';
      text: string;
      matchedClaimIds: [];
      incident: VerifierIncident;
    };

// ─── Handoff template (§3.6: clarify/handoff are the only
// failure outputs; no invented fact, no banned phrases) ─────────

export function handoffText(opts: {
  locale?: string;
  businessName?: string | null;
  leadCaptureAllowed?: boolean;
} = {}): string {
  const team = opts.businessName?.trim()
    ? `the ${opts.businessName.trim()} team` : 'the team';
  if (opts.locale === 'roman-urdu') {
    const base = 'Is par main andaza nahi lagana chahta — aap ka '
      + 'sawal team ko bhej diya hai taake woh sahi tafseel confirm '
      + 'kar saken.';
    return opts.leadCaptureAllowed
      ? `${base} Agar aap apna naam aur rabta number chhor dein to `
        + 'woh seedha aap se rabta kar lenge.'
      : base;
  }
  const base = `I don't want to guess on that one — I've passed `
    + `your question to ${team} so they can confirm the exact `
    + 'details for you.';
  return opts.leadCaptureAllowed
    ? `${base} If you leave your name and contact details, they `
      + 'can get back to you directly.'
    : base;
}

const BANNED_OUTPUT_RE = new RegExp(
  'temporarily unavailable|service unavailable|something went '
  + 'wrong|try again later|system error|internal error', 'i');

// ─── Claim extraction ────────────────────────────────────────────

const SYMBOL_TO_CURRENCY: Record<string, string> = {
  'A$': 'AUD', 'US$': 'USD', 'NZ$': 'NZD', 'CA$': 'CAD',
  'HK$': 'HKD', 'S$': 'SGD', '€': 'EUR', '£': 'GBP',
  '₹': 'INR', '¥': 'JPY', '₽': 'RUB', '₩': 'KRW',
};
// Bare '$' claims no specific dollar currency; it grounds only
// against a dollar-family ledger claim of exact cents (the
// renderer is expected to print A$/US$ via formatCatalogueCents,
// so this leniency never has to carry a real reply).
const DOLLAR_FAMILY = new Set(['AUD', 'USD', 'NZD', 'CAD', 'HKD', 'SGD']);

interface Extracted {
  kind: 'money' | 'date' | 'link' | 'quantity' | 'percent' | 'duration';
  text: string;
  cents?: number;
  /** null = amount printed with no currency at all. */
  currency?: string | null;
  value?: string | number;
  span: [number, number];
}

function amountToCents(raw: string): number | null {
  const clean = raw.replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d+))?$/.exec(clean);
  if (!m) return null;
  if (m[2] !== undefined && m[2].length > 2) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0);
}

const AMOUNT = String.raw`\d[\d,]*(?:\.\d+)?`;
const MONEY_RE = new RegExp(
  String.raw`(?:(A\$|US\$|NZ\$|CA\$|HK\$|S\$|\$|€|£|₹|¥|₽|₩)\s*(${AMOUNT}))`
  + String.raw`|(?:\b(AUD|USD|NZD|EUR|GBP|PKR|INR|AED|CAD|CHF|JPY|CNY|SAR|QAR|SGD|HKD|ZAR|MYR|THB|IDR|PHP|BDT|LKR|NPR|Rs\.?)\s*(${AMOUNT}))`
  + String.raw`|(?:\b(${AMOUNT})\s*(AUD|USD|NZD|EUR|GBP|PKR|INR|AED|CAD|CHF|JPY|CNY|SAR|QAR|SGD|HKD|ZAR|MYR|THB|IDR|PHP|BDT|LKR|NPR|dollars?|rupees?|euros?|pounds?|dirhams?)\b)`,
  'gi');
const WORD_TO_CURRENCY: Record<string, string> = {
  dollar: 'USD', dollars: 'USD', rupee: 'PKR', rupees: 'PKR',
  euro: 'EUR', euros: 'EUR', pound: 'GBP', pounds: 'GBP',
  dirham: 'AED', dirhams: 'AED', rs: 'PKR', 'rs.': 'PKR',
};
// A bare two-decimal number is a money-shaped claim in a rendered
// reply (templates print no other bare decimals); it must ground
// by exact cents against a bound ledger claim.
const BARE_DECIMAL_RE = /\b\d[\d,]*\.\d{2}\b/g;

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3,
  april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7,
  august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10,
  oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};
const MONTH_NAME = Object.keys(MONTHS).join('|');
const DATE_RES: Array<{ re: RegExp; parse: (m: RegExpExecArray) => string }> = [
  {
    re: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    parse: (m) => `${m[1]}-${m[2]}-${m[3]}`,
  },
  {
    re: new RegExp(
      String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH_NAME})\.?\s+(\d{4})\b`, 'gi'),
    parse: (m) => isoDate(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1])),
  },
  {
    re: new RegExp(
      String.raw`\b(${MONTH_NAME})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b`, 'gi'),
    parse: (m) => isoDate(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2])),
  },
  {
    // dd/mm/yyyy or mm/dd/yyyy — ambiguous, so the claim grounds
    // only if EITHER reading is a bound ledger date (checked by
    // emitting both candidates joined with '|').
    re: /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g,
    parse: (m) => [
      isoDate(Number(m[3]), Number(m[2]), Number(m[1])),
      isoDate(Number(m[3]), Number(m[1]), Number(m[2])),
    ].join('|'),
  },
];
function isoDate(y: number, mo: number, d: number): string {
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.]+\b/g;
const PERCENT_RE = /\b(\d+(?:\.\d+)?)\s*%/g;
const DURATION_RE = new RegExp(
  String.raw`\b(\d+)\s*(?:[-–—]\s*(\d+)\s*)?(business days?|days?|weeks?|hours?|minutes?|months?|years?)\b`
  + String.raw`|\b(\d+)[- ](day|week|hour|month|year)s?\b`, 'gi');
const QUANTITY_RES = [
  /\b(\d+)\s*[×x]\s*(?=[A-Za-z$€£₹¥])/g,
  /[×x]\s*(\d+)\b/g,
  /\b(?:qty|quantity)\.?\s*:?\s*(\d+)\b/gi,
  /\b(\d+)\s+(?:items?|units?|pieces?|pcs)\b/gi,
  /\bpack of\s+(\d+)\b/gi,
];
// Relative-deadline words are date claims: they ground only when
// the segment's ledger pool holds a date claim at all.
const RELATIVE_DATE_RE = /\b(tonight|tomorrow)\b/gi;

function overlaps(span: [number, number], taken: Array<[number, number]>): boolean {
  return taken.some(([a, b]) => span[0] < b && a < span[1]);
}

function extractClaims(text: string): Extracted[] {
  const out: Extracted[] = [];
  const taken: Array<[number, number]> = [];
  const push = (e: Extracted) => { out.push(e); taken.push(e.span); };

  for (const m of text.matchAll(MONEY_RE)) {
    const symbol = m[1]; const codePrefix = m[3]; const codeSuffix = m[6];
    const amount = m[2] ?? m[4] ?? m[5];
    let currency: string | null = null;
    if (symbol) currency = SYMBOL_TO_CURRENCY[symbol] ?? '$';
    else if (codePrefix) {
      currency = WORD_TO_CURRENCY[codePrefix.toLowerCase()]
        ?? codePrefix.toUpperCase();
    } else if (codeSuffix) {
      currency = WORD_TO_CURRENCY[codeSuffix.toLowerCase()]
        ?? codeSuffix.toUpperCase();
    }
    push({
      kind: 'money', text: m[0], cents: amountToCents(amount) ?? -1,
      currency, span: [m.index, m.index + m[0].length],
    });
  }
  for (const { re, parse } of DATE_RES) {
    for (const m of text.matchAll(re)) {
      const span: [number, number] = [m.index, m.index + m[0].length];
      if (overlaps(span, taken)) continue;
      push({ kind: 'date', text: m[0], value: parse(m), span });
    }
  }
  for (const re of [LINK_RE, EMAIL_RE]) {
    for (const m of text.matchAll(re)) {
      const span: [number, number] = [m.index, m.index + m[0].length];
      if (overlaps(span, taken)) continue;
      push({
        kind: 'link', text: m[0].replace(/[.,;:]$/, ''),
        value: m[0].replace(/[.,;:]$/, ''), span,
      });
    }
  }
  for (const m of text.matchAll(BARE_DECIMAL_RE)) {
    const span: [number, number] = [m.index, m.index + m[0].length];
    if (overlaps(span, taken)) continue;
    push({
      kind: 'money', text: m[0], cents: amountToCents(m[0]) ?? -1,
      currency: null, span,
    });
  }
  for (const m of text.matchAll(PERCENT_RE)) {
    const span: [number, number] = [m.index, m.index + m[0].length];
    if (overlaps(span, taken)) continue;
    push({ kind: 'percent', text: m[0], value: Number(m[1]), span });
  }
  for (const m of text.matchAll(DURATION_RE)) {
    const span: [number, number] = [m.index, m.index + m[0].length];
    if (overlaps(span, taken)) continue;
    // Range "7-17 days": both ends are claims.
    push({ kind: 'duration', text: m[0], value: Number(m[1] ?? m[4]), span });
    if (m[2]) {
      out.push({ kind: 'duration', text: m[0], value: Number(m[2]), span });
    }
  }
  for (const re of QUANTITY_RES) {
    for (const m of text.matchAll(re)) {
      const span: [number, number] = [m.index, m.index + m[0].length];
      if (overlaps(span, taken)) continue;
      push({ kind: 'quantity', text: m[0], value: Number(m[1]), span });
    }
  }
  for (const m of text.matchAll(RELATIVE_DATE_RE)) {
    const span: [number, number] = [m.index, m.index + m[0].length];
    if (overlaps(span, taken)) continue;
    push({ kind: 'date', text: m[0], value: `relative:${m[1].toLowerCase()}`, span });
  }
  return out;
}

// ─── Grounding ───────────────────────────────────────────────────

function claimBoundTo(claim: Claim, subrequestId: string): boolean {
  return claim.subrequestId === subrequestId
    || (claim.subrequestIds?.includes(subrequestId) ?? false);
}

function moneyGrounds(e: Extracted, pool: Claim[]): Claim | null {
  for (const claim of pool) {
    const candidates: Array<{ cents: number; currency: string }> = [];
    if (typeof claim.priceCents === 'number' && claim.currency) {
      candidates.push({ cents: claim.priceCents, currency: claim.currency });
    }
    for (const op of claim.operands ?? []) {
      candidates.push({ cents: op.priceCentsEach, currency: op.currency });
      candidates.push({
        cents: op.count * op.priceCentsEach, currency: op.currency,
      });
    }
    for (const c of candidates) {
      if (c.cents !== e.cents) continue;
      if (e.currency === null) return claim; // bare decimal: cents only
      if (e.currency === '$') {
        if (DOLLAR_FAMILY.has(c.currency)) return claim;
      } else if (e.currency === c.currency) return claim;
    }
  }
  return null;
}

// Field-aware: a quantity claim must not ground a percent, a
// price must not ground a duration, etc. — value equality alone
// is not binding.
const NUMERIC_FIELD_RE: Record<string, RegExp> = {
  quantity: /quantity|units|seats|count|pack/i,
  duration: /years?|months?|minutes?|days?|weeks?|hours?|trial|window|duration|dispatch|delivery|return|exchange/i,
  percent: /percent|discount/i,
};

function numericGrounds(
  kind: 'quantity' | 'duration' | 'percent',
  value: number, pool: Claim[],
): Claim | null {
  for (const claim of pool) {
    if (!NUMERIC_FIELD_RE[kind].test(claim.field)) {
      // Operand counts still ground quantity (equation "3 × …").
      if (kind === 'quantity'
        && (claim.operands ?? []).some((op) => op.count === value)) {
        return claim;
      }
      continue;
    }
    if (typeof claim.value === 'number' && claim.value === value
      && typeof claim.priceCents !== 'number') return claim;
    // Array slots ledger as JSON strings (dispatchDays "[1,3]").
    if (typeof claim.value === 'string' && claim.value.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(claim.value);
        if (Array.isArray(parsed) && parsed.includes(value)) return claim;
      } catch { /* not a numeric slot */ }
    }
    for (const op of claim.operands ?? []) {
      if (op.count === value) return claim;
    }
  }
  return null;
}

function dateGrounds(e: Extracted, pool: Claim[]): Claim | null {
  const wanted = String(e.value).split('|');
  for (const claim of pool) {
    if (typeof claim.value !== 'string') continue;
    const datePart = claim.value.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) continue;
    if (String(e.value).startsWith('relative:')) return claim;
    if (wanted.includes(datePart)) return claim;
    // Timezone rendering (Phase 3 integrate): the renderer prints
    // a ledger instant in the record's timezone, so the printed
    // calendar date can sit one day either side of the UTC date
    // part (31 Jan 13:00 UTC = 1 Feb in Australia/Sydney). Accept
    // a rendered date whose UTC midnight is within 36h of the
    // ledger instant; a deadline with no date claim at all, or
    // one further off, still fails.
    const instant = Date.parse(claim.value);
    if (Number.isNaN(instant)) continue;
    for (const date of wanted) {
      const rendered = Date.parse(`${date}T00:00:00.000Z`);
      if (!Number.isNaN(rendered)
        && Math.abs(instant - rendered) <= 36 * 60 * 60 * 1000) {
        return claim;
      }
    }
  }
  return null;
}

function linkGrounds(url: string, pool: Claim[]): Claim | null {
  const norm = (u: string) => u.replace(/\/$/, '').toLowerCase();
  for (const claim of pool) {
    if (typeof claim.value === 'string'
      && norm(claim.value) === norm(url)) return claim;
  }
  return null;
}

// ─── Verifier ────────────────────────────────────────────────────

function planSummary(plan: TypedPlan | null | undefined) {
  if (!plan || !Array.isArray(plan.subrequests)) return null;
  return {
    language: String(plan.language ?? ''),
    subrequests: plan.subrequests.map((s) => ({
      id: String(s.id), intent: String(s.intent),
      candidateIds: [...(s.candidateIds ?? [])],
      quantity: s.quantity ?? null,
    })),
    unresolvedSpanCount: plan.unresolvedSpans?.length ?? 0,
  };
}

function expectedIds(input: VerifyRenderedInput): string[] {
  if (input.expectedSubrequestIds) return [...input.expectedSubrequestIds];
  if (!input.plan) return [];
  return [
    ...input.plan.subrequests.map((s) => s.id),
    ...(input.plan.unresolvedSpans ?? []).map((_, i) => `unresolved-${i + 1}`),
  ];
}

export function verifyRenderedReply(
  input: VerifyRenderedInput,
): VerifyResult {
  const at = input?.now ?? new Date().toISOString();
  const offending: OffendingClaim[] = [];
  const matched = new Set<string>();
  let segments: RenderedSegment[] = [];
  let ledger: Claim[] = [];
  let expected: string[] = [];
  try {
    segments = Array.isArray(input?.segments) ? input.segments : [];
    ledger = Array.isArray(input?.ledger) ? input.ledger : [];
    expected = expectedIds(input);
    if (!Array.isArray(input?.segments) || !Array.isArray(input?.ledger)) {
      offending.push({
        kind: 'malformed-input', segmentSubrequestId: null,
        text: '', reason: 'segments-or-ledger-not-array',
      });
    }

    // Ledger internal consistency: duplicate ids, and derived
    // totals whose operands do not sum to the claimed total
    // (tampered-ledger fault) never ground anything.
    const byId = new Map<string, Claim>();
    for (const claim of ledger) {
      if (!claim || typeof claim.claimId !== 'string') {
        offending.push({
          kind: 'ledger-inconsistent', segmentSubrequestId: null,
          text: '', reason: 'claim-without-id',
        });
        continue;
      }
      if (byId.has(claim.claimId)) {
        offending.push({
          kind: 'ledger-inconsistent',
          segmentSubrequestId: claim.subrequestId ?? null,
          text: claim.claimId, reason: 'duplicate-claim-id',
        });
      }
      byId.set(claim.claimId, claim);
      if (claim.operands?.length && typeof claim.priceCents === 'number') {
        const sum = claim.operands.reduce(
          (acc, op) => acc + op.count * op.priceCentsEach, 0);
        const currencies = new Set(claim.operands.map((op) => op.currency));
        if (sum !== claim.priceCents
          || (claim.currency && !currencies.has(claim.currency))
          || currencies.size > 1) {
          offending.push({
            kind: 'ledger-inconsistent',
            segmentSubrequestId: claim.subrequestId ?? null,
            text: claim.claimId,
            reason: `operands-sum-${sum}-neq-total-${claim.priceCents}`,
            cents: claim.priceCents, currency: claim.currency ?? null,
          });
        }
      }
    }

    // Dropped subrequest: every expected id needs a segment.
    const present = new Set(segments.map((s) => s?.subrequestId));
    for (const id of expected) {
      if (!present.has(id)) {
        offending.push({
          kind: 'missing-segment', segmentSubrequestId: id,
          text: '', reason: 'subrequest-segment-dropped',
        });
      }
    }
    if (!segments.length && !offending.length) {
      offending.push({
        kind: 'missing-segment', segmentSubrequestId: null,
        text: '', reason: 'no-segments-rendered',
      });
    }

    for (const segment of segments) {
      const segId = typeof segment?.subrequestId === 'string'
        ? segment.subrequestId : null;
      const text = typeof segment?.text === 'string' ? segment.text : '';
      if (!segId || !text.trim()) {
        offending.push({
          kind: 'empty-segment', segmentSubrequestId: segId,
          text: '', reason: 'segment-empty-or-unlabelled',
        });
        continue;
      }
      if (BANNED_OUTPUT_RE.test(text)) {
        offending.push({
          kind: 'banned-output', segmentSubrequestId: segId,
          text: text.match(BANNED_OUTPUT_RE)?.[0] ?? '',
          reason: 'banned-failure-phrase-in-new-path',
        });
      }

      // Binding pool for this segment.
      let pool: Claim[];
      if (segment.claimIds) {
        pool = [];
        for (const claimId of segment.claimIds) {
          const claim = byId.get(claimId);
          if (!claim) {
            offending.push({
              kind: 'unknown-claim-id', segmentSubrequestId: segId,
              text: claimId, reason: 'declared-claim-not-in-ledger',
            });
            continue;
          }
          // A basket segment may declare the basket claim (bound
          // to the line subrequests); any other segment declaring
          // another subrequest's claim is a binding violation.
          if (!claimBoundTo(claim, segId) && segId !== 'basket') {
            offending.push({
              kind: 'claim-binding', segmentSubrequestId: segId,
              text: claimId,
              reason: `claim-belongs-to-${claim.subrequestId}`,
            });
            continue;
          }
          pool.push(claim);
        }
      } else {
        pool = ledger.filter((c) => c && claimBoundTo(c, segId));
      }
      if (segment.recordId) {
        pool = pool.filter(
          (c) => c.recordId === segment.recordId || c.recordId === null);
      }

      for (const e of extractClaims(text)) {
        const claim = e.kind === 'money' ? moneyGrounds(e, pool)
          : e.kind === 'date' ? dateGrounds(e, pool)
            : e.kind === 'link' ? linkGrounds(String(e.value), pool)
              : numericGrounds(e.kind, Number(e.value), pool);
        if (claim) matched.add(claim.claimId);
        else {
          offending.push({
            kind: e.kind, segmentSubrequestId: segId, text: e.text,
            reason: `${e.kind}-not-in-ledger-for-segment`,
            ...(e.kind === 'money'
              ? { cents: e.cents, currency: e.currency ?? null } : {}),
            ...(e.value !== undefined ? { value: e.value } : {}),
          });
        }
      }
      for (const link of segment.links ?? []) {
        const claim = typeof link === 'string'
          ? linkGrounds(link, pool) : null;
        if (claim) matched.add(claim.claimId);
        else {
          offending.push({
            kind: 'link', segmentSubrequestId: segId,
            text: String(link), reason: 'cta-link-not-in-ledger',
            value: String(link),
          });
        }
      }
    }
  } catch (err) {
    offending.push({
      kind: 'malformed-input', segmentSubrequestId: null, text: '',
      reason: `verifier-exception-${err instanceof Error ? err.name : 'unknown'}`,
    });
  }

  if (!offending.length) {
    return {
      status: 'verified',
      text: segments.map((s) => s.text.trim()).join('\n'),
      matchedClaimIds: [...matched],
      incident: null,
    };
  }
  return {
    status: 'handoff',
    text: handoffText(input ?? {}),
    matchedClaimIds: [],
    incident: {
      kind: 'typed-verifier-incident', version: 1, at,
      stage: 'verify',
      reasons: [...new Set(offending.map((o) => `${o.kind}:${o.reason}`))],
      offending,
      plan: planSummary(input?.plan),
      ledger,
      expectedSubrequestIds: expected,
      segmentSubrequestIds: segments.map((s) => s?.subrequestId ?? ''),
    },
  };
}

// ─── §3.6 failure seam ───────────────────────────────────────────

export interface GuardedTurnDeps {
  /** Raw planner output: object, or JSON string to parse. */
  planner: () => Promise<unknown> | unknown;
  validate: (raw: unknown) => PlanValidation;
  execute: (plan: TypedPlan) => Promise<ExecutorOutput> | ExecutorOutput;
  render: (
    execution: ExecutorOutput, plan: TypedPlan,
  ) => Promise<RenderedSegment[]> | RenderedSegment[];
  /** Deterministic code-only fallback plan (§3.6) used when the
   *  planner times out / emits invalid JSON / invalid plan.
   *  Return null when code cannot bind confidently. */
  fallbackPlan?: () => Promise<TypedPlan | null> | TypedPlan | null;
  plannerTimeoutMs?: number;
  locale?: string;
  businessName?: string | null;
  leadCaptureAllowed?: boolean;
  now?: string;
}

export interface GuardedTurnResult {
  status: 'verified' | 'handoff';
  text: string;
  /** True when the deterministic fallback plan answered. */
  usedFallbackPlan: boolean;
  validationStatus: PlanValidation['status'] | null;
  incident: VerifierIncident | null;
}

function seamIncident(
  deps: GuardedTurnDeps,
  stage: VerifierIncident['stage'],
  reason: string,
  plan: TypedPlan | null,
  err?: unknown,
): VerifierIncident {
  return {
    kind: 'typed-verifier-incident', version: 1,
    at: deps.now ?? new Date().toISOString(),
    stage, reasons: [reason], offending: [],
    plan: planSummary(plan), ledger: [],
    expectedSubrequestIds: [], segmentSubrequestIds: [],
    ...(err !== undefined
      ? { errorName: err instanceof Error ? err.name : typeof err }
      : {}),
  };
}

async function withTimeout<T>(
  fn: () => Promise<T> | T, timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error('planner-timeout');
          err.name = 'PlannerTimeoutError';
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * One typed turn, fail-closed at every stage. Unknown candidate
 * IDs are NOT a whole-reply failure: the validator moves them to
 * unresolved spans and the executor renders handoff segments for
 * them (§3.3 rule 2) — the rest of the reply still verifies.
 */
export async function runGuardedTypedTurn(
  deps: GuardedTurnDeps,
): Promise<GuardedTurnResult> {
  const handoff = (
    incident: VerifierIncident,
    validationStatus: GuardedTurnResult['validationStatus'] = null,
  ): GuardedTurnResult => ({
    status: 'handoff', text: handoffText(deps),
    usedFallbackPlan: false, validationStatus, incident,
  });

  let plan: TypedPlan | null = null;
  let usedFallbackPlan = false;
  let validationStatus: GuardedTurnResult['validationStatus'] = null;
  let plannerIncident: VerifierIncident | null = null;

  try {
    const raw0 = await withTimeout(
      deps.planner, deps.plannerTimeoutMs ?? 10_000);
    const raw = typeof raw0 === 'string' ? JSON.parse(raw0) : raw0;
    const validation = deps.validate(raw);
    validationStatus = validation.status;
    if (validation.status === 'invalid') {
      plannerIncident = seamIncident(deps, 'validate',
        `plan-invalid:${validation.errors.join(',')}`, null);
    } else {
      plan = validation.plan;
    }
  } catch (err) {
    plannerIncident = seamIncident(deps, 'planner',
      err instanceof Error && err.name === 'PlannerTimeoutError'
        ? 'planner-timeout'
        : err instanceof SyntaxError
          ? 'planner-invalid-json' : 'planner-error',
      null, err);
  }

  if (!plan) {
    // §3.6: deterministic fallback plan, else handoff. Legacy
    // prose is never invoked from here.
    try {
      plan = deps.fallbackPlan ? await deps.fallbackPlan() : null;
    } catch (err) {
      return handoff(seamIncident(
        deps, 'planner', 'fallback-plan-error', null, err),
      validationStatus);
    }
    if (!plan) {
      return handoff(plannerIncident
        ?? seamIncident(deps, 'planner', 'no-plan', null),
      validationStatus);
    }
    usedFallbackPlan = true;
  }

  let execution: ExecutorOutput;
  try {
    execution = await deps.execute(plan);
    if (!execution || !Array.isArray(execution.results)
      || !Array.isArray(execution.ledger)) {
      throw new TypeError('executor-output-malformed');
    }
  } catch (err) {
    return handoff(seamIncident(deps, 'execute', 'executor-throw',
      plan, err), validationStatus);
  }

  let segments: RenderedSegment[];
  try {
    segments = await deps.render(execution, plan);
    if (!Array.isArray(segments)) {
      throw new TypeError('renderer-output-malformed');
    }
  } catch (err) {
    return handoff(seamIncident(deps, 'render', 'renderer-throw',
      plan, err), validationStatus);
  }

  const verified = verifyRenderedReply({
    segments,
    ledger: execution.ledger,
    plan,
    expectedSubrequestIds: execution.results.map((r) => r.subrequestId),
    locale: deps.locale,
    businessName: deps.businessName,
    leadCaptureAllowed: deps.leadCaptureAllowed,
    now: deps.now,
  });
  if (verified.status === 'handoff') {
    return {
      status: 'handoff', text: verified.text, usedFallbackPlan,
      validationStatus, incident: verified.incident,
    };
  }
  return {
    status: 'verified', text: verified.text, usedFallbackPlan,
    validationStatus, incident: plannerIncident,
  };
}
