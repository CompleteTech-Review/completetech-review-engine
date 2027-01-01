# Prometheus alert test expected label comparison

`packages/evidence/src/prometheus-alert-test-labels.ts` provides an internal
SignalWatch comparator between static Prometheus alert rule label declarations
and caller-decoded `promtool` expected label sets (`exp_labels`). It reuses
`PrometheusAlertInventory`, `PrometheusAlertRule`, `PrometheusAlertLabel`, and
`PrometheusAlertSourceLocation` from `prometheus-alert-labels.ts`.

This helper is not exported from `@ctr/evidence` and leaves live execution and
evidence policy unchanged.

## Supported subset

- Caller supplies complete `before` and `after` rule inventories plus a
  caller-decoded `tests` inventory of `alert_rule_test` expectations, each with
  `testFile`, `caseIndex`, `evalTime`, `alertname`, `ruleFiles`,
  `expAlertIndex`, `location`, `complete`, and `expLabels`.
- Rules are keyed by `(file, group, alert)`. A test expectation matches only
  when its `alertname` resolves to a single retained `(file, group, alert)`
  identity within the test's `ruleFiles` scope across both `before` and `after`.
- When a literal label declared on the retained `after` rule changed (or was
  newly added) relative to `before` and an explicit `expLabels` entry for the
  same label disagrees with the `after` literal, the comparator emits an
  `expected-label-contradiction` observation with `evidenceLevel: 'static_tool'`.
- Multiple evaluation times (`evalTime`) are evaluated independently.
- Observations are value-safe: raw label values and template text are never
  included. Output is sorted deterministically and capped at 1,000 observations
  (`truncated: true` marks overflow).

## Input bounds

- At most 2,000 rules and 20,000 rule labels per rule inventory.
- At most 2,000 test expectations, 20,000 expected labels, and 100 `ruleFiles`
  per expectation.
- String lengths are bounded (1,024 characters for names and label values; 512
  characters for relative file paths without `..`; 64 characters for `evalTime`;
  128 characters for label identifiers).
- Duplicate rule labels and duplicate `(testFile, caseIndex, evalTime,
expAlertIndex)` expectation identities are rejected.

## Uncertainty and limits

- Incomplete `before`, `after`, or `tests` inventories emit
  `incomplete-inventory` and return `status: 'inconclusive'` with no
  contradiction observations.
- Incomplete individual rules or test expectations emit `incomplete-extraction`.
- Duplicate `(file, group, alert)` rule identities emit `conflicting-rules`.
- Repeated alert names that match more than one rule inside `ruleFiles` emit
  `ambiguous-alert-name` instead of guessing a rule.
- Labels flagged `dynamic: true` or values containing Go template delimiters
  (`{{` or `}}`) on `before`, `after`, or `expected` emit `dynamic-label`.
- Labels present in `expLabels` that are not declared on the retained `after`
  rule (including removed rule labels) are ignored because they may be
  inherited from input series.
- Unchanged literal mismatches and non-retained (added or removed) alerts are
  not reported.
- Evidence is strictly capped at `static_tool`. This comparator does not parse
  YAML, interpret or run PromQL, invoke `promtool`, or report that tests failed
  or passed.
