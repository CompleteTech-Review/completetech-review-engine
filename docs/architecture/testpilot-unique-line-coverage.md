# TestPilot unique line coverage projection

`buildTestpilotUniqueLineCoverage` is a pure, offline projection built on top of
`buildTestpilotLineMap`. It identifies which changed lines would lose all observed
coverage if one particular test disappeared, partitions covered ranges into
exclusive and shared intervals, and keeps lines with no reported hits separate
while distinguishing explicit zero-hit records, uninstrumented lines, absent file
reports, and empty report sets.

## Inventory and binding requirements

Exclusivity cannot be inferred from an arbitrary subset of reports. Callers must
supply an independent `UniqueLineInventory` that:

- shares the exact `repository` and lowercase 40- or 64-character `head` binding
  of the request (mismatches throw `TestpilotBindingMismatchError`);
- explicitly sets `complete: true` (otherwise
  `TestpilotIncompleteInventoryError('incomplete')` is thrown);
- lists unique valid test IDs (at most 64, matching `buildTestpilotLineMap`) that
  exactly match the supplied report IDs (missing or unlisted reports throw
  `TestpilotIncompleteInventoryError('mismatch')`).

All mutable inputs (bindings, inventory IDs, report entries, changed files) are
snapshotted once against own properties before delegation to
`buildTestpilotLineMap`.

## Distinctions and evidence level

For each changed file (sorted by path), every changed line belongs to exactly
one bucket:

- `exclusiveRanges`: covered by exactly one test in the complete inventory.
- `sharedRanges`: covered by two or more tests in the complete inventory.
- `noHitRanges`: no reported hits in any report, classified as `no_reports`,
  `explicit_zero_hits`, `uninstrumented`, `file_absent`, or `mixed`, while
  retaining per-test `uncoveredBy`, `notInstrumentedBy`, and
  `absentReportTestIds` arrays.

The `byTest` projection aggregates each test's exclusive file ranges, exclusive
line count, shared line count, reported file count, and absent file list.

All returned objects preserve `evidenceLevel: 'model_inferred'` and
`executionClaimed: false`. This projection never runs tests and does not imply
test execution, pass/fail outcomes, or reproduction (§6A).

## Bounds

- At most 64 inventory tests / reports (`UNIQUE_LINE_COVERAGE_MAX_TESTS`).
- At most 100,000 emitted projection ranges (`UNIQUE_LINE_COVERAGE_MAX_RANGES`).
- Delegates byte (16 MiB), changed-line/report work (1,000,000), file/report
  (100,000), and association (100,000) limits to `buildTestpilotLineMap`.

## Synthetic corpus replay

The synthetic corpus at
`fixtures/evaluation/testpilot-unique-line-coverage-v1/corpus.json` exercises
overlapping reports, a split interval, a second test covering a formerly
exclusive range, an unreported file versus an uninstrumented line, a head
mismatch, a shared clean control, and a clean no-reports control.

Replay command:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/testpilot-unique-line-coverage.test.ts
```

Fixture precision and recall scores (1.0 / 1.0 on the synthetic corpus) verify
the deterministic projection logic only. They are **not** production evaluation
floors; production floors require real PR corpora and owner approval in
`completetech-review-evals`.

## Scope and open items

This standalone module is not wired into `packages/evidence/src/index.ts`, the
TestPilot tool pack, or a live runtime. Complete independent test inventory
collection, live GitHub head verification, sandboxed Tier 0 execution, evidence
policy integration, and owner-approved production evaluation floors remain open
(issues #432 and #433).
