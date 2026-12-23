/**
 * Team 8 — P0 Phase 1 approve post-kbWriter failure (2026-12-23, wired-dark).
 *
 * Audit finding: approve claims the suggestion ('applied') before kbWriter
 * and reverts the claim only when kbWriter itself throws. If kbWriter
 * SUCCEEDS but the follow-up bookkeeping fails (resolving the cluster's
 * open questions, or bumping resolution_count), the error propagated with
 * the suggestion left 'applied' and the gap still open: the owner could
 * never retry the same suggestion (409 not-active), the ranked gap stayed
 * on the dashboard, and re-drafting minted a NEW suggestionId — so the
 * kbWriter suggestionId dedupe could not stop a duplicate KB document.
 * Fix: the whole post-claim sequence (kbWriter + resolve bookkeeping) is
 * one failure unit — any failure reverts applied -> active and rethrows,
 * so the owner retries the SAME suggestionId and the production kbWriter
 * adapter dedupes the already-written answer. No migration, flag OFF.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  recordTurnQuality,
  recordTurnQualityAsync,
  rankedKnowledgeGaps,
  rankedKnowledgeGapsAsync,
  draftKbSuggestion,
  draftKbSuggestionAsync,
} from '../services/knowledge-quality/knowledge-quality-store';
import {
  approveKbSuggestion,
  approveKbSuggestionAsync,
} from '../services/knowledge-quality/knowledge-quality-store';
import {
  mountKnowledgeQualityRoutes,
  recordTurnQualityFireAndForget,
} from '../services/knowledge-quality/wiring';

const TENANT_A = 'tenant-a';
let db: any;
let asyncDb: any;

function seedTenant(id: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

const gapInput = {
  tenantId: TENANT_A,
  conversationId: 'conv-resolve-fail',
  question: 'How long does shipping to Sydney take?',
  responseText: "I don't have that in the details listed here, but I can help with our products.",
  businessType: 'ecommerce',
};

function statusOf(suggestionId: string): string {
  return db.prepare('SELECT status FROM knowledge_suggestions WHERE id = ?').get(suggestionId).status;
}

function openQuestions(): number {
  return db
    .prepare('SELECT COUNT(*) AS c FROM unanswered_questions WHERE resolved_at IS NULL')
    .get().c;
}

/** kbWriter double with the production adapter's contract: a repeat call
 *  for the same suggestionId writes no duplicate document. */
function dedupingKbWriter() {
  const calls: any[] = [];
  const written = new Set<string>();
  const kbWriter = (e: any) => {
    calls.push(e);
    written.add(e.suggestionId);
  };
  return { kbWriter, calls, documents: () => written.size };
}

async function seedDraftAsync() {
  await recordTurnQualityAsync(asyncDb, gapInput);
  const [gap] = await rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
  return draftKbSuggestionAsync(asyncDb, TENANT_A, gap.clusterId);
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('approve resolve-failure — async production path', () => {
  it('resolve UPDATE failure after kbWriter success reverts to active; retry same id, no duplicate KB', async () => {
    const draft = await seedDraftAsync();
    const { kbWriter, calls, documents } = dedupingKbWriter();
    let failResolve = true;
    const flaky = {
      query: (sql: string, params?: unknown[]) => asyncDb.query(sql, params),
      get: (sql: string, params?: unknown[]) => asyncDb.get(sql, params),
      exec: (sql: string) => asyncDb.exec(sql),
      run: (sql: string, params?: unknown[]) => {
        if (failResolve && sql.includes('UPDATE unanswered_questions SET resolved_at')) {
          return Promise.reject(new Error('pool connection lost'));
        }
        return asyncDb.run(sql, params);
      },
    };
    await expect(
      approveKbSuggestionAsync(flaky as any, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'Ships in 3 days.',
        kbWriter,
      }),
    ).rejects.toThrow(/pool connection lost/);
    // Not stranded 'applied' with the gap open: owner can retry.
    expect(statusOf(draft.suggestionId)).toBe('active');
    expect(openQuestions()).toBe(1);
    expect(documents()).toBe(1);

    failResolve = false;
    const res = await approveKbSuggestionAsync(flaky as any, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Ships in 3 days.',
      kbWriter,
    });
    expect(res.resolvedQuestions).toBe(1);
    expect(statusOf(draft.suggestionId)).toBe('applied');
    expect(openQuestions()).toBe(0);
    // Retry carried the SAME suggestionId, so the adapter dedupe held.
    expect(calls).toHaveLength(2);
    expect(calls[0].suggestionId).toBe(draft.suggestionId);
    expect(calls[1].suggestionId).toBe(draft.suggestionId);
    expect(documents()).toBe(1);
  });

  it('resolution_count failure after questions resolved also reverts; retry completes', async () => {
    const draft = await seedDraftAsync();
    const { kbWriter, documents } = dedupingKbWriter();
    let failCount = true;
    const flaky = {
      query: (sql: string, params?: unknown[]) => asyncDb.query(sql, params),
      get: (sql: string, params?: unknown[]) => asyncDb.get(sql, params),
      exec: (sql: string) => asyncDb.exec(sql),
      run: (sql: string, params?: unknown[]) => {
        if (failCount && sql.includes('SET resolution_count')) {
          return Promise.reject(new Error('pool connection lost'));
        }
        return asyncDb.run(sql, params);
      },
    };
    await expect(
      approveKbSuggestionAsync(flaky as any, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'Ships in 3 days.',
        kbWriter,
      }),
    ).rejects.toThrow(/pool connection lost/);
    expect(statusOf(draft.suggestionId)).toBe('active');

    failCount = false;
    await approveKbSuggestionAsync(flaky as any, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Ships in 3 days.',
      kbWriter,
    });
    expect(statusOf(draft.suggestionId)).toBe('applied');
    expect(openQuestions()).toBe(0);
    expect(documents()).toBe(1);
  });
});

