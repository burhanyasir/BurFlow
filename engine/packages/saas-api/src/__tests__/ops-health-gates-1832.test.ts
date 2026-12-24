/**
 * Team 7 ops (2026-12-24 18:32): env/health false-PASS hunt, next
 * slice after 16:32 (OWNER_PASSWORD shape). The embedding keys had
 * the same unusable-key hole the mail key had at 14:32, one surface
 * over: OPENROUTER_API_KEY / OPENAI_API_KEY were selected by raw
 * truthiness in all three runtime sites (knowledge-pipeline
 * provider-from-env, saas-api knowledge-indexing, index.ts boot +
 * deps) and checked by trimmed presence only in preflight.
 *  - a whitespace-only OPENROUTER_API_KEY shadowed a real
 *    OPENAI_API_KEY: preflight trimmed, saw the real fallback and
 *    stayed green, while runtime sent "Bearer    " to OpenRouter
 *    and every embed failed auth — retrieval still claimed hybrid.
 *  - a placeholder (sk-or-xxxx… from .env.example) or quoted /
 *    internal-whitespace paste did the same shadowing, with no
 *    boot error log (raw value is truthy) and green preflight.
 *  - a surrounding-whitespace real key was sent verbatim in the
 *    Authorization header (401 per embed) while preflight trimmed
 *    and passed; the mail stacks trim, this one did not.
 * Synthetic env only; no real secret, no env flip, fetch stubbed.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  embeddingProviderFromEnv,
  embeddingModelLabel,
  retrievalMode,
} from '../utils/knowledge-indexing';
import {
  createEmbeddingProviderFromEnv,
  embeddingRetrievalMode,
} from '@conversation-engine/knowledge-pipeline';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const realOpenRouter = 'sk-or-v1-syntheticRealKey0123456789abcd';
const realOpenAi = 'sk-syntheticRealOpenAiKey0123456789abcd';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@burflow.co',
  OWNER_PASSWORD: '$2b$10$' + 'aB3./xY9'.repeat(6) + 'aB3./',
  DATABASE_URL: 'postgresql://synthetic:synthetic@localhost:5432/synthetic',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: realOpenRouter,
  RESEND_API_KEY: 're_syntheticRealKey0123456789',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.from(
    [9, 41, 7, 200, 33, 98, 150, 4, 77, 210, 18, 64, 129, 250, 55, 88,
     12, 190, 240, 31, 66, 101, 175, 23, 134, 59, 222, 90, 143, 28, 71, 116],
  ).toString('base64'),
  TRUST_PROXY: '2',
};

const placeholderKeys = [
  'sk-or-xxxxxxxxxxxxxxxxxxxxxxxx', // .env.example shape
  'your-openrouter-key-here-0123456789',
  'changeme-0123456789abcdef0123456789',
];
const malformedKeys = [
  '"sk-or-v1-syntheticRealKey0123456789abcd"', // quoted paste
  'sk-or-v1-synthetic RealKey0123456789', // internal whitespace (wrapped paste)
];

describe('embedding key preflight mirrors runtime usability', () => {
  it('clean prod env stays green', () => {
    expect(validateEnv(cleanProd).errors).toEqual([]);
  });

  it('placeholder OPENROUTER key errors even with a real OPENAI fallback behind it', () => {
    for (const bad of placeholderKeys) {
      const r = validateEnv({ ...cleanProd, OPENROUTER_API_KEY: bad, OPENAI_API_KEY: realOpenAi });
      expect(r.errors.join('\n'), bad).toMatch(/OPENROUTER_API_KEY/);
    }
  });

  it('malformed chosen key errors (quoted / internal whitespace)', () => {
    for (const bad of malformedKeys) {
      const r = validateEnv({ ...cleanProd, OPENROUTER_API_KEY: bad });
      expect(r.errors.join('\n'), bad).toMatch(/OPENROUTER_API_KEY/);
    }
    const r = validateEnv({
      ...cleanProd,
      OPENROUTER_API_KEY: '',
      OPENAI_API_KEY: '"sk-syntheticRealOpenAiKey0123456789abcd"',
    });
    expect(r.errors.join('\n')).toMatch(/OPENAI_API_KEY/);
  });

  it('whitespace-wrapped real key: warning to fix dashboard value, no error', () => {
    const r = validateEnv({ ...cleanProd, OPENROUTER_API_KEY: `  ${realOpenRouter}\n` });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join('\n')).toMatch(/OPENROUTER_API_KEY.*whitespace/);
  });
});

describe('embedding key runtime selection (knowledge-indexing)', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
  });

  function stubFetch() {
    const calls: Array<{ url: string; auth: string }> = [];
    vi.stubGlobal('fetch', async (url: string, init: any) => {
      calls.push({ url: String(url), auth: init.headers.Authorization });
      return {
        ok: true,
        json: async () => ({ data: [{ index: 0, embedding: [0.1, 0.2] }] }),
      };
    });
    return calls;
  }

  it('whitespace-only OPENROUTER does not shadow a real OPENAI key', async () => {
    process.env.OPENROUTER_API_KEY = '   ';
    process.env.OPENAI_API_KEY = realOpenAi;
    delete process.env.EMBEDDING_MODEL;
    const calls = stubFetch();
    const embed = embeddingProviderFromEnv();
    expect(embed).not.toBeNull();
    await embed!(['hello']);
    expect(calls).toEqual([
      { url: 'https://api.openai.com/v1/embeddings', auth: `Bearer ${realOpenAi}` },
    ]);
    expect(retrievalMode()).toBe('hybrid');
    expect(embeddingModelLabel()).toBe('text-embedding-3-small');
  });

  it('placeholder/malformed chosen key: no provider, honest bm25-only', () => {
    for (const bad of [...placeholderKeys, ...malformedKeys]) {
      process.env.OPENROUTER_API_KEY = bad;
      process.env.OPENAI_API_KEY = realOpenAi;
      expect(embeddingProviderFromEnv(), bad).toBeNull();
      expect(retrievalMode(), bad).toBe('bm25-only');
      expect(embeddingModelLabel(), bad).toBeNull();
    }
  });

  it('surrounding-whitespace real key is trimmed before the Authorization header', async () => {
    process.env.OPENROUTER_API_KEY = `  ${realOpenRouter}\n`;
    delete process.env.OPENAI_API_KEY;
    delete process.env.EMBEDDING_MODEL;
    const calls = stubFetch();
    const embed = embeddingProviderFromEnv();
    expect(embed).not.toBeNull();
    await embed!(['hello']);
    expect(calls).toEqual([
      { url: 'https://openrouter.ai/api/v1/embeddings', auth: `Bearer ${realOpenRouter}` },
    ]);
  });
});

describe('embedding key runtime selection (knowledge-pipeline provider)', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it('whitespace-only OPENROUTER does not shadow a real OPENAI key', () => {
    process.env.OPENROUTER_API_KEY = ' \t ';
    process.env.OPENAI_API_KEY = realOpenAi;
    delete process.env.EMBEDDING_MODEL;
    expect(createEmbeddingProviderFromEnv().model).toBe('text-embedding-3-small');
    expect(embeddingRetrievalMode()).toBe('hybrid');
  });

  it('placeholder/malformed chosen key: unavailable provider, honest bm25-only', () => {
    for (const bad of [...placeholderKeys, ...malformedKeys]) {
      process.env.OPENROUTER_API_KEY = bad;
      process.env.OPENAI_API_KEY = realOpenAi;
      expect(createEmbeddingProviderFromEnv().model, bad).toBe('none (keyword-only)');
      expect(embeddingRetrievalMode(), bad).toBe('bm25-only');
    }
  });
});
