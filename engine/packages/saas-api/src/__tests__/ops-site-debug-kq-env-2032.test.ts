/**
 * Team 7 ops (2026-12-25 20:32): SITE_URL + DEBUG_CONVERSATION +
 * BURFLOW_KNOWLEDGE_QUALITY false-PASS (18:32 Future plan item 1).
 * SITE_URL went raw into sitemap <loc> values (no-scheme, padded,
 * query-string and non-http values produced broken/injected locs)
 * and the sitemap default host (burflow.vercel.app) did not match
 * render.yaml / the live host (bur-flow.vercel.app).
 * DEBUG_CONVERSATION was a bare truthiness check, so "false"/"0"/
 * "no" turned per-turn conversation debug logging ON in production
 * logs. BURFLOW_KNOWLEDGE_QUALITY junk ("enabled"/"ture") silently
 * stayed OFF (P0 dark flag — stays OFF, preflight only).
 * validate-env said nothing about any of the three. Fix: runtime
 * canonicalises SITE_URL (http/https origin + optional path prefix,
 * junk ignored for the corrected default), DEBUG_CONVERSATION uses
 * the same 1/true/yes/on opt-in spellings as the other flags, and
 * preflight mirrors exactly. Names/rules only, never values.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { resolveSiteUrl } from '../routes/sitemap';
import { debugConversationEnabled } from '../../../conversation-orchestrator/src/conversation-brain';
import { knowledgeQualityEnabled } from '../services/knowledge-quality/knowledge-quality-store';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const rel = (env: any) => validateEnv({ NODE_ENV: 'production', ...env })
  .warnings.filter((w: string) => /SITE_URL|DEBUG_CONVERSATION|BURFLOW_KNOWLEDGE_QUALITY/.test(w));

describe('resolveSiteUrl runtime', () => {
  it('unset/blank/junk fall back to the live default host', () => {
    for (const v of [undefined, '', '   ', 'bur-flow.vercel.app', 'banana',
      'javascript:alert(1)', 'ftp://example.com', 'https://x.example.com/?a=1',
      'https://x.example.com/#frag', 'https://user:pass@x.example.com',
      'https://exa mple.com']) {
      expect(resolveSiteUrl(v), String(v)).toBe('https://bur-flow.vercel.app');
    }
  });
  it('valid values canonicalise (trim, trailing slash, host case)', () => {
    expect(resolveSiteUrl('https://example.com')).toBe('https://example.com');
    expect(resolveSiteUrl(' https://EXAMPLE.com/ ')).toBe('https://example.com');
    expect(resolveSiteUrl('https://example.com/app/')).toBe('https://example.com/app');
    expect(resolveSiteUrl('http://localhost:3000')).toBe('http://localhost:3000');
  });
});

describe('debugConversationEnabled runtime', () => {
  it('only 1/true/yes/on (trimmed/lowercased) enable it', () => {
    for (const v of ['1', 'true', ' TRUE ', 'yes', 'on']) {
      expect(debugConversationEnabled({ DEBUG_CONVERSATION: v }), v).toBe(true);
    }
    for (const v of [undefined, '', 'false', '0', 'no', 'off', 'banana', 'enabled']) {
      expect(debugConversationEnabled({ DEBUG_CONVERSATION: v }), String(v)).toBe(false);
    }
  });
});

describe('validate-env SITE_URL near-misses', () => {
  it('unset and exact valid stay silent', () => {
    expect(rel({})).toEqual([]);
    expect(rel({ SITE_URL: 'https://bur-flow.vercel.app' })).toEqual([]);
    expect(rel({ SITE_URL: '' })).toEqual([]);
  });
  it('junk warns it is ignored for the default', () => {
    for (const v of ['bur-flow.vercel.app', 'banana', 'javascript:alert(1)',
      'https://x.example.com/?a=1', 'https://user:pass@x.example.com']) {
      const w = rel({ SITE_URL: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/SITE_URL:.*ignored/s);
    }
  });
  it('padded/trailing-slash/upper-host warns normalized', () => {
    for (const v of [' https://bur-flow.vercel.app ', 'https://bur-flow.vercel.app/',
      'https://BUR-FLOW.vercel.app']) {
      const w = rel({ SITE_URL: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/SITE_URL:.*normalized/s);
    }
  });
  it('plain http in production warns insecure sitemap locs', () => {
    const w = rel({ SITE_URL: 'http://bur-flow.vercel.app' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/SITE_URL:.*http/s);
  });
});

describe('validate-env DEBUG_CONVERSATION near-misses', () => {
  it('unset and recognised off spellings stay silent', () => {
    expect(rel({})).toEqual([]);
    for (const v of ['false', '0', 'no', 'off', '']) {
      expect(rel({ DEBUG_CONVERSATION: v }), v).toEqual([]);
    }
  });
  it('junk warns debug logging stays OFF', () => {
    for (const v of ['banana', 'enabled', '2']) {
      const w = rel({ DEBUG_CONVERSATION: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/DEBUG_CONVERSATION:.*stays OFF/s);
    }
  });
  it('recognised ON in production warns debug lines hit prod logs', () => {
    const w = rel({ DEBUG_CONVERSATION: 'true' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/DEBUG_CONVERSATION:.*production/s);
  });
  it('padded/upper recognised value warns normalized', () => {
    const w = rel({ DEBUG_CONVERSATION: ' FALSE ' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/DEBUG_CONVERSATION:.*normalized/s);
  });
});

describe('validate-env BURFLOW_KNOWLEDGE_QUALITY near-misses (P0 stays OFF)', () => {
  it('unset/recognised on/off stay silent and runtime is unchanged', () => {
    expect(rel({})).toEqual([]);
    for (const v of ['1', 'true', 'yes', 'on', '0', 'false', 'no', 'off', '']) {
      expect(rel({ BURFLOW_KNOWLEDGE_QUALITY: v }), v).toEqual([]);
    }
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: 'enabled' })).toBe(false);
  });
  it('junk warns the flag stays OFF', () => {
    for (const v of ['enabled', 'ture', '2']) {
      const w = rel({ BURFLOW_KNOWLEDGE_QUALITY: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/BURFLOW_KNOWLEDGE_QUALITY:.*stays OFF/s);
    }
  });
  it('padded/upper recognised value warns normalized', () => {
    const w = rel({ BURFLOW_KNOWLEDGE_QUALITY: ' TRUE ' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/BURFLOW_KNOWLEDGE_QUALITY:.*normalized/s);
  });
});
