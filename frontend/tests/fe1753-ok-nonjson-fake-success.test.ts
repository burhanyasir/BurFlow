// Team 4 FE hunt-1753 — real-fetch ok+non-JSON fake {} success.
// Overlap-grep first: fe1432 removed raw-body joins into displayed
// Error.message; fe1553 removed the JSON SyntaxError snippet channel
// (owner/public cores, conversation hook, owner login, allSettled
// dashboards); fe1632 fixed widget console frames. Residual named by
// fe1553/integrate-1653: the cores + api-client decide "empty ok body
// -> {}" by reading res.text() AFTER res.json() already consumed the
// body. With a real fetch Response that second read always rejects
// ("Body has already been read"), text is always '', so a 200 with a
// non-JSON body (proxy HTML, gateway page) returns fake {} success —
// dashboard renders empty-but-fine instead of an honest error. Same
// consumed-body read makes api/auth !ok non-JSON claim the misleading
// frame 'Empty response' for a body that was not empty. fe1432/fe1553
// stubs modelled text() as re-readable, so neither could see this;
// these tests stub fetch with REAL Response objects.
// Fix: clone the response before json() and read the clone's text on
// parse failure (stub responses without clone keep the old read), so
// empty-vs-non-JSON is decided on the actual body. Empty ok body
// still {}, JSON error/message copy untouched, abort still propagates.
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

function stubRealFetch(status: number, body: string | null) {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => new Response(body, { status })) as any;
  return () => { globalThis.fetch = orig; };
}

for (const [name, fn] of [['owner', ownerFetchJson], ['public', publicFetchJson]] as const) {
  test(`${name} core: real 200 + non-JSON body is an honest error, never fake {}`, async () => {
    const restore = stubRealFetch(200, RAW);
    try {
      await assert.rejects(fn('/x'), (err: any) => {
        assert.match(err.message, /200/);
        assert.doesNotMatch(err.message, /Bad Gateway|سرّي|db\.js|Unexpected token/);
        return true;
      });
    } finally { restore(); }
  });

  test(`${name} core: real 200 + truly empty body still succeeds as {}`, async () => {
    const restore = stubRealFetch(200, '');
    try {
      assert.deepEqual(await fn('/x'), {});
    } finally { restore(); }
  });

  test(`${name} core: real 200 + JSON body still returns the data`, async () => {
    const restore = stubRealFetch(200, JSON.stringify({ tenants: 3 }));
    try {
      assert.deepEqual(await fn('/x'), { tenants: 3 });
    } finally { restore(); }
  });

  test(`${name} core: real 502 + non-JSON body stays a generic status error`, async () => {
    const restore = stubRealFetch(502, RAW);
    try {
      await assert.rejects(fn('/x'), (err: any) => {
        assert.match(err.message, /502/);
        assert.doesNotMatch(err.message, /Bad Gateway|سرّي|db\.js/);
        return true;
      });
    } finally { restore(); }
  });
}

test('api/auth clients: body emptiness decided from a pre-parse clone, frame truthful', () => {
  for (const f of ['src/lib/api-client.ts', 'src/lib/auth-client.ts']) {
    const s = read(f);
    // Clone taken before res.json() consumes the body; the parse-
    // failure text read goes to the clone (real fetch) with the old
    // res.text() read as the no-clone stub fallback.
    assert.match(s, /res\.clone\(\)/, f);
    assert.match(s, /\(probe \?\? res\)\.text\(\)/, f);
    assert.doesNotMatch(s, /const text = await res\.text\(\)\.catch/, f);
    // Frame kept: 'Empty response' only when the body truly was
    // empty, 'Server error' for a non-JSON body; no raw join.
    assert.match(s, /HTTP \$\{res\.status\}: \$\{text \? 'Server error' : 'Empty response'\}/, f);
    assert.doesNotMatch(s, /Server error: \$\{text/, f);
    // JSON error path untouched.
    assert.match(s, /data\.error\?\.message \|\| data\.error/, f);
  }
  // api-client keeps empty-ok {} success; auth keeps throwing on any
  // unparseable body (its endpoints always answer JSON).
  assert.match(read('src/lib/api-client.ts'), /if \(res\.ok && !text\) return \{\} as T;/);
});
