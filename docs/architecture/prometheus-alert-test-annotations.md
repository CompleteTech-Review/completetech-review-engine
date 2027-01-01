# Promtool alert test annotation expectation comparison

`comparePrometheusAlertTestAnnotations` compares caller-normalized promtool
alert test expectations between a `before` and `after` snapshot to report
expected annotation checks lost on retained expected alerts.

## Supported subset

- Matches expectations strictly by `(suite, group, evalTime, alert)` and the
  exact expected label key/value set, independent of map insertion order or
  input array order.
- Reports `removed_expected_annotation` diagnostics containing the identity
  fields, sorted label key names, removed annotation key name, and the
  `beforeLocation` (`file`, `line`, `column`).
- Ignores added annotation keys and changes to expected annotation text when the
  key remains present.
- Ignores expectations whose `evalTime`, `suite`, `group`, `alert`, or exact
  label set did not stay identical between `before` and `after` (for example,
  moved evaluation times or removed expectations).
- Excludes annotation body text and label values from all diagnostics.
- Uses null-prototype maps so own `__proto__` label and annotation keys are
  handled safely.
- Treats either side having `status: 'unavailable'` as an incomplete input,
  returning `status: 'unavailable'`, `reason: 'incomplete_input'`,
  `diagnostics: []`, and `truncated: false` without reporting missing
  expectations as removed annotations.
- Bounds inputs to 20,000 expectations per side, 100 labels per expectation,
  100 annotations per expectation, and 1,024 characters per text field. Paths
  must be relative and traversal-free. Duplicate exact expectation identities
  within the same side are rejected.
- Sorts diagnostics deterministically and bounds output to 20,000 diagnostics
  with `truncated: true` when exceeded.
- Keeps `evidenceCeiling` at `static_tool`.

## Limitations

- This internal helper does not parse YAML/promtool test files, invoke
  `promtool`, or validate caller provenance.
- It detects removed annotation _assertions_ in normalized test expectations;
  it does not prove that a Prometheus alert rule lost an annotation, nor does
  it confirm that tests executed or passed.
- Changes that alter `evalTime` or any label key/value are treated as distinct
  expectations rather than retained alerts.
- It is not wired into shared package exports or runtime execution paths.
