# Organization overview snapshot panels

<!-- ctr-key: CTR-E18-F02-T02 -->

Selecting either fictional tenant on `/dashboard-preview` shows the same example
reporting period in USD. `ExampleOverviewPanels` supplies local data to
`OverviewPanels`. The [tenant dashboard](dashboard-routing.md#organization-overview-panels)
continues to render `UnavailableOverviewPanels` with no example values.

## Display contract

`projectOverview` copies only the three spend amounts, provider labels and health
states, and model pins and availability. Callers supply display-safe labels.
Provider diagnostics, event details and model or tool spend attribution stay out
of the display data.

- The preview calls [`computeSpendSnapshot`](spend-telemetry.md) on fictional ledger
  rows. Committed includes requested costs even after settlement or release.
  Reserved counts only still-open reserves. Actual sums recorded usage events.
  These amounts overlap and should never be added together.
- Whole cents display with two decimal places. Sub-cent amounts retain all six
  decimal places. An empty ledger produces three zero amounts. A missing snapshot
  (`null`) shows a message without amounts.
- Each provider has its own health observation. Each [model pin](workflow-model-availability.md)
  identifies a provider, model and revision. Availability applies only to that
  pin. A healthy provider can lack a revision and a degraded provider can still
  serve one. A known pin with `available: false` shows “Unavailable”.
- A null health or availability observation shows “Not observed”. Empty lists
  indicate that no observations were supplied for that panel. Neither panel
  infers results from the other.

## Offline limits

The preview makes no provider or dashboard requests and changes no billing,
limits or routing decisions. The owner must approve which live fields may be
disclosed. A production integration still needs authorized tenant-scoped
sources, reporting periods, freshness and failure handling. The example gives
no evidence of live availability or access. Reverting this web change restores
the fixed example without any data migration.

Run the focused rendering checks after building the web dependencies.

```sh
pnpm --filter @ctr/web exec vitest run test/overview-panels.test.tsx --maxWorkers=1
```
