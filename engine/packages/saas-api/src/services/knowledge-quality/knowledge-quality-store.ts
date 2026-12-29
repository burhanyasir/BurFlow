/**
 * Team 4 — Competitor P0 Phase 1: Knowledge gaps + Quality score (store).
 *
 * Tenant-scoped persistence + aggregation on top of the tables that already
 * exist (unanswered_questions / unanswered_question_clusters /
 * knowledge_suggestions) plus one new table for per-turn quality
 * (conversation_quality_turns, migration 025).
 *
 * Hard rules:
 *  - Every query is tenant-scoped. Cross-tenant reads return nothing and
 *    cross-tenant writes/approvals are rejected, never silently applied.
 *  - The KB is NEVER auto-updated. Drafting a suggestion writes only a
 *    knowledge_suggestions row. The single KB-writing path is
 *    approveKbSuggestion(), which requires an explicit owner answer and an
 *    injected kbWriter — without both it throws and writes nothing.
 *  - Unavailable/fallback turns are quality-flagged but never recorded as
 *    knowledge gaps (see turn-signals.ts).
 */
import { randomUUID } from 'crypto';
import {
  UnansweredQuestionRepository,
  CLUSTER_TOPIC_MAX,
  SUGGESTION_TITLE_MAX,
  SUGGESTION_DESCRIPTION_MAX,
  GAP_ID_MAX,
  GAP_TIMESTAMP_MAX,
} from '@conversation-engine/saas-core';
import { classifyTurn, TurnSignalInput, TurnSignals } from './turn-signals';

export interface QualityDb {
  prepare(sql: string): {
    run(...params: any[]): any;
    get(...params: any[]): any;
    all(...params: any[]): any[];
  };
  exec(sql: string): void;
}

/** Idempotent SQLite schema for the new table (PostgreSQL: migration 025).
 *  Mirrors the database.ts pattern so tests and local runs work before the
 *  migration is applied in production.
 *
 *  DDL runs ONCE per db instance, not per call: recordTurn* is on the
 *  chat hot path (flag ON = every turn), and 3 DDL statements per turn
 *  on the production pool is pure lock/catalog contention for a table
 *  migration 025 already created. A new instance (restart/reconnect,
 *  fresh test db) re-runs the idempotent IF NOT EXISTS once. A failed
 *  attempt is NOT memoized — the next call retries. */
const schemaReadySync = new WeakSet<object>();

