# Browser feature build target gap

`@ctr/evidence` includes an internal `assessBrowserFeatureBuildTargetGap` helper
for comparing before and after multi-bundle browser build snapshots. Given
caller-normalized browser versions, explicit delivery routes per bundle, required
feature sets and caller-supplied support tables, it delegates per-feature checks to
`checkBrowserSupport` and flags targets that previously received a compatible
bundle and now receive one lacking a required feature.

Changes are attributed using stable bundle identities to any combination of:

- `routing`: the target's selected bundle or matched route outcome changed.
- `requirements`: the after bundle's required feature set changed relative to the
  same bundle identity before the change.
- `support-data`: a feature required by the after bundle changed support status,
  reason or flags between the before and after tables on that target.

## Route resolution and deterministic diagnostics

Version inventories are deduplicated by exact `(browser, version)` string tuples
and sorted lexicographically without locale rules, so reordered or duplicated
version lists produce identical diagnostics. Overlapping routes referencing
distinct bundles select a winner only when every candidate supplies a finite
`priority` with a strict unique maximum; otherwise the route is reported as
`ambiguous` and the target is marked `inconclusive`.

## Bounds and limits

Inputs follow `browser-support-check` limits: at most 1,000 versions, bundles,
routes, table entries and total required features per snapshot, and 10,000
requirement/target evaluations. Identifiers are bounded symbolic strings, and
source coordinates must satisfy the validator's relative-path rules. Malformed
inputs, duplicate bundle ids, sparse arrays and unknown route bundle ids throw a
generic error.

Incomplete snapshots, added or removed targets, unrouted targets, ambiguous
routes, missing tables or revisions, missing support rows and conflicting table
entries produce `inconclusive` results and set `comparisonComplete` and
`absenceClaimAllowed` to `false`. Partial and flag-gated support stay separate
from definite unsupported regressions.

This helper uses supplied data only: it does not fetch caniuse tables, run
Browserslist, establish table origin or freshness, change package exports or
alter live execution. Provenance reports `static_tool` as the Tier 0 evidence
ceiling and does not claim that browser tests, drills or CI checks ran. Runtime
owners remain responsible for pinned tool versions, trusted extraction, source
binding, sandbox integration and live evaluation.
