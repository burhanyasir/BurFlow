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
//
// Why clean-at-build instead of fail-the-build: the ship route for
// this repo (snapshot push) can add/modify files but cannot delete
// them, so the 37 snapshots cannot be removed from the repo in the
// same push that wires this guard into prebuild. A fail-only guard
// would therefore break every Vercel build while the dead pages stay
// live. Instead, in an ephemeral build environment (Vercel/CI) this
// script deletes the stale snapshots from the build container before
// Vite copies public/ into dist, then rescans to prove none remain —
// the deployed output has no snapshot for the filesystem to serve,
// so the SPA rewrite handles the route. The repo copies stay put
// until a real git push can delete them; every build re-cleans.
//
// Locally (no VERCEL/CI) it still fails loudly so a developer who
// commits a fresh snapshot notices, unless --clean is passed to
// delete the offenders from the working tree on purpose.
import { readdirSync, readFileSync, existsSync, rmSync, rmdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const publicDirArg = args.find((a) => a.startsWith('--public-dir='));
const publicDir = publicDirArg
  ? resolve(publicDirArg.slice('--public-dir='.length))
  : join(here, '..', 'public');

const truthy = (v) => v !== undefined && v !== '' && v !== '0' && v.toLowerCase() !== 'false';
const cleanMode =
  args.includes('--clean') ||
  truthy(process.env.VERCEL) ||
  truthy(process.env.CI) ||
  truthy(process.env.CLEAN_STALE_SNAPSHOTS);

const HASHED_ASSET_RE = /\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{6,}\.(?:js|css)\b/;

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name === 'index.html' ? [full] : [];
  });
}

function findOffenders() {
  const offenders = [];
  for (const file of walk(publicDir)) {
    const html = readFileSync(file, 'utf8');
    const match = html.match(HASHED_ASSET_RE);
    if (match) offenders.push({ file, asset: match[0] });
  }
  return offenders;
}

const offenders = findOffenders();

if (offenders.length === 0) {
  console.log('[check-public-snapshots] ok — no stale hashed-asset snapshots in public/');
  process.exit(0);
}

const describe = (o) => `  public/${relative(publicDir, o.file)} -> ${o.asset}`;

if (!cleanMode) {
  console.error(
    '[check-public-snapshots] Committed snapshot(s) reference hashed build assets.\n' +
      'These freeze at commit time and break when the bundle hash changes.\n' +
      'Delete them (SPA rewrites serve the route), prerender at build time,\n' +
      'or rerun with --clean to delete them from this working tree:\n' +
      offenders.map(describe).join('\n'),
  );
  process.exit(1);
}

// Clean mode: remove only the offending index.html files, never
// anything outside publicDir, then prune directories left empty.
for (const { file } of offenders) {
  const rel = relative(publicDir, file);
  if (rel.startsWith(`..${sep}`) || rel === '..' || basename(file) !== 'index.html') {
    console.error(`[check-public-snapshots] refusing to delete outside public/: ${file}`);
    process.exit(1);
  }
  rmSync(file);
  console.log(`[check-public-snapshots] removed stale snapshot public/${rel}`);
  let dir = dirname(file);
  while (dir !== publicDir && dir.startsWith(publicDir + sep)) {
    try {
      rmdirSync(dir);
    } catch {
      break; // not empty — stop pruning upwards
    }
    dir = dirname(dir);
  }
}

const remaining = findOffenders();
if (remaining.length > 0) {
  console.error(
    '[check-public-snapshots] stale snapshot(s) still present after clean:\n' +
      remaining.map(describe).join('\n'),
  );
  process.exit(1);
}

console.log(
  `[check-public-snapshots] ok — removed ${offenders.length} stale snapshot(s); ` +
    'SPA rewrites serve those routes',
);
