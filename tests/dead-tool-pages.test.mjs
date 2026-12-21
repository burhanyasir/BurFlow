// Run: node --test tests/dead-tool-pages.test.mjs
// Dead/fake tool-page guards (2026-12-21 dashboard dead-controls hunt):
// 1. No stale prerender snapshot may reach the deployed output — they
//    freeze a hashed bundle name, Vercel serves filesystem before rewrites,
//    so every button on those 37 pages was dead. The repo copies cannot
//    be deleted by the snapshot-push ship route, so the prebuild guard
//    deletes them from the ephemeral Vercel/CI build container before
//    Vite copies public/ into dist (and fails loudly locally). SPA
//    rewrites then serve the routes. Asserting repo cleanliness here
//    would fail on every stack rebased onto main until a real git push
//    deletes the files, so these tests prove the build-time mechanism
//    on a fixture instead.
// 2. The snapshot guard must be wired into the frontend build.
// 3. URL tools must fetch the real page or fail honestly — never invent
//    demo output (webpage-to-markdown never fetched at all; the URL
//    extractor regexed links out of tag-stripped text, so it always
//    fell back to invented URLs; Notion/Docs/FAQ tools invented content
//    when CORS blocked the fetch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// Fixture: one stale snapshot (hashed bundle), one legit static page and
// one non-hashed index.html that must both survive every mode.
function makeFixture() {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burflow-public-'));
  const stale = path.join(publicDir, 'tools', 'faq-generator', 'index.html');
  const legit = path.join(publicDir, 'demo-business', 'index.html');
  const plain = path.join(publicDir, 'tools', 'plain-tool', 'index.html');
  for (const [file, html] of [
    [stale, '<script src="/assets/index-D_3KOzS_.js"></script>'],
    [legit, '<h1>demo</h1>'],
    [plain, '<script src="/widget.js"></script>'],
  ]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  }
  return { publicDir, stale, legit, plain };
}

function runGuard(publicDir, { env = {}, args = [] } = {}) {
  return spawnSync(
    process.execPath,
    [
      path.join(root, 'frontend/scripts/check-public-snapshots.mjs'),
      `--public-dir=${publicDir}`,
      ...args,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, VERCEL: '', CI: '', CLEAN_STALE_SNAPSHOTS: '', ...env },
    },
  );
}

test('snapshot guard fails locally and deletes nothing', () => {
  const { publicDir, stale, legit, plain } = makeFixture();
  const res = runGuard(publicDir);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /tools\/faq-generator\/index\.html/);
  assert.ok(fs.existsSync(stale) && fs.existsSync(legit) && fs.existsSync(plain));
});

test('snapshot guard cleans stale snapshots in a Vercel/CI build, keeps legit pages', () => {
  const { publicDir, stale, legit, plain } = makeFixture();
  const res = runGuard(publicDir, { env: { VERCEL: '1' } });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /removed 1 stale snapshot/);
  assert.ok(!fs.existsSync(stale), 'stale snapshot removed');
  assert.ok(!fs.existsSync(path.dirname(stale)), 'emptied snapshot dir pruned');
  assert.ok(fs.existsSync(legit), 'legit static page kept');
  assert.ok(fs.existsSync(plain), 'non-hashed index.html kept');
  // Idempotent: a second build over the cleaned tree passes untouched.
  const again = runGuard(publicDir, { env: { VERCEL: '1' } });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /no stale hashed-asset snapshots/);
});

test('snapshot guard --clean deletes stale snapshots on purpose locally', () => {
  const { publicDir, stale, legit } = makeFixture();
  const res = runGuard(publicDir, { args: ['--clean'] });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.ok(!fs.existsSync(stale));
  assert.ok(fs.existsSync(legit));
});

test('every snapshot route still in the repo has a vercel rewrite to fall back to', () => {
  // Whatever stale snapshots remain tracked (snapshot-push cannot delete
  // them), build-time clean only helps if the SPA rewrite serves the
  // route once the file is gone from dist.
  const toolsDir = path.join(root, 'frontend/public/tools');
  const { rewrites } = JSON.parse(read('frontend/vercel.json'));
  const sources = new Set(rewrites.map((r) => r.source));
  if (!fs.existsSync(toolsDir)) return;
  for (const entry of fs.readdirSync(toolsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!fs.existsSync(path.join(toolsDir, entry.name, 'index.html'))) continue;
    assert.ok(sources.has(`/tools/${entry.name}`), `/tools/${entry.name} missing rewrite`);
  }
});

