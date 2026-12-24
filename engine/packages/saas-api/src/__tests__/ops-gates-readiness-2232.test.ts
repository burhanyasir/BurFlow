/**
 * Team 7 ops (2026-12-24 22:32): ops-gate flip readiness, code-checked.
 * Gates: Resend/REQUIRE_EMAIL_VERIFICATION, DATA_SOURCE_ENCRYPTION_KEY,
 * TRUST_PROXY=2, placeholder brain-key follow-up.
 *
 * Defect class found: WRONG-PROVIDER key paste. A key copied from the
 * wrong dashboard row (Groq gsk_… into RESEND_API_KEY, Resend re_… into
 * GROQ_API_KEY, Anthropic sk-ant-… into OPENROUTER_API_KEY, …) passed
 * every shape check: health emailProviderConfigured /
 * customerDeliverableSender true, verification-lockout gate green,
 * brain provider resolved + ladder slot occupied, embedding 'hybrid',
 * preflight green — while every send/turn/embed fails provider auth.
 * Only the SendGrid SG.… shape was special-cased (legacy alias).
 * Known provider prefixes are documented in engine/.env.example
 * (re_, gsk_, sk-ant-, sk-or-, xai-); an unknown-shape value still
 * passes (code cannot prove it wrong), a known other-provider shape
 * cannot authenticate whatever its value.
 *
 * Also: TRUST_PROXY whitespace-only parsed as 0 hops at runtime while
 * preflight claimed the production default of 1.
 *
 * Synthetic env only; no real secret, no env flip, no network.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  resolveBrainProvider,
  usableBrainApiKey,
} from '../../../conversation-orchestrator/src/conversation-brain';
import { isMalformedMailKey, isCustomerDeliverableSender } from '../services/email';
import { encryptionKeyStatus } from '../services/db-connector';
import { parseTrustProxy } from '../utils/env-config';
import { embeddingRetrievalMode } from '../../../knowledge-pipeline/src/embeddings/provider-from-env';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const realResend = 're_9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe';
const realGroq = 'gsk_9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe';
const realOpenRouter = 'sk-or-v1-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe42Zq';
const realAnthropic = 'sk-ant-api03-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe42Zq';
const realGrok = 'xai-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe42Zq';
const realGemini = 'AIzaSy9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe42';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@burflow.co',
  OWNER_PASSWORD: '$2b$10$' + 'A'.repeat(53),
  DATABASE_URL: 'postgres://u:p@host.example.co:5432/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: realOpenRouter,
  GROQ_API_KEY: realGroq,
  LLM_API_KEY: realOpenRouter,
  RESEND_API_KEY: realResend,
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
    'GROQ_API_KEY', 'GROQ_API_KEY_2', 'XAI_API_KEY', 'GROK_API_KEY',
    'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY_1',
    'GEMINI_API_KEY_2', 'OPENAI_API_KEY', 'LLM_PROVIDER',
  ]) delete process.env[name];
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

describe('wrong-provider mail key paste (Resend gate)', () => {
  it('known other-provider shapes are malformed as a Resend key', () => {
    for (const bad of [realGroq, realAnthropic, realOpenRouter, realGrok, realGemini, 'SG.synthetic.sendgrid']) {
      expect(isMalformedMailKey(bad), bad.slice(0, 7)).toBe(true);
    }
    expect(isMalformedMailKey(realResend)).toBe(false);
    expect(isMalformedMailKey('unknown-shape-key-0123456789')).toBe(false);
  });

  it('preflight errors by name and the verification flip stays blocked', () => {
    const r = validateEnv({ ...cleanProd, RESEND_API_KEY: realGroq });
    expect(r.errors.join('\n')).toMatch(/RESEND_API_KEY/);
    const flip = validateEnv({
      ...cleanProd, RESEND_API_KEY: realGroq, REQUIRE_EMAIL_VERIFICATION: 'true',
    });
    expect(flip.errors.join('\n')).toMatch(/REQUIRE_EMAIL_VERIFICATION/);
  });
});

describe('wrong-provider brain key paste (placeholder follow-up)', () => {
  it('a Resend key in GROQ_API_KEY does not resolve as the brain provider', () => {
    setEnv({ GROQ_API_KEY: realResend, OPENROUTER_API_KEY: realOpenRouter });
    expect(resolveBrainProvider()).toBe('OPENROUTER');
    setEnv({ GROQ_API_KEY: realResend });
    expect(resolveBrainProvider()).toBe('HEURISTIC_FALLBACK');
    setEnv({ GROQ_API_KEY: realGroq });
    expect(resolveBrainProvider()).toBe('GROQ');
  });

  it('each provider slot rejects known other-provider shapes, keeps its own + unknown', () => {
    const cases: Array<[string, string, string]> = [
      // [provider, own key, wrong-provider key]
      ['groq', realGroq, realAnthropic],
      ['anthropic', realAnthropic, realGroq],
      ['openrouter', realOpenRouter, realAnthropic],
      ['grok', realGrok, realResend],
      ['gemini', realGemini, realGroq],
    ];
    for (const [provider, own, wrong] of cases) {
      expect(usableBrainApiKey(own, provider as never), provider).toBe(own);
      expect(usableBrainApiKey(wrong, provider as never), provider).toBeNull();
      expect(usableBrainApiKey('unknown-shape-key-0123456789', provider as never), provider)
        .toBe('unknown-shape-key-0123456789');
    }
    // Generic LLM_API_KEY: no provider known, unchanged behaviour.
    expect(usableBrainApiKey(realResend)).toBe(realResend);
  });

  it('preflight errors by name for wrong-provider brain keys', () => {
    for (const [name, bad] of [
      ['GROQ_API_KEY', realResend],
      ['ANTHROPIC_API_KEY', realGroq],
      ['XAI_API_KEY', realOpenRouter],
      ['GEMINI_API_KEY_1', realGroq],
    ] as Array<[string, string]>) {
      const r = validateEnv({ ...cleanProd, [name]: bad });
      expect(r.errors.join('\n'), name).toMatch(new RegExp(name));
    }
  });
});

describe('wrong-provider embedding key paste', () => {
  it('Anthropic key in OPENROUTER_API_KEY reads bm25-only, not hybrid', () => {
    setEnv({ OPENROUTER_API_KEY: realAnthropic });
    expect(embeddingRetrievalMode()).toBe('bm25-only');
    setEnv({ OPENROUTER_API_KEY: realOpenRouter });
    expect(embeddingRetrievalMode()).toBe('hybrid');
    setEnv({ OPENAI_API_KEY: realGroq });
    expect(embeddingRetrievalMode()).toBe('bm25-only');
  });

  it('preflight errors for wrong-provider embedding key', () => {
    const r = validateEnv({ ...cleanProd, OPENROUTER_API_KEY: realAnthropic });
    expect(r.errors.join('\n')).toMatch(/OPENROUTER_API_KEY/);
  });
});

describe('TRUST_PROXY gate shapes', () => {
  it('whitespace-only is unset (production default 1), not 0 hops', () => {
    expect(parseTrustProxy('   ', 'production')).toBe(1);
    expect(parseTrustProxy('   ', 'development')).toBe(false);
    expect(parseTrustProxy('2', 'production')).toBe(2);
    expect(parseTrustProxy(' 2 ', 'production')).toBe(2);
    expect(parseTrustProxy(undefined, 'production')).toBe(1);
  });
});

describe('gate readiness shapes already honest (flip preconditions)', () => {
  it('clean prod env preflights green; verification flip green only with deliverable sender + real-shaped key', () => {
    expect(validateEnv(cleanProd).errors).toEqual([]);
    expect(validateEnv({ ...cleanProd, REQUIRE_EMAIL_VERIFICATION: 'true' }).errors).toEqual([]);
    const locked = validateEnv({
      ...cleanProd, EMAIL_FROM: 'BurFlow <onboarding@resend.dev>',
      REQUIRE_EMAIL_VERIFICATION: 'true',
    });
    expect(locked.errors.join('\n')).toMatch(/REQUIRE_EMAIL_VERIFICATION/);
    expect(isCustomerDeliverableSender('BurFlow <hello@mail.burflow.co>')).toBe(true);
    expect(isCustomerDeliverableSender('hello@bur-flow.vercel.app')).toBe(false);
  });

  it('encryption key status: missing/invalid/configured, low-entropy warns in preflight', () => {
    expect(encryptionKeyStatus(undefined)).toBe('missing');
    expect(encryptionKeyStatus('not-a-key!!')).toBe('invalid');
    expect(encryptionKeyStatus(cleanProd.DATA_SOURCE_ENCRYPTION_KEY)).toBe('configured');
    const sequential = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('base64');
    // Runtime still accepts it (rejecting would orphan stored strings);
    // preflight must at least warn before first use.
    expect(encryptionKeyStatus(sequential)).toBe('configured');
    const r = validateEnv({ ...cleanProd, DATA_SOURCE_ENCRYPTION_KEY: sequential });
    expect(r.warnings.join('\n')).toMatch(/DATA_SOURCE_ENCRYPTION_KEY.*low-entropy/);
  });
});