export function ensureKnowledgeQualitySchema(db: QualityDb): void {
  if (schemaReadySync.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_quality_turns (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      question TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'general',
      score INTEGER NOT NULL DEFAULT 100,
      flag_unavailable INTEGER NOT NULL DEFAULT 0,
      flag_decline_in_scope INTEGER NOT NULL DEFAULT 0,
      flag_wrong_price INTEGER NOT NULL DEFAULT 0,
      flag_leak INTEGER NOT NULL DEFAULT 0,
      is_knowledge_gap INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_quality_turns_tenant_created
      ON conversation_quality_turns(tenant_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_quality_turns_tenant_conversation
      ON conversation_quality_turns(tenant_id, conversation_id);
  `);
  schemaReadySync.add(db);
}

/** Affected-row count from a sync/async run() result (better-sqlite3 and
 *  both async adapters return { changes }). Missing = 0: state-transition
 *  claims below fail closed rather than assume the update landed. */
function changesOf(result: any): number {
  return Number(result?.changes ?? result?.rowCount ?? 0) || 0;
}

/** Owner-answer cap for approve. The global JSON body limit is 10mb, so
 *  without this one approve could chunk/embed ~10MB into the KB (thousands
 *  of chunks + embedding batches) from a single dashboard click. 20k chars
 *  is 5x MESSAGE_MAX (middleware/validate) — generous for a policy answer,
 *  bounded work. Over-cap is REJECTED, never silently truncated (a cut-off
 *  answer in the KB would be a wrong answer). Routes map it to 413, the
 *  same shape as knowledge.ts MAX_INLINE_CONTENT_BYTES. */
export const OWNER_ANSWER_MAX = 20_000;

export class OwnerAnswerTooLargeError extends Error {
  readonly code = 'OWNER_ANSWER_TOO_LARGE';
  readonly status = 413;
  constructor(readonly limit: number, readonly current: number) {
    super(`Owner answer is ${current} characters; the maximum is ${limit}. Shorten it and approve again — nothing was added to your knowledge base.`);
    this.name = 'OwnerAnswerTooLargeError';
  }
}

function assertOwnerAnswerSize(answer: string): void {
  if (answer.length > OWNER_ANSWER_MAX) {
    throw new OwnerAnswerTooLargeError(OWNER_ANSWER_MAX, answer.length);
  }
}

/** NaN/Infinity-safe integer clamp (clampInt precedent in routes/knowledge).
 *  Math.min/max alone propagate NaN: days=NaN made `since` an Invalid Date
 *  and toISOString() threw (500 on ?days=abc at store level), limit=NaN
 *  silently emptied the gap list, worstLimit=NaN reached SQL LIMIT. */
function clampBoundedInt(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = Math.trunc(Number(value ?? fallback));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Example questions are capped at the visitor-capture size (500) on
 *  EVERY read back. Capture paths slice to 500, but not every writer of
 *  unanswered_questions does (admin-only POST /unanswered/record passes
 *  the body question through uncapped, JSON limit 10mb) — without a
 *  read-side cap one draft could embed ~30MB (3 examples) into the stored
 *  suggestion description, the ranked-gaps page could carry
 *  limit(100) x 3 uncapped examples in one dashboard response, and
 *  approve would hand kbWriter ~30MB to chunk/embed into the KB.
 *  kbWriter re-applies the same cap as the last gate (defense in depth,
 *  owner-answer precedent). */
export const EXAMPLE_QUESTION_MAX = 500;

function capExampleQuestions(rows: any[]): string[] {
  // Count cap here too, not only in the SQL LIMIT 3 every caller uses:
  // slice BEFORE map so an over-long rows array never pays per-row
  // String/slice work for examples that would be discarded anyway.
  return rows
    .slice(0, 3)
    .map((e) => String(e.question ?? '').slice(0, EXAMPLE_QUESTION_MAX));
}

/** Same read-side rule for topic/title/description: cluster topics are
 *  derived from question words (an admin-recorded ~10MB question makes a
 *  ~10MB topic) and suggestion rows come from more than one writer
 *  (this store's draft, saas-core generateFromClusters), so every value
 *  returned to the dashboard or handed to kbWriter is capped at the
 *  shared saas-core limits, whatever is stored. Draft construction uses
 *  the capped topic too, so new rows are stored bounded. */
function capTopic(topic: unknown): string {
  return String(topic ?? '').slice(0, CLUSTER_TOPIC_MAX);
}

function capSuggestionTitle(title: unknown): string {
  return String(title ?? '').slice(0, SUGGESTION_TITLE_MAX);
}

function capSuggestionDescription(description: unknown): string {
  return String(description ?? '').slice(0, SUGGESTION_DESCRIPTION_MAX);
}

/** SQL-level twin of the caps above for draft/approve reads: explicit
 *  columns + substr so a ~10MB stored topic/title/description/question
 *  never crosses into process memory just to be sliced to a few hundred
 *  chars in JS (ranked-gaps precedent). JS caps stay as defense in depth.
 *  substr(col,1,N) is identical in SQLite and Postgres. */
const CLUSTER_DRAFT_COLS =
  `id, substr(topic, 1, ${CLUSTER_TOPIC_MAX}) AS topic, occurrence_count`;
const SUGGESTION_DRAFT_COLS =
  `id, substr(title, 1, ${SUGGESTION_TITLE_MAX}) AS title, ` +
  `substr(description, 1, ${SUGGESTION_DESCRIPTION_MAX}) AS description`;
const SUGGESTION_APPROVE_COLS =
  `id, cluster_id, status, substr(title, 1, ${SUGGESTION_TITLE_MAX}) AS title`;
const EXAMPLES_SQL = `SELECT substr(question, 1, ${EXAMPLE_QUESTION_MAX}) AS question
          FROM unanswered_questions
          WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL
          ORDER BY created_at DESC LIMIT 3`;

/** Write-path id bound (record audit). tenantId/conversationId were only
 *  truthiness-checked, so an over-long, numeric or whitespace id was
 *  stored verbatim in conversation_quality_turns (and
 *  unanswered_questions on gap turns), indexed, and echoed uncapped by
 *  worstConversations. Same 128 cap as the route path-id audit (real
 *  ids are UUIDs / tenant slugs). Over-long ids are REJECTED before any
 *  DB work, never truncated — truncation would merge distinct
 *  conversations/tenants into one quality bucket. */
export const RECORD_ID_MAX = 128;

function assertRecordId(fn: string, name: string, value: unknown): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fn}: ${name} is required`);
  }
  if (value.length > RECORD_ID_MAX) {
    throw new Error(`${fn}: ${name} exceeds ${RECORD_ID_MAX} characters`);
  }
}

export interface RecordTurnInput extends TurnSignalInput {
  tenantId: string;
  conversationId: string;
}

export interface RecordTurnResult {
  signals: TurnSignals;
  qualityTurnId: string;
  /** Set only when the turn was captured as a knowledge gap. */
  gapQuestionId: string | null;
}

/**
 * Classify one finished chat turn, persist its quality row, and — only when
 * it is an owner-fixable knowledge gap — capture it into the existing
 * unanswered-question pipeline (which clusters it for the ranked list).
 * Never throws into the chat path is the caller's job; this function itself
 * is synchronous and side-effect contained.
 */
export function recordTurnQuality(db: QualityDb, input: RecordTurnInput): RecordTurnResult {
  assertRecordId('recordTurnQuality', 'tenantId', input?.tenantId);
  assertRecordId('recordTurnQuality', 'conversationId', input?.conversationId);
  ensureKnowledgeQualitySchema(db);
  const signals = classifyTurn(input);
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO conversation_quality_turns
       (id, tenant_id, conversation_id, question, topic, score,
        flag_unavailable, flag_decline_in_scope, flag_wrong_price, flag_leak,
        is_knowledge_gap, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.tenantId,
    input.conversationId,
    (typeof input.question === 'string' ? input.question : '').slice(0, 500),
    signals.topic,
    signals.score,
    signals.flags.unavailable ? 1 : 0,
    signals.flags.declineInScope ? 1 : 0,
    signals.flags.wrongPrice ? 1 : 0,
    signals.flags.leak ? 1 : 0,
    signals.isKnowledgeGap ? 1 : 0,
    now,
  );

  let gapQuestionId: string | null = null;
  if (signals.isKnowledgeGap) {
    // Cluster by the PER-VERTICAL topic from classifyTurn, not the generic
    // topic rules in UnansweredQuestionRepository.capture — a clinic's
    // "insurance" gap and a store's "shipping" gap must not share a bucket,
    // and the same words mean different gaps per vertical.
    const question = (typeof input.question === 'string' ? input.question : '').slice(0, 500);
    const confidence = signals.gapReason === 'decline_in_scope' ? 0.2 : 0.1;
    // Partial-write compensation (no transaction wrapper on either db
    // surface): the quality row above already says is_knowledge_gap=1,
    // so a cluster/question failure must not leave a gap flag with no
    // gap row, an incremented cluster, or an orphan cluster. Best
    // effort, then the original error rethrows: reset the flag (the
    // quality score itself is real and stays), restore the cluster
    // counters we changed, drop a cluster we created if still empty.
    // A concurrent turn racing the compensation is the remaining
    // cluster-race blocker (unique index + dedupe migration).
    let existingCluster: any = null;
    let createdClusterId: string | null = null;
    let clusterIncremented = false;
    try {
      existingCluster = db
        .prepare('SELECT id, occurrence_count, avg_confidence, last_occurrence_at FROM unanswered_question_clusters WHERE tenant_id = ? AND topic = ?')
        .get(input.tenantId, signals.topic) as any;
      let clusterId: string;
      if (existingCluster) {
        db.prepare(
          'UPDATE unanswered_question_clusters SET occurrence_count = occurrence_count + 1, avg_confidence = (COALESCE(avg_confidence, 0) * occurrence_count + ?) / (occurrence_count + 1), last_occurrence_at = ? WHERE id = ? AND tenant_id = ?',
        ).run(confidence, now, existingCluster.id, input.tenantId);
        clusterIncremented = true;
        clusterId = existingCluster.id;
      } else {
        clusterId = randomUUID();
        db.prepare(
          'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
        ).run(clusterId, input.tenantId, signals.topic, question.slice(0, 200), confidence, now, now);
        createdClusterId = clusterId;
      }
      const repo = new UnansweredQuestionRepository(db as any);
      const captured = repo.create({
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        question,
        confidence,
        retrievalStatus: 'unanswered',
        clusterId,
      });
      gapQuestionId = captured.id;
    } catch (err) {
      try {
        db.prepare(
          'UPDATE conversation_quality_turns SET is_knowledge_gap = 0 WHERE id = ? AND tenant_id = ?',
        ).run(id, input.tenantId);
      } catch { /* best effort — original error is the one that matters */ }
      try {
        if (createdClusterId) {
          db.prepare(
            `DELETE FROM unanswered_question_clusters
              WHERE id = ? AND tenant_id = ?
                AND NOT EXISTS (SELECT 1 FROM unanswered_questions WHERE cluster_id = ?)`,
          ).run(createdClusterId, input.tenantId, createdClusterId);
        } else if (clusterIncremented && existingCluster) {
          db.prepare(
            'UPDATE unanswered_question_clusters SET occurrence_count = ?, avg_confidence = ?, last_occurrence_at = ? WHERE id = ? AND tenant_id = ?',
          ).run(
            existingCluster.occurrence_count,
            existingCluster.avg_confidence,
            existingCluster.last_occurrence_at,
            existingCluster.id,
            input.tenantId,
          );
        }
      } catch { /* best effort */ }
      throw err;
    }
  }
  return { signals, qualityTurnId: id, gapQuestionId };
}

export interface RankedKnowledgeGap {
  clusterId: string;
  topic: string;
  /** Unresolved questions in this cluster for this tenant. */
  openCount: number;
  totalCount: number;
  lastSeenAt: string | null;
  /** Frequency x recency rank; higher = fix first. */
  rankScore: number;
  exampleQuestions: string[];
  /** True when examples were cut: more open questions than the 3 shown,
   *  or a shown question was capped at EXAMPLE_QUESTION_MAX chars. The
   *  caps stay; the owner read no longer presents a cut list as whole. */
  exampleQuestionsTruncated: boolean;
}

/** Candidate cap for the ranked-gaps aggregate. `limit` bounded only the
 *  RESPONSE before: the aggregate fetched every cluster the tenant ever
 *  captured (full topic strings included) into JS, then sliced — so
 *  limit=5 still cost O(all topics) on every dashboard load. The SQL now
 *  returns at most the 500 highest-open-count candidates (freshest first
 *  on ties; same top-500 precedent as the saas-core list caps) and caps
 *  the topic in SQL so a stored ~10MB topic never crosses the wire.
 *  Beyond 500 open clusters the page is ranked within those candidates —
 *  a recency-boosted cluster outside them can be missed. The page
 *  metadata below now reports that (candidatesTruncated + exact total)
 *  instead of presenting a partial ranking as complete; whether the
 *  dashboard surfaces it is Burhan's call. */
export const RANKED_GAP_CANDIDATE_MAX = 500;

const RANKED_GAPS_SQL = `SELECT c.id AS cluster_id,
            substr(c.topic, 1, ${CLUSTER_TOPIC_MAX}) AS topic,
            COUNT(q.id) AS total_count,
            SUM(CASE WHEN q.resolved_at IS NULL THEN 1 ELSE 0 END) AS open_count,
            substr(MAX(q.created_at), 1, ${GAP_TIMESTAMP_MAX}) AS last_seen_at
       FROM unanswered_question_clusters c
       JOIN unanswered_questions q
         ON q.cluster_id = c.id AND q.tenant_id = c.tenant_id
      WHERE c.tenant_id = ?
      GROUP BY c.id
     HAVING SUM(CASE WHEN q.resolved_at IS NULL THEN 1 ELSE 0 END) > 0
      ORDER BY open_count DESC, last_seen_at DESC
      LIMIT ?`;

/** Exact open-cluster total, only needed when the candidate pool filled
 *  (rows == RANKED_GAP_CANDIDATE_MAX): below the cap the candidate count
 *  IS the total, so the common dashboard load pays no extra query. */
const RANKED_GAPS_TOTAL_SQL = `SELECT COUNT(*) AS total FROM (
       SELECT c.id
         FROM unanswered_question_clusters c
         JOIN unanswered_questions q
           ON q.cluster_id = c.id AND q.tenant_id = c.tenant_id
        WHERE c.tenant_id = ?
        GROUP BY c.id
       HAVING SUM(CASE WHEN q.resolved_at IS NULL THEN 1 ELSE 0 END) > 0
     ) AS open_clusters`;

/** Ranked page + truncation metadata. `hasMore` = page cut by `limit`;
 *  `candidatesTruncated` = ranking pool itself cut at the 500 cap, so
 *  even the order is partial. Both false = the list really is complete. */
export interface RankedKnowledgeGapsPage {
  gaps: RankedKnowledgeGap[];
  totalOpenClusters: number;
  returned: number;
  /** Effective limit after the 1..100 clamp, not the asked value. */
  limit: number;
  hasMore: boolean;
  candidateLimit: number;
  candidatesTruncated: boolean;
}

function toRankedGap(row: any, nowMs: number): RankedKnowledgeGap {
  const openCount = Number(row.open_count) || 0;
  const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN;
  const ageDays = Number.isFinite(lastSeenMs)
    ? Math.max(0, (nowMs - lastSeenMs) / 86_400_000)
    : 30;
  // Recency weight decays over ~2 weeks; frequency dominates.
  const rankScore = openCount * (1 + 1 / (1 + ageDays / 7));
  return {
    clusterId: row.cluster_id,
    topic: capTopic(row.topic),
    openCount,
    totalCount: Number(row.total_count) || 0,
    lastSeenAt: row.last_seen_at ? String(row.last_seen_at).slice(0, GAP_TIMESTAMP_MAX) : null,
    rankScore: Math.round(rankScore * 100) / 100,
    exampleQuestions: [],
    exampleQuestionsTruncated: false,
  };
}

/** Examples for a whole page in ONE query: at most 3 per gap, each
 *  capped in SQL at max+1 chars so a stored ~10MB question never
 *  crosses the wire AND the +1 makes the char cap detectable for
 *  exampleQuestionsTruncated. One query per gap (the old shape) made
 *  a limit=100 dashboard load run 100 examples queries, awaited
 *  serially on the async pool path. ROW_NUMBER() OVER (PARTITION BY
 *  ...) is identical in SQLite and Postgres; id DESC breaks
 *  created_at ties deterministically (the per-gap LIMIT 3 left tie
 *  order to the engine). Page size clamps to 100, so the IN list is
 *  bounded; an empty page runs no examples query at all. */
function gapExamplesPageSql(pageSize: number): string {
  const placeholders = Array.from({ length: pageSize }, () => '?').join(', ');
  return `SELECT cluster_id,
            substr(question, 1, ${EXAMPLE_QUESTION_MAX + 1}) AS question
       FROM (
         SELECT cluster_id, question,
                ROW_NUMBER() OVER (
                  PARTITION BY cluster_id
                  ORDER BY created_at DESC, id DESC
                ) AS rn
           FROM unanswered_questions
          WHERE tenant_id = ? AND cluster_id IN (${placeholders})
            AND resolved_at IS NULL
       ) AS ranked_examples
      WHERE rn <= 3
      ORDER BY cluster_id ASC, rn ASC`;
}

function applyGapExamples(gap: RankedKnowledgeGap, rows: any[]): void {
  gap.exampleQuestions = capExampleQuestions(rows);
  gap.exampleQuestionsTruncated =
    gap.openCount > rows.length ||
    rows.some((e) => String(e.question ?? '').length > EXAMPLE_QUESTION_MAX);
}

/** Group the batched examples rows back onto their gaps, newest
 *  first per gap (the query orders cluster_id, rn). */
function applyGapExamplesPage(page: RankedKnowledgeGap[], rows: any[]): void {
  const byCluster = new Map<string, any[]>();
  for (const row of rows) {
    const key = String(row.cluster_id ?? '');
    const bucket = byCluster.get(key);
    if (bucket) bucket.push(row);
    else byCluster.set(key, [row]);
  }
  for (const gap of page) {
    applyGapExamples(gap, byCluster.get(gap.clusterId) ?? []);
  }
}

function toGapsPage(
  page: RankedKnowledgeGap[],
  candidateCount: number,
  totalOpenClusters: number,
  limit: number,
): RankedKnowledgeGapsPage {
  return {
    gaps: page,
    totalOpenClusters,
    returned: page.length,
    limit,
    hasMore: totalOpenClusters > page.length,
    candidateLimit: RANKED_GAP_CANDIDATE_MAX,
    candidatesTruncated: totalOpenClusters > candidateCount,
  };
}

/**
 * Owner's ranked knowledge-gap list: most-asked unresolved topics first,
 * recent activity breaks ties upward. Tenant-scoped; example questions come
 * only from this tenant's own unresolved rows.
 */
export function rankedKnowledgeGapsPage(
  db: QualityDb,
  tenantId: string,
  opts: { limit?: number; now?: Date } = {},
): RankedKnowledgeGapsPage {
  if (!tenantId) throw new Error('rankedKnowledgeGaps: tenantId is required');
  const limit = clampBoundedInt(opts.limit, 20, 1, 100);
  const nowMs = (opts.now ?? new Date()).getTime();
  const clusters = db
    .prepare(RANKED_GAPS_SQL)
    .all(tenantId, RANKED_GAP_CANDIDATE_MAX) as any[];
  const totalOpenClusters = clusters.length < RANKED_GAP_CANDIDATE_MAX
    ? clusters.length
    : Number((db.prepare(RANKED_GAPS_TOTAL_SQL).get(tenantId) as any)?.total) || clusters.length;

  // Rank first, fetch examples only for the returned page: the old order
  // ran one examples query per cluster (unbounded N+1) before slicing to
  // limit, so dashboard cost grew with every topic ever captured.
  const ranked = clusters.map((row) => toRankedGap(row, nowMs));
  ranked.sort((a, b) => b.rankScore - a.rankScore || b.openCount - a.openCount);
  const page = ranked.slice(0, limit);
  if (page.length > 0) {
    const examples = db
      .prepare(gapExamplesPageSql(page.length))
      .all(tenantId, ...page.map((gap) => gap.clusterId)) as any[];
    applyGapExamplesPage(page, examples);
  }
  return toGapsPage(page, clusters.length, totalOpenClusters, limit);
}

export function rankedKnowledgeGaps(
  db: QualityDb,
  tenantId: string,
  opts: { limit?: number; now?: Date } = {},
): RankedKnowledgeGap[] {
  return rankedKnowledgeGapsPage(db, tenantId, opts).gaps;
}

export interface ConversationQuality {
  conversationId: string;
  turnCount: number;
  /** Mean turn score, 0-100. */
  score: number;
  flags: {
    unavailable: number;
    declineInScope: number;
    wrongPrice: number;
    leak: number;
  };
  knowledgeGapTurns: number;
}

/** Per-chat quality badge data. Returns null for another tenant's chat. */
export function conversationQuality(
  db: QualityDb,
  tenantId: string,
  conversationId: string,
): ConversationQuality | null {
  ensureKnowledgeQualitySchema(db);
  const row = db
    .prepare(
      `SELECT COUNT(*) AS turns, COALESCE(AVG(score), 0) AS avg_score,
              COALESCE(SUM(flag_unavailable), 0) AS unavailable,
              COALESCE(SUM(flag_decline_in_scope), 0) AS decline_in_scope,
              COALESCE(SUM(flag_wrong_price), 0) AS wrong_price,
              COALESCE(SUM(flag_leak), 0) AS leak,
              COALESCE(SUM(is_knowledge_gap), 0) AS gaps
         FROM conversation_quality_turns
        WHERE tenant_id = ? AND conversation_id = ?`,
    )
    .get(tenantId, conversationId) as any;
  if (!row || Number(row.turns) === 0) return null;
  return {
    conversationId: String(conversationId ?? '').slice(0, GAP_ID_MAX),
    turnCount: Number(row.turns),
    score: Math.round(Number(row.avg_score)),
    flags: {
      unavailable: Number(row.unavailable),
      declineInScope: Number(row.decline_in_scope),
      wrongPrice: Number(row.wrong_price),
      leak: Number(row.leak),
    },
    knowledgeGapTurns: Number(row.gaps),
  };
}

export interface QualitySummary {
  tenantId: string;
  days: number;
  turnCount: number;
  conversationCount: number;
  avgScore: number;
  flags: ConversationQuality['flags'];
  knowledgeGapTurns: number;
  /** Worst-scoring conversations first (owner review queue). */
  worstConversations: ConversationQuality[];
  /** Effective worst-list limit after the 1..50 clamp. */
  worstLimit: number;
  /** True when more conversations exist in the window than are shown. */
  worstConversationsTruncated: boolean;
}

/** Worst conversations WITH their aggregates, over the summary window.
 *  Selection, ordering and displayed numbers must all describe the same
 *  window: re-aggregating each entry all-time (the old conversationQuality
 *  call per row) contradicted the window totals above the list, inflated
 *  flags with out-of-window turns and made "worst first" look unsorted.
 *  One GROUP BY also replaces the per-row N+1 (worstLimit ≤ 50 queries). */
const WORST_CONVERSATIONS_SQL = `SELECT substr(conversation_id, 1, ${GAP_ID_MAX}) AS conversation_id,
              COUNT(*) AS turns, COALESCE(AVG(score), 0) AS avg_score,
              COALESCE(SUM(flag_unavailable), 0) AS unavailable,
              COALESCE(SUM(flag_decline_in_scope), 0) AS decline_in_scope,
              COALESCE(SUM(flag_wrong_price), 0) AS wrong_price,
              COALESCE(SUM(flag_leak), 0) AS leak,
              COALESCE(SUM(is_knowledge_gap), 0) AS gaps
         FROM conversation_quality_turns
        WHERE tenant_id = ? AND created_at >= ?
        GROUP BY conversation_id
        ORDER BY AVG(score) ASC, COUNT(*) DESC, conversation_id ASC
        LIMIT ?`;

/** Weekly summary for the dashboard. Tenant-scoped throughout. */
export function qualitySummary(
  db: QualityDb,
  tenantId: string,
  opts: { days?: number; worstLimit?: number; now?: Date } = {},
): QualitySummary {
  if (!tenantId) throw new Error('qualitySummary: tenantId is required');
  ensureKnowledgeQualitySchema(db);
  const days = clampBoundedInt(opts.days, 7, 1, 90);
  const since = new Date((opts.now ?? new Date()).getTime() - days * 86_400_000).toISOString();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS turns,
              COUNT(DISTINCT conversation_id) AS conversations,
              COALESCE(AVG(score), 0) AS avg_score,
              COALESCE(SUM(flag_unavailable), 0) AS unavailable,
              COALESCE(SUM(flag_decline_in_scope), 0) AS decline_in_scope,
              COALESCE(SUM(flag_wrong_price), 0) AS wrong_price,
              COALESCE(SUM(flag_leak), 0) AS leak,
              COALESCE(SUM(is_knowledge_gap), 0) AS gaps
         FROM conversation_quality_turns
        WHERE tenant_id = ? AND created_at >= ?`,
    )
    .get(tenantId, since) as any;

  const worstLimit = clampBoundedInt(opts.worstLimit, 10, 1, 50);
  const worstRows = db
    .prepare(WORST_CONVERSATIONS_SQL)
    .all(tenantId, since, worstLimit) as any[];
  const worstConversations = worstRows
    .map((r) => toConversationQuality(r.conversation_id, r))
    .filter((c): c is ConversationQuality => c !== null);

  return {
    tenantId,
    days,
    turnCount: Number(row?.turns) || 0,
    conversationCount: Number(row?.conversations) || 0,
    avgScore: Math.round(Number(row?.avg_score) || 0),
    flags: {
      unavailable: Number(row?.unavailable) || 0,
      declineInScope: Number(row?.decline_in_scope) || 0,
      wrongPrice: Number(row?.wrong_price) || 0,
      leak: Number(row?.leak) || 0,
    },
    knowledgeGapTurns: Number(row?.gaps) || 0,
    worstConversations,
    worstLimit,
    worstConversationsTruncated: (Number(row?.conversations) || 0) > worstConversations.length,
  };
}

export interface KbSuggestionDraft {
  suggestionId: string;
  clusterId: string;
  topic: string;
  title: string;
  description: string;
  exampleQuestions: string[];
  status: 'active';
}

/**
 * One-click draft: turns a ranked gap into a pending KB suggestion the owner
 * can review. Writes ONLY the suggestion row — the KB is not touched.
 * Idempotent per cluster while a suggestion is still active.
 */
export function draftKbSuggestion(
  db: QualityDb,
  tenantId: string,
  clusterId: string,
): KbSuggestionDraft {
  if (!tenantId) throw new Error('draftKbSuggestion: tenantId is required');
  const cluster = db
    .prepare(`SELECT ${CLUSTER_DRAFT_COLS} FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?`)
    .get(clusterId, tenantId) as any;
  if (!cluster) throw new Error('draftKbSuggestion: cluster not found for tenant');
  const topic = capTopic(cluster.topic);

  const examples = capExampleQuestions(
    db
      .prepare(
        EXAMPLES_SQL,
      )
      .all(tenantId, clusterId) as any[],
  );

  const existing = db
    .prepare(
      `SELECT ${SUGGESTION_DRAFT_COLS} FROM knowledge_suggestions
        WHERE tenant_id = ? AND cluster_id = ? AND status = 'active'
        ORDER BY created_at ASC, id ASC LIMIT 1`,
    )
    .get(tenantId, clusterId) as any;
  if (existing) {
    return {
      suggestionId: existing.id,
      clusterId,
      topic,
      title: capSuggestionTitle(existing.title),
      description: capSuggestionDescription(existing.description),
      exampleQuestions: examples,
      status: 'active',
    };
  }

  const title = capSuggestionTitle(`Answer "${topic}" questions in your knowledge base`);
  const description = capSuggestionDescription(
    `Visitors asked about "${topic}" and the agent could not answer. ` +
    (examples.length
      ? `Examples: ${examples.map((q) => `"${q}"`).join(' ')} `
      : '') +
    'Write the answer once and approve it to add it to your knowledge base. Nothing is added without your approval.',
  );
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO knowledge_suggestions
       (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, status, occurrence_count, created_at)
     VALUES (?, ?, ?, 'update_faq', ?, ?, ?, 'active', ?, ?)`,
  ).run(
    id,
    tenantId,
    clusterId,
    title,
    description,
    Number(cluster.occurrence_count) || examples.length,
    Number(cluster.occurrence_count) || examples.length,
    now,
  );
  return {
    suggestionId: id,
    clusterId,
    topic,
    title,
    description,
    exampleQuestions: examples,
    status: 'active',
  };
}

