// Team 4 FE 2026-12-27 14:32 PKT — raw non-JSON error body in
// Error.message (privacy + bidi). Overlap-grep first: hunt-1353 closed
// user-typed email/query/name joins and named this as next candidate
// ("Server error: ${text}" in api clients — check display path).
// Display path checked: err.message is rendered to users at ~89
// `.message ||` sites, and no caller matches on the message text
// (grep message.includes/startsWith/match = 0). A non-JSON error body
// is untrusted server/proxy text (gateway HTML, stack, tenant Arabic)
// — it must not ride into toasts/banners after a fixed English frame,
// and two sites carried it unbounded. Sites: api-client (JSON-parse
// fallback sliced + parseAs text unbounded), auth-client,
// owner-fetch-core, public-fetch-core, useConversationIntelligence
// (unbounded), LeadInboxPage ICS download (raw fallback displayed via
// setActionError). Fix: keep status + generic frame only; the JSON
// error/message fields (server-intended user copy) stay untouched.
// Excluded: bounded-url-fetch-core (tool fetching a user-supplied URL,
// body text is the product), upload data.error (JSON field).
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

function stubFetch(status: number, body: string, json: boolean) {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => {
      if (!json) throw new SyntaxError('Unexpected token <');
      return JSON.parse(body);
    },
    text: async () => body,
  })) as any;
  return () => { globalThis.fetch = orig; };
}

for (const [name, fn] of [['owner', ownerFetchJson], ['public', publicFetchJson]] as const) {
  test(`${name} core: non-JSON error body never reaches Error.message`, async () => {
    const restore = stubFetch(502, RAW, false);
    try {
      await assert.rejects(fn('/x'), (err: any) => {
        assert.doesNotMatch(err.message, /Bad Gateway|سرّي|db\.js/);
        assert.match(err.message, /502/);
        return true;
      });
    } finally { restore(); }
  });

  test(`${name} core: JSON error field (intended copy) still surfaces`, async () => {
    const restore = stubFetch(400, JSON.stringify({ error: 'Plan limit reached' }), true);
    try {
      await assert.rejects(fn('/x'), /Plan limit reached/);
    } finally { restore(); }
  });
}

test('api/auth clients: no raw body join, status frame kept', () => {
  for (const f of ['src/lib/api-client.ts', 'src/lib/auth-client.ts']) {
    const s = read(f);
    assert.doesNotMatch(s, /Server error: \$\{text/, f);
    assert.match(s, /HTTP \$\{res\.status\}: \$\{text \? 'Server error' : 'Empty response'\}/, f);
    // JSON error path untouched.
    assert.match(s, /data\.error\?\.message \|\| data\.error/, f);
  }
  const api = read('src/lib/api-client.ts');
  assert.doesNotMatch(api, /new Error\(text \|\|/);
  assert.match(api, /parseAs === 'text'[\s\S]{0,200}new Error\(`Request failed \(\$?\{?res\.status\}?\)`\)/);
});

test('conversation intelligence + ICS download: no unbounded raw body', () => {
  const hook = read('src/hooks/useConversationIntelligence.ts');
  assert.doesNotMatch(hook, /API error \$\{res\.status\}: \$\{body\}/);
  assert.match(hook, /new Error\(`API error \$\{res\.status\}`\)/);
  const lead = read('src/pages/admin/leads/LeadInboxPage.tsx');
  assert.doesNotMatch(lead, /message = JSON\.parse\(text\)\?\.error \|\| text/);
  assert.match(lead, /message = JSON\.parse\(text\)\?\.error \|\| ''/);
});
