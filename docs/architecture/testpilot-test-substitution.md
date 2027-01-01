# TestPilot test substitution detection

`detectTestpilotTestSubstitution` is a package-private, pure, offline helper
built on top of `buildTestpilotLineMap`. It compares two caller-authorized
per-test coverage report sets across two heads of the same repository using
explicit one-to-one source line correspondences, and identifies changed lines
whose covering tests were entirely replaced while total covered lines stayed
constant.

## Inputs, bindings, and correspondences

- Both `before` and `after` sides carry a `LineMapBinding` (`repository` and
  lowercase 40- or 64-character `head`). Cross-repository comparisons and any
  report or inventory binding that disagrees with its side's binding throw
  `TestpilotBindingMismatchError`.
- Each side accepts an optional `SubstitutionInventory` (`binding`, `testIds`,
  `complete`). A side's inventory is treated as complete only when `complete` is
  `true` and its unique sorted `testIds` exactly match the supplied report IDs.
- Callers supply explicit one-to-one `SourceLineCorrespondence` ranges
  (`beforePath`, `beforeStart`, `beforeEnd`, `afterPath`, `afterStart`,
  `afterEnd`) with equal lengths. Duplicate or overlapping source or target
  lines, invalid repository-relative paths, and unequal lengths throw
  `NormalizationError('invalid_input')`. File moves are represented directly
  via distinct `beforePath` and `afterPath` values.
- All mutable inputs (bindings, inventories, report metadata, and
  correspondences) are snapshotted once from own properties before delegating
  to `buildTestpilotLineMap`.

## Classification and evidence level

Every mapped line is classified into one of five mutually exclusive buckets
and emitted as compact merged ranges with both `before` and `after` locations,
states (`covered`, `uncovered`, or `not_instrumented`), and sorted test IDs:

- `substituted`: covered on both sides with disjoint test ID sets and complete
  inventories on both sides.
- `retained`: covered on both sides with at least one identical test ID present
  on both sides (`retainedTestIds`). Retained coverage holds even when an
  inventory is incomplete.
- `uncovered`: not covered on both sides, with at least one side reporting
  explicit zero hits and neither side missing instrumentation.
- `not_instrumented`: not covered on both sides, with at least one side lacking
  instrumentation (or missing the file report entirely).
- `incomplete_inventory`: at least one side has an incomplete or mismatched
  inventory and the line cannot be proven `retained` (or is uncovered/not
  instrumented on an incomplete side). `beforeState` and `afterState` remain
  preserved separately.

Test IDs are compared by exact string equality. The helper never infers test
renames and never executes tests from analyzed repositories. All returned
objects are frozen and preserve `evidenceLevel: 'model_inferred'`,
`executionClaimed: false`, and `renameInferenceClaimed: false` (§6A).

## Bounds

- At most 10,000 correspondences (`TEST_SUBSTITUTION_MAX_CORRESPONDENCES`).
- At most 50,000 total expanded mapped lines
  (`TEST_SUBSTITUTION_MAX_EXPANDED_LINES`).
- At most 100,000 emitted compact ranges (`TEST_SUBSTITUTION_MAX_OUTPUT_RANGES`).
- Delegates per-side report count (64), byte (16 MiB), work (1,000,000),
  file/report (100,000), and association (100,000) limits to
  `buildTestpilotLineMap`.

## Synthetic corpus replay

The synthetic corpus at
`fixtures/evaluation/testpilot-test-substitution-v1.json` covers LCOV and
Cobertura reports, file moves, adjacent range merging, shuffled reports,
unchanged depth, uncovered vs. uninstrumented distinctions, incomplete
inventories, cross-repository mismatches, and duplicate correspondences.

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/testpilot-test-substitution.test.ts
```

Synthetic corpus precision and recall scores verify deterministic logic only
and are not production evaluation floors; owner-approved production floors in
`completetech-review-evals` remain open (issue #433).

## Scope and open items

This module stays package-private and is not exported from
`packages/evidence/src/index.ts`. Live GitHub head verification, complete
independent inventory collection, diff-derived correspondence generation,
sandboxed Tier 0 execution, and production evaluation floors remain open
(issues #377, #432, and #433).