export type KbWriter = (entry: {
  tenantId: string;
  /** Lets the adapter make a retried approval idempotent (kb-writer.ts). */
  suggestionId: string;
  title: string;
  answer: string;
  topic: string;
  exampleQuestions: string[];
}) => void | Promise<void>;

/**
 * The ONLY KB-writing path in Phase 1. Requires: the suggestion belongs to
 * this tenant, is still active, and the owner supplied the answer text.
 * kbWriter is injected by the wiring layer (existing KB document pipeline);
 * it is called exactly once, only after every check passes. On success the
 * suggestion is marked applied and the cluster's open questions resolved.
 */
export async function approveKbSuggestion(
  db: QualityDb,
  input: {
    tenantId: string;
    suggestionId: string;
    ownerAnswer: string;
    kbWriter: KbWriter;
  },
): Promise<{ suggestionId: string; resolvedQuestions: number }> {
  if (!input.tenantId) throw new Error('approveKbSuggestion: tenantId is required');
  const answer = (input.ownerAnswer || '').trim();
  if (answer.length < 3) {
    throw new Error('approveKbSuggestion: owner answer is required — KB is never auto-filled');
  }
  assertOwnerAnswerSize(answer);
  if (typeof input.kbWriter !== 'function') {
    throw new Error('approveKbSuggestion: kbWriter is required');
  }
  const suggestion = db
    .prepare(`SELECT ${SUGGESTION_APPROVE_COLS} FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?`)
    .get(input.suggestionId, input.tenantId) as any;
  if (!suggestion) throw new Error('approveKbSuggestion: suggestion not found for tenant');
  if (suggestion.status !== 'active') {
    throw new Error(`approveKbSuggestion: suggestion is ${suggestion.status}, not active`);
  }
  const cluster = suggestion.cluster_id
    ? (db
        .prepare(`SELECT ${CLUSTER_DRAFT_COLS} FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?`)
        .get(suggestion.cluster_id, input.tenantId) as any)
    : null;
  const examples = suggestion.cluster_id
    ? capExampleQuestions(
        db
          .prepare(
            EXAMPLES_SQL,
          )
          .all(input.tenantId, suggestion.cluster_id) as any[],
      )
    : [];

  // Atomic claim BEFORE kbWriter: the read above is only for error
  // messages/title/examples. Two concurrent approves (double-click, two
  // tabs) both pass that read; exactly one wins this UPDATE, the loser
  // gets 'not active' and never reaches kbWriter (whose own dedupe is
  // check-then-write). A dismiss racing the claim likewise loses, so a
  // dismissed suggestion can never be flipped to applied behind the
  // owner. Status CHECK allows only active/applied/dismissed, so the
  // claim is 'applied' itself, reverted to 'active' if any post-claim
  // step throws (kbWriter plan limit, resolve bookkeeping) so the owner
  // can retry. A process crash mid-write
  // leaves 'applied' with the cluster still open — re-draftable, and no
  // duplicate KB document, which is the safer side to fail on.
  const claim = db
    .prepare(
      "UPDATE knowledge_suggestions SET status = 'applied' WHERE id = ? AND tenant_id = ? AND status = 'active'",
    )
    .run(input.suggestionId, input.tenantId);
  if (changesOf(claim) !== 1) {
    throw new Error('approveKbSuggestion: suggestion is no longer active, not active');
  }
  // kbWriter + resolve bookkeeping are ONE failure unit: if kbWriter
  // succeeds but resolving the cluster's open questions (or bumping
  // resolution_count) then fails, leaving the claim 'applied' strands
  // the suggestion — the owner cannot retry it (409 not-active), the
  // gap stays ranked open, and re-drafting mints a new suggestionId the
  // kbWriter dedupe cannot match, so a second approval duplicates the
  // KB document. Reverting to 'active' on ANY post-claim failure makes
  // the owner retry the SAME suggestionId; the production kbWriter
  // adapter dedupes on it, so the already-written answer is not
  // duplicated, and resolved_at IS NULL keeps the resolve idempotent.
  // (Narrow residue: if questions resolved but the resolution_count
  // bump failed, the retry resolves 0 more and that display stat
  // undercounts — preferable to a stranded suggestion/duplicate KB.)
  let resolvedQuestions = 0;
  try {
    await input.kbWriter({
      tenantId: input.tenantId,
      suggestionId: input.suggestionId,
      title: capSuggestionTitle(suggestion.title),
      answer,
      topic: capTopic(cluster?.topic) || 'general',
      exampleQuestions: examples,
    });
    if (suggestion.cluster_id) {
      // One bulk UPDATE, not SELECT-all + one UPDATE per open question: a
      // hot cluster can hold thousands of open rows and approve must stay
      // O(1) statements. resolved_at IS NULL keeps it idempotent/race-safe;
      // changesOf is the exact resolved count for resolution_count.
      const now = new Date().toISOString();
      const r = db
        .prepare(
          "UPDATE unanswered_questions SET resolved_at = ?, escalation_status = 'resolved' WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL",
        )
        .run(now, input.tenantId, suggestion.cluster_id);
      resolvedQuestions = changesOf(r);
      if (resolvedQuestions > 0) {
        db.prepare(
          'UPDATE unanswered_question_clusters SET resolution_count = COALESCE(resolution_count, 0) + ? WHERE id = ? AND tenant_id = ?',
        ).run(resolvedQuestions, suggestion.cluster_id, input.tenantId);
      }
    }
  } catch (err) {
    try {
      db.prepare(
        "UPDATE knowledge_suggestions SET status = 'active' WHERE id = ? AND tenant_id = ? AND status = 'applied'",
      ).run(input.suggestionId, input.tenantId);
    } catch { /* best effort — original error is the one that matters */ }
    throw err;
  }
  return { suggestionId: input.suggestionId, resolvedQuestions };
}

