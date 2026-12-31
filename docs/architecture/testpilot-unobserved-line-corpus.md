# TestPilot unobserved-line golden matrix

`packages/evidence/test/testpilot-unobserved-line-corpus.test.ts` is an offline
golden matrix that verifies `buildTestpilotLineMap` distinguishes explicitly
uncovered, uninstrumented and unreported changed lines across both supported
coverage formats (`lcov` and `cobertura-xml`).

## Fixture matrix

The suite feeds synthetic per-test report bytes serialized from a single
ground-truth hit table through `buildTestpilotLineMap` with fixed repository and
head bindings:

- `src/mixed.ts` uses three adjacent disjoint changed ranges (`1..3`, `4..6`,
  `7..10`) to confirm range merging, instrumentation gaps between recorded lines,
  explicit zero-hit lines, and mixed observations where one test covers a line
  that another test records as zero-hit or omits.
- `src/omitted.ts` is absent from `test-alpha` (`reported: false`), partially
  covered with a zero-hit line and gap in `test-beta` (Cobertura), and reported
  with only zero-hit lines and a gap in `test-gamma` (LCOV).
- `src/empty-record.ts` is present in `test-alpha` with zero `DA` records
  (`reported: true`, all changed lines `notInstrumented`) and omitted from the
  other two tests (`reported: false`).
- `src/unreported-all.ts` is absent from every report (`reported: false` for all
  three tests).

## Independent oracle and controls

A small line-by-line oracle expands every compressed range from
`buildTestpilotLineMap` and checks:

- maximal, sorted, non-overlapping `covered` ranges with sorted `testIds` and no
  unchanged lines;
- per-test `reported` presence, with empty `uncovered` and `notInstrumented`
  arrays whenever `reported` is `false`;
- exact line-by-line partitioning for every reported file (`covered`, `uncovered`
  and `notInstrumented` are pairwise disjoint and their union equals all changed
  lines);
- identical output across all six permutations of the three reports.

Two negative/boundary controls are included:

- A report bound to a different valid head SHA throws
  `TestpilotBindingMismatchError`, while a malformed head fails as
  `invalid_input` rather than a binding mismatch.
- An empty report list returns `coveredLines: 0` with empty `covered` and
  `reports` arrays on every changed file rather than fabricating per-test
  zero-coverage records.

## Scope and limits

- Production code, coverage policy, scoring thresholds and CI execution are
  unchanged.
- All report bytes and provenance fields are synthetic and exercised strictly
  offline; no tests run, no live GitHub check runs are fetched, and no report
  authentication, Git-object verification or head freshness check occurs here.
- This matrix verifies classification, compression and attribution parity for
  `buildTestpilotLineMap` on the modeled cases; it does not establish production
  source trust, report completeness, or finding reproduction.
- Full TestPilot Tier 0 sandbox execution, evaluation-floor measurement in
  `completetech-review-evals`, and runtime wiring remain open outside this
  corpus test.
