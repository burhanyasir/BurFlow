/**
 * Team 7 ops (2026-12-24 20:32): env/health false-PASS hunt, next
 * slice after 18:32 (embedding keys). The BRAIN (chat) provider keys
 * had the same unusable-key hole, one surface over — and worse: the
 * fallback ladder caps at the first TWO configured providers, so
 * unusable keys do not just fail auth, they evict real providers.
 *  - conversation-brain selected clients + resolveBrainProvider by
 *    raw truthiness: a whitespace-only / placeholder (.env.example
 *    shape) / quoted GROQ_API_KEY resolved as the active provider,
 *    occupied a ladder slot, and failed auth on every turn; two
 *    unusable keys (e.g. GROQ + XAI) evicted a real OpenRouter /
 *    Anthropic / Groq-2 key from the 2-slot ladder entirely, so
 *    answers fell to heuristics while a real key was configured.
 *  - LLM_PROVIDER pin honoured a placeholder pinned key the same way.
 *  - a surrounding-whitespace real key was sent verbatim (401 per
 *    turn); mail/embedding stacks trim, the brain did not.
 *  - preflight (validate-env) never looked at GROQ/GEMINI/ANTHROPIC/
 *    XAI/GROK keys at all, and LLM_API_KEY only for trimmed presence:
 *    placeholder brain keys and even NO usable brain key (heuristic
 *    answers) preflighted green.
 * Synthetic env only; no real secret, no env flip, no network.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  resolveBrainProvider,
  usableBrainApiKey,
} from '../../../conversation-orchestrator/src/conversation-brain';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const realGroq = 'gsk_9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe';
const realOpenRouter = 'sk-or-v1-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe42';
const realAnthropic = 'sk-ant-api03-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe';
const realGrok = 'xai-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe42Zq';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@burflow.co',
  OWNER_PASSWORD: '$2b$12$' + 'aB3dF6hJ9kL2mN5pQ8sT1vW4yZ7cE0gH3jK6mN9pQ2sT5vW8yZ1cE',
  DATABASE_URL: 'postgres://user:pass@db.burflow.co:5432/burflow',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: realOpenRouter,
  GROQ_API_KEY: realGroq,
  LLM_API_KEY: realOpenRouter,
  RESEND_API_KEY: 're_9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.from(
    [9, 41, 7, 200, 33, 98, 150, 4, 77, 210, 18, 64, 129, 250, 55, 88,
     12, 190, 240, 31, 66, 101, 175, 23, 134, 59, 222, 90, 143, 28, 71, 116],
  ).toString('base64'),
  TRUST_PROXY: '2',
};

describe('brain key preflight mirrors runtime usability', () => {
  it('clean prod env stays green', () => {
    expect(validateEnv(cleanProd).errors).toEqual([]);
  });

  it('placeholder GROQ key errors even with a real OpenRouter behind it', () => {
    for (const bad of ['gsk_xxxxxxxxxxxxxxxxxxxxxxxx', 'your-groq-key-here-0123456789', 'changeme-0123456789abcdef0123456789']) {
      const r = validateEnv({ ...cleanProd, GROQ_API_KEY: bad });
      expect(r.errors.join('\n'), bad).toMatch(/GROQ_API_KEY/);
    }
  });

  it('placeholder/malformed secondary + pinned + pipeline keys error by name', () => {
    const cases: Array<[string, string]> = [
      ['GROQ_API_KEY_3', 'gsk_xxxxxxxxxxxxxxxxxxxxxxxx'],
      ['GEMINI_API_KEY_1', '"AIzaSyRealKey0123456789abcdef"'],
      ['ANTHROPIC_API_KEY', 'sk-ant-xxxxxxxxxxxxxxxxxxxx'],
      ['XAI_API_KEY', 'xai-RealKey0123456789 wrapped'],
      ['GROK_API_KEY', 'your-grok-key-here-0123456789'],
      ['LLM_API_KEY', 'sk-or-xxxxxxxxxxxxxxxxxxxx'],
    ];
    for (const [name, bad] of cases) {
      const r = validateEnv({ ...cleanProd, [name]: bad });
      expect(r.errors.join('\n'), name).toMatch(new RegExp(name));
    }
  });

  it('whitespace-wrapped real brain key: warning to fix dashboard value, no error', () => {
    const r = validateEnv({ ...cleanProd, GROQ_API_KEY: `  ${realGroq}\n` });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join('\n')).toMatch(/GROQ_API_KEY.*whitespace/);
  });

  it('no usable brain key warns (heuristic answers), never silently green', () => {
    const { GROQ_API_KEY, OPENROUTER_API_KEY, ...rest } = cleanProd;
    const r = validateEnv({ ...rest, OPENAI_API_KEY: 'sk-proj-9fK2mQ7xLp4vR8zN3wY6tB1sD5hJ0cAe' });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join('\n')).toMatch(/brain|heuristic/i);
  });
});

describe('brain provider resolution (conversation-brain)', () => {
  const saved = { ...process.env };
  const brainKeys = [
    'LLM_PROVIDER', 'GROQ_API_KEY', 'GROQ_API_KEY_2', 'GROQ_API_KEY_3',
    'GROQ_API_KEY_4', 'GROQ_API_KEY_5', 'XAI_API_KEY', 'GROK_API_KEY',
    'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY_1', 'GEMINI_API_KEY_2',
  ];
  afterEach(() => {
    for (const k of brainKeys) delete process.env[k];
    Object.assign(process.env, saved);
  });
  function setEnv(env: Record<string, string>) {
    for (const k of brainKeys) delete process.env[k];
    Object.assign(process.env, env);
  }

  it('whitespace-only GROQ does not shadow a real OpenRouter key', () => {
    setEnv({ GROQ_API_KEY: '   ', OPENROUTER_API_KEY: realOpenRouter });
    expect(resolveBrainProvider()).toBe('OPENROUTER');
  });

  it('placeholder GROQ does not shadow a real Anthropic key', () => {
    setEnv({ GROQ_API_KEY: 'gsk_xxxxxxxxxxxxxxxxxxxxxxxx', ANTHROPIC_API_KEY: realAnthropic });
    expect(resolveBrainProvider()).toBe('ANTHROPIC');
  });

  it('only a placeholder key configured is honest heuristic fallback', () => {
    setEnv({ GROQ_API_KEY: 'your-groq-key-here-0123456789' });
    expect(resolveBrainProvider()).toBe('HEURISTIC_FALLBACK');
  });

  it('LLM_PROVIDER pin is not honoured on a placeholder pinned key', () => {
    setEnv({
      LLM_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: 'sk-ant-xxxxxxxxxxxxxxxxxxxx',
      GROQ_API_KEY: realGroq,
    });
    expect(resolveBrainProvider()).toBe('GROQ');
  });

  it('whitespace XAI alias does not shadow a real GROK key; placeholder XAI blocks the alias (preflight errors)', () => {
    setEnv({ XAI_API_KEY: '  ', GROK_API_KEY: realGrok });
    expect(resolveBrainProvider()).toBe('GROK');
    setEnv({ XAI_API_KEY: 'xai-xxxxxxxxxxxxxxxxxxxx', GROK_API_KEY: realGrok, ANTHROPIC_API_KEY: realAnthropic });
    expect(resolveBrainProvider()).toBe('ANTHROPIC');
  });

  it('usableBrainApiKey trims a wrapped real key and rejects blank/placeholder/quoted', () => {
    expect(usableBrainApiKey(`  ${realGroq}\n`)).toBe(realGroq);
    expect(usableBrainApiKey('   ')).toBeNull();
    expect(usableBrainApiKey(undefined)).toBeNull();
    expect(usableBrainApiKey('gsk_xxxxxxxxxxxxxxxxxxxxxxxx')).toBeNull();
    expect(usableBrainApiKey(`"${realGroq}"`)).toBeNull();
    expect(usableBrainApiKey('gsk_RealKey0123456789 wrapped')).toBeNull();
  });
});
