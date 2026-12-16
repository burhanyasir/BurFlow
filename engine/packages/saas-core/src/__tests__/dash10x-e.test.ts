import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository, ConversationRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, OnboardingProgressRepository,
  deriveUnansweredTopic,
} from '../db/repositories';

// Batch E regressions: clusters created at capture, suggestion
// active=pending, unresolved stats, onboarding completion upsert.

let db: any;
let tenantId: string;
let conversationId: string;

beforeEach(() => {
  db = createDatabase(':memory:');
  const user = new UserRepository(db).create({ email: 'e@test.com', password: 'password123', name: 'E Owner' });
  tenantId = new TenantRepository(db).create({ name: 'E Tenant', ownerId: user.id }).id;
  conversationId = new ConversationRepository(db).create(tenantId, 'session-e').id;
});

afterEach(() => { try { db.close(); } catch { /* already closed */ } });

describe('unanswered capture creates clusters', () => {
  it('clusters similar questions and links them', () => {
    const repo = new UnansweredQuestionRepository(db);
    const a = repo.capture({ tenantId, conversationId, question: 'How much does shipping cost?', confidence: 0.15 });
    const b = repo.capture({ tenantId, conversationId, question: 'What is the delivery time?', confidence: 0.15 });
    expect(a.clusterId).toBeTruthy();
    expect(deriveUnansweredTopic('How much does shipping cost?')).toBe('shipping');
    const clusters = new UnansweredQuestionClusterRepository(db).listByTenant(tenantId);
    expect(clusters).toHaveLength(1);
    expect(clusters.reduce((n, c) => n + c.occurrenceCount, 0)).toBe(2);
    const listed = repo.listByTenant(tenantId, { resolved: false });
    expect(listed.every(q => q.clusterTopic)).toBe(true);
    expect(b.clusterId).toBeTruthy();
  });

  it('stats report unresolved separately from total', () => {
    const repo = new UnansweredQuestionRepository(db);
    const a = repo.capture({ tenantId, conversationId, question: 'Do you ship to Perth?', confidence: 0.2 });
    repo.capture({ tenantId, conversationId, question: 'Shipping to Sydney?', confidence: 0.2 });
    repo.resolve(a.id);
    repo.resolve(a.id); // idempotent for cluster resolution count
    const stats = repo.getStats(tenantId);
    expect(stats.totalUnanswered).toBe(2);
    expect(stats.unresolvedCount).toBe(1);
    expect(stats.resolvedCount).toBe(1);
    expect(stats.mostRequestedTopic).toBe('shipping');
    expect(stats.mostRequestedTopicCount).toBe(2);
    const cluster = new UnansweredQuestionClusterRepository(db).listByTenant(tenantId)[0];
    expect(cluster.resolutionCount).toBe(1);
  });
});

describe('knowledge suggestions pending alias', () => {
  it('generated suggestions are active and listable as pending, without duplicates', () => {
    const repo = new UnansweredQuestionRepository(db);
    repo.capture({ tenantId, conversationId, question: 'What sizes do you have?', confidence: 0.1 });
    const suggestions = new KnowledgeSuggestionRepository(db);
    const first = suggestions.generateFromClusters(tenantId);
    expect(first).toHaveLength(1);
    expect(first[0].status).toBe('active');
    expect(suggestions.listByTenant(tenantId, 'pending')).toHaveLength(1);
    expect(suggestions.generateFromClusters(tenantId)).toHaveLength(0);
    expect(suggestions.listByTenant(tenantId, 'pending')).toHaveLength(1);
  });
});

describe('onboarding completion upsert', () => {
  it('markStepComplete works before any progress row exists', () => {
    const repo = new OnboardingProgressRepository(db);
    const progress = repo.markStepComplete(tenantId, 'welcome');
    expect(progress?.completedSteps).toContain('welcome');
    expect(progress?.completionPercentage).toBeGreaterThan(0);
  });

  it('update and skipStep create the row when missing', () => {
    const repo = new OnboardingProgressRepository(db);
    const updated = repo.update(tenantId, { onboardingStatus: 'completed', completionPercentage: 100, completedAt: new Date().toISOString() });
    expect(updated?.onboardingStatus).toBe('completed');
    expect(updated?.completedAt).toBeTruthy();
    const skipped = repo.skipStep(tenantId, 'embed');
    expect(skipped?.skippedSteps).toContain('embed');
    expect(skipped?.onboardingStatus).toBe('completed');
  });
});
