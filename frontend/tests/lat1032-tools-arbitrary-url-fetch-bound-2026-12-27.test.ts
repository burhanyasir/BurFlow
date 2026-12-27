// Team LATENCY 2026-12-27 10:32 PKT — tools arbitrary-URL fetch class
// (lat0953 next candidate). The free tools fetch user-supplied URLs
// straight from the browser with no bound at all:
//   - extract.ts fetchUrlHtml: fetch(url,{mode:'cors'}) + res.text()
//     (UrlToMarkdown, WebsiteUrlExtractor, fetchUrlText→FaqSource)
//   - sitemap.ts findSitemap: SEVEN candidates fetched sequentially,
//     each unbounded + full res.text() just to sniff '<urlset'
//   - AiChatWithWebsitePage: raw fetch + res.text()
// One hung third-party socket (or a multi-GB / never-ending body)
// leaves the tool spinning forever — busy state never settles, so
// not even the honest CORS-blocked message can render; findSitemap
// multiplies that by seven serial hangs. Server-side sitemap fetch
// already caps at 2 MiB (knowledge-pipeline parsers.ts); the browser
// tools had no equivalent. Fix: one shared bounded-url-fetch core —
// 15s abort bound covering headers AND body read, 2 MiB streaming
// cap with reader cancel — routed through all three sites, caller
// semantics preserved (extract: !ok/error/timeout → null; sitemap:
// throw → 'blocked', !ok/marker-absent → 'not-found'; AiChat: throw
// → existing CORS message, body parsed regardless of status as
// before). SSRF note: these are browser CORS fetches of a URL the
// visitor typed into their own browser — no server fetch is added,
// no guard weakened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

const extract: any = await import('../src/lib/tools/extract.ts');
const sitemap: any = await import('../src/lib/tools/sitemap.ts');

const realFetch = globalThis.fetch;
function mockFetch(fn: any) { (globalThis as any).fetch = fn; }
function restoreFetch() { (globalThis as any).fetch = realFetch; }

// Socket that never answers; settles only via abort signal.
const hungFetch = (_url: string, init: any) => new Promise((_resolve, reject) => {
  const signal = init?.signal;
  if (!signal) return; // hangs forever — the bug
  if (signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
  signal.addEventListener('abort', () =>
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
});

// Fail (don't hang the suite) if the call never settles.
async function settlesWithin<T>(p: Promise<T>, ms = 800): Promise<T> {
  let timer: any;
  const guard = new Promise<never>((_r, reject) => {
    timer = setTimeout(() => reject(new Error(`did not settle within ${ms}ms`)), ms);
  });
  try { return await Promise.race([p, guard]); } finally { clearTimeout(timer); }
}

function streamingResponse(chunks: string[], onCancel?: () => void) {
  const enc = new TextEncoder();
  let i = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(enc.encode(chunks[i++]));
      else controller.close();
    },
    cancel() { onCancel?.(); },
  });
  return new Response(stream, { status: 200 });
}

test('fetchUrlHtml: hung socket settles null at the bound', async () => {
  mockFetch(hungFetch);
  try {
    assert.equal(await settlesWithin(extract.fetchUrlHtml('https://slow.example/', { timeoutMs: 20 })), null);
  } finally { restoreFetch(); }
});

test('fetchUrlHtml: mid-body stall settles null (bound covers body, not just headers)', async () => {
  mockFetch((_url: string, init: any) => Promise.resolve(new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<html>partial'));
        init?.signal?.addEventListener('abort', () => {
          try { controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' })); } catch { /* closed */ }
        }, { once: true });
      },
    }), { status: 200 })));
  try {
    assert.equal(await settlesWithin(extract.fetchUrlHtml('https://stall.example/', { timeoutMs: 20 })), null);
  } finally { restoreFetch(); }
});

