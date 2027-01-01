# TestPilot hunk check selection

`packages/evidence/src/testpilot-hunk-check-selection.ts` provides the internal `buildTestpilotHunkCheckSelection` helper. It joins `buildTestpilotHunkAttribution` to caller-verified test-to-check links and a scoped check inventory bound to the same repository and head SHA, and uses `buildTestpilotLineMap` to compute exact line ranges still lacking a passing linked witness.

## Semantics

- **Partial hits never clear a hunk.** A hunk is `passing` only when every changed line in the hunk is covered by at least one linked test whose check run is `completed` with conclusion `success`. Otherwise, a hunk with some passing lines is `partial_passing` and reports `unpassedLineRanges` as the minimal merged complement within the hunk bounds.
- **Non-passing classifications remain distinct.** When no line in a hunk has a passing witness, the hunk is classified as `uncovered` (no covering tests), `unknown` (at least one linked test has an `unknown` outcome such as `neutral`, `skipped`, `stale`, `null`, or is missing from an incomplete inventory), `failing_only`, `pending_only`, or `unlinked_only`.
- **Incomplete inventories preserve unknown outcomes.** When `checkInventory.complete` is `false`, a link whose check run is absent from `runs` is marked `linkStatus: 'missing_from_inventory'` with `outcome: 'unknown'` rather than `unlinked`.
- **Duplicate and conflicting assignments.** Identical duplicate links and identical duplicate check runs are deduplicated. Conflicting links for the same `testId` are marked `conflicted` and cannot serve as passing witnesses. Conflicting check runs for the same `(id, appId)` throw `NormalizationError('invalid_input')`.
- **Binding and input isolation.** Mismatched repositories or stale heads across reports, links, or inventory throw `TestpilotBindingMismatchError`. Files, hunks, reports, and byte buffers are snapshotted before attribution and line mapping so input reordering yields identical output and backing mutations cannot desynchronize the two passes.
- **Unobserved files.** Tests that did not report a changed file are surfaced in `unobservedTestIds` per file without clearing lines.
- **Contextual only.** Output carries `evidenceLevel: 'model_inferred'`, `contextual: true`, `executesTests: false`, and `infersReproduction: false`. This helper does not execute tests, infer reproduction, or call GitHub.

## Verification

`packages/evidence/test/testpilot-hunk-check-selection.test.ts` exercises all status distinctions, partial passing hits, overlapping partial reports, shared checks, `appId` scoping, unobserved files, incomplete inventories, duplicate and conflicting assignments, reordered inputs, stale heads, and malformed inputs.
