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
import { UnansweredQuestionRepository } from '@conversation-engine/saas-core';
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
 *  migration is applied in production. */
export function ensureKnowledgeQualitySchema(db: QualityDb): void {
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
  if (!input.tenantId) throw new Error('recordTurnQuality: tenantId is required');
  if (!input.conversationId) throw new Error('recordTurnQuality: conversationId is required');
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
    (input.question || '').slice(0, 500),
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
    const question = (input.question || '').slice(0, 500);
    const confidence = signals.gapReason === 'decline_in_scope' ? 0.2 : 0.1;
    const existingCluster = db
      .prepare('SELECT * FROM unanswered_question_clusters WHERE tenant_id = ? AND topic = ?')
      .get(input.tenantId, signals.topic) as any;
    let clusterId: string;
    if (existingCluster) {
      db.prepare(
        'UPDATE unanswered_question_clusters SET occurrence_count = occurrence_count + 1, avg_confidence = (avg_confidence + ?) / 2, last_occurrence_at = ? WHERE id = ? AND tenant_id = ?',
      ).run(confidence, now, existingCluster.id, input.tenantId);
      clusterId = existingCluster.id;
    } else {
      clusterId = randomUUID();
      db.prepare(
        'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
      ).run(clusterId, input.tenantId, signals.topic, question.slice(0, 200), confidence, now, now);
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
}

/**
 * Owner's ranked knowledge-gap list: most-asked unresolved topics first,
 * recent activity breaks ties upward. Tenant-scoped; example questions come
 * only from this tenant's own unresolved rows.
 */
export function rankedKnowledgeGaps(
  db: QualityDb,
  tenantId: string,
  opts: { limit?: number; now?: Date } = {},
): RankedKnowledgeGap[] {
  if (!tenantId) throw new Error('rankedKnowledgeGaps: tenantId is required');
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const nowMs = (opts.now ?? new Date()).getTime();
  const clusters = db
    .prepare(
      `SELECT c.id AS cluster_id, c.topic AS topic,
              COUNT(q.id) AS total_count,
              SUM(CASE WHEN q.resolved_at IS NULL THEN 1 ELSE 0 END) AS open_count,
              MAX(q.created_at) AS last_seen_at
         FROM unanswered_question_clusters c
         JOIN unanswered_questions q
           ON q.cluster_id = c.id AND q.tenant_id = c.tenant_id
        WHERE c.tenant_id = ?
        GROUP BY c.id, c.topic
       HAVING SUM(CASE WHEN q.resolved_at IS NULL THEN 1 ELSE 0 END) > 0`,
    )
    .all(tenantId) as any[];

  const ranked = clusters.map((row) => {
    const openCount = Number(row.open_count) || 0;
    const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN;
    const ageDays = Number.isFinite(lastSeenMs)
      ? Math.max(0, (nowMs - lastSeenMs) / 86_400_000)
      : 30;
    // Recency weight decays over ~2 weeks; frequency dominates.
    const rankScore = openCount * (1 + 1 / (1 + ageDays / 7));
    const examples = db
      .prepare(
        `SELECT question FROM unanswered_questions
          WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL
          ORDER BY created_at DESC LIMIT 3`,
      )
      .all(tenantId, row.cluster_id) as any[];
    return {
      clusterId: row.cluster_id,
      topic: row.topic,
      openCount,
      totalCount: Number(row.total_count) || 0,
      lastSeenAt: row.last_seen_at || null,
      rankScore: Math.round(rankScore * 100) / 100,
      exampleQuestions: examples.map((e) => e.question),
    } as RankedKnowledgeGap;
  });

  ranked.sort((a, b) => b.rankScore - a.rankScore || b.openCount - a.openCount);
  return ranked.slice(0, limit);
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
    conversationId,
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
}

/** Weekly summary for the dashboard. Tenant-scoped throughout. */
export function qualitySummary(
  db: QualityDb,
  tenantId: string,
  opts: { days?: number; worstLimit?: number; now?: Date } = {},
): QualitySummary {
  if (!tenantId) throw new Error('qualitySummary: tenantId is required');
  ensureKnowledgeQualitySchema(db);
  const days = Math.min(Math.max(opts.days ?? 7, 1), 90);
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

  const worstRows = db
    .prepare(
      `SELECT conversation_id FROM conversation_quality_turns
        WHERE tenant_id = ? AND created_at >= ?
        GROUP BY conversation_id
        ORDER BY AVG(score) ASC, COUNT(*) DESC
        LIMIT ?`,
    )
    .all(tenantId, since, Math.min(Math.max(opts.worstLimit ?? 10, 1), 50)) as any[];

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
    worstConversations: worstRows
      .map((r) => conversationQuality(db, tenantId, r.conversation_id))
      .filter((c): c is ConversationQuality => c !== null),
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
    .prepare('SELECT * FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?')
    .get(clusterId, tenantId) as any;
  if (!cluster) throw new Error('draftKbSuggestion: cluster not found for tenant');

  const examples = (
    db
      .prepare(
        `SELECT question FROM unanswered_questions
          WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL
          ORDER BY created_at DESC LIMIT 3`,
      )
      .all(tenantId, clusterId) as any[]
  ).map((e) => e.question as string);

  const existing = db
    .prepare(
      `SELECT * FROM knowledge_suggestions
        WHERE tenant_id = ? AND cluster_id = ? AND status = 'active'
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(tenantId, clusterId) as any;
  if (existing) {
    return {
      suggestionId: existing.id,
      clusterId,
      topic: cluster.topic,
      title: existing.title,
      description: existing.description || '',
      exampleQuestions: examples,
      status: 'active',
    };
  }

  const title = `Answer "${cluster.topic}" questions in your knowledge base`;
  const description =
    `Visitors asked about "${cluster.topic}" and the agent could not answer. ` +
    (examples.length
      ? `Examples: ${examples.map((q) => `"${q}"`).join(' ')} `
      : '') +
    'Write the answer once and approve it to add it to your knowledge base. Nothing is added without your approval.';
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
    topic: cluster.topic,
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
  if (typeof input.kbWriter !== 'function') {
    throw new Error('approveKbSuggestion: kbWriter is required');
  }
  const suggestion = db
    .prepare('SELECT * FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?')
    .get(input.suggestionId, input.tenantId) as any;
  if (!suggestion) throw new Error('approveKbSuggestion: suggestion not found for tenant');
  if (suggestion.status !== 'active') {
    throw new Error(`approveKbSuggestion: suggestion is ${suggestion.status}, not active`);
  }
  const cluster = suggestion.cluster_id
    ? (db
        .prepare('SELECT * FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?')
        .get(suggestion.cluster_id, input.tenantId) as any)
    : null;
  const examples = suggestion.cluster_id
    ? (
        db
          .prepare(
            `SELECT question FROM unanswered_questions
              WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL
              ORDER BY created_at DESC LIMIT 3`,
          )
          .all(input.tenantId, suggestion.cluster_id) as any[]
      ).map((e) => e.question as string)
    : [];

  await input.kbWriter({
    tenantId: input.tenantId,
    suggestionId: input.suggestionId,
    title: suggestion.title,
    answer,
    topic: cluster?.topic || 'general',
    exampleQuestions: examples,
  });

  db.prepare("UPDATE knowledge_suggestions SET status = 'applied' WHERE id = ? AND tenant_id = ?").run(
    input.suggestionId,
    input.tenantId,
  );
  let resolvedQuestions = 0;
  if (suggestion.cluster_id) {
    const open = db
      .prepare(
        `SELECT id FROM unanswered_questions
          WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL`,
      )
      .all(input.tenantId, suggestion.cluster_id) as any[];
    const now = new Date().toISOString();
    for (const q of open) {
      db.prepare(
        "UPDATE unanswered_questions SET resolved_at = ?, escalation_status = 'resolved' WHERE id = ? AND tenant_id = ?",
      ).run(now, q.id, input.tenantId);
      resolvedQuestions += 1;
    }
    if (resolvedQuestions > 0) {
      db.prepare(
        'UPDATE unanswered_question_clusters SET resolution_count = COALESCE(resolution_count, 0) + ? WHERE id = ? AND tenant_id = ?',
      ).run(resolvedQuestions, suggestion.cluster_id, input.tenantId);
    }
  }
  return { suggestionId: input.suggestionId, resolvedQuestions };
}

/** Dismiss a draft. Never touches the KB. Tenant-scoped. */
export function dismissKbSuggestion(db: QualityDb, tenantId: string, suggestionId: string): void {
  const suggestion = db
    .prepare('SELECT id FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?')
    .get(suggestionId, tenantId) as any;
  if (!suggestion) throw new Error('dismissKbSuggestion: suggestion not found for tenant');
  db.prepare("UPDATE knowledge_suggestions SET status = 'dismissed' WHERE id = ? AND tenant_id = ?").run(
    suggestionId,
    tenantId,
  );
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

export async function ensureKnowledgeQualitySchemaAsync(db: QualityAsyncDb): Promise<void> {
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
}

/**
 * Async-pool mirror of recordTurnQuality (production wiring path, still
 * UNWIRED until ship approval + gates). Identical semantics: quality row
 * always, gap capture only for owner-fixable gaps, cluster keyed by the
 * per-vertical topic, every statement tenant-scoped. Unlike
 * UnansweredQuestionRepository.captureAsync it does NOT re-derive the
 * generic topic — the vertical topic from classifyTurn is authoritative.
 */
export async function recordTurnQualityAsync(
  db: QualityAsyncDb,
  input: RecordTurnInput,
): Promise<RecordTurnResult> {
  if (!input.tenantId) throw new Error('recordTurnQualityAsync: tenantId is required');
  if (!input.conversationId) throw new Error('recordTurnQualityAsync: conversationId is required');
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
      (input.question || '').slice(0, 500),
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
    const question = (input.question || '').slice(0, 500);
    const confidence = signals.gapReason === 'decline_in_scope' ? 0.2 : 0.1;
    const existingCluster = await db.get<any>(
      'SELECT * FROM unanswered_question_clusters WHERE tenant_id = ? AND topic = ?',
      [input.tenantId, signals.topic],
    );
    let clusterId: string;
    if (existingCluster) {
      await db.run(
        'UPDATE unanswered_question_clusters SET occurrence_count = occurrence_count + 1, avg_confidence = (avg_confidence + ?) / 2, last_occurrence_at = ? WHERE id = ? AND tenant_id = ?',
        [confidence, now, existingCluster.id, input.tenantId],
      );
      clusterId = existingCluster.id;
    } else {
      clusterId = randomUUID();
      await db.run(
        'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
        [clusterId, input.tenantId, signals.topic, question.slice(0, 200), confidence, now, now],
      );
    }
    gapQuestionId = randomUUID();
    await db.run(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [gapQuestionId, input.tenantId, input.conversationId, question, confidence, 'unanswered', 'none', clusterId, now],
    );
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
export async function rankedKnowledgeGapsAsync(
  db: QualityAsyncDb,
  tenantId: string,
  opts: { limit?: number; now?: Date } = {},
): Promise<RankedKnowledgeGap[]> {
  if (!tenantId) throw new Error('rankedKnowledgeGapsAsync: tenantId is required');
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const nowMs = (opts.now ?? new Date()).getTime();
  const clusters = await db.query<any>(
    `SELECT c.id AS cluster_id, c.topic AS topic,
            COUNT(q.id) AS total_count,
            SUM(CASE WHEN q.resolved_at IS NULL THEN 1 ELSE 0 END) AS open_count,
            MAX(q.created_at) AS last_seen_at
       FROM unanswered_question_clusters c
       JOIN unanswered_questions q
         ON q.cluster_id = c.id AND q.tenant_id = c.tenant_id
      WHERE c.tenant_id = ?
      GROUP BY c.id, c.topic
     HAVING SUM(CASE WHEN q.resolved_at IS NULL THEN 1 ELSE 0 END) > 0`,
    [tenantId],
  );
  const ranked: RankedKnowledgeGap[] = [];
  for (const row of clusters) {
    const openCount = Number(row.open_count) || 0;
    const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN;
    const ageDays = Number.isFinite(lastSeenMs)
      ? Math.max(0, (nowMs - lastSeenMs) / 86_400_000)
      : 30;
    const rankScore = openCount * (1 + 1 / (1 + ageDays / 7));
    const examples = await db.query<any>(
      `SELECT question FROM unanswered_questions
        WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL
        ORDER BY created_at DESC LIMIT 3`,
      [tenantId, row.cluster_id],
    );
    ranked.push({
      clusterId: row.cluster_id,
      topic: row.topic,
      openCount,
      totalCount: Number(row.total_count) || 0,
      lastSeenAt: row.last_seen_at || null,
      rankScore: Math.round(rankScore * 100) / 100,
      exampleQuestions: examples.map((e) => e.question),
    });
  }
  ranked.sort((a, b) => b.rankScore - a.rankScore || b.openCount - a.openCount);
  return ranked.slice(0, limit);
}

function toConversationQuality(
  conversationId: string,
  row: any,
): ConversationQuality | null {
  if (!row || Number(row.turns) === 0) return null;
  return {
    conversationId,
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
  const days = Math.min(Math.max(opts.days ?? 7, 1), 90);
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
  const worstRows = await db.query<any>(
    `SELECT conversation_id FROM conversation_quality_turns
      WHERE tenant_id = ? AND created_at >= ?
      GROUP BY conversation_id
      ORDER BY AVG(score) ASC, COUNT(*) DESC
      LIMIT ?`,
    [tenantId, since, Math.min(Math.max(opts.worstLimit ?? 10, 1), 50)],
  );
  const worstConversations: ConversationQuality[] = [];
  for (const r of worstRows) {
    const c = await conversationQualityAsync(db, tenantId, r.conversation_id);
    if (c !== null) worstConversations.push(c);
  }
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
    'SELECT * FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?',
    [clusterId, tenantId],
  );
  if (!cluster) throw new Error('draftKbSuggestionAsync: cluster not found for tenant');
  const examples = (
    await db.query<any>(
      `SELECT question FROM unanswered_questions
        WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL
        ORDER BY created_at DESC LIMIT 3`,
      [tenantId, clusterId],
    )
  ).map((e) => e.question as string);
  const existing = await db.get<any>(
    `SELECT * FROM knowledge_suggestions
      WHERE tenant_id = ? AND cluster_id = ? AND status = 'active'
      ORDER BY created_at DESC LIMIT 1`,
    [tenantId, clusterId],
  );
  if (existing) {
    return {
      suggestionId: existing.id,
      clusterId,
      topic: cluster.topic,
      title: existing.title,
      description: existing.description || '',
      exampleQuestions: examples,
      status: 'active',
    };
  }
  const title = `Answer "${cluster.topic}" questions in your knowledge base`;
  const description =
    `Visitors asked about "${cluster.topic}" and the agent could not answer. ` +
    (examples.length ? `Examples: ${examples.map((q) => `"${q}"`).join(' ')} ` : '') +
    'Write the answer once and approve it to add it to your knowledge base. Nothing is added without your approval.';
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
  return { suggestionId: id, clusterId, topic: cluster.topic, title, description, exampleQuestions: examples, status: 'active' };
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
  if (typeof input.kbWriter !== 'function') {
    throw new Error('approveKbSuggestionAsync: kbWriter is required');
  }
  const suggestion = await db.get<any>(
    'SELECT * FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?',
    [input.suggestionId, input.tenantId],
  );
  if (!suggestion) throw new Error('approveKbSuggestionAsync: suggestion not found for tenant');
  if (suggestion.status !== 'active') {
    throw new Error(`approveKbSuggestionAsync: suggestion is ${suggestion.status}, not active`);
  }
  const cluster = suggestion.cluster_id
    ? await db.get<any>(
        'SELECT * FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?',
        [suggestion.cluster_id, input.tenantId],
      )
    : null;
  const examples = suggestion.cluster_id
    ? (
        await db.query<any>(
          `SELECT question FROM unanswered_questions
            WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL
            ORDER BY created_at DESC LIMIT 3`,
          [input.tenantId, suggestion.cluster_id],
        )
      ).map((e) => e.question as string)
    : [];
  await input.kbWriter({
    tenantId: input.tenantId,
    suggestionId: input.suggestionId,
    title: suggestion.title,
    answer,
    topic: cluster?.topic || 'general',
    exampleQuestions: examples,
  });
  await db.run("UPDATE knowledge_suggestions SET status = 'applied' WHERE id = ? AND tenant_id = ?", [
    input.suggestionId,
    input.tenantId,
  ]);
  let resolvedQuestions = 0;
  if (suggestion.cluster_id) {
    const open = await db.query<any>(
      `SELECT id FROM unanswered_questions
        WHERE tenant_id = ? AND cluster_id = ? AND resolved_at IS NULL`,
      [input.tenantId, suggestion.cluster_id],
    );
    const now = new Date().toISOString();
    for (const q of open) {
      await db.run(
        "UPDATE unanswered_questions SET resolved_at = ?, escalation_status = 'resolved' WHERE id = ? AND tenant_id = ?",
        [now, q.id, input.tenantId],
      );
      resolvedQuestions += 1;
    }
    if (resolvedQuestions > 0) {
      await db.run(
        'UPDATE unanswered_question_clusters SET resolution_count = COALESCE(resolution_count, 0) + ? WHERE id = ? AND tenant_id = ?',
        [resolvedQuestions, suggestion.cluster_id, input.tenantId],
      );
    }
  }
  return { suggestionId: input.suggestionId, resolvedQuestions };
}

/** Async mirror of dismissKbSuggestion. Never touches the KB. */
export async function dismissKbSuggestionAsync(
  db: QualityAsyncDb,
  tenantId: string,
  suggestionId: string,
): Promise<void> {
  const suggestion = await db.get<any>(
    'SELECT id FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?',
    [suggestionId, tenantId],
  );
  if (!suggestion) throw new Error('dismissKbSuggestionAsync: suggestion not found for tenant');
  await db.run("UPDATE knowledge_suggestions SET status = 'dismissed' WHERE id = ? AND tenant_id = ?", [
    suggestionId,
    tenantId,
  ]);
}
