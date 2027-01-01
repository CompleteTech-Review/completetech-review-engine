# Browser target fallback chain loss

`assessBrowserTargetFallbackChainLoss` compares caller-supplied ordered lists of
feature alternatives (`chains`) across `before` and `after` snapshots for every
retained exact `(browser, version)` browser target. It reuses
`checkBrowserCompoundFeatureSupport` and the normalized support table conventions
from `browser-support-check` to detect when a newly selected fallback lacks
support for declared required companion or implementation features even though a
later alternative in the chain remains usable.

## Input contract

The helper accepts `{ before, after }`, where each snapshot supplies:

- `chains`: up to 1,000 uniquely identified chains (`id` + ordered
  `alternatives`). Alternatives within a chain have unique `id` values and are
  evaluated strictly in caller-supplied array order from index `0`.
- Each alternative separates:
  - `selectionTests`: normalized `FeatureUsage[]` representing the feature checks
    that guard entry to that alternative.
  - `unconditional` (optional boolean): must only be `true` when `selectionTests`
    is empty, representing an explicit unconditional (`else`) branch. When
    omitted or `false`, empty `selectionTests` produces an `unknown` selection
    result rather than vacuous selection.
  - `implementationRequirements`: normalized `FeatureUsage[]` representing every
    primary implementation API and required companion feature that must be
    supported on the same target once the alternative is selected.
- `targets`: up to 1,000 exact `(browser, version)` tuples. Retained targets are
  the exact case-sensitive intersection of `before.targets` and `after.targets`;
  browser versions are opaque strings and are never numerically coerced. Dropped
  and newly added targets are validated but excluded from retained comparisons.
- `table` (optional): one pinned compatibility table (`revision` + up to 1,000
  entries) following `browser-support-check` rules.
- `expectedTableRevision` (optional): revision pin; a mismatch marks all
  evaluations in that snapshot `unresolved` with reason
  `table-revision-mismatch`.

Each snapshot is bounded to at most 1,000 chains, 1,000 total alternatives,
1,000 targets, 1,000 table entries, 1,000 usages per selection or implementation
list, and 10,000 total requirement-target evaluations. Sparse arrays, duplicate
IDs, contradictory `unconditional: true` with non-empty `selectionTests`,
invalid identifiers, invalid source coordinates, and malformed tables throw
`invalid normalized input`. Extra caller fields are stripped.

## Evaluation semantics

For each retained target and each alternative in order:

1. **Selection** is evaluated as a compound conjunction of `selectionTests`
   (unless `unconditional: true`, which is unconditionally `selected`):
   - all tests `supported` -> `selected`
   - any test `unsupported` -> `not-selected` (execution skips to the next
     alternative)
   - partial support, support flags, missing/unknown/conflicting rows, missing
     table/revision, or non-unconditional empty `selectionTests` -> `unknown`
2. **Implementation** is evaluated as a compound conjunction of
   `implementationRequirements` on that same target (`supported`, `incompatible`,
   or `unknown`). An alternative is `usable` only when its selection is
   `selected` and its implementation is `supported`.
3. Scanning in order from index `0` stops at the first alternative whose
   selection is not `not-selected`:
   - `unknown` selection -> chain is `unresolved` (`unknown-selection`),
     recording `unknownSelectionAlternative`.
   - `selected` + `supported` implementation -> `usable`.
   - `selected` + `unknown` implementation -> `unresolved`
     (`unresolved-implementation`).
   - `selected` + `incompatible` implementation -> `shadowed-incompatible` when
     at least one later alternative in the list is `usable`, `unresolved`
     (`unresolved-later-alternative`) when no later alternative is proven usable
     but at least one later alternative is unresolved, or
     `incompatible-no-usable-fallback` otherwise.
   - All alternatives `not-selected` -> `exhausted`.

Feature identities (including nested dotted or colon-delimited names such as
`api.ClipboardItem` vs `api.ClipboardItem.supports`) are compared by exact
case-sensitive string equality; parent feature support never implies nested
feature support.

Comparing `before` and `after` partitions retained `(chainId, target)` results:

- `losses`: `after` is `shadowed-incompatible` and `before` was `usable`,
  `exhausted`, or selected a non-equivalent broken alternative. Each finding
  exposes `shadowingSelector` (alternative ID, index, unconditional flag, and
  normalized `selectionTests`), `missingCompanionRequirements` (all blocking
  prerequisites with source coordinates, status, reason, flags, and
  `tableRevision`), `laterUsableAlternatives`, and `firstUsableAfter`.
- `unchangedShadowed`: `after` is `shadowed-incompatible` and `before` already
  selected an equivalent broken alternative (matching `unconditional` flag and
  canonical sorted sets of selection and implementation feature names).
- `usable`: `after` is `usable` (`unchanged-usable`, `equivalent-usable`,
  `switched-usable`, `recovered-usable`, or `usable-after-unresolved`).
- `unusableWithoutFallback`: `after` is `exhausted` or
  `incompatible-no-usable-fallback`.
- `unresolved`: `after` is unresolved, `before` has no matching `chain.id`
  (`unmatched-before-chain`), or `before` is unresolved while `after` is
  `shadowed-incompatible` (`unresolved-before`).

## Limitations and scope

This module is internal to `@ctr/evidence`; shared package exports, specialist
manifests, and sandbox wiring are unchanged. Provenance is capped at
`static_tool` and carries the validator, compound-check, and support-check
versions along with both table revisions and revision-match flags.

The helper does not inspect source code, infer execution order or feature
detection guards, resolve Browserslist queries, fetch compatibility databases,
authenticate table provenance, or execute browsers. All tests use pinned
synthetic support inventories. Live Tier 0 sandbox integration, real support
datasets, and PlatformScout manifest/UI acceptance remain outside this module.
