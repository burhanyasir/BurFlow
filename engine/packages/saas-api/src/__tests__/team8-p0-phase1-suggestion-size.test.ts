/**
 * Team 8 — P0 Phase 1 suggestion title/description/topic read-size audit
 * (2026-12-22, wired-dark, flag BURFLOW_KNOWLEDGE_QUALITY OFF).
 *
 * Example questions are capped on every read (db965c1 + db01de3), but the
 * other owner-facing strings in the same flow were verbatim:
 *  1. Cluster topic can be huge in the DB: deriveUnansweredTopic's
 *     fallback is the first two >3-char words of the question, and an
 *     admin-recorded question (POST /unanswered/record, JSON limit 10mb)
 *     can be one ~10MB "word" — so unanswered_question_clusters.topic
 *     itself is unbounded. Ranked gaps then return it verbatim x100,
 *     draft embeds it in the stored suggestion title+description, and
 *     approve hands it to kbWriter metadata.
 *  2. draftKbSuggestion{,Async} return an existing suggestion's
 *     title/description verbatim — rows written by the saas-core
 *     KnowledgeSuggestionRepository (generateFromClusters embeds the
 *     cluster topic in both) or by an earlier draft of a huge-topic
 *     cluster carry the unbounded size straight to the dashboard.
 *  3. approveKbSuggestion{,Async} hand suggestion.title to kbWriter
 *     uncapped; kbWriter puts it in the KB document content AND chunk
 *     metadata (only the filename was capped at 100) — one approve
 *     could chunk/embed megabytes of title.
 *  4. KnowledgeSuggestionRepository.create stores title/description
 *     uncapped and listByTenant/findById return them verbatim (live
 *     admin /knowledge/suggestions reads this repo).
 * Fix: one cap set everywhere — topic 100 (LABEL_MAX precedent), title
 * 200, description 2000 (draft descriptions legitimately carry 3 capped
 * 500-char examples, so DESCRIPTION_MAX 500 would truncate real drafts).
 * Read-side caps in the store + repo mapRow (pre-existing rows), write
 * caps in repo create + draft construction, topic normalized before
 * cluster lookup so captures still converge, kbWriter re-applies as the
 * last gate. Live admin /unanswered/record untouched.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createDatabase,
  AsyncSqliteDatabase,
  KnowledgeBaseRepository,
  KbDocumentRepository,
  KbChunkRepository,
  SubscriptionRepository,
  KnowledgeSuggestionRepository,
  UnansweredQuestionClusterRepository,
  UnansweredQuestionRepository,
  deriveUnansweredTopic,
} from '@conversation-engine/saas-core';
import {
  rankedKnowledgeGaps,
  rankedKnowledgeGapsAsync,
  draftKbSuggestion,
  draftKbSuggestionAsync,
  approveKbSuggestion,
  approveKbSuggestionAsync,
} from '../services/knowledge-quality/knowledge-quality-store';
import { createKbWriter } from '../services/knowledge-quality/kb-writer';

const TENANT_A = 'tenant-a';
const NOW = new Date('2026-12-22T08:32:00.000Z');
const HUGE = 'x'.repeat(50_000);
const TOPIC_MAX = 100;
const TITLE_MAX = 200;
const DESCRIPTION_MAX = 2_000;
let db: any;
let asyncDb: any;

function seedTenant(id: string) {
  const now = NOW.toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

function seedCluster(clusterId: string, topic: string) {
  const now = NOW.toISOString();
  db.prepare(
    `INSERT INTO unanswered_question_clusters
       (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
     VALUES (?, ?, ?, 'q', 1, 0.1, ?, ?)`,
  ).run(clusterId, TENANT_A, topic, now, now);
  db.prepare(
    `INSERT INTO unanswered_questions
       (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
     VALUES (?, ?, 'conv-1', 'Do you ship to Sydney?', 0.1, 'unanswered', 'none', ?, ?)`,
  ).run(`uq-${clusterId}`, TENANT_A, clusterId, now);
}

function seedSuggestion(id: string, clusterId: string | null, title: string, description: string) {
  db.prepare(
    `INSERT INTO knowledge_suggestions
       (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, status, occurrence_count, created_at)
     VALUES (?, ?, ?, 'update_faq', ?, ?, 1, 'active', 1, ?)`,
  ).run(id, TENANT_A, clusterId, title, description, NOW.toISOString());
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('cluster topic is size-bounded on every read', () => {
  it('ranked gaps sync+async: topic capped', async () => {
    seedCluster('cluster-huge-topic', HUGE);
    const gaps = rankedKnowledgeGaps(db, TENANT_A);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].topic.length).toBeLessThanOrEqual(TOPIC_MAX);
    const gapsAsync = await rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
    expect(gapsAsync[0].topic.length).toBeLessThanOrEqual(TOPIC_MAX);
  });

  it('deriveUnansweredTopic: one huge word cannot become a huge topic', () => {
    expect(deriveUnansweredTopic(HUGE).length).toBeLessThanOrEqual(TOPIC_MAX);
    expect(deriveUnansweredTopic('How much does shipping cost?')).toBe('shipping');
  });

  it('capture converges on the capped topic (no duplicate clusters)', () => {
    const repo = new UnansweredQuestionRepository(db);
    const q = 'z'.repeat(50_000);
    repo.capture({ tenantId: TENANT_A, conversationId: 'conv-1', question: q, confidence: 0.1 });
    repo.capture({ tenantId: TENANT_A, conversationId: 'conv-2', question: q, confidence: 0.1 });
    const clusters = db
      .prepare('SELECT topic, occurrence_count FROM unanswered_question_clusters WHERE tenant_id = ?')
      .all(TENANT_A) as any[];
    expect(clusters).toHaveLength(1);
    expect(clusters[0].topic.length).toBeLessThanOrEqual(TOPIC_MAX);
    expect(clusters[0].occurrence_count).toBe(2);
  });
});

describe('draft title/description are size-bounded', () => {
  it('new draft from huge-topic cluster: returned AND stored bounded', () => {
    seedCluster('cluster-huge-topic', HUGE);
    const draft = draftKbSuggestion(db, TENANT_A, 'cluster-huge-topic');
    expect(draft.topic.length).toBeLessThanOrEqual(TOPIC_MAX);
    expect(draft.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(draft.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    const stored = db
      .prepare('SELECT title, description FROM knowledge_suggestions WHERE id = ?')
      .get(draft.suggestionId) as any;
    expect(stored.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(stored.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
  });

  it('existing suggestion sync: huge stored title/description capped on return', () => {
    seedCluster('cluster-1', 'shipping');
    seedSuggestion('sugg-huge', 'cluster-1', HUGE, HUGE);
    const draft = draftKbSuggestion(db, TENANT_A, 'cluster-1');
    expect(draft.suggestionId).toBe('sugg-huge');
    expect(draft.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(draft.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
  });

  it('existing suggestion async: huge stored title/description capped on return', async () => {
    seedCluster('cluster-1', 'shipping');
    seedSuggestion('sugg-huge', 'cluster-1', HUGE, HUGE);
    const draft = await draftKbSuggestionAsync(asyncDb, TENANT_A, 'cluster-1');
    expect(draft.suggestionId).toBe('sugg-huge');
    expect(draft.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(draft.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
  });

  it('normal draft passes through unchanged', () => {
    seedCluster('cluster-ok', 'shipping');
    const draft = draftKbSuggestion(db, TENANT_A, 'cluster-ok');
    expect(draft.topic).toBe('shipping');
    expect(draft.title).toBe('Answer "shipping" questions in your knowledge base');
    expect(draft.description).toContain('Visitors asked about "shipping"');
    expect(draft.description).toContain('Do you ship to Sydney?');
  });
});

describe('approve hands kbWriter size-bounded title/topic', () => {
  it('sync: huge suggestion title + huge cluster topic capped', async () => {
    seedCluster('cluster-huge-topic', HUGE);
    seedSuggestion('sugg-huge', 'cluster-huge-topic', HUGE, 'desc');
    let received: any = null;
    await approveKbSuggestion(db, {
      tenantId: TENANT_A,
      suggestionId: 'sugg-huge',
      ownerAnswer: 'Shipping takes 3-5 business days Australia-wide, free.',
      kbWriter: async (entry) => {
        received = entry;
      },
    });
    expect(received.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(received.topic.length).toBeLessThanOrEqual(TOPIC_MAX);
  });

  it('async: huge suggestion title + huge cluster topic capped', async () => {
    seedCluster('cluster-huge-topic', HUGE);
    seedSuggestion('sugg-huge', 'cluster-huge-topic', HUGE, 'desc');
    let received: any = null;
    await approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A,
      suggestionId: 'sugg-huge',
      ownerAnswer: 'Shipping takes 3-5 business days Australia-wide, free.',
      kbWriter: async (entry) => {
        received = entry;
      },
    });
    expect(received.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(received.topic.length).toBeLessThanOrEqual(TOPIC_MAX);
  });
});

describe('kbWriter caps title/topic at the last gate', () => {
  it('huge title/topic direct to kbWriter: bounded content + metadata', async () => {
    const writer = createKbWriter({
      db,
      kbRepo: new KnowledgeBaseRepository(db),
      docRepo: new KbDocumentRepository(db),
      chunkRepo: new KbChunkRepository(db),
      subRepo: new SubscriptionRepository(db),
      embedTexts: async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3]),
    });
    await writer({
      tenantId: TENANT_A,
      suggestionId: 'sugg-huge',
      title: HUGE,
      answer: 'Shipping takes 3-5 business days Australia-wide and is free.',
      topic: HUGE,
      exampleQuestions: ['Do you ship to Sydney?'],
    });
    const chunks = db
      .prepare('SELECT content, metadata FROM kb_chunks WHERE tenant_id = ?')
      .all(TENANT_A) as any[];
    expect(chunks.length).toBeGreaterThan(0);
    const totalContent = chunks.reduce((n, c) => n + c.content.length, 0);
    expect(totalContent).toBeLessThan(1_000);
    for (const c of chunks) {
      const meta = JSON.parse(c.metadata);
      expect(meta.title.length).toBeLessThanOrEqual(TITLE_MAX);
      expect(meta.topic.length).toBeLessThanOrEqual(TOPIC_MAX);
    }
    expect(chunks.map((c) => c.content).join('\n')).toContain('3-5 business days');
  });
});

describe('saas-core KnowledgeSuggestionRepository caps', () => {
  it('create: huge title/description stored and returned bounded', () => {
    const repo = new KnowledgeSuggestionRepository(db);
    const created = repo.create({
      tenantId: TENANT_A,
      suggestionType: 'add_document',
      title: HUGE,
      description: HUGE,
      impactScore: 1,
    });
    expect(created.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect((created.description || '').length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    const stored = db
      .prepare('SELECT title, description FROM knowledge_suggestions WHERE id = ?')
      .get(created.id) as any;
    expect(stored.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(stored.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
  });

  it('listByTenant/findById: pre-existing huge row capped on read', () => {
    seedSuggestion('sugg-huge', null, HUGE, HUGE);
    const repo = new KnowledgeSuggestionRepository(db);
    const listed = repo.listByTenant(TENANT_A);
    expect(listed).toHaveLength(1);
    expect(listed[0].title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect((listed[0].description || '').length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    const found = repo.findById('sugg-huge');
    expect(found!.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect((found!.description || '').length).toBeLessThanOrEqual(DESCRIPTION_MAX);
  });

  it('generateFromClusters: huge cluster topic cannot inflate title/description', () => {
    seedCluster('cluster-huge-topic', HUGE);
    const repo = new KnowledgeSuggestionRepository(db);
    const generated = repo.generateFromClusters(TENANT_A);
    expect(generated).toHaveLength(1);
    expect(generated[0].title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect((generated[0].description || '').length).toBeLessThanOrEqual(DESCRIPTION_MAX);
  });

  it('normal create passes through unchanged', () => {
    const repo = new KnowledgeSuggestionRepository(db);
    const created = repo.create({
      tenantId: TENANT_A,
      suggestionType: 'add_document',
      title: 'Add documentation for "shipping"',
      description: 'Customers have asked about "shipping" 3 time(s).',
      impactScore: 1,
    });
    expect(created.title).toBe('Add documentation for "shipping"');
    expect(created.description).toBe('Customers have asked about "shipping" 3 time(s).');
  });
});

describe('saas-core repo reads cap title/description/topic in SQL, not after SELECT *', () => {
  // Output caps (mapRow slice) do not bound what crosses into process
  // memory: listByTenant can return 500 rows, so SELECT * on pre-existing
  // ~10MB title/description rows loads gigabytes just to slice in JS.
  // Store reads already substr in SQL (c9c838c); the saas-core repos —
  // the live admin /knowledge/suggestions + /unanswered/clusters reads —
  // must do the same. Pin the issued SQL.
  function captureSql(): string[] {
    const sqls: string[] = [];
    const orig = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      sqls.push(sql);
      return orig(sql);
    };
    return sqls;
  }

  it('suggestion findById/listByTenant: substr title/description, no SELECT *', () => {
    seedSuggestion('sugg-huge-sql', null, HUGE, HUGE);
    const sqls = captureSql();
    const repo = new KnowledgeSuggestionRepository(db);
    repo.findById('sugg-huge-sql');
    repo.listByTenant(TENANT_A);
    const reads = sqls.filter((s) => /FROM knowledge_suggestions/.test(s));
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const sql of reads) {
      expect(sql).not.toMatch(/SELECT \*/);
      expect(sql).toContain(`substr(title, 1, ${TITLE_MAX})`);
      expect(sql).toContain(`substr(description, 1, ${DESCRIPTION_MAX})`);
    }
  });

  it('generateFromClusters: substr cluster topic, no c.*', () => {
    seedCluster('cluster-huge-sql', HUGE);
    const sqls = captureSql();
    const repo = new KnowledgeSuggestionRepository(db);
    const generated = repo.generateFromClusters(TENANT_A);
    expect(generated).toHaveLength(1);
    const reads = sqls.filter((s) => /FROM unanswered_question_clusters/.test(s));
    expect(reads.length).toBeGreaterThanOrEqual(1);
    for (const sql of reads) {
      expect(sql).not.toMatch(/c\.\*/);
      expect(sql).toContain(`substr(c.topic, 1, ${TOPIC_MAX})`);
    }
  });

  it('cluster findById/listByTenant/findOrCreate: substr topic/question_pattern, no SELECT *', () => {
    seedCluster('cluster-huge-topic-sql', 'x'.repeat(TOPIC_MAX));
    const sqls = captureSql();
    const repo = new UnansweredQuestionClusterRepository(db);
    const found = repo.findById('cluster-huge-topic-sql');
    expect(found!.topic.length).toBeLessThanOrEqual(TOPIC_MAX);
    const listed = repo.listByTenant(TENANT_A);
    expect(listed[0].topic.length).toBeLessThanOrEqual(TOPIC_MAX);
    // Existing-cluster path: topic normalized to the cap before lookup.
    const again = repo.findOrCreate(TENANT_A, HUGE, 'pattern', 0.5);
    expect(again.id).toBe('cluster-huge-topic-sql');
    const reads = sqls.filter((s) => /FROM unanswered_question_clusters/.test(s));
    expect(reads.length).toBeGreaterThanOrEqual(3);
    for (const sql of reads) {
      expect(sql).not.toMatch(/SELECT \*/);
      expect(sql).toContain(`substr(topic, 1, ${TOPIC_MAX})`);
      expect(sql).toContain('substr(question_pattern, 1, 200)');
    }
  });
});
