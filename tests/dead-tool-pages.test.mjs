// Run: node --test tests/dead-tool-pages.test.mjs
// Dead/fake tool-page guards (2026-12-21 dashboard dead-controls hunt):
// 1. No committed prerender snapshots under frontend/public/tools — they
//    freeze a hashed bundle name, Vercel serves filesystem before rewrites,
//    so every button on those 37 pages was dead. SPA rewrites serve routes.
// 2. The snapshot guard must be wired into the frontend build.
// 3. URL tools must fetch the real page or fail honestly — never invent
//    demo output (webpage-to-markdown never fetched at all; the URL
//    extractor regexed links out of tag-stripped text, so it always
//    fell back to invented URLs; Notion/Docs/FAQ tools invented content
//    when CORS blocked the fetch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('no stale prerender snapshots under frontend/public', () => {
  const publicDir = path.join(root, 'frontend/public');
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'index.html') {
        const html = fs.readFileSync(full, 'utf8');
        if (/\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{6,}\.(?:js|css)\b/.test(html)) {
          offenders.push(path.relative(publicDir, full));
        }
      }
    }
  };
  walk(publicDir);
  assert.deepEqual(offenders, [], `stale snapshots: ${offenders.join(', ')}`);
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
