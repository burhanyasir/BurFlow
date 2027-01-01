# KB snapshot fixtures (Phase 1 slice C, spec §6)

Prod-shaped fixture tenants for eval/shadow measurement — duplicate
records, fragment titles, description-only prices, conflicting
ladders, stale sale wording. Clean synthetic KBs are how the phrase
era kept passing locally and failing live; these are not clean.

| Fixture | Vertical | Hard shapes |
|---|---|---|
| `fixture-homepage` | saas | conflicting plan ladders (Free $0/Starter $29/Pro $49/Advanced $99 vs stale Growth $79/Pro $149/Enterprise $299), bare-$ prices, fragment title, marketing duplicate |
| `fixture-commerce` | pet (store) | marketing duplicate, description-only bandana 2-pack price, stale Christmas wording beside Summer Sale, variant-less duplicate at a conflicting price beside sized variants, fragment title |
| `fixture-demo-fashion` | ecommerce | marketing duplicate, variant-less conflict beside sized variants, range headline, bare-$, stale sale |
| `fixture-demo-electronics` | ecommerce | description-only bundle price, range headline, bare-$, fragment title |
| `fixture-demo-furniture` | home | range headline, marketing duplicate, bare-$ |
| `fixture-demo-dentist` | clinic | fragment title, bare-$ |
| `fixture-demo-consultant` | services | fragment title, bare-$ |
| `fixture-demo-restaurant` | restaurant | range headline, fragment title, bare-$ |

Each snapshot is stamped (`sourceDeployCommit`, `exportedAt`,
record counts, `contentHash`) and carries the tenant's stored
`CapabilityConfig` (canonical config, core-types
`capability-config.ts`; a TS test pins the stamped JSON against
`capabilityConfigForVertical` so it cannot drift).

## How they were made / how to refresh

Source dumps live in `../snapshots-src/` (prod-shaped, with planted
secrets/PII/non-allowlisted tables to prove stripping). Regenerate:

```bash
for f in eval/fixtures/snapshots-src/*.json; do
  id=$(basename "$f" .json)
  node eval/snapshot/exporter.mjs --in "$f" --fixture-id "$id" \
    --commit ea64325d --exported-at 2027-01-01 \
    --out "eval/fixtures/snapshots/$id.json"
done
```

The exporter (`eval/snapshot/exporter.mjs`) is read-only and
allowlist-only: tables `knowledge_bases`, `kb_documents`,
`kb_chunks`, `tenant_catalogue` + tenant profile fields; everything
else is dropped and reported by name. No secrets, credentials,
payment data, lead/owner PII, or live slugs/domains can leave —
ids/hosts are replaced with fixture ids/hosts (domain shape kept),
emails/phones/token shapes scrubbed from free text. Product
titles/prices are public catalogue facts and stay verbatim.

A real refresh runs the exporter against a snapshot/backup dump,
never live prod in the request path; the diff is reviewed and eval
expectations updated in the same change. Demo-tenant facts here are
fixture facts, not live-tenant claims. No fixture may be used to
tune a phrase patch (freeze §1.1) — extraction, binding, capability
and templates only.

## Gate

```bash
node --test "eval/tests/*.test.mjs"   # snapshot validity + coverage + gate
node eval/runner.mjs --local ./eval/fixtures/responder.mjs --category capability
# 20/20, critical fails 0, exit 0. PARTIAL = FAIL; any critical
# failure exits 2 (try --mock: the gate blocks).
```
