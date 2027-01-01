# TestPilot minimum loss pairs projection

`buildTestpilotMinimumLossPairs` is a pure, offline internal projection built on
top of `buildTestpilotUniqueLineCoverage`. It identifies changed lines that
would lose all observed hits if two specific tests disappeared together.

## Reuse of inventory and binding checks

The helper delegates input validation, snapshotting, binding checks, and
complete-inventory enforcement to `buildTestpilotUniqueLineCoverage`:

- `binding` must have a valid `repository` and lowercase 40- or 64-character
  `head` (mismatches throw `TestpilotBindingMismatchError`).
- `inventory.complete` must be explicitly `true` (otherwise
  `TestpilotIncompleteInventoryError('incomplete')` is thrown and exclusivity is
  withheld).
- `inventory.testIds` must exactly match the supplied report IDs (missing or
  unlisted reports throw `TestpilotIncompleteInventoryError('mismatch')`).

## Grouping and distinctions

For each changed file (sorted by path), every changed line belongs to exactly
one bucket:

- `singleTestRanges`: covered by exactly one test in the complete inventory.
  Single-test exposure is also reported separately under `singleTestExposure`
  and `summary.singleTestLines`.
- `pairOnlyRanges`: shared by **exactly two** distinct contributors in the
  complete inventory. Each range preserves its exact file `path`, `start`, and
  `end` boundaries and its canonical sorted `[testA, testB]` pair.
- Lines with three or more contributors are never counted in any pair or in
  `singleTestExposure`; they are accounted for in
  `threeOrMoreContributorLineCount` (per file) and
  `summary.threeOrMoreContributorLines`.
- `noHitRanges`: lines with no observed hits in any report, preserving the
  underlying classification and per-test attribution.

`byPair` groups observed two-contributor ranges by canonical test pair
`[testA, testB]` (lexicographically ordered), sorted by `(testA, testB)`, with
files sorted by `path` and line boundaries preserved. Absent pairs are never
enumerated; work and output size are bounded by the actually observed
two-contributor ranges.

## Summary conservation invariants

- `singleTestLines + pairOnlyLines + threeOrMoreContributorLines === coveredLines`
- `coveredLines + noHitLines === changedLines`
- `observedPairCount === byPair.length`

## Attribution and non-claims

All returned objects are frozen and carry:

- `evidenceLevel: 'model_inferred'`
- `executionClaimed: false`
- `suiteSelectionClaimed: false`
- `exclusivityClaimed: true` (only when inventory completeness passes)

This projection never executes tests, selects a test suite, or claims pass/fail
outcomes or reproduction (§6A).

## Input limits

- At most `64` inventory tests / reports (`MINIMUM_LOSS_PAIRS_MAX_TESTS`).
- At most `100,000` emitted pair-only ranges (`MINIMUM_LOSS_PAIRS_MAX_RANGES`).
- At most `2,016` observed distinct pairs (`MINIMUM_LOSS_PAIRS_MAX_OBSERVED_PAIRS`,
  equal to `64 * 63 / 2`, reached only if every pair is observed).
- Delegates byte (`16 MiB`), changed-line/report work (`1,000,000`), file/report
  (`100,000`), and association (`100,000`) limits to
  `buildTestpilotUniqueLineCoverage` / `buildTestpilotLineMap`.

## Scope and open items

This helper is intentionally internal and not exported from
`packages/evidence/src/index.ts` or wired into a live runtime. Complete
independent test inventory collection, live GitHub head verification,
sandboxed Tier 0 execution, evidence policy integration, and owner-approved
production evaluation floors remain open (issues #377 and #432).
