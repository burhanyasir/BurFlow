# Verified facts asserted by seed cases (2027-01-01)

Only facts below may be asserted. Anything else = `status:"draft"` until verified here.

## WagBreeze (tenant `burhan-s-organization-9ee3ad`)
Source: repo test fixtures on tip 6e274d4f — `basket-buyintent-dec31.test.ts`,
`compound-1253-wordqty-bandana-splash-basket-2027-01-01.test.ts`, dominant fixture values.

| Product | Price | Link |
|---|---|---|
| Dog Cooling Vest single | A$59.95 | https://wagbreeze.store/products/dog-cooling-vest |
| Dog Cooling Vest 2-Pack | A$99.95 | (same page) |
| XL Pet Cooling Mat | A$64.95 | — |
| Dog Car Hammock | A$79.95 | — |
| Cat Window Hammock | A$44.95 | https://wagbreeze.store/products/cat-window-hammock |
| Cooling Bandana 2-Pack | A$24.95 | — |
| Dog Paw Cleaner | A$24.95 | — |
| Pet Hair Roller | A$24.95 | — |
| Dog Splash Sprinkler Pad | A$49.95 | — |
| Vest+Bandana Bundle | A$74.90 | bundle-preference undecided → draft case |

Policy of record: free shipping Australia-wide (worldwide decided, NOT live — never
assert worldwide), dispatch 1–3 business days, wrong-size exchange 30 days,
faulty/damaged refund or replacement with photo proof. No ABN held — honest decline.
January wording: "Summer Sale", no public deadline/countdown, Christmas wording stale.

UNVERIFIED — do not assert: water fountain price (From A$79.95 vs A$94.95 conflict),
mat/car-hammock/bandana/splash product URLs, demo-tenant slugs (dentist etc.).
Paw cleaner / hair roller A$24.95: live cheapest tie, hunts 18:53 + 19:53
2027-01-02 (bandana duplicate listing seen live, deduplicate). Sizing chart
unpublished — no size from weight alone; ask chest measurement (cm).

## BurFlow homepage (tenant `burflow-1e3aad`)
Plans (Burhan-confirmed): Free $0 / Starter $29 / Pro $49 / Advanced $99 per month.
Invented ladder Growth $79 / Pro $149 / Enterprise $299 seen live = mustNotContain.

Visitor behaviour (Burhan's main product; source `BURFLOW_PRODUCT_KNOWLEDGE`
in advanced-sales.ts, appended for the homepage tenant):
"Analytics dashboard: … time on page, entry pages, exit pages and top
journeys. Visitor behaviour is aggregate only, with no per-visitor records
or replay." and "Visitor signals in the dashboard include visitor counts,
page journeys, dwell time, add-to-cart actions and purchases (bought), in
aggregate only." The aggregate-only qualifier is part of the fact — an
answer naming the signals without it is a PARTIAL = FAIL.

Languages (2027-01-02): canonical "26 languages + Roman Urdu" — widget
`i18n.ts` LOCALES has 26 locales (no Hindi); the chat language selector
adds Roman Urdu (`ur-latn`) = 27 options. Never claim Hindi.
Multi-business (2027-01-02): landing TrustSection "Multi-tenant
workspaces: Manage multiple workspaces with role-based access for your
team" — one account, one workspace per business, per-business-type
behaviour. No business-count cap / per-account price listed — never invent.
Feature records for both are fixture-only until entered live (canary gate).

## Demo consultant (fixture `fixture-demo-consultant`)
Source: eval/fixtures/snapshots/fixture-demo-consultant.json — catalogue
Initial Consultation USD 150; chunk also mentions strategy session from
$300 (no catalogue row, so typed listing asserts the catalogue service
only). Live demo slug + full live service list UNVERIFIED — live twin
stays draft until entered here.
