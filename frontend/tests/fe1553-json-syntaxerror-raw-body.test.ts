// Team 4 FE hunt-1553 — raw non-JSON body via JSON SyntaxError.
// Overlap-grep first: fe1432 removed explicit raw-body joins into
// user-displayed Error.message (7 sites) and audited console (9 sites)
// + analytics track() props (no error/body keys, sanitize denylist in
// lib/analytics.ts). Remaining channel fe1432's stub did not model:
// res.json()/JSON.parse SyntaxError.message embeds a snippet of the
// raw body itself (verified Node/Chrome shape:
//   Unexpected token '<', "<html>502 "... is not valid JSON
//   Unexpected token 'س', "سرّي tenan"... is not valid JSON)
// Sites where that message reached a surface:
//  - owner/public fetch cores: ok + non-JSON body rethrew the raw
//    SyntaxError (`throw err`) into ~89 err.message display sites.
//  - useConversationIntelligence fetchJson: ok + non-JSON returned
//    res.json() bare; hooks setError(err.message) x5 -> banners.
//  - OwnerAdminPanel owner login: await res.json() bare inside try,
//    catch setError(err.message) -> login banner showed the snippet.
//  - Citation/Insights/Unanswered dashboards: allSettled + ok, then
//    bare .json() with no catch -> unhandled rejection (snippet in
//    console) and setLoading(false) never ran (spinner forever).
// Audited clean, untouched: api/auth clients (generic frame, fe1432),
// Dashboard/Executive loadJson (allSettled -> generic), Knowledge/
// KbGap/WebsiteScanner/Pricing/GoogleButton/shell (generic catch),
// LandingPageV3 SSE JSON.parse (generic retry), analytics track()
// (no error/body props), console sites (err objects whose message is
// generic or JSON intended copy after fe1432).
// Fix: generic status/section copy only; JSON error/message fields
// (server-intended copy) untouched; abort still propagates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownerFetchJson } from '../src/lib/owner-fetch-core.ts';
import { publicFetchJson } from '../src/lib/public-fetch-core.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

const RAW = '<html>502 Bad Gateway — upstream tenant سرّي stack /srv/app/db.js:42</html>';
// Real SyntaxError shape: message embeds a raw-body snippet.
const syntaxErr = () => {
  try { JSON.parse(RAW); } catch (e) { return e; }
  throw new Error('unreachable');
};

function stubFetch(status: number, body: string, json: boolean) {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => {
      if (!json) throw syntaxErr();
      return JSON.parse(body);
    },
    text: async () => body,
  })) as any;
  return () => { globalThis.fetch = orig; };
}

for (const [name, fn] of [['owner', ownerFetchJson], ['public', publicFetchJson]] as const) {
  test(`${name} core: ok + non-JSON body never surfaces SyntaxError snippet`, async () => {
    const restore = stubFetch(200, RAW, false);
    try {
      await assert.rejects(fn('/x'), (err: any) => {
        assert.doesNotMatch(err.message, /Bad Gateway|سرّي|db\.js|Unexpected token/);
        assert.match(err.message, /200/);
        return true;
      });
    } finally { restore(); }
  });

  test(`${name} core: empty ok body still succeeds as {}`, async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = (async () => ({
      status: 200, ok: true,
      json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
      text: async () => '',
    })) as any;
    try {
      assert.deepEqual(await fn('/x'), {});
    } finally { globalThis.fetch = orig; }
  });
}

test('conversation intelligence: ok + non-JSON cannot reach setError raw', () => {
  const hook = read('src/hooks/useConversationIntelligence.ts');
  assert.doesNotMatch(hook, /return res\.json\(\);/);
  assert.match(hook, /res\.json\(\)\.catch/);
  // Abort still propagates; generic frame carries status only.
  assert.match(hook, /AbortError/);
  assert.match(hook, /API error \$\{res\.status\}/);
});

test('owner login: non-JSON body cannot reach the login banner raw', () => {
  const panel = read('src/pages/admin/owner/OwnerAdminPanel.tsx');
  assert.doesNotMatch(panel, /const data = await res\.json\(\);/);
  assert.match(panel, /res\.json\(\)\.catch\(\(\) => null\)/);
  // JSON error copy path preserved.
  assert.match(panel, /data\.error \|\| data\.message \|\| 'Login failed'/);
});

test('allSettled dashboards: every .json() parse failure lands in a section error', () => {
  for (const f of [
    'src/pages/admin/citations/CitationDashboard.tsx',
    'src/pages/admin/insights/InsightsDashboard.tsx',
    'src/pages/admin/unanswered/UnansweredDashboard.tsx',
  ]) {
    const s = read(f);
    const bare = s.match(/\.value\.json\(\)(?!\.catch)/g) || [];
    assert.equal(bare.length, 0, `${f}: bare .value.json() x${bare.length} can reject unhandled`);
    assert.match(s, /\.value\.json\(\)\.catch\(\(\) => null\)/, f);
    // Loading still settles after section errors are recorded.
    assert.match(s, /setErrors\(nextErrors\);\s*\n\s*setLoading\(false\);/, f);
  }
});
