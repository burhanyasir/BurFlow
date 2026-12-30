# Rolling (weekly auto-extending) sales

A tenant opts in by publishing the extension on their own site.
BurFlow never invents a rolling sale: no published clause, no roll.

## What the owner publishes (announcement bar / sale page)

One sentence carrying the current period's end, the weekly
extension, and the timezone:

> Summer Sale current period ends 7 Jan 2027, extended week to
> week while it remains on — 11:59pm AEDT

Rules that keep it honest:

- The date is labelled the **current period's** end and the weekly
  extension is disclosed in the same sentence. Never publish a
  bare "ends <date>" that silently moves — that reads as a final
  deadline and is fake urgency.
- No countdown timer, no "hurry / last chance", no "prices go
  back up after …" beside a rolling sale.
- Prices do not change when a period rolls; only the period end
  moves, by exactly 7 calendar days in the sale's timezone
  (23:59 local is preserved across DST changes).

## Structured record the scanner stores

```text
Sale policy: Summer Sale current period ends 7 Jan 2027, extended week to week while it remains on — 11:59pm AEDT.
Sale starts at: <published start instant>        (only when published)
Sale ends at: 2027-01-07T23:59:00+11:00          (anchor = first period end)
Sale timezone: Australia/Sydney
Sale auto-extends: weekly
Sale auto-extends until: 2027-03-31T23:59:00+11:00   (optional hard cap)
```

- `Sale auto-extends: weekly` is the opt-in. `none` opts out and
  beats any human phrase left in stale copy.
- `Sale auto-extends until:` is the recommended hard cap / review
  date. Rolling never passes it; after it the sale answers as
  ended. Without a cap the roll continues while the published
  clause remains on the site (10-year safety valve in code).
- Removing the clause (or the whole banner) and rescanning ends
  the roll: the purge strips the stored structured line and the
  human clause even when the anchor date is unchanged.

## Answer-time behaviour

At answer time the anchor rolls forward in whole calendar weeks
to the period containing "now" (`effectiveSaleWindow` in
`engine/packages/saas-core/src/services/sale-auto-extend.ts`,
mirrored in conversation-orchestrator for `pickCurrentSaleEnd`).
Answers quote the current period's end **with** the disclosure,
e.g.:

> The Summer Sale is on now. The current sale period runs until
> 21 Jan 2027, 11:59pm AEDT, and the sale is extended week to
> week while it remains on, so that date is the end of the
> current period, not a final deadline. Sale prices are listed
> on the product pages.

Fixed sales (no opt-in) are unchanged: active / upcoming / ended
against their single published end.
