# Prometheus alert label test collisions

`@ctr/evidence` includes an internal offline helper
(`packages/evidence/src/prometheus-alert-label-test-collisions.ts`) that detects
passing firing `promtool` test expectations whose projected series identities
collapse when a normalized alert rule changes its explicit label assignments.
It is not exported from the package entrypoint.

## Comparison semantics

For each `passed` + `firing` test case entry, the helper matches the case's
`(file?, group?, alert)` against both the `before` and `after`
`PrometheusAlertInventory` snapshots from `prometheus-alert-labels.ts`.

For every expected series in the case, rule label assignments from `before` and
`after` are projected independently onto the original expected series labels:

- Static literals override the series label with the literal value.
- Simple `{{ $labels.name }}` templates resolve against the original series
  labels before any rule overrides are applied.
- Canonical label identities sort label names lexicographically so equivalent
  label orders compare equal.

Each `(caseId, evalTime, file, group, alert)` scope is evaluated in isolation.
Within a scope, series sharing the same projected `after` identity form a
collision group. A group is reported only when it contains at least two series
whose projected `before` identities were not all equal, so existing collisions
are ignored while two-series collapses, three-way collapses, and additions to an
existing collision are reported with the exact `caseId`, `evalTime`, rule
identity, sorted `seriesIds`, and the sorted `changedLabels` that discriminated
the group before the change.

## Uncertainty, bounds and provenance

- Non-simple dynamic templates, literals or series values containing `{{` or
  `}}`, and simple `$labels.name` references missing from a series produce
  `unresolved-template` and mark the result `inconclusive` without emitting
  template bodies or label values.
- Omitted `file` or `group` fields that match multiple rules, or duplicate
  `(file, group, alert)` entries in either inventory, produce
  `ambiguous-rule-match` and mark the result `inconclusive`.
- Incomplete inventories, incomplete rules, and series with `complete: false`
  produce `incomplete-label-set` and mark the result `inconclusive`.
- `no_alert` and `failed` expectations are skipped.
- Input counts and string lengths are bounded (`2,000` rules, `20,000` total
  rule labels, `20,000` test cases, `20,000` total series, `64` labels per
  series, `1,000` reported collisions with `truncated`, `1,024` character text,
  `512` character relative file paths without `..`, no control characters).
- Results and diagnostics are sorted deterministically and deduplicated.
- `evidenceLevel: 'static_tool'` is set only when the caller supplies
  `provenance` that passes `assertProvenance` from `sarif.ts`. Invalid
  provenance throws `NormalizationError('invalid_provenance')`.

## Limits

This helper compares caller-normalized declarations and expected series labels
only. It does not parse YAML, evaluate PromQL, run `promtool`, assert alert
delivery, or wire sandbox execution; provenance verification remains the
caller's responsibility.