/** Dismiss a draft. Never touches the KB. Tenant-scoped. Only an ACTIVE
 *  suggestion can be dismissed: dismissing an applied one would rewrite
 *  history and make the gap re-draftable under a new suggestionId (the
 *  kbWriter dedupe could not catch the duplicate), and dismissing during
 *  an in-flight approve must lose to the approve claim. */
export function dismissKbSuggestion(db: QualityDb, tenantId: string, suggestionId: string): void {
  const r = db
    .prepare(
      "UPDATE knowledge_suggestions SET status = 'dismissed' WHERE id = ? AND tenant_id = ? AND status = 'active'",
    )
    .run(suggestionId, tenantId);
  if (changesOf(r) === 1) return;
  const suggestion = db
    .prepare('SELECT status FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?')
    .get(suggestionId, tenantId) as any;
  if (!suggestion) throw new Error('dismissKbSuggestion: suggestion not found for tenant');
  throw new Error(`dismissKbSuggestion: suggestion is ${suggestion.status}, not active`);
}

/** Minimal async surface (AsyncSqlDatabase from saas-core satisfies this).
 *  Production runs on the async Postgres pool, so the sync store above
 *  cannot be wired into chat.ts as-is — this mirror is the wiring-ready
 *  path. Same SQL, same per-vertical cluster topic, same tenant scoping. */
