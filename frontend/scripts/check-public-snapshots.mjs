// Guard against committed prerender snapshots going stale again.
//
// Dec-2026 incident: 37 tool pages were frozen Dec-9 snapshots under
// public/tools/*/index.html referencing a hashed bundle
// (/assets/index-<hash>.js) that no longer existed. Vercel serves the
// filesystem before rewrites, so visitors got a static page whose
// React app never mounted — every tool button was dead.
//
// Tool/core routes are served by the SPA via vercel.json rewrites.
// A static snapshot is only safe if it is regenerated at build time
// against the current bundle, which this pipeline does not do.
// Fail the build if a public/**/index.html references hashed build
// assets, so the stale-snapshot class cannot silently return.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', 'public');

const HASHED_ASSET_RE = /\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{6,}\.(?:js|css)\b/;

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name === 'index.html' ? [full] : [];
  });
}

const offenders = [];
for (const file of walk(publicDir)) {
  const html = readFileSync(file, 'utf8');
  const match = html.match(HASHED_ASSET_RE);
  if (match) offenders.push(`${relative(publicDir, file)} -> ${match[0]}`);
}

if (offenders.length > 0) {
  console.error(
    '[check-public-snapshots] Committed snapshot(s) reference hashed build assets.\n' +
      'These freeze at commit time and break when the bundle hash changes.\n' +
      'Delete them (SPA rewrites serve the route) or prerender at build time:\n' +
      offenders.map((o) => `  public/${o}`).join('\n'),
  );
  process.exit(1);
}

console.log('[check-public-snapshots] ok — no stale hashed-asset snapshots in public/');