describe('approve resolve-failure — sync mirror', () => {
  it('resolve UPDATE failure reverts to active; retry same id, no duplicate KB', async () => {
    recordTurnQuality(db, gapInput);
    const [gap] = rankedKnowledgeGaps(db, TENANT_A);
    const draft = draftKbSuggestion(db, TENANT_A, gap.clusterId);
    const { kbWriter, calls, documents } = dedupingKbWriter();
    let failResolve = true;
    const flaky = {
      exec: (sql: string) => db.exec(sql),
      prepare: (sql: string) => {
        const stmt = db.prepare(sql);
        return {
          get: (...p: any[]) => stmt.get(...p),
          all: (...p: any[]) => stmt.all(...p),
          run: (...p: any[]) => {
            if (failResolve && sql.includes('UPDATE unanswered_questions SET resolved_at')) {
              throw new Error('database is locked');
            }
            return stmt.run(...p);
          },
        };
      },
    };
    await expect(
      approveKbSuggestion(flaky as any, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'Ships in 3 days.',
        kbWriter,
      }),
    ).rejects.toThrow(/database is locked/);
    expect(statusOf(draft.suggestionId)).toBe('active');
    expect(openQuestions()).toBe(1);

    failResolve = false;
    const res = await approveKbSuggestion(flaky as any, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Ships in 3 days.',
      kbWriter,
    });
    expect(res.resolvedQuestions).toBe(1);
    expect(statusOf(draft.suggestionId)).toBe('applied');
    expect(openQuestions()).toBe(0);
    expect(calls).toHaveLength(2);
    expect(documents()).toBe(1);
  });
});

describe('approve resolve-failure — flag OFF zero-asar', () => {
  it('flag OFF mounts nothing (404) and records nothing (zero DB calls)', async () => {
    let dbCalls = 0;
    const counting = {
      query: async () => { dbCalls++; return []; },
      get: async () => { dbCalls++; return undefined; },
      run: async () => { dbCalls++; return { changes: 0 }; },
      exec: async () => { dbCalls++; },
    };
    const app = express();
    app.use(express.json());
    const mounted = mountKnowledgeQualityRoutes(app, {
      auth: (_req: any, _res: any, next: any) => next(),
      tenantGuard: (_req: any, _res: any, next: any) => next(),
      tenantAccessGuard: (_req: any, _res: any, next: any) => next(),
      ownerGate: (_req: any, _res: any, next: any) => next(),
      asyncDb: counting as any,
      kbWriter: () => {},
      env: {},
    });
    expect(mounted).toBe(false);
    const started = recordTurnQualityFireAndForget(
      { asyncDb: counting as any, env: {} },
      { ...gapInput },
    );
    expect(started).toBe(false);
    expect(dbCalls).toBe(0);

    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const gaps = await fetch(`http://127.0.0.1:${port}/api/knowledge-quality/gaps`);
      expect(gaps.status).toBe(404);
      const approve = await fetch(
        `http://127.0.0.1:${port}/api/knowledge-quality/suggestions/abc/approve`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ answer: 'Ships in 3 days.' }),
        },
      );
      expect(approve.status).toBe(404);
    } finally {
      server.close();
    }
    expect(dbCalls).toBe(0);
  });
});
