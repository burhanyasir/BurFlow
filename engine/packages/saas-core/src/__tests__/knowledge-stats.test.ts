import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository, KnowledgeBaseRepository,
  KbDocumentRepository, OnboardingProgressRepository,
} from '../db/repositories';

// Regression: scanned pages were stored with status 'completed' while the
// dashboard stats counted only 'published', so Indexed showed 1 with 50
// scanned pages indexed. Both statuses mean indexed; every count must
// accept both, and new scanner writes use the canonical 'published'.

let db: any;
let docRepo: KbDocumentRepository;
let onboardingRepo: OnboardingProgressRepository;
let tenantId: string;
let kbId: string;

function addDoc(filename: string, status: string): string {
  const doc = docRepo.create({
    knowledgeBaseId: kbId, tenantId, filename, sourceType: 'url',
    sourceUrl: `https://example.test/${filename}`,
  });
  docRepo.updateStatus(doc.id, status as any);
  return doc.id;
}

beforeEach(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  onboardingRepo = new OnboardingProgressRepository(db);
  const user = userRepo.create({ email: 'stats@test.com', password: 'password123', name: 'Stats Owner' });
  tenantId = tenantRepo.create({ name: 'Stats Tenant', ownerId: user.id }).id;
  kbId = kbRepo.create(tenantId, 'Website: example.test').id;
  onboardingRepo.init(tenantId);
});

afterEach(() => {
  try { db.close(); } catch { /* already closed */ }
});

describe('knowledge document status counts', () => {
  it('counts legacy completed scanner rows as published/indexed', () => {
    addDoc('scanned-a', 'completed');
    addDoc('scanned-b', 'completed');
    addDoc('uploaded', 'published');
    addDoc('broken', 'failed');
    addDoc('waiting', 'pending');
    addDoc('queued-doc', 'queued');

    const stats = docRepo.countByStatus(tenantId);
    expect(stats.total).toBe(6);
    expect(stats.published).toBe(3);
    expect(stats.failed).toBe(1);
    expect(stats.processing).toBe(2);
    expect(stats.queued).toBe(1);
  });

  it('onboarding indexed count and checklist accept completed rows', () => {
    addDoc('scanned-only', 'completed');

    const dash = onboardingRepo.getFirstSuccessDashboard(tenantId);
    expect(dash.documentsIndexed).toBe(1);
    expect(dash.knowledgeUploaded).toBe(true);

    const checklist = onboardingRepo.getActivationChecklist(tenantId);
    expect(checklist.items.find(i => i.id === 'upload_docs')?.completed).toBe(true);
    expect(checklist.items.find(i => i.id === 'publish_ai')?.completed).toBe(true);
  });

  it('updateChunkCount writes the canonical published status', () => {
    const id = addDoc('fresh-scan', 'pending');
    docRepo.updateChunkCount(id, 7);
    const doc = docRepo.findById(id);
    expect(doc?.status).toBe('published');
    expect(doc?.chunkCount).toBe(7);
    expect(docRepo.countByStatus(tenantId).published).toBe(1);
  });
});
