# Prometheus alert test series gaps

`comparePrometheusAlertTestSeriesGaps` checks whether normalized Prometheus alert
test fixtures still supply a required input sample at a declared evaluation
instant after edits to the fixture timeline.

## Scope

This helper performs **static fixture coverage** only. It does not parse YAML
rule or test files, evaluate PromQL expressions, infer PromQL lookback or
staleness-window behaviour, or execute `promtool`. Every report sets
`evidenceCeiling: 'static_tool'` and `promtoolExecuted: false`.

Analysis is restricted to caller-identified direct series dependencies where
`exactDirectDependency` is `true`. Requirements with
`exactDirectDependency: false` are returned as `unsupported_expression` with
`not_evaluated` slots so the caller cannot mistake an unsupported expression
for retained coverage.

## Matching and timeline semantics

- Series are matched by `(testId, metric, canonicalLabels)` where label keys
  are sorted lexicographically and serialized deterministically, so reordered
  labels represent the same identity.
- Multiple series matching the same identity in either snapshot produce
  `ambiguous_identity` rather than silently selecting one.
- Timelines are stored as compact run-length encoded runs (`value`, `missing`,
  or `stale` with a positive safe-integer `count`). Lookups use `BigInt` slot
  arithmetic and prefix sums, so large repeated sample runs are never expanded
  into per-slot arrays.
- A finite numeric `value` of `0` (with `-0` normalized to `0`) is reported as
  `present`. It is distinct from:
  - explicit missing slots (`kind: 'missing'` -> `explicit_missing`),
  - explicit stale markers (`kind: 'stale'` -> `stale_marker`),
  - shortened series where the evaluation instant falls after the final
    boundary slot (`after_end` -> `shortened_series`),
  - evaluation instants before `startMs` (`before_start` ->
    `before_series_start`),
  - sample interval edits that shift the instant off the grid (`misaligned` ->
    `interval_misaligned`), and
  - removed series in a complete inventory (`absent` -> `series_removed`).
- The final boundary slot (`startMs + (totalSlots - 1) * intervalMs`) is
  inclusive; `startMs + totalSlots * intervalMs` is `after_end`.
- When an inventory has `complete: false`, an absent series produces
  `inconclusive_partial_inventory` rather than claiming the series was removed.
  A uniquely matching series in a partial inventory is still evaluated.

## Bounds

Inputs are validated and bounded to 10,000 requirements, 10,000 series per
snapshot, 10,000 runs per series, 128 labels per series or requirement, and
1,024-character strings. Duplicate requirement IDs, non-finite sample values,
negative timestamps, and non-positive intervals or run counts throw. Results
are sorted deterministically by `(testId, metric, id)`.
