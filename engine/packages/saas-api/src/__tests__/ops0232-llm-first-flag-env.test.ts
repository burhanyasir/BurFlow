/**
 * Team 7 ops (2026-12-28 02:32): BURFLOW_LLM_FIRST false-PASS.
 * The LLM-first brain route defaults ON (Burhan 2026-12-27) and
 * llmFirstEnabled honours only 1/true/yes/on — ANY other non-blank
 * value ("enabled", "onn", "2", a quoted paste) silently rolls the
 * brain back to the deterministic facet chain whose hijacks the
 * route exists to fix, while validate-env preflight said nothing
 * and engine/.env.example never listed the flag or its rollback
 * spelling. Same default-ON junk class as BURFLOW_ASYNC_DB_POOL
 * (ops1832). Fix: preflight mirrors the runtime exactly (junk
 * warns it disables the route, padded/upper-case warns normalized,
 * recognised on/off + unset/blank stay silent) and .env.example
 * documents the flag. Runtime semantics unchanged — junk stays
 * OFF, the safe rollback side. Names/rules only, never values.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { llmFirstEnabled } from '../../../conversation-orchestrator/src/llm-first';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const rel = (env: any) => validateEnv({ NODE_ENV: 'production', ...env })
  .warnings.filter((w: string) => /BURFLOW_LLM_FIRST/.test(w));

describe('llmFirstEnabled runtime (pinned, unchanged)', () => {
  it('unset/blank default ON; only 1/true/yes/on keep it on', () => {
    for (const v of [undefined, '', '   ', '1', 'true', ' TRUE ', 'yes', 'on']) {
      expect(llmFirstEnabled({ BURFLOW_LLM_FIRST: v }), String(v)).toBe(true);
    }
    for (const v of ['0', 'false', 'no', 'off', 'enabled', 'onn', '2', '"on"']) {
      expect(llmFirstEnabled({ BURFLOW_LLM_FIRST: v }), v).toBe(false);
    }
  });
});

describe('validate-env BURFLOW_LLM_FIRST near-misses', () => {
  it('unset, blank and exact recognised spellings stay silent', () => {
    expect(rel({})).toEqual([]);
    for (const v of ['', '   ', '1', 'true', 'yes', 'on', '0', 'false', 'no', 'off']) {
      expect(rel({ BURFLOW_LLM_FIRST: v }), JSON.stringify(v)).toEqual([]);
    }
  });
  it('junk warns it silently disables the LLM-first route', () => {
    for (const v of ['enabled', 'onn', '2', '"on"', 'ture']) {
      const w = rel({ BURFLOW_LLM_FIRST: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/BURFLOW_LLM_FIRST:.*not a recognised value.*OFF/s);
      expect(w[0]).not.toContain(v === '"on"' ? 'never' : v);
    }
  });
  it('padded/upper-case recognised values warn normalized', () => {
    for (const v of [' on ', 'ON', 'Off']) {
      const w = rel({ BURFLOW_LLM_FIRST: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/BURFLOW_LLM_FIRST:.*normalized/s);
    }
  });
});

describe('engine/.env.example documents the flag', () => {
  it('lists BURFLOW_LLM_FIRST with default-on + off rollback', () => {
    const example = readFileSync(join(__dirname, '..', '..', '..', '..', '.env.example'), 'utf8');
    expect(example).toMatch(/BURFLOW_LLM_FIRST/);
    expect(example).toMatch(/BURFLOW_LLM_FIRST[^\n]*off/i);
  });
});
