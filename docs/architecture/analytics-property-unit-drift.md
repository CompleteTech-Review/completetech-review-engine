# JourneyWise analytics property unit drift

`compareAnalyticsPropertyUnits` is an internal helper in `@ctr/evidence` that
detects an analytics schema change `analytics-event-delta` cannot express: a
retained numeric property keeps its name and declared type, but switches
explicit caller-normalized unit identities (for example `ms` to `s`, or
`percent` to `ratio`).

## Supported subset

- Compares two `AnalyticsPropertyUnitInventory` objects strictly at exact
  `(event, property)` identity.
- Recognizes these numeric type names (case-insensitive after whitespace
  normalization): `bigint`, `decimal`, `double`, `float`, `float32`, `float64`,
  `int`, `int32`, `int64`, `integer`, and `number`.
- Compares explicit `unit` strings with exact equality (`===`). The caller is
  responsible for normalizing unit identities (no aliasing, case folding, or
  conversion is performed).
- Reports distinct diagnostic codes:
  - `changed-property-unit`: retained numeric property kept its type and
    switched explicit unit, including `beforeSource` and `afterSource`.
  - `removed-event`: event present in `before` is absent in `after` (for
    example after a removal or event rename). No unit change is inferred across
    different event names.
  - `removed-property`: property present in `before` is absent in `after`,
    including `beforeSource`.
  - `unknown-unit`: retained numeric property kept its type, but one or both
    sides omit an explicit `unit`. Sets `status: 'inconclusive'` while keeping
    determinate diagnostics.
  - `inconclusive` (`reason: 'incomplete-inventory'`): either inventory has
    `complete: false`. Both sides are still validated for malformed, duplicate,
    or oversized inputs.
- Skips non-numeric properties and properties whose normalized type changed
  (`analytics-event-delta` covers type changes).

## Input bounds and privacy

- At most `1,000` events and `10,000` total properties per inventory.
- Duplicate event names within an inventory or duplicate property names within
  an event are rejected.
- Source locations require relative POSIX paths (max `512` characters, no
  leading `/`, no backslashes, no drive prefixes, no `.`/`..`/empty segments,
  no control characters) and integer line numbers in `1..1,000,000`.
- Only schema identities, explicit unit tokens, and source locations are copied
  into normalized state; event samples, payload values, and customer data are
  never retained or emitted.
- Inputs are never mutated, and diagnostics are sorted deterministically.

## Limits and evidence ceiling

- All results and diagnostics carry `evidenceLevel: 'model_inferred'`.
- Units are never guessed from property name suffixes (such as `_ms` or
  `_pct`), and payload values are never converted or inspected.
- Event renames cannot be distinguished from a removal plus an addition; the
  helper reports `removed-event` without pairing unrelated events.
- This helper is internal to `packages/evidence`; it does not change package
  exports, policy, or live execution.
- Completeness and extraction provenance belong to the caller.
- Full Tier 0 sandbox wiring and live CI integration for JourneyWise (#495)
  remain outside this offline helper.
