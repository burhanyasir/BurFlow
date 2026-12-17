// Run: node --test tests/seo-honesty.test.mjs
// SEO/404 honesty guards: real 404s (enumerated SPA rewrites), robots parity
// across crawler groups, noindex + fictional-demo labelling, sitemap truth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('every App route is covered by a Vercel rewrite; unknown paths are not', () => {
  const routes = [...new Set([...read('frontend/src/App.tsx').matchAll(/path="([^"]+)"/g)].map((m) => m[1]))];
  const { rewrites } = JSON.parse(read('frontend/vercel.json'));
  const sources = new Set(rewrites.map((r) => r.source));
  for (const route of routes) {
    if (route === '*' || route === '/') continue; // '/' is the filesystem index
    if (route.startsWith('/dashboard/')) {
      assert.ok(sources.has('/dashboard/:path*'), `${route} needs dashboard wildcard`);
      continue;
    }
    assert.ok(sources.has(route), `route ${route} missing from vercel.json rewrites (would 404 in prod)`);
  }
  // No catch-all SPA rewrite: unknown URLs must fall through to 404.html.
  for (const s of sources) assert.ok(!s.includes('.*'), `catch-all rewrite ${s} reintroduces soft-404s`);
  assert.ok(fs.existsSync(path.join(root, 'frontend/public/404.html')));
  assert.match(read('frontend/public/404.html'), /noindex/);
});

test('robots.txt gives AI crawlers the same disallows as *', () => {
  const groups = read('frontend/public/robots.txt').split(/\n\n+/);
  const disallows = groups
    .filter((g) => g.startsWith('User-agent:'))
    .map((g) => g.split('\n').filter((l) => l.startsWith('Disallow:')).sort().join('\n'));
  assert.ok(disallows.length >= 4);
  for (const d of disallows) assert.equal(d, disallows[0]);
  assert.match(disallows[0], /Disallow: \/demo-business\//);
  assert.match(disallows[0], /Disallow: \/agent/);
});

test('fictional demo/dev pages are noindex and labelled as fictional demos', () => {
  const pages = [
    'demo-dental.html', 'demo-dentist.html', 'demo-ecommerce.html', 'demo-store.html',
    'demo-customer-site.html', 'test-customer-site.html', 'demo-business/index.html',
  ];
  for (const page of pages) {
    const html = read(`frontend/public/${page}`);
    assert.match(html, /name="robots" content="noindex,nofollow"/, page);
    assert.match(html, /fictional business created to show the BurFlow widget/, page);
  }
  assert.match(read('frontend/public/dev-widget-test.html'), /noindex/);
});

test('sitemap has no demo/dev/design URLs and no invented lastmod', () => {
  const xml = read('frontend/public/sitemap.xml');
  assert.ok(!xml.includes('lastmod'), 'lastmod must not be stamped without real change dates');
  for (const bad of ['demo-dental', 'dev-widget', 'design-system', '/dashboard', '/login']) {
    assert.ok(!xml.includes(`bur-flow.vercel.app${bad}`), bad);
  }
  assert.ok((xml.match(/<url>/g) || []).length >= 100);
  for (const good of ['/blog/', '/compare/', '/integrations/', '/privacy', '/docs/quick-start']) {
    assert.ok(xml.includes(`bur-flow.vercel.app${good}`), good);
  }
});

test('static head carries share tags; llms.txt matches pricing truth', () => {
  const index = read('frontend/index.html');
  for (const tag of ['rel="canonical"', 'og:image', 'og:url', 'twitter:card', 'twitter:image']) {
    assert.ok(index.includes(tag), tag);
  }
  const llms = read('frontend/public/llms.txt');
  assert.ok(!llms.includes('100 AI chat messages'));
  assert.ok(!llms.includes('deployed in minutes'));
});

test('previously title-less public pages get per-route SEO; 404/design-system noindex', () => {
  const app = read('frontend/src/App.tsx');
  for (const route of ['/features', '/about', '/contact', '/faq', '/terms', '/cookies', '/trust', '/changelog', '/status', '/methodology']) {
    assert.ok(app.includes(`canonicalPath="${route}"`), route);
  }
  assert.match(app, /canonicalPath="\/design-system" noIndex/);
  assert.match(app, /canonicalPath="\/404" noIndex/);
});
