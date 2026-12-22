/**
 * Team 8 — P0 Phase 1 count-size audit (2026-12-22, wired-dark, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF).
 *
 * Per-row sizes are capped (371d311), but row COUNT was unbounded on the
 * same owner-facing paths:
 *  1. UnansweredQuestionRepository.listByTenant returned every row
 *     (live admin GET /unanswered; frontend renders the whole array).
 *  2. UnansweredQuestionClusterRepository.listByTenant returned every
 *     cluster (GET /unanswered/clusters).
 *  3. KnowledgeSuggestionRepository.listByTenant returned every
 *     suggestion (GET /knowledge/suggestions).
 *  4. generateFromClusters iterated every cluster with a per-cluster
 *     existence query + create (unbounded writes in one POST) and
 *     returned every created suggestion.
 * A tenant with years of gaps (or an admin-record loop) makes each of
 * these an unbounded response / unbounded work in one request.
 * Fix: one bounded page everywhere — lists default+hard-cap 500
 * (INSIGHTS_SCAN_LIMIT / findBySessions precedent), top rows retained
 * by the existing ORDER BY (newest / occurrence / impact), optional
 * limit/offset clamped NaN-safe so internal callers can page (the
 * knowledge.ts duplicate-resolve scan must still see every unresolved
 * row, page by page, or duplicates past the cap stay open).
 * generateFromClusters creates at most 100 per call (ranked-gaps max
 * precedent) and selects clusters WITHOUT an active suggestion in SQL,
 * so repeat calls progress to lower clusters instead of re-scanning
 * the same already-suggested top rows forever.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createDatabase,
  UnansweredQuestionRepository,
  UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository,
} from '@conversation-engine/saas-core';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const NOW = '2026-12-22T10:32:00.000Z';
const LIST_MAX = 500;
const GENERATE_MAX = 100;
let db: any;

function seedTenant(id: string) {
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, NOW, NOW);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, NOW, NOW);
}

function seedCluster(id: string, occurrence: number, tenantId = TENANT_A) {
  db.prepare(
    `INSERT INTO unanswered_question_clusters
       (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
     VALUES (?, ?, ?, 'q', ?, 0.1, ?, ?)`,
  ).run(id, tenantId, `topic-${id}`, occurrence, NOW, NOW);
}

function seedQuestion(id: string, createdAt: string, tenantId = TENANT_A) {
  db.prepare(
    `INSERT INTO unanswered_questions
       (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
     VALUES (?, ?, 'conv-1', ?, 0.1, 'unanswered', 'none', NULL, ?)`,
  ).run(id, tenantId, `question ${id}`, createdAt);
}

function seedSuggestion(id: string, impact: number, clusterId: string | null = null) {
  db.prepare(
    `INSERT INTO knowledge_suggestions
       (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, status, occurrence_count, created_at)
     VALUES (?, ?, ?, 'add_document', ?, 'd', ?, 'active', 1, ?)`,
  ).run(id, TENANT_A, clusterId, `title ${id}`, impact, NOW);
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  seedTenant(TENANT_B);
});

describe('owner-facing gap lists are count-bounded', () => {
  it('unanswered listByTenant: caps at 500 newest, pages with limit/offset, clamps NaN/huge', () => {
    for (let i = 0; i < LIST_MAX + 5; i++) {
      // Zero-padded minutes so created_at order == i order.
      seedQuestion(`uq-${i}`, `2026-12-22T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`);
    }
    seedQuestion('uq-other-tenant', '2026-12-22T23:59:59.000Z', TENANT_B);
    const repo = new UnansweredQuestionRepository(db);

    const page = repo.listByTenant(TENANT_A, { resolved: false });
    expect(page).toHaveLength(LIST_MAX);
    expect(page[0].id).toBe(`uq-${LIST_MAX + 4}`); // newest first, retained
    expect(page.every((q: any) => q.tenantId === TENANT_A)).toBe(true);

    // Internal duplicate-scan paging reaches the rows past the cap.
    const rest = repo.listByTenant(TENANT_A, { resolved: false, limit: 10, offset: LIST_MAX });
    expect(rest.map((q: any) => q.id)).toEqual(['uq-4', 'uq-3', 'uq-2', 'uq-1', 'uq-0']);

    expect(repo.listByTenant(TENANT_A, { limit: Number.NaN })).toHaveLength(LIST_MAX);
    expect(repo.listByTenant(TENANT_A, { limit: 999_999 })).toHaveLength(LIST_MAX);
    expect(repo.listByTenant(TENANT_A, { limit: 0 })).toHaveLength(1);
    expect(repo.listByTenant(TENANT_A, { limit: 2, offset: -50 })).toHaveLength(2);
  });

  it('cluster listByTenant: caps at 500 highest-occurrence', () => {
    for (let i = 0; i < LIST_MAX + 5; i++) seedCluster(`cl-${i}`, i);
    const repo = new UnansweredQuestionClusterRepository(db);
    const page = repo.listByTenant(TENANT_A);
    expect(page).toHaveLength(LIST_MAX);
    expect(page[0].id).toBe(`cl-${LIST_MAX + 4}`);
    expect(repo.listByTenant(TENANT_A, 3)).toHaveLength(3);
    expect(repo.listByTenant(TENANT_A, Number.NaN)).toHaveLength(LIST_MAX);
  });

  it('suggestion listByTenant: caps at 500 highest-impact, status filter kept', () => {
    for (let i = 0; i < LIST_MAX + 5; i++) seedSuggestion(`sg-${i}`, i);
    const repo = new KnowledgeSuggestionRepository(db);
    const page = repo.listByTenant(TENANT_A);
    expect(page).toHaveLength(LIST_MAX);
    expect(page[0].id).toBe(`sg-${LIST_MAX + 4}`);
    expect(repo.listByTenant(TENANT_A, 'pending')).toHaveLength(LIST_MAX);
    expect(repo.listByTenant(TENANT_A, 'dismissed')).toHaveLength(0);
    expect(repo.listByTenant(TENANT_A, undefined, 2)).toHaveLength(2);
    expect(repo.listByTenant(TENANT_A, undefined, 999_999)).toHaveLength(LIST_MAX);
  });

  it('normal small lists unchanged', () => {
    seedCluster('cl-1', 3);
    seedQuestion('uq-1', NOW);
    seedSuggestion('sg-1', 1, 'cl-1');
    expect(new UnansweredQuestionRepository(db).listByTenant(TENANT_A)).toHaveLength(1);
    expect(new UnansweredQuestionClusterRepository(db).listByTenant(TENANT_A)).toHaveLength(1);
    expect(new KnowledgeSuggestionRepository(db).listByTenant(TENANT_A)).toHaveLength(1);
  });
});

describe('generateFromClusters is a bounded batch that progresses', () => {
  it('creates at most 100 per call, next call reaches the rest, then none', () => {
    for (let i = 0; i < GENERATE_MAX + 50; i++) seedCluster(`cl-${i}`, 1000 - i);
    const repo = new KnowledgeSuggestionRepository(db);

    const first = repo.generateFromClusters(TENANT_A);
    expect(first).toHaveLength(GENERATE_MAX);
    expect(first[0].clusterId).toBe('cl-0'); // highest occurrence first

    const second = repo.generateFromClusters(TENANT_A);
    expect(second).toHaveLength(50);
    expect(second[0].clusterId).toBe(`cl-${GENERATE_MAX}`);

    expect(repo.generateFromClusters(TENANT_A)).toHaveLength(0);
    const total = db.prepare(
      "SELECT COUNT(*) AS c FROM knowledge_suggestions WHERE tenant_id = ? AND status = 'active'",
    ).get(TENANT_A) as any;
    expect(total.c).toBe(GENERATE_MAX + 50);
  });

  it('already-suggested top clusters do not starve lower clusters', () => {
    // Top cluster already has an active suggestion; 100 more wait below.
    seedCluster('cl-top', 9999);
    seedSuggestion('sg-existing', 5, 'cl-top');
    for (let i = 0; i < GENERATE_MAX; i++) seedCluster(`cl-${i}`, 1000 - i);
    const repo = new KnowledgeSuggestionRepository(db);
    const generated = repo.generateFromClusters(TENANT_A);
    expect(generated).toHaveLength(GENERATE_MAX);
    expect(generated.every((s: any) => s.clusterId !== 'cl-top')).toBe(true);
  });

  it('other tenant clusters are never generated', () => {
    seedCluster('cl-b', 10, TENANT_B);
    const repo = new KnowledgeSuggestionRepository(db);
    expect(repo.generateFromClusters(TENANT_A)).toHaveLength(0);
  });
});