export interface QualityAsyncDb {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<unknown>;
  exec(sql: string): Promise<void>;
}

/** Async twin of the sync memo above: one in-flight DDL promise per db
 *  instance, shared by concurrent first calls (no DDL race between
 *  simultaneous first turns); evicted on failure so the next call
 *  retries instead of replaying a cached rejection forever. */
const schemaReadyAsync = new WeakMap<object, Promise<void>>();

export function ensureKnowledgeQualitySchemaAsync(db: QualityAsyncDb): Promise<void> {
  const existing = schemaReadyAsync.get(db);
  if (existing) return existing;
  const pending = (async () => {
    await db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_quality_turns (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      question TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'general',
      score INTEGER NOT NULL DEFAULT 100,
      flag_unavailable INTEGER NOT NULL DEFAULT 0,
      flag_decline_in_scope INTEGER NOT NULL DEFAULT 0,
      flag_wrong_price INTEGER NOT NULL DEFAULT 0,
      flag_leak INTEGER NOT NULL DEFAULT 0,
      is_knowledge_gap INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_quality_turns_tenant_created
      ON conversation_quality_turns(tenant_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_quality_turns_tenant_conversation
      ON conversation_quality_turns(tenant_id, conversation_id);
  `);
  })();
  schemaReadyAsync.set(db, pending);
  pending.catch(() => {
    if (schemaReadyAsync.get(db) === pending) schemaReadyAsync.delete(db);
  });
  return pending;
}

/**
 * Async-pool mirror of recordTurnQuality (production wiring path:
 * chat.ts calls it fire-and-forget via wiring.ts, flag default OFF). Identical semantics: quality row
 * always, gap capture only for owner-fixable gaps, cluster keyed by the
 * per-vertical topic, every statement tenant-scoped. Unlike
 * UnansweredQuestionRepository.captureAsync it does NOT re-derive the
 * generic topic — the vertical topic from classifyTurn is authoritative.
 */
export async function recordTurnQualityAsync(
  db: QualityAsyncDb,
  input: RecordTurnInput,
): Promise<RecordTurnResult> {
  assertRecordId('recordTurnQualityAsync', 'tenantId', input?.tenantId);
  assertRecordId('recordTurnQualityAsync', 'conversationId', input?.conversationId);
  await ensureKnowledgeQualitySchemaAsync(db);
  const signals = classifyTurn(input);
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO conversation_quality_turns
       (id, tenant_id, conversation_id, question, topic, score,
        flag_unavailable, flag_decline_in_scope, flag_wrong_price, flag_leak,
        is_knowledge_gap, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      input.conversationId,
      (typeof input.question === 'string' ? input.question : '').slice(0, 500),
      signals.topic,
      signals.score,
      signals.flags.unavailable ? 1 : 0,
      signals.flags.declineInScope ? 1 : 0,
      signals.flags.wrongPrice ? 1 : 0,
      signals.flags.leak ? 1 : 0,
      signals.isKnowledgeGap ? 1 : 0,
      now,
    ],
  );

  let gapQuestionId: string | null = null;
  if (signals.isKnowledgeGap) {
    const question = (typeof input.question === 'string' ? input.question : '').slice(0, 500);
    const confidence = signals.gapReason === 'decline_in_scope' ? 0.2 : 0.1;
    // Partial-write compensation — see the sync twin for the rationale:
    // no transaction wrapper on the async pool interface, so on cluster/
    // question failure reset the quality row's gap flag, undo the
    // cluster change, and rethrow the original error.
    let existingCluster: any = null;
    let createdClusterId: string | null = null;
    let clusterIncremented = false;
    try {
      existingCluster = await db.get<any>(
        'SELECT id, occurrence_count, avg_confidence, last_occurrence_at FROM unanswered_question_clusters WHERE tenant_id = ? AND topic = ?',
        [input.tenantId, signals.topic],
      );
      let clusterId: string;
      if (existingCluster) {
        await db.run(
          'UPDATE unanswered_question_clusters SET occurrence_count = occurrence_count + 1, avg_confidence = (COALESCE(avg_confidence, 0) * occurrence_count + ?) / (occurrence_count + 1), last_occurrence_at = ? WHERE id = ? AND tenant_id = ?',
          [confidence, now, existingCluster.id, input.tenantId],
        );
        clusterIncremented = true;
        clusterId = existingCluster.id;
      } else {
        clusterId = randomUUID();
        await db.run(
          'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
          [clusterId, input.tenantId, signals.topic, question.slice(0, 200), confidence, now, now],
        );
        createdClusterId = clusterId;
      }
      gapQuestionId = randomUUID();
      await db.run(
        'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [gapQuestionId, input.tenantId, input.conversationId, question, confidence, 'unanswered', 'none', clusterId, now],
      );
    } catch (err) {
      gapQuestionId = null;
      try {
        await db.run(
          'UPDATE conversation_quality_turns SET is_knowledge_gap = 0 WHERE id = ? AND tenant_id = ?',
          [id, input.tenantId],
        );
      } catch { /* best effort — original error is the one that matters */ }
      try {
        if (createdClusterId) {
          await db.run(
            `DELETE FROM unanswered_question_clusters
              WHERE id = ? AND tenant_id = ?
                AND NOT EXISTS (SELECT 1 FROM unanswered_questions WHERE cluster_id = ?)`,
            [createdClusterId, input.tenantId, createdClusterId],
          );
        } else if (clusterIncremented && existingCluster) {
          await db.run(
            'UPDATE unanswered_question_clusters SET occurrence_count = ?, avg_confidence = ?, last_occurrence_at = ? WHERE id = ? AND tenant_id = ?',
            [
              existingCluster.occurrence_count,
              existingCluster.avg_confidence,
              existingCluster.last_occurrence_at,
              existingCluster.id,
              input.tenantId,
            ],
          );
        }
      } catch { /* best effort */ }
      throw err;
    }
  }
  return { signals, qualityTurnId: id, gapQuestionId };
}

/** Feature flag for wiring (default OFF). Wiring layer must check this
 *  before recording turns or mounting routes, so the slice can ship dark
 *  and be enabled per-environment only after the sell-ready gates pass.
 *  Same opt-in spellings as BURFLOW_ASYNC_DB_POOL. */
export function knowledgeQualityEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const v = (env.BURFLOW_KNOWLEDGE_QUALITY || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/** Async mirror of rankedKnowledgeGaps (dashboard read path on the
 *  production pool). Identical ranking + tenant scoping. */
export async function rankedKnowledgeGapsPageAsync(
  db: QualityAsyncDb,
  tenantId: string,
  opts: { limit?: number; now?: Date } = {},
): Promise<RankedKnowledgeGapsPage> {
  if (!tenantId) throw new Error('rankedKnowledgeGapsAsync: tenantId is required');
  const limit = clampBoundedInt(opts.limit, 20, 1, 100);
  const nowMs = (opts.now ?? new Date()).getTime();
  const clusters = await db.query<any>(RANKED_GAPS_SQL, [tenantId, RANKED_GAP_CANDIDATE_MAX]);
  const totalOpenClusters = clusters.length < RANKED_GAP_CANDIDATE_MAX
    ? clusters.length
    : Number((await db.get<any>(RANKED_GAPS_TOTAL_SQL, [tenantId]))?.total) || clusters.length;
  // Rank first, examples only for the returned page (see sync twin: the
  // per-cluster examples query before slicing was an unbounded N+1).
  const ranked = clusters.map((row) => toRankedGap(row, nowMs));
  ranked.sort((a, b) => b.rankScore - a.rankScore || b.openCount - a.openCount);
  const page = ranked.slice(0, limit);
  if (page.length > 0) {
    const examples = await db.query<any>(gapExamplesPageSql(page.length), [
      tenantId,
      ...page.map((gap) => gap.clusterId),
    ]);
    applyGapExamplesPage(page, examples);
  }
  return toGapsPage(page, clusters.length, totalOpenClusters, limit);
}

export async function rankedKnowledgeGapsAsync(
  db: QualityAsyncDb,
  tenantId: string,
  opts: { limit?: number; now?: Date } = {},
): Promise<RankedKnowledgeGap[]> {
  return (await rankedKnowledgeGapsPageAsync(db, tenantId, opts)).gaps;
}

function toConversationQuality(
  conversationId: string,
  row: any,
): ConversationQuality | null {
  if (!row || Number(row.turns) === 0) return null;
  return {
    conversationId: String(conversationId ?? '').slice(0, GAP_ID_MAX),
    turnCount: Number(row.turns),
    score: Math.round(Number(row.avg_score)),
    flags: {
      unavailable: Number(row.unavailable),
      declineInScope: Number(row.decline_in_scope),
      wrongPrice: Number(row.wrong_price),
      leak: Number(row.leak),
    },
    knowledgeGapTurns: Number(row.gaps),
  };
}

const CONVERSATION_QUALITY_SQL = `SELECT COUNT(*) AS turns, COALESCE(AVG(score), 0) AS avg_score,
            COALESCE(SUM(flag_unavailable), 0) AS unavailable,
            COALESCE(SUM(flag_decline_in_scope), 0) AS decline_in_scope,
            COALESCE(SUM(flag_wrong_price), 0) AS wrong_price,
            COALESCE(SUM(flag_leak), 0) AS leak,
            COALESCE(SUM(is_knowledge_gap), 0) AS gaps
       FROM conversation_quality_turns
      WHERE tenant_id = ? AND conversation_id = ?`;

/** Async mirror of conversationQuality. Null for another tenant's chat. */
export async function conversationQualityAsync(
  db: QualityAsyncDb,
  tenantId: string,
  conversationId: string,
): Promise<ConversationQuality | null> {
  await ensureKnowledgeQualitySchemaAsync(db);
  const row = await db.get<any>(CONVERSATION_QUALITY_SQL, [tenantId, conversationId]);
  return toConversationQuality(conversationId, row);
}

/** Async mirror of qualitySummary (weekly dashboard summary). */
export async function qualitySummaryAsync(
  db: QualityAsyncDb,
  tenantId: string,
  opts: { days?: number; worstLimit?: number; now?: Date } = {},
): Promise<QualitySummary> {
  if (!tenantId) throw new Error('qualitySummaryAsync: tenantId is required');
  await ensureKnowledgeQualitySchemaAsync(db);
  const days = clampBoundedInt(opts.days, 7, 1, 90);
  const since = new Date((opts.now ?? new Date()).getTime() - days * 86_400_000).toISOString();
  const row = await db.get<any>(
    `SELECT COUNT(*) AS turns,
            COUNT(DISTINCT conversation_id) AS conversations,
            COALESCE(AVG(score), 0) AS avg_score,
            COALESCE(SUM(flag_unavailable), 0) AS unavailable,
            COALESCE(SUM(flag_decline_in_scope), 0) AS decline_in_scope,
            COALESCE(SUM(flag_wrong_price), 0) AS wrong_price,
            COALESCE(SUM(flag_leak), 0) AS leak,
            COALESCE(SUM(is_knowledge_gap), 0) AS gaps
       FROM conversation_quality_turns
      WHERE tenant_id = ? AND created_at >= ?`,
    [tenantId, since],
  );
  const worstLimit = clampBoundedInt(opts.worstLimit, 10, 1, 50);
  const worstRows = await db.query<any>(WORST_CONVERSATIONS_SQL, [
    tenantId,
    since,
    worstLimit,
  ]);
  const worstConversations = worstRows
    .map((r) => toConversationQuality(r.conversation_id, r))
    .filter((c): c is ConversationQuality => c !== null);
  return {
    tenantId,
    days,
    turnCount: Number(row?.turns) || 0,
    conversationCount: Number(row?.conversations) || 0,
    avgScore: Math.round(Number(row?.avg_score) || 0),
    flags: {
      unavailable: Number(row?.unavailable) || 0,
      declineInScope: Number(row?.decline_in_scope) || 0,
      wrongPrice: Number(row?.wrong_price) || 0,
      leak: Number(row?.leak) || 0,
    },
    knowledgeGapTurns: Number(row?.gaps) || 0,
    worstConversations,
    worstLimit,
    worstConversationsTruncated: (Number(row?.conversations) || 0) > worstConversations.length,
  };
}

/** Async mirror of draftKbSuggestion. Writes only the suggestion row. */
export async function draftKbSuggestionAsync(
  db: QualityAsyncDb,
  tenantId: string,
  clusterId: string,
): Promise<KbSuggestionDraft> {
  if (!tenantId) throw new Error('draftKbSuggestionAsync: tenantId is required');
  const cluster = await db.get<any>(
    `SELECT ${CLUSTER_DRAFT_COLS} FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?`,
    [clusterId, tenantId],
  );
  if (!cluster) throw new Error('draftKbSuggestionAsync: cluster not found for tenant');
  const topic = capTopic(cluster.topic);
  const examples = capExampleQuestions(
    await db.query<any>(
      EXAMPLES_SQL,
      [tenantId, clusterId],
    ),
  );
  const existing = await db.get<any>(
    `SELECT ${SUGGESTION_DRAFT_COLS} FROM knowledge_suggestions
      WHERE tenant_id = ? AND cluster_id = ? AND status = 'active'
      ORDER BY created_at ASC, id ASC LIMIT 1`,
    [tenantId, clusterId],
  );
  if (existing) {
    return {
      suggestionId: existing.id,
      clusterId,
      topic,
      title: capSuggestionTitle(existing.title),
      description: capSuggestionDescription(existing.description),
      exampleQuestions: examples,
      status: 'active',
    };
  }
  const title = capSuggestionTitle(`Answer "${topic}" questions in your knowledge base`);
  const description = capSuggestionDescription(
    `Visitors asked about "${topic}" and the agent could not answer. ` +
      (examples.length ? `Examples: ${examples.map((q) => `"${q}"`).join(' ')} ` : '') +
      'Write the answer once and approve it to add it to your knowledge base. Nothing is added without your approval.',
  );
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO knowledge_suggestions
       (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, status, occurrence_count, created_at)
     VALUES (?, ?, ?, 'update_faq', ?, ?, ?, 'active', ?, ?)`,
    [
      id,
      tenantId,
      clusterId,
      title,
      description,
      Number(cluster.occurrence_count) || examples.length,
      Number(cluster.occurrence_count) || examples.length,
      now,
    ],
  );
  // Concurrent drafts both pass the existing-check above and both insert.
  // Converge deterministically: the earliest active suggestion (created_at,
  // id tiebreak — both racers compute the same winner) survives; the loser
  // deletes its own still-active row and returns the winner, so one cluster
  // never carries two active suggestions an owner could approve twice under
  // different suggestionIds. If our row was already claimed (applied) in the
  // meantime the guarded delete touches nothing and we return our own draft.
  // LIMIT 1: only the earliest active (the winner) is ever read, so a
  // cluster carrying many duplicate active rows must not pull them all.
  const actives = await db.query<any>(
    `SELECT ${SUGGESTION_DRAFT_COLS} FROM knowledge_suggestions
      WHERE tenant_id = ? AND cluster_id = ? AND status = 'active'
      ORDER BY created_at ASC, id ASC LIMIT 1`,
    [tenantId, clusterId],
  );
  const winner = actives[0];
  if (winner && winner.id !== id) {
    const removed = await db.run(
      "DELETE FROM knowledge_suggestions WHERE id = ? AND tenant_id = ? AND status = 'active'",
      [id, tenantId],
    );
    if (changesOf(removed) === 1) {
      return {
        suggestionId: winner.id,
        clusterId,
        topic,
        title: capSuggestionTitle(winner.title),
        description: capSuggestionDescription(winner.description),
        exampleQuestions: examples,
        status: 'active',
      };
    }
  }
  return { suggestionId: id, clusterId, topic, title, description, exampleQuestions: examples, status: 'active' };
}

/** Async mirror of approveKbSuggestion — still the ONLY KB-writing path,
 *  still owner-answer + injected kbWriter or it throws and writes nothing. */
export async function approveKbSuggestionAsync(
  db: QualityAsyncDb,
  input: { tenantId: string; suggestionId: string; ownerAnswer: string; kbWriter: KbWriter },
): Promise<{ suggestionId: string; resolvedQuestions: number }> {
  if (!input.tenantId) throw new Error('approveKbSuggestionAsync: tenantId is required');
  const answer = (input.ownerAnswer || '').trim();
  if (answer.length < 3) {
    throw new Error('approveKbSuggestionAsync: owner answer is required — KB is never auto-filled');
  }
  assertOwnerAnswerSize(answer);
  if (typeof input.kbWriter !== 'function') {
    throw new Error('approveKbSuggestionAsync: kbWriter is required');
  }
  const suggestion = await db.get<any>(
    `SELECT ${SUGGESTION_APPROVE_COLS} FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?`,
    [input.suggestionId, input.tenantId],
  );
  if (!suggestion) throw new Error('approveKbSuggestionAsync: suggestion not found for tenant');
  if (suggestion.status !== 'active') {
    throw new Error(`approveKbSuggestionAsync: suggestion is ${suggestion.status}, not active`);
  }
  const cluster = suggestion.cluster_id
    ? await db.get<any>(
        `SELECT ${CLUSTER_DRAFT_COLS} FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?`,
        [suggestion.cluster_id, input.tenantId],
      )
    : null;
  const examples = suggestion.cluster_id
    ? capExampleQuestions(
        await db.query<any>(
          EXAMPLES_SQL,
          [input.tenantId, suggestion.cluster_id],
        ),
      )
    : [];
  // Atomic claim before kbWriter — see approveKbSuggestion for the full
  // rationale (concurrent approve/dismiss, revert on kbWriter failure).
  const claim = await db.run(
    "UPDATE knowledge_suggestions SET status = 'applied' WHERE id = ? AND tenant_id = ? AND status = 'active'",
    [input.suggestionId, input.tenantId],
  );
  if (changesOf(claim) !== 1) {
    throw new Error('approveKbSuggestionAsync: suggestion is no longer active, not active');
  }
  // kbWriter + resolve bookkeeping are one failure unit — see the sync
  // twin: any post-claim failure reverts to 'active' so the owner
  // retries the same suggestionId (kbWriter dedupe) instead of the
  // suggestion stranding 'applied' with the gap open.
  let resolvedQuestions = 0;
  try {
    await input.kbWriter({
      tenantId: input.tenantId,
      suggestionId: input.suggestionId,
      title: capSuggestionTitle(suggestion.title),
      answer,
      topic: capTopic(cluster?.topic) || 'general',
      exampleQuestions: examples,
    });
    if (suggestion.cluster_id) {
      // One bulk UPDATE (see sync twin) — O(1) statements however many
      // open questions the cluster holds.
      const now = new Date().toISOString();
      const r = await db.run(
        "UPDATE unanswered_questions SET resolved_at = ?, escalation_status = 'resolved' WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL",
        [now, input.tenantId, suggestion.cluster_id],
      );
      resolvedQuestions = changesOf(r);
      if (resolvedQuestions > 0) {
        await db.run(
          'UPDATE unanswered_question_clusters SET resolution_count = COALESCE(resolution_count, 0) + ? WHERE id = ? AND tenant_id = ?',
          [resolvedQuestions, suggestion.cluster_id, input.tenantId],
        );
      }
    }
  } catch (err) {
    try {
      await db.run(
        "UPDATE knowledge_suggestions SET status = 'active' WHERE id = ? AND tenant_id = ? AND status = 'applied'",
        [input.suggestionId, input.tenantId],
      );
    } catch { /* best effort — original error is the one that matters */ }
    throw err;
  }
  return { suggestionId: input.suggestionId, resolvedQuestions };
}

/** Async mirror of dismissKbSuggestion — active-only, never touches KB. */
export async function dismissKbSuggestionAsync(
  db: QualityAsyncDb,
  tenantId: string,
  suggestionId: string,
): Promise<void> {
  const r = await db.run(
    "UPDATE knowledge_suggestions SET status = 'dismissed' WHERE id = ? AND tenant_id = ? AND status = 'active'",
    [suggestionId, tenantId],
  );
  if (changesOf(r) === 1) return;
  const suggestion = await db.get<any>(
    'SELECT status FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?',
    [suggestionId, tenantId],
  );
  if (!suggestion) throw new Error('dismissKbSuggestionAsync: suggestion not found for tenant');
  throw new Error(`dismissKbSuggestionAsync: suggestion is ${suggestion.status}, not active`);
}
