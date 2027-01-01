# JourneyWise analytics event version overlap

`compareAnalyticsEventVersionOverlap` evaluates caller-normalized analytics
emission sites against explicitly active versions of an analytics event contract
during a schema transition. It reuses `checkAnalyticsEventEmissions` separately
for each pinned contract version inside its scope and never assumes how long an
older consumer remains supported.

## Scoped active contracts

Each active contract specifies a `version`, an `AnalyticsEventInventory`, and an
optional `scope` (defaulting to `'default'`). Event names are isolated per
scope so colliding event names across scopes (such as `web` and `mobile`) are
validated only against their own active contracts and emissions.

The caller must supply `currentVersion` and a contract for `currentVersion` in
every declared scope. Missing current versions, empty contract lists, duplicate
`(scope, version)` entries, oversized contract sets, and emissions targeting an
unknown scope are rejected with an error.

## Overlap detection and grouping

For each scope, the helper runs `checkAnalyticsEventEmissions` once for the
current contract and once for each still-required previous version. Any site
that produces a diagnostic against the current contract is excluded from overlap
reporting because it does not satisfy the current contract. Remaining diagnostics
against previous versions are grouped deterministically by `(scope, version,
path)` into:

- `missingRequiredProperties`: required fields missing from emissions that
  satisfy the current contract
- `typeConflicts`: property type mismatches against a previous version
- `undeclaredEvents`: events absent from a previous version
- `inconclusive`: dynamic-property or incomplete-schema uncertainty at that site

Safe additive optional fields produce no overlap violations.

## Uncertainty and evidence ceiling

If any active contract is incomplete or an emission uses dynamic properties for
a required field, the overall result status is `inconclusive` while any
determinate overlap violations remain available. Extra properties on emission
inputs are not forwarded or retained.

All results and grouped entries remain capped at `model_inferred`. The helper is
internal and offline: it does not send analytics, enforce deprecation timelines,
or prove runtime delivery.
