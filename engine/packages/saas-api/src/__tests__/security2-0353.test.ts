import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, SubscriptionRepository,
} from '@conversation-engine/saas-core';
import type Database from 'better-sqlite3';
import { customCssError, sanitizePublicCss } from '../utils/branding-validation';
import { createRateLimit } from '../middleware/rate-limit';
import { createKnowledgeRoutes } from '../routes/knowledge';

/**
 * Security P1 batch 2 (2026-12-21): custom-CSS escape/unscoped selectors,
 * knowledge upload plan-limit bypass, rate-limiter eviction reset.
 */
describe('custom CSS escape + scoping', () => {
  it('rejects CSS-escape forms of external-resource vectors', () => {
    const payloads = [
      '.cw-bubble{background:\\75 rl(https://evil.example/x)}',
      '.cw-bubble{background:\\75\\72\\6c(https://evil.example/x)}',
      '.cw-bubble{background:u\\72l(https://evil.example/x)}',
      '@\\69mport "https://evil.example/x.css";',
      '\\40import "https://evil.example/x.css";',
      '.cw-bubble{background:image\\-set("https://evil.example/x" 1x)}',
      '.cw-bubble{background:\\75rl(https://evil.example/x)}',
    ];
    for (const p of payloads) expect(customCssError('customCss', p), p).toBeTruthy();
  });

  it('rejects unscoped / host-escaping selectors', () => {
    const payloads = [
      'body{display:none}',
      '*{display:none}',
      'input[type=password]{opacity:0}',
      '.cw-bubble, body{display:none}',
      '.cw-bubble ~ *{display:none}',
      '.cw-bubble + div{display:none}',
      'body:has(.cw-bubble){display:none}',
      '@media (max-width:600px){body{display:none}}',
      ':root{--cw-primary-color:red} body{margin:0}',
      ':root{color:red}',
      '*:not(.cw-bubble){display:none}',
      '@keyframes pulse{from{opacity:1}to{opacity:.5}}',
      '@font-face{font-family:x;src:local(x)}',
    ];
    for (const p of payloads) expect(customCssError('customCss', p), p).toBeTruthy();
  });

  it('accepts widget-scoped CSS incl. @media/@keyframes/descendants', () => {
    const ok = [
      '.cw-bubble{border-radius:4px}',
      '.cw-container .cw-header{color:#fff}',
      '.cw-bubble:hover{transform:scale(1.05)}',
      '#cw-widget-custom{color:red}',
      '@media (max-width:600px){.cw-bubble{bottom:8px}}',
      '@keyframes cw-pulse{from{opacity:1}to{opacity:.5}} .cw-bubble{animation:cw-pulse 1s}',
      '[data-cw-theme="dark"] .cw-container{background:#111}',
      ':root{--cw-primary-color:#123456}',
      'div.cw-bubble{border-radius:4px}',
      '.cw-btn:not(.cw-btn-disabled){opacity:1}',
      '.cw-container{color:red; .cw-header{color:#fff}}',
      '',
    ];
    for (const p of ok) expect(customCssError('customCss', p), p).toBeNull();
  });

  it('sanitizePublicCss drops legacy escaped/unscoped CSS, keeps scoped', () => {
    expect(sanitizePublicCss('.cw-bubble{background:\\75 rl(https://evil.example/x)}', 5000)).not.toContain('evil.example');
    expect(sanitizePublicCss('body{display:none}', 5000)).not.toContain('display:none');
    expect(sanitizePublicCss('.cw-bubble{border-radius:4px}', 5000)).toContain('border-radius');
  });
});

describe('rate limiter eviction', () => {
  function run(limiter: any, key: string) {
    return new Promise<number>((resolve) => {
      const req: any = { ip: key, headers: {} };
      const res: any = {
        setHeader: () => {},
        status: (code: number) => ({ json: () => resolve(code) }),
      };
      limiter(req, res, () => resolve(200));
    });
  }

  it('flooding distinct keys does not evict/reset a near-limit live bucket', async () => {
    const limiter = createRateLimit({ windowMs: 60_000, max: 3, maxKeys: 50 });
    // Victim/attacker login bucket at the cap.
    expect(await run(limiter, 'victim')).toBe(200);
    expect(await run(limiter, 'victim')).toBe(200);
    expect(await run(limiter, 'victim')).toBe(200);
    expect(await run(limiter, 'victim')).toBe(429);
    // Flood with distinct one-shot keys to force eviction.
    for (let i = 0; i < 200; i++) await run(limiter, `flood-${i}`);
    // Bucket must NOT have been reset by eviction.
    expect(await run(limiter, 'victim')).toBe(429);
  });

  it('new keys still get a bucket after flood (low-count entries evicted)', async () => {
    const limiter = createRateLimit({ windowMs: 60_000, max: 3, maxKeys: 50 });
    for (let i = 0; i < 200; i++) await run(limiter, `flood-${i}`);
    expect(await run(limiter, 'legit-new')).toBe(200);
    expect(await run(limiter, 'legit-new')).toBe(200);
    expect(await run(limiter, 'legit-new')).toBe(200);
    expect(await run(limiter, 'legit-new')).toBe(429);
  });
});

