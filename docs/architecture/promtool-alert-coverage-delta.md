# Promtool alert coverage delta

`comparePromtoolAlertCoverageDelta` is an internal offline helper in
`@ctr/evidence` that compares two `joinPromtoolRuleTestEvidence` results across
revisions to detect changed alerts that lost positive (`passingFiring`) test
coverage even while their rule files remain `checked`.

## Explicit correspondence

Callers must supply an explicit one-to-one `correspondence` list pairing each
`prior` alert identity (`file`, `group`, `alert`) with its `current` identity.
Duplicate `prior` or `current` entries are rejected. The helper never matches
alerts implicitly by alert name or file path; undeclared alerts appear in
`unmatchedPrior` and `unmatchedCurrent`. This keeps groups sharing an alert name
distinct and allows moved files or renames only when explicitly declared.

## Classifications

Each declared pair preserves sorted prior and current test IDs (`passingFiring`,
`passingNoAlert`, `failed`, `labelMismatches`), rule-file check state, and
`moved` / `renamed` flags:

- `lost-to-negative-only`: prior had passing firing coverage, current rule file
  is checked, and current has only passing no-alert cases.
- `lost-to-failure`: prior had passing firing coverage, current rule file is
  checked, and current only has failed cases.
- `lost-to-label-mismatch`: prior had passing firing coverage, current rule file
  is checked, and current only has firing cases with mismatched expected labels.
- `lost-to-untested`: prior had passing firing coverage, current rule file is
  checked, and current has no attributable test cases.
- `unchecked-rule-file`: current rule file is not `checked` (`missing-output`,
  `conflict`, `not-run`, or `not-in-inventory`). `lostPositiveCoverage` is
  `false` because coverage loss while the rule file stayed checked is not shown.
- `unavailable`: either join result is `unavailable` or `revision-mismatch`,
  either alert row is missing from its snapshot, or either alert row has
  `testStatus: 'unavailable'`. `lostPositiveCoverage` is `false`.
- `positive-retained`: both revisions have passing firing coverage, including
  when passing test IDs were renamed (`positiveTestIdsChanged: true`).
- `positive-gained`: prior lacked passing firing coverage and current has it.
- `no-positive-before-or-after`: neither revision has passing firing coverage
  and the current rule file is checked.

`lostPositiveCoverage` is `true` only for the four `lost-to-*` classifications.
An unavailable run or revision mismatch is never counted as a demonstrated
coverage loss.

## Bounds

- `validatorVersion` must match `PROMTOOL_RULE_TEST_JOIN_VERSION` (`1.0.0`).
- `evidenceCeiling` must be `'static_tool'` on both inputs and is always
  `'static_tool'` on the output.
- Revisions must be 40- or 64-character lowercase hexadecimal SHAs.
- At most `10,000` correspondence entries, `10,000` alerts per snapshot,
  `10,000` rule files per snapshot, `20,000` test case IDs per snapshot, and
  `1,024` characters per text/path field.
- Paths must be relative without leading `/`, Windows drive prefixes, empty
  segments, `.` or `..`.

## Evidence limits

This helper is not exported from `@ctr/evidence`'s package entrypoint. It is a
pure composition over caller-normalized `joinPromtoolRuleTestEvidence` values.
It does not run Prometheus or promtool, parse rule or test YAML, connect to live
Prometheus instances, authenticate revisions, or prove that observations or
declared correspondences are genuine. Trusted callers remain responsible for
execution, normalization, provenance, revision binding, and correspondence
declaration.
