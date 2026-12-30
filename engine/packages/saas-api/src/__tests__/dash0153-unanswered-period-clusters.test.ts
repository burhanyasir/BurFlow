import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  createDatabase, UserRepository, TenantRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
} from '@conversation-engine/saas-core';

/**
 * dash0153 — the "Questions it couldn't answer" period selector
 * (Today/Week/Month/All) filtered the question list and the stats
 * totals, but NOT the two cluster surfaces beside them:
 *  - GET /unanswered/clusters ignored ?period= entirely, so under
 *    "Today" the "Similar questions" panel (empty state: "No
 *    similar questions in this period") listed every all-time
 *    group with all-time "Asked N times / M answered", sorted by
 *    all-time occurrence — "answer the biggest group first" pointed
 *    at last month's group.
 *  - getStats mostRequestedTopic/count came from the cluster's
 *    all-time occurrence_count even for period=today, so the card
 *    next to "Still unanswered · In selected period" named a topic
 *    nobody asked in the window, with its lifetime count.
 */

const makeTenant = (db: any, label: string) => {
  const owner = new UserRepository(db).create({
    email: `${label}@dash0153.test`, password: 'password123', name: label,
  });
  return new TenantRepository(db).create({ name: `Dash0153 ${label}`, ownerId: owner.id }).id;
};

const daysAgoIso = (days: number) => new Date(Date.now() - days * 86400000).toISOString();

const seedCluster = (db: any, tenantId: string, id: string, topic: string, occurrence: number, resolved: number) => {
  db.prepare(
    `INSERT INTO unanswered_question_clusters
       (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence,
        resolution_count, last_occurrence_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, tenantId, topic, `${topic} pattern`, occurrence, 0.2, resolved, daysAgoIso(0), daysAgoIso(60));
};

let seq = 0;
const seedQuestion = (db: any, tenantId: string, clusterId: string, daysAgo: number, resolved = false, confidence = 0.2) => {
  seq += 1;
  db.prepare(
    `INSERT INTO unanswered_questions
       (id, tenant_id, conversation_id, question, confidence, resolved_at, cluster_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(`q-${seq}`, tenantId, 'conv-1', `question ${seq}`, confidence,
    resolved ? daysAgoIso(daysAgo) : null, clusterId, daysAgoIso(daysAgo));
};

/** shipping: 50 asks, all 40 days ago. pricing: 3 asks today, 1 answered. */
const seed = (db: any, tenantId: string) => {
  seedCluster(db, tenantId, 'c-shipping', 'shipping', 50, 10);
  seedCluster(db, tenantId, 'c-pricing', 'pricing', 3, 1);
  for (let i = 0; i < 50; i++) seedQuestion(db, tenantId, 'c-shipping', 40, i < 10);
  seedQuestion(db, tenantId, 'c-pricing', 0, true, 0.6);
  seedQuestion(db, tenantId, 'c-pricing', 0, false, 0.3);
  seedQuestion(db, tenantId, 'c-pricing', 0, false, 0.3);
};

describe('unanswered period applies to cluster surfaces (dash0153)', () => {
  it('getStats most-requested topic is counted inside the period', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'stats');
      seed(db, tenantId);
      const repo = new UnansweredQuestionRepository(db);
      const today = repo.getStats(tenantId, 'today');
      expect(today.mostRequestedTopic).toBe('pricing');
      expect(today.mostRequestedTopicCount).toBe(3);
      const month = repo.getStats(tenantId, 'month');
      expect(month.mostRequestedTopic).toBe('pricing');
      expect(month.mostRequestedTopicCount).toBe(3);
      // All-time keeps the lifetime leader.
      const all = repo.getStats(tenantId);
      expect(all.mostRequestedTopic).toBe('shipping');
      expect(all.mostRequestedTopicCount).toBe(50);
    } finally { db.close?.(); }
  });

  it('cluster list in a period shows only groups asked then, with period counts', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'clusters');
      seed(db, tenantId);
      const repo = new UnansweredQuestionClusterRepository(db);
      const today = (repo.listByTenant as any)(tenantId, undefined, undefined, 'today');
      expect(today.map((c: any) => c.topic)).toEqual(['pricing']);
      expect(today[0].occurrenceCount).toBe(3);
      expect(today[0].resolutionCount).toBe(1);
      expect(today[0].avgConfidence).toBeCloseTo(0.4, 10);
      // No period: unchanged all-time list, biggest first.
      const all = repo.listByTenant(tenantId);
      expect(all.map((c: any) => c.topic)).toEqual(['shipping', 'pricing']);
      expect(all[0].occurrenceCount).toBe(50);
      expect(all[0].resolutionCount).toBe(10);
    } finally { db.close?.(); }
  });

  it('clusters route forwards the period the dashboard sends', () => {
    const route = readFileSync(
      resolve(__dirname, '../routes/admin-activation.ts'), 'utf8',
    );
    const block = route.slice(route.indexOf("'/unanswered/clusters'"));
    expect(block.slice(0, 600)).toContain('period');
    expect(block.slice(0, 600)).toMatch(/listByTenant\([^)]*period/);
  });
});
