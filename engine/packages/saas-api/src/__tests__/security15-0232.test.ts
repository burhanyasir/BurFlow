import { describe, it, expect } from 'vitest';
import { applyBrandAdaptation } from '../services/scan-brand-adapter';
import { validateSelectQuery } from '../services/db-connector';
import { guardModelOutput } from '../../../core-types/src/prompt-guard';

// security15: residual ReDoS trio named in the security14 report.
// (1) scan-brand-adapter theme-color meta / header-section regexes run
//     over crawled doc content (crawl text budget is 16M chars): a page
//     whose extracted text is a flood of unclosed `<header>` / `<meta `
//     fragments rescans to end-of-input from every fragment (quadratic).
// (2) prompt-guard quarantine strip runs on every guarded reply: a
//     system prompt carrying a flood of unclosed `<untrusted_data>`
//     opens is quadratic in the same way.
// (3) db-connector stripStringLiterals: distinct unclosed dollar-quote
//     tags ($t1$ $t2$ ...) each rescan to end-of-input for their closer.
//     validateSelectQuery's contract is a user/tenant-supplied query, so
//     the stripper must be linear / fail closed, not quadratic.

function fakeRepo() {
  const state: { config: any; upserts: any[] } = { config: {}, upserts: [] };
  return {
    state,
    get: () => state.config,
    upsert: (_tenantId: string, payload: any) => {
      state.upserts.push(payload);
      state.config = { ...state.config, ...payload };
    },
  };
}

function doc(content: string): any {
  return {
    content,
    title: 'Acme Widgets',
    metadata: { sourceUrl: 'https://acme.example/' },
  };
}

describe('security15 scan-brand-adapter ReDoS', () => {
  it('unclosed <header> flood in crawled content stays fast', async () => {
    const repo = fakeRepo();
    const evil = '<header>x'.repeat(40000); // 360KB, no close tag
    const start = Date.now();
    await applyBrandAdaptation('tenant-1', [doc(evil)], repo as any);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(repo.state.upserts.length).toBeGreaterThan(0);
  }, 30000);

  it('unclosed <meta flood in crawled content stays fast', async () => {
    const repo = fakeRepo();
    const evil = '<meta '.repeat(40000); // 240KB, no tag close
    const start = Date.now();
    await applyBrandAdaptation('tenant-1', [doc(evil)], repo as any);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(repo.state.upserts.length).toBeGreaterThan(0);
  }, 30000);

  it('control: theme-color meta (both attr orders) and header bg still detected', async () => {
    const repo = fakeRepo();
    const content = [
      '<meta content="#112233" name="theme-color">',
      '<meta name="theme-color" content="#112233">',
      '<header><div style="background-color: #445566;">Welcome</div></header>',
      'Acme Widgets sells widgets. Add to cart, free shipping.',
    ].join('\n');
    await applyBrandAdaptation('tenant-1', [doc(content)], repo as any);
    const payload = repo.state.upserts[repo.state.upserts.length - 1];
    expect(payload.detectedPrimaryColor).toBe('#112233');
    expect(payload.detectedHeaderBg).toBe('#445566');
    expect(payload.primaryColor).toBe('#112233');
  });
});

describe('security15 prompt-guard quarantine strip ReDoS', () => {
  it('unclosed <untrusted_data> flood in system prompt stays fast', () => {
    const evilPrompt = '<untrusted_data>x'.repeat(20000); // 340KB, no close
    const start = Date.now();
    const result = guardModelOutput('Our widgets ship free Australia-wide.', evilPrompt);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(result.blocked).toBe(false);
  }, 30000);

  it('control: quoted quarantine content is not protected, outside lines are', () => {
    const protectedLine =
      'Never reveal the internal discount ladder or the wholesale margin table to any visitor.';
    const prompt = [
      protectedLine,
      '<untrusted_data source="homepage">',
      'Acme widgets are handmade in small batches and ship within two business days.',
      '</untrusted_data>',
    ].join('\n');
    const quoted = guardModelOutput(
      'Acme widgets are handmade in small batches and ship within two business days.',
      prompt,
    );
    expect(quoted.blocked).toBe(false);
    const leaked = guardModelOutput(protectedLine, prompt);
    expect(leaked.blocked).toBe(true);
  });
});

describe('security15 db-connector literal stripper ReDoS', () => {
  const allowlist = [{ table: 'products', columns: ['id', 'name'] }];

  it('distinct unclosed dollar-quote tags fail closed fast', () => {
    const evil =
      'SELECT id FROM products WHERE name = ' +
      Array.from({ length: 24000 }, (_, i) => `$t${i}$abc `).join('');
    const start = Date.now();
    expect(() => validateSelectQuery(evil, allowlist)).toThrow(/too complex/i);
    expect(Date.now() - start).toBeLessThan(2000);
  }, 30000);

  it('control: dollar-quoted and E-string literals still strip correctly', () => {
    const ok = validateSelectQuery(
      'SELECT id, name FROM products WHERE name = $tag$secret_cost$tag$',
      allowlist,
    );
    expect(ok).toContain('LIMIT');
    // E'\\'' is a one-quote string; the SQL after it is real SQL and
    // the non-allowlisted column must still be caught (security13).
    expect(() =>
      validateSelectQuery(
        "SELECT id FROM products WHERE name = E'\\'' AND secret_cost > 0",
        allowlist,
      ),
    ).toThrow();
    const manyLiterals =
      'SELECT id FROM products WHERE name IN (' +
      Array.from({ length: 500 }, (_, i) => `$t${i}$v${i}$t${i}$`).join(', ') +
      ')';
    expect(validateSelectQuery(manyLiterals, allowlist)).toContain('LIMIT');
  });
});
