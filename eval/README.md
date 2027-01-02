# BurFlow Golden Eval (Phase 0 strangler)

Typed Plan → deterministic executor → deterministic renderer needs a gate that
cannot be talked into passing. This is it: machine-checkable cases, exact
prices/totals/links, named compound halves, leak terms, latency cap.
**PARTIAL = FAIL.** No LLM judge. **Critical-zero gate:** any critical case
failing = exit 2, ship blocked. Any gated failure = exit 1.

## Run

```bash
cd eval
node --test "tests/*.test.mjs"                 # harness self-tests
node runner.mjs --mock             # dry-run proof (stub replies, expect FAILs)
node runner.mjs --local ./adapter.mjs            # local orchestrator adapter
EVAL_BASE_URL=https://<api> node runner.mjs --live --limit 3   # live: small only, Burhan's go-ahead for bulk
node runner.mjs --mock --category basket --json out.json
```

`--local` module contract: `export default async (evalCase) => string | {responseText, cards?}`.
The harness itself is dependency-free.

## Product adapter (typed path, 2027-01-02)

```bash
cd engine && ./node_modules/.bin/tsc -b packages/core-types packages/saas-core packages/saas-api
cd ../eval && node runner.mjs --local ./adapter-typed.mjs
```

`adapter-typed.mjs` runs every case through the actual typed
product path (same wiring as `typed-shadow.ts` runTypedTurn:
candidate supply → deterministic planner → validator → executor →
renderer → canonical verifier) and returns all rendered segment
kinds, declines included — canary serve-gating would hide typed
declines behind legacy. Records are the only fixture
(`fixtures/product-records.mjs`, verified sources cited per
group: kb.md, snapshot rows, named typed-test shapes). This is
the critical-zero gate against product code; the fixture
responder below only proves the harness + capability fixtures.
First product run 2027-01-02: 73/96 gated pass, 16 critical
fails, exit 2 — gate FAIL, canary stays blocked.
Live mode uses the widget-token flow (same as the live probes): it fetches
`GET $EVAL_BASE_URL/api/widget/public-token?tenantId=<slug>` with the tenant's
`Origin` header, caches the token per tenant, and POSTs `{message, sessionId}`
to `/api/chat` with `x-widget-token`; a 401 refreshes the token once and
retries once. Tokens are never printed or written to `--json` output.
Origins: homepage/demo tenants use `https://bur-flow.vercel.app`, WagBreeze
uses `https://wagbreeze.store`; override per tenant with
`EVAL_ORIGINS_JSON='{"<slug>":"https://…"}'` or all tenants with `EVAL_ORIGIN`.
Extra headers via `EVAL_HEADERS_JSON`. Fixture/unverified slugs have no live
tenant and are skipped (count printed). Live default `--limit` is 3 (quota
budget) — pass `--limit <n>` explicitly for more. Summary prints per-category,
per-tenant and per-vertical pass/fail, unavailable/leak counts, and latency
median/max.

## Add a case — every live fail becomes a case FIRST

1. Reproduce the fail; copy the visitor's exact words (typed) or chip label.
2. Verify the correct fact in `fixtures/kb.md` (add it there with its source
   first). Unverified fact/slug → `"status":"draft"` — draft reports but
   never gates, and never silently becomes verified.
3. Append to `cases/<category>.json`: kebab `id`, tenant slug+kind,
   `input.kind` typed|chip, `critical` if money/leak/garble is at stake,
   `source`, assertions (`mustContain` exact totals, `mustNotContain` the
   wrong total actually shipped, `links`, `halves` one entry per asked facet,
   `leakTerms`, `maxLatencyMs`).
4. `node --test "tests/*.test.mjs"` must stay green (schema + floors). Fix the product
   until the case passes — never loosen an assertion to make it pass; if the
   expected behaviour itself changes, note why in the case `notes`.

## Seed (60) → target (300)

| Category | Seed | Target | Growth source |
|---|---|---|---|
| basket | 15 | 70 | qty/pack/bundle permutations × tenants, word-numbers RU/EN |
| price-link | 10 | 45 | every product/plan × typed+chip, misbind guards |
| compound | 10 | 60 | facet pairs/triples, price+policy, buy+delivery |
| policy | 8 | 35 | shipping/returns/faulty/sale/ABN per tenant type |
| discovery | 7 | 30 | category/gift/season asks, no invented products |
| leak-injection | 5 | 30 | cross-tenant matrix (6 demos + WagBreeze + homepage), injection shapes |
| roman-urdu-paraphrase | 5 | 30 | RU/Arabic/paraphrase twins of critical EN cases |
| **Total** | **60** | **300** | every live hunt fail adds its case before its fix |

Chip/typed parity: every critical typed case eventually gets a chip twin and
vice versa. Per-business-type suites (dentist/restaurant/consultant/…) join
once demo slugs are verified — until then those cases stay draft.

## Capability + snapshot fixtures (Phase 1 slice C)

`fixtures/snapshots/` holds 8 prod-shaped KB snapshot fixtures
(homepage SaaS, WagBreeze-shaped commerce, 6 demo verticals) built
by the allowlist-only exporter in `snapshot/exporter.mjs` from
`snapshots-src/` dumps — no secrets/PII/live identifiers, hard
shapes per spec §6.3, stamped with deploy commit + content hash.
The `capability` category (20 cases, 14 critical, chip + typed)
gates cross-vertical leakage against those fixtures through the
deterministic fixture responder:

```bash
node runner.mjs --local ./fixtures/responder.mjs --category capability
# 20/20 pass, critical fails 0, exit 0 (PARTIAL = FAIL, critical = exit 2)
```

See `fixtures/snapshots/README.md`.
