/**
 * Team 7 ops (2026-12-25 00:32): cold-wake/latency signal + brain
 * provider ops gates, next asal check after placeholder/wrong-provider
 * key fixes (ops 2032/2232).
 *
 * Defects reproduced here:
 *  1. eventLoopLagRecentMaxMs (8498ms live 23:53 round) is
 *     uninterpretable alone: the 60s recent histogram resets silently,
 *     so a low reading 1s after reset false-clears a freeze 10s ago
 *     and a high reading cannot be timed. Health must expose the
 *     window age + sample count beside it.
 *  2. LLM_PROVIDER pin only honoured anthropic|openrouter|grok.
 *     Pinning 'groq' (the primary provider) or 'gemini' (ladder
 *     slots 9-10, never reached under the 2-slot cap) silently did
 *     nothing; a typo ('anthorpic') or natural alias ('xai', the env
 *     name) also silently auto-detected a different provider while
 *     preflight stayed green.
 *  3. Model env overrides (GROQ_MODEL/GROK_MODEL/OPENROUTER_MODEL/
 *     EMBEDDING_MODEL) had no placeholder/malformed guard: a
 *     placeholder/quoted model name occupied the ladder slot and
 *     failed every provider call (400) while keys read configured
 *     and preflight stayed green — same false-PASS class as keys.
 *
 * Synthetic env only; no real secret, no env flip, no network.
 */
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import {
  resolveBrainProvider,
  usableModelName,
} from '../../../conversation-orchestrator/src/conversation-brain';
import { embeddingModelLabel } from '../utils/knowledge-indexing';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@burflow.co',
  OWNER_PASSWORD: '$2b$12$' + 'A'.repeat(53),
  DATABASE_URL: 'postgresql://user:pass@db.example.co:5432/burflow',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe',
  GROQ_API_KEY: 'gsk_9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe',
  LLM_API_KEY: 'sk-or-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe',
  RESEND_API_KEY: 're_9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.from(
    [9, 41, 7, 200, 33, 98, 150, 4, 77, 210, 18, 64, 129, 250, 55, 88,
     12, 190, 240, 31, 66, 101, 175, 23, 134, 59, 222, 90, 143, 28, 71, 116],
  ).toString('base64'),
  TRUST_PROXY: '2',
};

const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});
function setEnv(vars: Record<string, string | undefined>): void {
  for (const name of [
    'GROQ_API_KEY', 'XAI_API_KEY', 'GROK_API_KEY', 'OPENROUTER_API_KEY',
    'ANTHROPIC_API_KEY', 'GEMINI_API_KEY_1', 'GEMINI_API_KEY_2',
    'OPENAI_API_KEY', 'LLM_PROVIDER', 'EMBEDDING_MODEL',
  ]) delete process.env[name];
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

describe('event-loop recent-lag window honesty', () => {
  it('health exposes recent window age + samples beside recent max', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as never));
    const body: any = await new Promise((resolve, reject) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        http.get({ hostname: '127.0.0.1', port, path: '/health' }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => { server.close(); resolve(JSON.parse(data)); });
        }).on('error', reject);
      });
    });
    expect(Number.isInteger(body.eventLoopLagRecentWindowMs)).toBe(true);
    expect(body.eventLoopLagRecentWindowMs).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(body.eventLoopLagRecentSamples)).toBe(true);
    expect(body.eventLoopLagRecentSamples).toBeGreaterThanOrEqual(0);
    db.close();
  });
});

describe('LLM_PROVIDER pin completeness', () => {
  it('pins gemini ahead of groq when LLM_PROVIDER=gemini', () => {
    setEnv({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY_1: 'AIza9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe',
      GROQ_API_KEY: cleanProd.GROQ_API_KEY,
    });
    expect(resolveBrainProvider()).toBe('GEMINI');
  });

  it('pins groq and accepts the xai alias for grok', () => {
    setEnv({
      LLM_PROVIDER: 'groq',
      GROQ_API_KEY: cleanProd.GROQ_API_KEY,
      ANTHROPIC_API_KEY: 'sk-ant-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe',
    });
    expect(resolveBrainProvider()).toBe('GROQ');
    setEnv({
      LLM_PROVIDER: 'xai',
      XAI_API_KEY: 'xai-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe42Zq',
      GROQ_API_KEY: cleanProd.GROQ_API_KEY,
    });
    expect(resolveBrainProvider()).toBe('GROK');
  });

  it('preflight errors on an unknown LLM_PROVIDER, accepts known pins', () => {
    const typo = validateEnv({ ...cleanProd, LLM_PROVIDER: 'anthorpic' });
    expect(typo.errors.join('\n')).toMatch(/LLM_PROVIDER/);
    for (const ok of ['groq', 'gemini', 'xai', 'grok', 'anthropic', 'openrouter', '']) {
      const r = validateEnv({ ...cleanProd, LLM_PROVIDER: ok });
      expect(r.errors.join('\n'), ok).not.toMatch(/LLM_PROVIDER/);
    }
  });
});

describe('model env override guards', () => {
  it('usableModelName falls back on placeholder/quoted/spaced, keeps real', () => {
    expect(usableModelName('your-model-name', 'fallback-model')).toBe('fallback-model');
    expect(usableModelName('"llama-3.1-8b-instant"', 'fallback-model')).toBe('fallback-model');
    expect(usableModelName('llama 3.1', 'fallback-model')).toBe('fallback-model');
    expect(usableModelName('model-xxxx', 'fallback-model')).toBe('fallback-model');
    expect(usableModelName('', 'fallback-model')).toBe('fallback-model');
    expect(usableModelName(undefined, 'fallback-model')).toBe('fallback-model');
    expect(usableModelName('  openai/gpt-4o-mini ', 'fallback-model')).toBe('openai/gpt-4o-mini');
    expect(usableModelName('llama-3.1-8b-instant', 'fallback-model')).toBe('llama-3.1-8b-instant');
  });

  it('placeholder EMBEDDING_MODEL does not label retrieval with a dead model', () => {
    setEnv({
      OPENROUTER_API_KEY: cleanProd.OPENROUTER_API_KEY,
      EMBEDDING_MODEL: 'your-embedding-model',
    });
    expect(embeddingModelLabel()).toBe('openai/text-embedding-3-small');
    setEnv({
      OPENROUTER_API_KEY: cleanProd.OPENROUTER_API_KEY,
      EMBEDDING_MODEL: 'openai/text-embedding-3-large',
    });
    expect(embeddingModelLabel()).toBe('openai/text-embedding-3-large');
  });

  it('preflight errors by name on unusable model overrides, keeps real', () => {
    for (const [name, bad] of [
      ['GROQ_MODEL', 'your-groq-model'],
      ['GROK_MODEL', '"grok-2-latest"'],
      ['OPENROUTER_MODEL', 'openai/gpt 4o'],
      ['EMBEDDING_MODEL', 'placeholder-model'],
    ] as Array<[string, string]>) {
      const r = validateEnv({ ...cleanProd, [name]: bad });
      expect(r.errors.join('\n'), name).toMatch(new RegExp(name));
    }
    const ok = validateEnv({
      ...cleanProd,
      GROQ_MODEL: 'llama-3.1-8b-instant',
      GROK_MODEL: 'grok-2-latest',
      OPENROUTER_MODEL: 'openai/gpt-4o-mini',
      EMBEDDING_MODEL: 'openai/text-embedding-3-small',
    });
    expect(ok.errors.join('\n')).not.toMatch(/_MODEL/);
  });
});
