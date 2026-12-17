import { describe, it, expect, afterAll } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase } from '@conversation-engine/saas-core';
import { createPublicRoutes } from '../routes/public';
import { createWebsiteScannerRoutes } from '../routes/website-scanner';
import { createKnowledgeRoutes } from '../routes/knowledge';

// Abuse/cost batch H: dedicated budgets for expensive or
// email-generating public endpoints, per-tenant scan-start budget,
// and a one-crawl-per-tenant in-flight guard.

async function call(app: express.Express, method: string, path: string, body?: any) {
  const http = require('http');
  return new Promise<{ status: number; body: any }>((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const data = body ? JSON.stringify(body) : '';
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res: any) => {
          let out = '';
          res.on('data', (c: string) => (out += c));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: out ? JSON.parse(out) : null });
          });
        },
      );
      if (data) r.write(data);
      r.end();
    });
  });
}

describe('public endpoint budgets', () => {
  it('preview-scan is capped at 5/min/IP (each request fans out into server-side fetches)', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/public', createPublicRoutes({} as any, {} as any));
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      // Invalid URL: handler rejects without any outbound fetch, but
      // the limiter must still count the attempt.
      const res = await call(app, 'POST', '/api/public/preview-scan', { url: 'not-a-url' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5)).not.toContain(429);
    expect(statuses[5]).toBe(429);
  });

  it('lead capture is capped at 15/min/IP (each lead can send a sales email)', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/public', createPublicRoutes({} as any, {} as any));
    let last = 0;
    for (let i = 0; i < 16; i++) {
      const res = await call(app, 'POST', '/api/public/leads', { source: 'bogus' });
      last = res.status;
      if (i < 15) expect(res.status).not.toBe(429);
    }
    expect(last).toBe(429);
  });
});

describe('knowledge scan/crawl abuse guards', () => {
  it('scan starts are capped per tenant (parallel-crawl cost)', async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = 'tenant-abuse';
      req.user = { sub: 'u1', tenantId: 'tenant-abuse', role: 'owner' };
      next();
    });
    const scanner = { startScan: () => ({ id: 'scan-1', status: 'queued' }) };
    app.use('/api/knowledge', createWebsiteScannerRoutes({
      scanner: scanner as any, scanRepo: {} as any, pageRepo: {} as any,
    }));
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await call(app, 'POST', '/api/knowledge/scan', { url: 'https://acme.example/' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5)).toEqual([202, 202, 202, 202, 202]);
    expect(statuses[5]).toBe(429);
  });

  const TEST_DB = join(__dirname, '__test_abuse_1153__.db');
  afterAll(() => {
    for (const suffix of ['', '-wal', '-shm']) {
      const p = TEST_DB + suffix;
      if (existsSync(p)) rmSync(p);
    }
  });

  it('a second crawl for the same tenant is refused while one is in flight', async () => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    const db = createDatabase(TEST_DB) as unknown as Database.Database;
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = 'tenant-crawl';
      req.user = { sub: 'u1', tenantId: 'tenant-crawl', role: 'owner' };
      next();
    });
    app.use('/api/knowledge', createKnowledgeRoutes({ db: db as any, embeddingDimension: 64 }));

    const [a, b] = await Promise.all([
      call(app, 'POST', '/api/knowledge/crawl', { url: 'https://93.184.216.34' }),
      call(app, 'POST', '/api/knowledge/crawl', { url: 'https://93.184.216.34' }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([202, 409]);
    const refused = a.status === 409 ? a : b;
    expect(refused.body.code).toBe('CRAWL_ALREADY_RUNNING');
    db.close();
  });
});
