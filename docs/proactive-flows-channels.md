# Proactive flows + WhatsApp/Instagram channels (design)

Tidio-Flows-class proactive triggers for BurFlow, built consent-first.
Status: **rules engine + local dry-run channel stubs implemented and
tested; nothing is wired to a live surface or a real Meta account yet.**
No credentials, signup or spend are involved in this stage.

## What exists

| Piece | File |
|---|---|
| Rules engine (exit-intent / time-on-page / cart-abandon) | `engine/packages/saas-api/src/services/proactive-flows.ts` |
| WhatsApp / Instagram adapter interface + dry-run stubs | `engine/packages/saas-api/src/services/channel-adapters.ts` |
| Tests | `engine/packages/saas-api/src/__tests__/proactive-flows-channels.test.ts` |
| Visitor signal collection (already live) | `engine/packages/widget/src/behavior.ts` + `services/visitor-behavior.ts` |
| WhatsApp inbound/send (already live, env-configured) | `routes/whatsapp.ts`, saas-core `WhatsAppClient` |

## Rules engine

`evaluateProactiveFlows(rules, context)` is a pure decision function:
one prompt or a suppression with machine-readable reasons. Guards run
before rule matching, so no tenant configuration can override them:

- **Consent**: default `explicit` mode — behavior-based triggers fire
  only on an explicit `granted` state. `unknown`/`not_denied` suppress.
  An `opt_out` mode exists for opt-out jurisdictions; `denied`
  suppresses in both. Do Not Track and Global Privacy Control suppress
  in both modes and win over a site `granted` flag (same rule as
  `behavior.ts`).
- **Interruption caps**: engaged or dismissed visitors are never
  prompted; default max 1 prompt per tab session, 10-minute cooldown.
- **Triggers**: exit-intent (signal + ≥8s visible dwell), time-on-page
  (≥45s visible, 60s for SaaS pricing), cart-abandon (items > 0, cart
  idle ≥90s, not purchased). Cart-abandon outranks exit-intent.
- **Per-vertical packs**: `defaultProactiveRules(vertical)` covers all
  11 canonical verticals. Only ordering verticals (pet, beauty, home,
  ecommerce, restaurant) get a cart rule; booking verticals get
  appointment/reservation/viewing-appropriate options; generic stays
  neutral.
- **Leakage validation**: `validateProactiveRule` fail-closes a rule
  whose copy would leak another vertical's flow (shipping copy on a
  clinic, trial/demo copy on a store, menu copy off a restaurant…),
  whose incentive claim (discount, free shipping, …) is not
  tenant-verified, or which uses a placeholder other than
  `{businessName}`. Invalid rules are reported, never evaluated.

## Channel adapters (stubs)

`ChannelAdapter` is the seam a real Meta integration implements.
`DryRunChannelAdapter` (via `createLocalChannelAdapters()`) validates
exactly like the real thing, then queues to an in-memory outbox with
status `queued_dry_run` — never a fake "delivered", no network I/O,
no credentials. Enforced before any send:

- **Per-channel explicit opt-in** (flag + source + timestamp). Web /
  widget consent never authorises a WhatsApp or Instagram message.
- **Opt-out wins** over opt-in (STOP handling already exists in
  `booking-lifecycle.ts`).
- **24-hour window**: outside Meta's customer-service window, WhatsApp
  requires a pre-approved template name; Instagram proactive sends
  suppress outright.
- Recipient shape (E.164 for WhatsApp, app-scoped id for Instagram —
  usernames are not addressable), text caps (4096 / 1000), idempotency
  keys, and masked recipients (`***67`) in every result/outbox record.

## Wiring steps when a tenant connects (future, needs Burhan approval)

1. Per-tenant credentials in the existing secrets vault (WhatsApp
   phone-number id + token; Instagram professional account id + token
   via Meta app review). Never shared env across tenants.
2. Real adapters implementing `ChannelAdapter`, reusing the existing
   `WhatsAppClient` chunking and the `X-Hub-Signature-256` webhook
   verification in `routes/whatsapp.ts`; Instagram webhook gets the
   same signature check and tenant binding by account id.
3. Opt-in capture points (checkout checkbox, booking form, widget lead
   form) writing the consent record the adapters require; STOP /
   unsubscribe updates `optedOut` before any further send.
4. Widget evaluates `evaluateProactiveFlows` with the tenant's rules
   (served with widget config) instead of the current hardcoded
   hesitation/exit-intent prompt; shown/clicked/dismissed keep flowing
   through the existing visitor-behavior ingest for the dashboard.
5. Dashboard: per-tenant rule editor (trigger, thresholds, copy) with
   `validateProactiveRule` errors surfaced inline; channel connection
   state shown honestly (connected / dry-run / not connected).

Until then: engine and stubs are test-covered library code only. The
live widget behavior, dashboard and WhatsApp route are unchanged.
