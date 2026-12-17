// Generates public/sitemap.xml at build time (prebuild) so the URL list
// cannot drift from the routes/data that actually ship.
//
// Plain Node (no bun/tsx): the TS data modules use extensionless imports
// that Node cannot resolve, so slugs are extracted from source text and
// validated — the build fails loudly instead of emitting a short sitemap.
//
// No <lastmod>: we do not track per-page content-change dates, and stamping
// every URL with the build date is a freshness claim we cannot back up.
// Search engines ignore inaccurate lastmod values anyway.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const frontend = join(here, '..');
const SITE = 'https://bur-flow.vercel.app';

const read = (rel) => readFileSync(join(frontend, rel), 'utf8');
const slugsFrom = (rel) => [...read(rel).matchAll(/slug: '([^']+)'/g)].map((m) => m[1]);

function toolRoutes() {
  const src = read('src/data/toolsData.ts');
  const liveCount = (src.match(/live\(\{/g) || []).length;
  const routes = [...src.matchAll(/live\(\{\s*slug: '[^']+'[\s\S]*?route: '([^']+)'/g)].map(
    (m) => m[1],
  );
  if (routes.length !== liveCount) {
    throw new Error(
      `sitemap: extracted ${routes.length} tool routes but toolsData has ${liveCount} live() tools`,
    );
  }
  return routes;
}

const core = [
  ['/', '1.0', 'daily'],
  ['/pricing', '0.9', 'weekly'],
  ['/demo', '0.8', 'weekly'],
  ['/signup', '0.8', 'monthly'],
  ['/features', '0.7', 'monthly'],
  ['/free-tools', '0.9', 'weekly'],
  ['/compare', '0.8', 'weekly'],
  ['/alternatives', '0.8', 'weekly'],
  ['/blog', '0.7', 'weekly'],
  ['/integrations', '0.7', 'weekly'],
  ['/guides/ai-sales-agents', '0.8', 'monthly'],
  ['/case-studies', '0.7', 'weekly'],
  ['/faq', '0.6', 'monthly'],
  ['/about', '0.5', 'monthly'],
  ['/contact', '0.5', 'monthly'],
  ['/docs', '0.7', 'monthly'],
  ['/docs/quick-start', '0.7', 'monthly'],
  ['/docs/widget', '0.6', 'monthly'],
  ['/docs/knowledge', '0.6', 'monthly'],
  ['/docs/integrations', '0.6', 'monthly'],
  ['/docs/api', '0.6', 'monthly'],
  ['/trust', '0.5', 'monthly'],
  ['/trust/security', '0.5', 'monthly'],
  ['/trust/compliance', '0.5', 'monthly'],
  ['/trust/uptime', '0.5', 'monthly'],
  ['/trust/subprocessors', '0.4', 'monthly'],
  ['/trust/dpa', '0.4', 'monthly'],
  ['/trust/responsible-ai', '0.5', 'monthly'],
  ['/trust/grounded-answers', '0.5', 'monthly'],
  ['/changelog', '0.5', 'weekly'],
  ['/status', '0.4', 'weekly'],
  ['/methodology', '0.5', 'monthly'],
  ['/privacy', '0.4', 'monthly'],
  ['/terms', '0.4', 'monthly'],
  ['/refund', '0.4', 'monthly'],
  ['/cookies', '0.4', 'monthly'],
];

const sections = [
  ['Core', core],
  [
    'Blog',
    slugsFrom('src/config/blog-articles.ts').map((s) => [`/blog/${s}`, '0.6', 'monthly']),
  ],
  [
    'Compare',
    slugsFrom('src/pages/comparison/ComparisonPage.tsx').map((s) => [
      `/compare/${s}`,
      '0.6',
      'monthly',
    ]),
  ],
  [
    'Integrations',
    slugsFrom('src/pages/integrations/IntegrationsHub.tsx').map((s) => [
      `/integrations/${s}`,
      '0.6',
      'monthly',
    ]),
  ],
  [
    'Tools',
    toolRoutes().map((r) => [
      r,
      ['lead-leak-calculator', 'chatbot-roi-calculator', 'ai-prompt-generator', 'ai-chat-with-website'].some(
        (slug) => r.endsWith(slug),
      )
        ? '0.8'
        : '0.7',
      'monthly',
    ]),
  ],
];

const seen = new Set();
const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'];
let total = 0;
for (const [name, urls] of sections) {
  if (!urls.length) throw new Error(`sitemap: section ${name} extracted zero URLs`);
  lines.push(`  <!-- ${name} -->`);
  for (const [loc, priority, changefreq] of urls) {
    if (seen.has(loc)) throw new Error(`sitemap: duplicate URL ${loc}`);
    seen.add(loc);
    total += 1;
    lines.push(
      `  <url><loc>${SITE}${loc}</loc><changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`,
    );
  }
}
lines.push('</urlset>', '');
writeFileSync(join(frontend, 'public/sitemap.xml'), lines.join('\n'), 'utf8');
console.log(JSON.stringify({ total, sections: sections.map(([n, u]) => [n, u.length]) }));