test('fetchUrlHtml: oversize body is capped and the reader cancelled', async () => {
  let cancelled = false;
  mockFetch(() => Promise.resolve(streamingResponse(
    ['a'.repeat(600), 'b'.repeat(600), 'c'.repeat(600)], () => { cancelled = true; })));
  try {
    const html = await settlesWithin(extract.fetchUrlHtml('https://big.example/', { timeoutMs: 1000, maxBytes: 1000 }));
    assert.ok(html !== null && html.length <= 1000, `expected capped html, got ${html?.length}`);
    assert.equal(cancelled, true, 'reader must be cancelled once the cap is hit');
  } finally { restoreFetch(); }
});

test('fetchUrlHtml: small ok body unchanged; !ok and network error stay null', async () => {
  mockFetch(() => Promise.resolve(new Response('<html>hi</html>', { status: 200 })));
  try {
    assert.equal(await extract.fetchUrlHtml('https://ok.example/', { timeoutMs: 1000 }), '<html>hi</html>');
  } finally { restoreFetch(); }
  mockFetch(() => Promise.resolve(new Response('nope', { status: 404 })));
  try {
    assert.equal(await extract.fetchUrlHtml('https://ok.example/', { timeoutMs: 1000 }), null);
  } finally { restoreFetch(); }
  mockFetch(() => Promise.reject(new TypeError('Failed to fetch')));
  try {
    assert.equal(await extract.fetchUrlHtml('https://ok.example/', { timeoutMs: 1000 }), null);
  } finally { restoreFetch(); }
});

test('findSitemap: seven hung candidates all settle as blocked, no serial forever-hang', async () => {
  mockFetch(hungFetch);
  try {
    const results = await settlesWithin(sitemap.findSitemap('https://slow.example', { timeoutMs: 20 }), 2000);
    assert.equal(results.length, 7);
    assert.ok(results.every((r: any) => r.status === 'blocked'), JSON.stringify(results));
  } finally { restoreFetch(); }
});

test('findSitemap: marker in oversize body still found, read capped + cancelled', async () => {
  let cancelled = false;
  mockFetch((url: string) => Promise.resolve(url === 'https://big.example/sitemap.xml'
    ? streamingResponse(['<?xml?><urlset>' + 'x'.repeat(600), 'y'.repeat(600), 'z'.repeat(600)], () => { cancelled = true; })
    : new Response('no', { status: 404 })));
  try {
    const results = await settlesWithin(sitemap.findSitemap('https://big.example', { timeoutMs: 1000, maxBytes: 1000 }));
    assert.equal(results[0].status, 'found');
    assert.ok(results.slice(1).every((r: any) => r.status === 'not-found'));
    assert.equal(cancelled, true);
  } finally { restoreFetch(); }
});

test('findSitemap: ok without marker and !ok stay not-found', async () => {
  mockFetch(() => Promise.resolve(new Response('<html>home</html>', { status: 200 })));
  try {
    const results = await sitemap.findSitemap('https://ok.example', { timeoutMs: 1000 });
    assert.ok(results.every((r: any) => r.status === 'not-found'));
  } finally { restoreFetch(); }
});

test('all four sites route through the shared bounded core, no raw arbitrary-URL fetch left', () => {
  const extractSrc = read('src/lib/tools/extract.ts');
  const sitemapSrc = read('src/lib/tools/sitemap.ts');
  const aiChatSrc = read('src/pages/tools/AiChatWithWebsitePage.tsx');
  // Same class found in audit: onboarding verify-install browser
  // fallback fetches the customer page unbounded + res.text().
  const onboardingSrc = read('src/pages/admin/onboarding/onboarding-context.ts');
  for (const [name, src] of [['extract', extractSrc], ['sitemap', sitemapSrc], ['AiChat', aiChatSrc], ['onboarding', onboardingSrc]] as const) {
    assert.match(src, /bounded-url-fetch-core/, `${name} must use the shared bounded core`);
    assert.doesNotMatch(src, /await fetch\(/, `${name} must not raw-fetch an arbitrary URL`);
    assert.doesNotMatch(src, /await res\.text\(\)/, `${name} must not unbounded-read the body`);
  }
});
