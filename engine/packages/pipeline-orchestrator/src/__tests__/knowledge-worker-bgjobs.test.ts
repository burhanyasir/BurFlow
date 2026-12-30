import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { KnowledgeWorker } from '../knowledge-worker';

// Background-jobs hunt 2026-12-20 P1-2: knowledge worker atomic
// claim, missing-content terminal fail, stale processing reclaim.

let db: Database.Database;
let processDocument: ReturnType<typeof vi.fn>;
let upserts: any[];
let worker: KnowledgeWorker;

function insertDoc(id: string, status: string, opts: { sourceType?: string; updatedAt?: string } = {}) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO knowledge_queue (document_id, tenant_id, source_type, original_name, content_hash, status, error, queued_at, updated_at)
     VALUES (?, 'tenant-1', ?, ?, 'h', ?, NULL, ?, ?)`,
  ).run(id, opts.sourceType || 'text', opts.sourceType === 'url' ? 'https://bg.test/' : `${id}.txt`,
    status, now, opts.updatedAt || now);
}

function statusOf(id: string) {
  return db.prepare('SELECT status, error FROM knowledge_queue WHERE document_id = ?').get(id) as any;
}

async function poll() {
  await (worker as any).poll();
  // processItem is fire-and-forget from poll; let it settle.
  for (let i = 0; i < 50 && (worker as any).activeJobs > 0; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE knowledge_queue (
    document_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, source_type TEXT NOT NULL,
    original_name TEXT NOT NULL, content_hash TEXT, status TEXT NOT NULL DEFAULT 'queued',
    error TEXT, queued_at TEXT NOT NULL, updated_at TEXT NOT NULL);`);
  processDocument = vi.fn(async (documentId: string) => {
    db.prepare("UPDATE knowledge_queue SET status = 'published' WHERE document_id = ?").run(documentId);
    return { chunks: [{}, {}], knowledgeVersion: 1 };
  });
  upserts = [];
  const pipeline: any = { db, processDocument, processParsedDocument: vi.fn() };
  const adminStore: any = { upsertDocument: (d: any) => upserts.push(d) };
  worker = new KnowledgeWorker(pipeline, adminStore, { pollIntervalMs: 60_000 });
  (worker as any).running = true; // poll directly, no timer
});

describe('P1-2 knowledge worker claim', () => {
  it('duplicate polls do not double-process the same document', async () => {
    insertDoc('doc-1', 'queued');
    worker.registerContent('doc-1', 'hello knowledge');
    let release!: () => void;
    processDocument.mockImplementation(async (documentId: string) => {
      await new Promise<void>((r) => { release = r; });
      db.prepare("UPDATE knowledge_queue SET status = 'published' WHERE document_id = ?").run(documentId);
      return { chunks: [{}], knowledgeVersion: 1 };
    });

    await (worker as any).poll();
    // Row was claimed before work started, so it is no longer queued.
    expect(statusOf('doc-1').status).toBe('processing');
    await (worker as any).poll();
    await (worker as any).poll();
    expect(processDocument).toHaveBeenCalledTimes(1);
    // Claimed mode is passed so the pipeline fences on our claim.
    expect(processDocument.mock.calls[0][4]).toEqual({ claimed: true, tenantId: 'tenant-1' });

    release();
    for (let i = 0; i < 50 && (worker as any).activeJobs > 0; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(statusOf('doc-1').status).toBe('published');
  });

  it('missing content (restart) fails terminally instead of warn-looping', async () => {
    insertDoc('doc-gone', 'queued');
    insertDoc('doc-next', 'queued');
    worker.registerContent('doc-next', 'fresh content');

    await poll();
    const gone = statusOf('doc-gone');
    expect(gone.status).toBe('failed');
    expect(gone.error).toMatch(/no longer available/i);
    expect(upserts.some((u) => u.documentId === 'doc-gone' && u.status === 'warning')).toBe(true);
    // Head-of-line no longer blocked: the next document processed.
    expect(statusOf('doc-next').status).toBe('published');

    // A later poll does not re-touch the failed row.
    await poll();
    expect(processDocument).toHaveBeenCalledTimes(1);
    expect(statusOf('doc-gone').status).toBe('failed');
  });

  it('stale processing is reclaimed and reprocessed; fresh processing is left alone', async () => {
    const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    insertDoc('doc-stale', 'processing', { updatedAt: stale });
    insertDoc('doc-fresh', 'processing');
    worker.registerContent('doc-stale', 'recovered content');

    await poll();
    expect(processDocument).toHaveBeenCalledTimes(1);
    expect(processDocument.mock.calls[0][0]).toBe('doc-stale');
    expect(statusOf('doc-stale').status).toBe('published');
    expect(statusOf('doc-fresh').status).toBe('processing');
  });

  it('processing failure marks the queue row failed (no stuck processing)', async () => {
    insertDoc('doc-err', 'queued');
    worker.registerContent('doc-err', 'boom content');
    processDocument.mockRejectedValue(new Error('embedding provider down'));

    await poll();
    const row = statusOf('doc-err');
    expect(row.status).toBe('failed');
    expect(row.error).toMatch(/embedding provider down/);
  });
});
