# Prometheus alert label retarget comparison

`@ctr/evidence` includes an internal offline helper
(`packages/evidence/src/prometheus-alert-label-retarget.ts`) that compares
caller-normalized Prometheus alert rule snapshots to detect retained alert
labels that switch the source label they copy. It is not exported from the
package entrypoint.

## Matching and supported syntax

Rules are matched across `before` and `after` inventories by stable
`(file, group, alert)` identity, following `prometheus-alert-labels.ts`. Only
alerts present in both snapshots and destination labels present on both sides
are compared.

Only a full simple `$labels.name` expansion with optional whitespace inside the
delimiters (`{{ $labels.name }}`) is supported for dynamic labels. Whitespace
differences inside those delimiters are ignored. When both sides of a retained
label use supported simple expansions referencing different source label names,
the helper reports `retargeted-alert-label` with the destination label name,
`beforeSource`, `afterSource`, and source locations.

Template bodies and literal label values are never emitted in diagnostics.

## Uncertainty, bounds and provenance

- Mixed literal templates, pipelines, trim markers, leading or trailing
  whitespace around the delimiters, and other non-simple dynamic expressions
  produce `unsupported-label-template` and mark the result `inconclusive`.
- Duplicate `(file, group, alert)` identities produce `conflicting-rules` and
  mark the result `inconclusive`.
- Incomplete inventories or incomplete rules produce `incomplete-extraction` and
  mark the result `inconclusive`.
- Added or removed alerts, added or removed labels, literal-to-literal edits,
  and literal-to-simple or simple-to-literal edits do not produce retarget
  diagnostics.
- Input counts and string lengths are bounded (`2,000` rules, `20,000` total
  labels, `1,024` character names/values, `512` character relative file paths
  without `..`). Duplicate label names within a rule and non-positive or
  non-integer source locations are rejected.
- Diagnostics are sorted deterministically by rule identity, label name, code,
  side, and source label names.
- `evidenceLevel: 'static_tool'` is assigned only when the caller supplies
  `provenance` that passes `assertProvenance` from `sarif.ts`. Invalid
  provenance throws `NormalizationError('invalid_provenance')`.

## Limits

This helper compares caller-normalized declarations only. It does not parse
YAML, infer Alertmanager routing, evaluate PromQL, run `promtool`, or prove that
a tool ran; provenance verification remains the caller's responsibility.