describe('knowledge upload plan limits', () => {
  const TEST_DB = join(__dirname, '__test_security2_0353__.db');
  let db: Database.Database;
  let app: express.Express;
  let server: http.Server;
  let port: number;
  const tenants: Record<string, string> = {};

  function seedTenant(name: string): string {
    const user = new UserRepository(db as any).create({
      email: `${name}@example.com`, password: 'password123', name,
    });
    const tenant = new TenantRepository(db as any).create({ name, ownerId: user.id });
    new SubscriptionRepository(db as any).init(tenant.id, 'free');
    tenants[name] = tenant.id;
    return tenant.id;
  }

  function seedDocs(tenantId: string, n: number, sourceUrl: (i: number) => string) {
    const now = new Date().toISOString();
    let kb = db.prepare('SELECT id FROM knowledge_bases WHERE tenant_id = ?').get(tenantId) as any;
    if (!kb) {
      const id = `kb-${tenantId}`;
      db.prepare('INSERT INTO knowledge_bases (id, tenant_id, name, created_at, updated_at) VALUES (?,?,?,?,?)')
        .run(id, tenantId, 'KB', now, now);
      kb = { id };
    }
    for (let i = 0; i < n; i++) {
      db.prepare(
        `INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, source_url, status, chunk_count, created_at, updated_at)
         VALUES (?,?,?,?,'url',?,'published',1,?,?)`,
      ).run(`doc-${tenantId}-${sourceUrl(i)}-${i}`, kb.id, tenantId, `f${i}.txt`, sourceUrl(i), now, now);
    }
    return kb.id;
  }

  function post(path: string, tenantId: string, body: any) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const payload = JSON.stringify(body);
      const req = http.request({
        hostname: '127.0.0.1', port, path, method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(payload)),
          'x-test-tenant': tenantId,
        },
      }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { parsed = data; }
          resolve({ status: res.statusCode || 0, body: parsed });
        });
      });
      req.write(payload);
      req.end();
    });
  }

  const upload = (tenantId: string, content = 'hello knowledge world, this is a document.') =>
    post('/api/knowledge/upload', tenantId, { filename: 'doc.txt', sourceType: 'text', content });

  beforeAll(async () => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB) as unknown as Database.Database;
    app = express();
    app.use(express.json({ limit: '12mb' }));
    app.use((req: any, _res, next) => {
      req.user = { sub: 'u1', tenantId: req.headers['x-test-tenant'], role: 'owner' };
      req.tenantId = req.headers['x-test-tenant'];
      next();
    });
    app.use('/api/knowledge', createKnowledgeRoutes({
      db: db as any,
      embeddingDimension: 64,
      subRepo: new SubscriptionRepository(db as any),
    } as any));
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => { port = (server.address() as any).port; resolve(); });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try { db.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('free tenant at 5 uploaded documents cannot upload or FAQ more (402)', async () => {
    const t = seedTenant('atlimit');
    seedDocs(t, 5, (i) => `upload://seed-${i}`);
    expect((await upload(t)).status).toBe(402);
    const faq = await post('/api/knowledge/upload/faq', t, { filename: 'faq.txt', content: 'Q: a?\nA: b.' });
    expect(faq.status).toBe(402);
  });

  it('crawled website pages do not consume the uploaded-document allowance', async () => {
    const t = seedTenant('crawled');
    seedDocs(t, 50, (i) => `https://shop.example/page-${i}`);
    expect((await upload(t)).status).toBe(202);
  });

  it('parallel upload burst cannot exceed the document limit', async () => {
    const t = seedTenant('burst');
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      upload(t, `burst document ${i} with some unique knowledge content ${i}.`)));
    const accepted = results.filter((r) => r.status === 202).length;
    expect(accepted).toBeLessThanOrEqual(5);
    expect(results.some((r) => r.status === 402)).toBe(true);
  });

  it('free tenant over storage limit cannot upload more (402)', async () => {
    const t = seedTenant('storage');
    const kbId = seedDocs(t, 1, () => 'upload://big');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, embedding, metadata, created_at)
       VALUES (?,?,?,?,?, zeroblob(?), '{}', ?)`,
    ).run(`chunk-${t}`, `doc-${t}-upload://big-0`, kbId, t, 'x', 51 * 1024 * 1024, now);
    expect((await upload(t)).status).toBe(402);
  });
});
