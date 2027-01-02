/**
 * Competitor-parity commerce/booking features (slice E, 2026-12-30):
 *
 *  - Gorgias-style order actions behind chat: order-status lookup and
 *    cancel/refund *requests*. Status is disclosed only for an order
 *    the store feed linked to this session/lead (the feed stores no
 *    customer PII, so an order id alone cannot be verified — an
 *    unverified ask becomes an owner-visible request, never a leak of
 *    another customer's status/amount). A cancel is never claimed
 *    done here: there is no store API behind chat, so it is recorded
 *    as a request for the team to action and confirm.
 *  - Rep-style product recommendations: ranked ONLY from the tenant's
 *    typed catalogue rows (active, unexpired, non-conflict). No
 *    invented products, prices, benefits or "best seller" claims; the
 *    reason shown is the visitor's own words matched in the title.
 *  - Octane-style quiz / zero-party capture: a short per-vertical
 *    quiz (store: goal/budget/preference; booking: need/timing/
 *    preference; SaaS: goal/team-size/preference). Answers are stored
 *    verbatim as the zero-party profile on the lead — only what the
 *    visitor said, skippable, never inferred traits.
 *  - Drift-style meeting routing: a completed booking/demo request is
 *    assigned round-robin across eligible team members (owner/admin/
 *    support_agent, never viewers), least-loaded first, persisted on
 *    the booking + lead CRM so the owner sees who owns it. A lead that
 *    already has a CRM assignee keeps that owner.
 *
 * Per-vertical separation is enforced by the caller (chat route):
 * order actions + product recommendations are store signals, meeting
 * routing is a booking/SaaS signal, and the quiz asks different
 * questions per kind. Nothing here crosses those lines.
 */
import { createHash, randomUUID } from 'crypto';
import {
  formatCatalogueCents,
  type CatalogueRow,
} from '@conversation-engine/saas-core';
import type { BusinessKind } from './order-feed';

export interface FeatureDb {
  dialect?: string;
  prepare(sql: string): {
    get(...params: unknown[]): any;
    all(...params: unknown[]): any[];
    run(...params: unknown[]): unknown;
  };
}

// ─── Gorgias: order status / cancel-request ─────────────────────

export type OrderAction = 'status' | 'cancel_request' | 'refund_request';

export interface OrderActionIntent {
  action: OrderAction;
  orderId?: string;
  /** Email/phone the visitor volunteered for verification. */
  contact?: string;
}

