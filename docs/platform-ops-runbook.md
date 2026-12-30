# Platform Ops Runbook (2026-12-30)

Operator-only steps. No secret values belong in this file, in git, or in chat.

## Resend sending domain (problem 30 — Burhan/domain step)
Code readiness is in place: `RESEND_API_KEY` preferred (legacy
`SENDGRID_API_KEY` alias), placeholder/malformed key and
non-deliverable sender are logged loudly at boot and reported in
`/api/health/detailed`; verification enforcement refuses to enable
until mail is customer-deliverable.
Remaining operator steps:
1. In Resend, add the sending domain and publish the SPF + DKIM DNS
   records it shows; wait for "Verified".
2. Set `EMAIL_FROM` on the Render service to an address on that
   domain (e.g. `BurFlow <hello@<domain>>`). `EMAIL_FROM` is
   `sync: false` in render.yaml so a blueprint re-apply cannot reset it.
3. Send a real signup/reset/invite mail to an external inbox and
   confirm delivery (not just provider acceptance).
4. Only then flip `VALIDATE_ENV_STRICT=true` and enable email
   verification enforcement.

## Data-source encryption key (problem 31 — Burhan step)
`DATA_SOURCE_ENCRYPTION_KEY` (base64 32 bytes or 64-char hex) gates
tenant DB-connector connection strings; unset/invalid fails closed
(connectors refuse, boot + health report it). Do NOT generate or set
the production key from an agent session.
1. Generate once, offline, by the operator; store the only copies in
   the password manager + one offline backup. Losing it orphans every
   stored connection string.
2. Set it on the Render service; verify `dataSourceEncryption.status`
   in `/api/health/detailed`.
3. Rotation is NOT a plain env swap: stored ciphertexts are bound to
   the old key (per-tenant AAD). Rotate only with a re-encrypt pass
   (decrypt with old, encrypt with new) or by having each tenant
   re-enter their connection string. Never rotate during an incident
   without that pass planned.

## Secrets in git history (problem 33 — audit only, no purge done)
History contains committed database files (`agency.db`, `data/saas.db`,
test DBs) and `.env.example`. Any real credential that ever landed in
history or in a committed DB must be treated as exposed and rotated
at the provider, regardless of later removal. Rotation checklist
(names only): JWT_SECRET, WIDGET_SECRET, INTERNAL_SYNC_KEY,
DATABASE_URL/Neon password, LLM/OpenAI keys, RESEND_API_KEY,
WHOP_API_KEY + webhook secret, GOOGLE_CLIENT_SECRET, Shopify/Whop
tokens if ever committed, DATA_SOURCE_ENCRYPTION_KEY (see above —
rotation needs re-encrypt). History purge/force-push is a separate
explicit Burhan decision; rotation comes first either way.

## Widget legacy allowlist (problem 37)
`WIDGET_LEGACY_ALLOWLIST_MODE=log` (default): legacy tenants without
`allowedDomains` keep working; each tenant+host logs once/hour.
Watch those logs, get every live tenant an allowlist, then set
`=deny` on Render. New tenants already fail closed
(`allowlistRequired`). Chat/token rate limits bound abuse meanwhile.

## Demo daily cap (problem 29)
Quota-exempt demo tenants have a separate per-tenant daily POST cap
(`DEMO_DAILY_CHAT_CAP`, default 2000, 0 disables). In-memory: a
restart resets the day count. Coded `DEMO_DAILY_CAP_REACHED` 429.

## Cold wake (problem 27 — paid decision is Burhan's)
Code mitigations in place: first-turn-after-boot latency in
`checks.chat`, stage split in `checks.chatStages`, widget retry
ladder with idempotency, keep-alive 65s > proxy idle. A paid
always-on instance is a money decision; code cannot remove wake
latency on a sleeping instance.

## TRUST_PROXY (problem 28)
Production path is browser -> Vercel rewrite -> Render edge -> Node =
2 hops; render.yaml pins `TRUST_PROXY=2`. Changing render.yaml does
not change the live service — set it on Render itself and verify
`ops.trustProxyTwoHops: true` in `/api/health/detailed`. Live value
is unproven from this repo alone.
