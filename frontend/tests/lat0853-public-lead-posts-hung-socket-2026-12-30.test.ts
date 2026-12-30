// Team LATENCY 2026-12-30 08:53 PKT — every public lead POST was
// unbounded (named residual of lat0753: ExitIntentPopup). All five
// POST /public/leads callers carried no timeout: apiClient mutations
// are unbounded by default (lat0453 double-apply rule) and
// ExitIntentPopup raw-fetched with no signal at all. One hung
// cold-wake socket latched isSubmitting/submitting forever — button
// disabled, no error, no retry — on the homepage exit popup, contact
// form, demo-booking form and tool lead modal; the fire-and-forget
// scan lead held its socket indefinitely too. Bounding is safe here
// (unlike generic mutations): the server dedupes identical captures
// (same email + source + slot within 10 minutes returns the existing
// lead, routes/public.ts), and every latched form requires an email,
// so a visitor retry after a timeout cannot create a duplicate row
// or a second sales-notification email. The scan lead has no email
// and no automatic retry — the bound only frees the socket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

let core: any = null;
try {
  core = await import('../src/lib/poll-guard-core.ts');
} catch { /* asserted per-test */ }

const SITES: Array<[string, string]> = [
  ['exit popup', 'src/components/landing/ExitIntentPopup.tsx'],
  ['lead capture modal', 'src/components/LeadCaptureModal.tsx'],
  ['contact form', 'src/components/ui/ContactForm.tsx'],
  ['demo booking form', 'src/pages/demo/DemoPage.tsx'],
  ['homepage scan lead', 'src/pages/landing/LandingPageV3.tsx'],
];

test('core: shared public-lead bound is a generous 30s', () => {
  assert.equal(core?.PUBLIC_LEAD_TIMEOUT_MS, 30_000,
    'poll-guard-core must export PUBLIC_LEAD_TIMEOUT_MS = 30_000');
});

for (const [label, rel] of SITES) {
  test(`wiring: ${label} lead POST carries the shared bound`, () => {
    const src = read(rel);
    const at = src.indexOf("'/public/leads'");
    assert.ok(at >= 0, `${rel} must post to /public/leads`);
    // The bound must be on this call, not merely imported somewhere.
    const callBlock = src.slice(at, at + 900);
    assert.match(callBlock, /timeoutMs:\s*PUBLIC_LEAD_TIMEOUT_MS/,
      `${label}: lead POST must pass timeoutMs: PUBLIC_LEAD_TIMEOUT_MS so a hung socket settles and the form unlatches`);
    assert.match(src, /PUBLIC_LEAD_TIMEOUT_MS[^;]*from '[^']*poll-guard-core'/s,
      `${label}: bound must come from the shared poll-guard-core constant`);
  });
}

test('wiring: exit popup no longer raw-fetches unbounded', () => {
  const src = read('src/components/landing/ExitIntentPopup.tsx');
  assert.doesNotMatch(src, /await fetch\(/,
    'exit popup must go through apiClient (bounded), not a raw unbounded fetch');
  assert.match(src, /apiClient\.post\('\/public\/leads'/,
    'exit popup lead must use apiClient.post');
});
