# BurFlow staged load test runbook (stages 5 → 10)

Status: **prep only — do not run against production without Burhan's
explicit approval for that run.** No customer outreach, no ad spend,
no checkout/test purchase is part of this test.

## Why

2026-12-20 staged run aborted at stage 5: 2/15 HTTP 502 at ~1–2 truly
in-flight turns, homepage-tenant pricing question, no restart, same
question 200 immediately after. No chat-mount code path can emit 502
(route failures are 200 fallbacks, the in-flight cap is an honest 503
`CHAT_BUSY`, cap 20 was never approached), so the 502s came from the
proxy layer: browser → Vercel rewrite (`/api/*`, frontend/vercel.json)
→ Render edge → Node. Node's default 5s `keepAliveTimeout` closed idle
pooled sockets that a proxy still reused; the reset surfaced as a
proxy 502 that never reached Express. Fixed by proxy-safe keep-alive
(65s) + headers timeout (66s) in
`engine/packages/saas-api/src/http-server.ts` (commit 3796b98).
Stage 10 was never run. This runbook is the retest.

Round-2 hardening (2026-12-21, load502b) before any retest:

- SSE heartbeat (`: ping` every 10s while the brain runs) so a slow
  streaming turn never looks idle to a proxy in the chain.
- Cap slot release proven on client disconnect + downstream throw
  (a leaked slot would 503 every visitor at cap 20).
- Harness verdict fixes: widget-shaped auth (the old Bearer+body
  shape would 401 every turn), stage turns capped under the
  20/min/IP chat limiter (stage 10 was 30 turns = ~10 guaranteed
  429s that counted as pass), 65s settle, fallback/empty 200s fail,
  first hard failure stops the stage, per-failure proxy-attribution
  headers logged.
- `TRUST_PROXY=2` in render.yaml (two hops: Vercel + Render). With 1,
  `req.ip` was the Vercel egress IP and the 20/min/IP limiter was
  shared across visitors. **The live Render service env must be set
  to 2 by hand** — editing render.yaml does not change a running
  service unless the blueprint is re-applied.

## Preconditions (all must hold before asking approval)

1. The ship stack containing 3796b98 (keep-alive) + load502b is live:
   `/api/health` commit equals the shipped commit. Never retest an
   older build and call it the fix. Pass that shipped SHA as
   `--expect-commit <shipped-SHA>` — the harness refuses any
   non-localhost run without it, and re-proves the match at warmup,
   before every stage, and on the final sample.
2. `TRUST_PROXY=2` set on the Render service (see above), service
   restarted by that env change already settled.
3. No deploy in flight, no other load/manual widget testing from the
   same IP in the previous 65s (limiter window), instance warm
   (harness warm-up health must be 200; Render cold-wake 24–27s is
   never measured as load).
4. Burhan's explicit approval for this run (exact ask below).

## Harness

`engine/scripts/load-test-staged.mjs` — safety rails are in code:

- Default base is localhost. A non-localhost base requires BOTH
  `--i-have-approval` and `BURFLOW_LOAD_APPROVED=1`, plus
  `--expect-commit <shipped-SHA>` (or `BURFLOW_LOAD_EXPECT_COMMIT`),
  the exact gate sequence `--stages 5,10`, and settle ≥ 65s. The
  printed plan line binds base/stages/tenant/expectCommit/settle.
- `--dry-run` prints the plan, sends nothing.
- Refuses to start unless `/api/health` is 200.
- Auth is widget-shaped: mints a public token
  (`GET /api/widget/public-token?tenantId=...` with Origin) and sends
  `x-tenant-id` + `x-widget-token` + Origin, body
  `{message, sessionId, idempotencyKey}`. `BURFLOW_LOAD_TOKEN` may
  supply a token instead; it is sent as `x-widget-token`, never
  printed, never committed.
- First 502/401/403/429 stops new turns in the stage.

## Exact retest plan

Tenant: homepage tenant `burflow-1e3aad` (the tenant that failed).
Question: `how much does it cost per month?` (the exact failing
question; harness default). Base: `https://bur-flow.vercel.app`
(the real visitor path through the Vercel rewrite — testing the
Render origin directly would skip the proxy layer under test).

```sh
cd engine
BURFLOW_LOAD_APPROVED=1 BURFLOW_LOAD_TENANT=burflow-1e3aad \
  node scripts/load-test-staged.mjs \
    --base https://bur-flow.vercel.app --stages 5,10 \
    --expect-commit <shipped-SHA> --i-have-approval
```

| Stage | Concurrent | Turns | Pacing | Then |
|---|---|---|---|---|
| warm-up | — | health + token mint only | — | abort if health ≠ 200 or mint fails (setup, not load) |
| 5 | 5 | 15 | ~1s between a worker's turns | health sample; abort check |
| settle | — | 0 | 65s idle | limiter window resets |
| 10 | 10 | 18 (capped under 20/min/IP) | ~1s | health sample; abort check |

