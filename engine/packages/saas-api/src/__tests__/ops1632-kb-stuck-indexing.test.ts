import { describe, it, expect } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { createKbStatusRoutes } from '../routes/kb-status';
import { KbJobQueue } from '../workers/kb-job-queue';

/**
 * OPS 1632: a tenant doc stuck in an in-progress status with chunks
 * already written (writer crash between chunk insert and status flip)
 * is silently excluded by retrieval, yet kb-status counted ALL chunks
 * and reported "ready" / is_kb_indexed=true. The owner must see the
 * stuck document instead of a false ready.
 */

const db = createDatabase(':memory:');
db.exec(`CREATE TABLE IF NOT EXISTS kb_jobs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, job_type TEXT, status TEXT,
  website_url TEXT, max_depth INTEGER, max_pages INTEGER, payload TEXT,
  result TEXT, error_message TEXT, created_at TEXT, updated_at TEXT, completed_at TEXT
)`);
const now = new Date();
const iso = (d: Date) => d.toISOString();
db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
  .run('owner-1', 'owner@example.com', 'x', 'Owner', iso(now), iso(now));
for (const t of ['tenant-a', 'tenant-b']) {
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(t, t, t, 'owner-1', iso(now), iso(now));
  db.prepare(`INSERT INTO knowledge_bases (id, tenant_id, name, status, created_at, updated_at)
              VALUES (?, ?, ?, 'published', ?, ?)`)
    .run(`kb-${t}`, t, 'KB', iso(now), iso(now));
}

function insertDoc(tenant: string, id: string, status: string, updatedAt: Date, chunks: number) {
  db.prepare(`INSERT INTO kb_documents
    (id, knowledge_base_id, tenant_id, filename, source_type, status, chunk_count, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'url', ?, ?, ?, ?)`)
    .run(id, `kb-${tenant}`, tenant, `${id}.html`, status, chunks, iso(updatedAt), iso(updatedAt));
  for (let i = 0; i < chunks; i++) {
    db.prepare(`INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, created_at)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run(`${id}-chunk-${i}`, id, `kb-${tenant}`, tenant, `content ${i}`, iso(updatedAt));
  }
}

const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
const twoMinutesAgo = new Date(now.getTime() - 2 * 60 * 1000);

// tenant-a: ONLY a stuck pending doc with chunks written — retrieval
// serves nothing, kb-status must not say ready.
insertDoc('tenant-a', 'doc-stuck', 'pending', twoHoursAgo, 3);
// tenant-b: published doc (servable) + stuck processing doc + fresh pending doc.
insertDoc('tenant-b', 'doc-live', 'published', twoHoursAgo, 2);
insertDoc('tenant-b', 'doc-stuck-b', 'processing', twoHoursAgo, 1);
insertDoc('tenant-b', 'doc-fresh', 'pending', twoMinutesAgo, 1);

async function request(app: express.Express, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
      });
      r.on('error', reject);
      r.end();
    });
  });
}

function appAs(tenantId: string) {
  const a = express();
  a.use(express.json());
  a.use('/api/tenants', (req: any, _res: any, next: any) => {
    req.user = { sub: 'user-1', role: 'admin', tenantId };
    req.tenantId = tenantId;
    next();
  }, createKbStatusRoutes({ db: db as any, kbJobQueue: new KbJobQueue(db as any) }));
  return a;
}

describe('kb-status stuck indexing surface', () => {
  it('stuck pending doc with chunks is not reported ready', async () => {
    const res = await request(appAs('tenant-a'), '/api/tenants/tenant-a/kb-status');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('stuck');
    expect(res.body.is_kb_indexed).toBe(false);
    expect(res.body.chunk_count).toBe(3);
    expect(res.body.servable_chunk_count).toBe(0);
    expect(res.body.stuck_document_count).toBe(1);
    expect(res.body.stuck_documents).toHaveLength(1);
    expect(res.body.stuck_documents[0]).toMatchObject({
      documentId: 'doc-stuck', status: 'pending', chunkCount: 3,
    });
  });

  it('published content stays ready while stuck doc is still surfaced; fresh pending is not stuck', async () => {
    const res = await request(appAs('tenant-b'), '/api/tenants/tenant-b/kb-status');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    expect(res.body.is_kb_indexed).toBe(true);
    expect(res.body.servable_chunk_count).toBe(2);
    expect(res.body.stuck_document_count).toBe(1);
    expect(res.body.stuck_documents.map((d: any) => d.documentId)).toEqual(['doc-stuck-b']);
  });

  it('stuck surface is tenant-scoped (cross-tenant still 403)', async () => {
    const res = await request(appAs('tenant-a'), '/api/tenants/tenant-b/kb-status');
    expect(res.status).toBe(403);
  });
});
