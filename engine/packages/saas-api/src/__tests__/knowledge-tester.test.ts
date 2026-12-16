import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  KnowledgeBaseRepository, KbDocumentRepository,
} from '@conversation-engine/saas-core';
import { createKnowledgeRoutes } from '../routes/knowledge';
import {
  parseTesterRequest, evaluateTesterCase, summarizeTesterResults,
} from '../services/knowledge-tester';

describe('knowledge tester verdicts', () => {
  const deliveryChunk = {
    content: 'Delivery takes 3-5 business days Australia-wide. Shipping is free on every order.',
    score: 4.2,
    title: 'Shipping policy',
    sourceUrl: 'https://shop.example/shipping',
  };

  it('passes when the expected phrase is in retrieved chunks', () => {
    const result = evaluateTesterCase(
      { query: 'How long does delivery take?', expected: '3-5 business days' },
      [deliveryChunk],
    );
    expect(result.verdict).toBe('pass');
    expect(result.expectedFound).toBe(true);
    expect(result.chunks[0].title).toBe('Shipping policy');
  });

  it('fails when the expected phrase is missing from retrieved chunks', () => {
    const result = evaluateTesterCase(
      { query: 'How long does delivery take?', expected: 'same day' },
      [deliveryChunk],
    );
    expect(result.verdict).toBe('fail');
    expect(result.expectedFound).toBe(false);
  });

  it('fails with no retrieved chunks and says why', () => {
    const result = evaluateTesterCase({ query: 'Do you sell laptops?' }, []);
    expect(result.verdict).toBe('fail');
    expect(result.reasons.join(' ')).toContain('No knowledge chunks');
    expect(result.topScore).toBeNull();
  });

  it('uses term coverage without an expected phrase', () => {
    const strong = evaluateTesterCase(
      { query: 'delivery business days shipping' },
      [deliveryChunk],
    );
    expect(strong.verdict).toBe('pass');
    expect(strong.termCoverage).toBe(1);

    const unrelated = evaluateTesterCase(
      { query: 'warranty repair centre opening hours' },
      [deliveryChunk],
    );
    expect(unrelated.verdict).toBe('fail');
    expect(unrelated.missingTerms.length).toBeGreaterThan(0);
  });

  it('caps excerpts and summarizes a run', () => {
    const long = evaluateTesterCase(
      { query: 'delivery' },
      [{ content: `delivery ${'x'.repeat(2000)}`, score: 1 }],
    );
    expect(long.chunks[0].excerpt.length).toBeLessThanOrEqual(400);
    const summary = summarizeTesterResults([
      long,
      evaluateTesterCase({ query: 'nothing here' }, []),
    ]);
    expect(summary.total).toBe(2);
    expect(summary.fail).toBe(1);
  });

  it('validates request shape and limits', () => {
    expect(parseTesterRequest(null).ok).toBe(false);
    expect(parseTesterRequest({ cases: [] }).ok).toBe(false);
    expect(parseTesterRequest({ cases: [{ query: '  ' }] }).ok).toBe(false);
    expect(parseTesterRequest({
      cases: Array.from({ length: 11 }, () => ({ query: 'q' })),
    }).ok).toBe(false);
    expect(parseTesterRequest({ query: 'x'.repeat(501) }).ok).toBe(false);
    expect(parseTesterRequest({ query: 'ok', expected: 42 }).ok).toBe(false);
    const single = parseTesterRequest({ query: ' delivery? ', topK: 99 });
    expect(single.ok).toBe(true);
    if (single.ok) {
      expect(single.cases).toEqual([{ query: 'delivery?' }]);
      expect(single.topK).toBe(10);
    }
  });
});

describe('knowledge tester route', () => {
  let db: any;
  let app: express.Express;
  let tenantId: string;
  let owner: any;

  function request(body: any, role = 'owner'): Promise<{ status: number; body: any }> {
    return new Promise((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const payload = JSON.stringify(body);
        const r = http.request(
          {
            hostname: '127.0.0.1', port, path: '/api/knowledge/tester', method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
              'x-test-role': role,
            },
          },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => {
              server.close();
              resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
            });
          },
        );
        r.write(payload);
        r.end();
      });
    });
  }

  beforeAll(() => {
    db = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const kbRepo = new KnowledgeBaseRepository(db);
    const docRepo = new KbDocumentRepository(db);
    owner = userRepo.create({ email: 'tester@test.com', password: 'password123', name: 'Tester' });
    tenantId = tenantRepo.create({ name: 'Tester Co', ownerId: owner.id }).id;
    const kb = kbRepo.create(tenantId, 'Website: shop.example');
    const doc = docRepo.create({
      knowledgeBaseId: kb.id, tenantId, filename: 'shipping',
      sourceType: 'url' as any, sourceUrl: 'https://shop.example/shipping',
    });
    docRepo.updateStatus(doc.id, 'published' as any);
    db.prepare(
      'INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'chunk-shipping', doc.id, kb.id, tenantId,
      'Delivery takes 3-5 business days Australia-wide. Shipping is free on every order.',
      JSON.stringify({ title: 'Shipping policy', sourceUrl: 'https://shop.example/shipping' }),
      new Date().toISOString(),
    );

    app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.user = {
        sub: owner.id, email: owner.email, name: owner.name,
        tenantId, role: req.headers['x-test-role'] || 'owner',
      };
      req.tenantId = tenantId;
      next();
    });
    app.use('/api/knowledge', createKnowledgeRoutes({ db, embeddingDimension: 64 }));
  });

  afterAll(() => {
    try { db.close(); } catch { /* already closed */ }
  });

  it('runs a batch against durable chunks with pass and fail verdicts', async () => {
    const res = await request({
      cases: [
        { query: 'How long does delivery take?', expected: '3-5 business days' },
        { query: 'Do you offer same day delivery?', expected: 'same day' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ total: 2, pass: 1, weak: 0, fail: 1 });
    expect(res.body.results[0].verdict).toBe('pass');
    expect(res.body.results[0].chunks[0].excerpt).toContain('business days');
    expect(res.body.results[1].verdict).toBe('fail');
  });

  it('rejects invalid bodies and non-admin roles', async () => {
    expect((await request({ cases: [] })).status).toBe(400);
    expect((await request({ query: 'delivery?' }, 'member')).status).toBe(403);
  });
});
