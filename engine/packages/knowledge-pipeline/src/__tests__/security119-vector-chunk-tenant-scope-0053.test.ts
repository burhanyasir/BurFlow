// @vitest-environment node
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { SqliteVectorStore } from '../storage/vector-store';
import type { VectorRecord } from '../types';

/**
 * security119 (hunt 0053): knowledge_vectors is keyed by chunk_id alone
 * and chunk ids are deterministic hashes of
 * `documentId::sectionPath::position` (no tenant in the hash). The
 * write/delete paths were not tenant-fenced:
 *  - upsert used INSERT OR REPLACE, so a record for tenant A carrying
 *    a chunkId already owned by tenant B silently replaced B's row
 *    (tenant_id, content, embedding all reassigned to A);
 *  - softDelete/hardDelete deleted by chunk_id alone;
 *  - reindex hard-deleted by chunk_id alone before upserting.
 * deleteByDocument/deleteBySourceUrl/deleteByTenant/search already
 * carry the tenant; these were the remaining unfenced paths.
 */

function record(tenantId: string, chunkId: string, content: string): VectorRecord {
  return {
    chunkId,
    tenantId,
    documentId: `${tenantId}-doc`,
    knowledgeVersion: 1,
    embeddingVersion: 'v1',
    embeddingModel: 'test-embedding-model',
    chunkingVersion: 'v1',
    embedding: [0.1, 0.2, 0.3],
    metadata: { content },
    deleted: false,
  };
}

function row(db: Database.Database, chunkId: string): any {
  return db.prepare('SELECT * FROM knowledge_vectors WHERE chunk_id = ?').get(chunkId);
}

describe('security119 — vector chunk writes/deletes are tenant-fenced', () => {
  it('upsert cannot steal another tenant\'s chunk row; same-tenant refresh still works', async () => {
    const db = new Database(':memory:');
    const store = new SqliteVectorStore(db, 3);
    await store.upsert([record('tenant-b', 'chunk-1', 'B secret price A$59.95')]);

    // Tenant A upserts the same chunkId (shared/reused document id).
    await store.upsert([record('tenant-a', 'chunk-1', 'A injected content')]);
    const after = row(db, 'chunk-1');
    expect(after.tenant_id).toBe('tenant-b');
    expect(after.content).toBe('B secret price A$59.95');
    expect(after.document_id).toBe('tenant-b-doc');

    // Same-tenant re-upsert (rescan/reindex refresh) still replaces.
    await store.upsert([record('tenant-b', 'chunk-1', 'B updated A$64.95')]);
    expect(row(db, 'chunk-1').content).toBe('B updated A$64.95');
    db.close();
  });

  it('scoped softDelete/hardDelete cannot touch another tenant\'s chunk', async () => {
    const db = new Database(':memory:');
    const store = new SqliteVectorStore(db, 3);
    await store.upsert([record('tenant-b', 'chunk-2', 'B content')]);

    await store.softDelete(['chunk-2'], 'tenant-a');
    expect(row(db, 'chunk-2').deleted).toBe(0);
    await store.hardDelete(['chunk-2'], 'tenant-a');
    expect(row(db, 'chunk-2')).toBeTruthy();

    // Own-tenant scoped deletes still work.
    await store.softDelete(['chunk-2'], 'tenant-b');
    expect(row(db, 'chunk-2').deleted).toBe(1);
    await store.hardDelete(['chunk-2'], 'tenant-b');
    expect(row(db, 'chunk-2')).toBeUndefined();
    db.close();
  });

  it('reindex cannot delete/replace another tenant\'s chunk; own reindex refreshes', async () => {
    const db = new Database(':memory:');
    const store = new SqliteVectorStore(db, 3);
    await store.upsert([record('tenant-b', 'chunk-3', 'B original')]);

    await store.reindex([record('tenant-a', 'chunk-3', 'A takeover')]);
    const after = row(db, 'chunk-3');
    expect(after.tenant_id).toBe('tenant-b');
    expect(after.content).toBe('B original');

    await store.reindex([record('tenant-b', 'chunk-3', 'B reindexed')]);
    expect(row(db, 'chunk-3').content).toBe('B reindexed');
    db.close();
  });

  it('unscoped legacy soft/hard delete behaviour is unchanged', async () => {
    const db = new Database(':memory:');
    const store = new SqliteVectorStore(db, 3);
    await store.upsert([record('tenant-b', 'chunk-4', 'B content')]);
    await store.softDelete(['chunk-4']);
    expect(row(db, 'chunk-4').deleted).toBe(1);
    await store.hardDelete(['chunk-4']);
    expect(row(db, 'chunk-4')).toBeUndefined();
    db.close();
  });
});
