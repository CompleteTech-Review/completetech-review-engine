# TestPilot whole-hunk support

`buildTestpilotWholeHunkSupport` is an internal, offline projection over `buildTestpilotLineMap` that distinguishes tests covering an entire changed hunk from tests covering only part of it.

## Contract

Its caller supplies a repository and head `LineMapBinding`, changed files with identified head-side hunks (`TestpilotHunkFile[]`), and independently attributed per-test coverage reports (`TestCoverageReport[]`).

Validation matches `buildTestpilotHunkAttribution`:

- `changedFiles` and each file's `hunks` must be dense arrays.
- Hunk IDs must match `^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$` and be unique within each file; the same ID may appear in different files.
- Hunk ranges must be positive safe integers with `end >= start` and must not overlap within a file (adjacent hunks are allowed).
- Paths, file uniqueness, report bindings, attribution, provenance fields, report bytes and work limits are validated once by `buildTestpilotLineMap`. A report bound to another repository or head throws `TestpilotBindingMismatchError`.

## Projection semantics

For each file (sorted by path) and hunk (sorted by start, end, ID), the helper intersects the mapper's sorted, disjoint covered spans directly with the hunk boundaries without expanding ranges into individual lines. Because each span is disjoint and carries deduplicated `testIds`, every changed line is counted once per test.

For every hunk it returns:

- `changedLines`: total changed lines in the hunk (`end - start + 1`).
- `coveredLines`: union of changed lines covered by any test, reconciled with `buildTestpilotLineMap` (and matching `buildTestpilotHunkAttribution`).
- `completeTestIds`: sorted test IDs whose covered count equals `changedLines`.
- `partialTestIds`: sorted test IDs covering at least one but fewer than `changedLines` lines.
- `tests`: sorted `{ testId, coveredLines, complete }` records for every test touching the hunk.

Associations between emitted hunks and test IDs are capped at 100,000; exceeding the cap throws `NormalizationError('size_limit')`. Uninstrumented gaps inside a hunk prevent any test from reaching `complete: true` because its covered count stays below `changedLines`.

## Non-goals

This is contextual coverage only. It makes no inference about test success or failure, performs no automatic suite selection, does not run tests and does not call GitHub. It is internal to `@ctr/evidence` and is not exported from the package entrypoint.
