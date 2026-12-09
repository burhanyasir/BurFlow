import { describe, it, expect } from 'vitest';
import express from 'express';
import { loadWidgetKnowledgeChunks, countTenantKnowledgeChunks } from '../utils/knowledge-chunks';
import { createWidgetRoutes } from '../routes/widget';
import { assertStrongProductionSecret, parseTrustProxy } from '../utils/env-config';
import type { SqlDatabase } from '@conversation-engine/saas-core';

/**
 * Regression: widget starter options / business profile never loaded in
 * production. The widget routes received the primary (PostgreSQL) db as
 * "knowledgeDb" and loadKnowledgeChunks bailed out on PostgreSQL, while
 * kb_chunks actually lives on that primary db and knowledge_snapshots on
 * the dedicated SQLite file. The startup no-knowledge check likewise
 * counted kb_chunks on the wrong database.
 */

const CHUNK_ROWS = [
  { content: 'Aurora Wireless Headphones — $129 with free shipping.', metadata: '{"title":"Headphones"}' },
  { content: '30-day no-questions-asked return policy. Add to cart and checkout in minutes.', metadata: '{}' },
];

function fakeDb(dialect: 'postgres' | 'sqlite', handler: (sql: string) => any): SqlDatabase {
  return {
    dialect,
    prepare: (sql: string) => ({
      get: () => handler(sql),
      all: () => handler(sql),
      run: () => ({ changes: 0 }),
    }),
    exec: () => {},
    transaction: (fn: any) => fn,
    close: () => {},
  } as SqlDatabase;
}

const pgPrimaryWithChunks = fakeDb('postgres', (sql) => {
  if (sql.includes('COUNT(*)')) return { c: CHUNK_ROWS.length };
  if (sql.includes('kb_chunks')) return CHUNK_ROWS;
  throw new Error(`unexpected query on primary: ${sql}`);
});

const emptySqliteKnowledge = fakeDb('sqlite', () => []);

describe('widget knowledge DB wiring (production PostgreSQL)', () => {
  it('loads kb_chunks from the PostgreSQL primary db', () => {
    const chunks = loadWidgetKnowledgeChunks(pgPrimaryWithChunks, emptySqliteKnowledge, 'tenant-1');
    expect(chunks).toHaveLength(2);
    expect(chunks[0].content).toContain('Headphones');
    expect(chunks[0].metadata).toEqual({ title: 'Headphones' });
  });

  it('falls back to knowledge_snapshots on the SQLite knowledge db', () => {
    const pgEmpty = fakeDb('postgres', () => []);
    const sqliteSnapshots = fakeDb('sqlite', (sql) => {
      if (sql.includes('knowledge_snapshots')) {
        return [{ chunk_data: JSON.stringify([{ content: 'Snapshot chunk', metadata: {} }]) }];
      }
      return [];
    });
    const chunks = loadWidgetKnowledgeChunks(pgEmpty, sqliteSnapshots, 'tenant-1');
    expect(chunks).toEqual([{ content: 'Snapshot chunk', metadata: {} }]);
  });

  it('startup count reads kb_chunks from the primary db, not the knowledge db', () => {
    expect(countTenantKnowledgeChunks(pgPrimaryWithChunks, emptySqliteKnowledge, 'tenant-1')).toBe(2);
  });

  it('widget config derives starter options from PostgreSQL kb_chunks', async () => {
    const widgetConfigRepo = {
      get: () => ({
        theme: 'light', position: 'bottom-right', primaryColor: '#111111',
        companyName: 'Acme', greeting: 'Hi', launcherText: 'Chat',
        businessProfile: {}, starterOptions: [], suggestedActions: [],
        allowedDomains: [], autoOpen: false, autoOpenDelay: 3,
      }),
    } as any;
    const app = express();
    app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, undefined, undefined, {
      primaryDb: pgPrimaryWithChunks,
      knowledgeDb: emptySqliteKnowledge,
    }));
    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/widget/config/tenant-1`);
      const body = await res.json() as any;
      expect(res.status).toBe(200);
      expect(body.starterOptions.length).toBeGreaterThan(0);
      expect(body.businessProfile.businessType).toBe('ecommerce');
    } finally {
      server.close();
    }
  });
});

describe('production secret strength', () => {
  it('rejects short and placeholder secrets without echoing them', () => {
    expect(() => assertStrongProductionSecret('JWT_SECRET', 'short')).toThrow(/too short/);
    expect(() => assertStrongProductionSecret('JWT_SECRET', 'generate-a-64-char-random-secret-value')).toThrow(/placeholder/);
    expect(() => assertStrongProductionSecret('JWT_SECRET', undefined)).toThrow(/required/);
    expect(() => assertStrongProductionSecret('JWT_SECRET', 'x'.repeat(40))).toThrow(/entropy/);
  });

  it('accepts a long random-looking secret', () => {
    expect(() => assertStrongProductionSecret('JWT_SECRET', 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j')).not.toThrow();
  });

  it('parses trust proxy settings', () => {
    expect(parseTrustProxy(undefined, 'production')).toBe(1);
    expect(parseTrustProxy(undefined, 'development')).toBe(false);
    expect(parseTrustProxy('2', 'production')).toBe(2);
    expect(parseTrustProxy('false', 'production')).toBe(false);
    expect(() => parseTrustProxy('banana', 'production')).toThrow(/TRUST_PROXY/);
  });
});
