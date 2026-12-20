# BurFlow staged load test runbook (stages 5 → 10)

Status: **prep only — do not run against production without Burhan's
explicit approval for that run.** No customer outreach, no ad spend,
no checkout/test purchase is part of this test.

## Why

2026-12-20 staged run aborted at stage 5: 2/15 HTTP 502 at ~1–2 truly
in-flight turns. Root cause: Node's default 5s `keepAliveTimeout`
closed idle pooled sockets that the Vercel/Render proxies still
reused; the reset surfaced as a proxy 502 that never reached Express.
Fixed by proxy-safe keep-alive (65s) + headers timeout (66s) in
`engine/packages/saas-api/src/http-server.ts` (commit 3796b98, in the
ship stack). Stage 10 was never run. This runbook is the retest.

## Harness

`engine/scripts/load-test-staged.mjs` — safety rails are in code:

- Default base is localhost. A non-localhost base requires BOTH
  `--i-have-approval` and `BURFLOW_LOAD_APPROVED=1`.
- `--dry-run` prints the plan, sends nothing.
- Refuses to start unless `/api/health` is 200 (warm-up first:
  Render cold-wake is 24–27s and must never be measured as load).
- Requires `BURFLOW_LOAD_TENANT` + `BURFLOW_LOAD_TOKEN` (widget public
  token for that tenant; mint it the same way the widget does — never
  commit it, never paste it in chat).

A stage = that many concurrent in-flight chat turns, `stage × 3`
turns total (stage 5 = 15, matching the 2026-12-20 run; stage 10 =
30), ~1s visitor-like pacing between a worker's turns, 30s settle
between stages. Question: a real grounded pricing question on the
WagBreeze tenant (same shape as the failed run).

## What to measure (script prints all of it)

Per stage: status counts, error rate, p50/p95/max latency, 502 count,
503 `CHAT_BUSY` count (honest over-cap answer — cap working, not a
failure; chat cap is 20 in-flight, so stage 10 should not hit it).

Health sampled before/after every stage from `/api/health` +
`/api/health/detailed`: commit (deploy detection), uptime (restart
detection), RSS MB (OOM climb; heap cap 320MB, instance 512MB),
event-loop lag p95/max (sync-bridge freeze signal), database state,
async pool occupancy (total/idle/waiting — waiting > 0 sustained =
pool starvation).

Also watch during the run: Render logs for `clientError` warnings,
`Readiness check failed`, unhandled rejections, orchestrator
restarts; Vercel/Render edge 502s that never reach the origin log
(correlate by timestamp + `X-Request-Id` absence).

## Abort criteria (script enforces between stages)

Stop immediately, do not proceed to the next stage, if any of:

- Any HTTP 502 (the exact failure class being retested)
- Error rate > 5% or p95 latency > 20s
- Uptime reset (restart) or commit change (deploy) mid-run
- RSS > 450MB, or event-loop lag p95 > 1000ms
- 401/403 from chat (token/tenant setup wrong — not a load result)

## Pass bar

Stage 5 and stage 10 both complete: zero 502, zero restarts, error
rate ≤ 5% (503 CHAT_BUSY excluded from failures but reported), p95
≤ 20s, RSS and lag inside bounds, health green after. Anything else
is a FAIL with the abort reason recorded — never "mostly passed".

## Approval ask (exact)

> Burhan, load retest ready hai: stage 5 (15 turns) phir stage 10
> (30 turns), WagBreeze tenant pricing question, ~5 minute total,
> abort criteria script mein enforced hain (koi 502 / restart / RSS
> 450MB+ / lag 1s+ = foran stop). Production par chalaoon? Approval
> mile to usi waqt chala kar health samples + status counts report
> karunga. Checkout/customer outreach is mein shamil nahi.

## Local verification (no production traffic)

```sh
node engine/scripts/load-test-staged.mjs --dry-run
node engine/scripts/load-test-staged.mjs --base https://bur-flow.vercel.app
# ^ must REFUSE without approval flags
```
