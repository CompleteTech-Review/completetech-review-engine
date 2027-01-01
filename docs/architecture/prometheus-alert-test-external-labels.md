# Prometheus alert test external labels

`comparePrometheusAlertTestExternalLabels` is an internal offline helper in
`@ctr/evidence` (`packages/evidence/src/prometheus-alert-test-external-labels.ts`)
that compares caller-normalized Prometheus alert rule inventories and `promtool`
unit test group inventories across `before` and `after` snapshots. It detects
retained alert test expectations that newly lack an external label key required
by a rule annotation template. It is not exported from the package entrypoint.

## Input contract

Each snapshot supplies two caller-normalized inventories:

- `rules`: `{ complete, rules }`, where each rule carries stable relative `file`,
  `group`, `alert`, a rule-level `complete` flag, and `annotations`. Each
  annotation carries `key`, an annotation-level `complete` flag, explicit
  `externalLabelKeys` (referenced via `$externalLabels.<key>`), and optional
  `seriesLabelKeys` (referenced via `$labels.<key>`).
- `testGroups`: `{ complete, testGroups }`, where each test group carries stable
  relative `file`, `group`, a group-level `complete` flag, optional `ruleFiles`,
  `externalLabelKeys` declared in the group's `external_labels` mapping,
  optional `seriesLabelKeys` from `input_series`, and `expectations`. Each
  expectation carries stable `id`, target `alert`, optional `ruleFile` and
  `ruleGroup`, and optional `seriesLabelKeys`.

External label keys and series label keys are modeled and validated strictly
separately. A key present only in test group or expectation `seriesLabelKeys`
never satisfies a required external label key, and a key referenced only in an
annotation's `seriesLabelKeys` is not treated as an external label requirement.

The contract accepts label keys only (`[A-Za-z_][A-Za-z0-9_]{0,127}`) and
rejects unexpected keys so raw templates and label values cannot be supplied or
leaked into diagnostics.

## Matching and diagnostics

- Retained expectations are matched across `before` and `after` by
  `(testFile, testGroup, id)`. Added and removed expectations are ignored.
- Each retained expectation is joined to its rule in `before` and `after` by
  `alert`, narrowed by `testGroup.ruleFiles` (when provided) and by expectation
  `ruleFile` and `ruleGroup` (when provided).
- When both sides resolve cleanly to complete rules and annotations, any
  required `externalLabel` missing from `after` test group `externalLabelKeys`
  that was not already missing for that `(testCase, rule, annotation, externalLabel)`
  in `before` emits `missing-external-label` with `rule`, `annotation`,
  `externalLabel`, and `testCase` identity. This covers both test groups
  dropping a supplied external label key and rule templates adding a new
  external label requirement.
- Duplicate `(file, group, alert)` rule identities emit `duplicate-rule`.
  Underspecified expectations matching multiple distinct rules emit
  `ambiguous-rule-reference`. Unresolved rule joins emit
  `missing-rule-reference`. Incomplete inventory, test group, rule, or
  annotation parsing emits `incomplete-parsing`. Any of these marks the result
  `inconclusive` and suppresses speculative gap claims for the affected scope.

## Bounds, provenance, and evidence ceiling

- Bounds per snapshot: at most `2,000` rules, `20,000` annotations, `2,000` test
  groups, `20,000` expectations, `256` keys per label-key list, `100,000` total
  label keys, `500` `ruleFiles` per test group, and `20,000` diagnostics. Paths
  must be repository-relative (`<= 512` chars, no `..`, leading `/`, drive
  prefixes, backslashes, or control characters).
- Diagnostics are deduplicated and sorted deterministically using code-unit
  order so output is invariant to input ordering.
- `evidenceCeiling` is always `static_tool`. When the caller supplies optional
  `provenance` passing `assertProvenance` from `sarif.ts`, the result preserves
  static attribution (`source: 'static_tool'`, `evidenceLevel: 'static_tool'`,
  `tier`, and `tool: { name, version }`) without exceeding `static_tool` even
  for higher provenance tiers. Omitting `provenance` omits `evidenceLevel` and
  tool attribution; invalid provenance throws `NormalizationError('invalid_provenance')`.

## Limitations

- This helper does not parse YAML, evaluate Go templates, inspect or expose
  label values, evaluate PromQL, or execute `promtool` in a sandbox. Callers
  must normalize explicit `$externalLabels.<key>` references and mark arbitrary
  or dynamic templates (`index`, computed keys, helpers) as `complete: false`.
- Expectations renamed or moved to a different `(testFile, testGroup, id)` are
  treated as removed and added rather than retained.
- Pre-existing gaps present in both `before` and `after` are intentionally not
  re-flagged.
- Provenance verification, sandbox execution, shared package exports, and
  specialist manifest/runtime wiring remain outside this module.
