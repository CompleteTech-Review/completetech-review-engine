# TestPilot hunk exclusive suite attribution

`buildTestpilotHunkExclusiveSuites` is an internal, offline projection built on top of `buildTestpilotLineMap` and the hunk identity contract from `testpilot-hunk-attribution`. It classifies covered changed lines inside each caller-identified diff hunk into lines supported exclusively by one test suite versus lines shared across multiple suites, even when several tests inside the same suite cover the line.

## Inputs and validation

Callers supply:

- `binding`: repository and lowercase 40- or 64-character head commit SHA.
- `changedFiles`: files containing identified head-side hunks. Hunk IDs must be unique within each file (and may repeat in different files). Hunks in one file may be adjacent but must not overlap.
- `reports`: independently attributed per-test coverage reports bound to the same repository and head. Mismatches throw `TestpilotBindingMismatchError`.
- `assignments`: an explicit, complete list of `{ testId, suiteId }` entries mapping every supplied report `testId` to a suite ID. Missing, duplicate, or conflicting assignments throw `NormalizationError('invalid_input')`.

All mutable inputs (changed files, hunks, reports, and assignments) are snapshotted once via own properties before delegation to `buildTestpilotLineMap`.

## Behavior

- Output is sorted by file path, hunk start, and suite ID.
- Adjacent hunk boundaries are preserved even when the underlying line map joins covered intervals across them.
- Each covered interval within a hunk maps its `testIds` to distinct sorted `suiteIds`:
  - Exactly one suite produces an `exclusiveRanges` entry attributed to that `suiteId`. Adjacent segments exclusive to the same suite within the same hunk are coalesced.
  - Two or more suites produce a `sharedRanges` entry listing all sorted `suiteIds`. Adjacent segments with the exact same suite set within the same hunk are coalesced.
- Overlapping test coverage is counted once per line. For every hunk, `exclusiveLines + sharedLines === coveredLines` and `coveredLines + unobservedLines === changedLines`.
- Summary totals are reconciled against the underlying line map totals.

## Input bounds

- `HUNK_EXCLUSIVE_SUITES_MAX_ASSOCIATIONS`: 100,000 maximum assignments and maximum emitted hunk-range-to-suite associations. Exceeding this throws `NormalizationError('size_limit')`.
- Delegates report count (64), byte (16 MiB), changed-line/report work (1,000,000), file/report (100,000), and line-map association (100,000) limits to `buildTestpilotLineMap`.
- Test, suite, and hunk IDs must match `/^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u`.

## Evidence limitations and scope

All outputs preserve `evidenceLevel: 'model_inferred'` and `executionClaimed: false`. This helper is contextual coverage analysis only: it never executes tests, reports pass/fail outcomes, authenticates caller-supplied identities or suite assignments, or verifies that the supplied report set represents every test in the repository (§6A).

The module is internal to `@ctr/evidence` and is not exported from `packages/evidence/src/index.ts` or wired into the TestPilot runtime. Trusted report collection, live GitHub head verification, sandboxed Tier 0 execution, and owner-approved evaluation floors remain open work (issue #432).
