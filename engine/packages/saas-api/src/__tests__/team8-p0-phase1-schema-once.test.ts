/**
 * Team 8 — P0 Phase 1 schema-DDL-once (2026-12-22, wired-dark).
 *
 * Audit finding: with the flag ON, recordTurnQualityAsync ran
 * ensureKnowledgeQualitySchemaAsync on EVERY chat turn — 3 DDL
 * statements (CREATE TABLE IF NOT EXISTS + 2 CREATE INDEX) before the
 * insert, on the production Postgres pool. Migration 025 already
 * creates the table, so per-turn DDL is pure lock/catalog contention
 * on the hot path (and needs DDL privileges at runtime forever).
 * conversationQualityAsync/qualitySummaryAsync did the same per
 * dashboard call; the sync twins likewise per call.
 * Fix: DDL once per db instance (WeakMap/WeakSet memo, concurrent
 * first calls share one promise, a failed attempt is evicted so the
 * next call retries). New instance (restart/reconnect) re-runs the
 * idempotent IF NOT EXISTS once. No migration, flag stays OFF.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  ensureKnowledgeQualitySchema,
  ensureKnowledgeQualitySchemaAsync,
  recordTurnQuality,
  recordTurnQualityAsync,
  qualitySummary,
  qualitySummaryAsync,
} from '../services/knowledge-quality/knowledge-quality-store';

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

const turnInput = {
  tenantId: TENANT_A,
  conversationId: 'conv-schema',
  question: 'How long does shipping to Sydney take?',
  responseText: "I don't have that in the details listed here, but I can help with our products.",
  businessType: 'ecommerce',
};

/** Async wrapper counting DDL exec calls (the per-turn cost). */
function countingAsync() {
  let execCalls = 0;
  const wrapped = {
    query: (sql: string, params?: unknown[]) => asyncDb.query(sql, params),
    get: (sql: string, params?: unknown[]) => asyncDb.get(sql, params),
    run: (sql: string, params?: unknown[]) => asyncDb.run(sql, params),
    exec: (sql: string) => { execCalls++; return asyncDb.exec(sql); },
  };
  return { wrapped, execCalls: () => execCalls };
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('schema DDL once per db instance', () => {
  it('async: many turns + summaries run DDL exactly once, rows still recorded', async () => {
    const { wrapped, execCalls } = countingAsync();
    for (let i = 0; i < 5; i++) {
      await recordTurnQualityAsync(wrapped as any, turnInput);
    }
    const summary = await qualitySummaryAsync(wrapped as any, TENANT_A);
    expect(execCalls()).toBe(1);
    expect(summary.turnCount).toBe(5);
    expect(
      db.prepare('SELECT COUNT(*) AS c FROM conversation_quality_turns WHERE tenant_id = ?')
        .get(TENANT_A).c,
    ).toBe(5);
  });

  it('async: concurrent first calls share one DDL run', async () => {
    const { wrapped, execCalls } = countingAsync();
    await Promise.all([
      ensureKnowledgeQualitySchemaAsync(wrapped as any),
      ensureKnowledgeQualitySchemaAsync(wrapped as any),
      recordTurnQualityAsync(wrapped as any, turnInput),
    ]);
    expect(execCalls()).toBe(1);
  });

  it('async: a failed DDL attempt is evicted — next call retries and succeeds', async () => {
    let attempts = 0;
    const flaky = {
      query: (sql: string, params?: unknown[]) => asyncDb.query(sql, params),
      get: (sql: string, params?: unknown[]) => asyncDb.get(sql, params),
      run: (sql: string, params?: unknown[]) => asyncDb.run(sql, params),
      exec: (sql: string) => {
        attempts++;
        if (attempts === 1) return Promise.reject(new Error('transient DDL failure'));
        return asyncDb.exec(sql);
      },
    };
    await expect(recordTurnQualityAsync(flaky as any, turnInput))
      .rejects.toThrow('transient DDL failure');
    const ok = await recordTurnQualityAsync(flaky as any, turnInput);
    expect(ok.qualityTurnId).toBeTruthy();
    expect(attempts).toBe(2);
    // And after success it is memoized again.
    await recordTurnQualityAsync(flaky as any, turnInput);
    expect(attempts).toBe(2);
  });

  it('async: a new db instance re-runs the idempotent DDL once (restart/reconnect)', async () => {
    const first = countingAsync();
    await recordTurnQualityAsync(first.wrapped as any, turnInput);
    const second = countingAsync();
    await recordTurnQualityAsync(second.wrapped as any, turnInput);
    await recordTurnQualityAsync(second.wrapped as any, turnInput);
    expect(first.execCalls()).toBe(1);
    expect(second.execCalls()).toBe(1);
  });

  it('sync twin: DDL once per db instance, failure not memoized', () => {
    let execCalls = 0;
    const countingSync = {
      prepare: (sql: string) => db.prepare(sql),
      exec: (sql: string) => { execCalls++; return db.exec(sql); },
    };
    recordTurnQuality(countingSync as any, turnInput);
    recordTurnQuality(countingSync as any, turnInput);
    expect(qualitySummary(countingSync as any, TENANT_A).turnCount).toBe(2);
    expect(execCalls).toBe(1);

    let attempts = 0;
    const flakySync = {
      prepare: (sql: string) => db.prepare(sql),
      exec: (sql: string) => {
        attempts++;
        if (attempts === 1) throw new Error('transient DDL failure');
        return db.exec(sql);
      },
    };
    expect(() => ensureKnowledgeQualitySchema(flakySync as any)).toThrow('transient DDL failure');
    ensureKnowledgeQualitySchema(flakySync as any);
    ensureKnowledgeQualitySchema(flakySync as any);
    expect(attempts).toBe(2);
  });
});
