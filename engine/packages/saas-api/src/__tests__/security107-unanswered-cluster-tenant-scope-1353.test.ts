/**
 * Security107 (hunt-1353): unanswered-question cluster linkage
 * tenant scope. UnansweredQuestionRepository.listByTenant joined
 * unanswered_question_clusters on cluster_id alone
 * (`LEFT JOIN ... c ON c.id = q.cluster_id`), so a question row
 * under tenant A pointing at tenant B's cluster leaked B's cluster
 * topic into A's unanswered list (admin-activation GET
 * /unanswered). The ranked-gaps aggregate in knowledge-quality-store
 * already carries `AND q.tenant_id = c.tenant_id`; listByTenant was
 * the outlier. create() also accepted any clusterId with no
 * ownership check (cluster_id has no FK), minting exactly that
 * cross-tenant row, resolve() was id-only and incremented the
 * linked cluster's resolution_count id-only (resolving A's planted
 * question bumped B's cluster), and KnowledgeSuggestionRepository
 * .create accepted a foreign clusterId the same way.
 *
 * Fix: JOIN conditioned on c.tenant_id = q.tenant_id (foreign
 * cluster reads clusterTopic undefined, question row stays A's),
 * create() keeps a clusterId only when that cluster exists under
 * the same tenant (question itself is never dropped), resolve()
 * takes an optional tenant scope (routes pass theirs) and the
 * cluster resolution increment is tenant-conditioned,
 * findOrCreate/captureAsync cluster UPDATEs tenant-conditioned,
 * suggestion create() drops a foreign clusterId. Own-tenant
 * capture/list/resolve/suggestion unchanged; tenant B rows
 * exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository,
} from '@conversation-engine/saas-core';

let db: any;
let uqRepo: UnansweredQuestionRepository;
let clusterRepo: UnansweredQuestionClusterRepository;
let suggestionRepo: KnowledgeSuggestionRepository;
let tenantAId = '';
let tenantBId = '';
let clusterBId = '';

const clusterRow = (id: string) => db.prepare(
  `SELECT id, tenant_id, topic, question_pattern, occurrence_count,
          avg_confidence, resolution_count, last_occurrence_at, created_at
   FROM unanswered_question_clusters WHERE id = ?`,
).get(id);
const questionRow = (id: string) => db.prepare(
  `SELECT id, tenant_id, conversation_id, question, confidence,
          retrieval_status, escalation_status, resolved_at, cluster_id,
          created_at
   FROM unanswered_questions WHERE id = ?`,
).get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  uqRepo = new UnansweredQuestionRepository(db);
  clusterRepo = new UnansweredQuestionClusterRepository(db);
  suggestionRepo = new KnowledgeSuggestionRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security107.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec107 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');
  clusterBId = clusterRepo.findOrCreate(
    tenantBId, 'b-secret-topic', 'b secret pattern?', 0.4,
  ).id;
});

describe('security107 unanswered cluster tenant scope', () => {
  it('planted cross-tenant question does not leak B cluster topic into A list', () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence,
          retrieval_status, escalation_status, cluster_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('uq-planted-a-b', tenantAId, 'conv-a', 'planted question?', 0.3,
      'unanswered', 'none', clusterBId, now);
    const listed = uqRepo.listByTenant(tenantAId);
    const planted = listed.find((q: any) => q.id === 'uq-planted-a-b');
    expect(planted).toBeTruthy();
    expect(planted?.clusterTopic ?? null).toBeNull();
    expect(listed.map((q: any) => q.clusterTopic))
      .not.toContain('b-secret-topic');
  });

  it('create with another tenant clusterId keeps question, drops linkage', () => {
    const beforeB = clusterRow(clusterBId);
    const created = uqRepo.create({
      tenantId: tenantAId, conversationId: 'conv-a2',
      question: 'cross cluster question?', confidence: 0.2,
      clusterId: clusterBId,
    });
    expect(created.question).toBe('cross cluster question?');
    expect(created.clusterId ?? null).toBeNull();
    expect(questionRow(created.id).cluster_id).toBeNull();
    expect(clusterRow(clusterBId)).toEqual(beforeB);
  });

  it('resolve of planted A question never increments B cluster', () => {
    const beforeB = clusterRow(clusterBId);
    (uqRepo as any).resolve('uq-planted-a-b', tenantAId);
    expect(questionRow('uq-planted-a-b').resolved_at).toBeTruthy();
    expect(clusterRow(clusterBId)).toEqual(beforeB);
  });

  it('resolve scoped to A cannot resolve B question (exact-untouched)', () => {
    const ownB = uqRepo.capture({
      tenantId: tenantBId, conversationId: 'conv-b',
      question: 'What is the b delivery window?', confidence: 0.5,
    });
    const beforeQ = questionRow(ownB.id);
    const beforeCluster = clusterRow(ownB.clusterId);
    (uqRepo as any).resolve(ownB.id, tenantAId);
    expect(questionRow(ownB.id)).toEqual(beforeQ);
    expect(clusterRow(ownB.clusterId)).toEqual(beforeCluster);
  });

  it('own-tenant capture, list topic and resolve increment exactly once', () => {
    const own = uqRepo.capture({
      tenantId: tenantAId, conversationId: 'conv-a3',
      question: 'What are the shipping costs?', confidence: 0.6,
    });
    expect(own.clusterId).toBeTruthy();
    const listed = uqRepo.listByTenant(tenantAId);
    const row = listed.find((q: any) => q.id === own.id);
    expect(row?.clusterTopic).toBeTruthy();
    const before = clusterRow(own.clusterId).resolution_count ?? 0;
    (uqRepo as any).resolve(own.id, tenantAId);
    (uqRepo as any).resolve(own.id, tenantAId);
    expect(questionRow(own.id).resolved_at).toBeTruthy();
    expect(clusterRow(own.clusterId).resolution_count).toBe(before + 1);
  });

  it('suggestion create drops foreign clusterId, keeps own', () => {
    const beforeB = clusterRow(clusterBId);
    const cross = suggestionRepo.create({
      tenantId: tenantAId, clusterId: clusterBId,
      suggestionType: 'add_document', title: 'Cross suggestion',
      impactScore: 1,
    });
    expect(cross.clusterId ?? null).toBeNull();
    const ownCluster = clusterRepo.findOrCreate(
      tenantAId, 'a-topic', 'a pattern?', 0.5,
    );
    const own = suggestionRepo.create({
      tenantId: tenantAId, clusterId: ownCluster.id,
      suggestionType: 'add_document', title: 'Own suggestion',
      impactScore: 1,
    });
    expect(own.clusterId).toBe(ownCluster.id);
    expect(clusterRow(clusterBId)).toEqual(beforeB);
  });
});
