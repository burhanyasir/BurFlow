/**
 * security116 (hunt 2153): knowledge-admin document routes were
 * id-only. The /api/admin middleware binds x-tenant-id to an admin
 * API key, but GET/DELETE/process/reindex/chunks then loaded the
 * document by documentId alone — tenant A's admin key could read
 * tenant B's document meta + chunks, delete B's admin row, and
 * process/reindex attacker content into B's knowledge base
 * (pipeline.processDocument derives the tenant from the queue row).
 * Foreign documents must 404 exactly like missing ones, and the
 * store writes must carry the tenant scope.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import type { Server } from 'http';
import { KnowledgeAdminStore } from '../knowledge-admin-store';
import { createKnowledgeAdminRouter } from '../knowledge-admin-api';

const TENANT_A = 'tenant-a-2153';
const TENANT_B = 'tenant-b-2153';
const DOC_B = 'doc-b-secret-2153';
const DOC_A = 'doc-a-own-2153';

let server: Server;
let base: string;
let store: KnowledgeAdminStore;
let processCalls: string[] = [];

async function call(method: string, path: string, tenantId: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'x-tenant-id': tenantId, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* plain */ }
  return { status: res.status, json, text };
}

beforeAll(async () => {
  const db = new Database(':memory:');
  store = new KnowledgeAdminStore(db);
  store.upsertDocument({
    documentId: DOC_B, tenantId: TENANT_B, originalName: 'b-pricing.pdf',
    sourceType: 'pdf', title: 'B secret pricing', status: 'published', chunkCount: 1,
  });
  store.upsertDocument({
    documentId: DOC_A, tenantId: TENANT_A, originalName: 'a-notes.txt',
    sourceType: 'text', title: 'A notes', status: 'published', chunkCount: 1,
  });
  // B's published snapshot with one chunk of B content.
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_snapshots (
    knowledge_version INTEGER NOT NULL, tenant_id TEXT NOT NULL,
    embedding_version TEXT NOT NULL, embedding_model TEXT NOT NULL,
    chunking_version TEXT NOT NULL, published_at TEXT NOT NULL,
    chunk_data TEXT NOT NULL, PRIMARY KEY (knowledge_version, tenant_id))`);
  db.prepare(
    'INSERT INTO knowledge_snapshots (knowledge_version, tenant_id, embedding_version, embedding_model, chunking_version, published_at, chunk_data) VALUES (1, ?, ?, ?, ?, ?, ?)',
  ).run(TENANT_B, 'v1', 'm', 'c1', new Date().toISOString(),
    JSON.stringify([{ id: 'chunk-b', documentId: DOC_B, tenantId: TENANT_B, content: 'B secret chunk text' }]));

  const pipelineStub: any = {
    enqueue: async () => 'doc-new-2153',
    processDocument: async (documentId: string) => {
      processCalls.push(documentId);
      return { chunks: [{ id: 'c1' }], knowledgeVersion: 2 };
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createKnowledgeAdminRouter(store, pipelineStub, db));
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security116 knowledge-admin tenant scope', () => {
  it('foreign document detail 404s (no meta leak)', async () => {
    const r = await call('GET', `/api/admin/knowledge/documents/${DOC_B}`, TENANT_A);
    expect(r.status).toBe(404);
    expect(r.text).not.toContain('B secret pricing');
  });

  it('foreign document chunks 404 (no content leak)', async () => {
    const r = await call('GET', `/api/admin/knowledge/documents/${DOC_B}/chunks`, TENANT_A);
    expect(r.status).toBe(404);
    expect(r.text).not.toContain('B secret chunk text');
  });

  it('foreign process/reindex 404 and never reach the pipeline', async () => {
    processCalls = [];
    const p = await call('POST', `/api/admin/knowledge/documents/${DOC_B}/process`, TENANT_A, { content: 'attacker content' });
    const ri = await call('POST', `/api/admin/knowledge/documents/${DOC_B}/reindex`, TENANT_A, { content: 'attacker content' });
    expect(p.status).toBe(404);
    expect(ri.status).toBe(404);
    expect(processCalls).toEqual([]);
    // B's row untouched (title/status not blanked by the upsert).
    const docB = store.getDocument(DOC_B);
    expect(docB?.title).toBe('B secret pricing');
    expect(docB?.status).toBe('published');
  });

  it('foreign delete 404s and B row survives', async () => {
    const r = await call('DELETE', `/api/admin/knowledge/documents/${DOC_B}`, TENANT_A);
    expect(r.status).toBe(404);
    expect(store.getDocument(DOC_B)?.tenantId).toBe(TENANT_B);
  });

  it('own document still works end to end', async () => {
    const detail = await call('GET', `/api/admin/knowledge/documents/${DOC_A}`, TENANT_A);
    expect(detail.status).toBe(200);
    expect(detail.json.title).toBe('A notes');
    const proc = await call('POST', `/api/admin/knowledge/documents/${DOC_A}/process`, TENANT_A, { content: 'fresh a content' });
    expect(proc.status).toBe(200);
    const del = await call('DELETE', `/api/admin/knowledge/documents/${DOC_A}`, TENANT_A);
    expect(del.status).toBe(200);
    expect(store.getDocument(DOC_A)).toBeNull();
  });

  it('store-level scope: foreign upsert/delete cannot touch B row', () => {
    store.upsertDocument({
      documentId: DOC_B, tenantId: TENANT_A, originalName: '', sourceType: '',
      title: '', status: 'failed', error: 'x',
    });
    expect(store.getDocument(DOC_B)?.title).toBe('B secret pricing');
    expect(store.getDocument(DOC_B)?.status).toBe('published');
  });
});