Total chat turns: 33. Expected wall time ≈ 3–5 minutes including
settle. One run only; a 429 abort means wait 65s and rerun once —
never loop reruns against production.

Optional second pass (separate approval): same command with
`BURFLOW_LOAD_TENANT=burhan-s-organization-9ee3ad` and
`--question "What is the price of the cooling vest?"` for the
WagBreeze tenant. The homepage pass is the gate; WagBreeze is
confirmation, not a substitute.

## What to measure (script prints all of it)

Per stage: status counts, failures, error rate, p50/p95/max latency,
502 / 429 / 503 `CHAT_BUSY` / fallback-200 / empty-200 counts.
Health before/after every stage from `/api/health` +
`/api/health/detailed`: commit (deploy detection), uptime (restart
detection), RSS MB (OOM climb; heap cap 320MB, instance 512MB),
event-loop lag p95/max (sync-bridge freeze signal), database state,
async pool occupancy (waiting > 0 sustained = pool starvation).

Also watch during the run: Render logs for `clientError` warnings,
`Readiness check failed`, unhandled rejections, orchestrator
restarts.

## Attributing a 502 (Vercel vs Render vs origin)

The harness logs attribution headers + body snippet for every
non-grounded turn. Read them as:

| Evidence | Layer | Meaning |
|---|---|---|
| `x-vercel-id` present, HTML body, no origin JSON `code` | Vercel edge / rewrite upstream | Vercel could not get a usable response from Render origin (reset/timeout on the pooled connection) |
| `server: cloudflare` or Render error page body, no `x-vercel-id` correlation in origin log | Render edge | Instance not accepting / restarting / port not bound |
| JSON body with `code` (e.g. `CHAT_BUSY`, rate-limit error) | Origin Express | Request reached the app; not a proxy 502 at all — read the code |
| Status 0 (fetch error) in harness | Client-side | DNS/TLS/reset before any HTTP response; check timestamps vs Render log |

Correlate by timestamp: a proxy 502 has **no matching chat request
in the Render log**; an origin error does. Record the attribution
line verbatim in the run report — never just "502 again".

## Abort criteria (script enforces)

Stop immediately, do not proceed to the next stage, if any of:

- Any HTTP 502 (the exact failure class being retested)
- Any HTTP 429 (limiter window — run invalid, wait 65s, rerun once)
- Any 503 `CHAT_BUSY` at stage ≤10 (cap is 20 — external load or
  slot leak; run invalid)
- Any fallback/empty 200 (visitor got the unavailable bubble)
- Error rate > 5% or p95 latency > 20s
- Uptime reset (restart) or commit change (deploy) mid-run
- RSS > 450MB, or event-loop lag p95 > 1000ms
- 401/403 from chat (tenant/token/origin setup wrong — not a load result)

## Pass bar

Stage 5 and stage 10 both complete: zero 502, zero 429, zero
CHAT_BUSY, zero fallback/empty, zero restarts, error rate ≤ 5%,
p95 ≤ 20s, RSS and lag inside bounds, health green after, commit
unchanged throughout. Anything else is a FAIL or INVALID with the
abort reason recorded — never "mostly passed". A pass proves the
keep-alive fix on the visitor path at 10 concurrent; it does not
prove higher concurrency, cold-wake behaviour, or checkout.

## Approval ask (exact)

> Burhan, load retest ready hai: homepage tenant par wahi pricing
> question, stage 5 (15 turns) phir 65s settle ke baad stage 10
> (18 turns, 10 concurrent), total 33 turns, ~3-5 minute. Abort
> criteria script mein enforced hain (koi 502 / 429 / busy /
> fallback / restart / RSS 450MB+ / lag 1s+ = foran stop, agla stage
> nahi chalega). Production (bur-flow.vercel.app) par chalaoon?
> Approval mile to usi waqt chala kar health samples, status counts
> aur agar 502 aaya to uske proxy headers report karunga. Checkout /
> customer outreach is mein shamil nahi.

## Local verification (no production traffic)

```sh
node engine/scripts/load-test-staged.mjs --dry-run
node engine/scripts/load-test-staged.mjs --base https://bur-flow.vercel.app
# ^ must REFUSE without approval flags
BURFLOW_LOAD_APPROVED=1 BURFLOW_LOAD_TENANT=burflow-1e3aad \
  node engine/scripts/load-test-staged.mjs \
    --base https://bur-flow.vercel.app --stages 5,10 \
    --expect-commit <shipped-SHA> --i-have-approval --dry-run
# ^ prod plan only, no requests; plan line must show expectCommit
```
