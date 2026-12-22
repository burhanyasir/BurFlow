import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// Security P1 batch 17 (2026-12-22 06:32 PKT), LOCAL synthetic only.
// Residual class from security10/16: the 1MB authedJson cap list missed
// /api/knowledge-bases. Its routes are small JSON only (name/description,
// filename/sourceType/sourceUrl — document content uploads live under
// /api/knowledge), yet an unauthenticated caller could force 10MB of
// buffering + JSON parsing on it before auth ran. The segment-boundary
// trap: app.use('/api/knowledge', ...) never matches
// /api/knowledge-bases, so neither the knowledge limiter nor any parser
// cap covered it. Same audit found /api/debug/* (GET env/memory, POST gc
// — no legitimate body at all) also falling through to the 10MB parser.
// Fix: knowledge-bases joins the authedJson 1MB list (peer-consistent
// with tenants/team/leads, which likewise rely on the global limiter),
// debug joins the 256kb smallJson list. /api/knowledge (document
// uploads) and /api/chat (inline base64 images) keep the global limit.

const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
const globalParserAt = src.indexOf('app.use(express.json({ limit: MAX_BODY_SIZE');

describe('security17: knowledge-bases + debug body caps', () => {
  it('knowledge-bases mounts authedJson (1MB) before the global 10MB parser', () => {
    const at = src.indexOf("app.use('/api/knowledge-bases', authedJson)");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(globalParserAt);
  });

  it('debug mounts smallJson (256kb) before the global 10MB parser', () => {
    const at = src.indexOf("app.use('/api/debug', smallJson)");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(globalParserAt);
  });

  it('control: knowledge uploads and chat images keep the global limit', () => {
    expect(src).not.toContain("app.use('/api/knowledge', authedJson)");
    expect(src).not.toContain("app.use('/api/knowledge', smallJson)");
    expect(src).not.toContain("app.use('/api/chat', authedJson)");
    expect(src).not.toContain("app.use('/api/chat', smallJson)");
    expect(globalParserAt).toBeGreaterThan(-1);
  });

  it('completeness: every /api router mount is parser-capped or intentionally global', () => {
    // Prefixes with a pre-global-parser body cap (segment-boundary match),
    // derived from the source so a future uncapped mount fails this test.
    const preGlobal = src.slice(0, globalParserAt);
    const capped = [...preGlobal.matchAll(
      /app\.use\('(\/api[^']*)', (?:authedJson|smallJson|express\.(?:json|raw)\()/g,
    )].map((m) => m[1]);
    expect(capped.length).toBeGreaterThan(20);
    // Intentionally on the global limit: document uploads, chat images,
    // and the bare /api health/hardening mount (GET probes; its only
    // body-bearing subpath, /api/debug/*, is capped above).
    const intentionalGlobal = ['/api/knowledge', '/api/chat', '/api'];
    const covered = (prefix: string) =>
      capped.some((c) => prefix === c || prefix.startsWith(c + '/')) ||
      intentionalGlobal.some(
        // Bare /api is exact-only: it must not blanket-cover subpaths.
        (c) => prefix === c || (c !== '/api' && prefix.startsWith(c + '/')),
      );
    const mounts = [...src.matchAll(/app\.use\('(\/api[^']*)',[^)]*Routes\(/g)]
      .map((m) => m[1]);
    expect(mounts.length).toBeGreaterThan(20);
    for (const prefix of mounts) {
      expect(covered(prefix), prefix).toBe(true);
    }
  });
});
