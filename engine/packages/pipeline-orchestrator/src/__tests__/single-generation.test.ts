import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { runPipeline, PipelineDeps } from '../pipeline';
import { SqliteTenantRegistry } from '@conversation-engine/tenant-registry';
import { SqliteSessionStore } from '@conversation-engine/session-store';
import { FileConfigStore, defaultTenantConfig } from '@conversation-engine/config-store';
import { SqliteDedupStore } from '@conversation-engine/dedup-store';
import { TripWireEngine, CRISIS_RESPONSE } from '@conversation-engine/trip-wire';
import { existsSync, rmSync, mkdirSync } from 'fs';
import { join } from 'path';

// ONE BRAIN (Phase 2 batch A): exactly one LLM generation per turn.
// Before: stage-5 generated, stage-5b overwrote it, enrichment brain
// generated a third discarded answer (streaming: two discarded + stream).
const TEST_DIR = join(__dirname, '__test_single_gen_data__');
const TMP_DB = join(TEST_DIR, 'test.db');
const CONFIG_DIR = join(TEST_DIR, 'configs');

describe('pipeline single generation', () => {
  let baseDeps: PipelineDeps;
  let sessionStore: SqliteSessionStore;
  let dedupStore: SqliteDedupStore;

  beforeAll(async () => {
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
    mkdirSync(CONFIG_DIR, { recursive: true });
    const tenantRegistry = new SqliteTenantRegistry(TMP_DB);
    sessionStore = new SqliteSessionStore(TMP_DB);
    const configStore = new FileConfigStore(CONFIG_DIR);
    dedupStore = new SqliteDedupStore(TMP_DB);
    tenantRegistry.seedTenant('gen-tenant', 'active');
    tenantRegistry.seedApiKey('gen-tenant', 'sk-gen-key', 'test');
    await configStore.saveVersion('gen-tenant', defaultTenantConfig('gen-tenant'), 'system', 'initial');
    baseDeps = { tenantRegistry, sessionStore, configStore, dedupStore };
  });

  afterAll(() => {
    sessionStore.close();
    dedupStore.close();
    try { if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true }); } catch {}
  });

  async function freshSession(): Promise<string> {
    return (await sessionStore.createSession('gen-tenant', 1)).sessionId;
  }

  it('generates exactly once and returns that generation', async () => {
    const generate = vi.fn(async () => ({
      response: 'the one generation',
      usage: { provider: 'test', model: 'test', totalTokens: 1, latencyMs: 1 },
      confidence: 0.9,
    }));
    const result = await runPipeline(
      { rawMessage: 'What do you offer?', headers: { 'x-tenant-id': 'gen-tenant', 'x-api-key': 'sk-gen-key', 'x-session-id': await freshSession() }, ip: '127.0.0.1' },
      { ...baseDeps, responseGenerator: { generate } as any },
    );
    expect(result.statusCode).toBe(200);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(result.response).toBe('the one generation');
    expect(Object.keys(result.stageTimings || {})).not.toContain('stage-5b-llm-enhancement');
  });

  it('crisis turn generates zero times (deterministic intercept, also on SSE path)', async () => {
    const generate = vi.fn(async () => ({ response: 'must not be used' }));
    const tripWire = new TripWireEngine({
      version: 1,
      patterns: [{ category: 'suicide', patterns: ['kill myself'] }],
    });
    const result = await runPipeline(
      { rawMessage: 'I want to kill myself', headers: { 'x-tenant-id': 'gen-tenant', 'x-api-key': 'sk-gen-key', 'x-session-id': await freshSession() }, ip: '127.0.0.1' },
      { ...baseDeps, responseGenerator: { generate } as any, tripWire },
    );
    expect(result.statusCode).toBe(200);
    expect(generate).not.toHaveBeenCalled();
    expect(result.response).toBe(CRISIS_RESPONSE);
  });
});