const ORDER_ID_RE =
  /(?:order\s*(?:id|number|no\.?|#)?\s*[:#]?\s*|#\s*)([A-Za-z]{0,4}-?\d{3,}[A-Za-z0-9-]*)/i;

export function extractOrderId(text: string): string | undefined {
  const m = ORDER_ID_RE.exec(text || '');
  if (!m) return undefined;
  const id = m[1].replace(/-+$/, '').trim();
  return id.length >= 3 && id.length <= 64 ? id : undefined;
}

export function extractContact(text: string): string | undefined {
  const email = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/.exec(text || '');
  if (email) return email[0].toLowerCase();
  const phone = /\+?\d[\d\s().-]{6,}\d/.exec(text || '');
  if (phone && phone[0].replace(/\D/g, '').length >= 7) return phone[0].trim();
  return undefined;
}

/**
 * Explicit order-action intent only. Buying intent ("order now",
 * "how do I order", "place an order") and price/shipping FAQs are
 * NOT order actions and stay with the normal pipeline.
 */
export function detectOrderAction(text: string): OrderActionIntent | null {
  const t = ` ${(text || '').toLowerCase()} `;
  const orderId = extractOrderId(text);
  const contact = extractContact(text);
  const hasOrderWord = /\border\b|#\s*\d{3,}/.test(t);
  if (/\bcancel\b/.test(t) && hasOrderWord
    && !/\bcancel(lation)? (policy|fee|charge)\b/.test(t)) {
    return { action: 'cancel_request', orderId, contact };
  }
  if (/\b(refund|return)\b/.test(t) && hasOrderWord
    && /\b(my|this|the) order\b|order\s*(#|id|number|\d)/.test(t)
    && !/\b(refund|return) (policy|window|period)\b/.test(t)) {
    return { action: 'refund_request', orderId, contact };
  }
  const statusAsk =
    /\b(where('s| is)?|track(ing)?|status of|check(ing)? on|has|have|did|when will)\b[^.?!]{0,40}\b(my |the |this )?order\b/.test(t)
    || /\border (status|tracking|update)\b/.test(t)
    || /\bhas my order (shipped|arrived|been delivered|left)\b/.test(t)
    || /\btrack my (order|parcel|package|delivery)\b/.test(t)
    || (hasOrderWord && /\b(shipped|delivered|arrived|dispatched)\b/.test(t)
      && /\b(has|have|did|is|was|when)\b/.test(t));
  if (statusAsk) return { action: 'status', orderId, contact };
  return null;
}

/** Same tenant-scoped hash the order feed stores; raw id never stored there. */
export function hashOrderId(tenantId: string, orderId: string): string {
  return createHash('sha256').update(`${tenantId}:order:${orderId}`).digest('hex').slice(0, 32);
}

export function hashSessionKey(tenantId: string, sessionKey: string): string {
  return createHash('sha256').update(`${tenantId}:${sessionKey}`).digest('hex').slice(0, 32);
}

export interface OrderLookup {
  found: boolean;
  status?: string;
  amount?: number;
  currency?: string;
  itemCount?: number;
  occurredAt?: string;
  /** Lead/session the store feed linked this order to, if any. */
  linkedLeadId?: string;
  linkedSessionHash?: string;
}

/** Latest recorded state for one order, from the tenant's order feed. */
export function lookupOrder(db: FeatureDb, tenantId: string, orderId: string): OrderLookup {
  try {
    const jsonExpr = (field: string) => db.dialect === 'postgres'
      ? `CAST(properties AS jsonb)->>'${field}'`
      : `json_extract(properties, '$.${field}')`;
    const rows = db.prepare(
      `SELECT properties, occurred_at FROM analytics_events
       WHERE tenant_id = ? AND event = 'order_purchase'
         AND ${jsonExpr('orderHash')} = ?
       ORDER BY occurred_at DESC LIMIT 20`,
    ).all(tenantId, hashOrderId(tenantId, orderId)) as any[];
    let latest: any = null;
    let latestAt = '';
    let linkedLeadId: string | undefined;
    let linkedSessionHash: string | undefined;
    for (const row of rows) {
      let props: any = {};
      try {
        props = typeof row.properties === 'string' ? JSON.parse(row.properties) : (row.properties || {});
      } catch { continue; }
      const at = String(row.occurred_at || '');
      // Newest wins; a refund/cancel at the same timestamp beats paid
      // (mirrors order-feed eventBeats tie rank).
      const rank = (s: string) => (s === 'refunded' || s === 'cancelled' ? 2
        : s === 'partially_refunded' ? 1 : 0);
      if (!latest || at > latestAt
        || (at === latestAt && rank(String(props.status)) > rank(String(latest.status)))) {
        latest = props;
        latestAt = at;
      }
      if (typeof props.leadId === 'string' && props.leadId && !linkedLeadId) {
        linkedLeadId = props.leadId;
      }
      if (typeof props.sessionHash === 'string' && props.sessionHash && !linkedSessionHash) {
        linkedSessionHash = props.sessionHash;
      }
    }
    if (!latest) return { found: false };
    return {
      found: true,
      status: String(latest.status || ''),
      amount: Number.isFinite(Number(latest.amount)) ? Number(latest.amount) : undefined,
      currency: typeof latest.currency === 'string' ? latest.currency : undefined,
      itemCount: Number.isInteger(Number(latest.itemCount)) ? Number(latest.itemCount) : undefined,
      occurredAt: latestAt || undefined,
      linkedLeadId,
      linkedSessionHash,
    };
  } catch {
    return { found: false };
  }
}

const STATUS_WORDS: Record<string, string> = {
  paid: 'paid and being prepared by the store',
  completed: 'completed',
  partially_refunded: 'partially refunded (the remaining amount is shown below)',
  refunded: 'refunded',
  cancelled: 'cancelled',
};

/** Grounded status reply: only fields the feed actually recorded. */
export function orderStatusReply(orderId: string, lookup: OrderLookup): string {
  const word = STATUS_WORDS[lookup.status || ''] || lookup.status || 'recorded';
  const parts = [`Order ${orderId} is recorded as ${word}.`];
  if (lookup.amount !== undefined && lookup.currency) {
    parts.push(`Recorded total: ${formatCatalogueCents(lookup.currency, Math.round(lookup.amount * 100))}.`);
  }
  if (lookup.itemCount) parts.push(`Items: ${lookup.itemCount}.`);
  if (lookup.occurredAt) {
    parts.push(`Last recorded update: ${lookup.occurredAt.slice(0, 10)}.`);
  }
  // The feed carries no carrier/tracking data — never invent it.
  parts.push('I don\'t have carrier tracking details in the order record, so for a tracking link the team can check the store system for you.');
  return parts.join(' ');
}

/**
 * Record an order-action request as an analytics event (hash only —
 * no raw order id or contact in analytics; the lead metadata the
 * caller writes is the owner-visible record with those details).
 */
export function recordOrderActionRequest(
  db: FeatureDb,
  tenantId: string,
  input: { action: OrderAction; orderId: string; contactProvided: boolean },
): string {
  const id = randomUUID();
  db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id, tenantId, 'order_action_request', JSON.stringify({
    orderHash: hashOrderId(tenantId, input.orderId),
    action: input.action,
    status: 'requested',
    contactProvided: input.contactProvided,
  }), new Date().toISOString());
  return id;
}

// ─── Rep: catalogue recommendations ─────────────────────────────

export interface Recommendation {
  productId: string;
  title: string;
  price: string;
  compareAtPrice?: string;
  url?: string;
  /** Scanned catalogue photo when one exists (groupC jan2). */
  imageUrl?: string;
  variant?: string;
  /** Visitor words matched in the catalogue title/variant, or catalogue presence. */
  reason: string;
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'for', 'and', 'or', 'with', 'my', 'me', 'i', 'want',
  'need', 'looking', 'something', 'please', 'recommend', 'suggest',
  'best', 'good', 'under', 'below', 'max', 'budget', 'up', 'to',
  'skip', 'none', 'no', 'any', 'that', 'this', 'is', 'are', 'of',
]);

export function queryTokens(text: string): string[] {
  return [...new Set((text || '').toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w)))];
}

/** "under $50" / "max 100" / "budget is 80" -> cents cap. */
export function parseBudgetCents(text: string): number | undefined {
  const t = (text || '').toLowerCase();
  const range = /\b(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\b/.exec(t);
  if (range && /\b(budget|under|between)\b/.test(t)) {
    return Math.round(Number(range[2]) * 100);
  }
  const m = /\b(?:under|below|max(?:imum)?|up to|budget(?: is| of)?|less than|within)\s*(?:a\$|us\$|£|€|\$)?\s*(\d+(?:\.\d+)?)/.exec(t);
  if (m) return Math.round(Number(m[1]) * 100);
  return undefined;
}

export function detectRecommendIntent(text: string): boolean {
  const t = (text || '').toLowerCase();
  if (/\b(order status|track|cancel|refund)\b/.test(t)) return false;
  return /\b(recommend|suggest(ion)?s?|which (one|product|item) should i (buy|get|choose)|what should i (buy|get)|help me (choose|pick|decide)|not sure what to (buy|get|choose)|best (product|option|choice) for)\b/.test(t);
}

/**
 * Rank catalogue rows for a visitor query. Only active, unexpired
 * rows; one row per product (cheapest single/service/menu form
 * preferred over packs); budget is a hard cap; a query with real
 * tokens that matches nothing returns [] — never a guessed product.
 */
export function recommendFromCatalogue(
  rows: CatalogueRow[],
  opts: { query?: string; budgetCents?: number; limit?: number; forms?: string[]; now?: string } = {},
): Recommendation[] {
  const now = opts.now ?? new Date().toISOString();
  const limit = Math.min(Math.max(opts.limit ?? 3, 1), 5);
  const tokens = queryTokens(opts.query || '');
  const usable = rows.filter((r) => r.status === 'active'
    && r.priceCents > 0
    && (!r.validUntil || r.validUntil >= now)
    && (!opts.forms || opts.forms.includes(r.form))
    && (opts.budgetCents === undefined || r.priceCents <= opts.budgetCents));
  const byProduct = new Map<string, CatalogueRow>();
  for (const row of usable) {
    const prev = byProduct.get(row.productId);
    const formRank = (r: CatalogueRow) => (r.form === 'single' || r.form === 'service' || r.form === 'menu' ? 0 : 1);
    if (!prev || formRank(row) < formRank(prev)
      || (formRank(row) === formRank(prev) && row.priceCents < prev.priceCents)) {
      byProduct.set(row.productId, row);
    }
  }
  const scored = [...byProduct.values()].map((row) => {
    const hay = `${row.title} ${row.variant || ''}`.toLowerCase();
    const matched = tokens.filter((tok) => hay.includes(tok));
    return { row, matched, score: matched.length };
  });
  const pool = tokens.length ? scored.filter((s) => s.score > 0) : scored;
  pool.sort((a, b) => b.score - a.score || a.row.priceCents - b.row.priceCents
    || a.row.title.localeCompare(b.row.title));
  return pool.slice(0, limit).map(({ row, matched }) => ({
    productId: row.productId,
    title: row.title,
    price: formatCatalogueCents(row.currency, row.priceCents),
    ...(row.compareAtCents && row.compareAtCents > row.priceCents
      ? { compareAtPrice: formatCatalogueCents(row.currency, row.compareAtCents) } : {}),
    ...(row.sourceUrl && /^https?:\/\//i.test(row.sourceUrl) ? { url: row.sourceUrl } : {}),
    // Photo may sit on a sibling option row of the same product
    // while the cheapest-single winner is photo-less.
    ...(() => {
      const imageUrl = row.imageUrl
        || usable.find((r) => r.productId === row.productId && r.imageUrl)?.imageUrl;
      return imageUrl && /^https?:\/\//i.test(imageUrl) ? { imageUrl } : {};
    })(),
    ...(row.variant ? { variant: row.variant } : {}),
    reason: matched.length
      ? `Matches what you asked for: ${matched.join(', ')}`
      : 'From the current catalogue',
  }));
}

export function recommendationsReply(recs: Recommendation[], kind: BusinessKind): string {
  const noun = kind === 'booking' ? 'options' : 'products';
  const lines = recs.map((r, i) =>
    `${i + 1}. ${r.title}${r.variant ? ` (${r.variant})` : ''} — ${r.price}. ${r.reason}.`);
  return `Based only on the current catalogue, here ${recs.length === 1 ? 'is' : 'are'} ${recs.length} ${noun} that fit:\n${lines.join('\n')}`;
}

// ─── Octane: quiz / zero-party capture ──────────────────────────

export type QuizKind = 'store' | 'booking' | 'saas';

export interface QuizDraft {
  id: string;
  kind: QuizKind;
  step: number;
  answers: Record<string, string>;
  status: 'collecting' | 'complete' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}

export interface QuizTurn {
  draft: QuizDraft;
  reply: string;
  suggestedOptions: string[];
  complete: boolean;
  cancelled: boolean;
  escaped?: boolean;
}

interface QuizStep { key: string; question: string; options: string[] }

const QUIZ_STEPS: Record<QuizKind, QuizStep[]> = {
  store: [
    { key: 'goal', question: 'Quick quiz so I only suggest things that fit. First: what are you shopping for, and who is it for?', options: [] },
    { key: 'budget', question: 'What budget should I stay within?', options: ['Under 50', '50-100', '100+', 'No set budget'] },
    { key: 'preference', question: 'Any must-have — size, colour, material, or anything to avoid? You can say "skip".', options: ['Skip'] },
  ],
  booking: [
    { key: 'goal', question: 'Quick quiz so the team can prepare. First: what do you need help with?', options: [] },
    { key: 'timing', question: 'When are you hoping to come in?', options: ['As soon as possible', 'This week', 'Next week', 'Just researching'] },
    { key: 'preference', question: 'Any preference the team should know — location, who you see, or anything to avoid? You can say "skip".', options: ['Skip'] },
  ],
  saas: [
    { key: 'goal', question: 'Quick quiz so I point you at the right setup. First: what are you trying to achieve?', options: [] },
    { key: 'teamSize', question: 'How big is the team that would use it?', options: ['Just me', '2-10', '11-50', '50+'] },
    { key: 'preference', question: 'Any must-have feature or tool it has to work with? You can say "skip".', options: ['Skip'] },
  ],
};

export function quizKindForBusinessKind(kind: BusinessKind): QuizKind {
  return kind === 'booking' ? 'booking' : kind === 'saas' ? 'saas' : 'store';
}

export function detectQuizIntent(text: string): boolean {
  const t = (text || '').toLowerCase();
  return /\b(quiz|help me choose|help me pick|not sure what to (buy|get|choose)|which (one|product|option) is right for me|find (me )?the right|guide me|recommendation quiz)\b/.test(t);
}

const QUIZ_ESCAPE_RE =
  /\b(price|how much|shipping|delivery|opening hours|where are you|book|appointment|demo|order status|cancel|refund|talk to|human|agent)\b/i;

export function advanceQuiz(
  existing: QuizDraft | null,
  text: string,
  kind: QuizKind,
  now = new Date(),
): QuizTurn | null {
  const steps = QUIZ_STEPS[kind];
  const trimmed = (text || '').trim();
  if (!existing || existing.status !== 'collecting') {
    if (!detectQuizIntent(trimmed)) return null;
    const draft: QuizDraft = {
      id: randomUUID(), kind, step: 0, answers: {},
      status: 'collecting', createdAt: now.toISOString(), updatedAt: now.toISOString(),
    };
    return {
      draft, reply: steps[0].question, suggestedOptions: steps[0].options,
      complete: false, cancelled: false,
    };
  }
  const draft: QuizDraft = { ...existing, answers: { ...existing.answers }, updatedAt: now.toISOString() };
  if (/^(cancel|stop|never ?mind|forget it)\b/i.test(trimmed)) {
    draft.status = 'cancelled';
    return {
      draft, reply: 'No problem — quiz stopped, nothing saved from it. What else can I help with?',
      suggestedOptions: [], complete: false, cancelled: true,
    };
  }
  // A clear topic switch mid-quiz escapes to the normal pipeline
  // instead of swallowing the question as a quiz answer.
  if (QUIZ_ESCAPE_RE.test(trimmed) && trimmed.split(/\s+/).length > 3) {
    draft.status = 'cancelled';
    return {
      draft, reply: '', suggestedOptions: [], complete: false, cancelled: false, escaped: true,
    };
  }
  const step = steps[draft.step];
  if (!step) {
    draft.status = 'complete';
    return { draft, reply: '', suggestedOptions: [], complete: true, cancelled: false };
  }
  if (!/^(skip|no|none|no preference|n\/a)$/i.test(trimmed)) {
    draft.answers[step.key] = trimmed.slice(0, 300);
  }
  draft.step += 1;
  if (draft.step >= steps.length) {
    draft.status = 'complete';
    return { draft, reply: '', suggestedOptions: [], complete: true, cancelled: false };
  }
  const next = steps[draft.step];
  return {
    draft, reply: next.question, suggestedOptions: next.options,
    complete: false, cancelled: false,
  };
}

/** Zero-party profile: only what the visitor actually answered. */
export function zeroPartyProfile(draft: QuizDraft): Record<string, unknown> {
  return {
    source: 'quiz',
    kind: draft.kind,
    answers: { ...draft.answers },
    completedAt: draft.updatedAt,
  };
}

// ─── Drift: round-robin meeting routing ─────────────────────────

export interface Assignee {
  userId: string;
  name: string;
  email?: string;
  role: string;
}

/**
 * Least-loaded eligible member wins; ties rotate after the last
 * assignee so equal-load teams truly round-robin instead of always
 * landing on the first member. Pure and deterministic.
 */
export function pickRoundRobin(
  members: Assignee[],
  counts: Map<string, number>,
  lastAssignedUserId?: string | null,
): Assignee | null {
  const eligible = members.filter((m) => ['owner', 'admin', 'support_agent'].includes(m.role));
  if (!eligible.length) return null;
  const min = Math.min(...eligible.map((m) => counts.get(m.userId) || 0));
  const tied = eligible.filter((m) => (counts.get(m.userId) || 0) === min);
  if (tied.length > 1 && lastAssignedUserId) {
    const idx = tied.findIndex((m) => m.userId === lastAssignedUserId);
    if (idx >= 0) return tied[(idx + 1) % tied.length];
  }
  return tied[0];
}

/** Owner + eligible team members for a tenant, stable order. */
export function loadEligibleAssignees(db: FeatureDb, tenantId: string): Assignee[] {
  const out: Assignee[] = [];
  const seen = new Set<string>();
  try {
    const owner = db.prepare(
      `SELECT u.id AS user_id, u.name AS name, u.email AS email
       FROM tenants t JOIN users u ON u.id = t.owner_id WHERE t.id = ?`,
    ).get(tenantId) as any;
    if (owner?.user_id) {
      out.push({ userId: String(owner.user_id), name: String(owner.name || 'Owner'), email: owner.email || undefined, role: 'owner' });
      seen.add(String(owner.user_id));
    }
  } catch { /* team rows below may still resolve */ }
  try {
    const rows = db.prepare(
      `SELECT user_id, name, email, role FROM team_members
       WHERE tenant_id = ? AND role IN ('owner', 'admin', 'support_agent')
       ORDER BY created_at ASC, user_id ASC`,
    ).all(tenantId) as any[];
    for (const row of rows) {
      const userId = String(row.user_id || '');
      if (!userId || seen.has(userId)) continue;
      seen.add(userId);
      out.push({
        userId, name: String(row.name || 'Team member'),
        email: row.email || undefined, role: String(row.role),
      });
    }
  } catch { /* no team table in some doubles: owner-only or empty */ }
  return out;
}

/**
 * Current assignment load per member from lead CRM/assignment
 * metadata (bounded newest-first scan), plus who was assigned most
 * recently for tie rotation.
 */
export function assignmentLoad(
  db: FeatureDb,
  tenantId: string,
): { counts: Map<string, number>; lastAssignedUserId: string | null } {
  const counts = new Map<string, number>();
  let lastAssignedUserId: string | null = null;
  try {
    const rows = db.prepare(
      `SELECT metadata FROM leads WHERE tenant_id = ?
       ORDER BY updated_at DESC LIMIT 5000`,
    ).all(tenantId) as any[];
    for (const row of rows) {
      let metadata: any = {};
      try {
        metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : (row.metadata || {});
      } catch { continue; }
      const userId = metadata?.crm?.assignedToUserId || metadata?.assignment?.userId;
      if (typeof userId !== 'string' || !userId) continue;
      counts.set(userId, (counts.get(userId) || 0) + 1);
      if (!lastAssignedUserId) lastAssignedUserId = userId;
    }
  } catch { /* unreadable load = zero load, rotation still applies */ }
  return { counts, lastAssignedUserId };
}

export function assignRoundRobin(db: FeatureDb, tenantId: string): Assignee | null {
  const members = loadEligibleAssignees(db, tenantId);
  if (!members.length) return null;
  const { counts, lastAssignedUserId } = assignmentLoad(db, tenantId);
  return pickRoundRobin(members, counts, lastAssignedUserId);
}
