# Prometheus recording-rule label join comparison

`packages/evidence/src/prometheus-recording-label-join.ts` is an internal offline
helper that detects alerts still naming an existing recording rule whose exact
equality matchers newly rule out every complete candidate producer.

## Scope and inputs

The helper consumes caller-normalized base and head inventories containing:

- Recording rule observations with stable `(group, rule)` references, the
  recorded `metric` name, explicit constant output `labels`, a
  `labelsComplete` flag, and `{ file, line }` source locations.
- Alert rule observations with stable `(group, rule)` references, an optional
  single recorded `metric` name (`null` for unrelated or unsupported
  expressions), `matchers` (with `=` carrying an exact string value and
  `!=`, `=~`, `!~` carrying only the label name), a `selectorComplete` flag,
  and `{ file, line }` source locations.

Base and head alerts are matched by stable `(group, rule)` references. A
finding is emitted only when:

- The base evaluation had at least one surviving candidate producer.
- Every head candidate producer is marked `labelsComplete: true` and the head
  alert is marked `selectorComplete: true`.
- Every head candidate producer declares at least one explicit constant output
  label that contradicts an exact equality matcher on the head alert.

Missing label names on a producer, incomplete producers or alerts, regex and
inequality matchers, removed or unrelated metrics, and pre-existing base
contradictions do not produce findings.

## Evidence ceiling and privacy

- `evidenceLevel: 'static_tool'` is attached only when valid trusted execution
  provenance is supplied via `provenance` (validated with `assertProvenance`).
- Output preserves only the alert identity, metric name, conflicting label keys,
  and source locations. Label values, matcher values, regex patterns, and
  sample data are never returned.
- The helper does not parse or evaluate arbitrary PromQL, execute `promtool`, or
  claim that a live alert failed.

## Verification

Covered by `packages/evidence/test/prometheus-recording-label-join.test.ts`:
single and multiple producers, one surviving producer, changed selectors,
pre-existing contradictions, missing label information, incomplete candidate
producers, regex and inequality matchers, incomplete inventories, unrelated and
removed metrics, provenance validation, deterministic ordering, and invalid
input rejection.