test('snapshot guard is wired into frontend prebuild', () => {
  const pkg = JSON.parse(read('frontend/package.json'));
  assert.match(pkg.scripts.prebuild, /check-public-snapshots/);
});

test('every tool route has a vercel rewrite (SPA serves it, no snapshot needed)', () => {
  const routes = [...read('frontend/src/App.tsx').matchAll(/path="(\/tools\/[^"]+)"/g)].map((m) => m[1]);
  const { rewrites } = JSON.parse(read('frontend/vercel.json'));
  const sources = new Set(rewrites.map((r) => r.source));
  for (const route of new Set(routes)) {
    assert.ok(sources.has(route), `${route} missing rewrite`);
  }
});

test('webpage-to-markdown fetches the real page, no invented demo', () => {
  const page = read('frontend/src/pages/tools/WebpageToMarkdownPage.tsx');
  assert.match(page, /UrlToMarkdownTool/);
  const tool = read('frontend/src/components/tools/UrlToMarkdownTool.tsx');
  assert.match(tool, /fetchUrlHtml/);
  assert.match(tool, /htmlToMarkdown/);
  assert.ok(!/buildSampleMarkdown|demo conversion/i.test(page));
});

test('website-url-extractor parses raw HTML links, no invented URLs', () => {
  const page = read('frontend/src/pages/tools/WebsiteUrlExtractorPage.tsx');
  assert.match(page, /fetchUrlHtml/);
  assert.ok(!/demoCrawl|demo crawl/i.test(page));
  assert.ok(!read('frontend/src/lib/tools/sitemap.ts').includes('demoCrawl'));
});

test('url-to-markdown tools fail honestly instead of demo output', () => {
  const tool = read('frontend/src/components/tools/UrlToMarkdownTool.tsx');
  assert.ok(!/buildDemo|demo conversion/i.test(tool));
  for (const page of ['NotionToMarkdownPage.tsx', 'GoogleDocsToMarkdownPage.tsx']) {
    assert.ok(!/buildDemo|demo conversion/i.test(read(`frontend/src/pages/tools/${page}`)), page);
  }
});

test('faq source tool does not invent FAQs when URL fetch is blocked', () => {
  const tool = read('frontend/src/components/tools/FaqSourceTool.tsx');
  assert.ok(!tool.includes('generateFaqsFromTopic'));
  assert.ok(!/topic_fallback|using the domain as a topic/i.test(tool));
});

test('tools catalogue copy does not promise demo conversions', () => {
  assert.ok(!/demo conversion/i.test(read('frontend/src/data/toolsData.ts')));
});

test('faq-generator drafts from real source, not canned topic templates', () => {
  const page = read('frontend/src/pages/tools/FaqGeneratorPage.tsx');
  assert.match(page, /FaqSourceTool/);
  assert.ok(!/ANSWER_TEMPLATES|QUESTION_TEMPLATES/.test(page));
});

test('sitemap-finder reports blocked honestly, not as not-found', () => {
  const page = read('frontend/src/pages/tools/SitemapFinderPage.tsx');
  assert.match(page, /status === 'blocked'/);
  assert.match(page, /not proof that no sitemap exists/);
});

test('rtf paste is detected before csv', () => {
  const md = read('frontend/src/lib/tools/markdown.ts');
  assert.ok(md.indexOf("startsWith('{\\\\rtf')") < md.indexOf('firstLines'), 'rtf check must precede csv check');
});

test('autopilot gates booking tile per vertical and shows no fabricated match %', () => {
  const page = read('frontend/src/pages/admin/autopilot/AutopilotHubPage.tsx');
  assert.match(page, /useBusinessKind/);
  // Recorded-data rule (2026-12-21): booking/saas always, unknown only
  // with recorded requests, store never — the old showsBooking||count
  // form leaked the tile to stores with a stray count.
  assert.match(page, /shouldShowBookingRow\(kind, roi\.bookingRequests \?\? 0\)/);
  assert.ok(!/match \{copilot\.confidence\}/.test(page));
  assert.ok(!/sla\.breached \?\? 0/.test(page));
  assert.ok(!/\{roi\.bookingRequests \?\? 0\}/.test(page), 'booking count must not render fake 0');
});

test('analytics rates are null over zero sessions, not fake 0%', () => {
  const page = read('frontend/src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.match(page, /rateOrNull\(data\?\.qualificationCompletionRate, data\?\.totalSessions\)/);
  assert.match(page, /rateOrNull\(data\?\.handoffRate, data\?\.totalSessions\)/);
});
