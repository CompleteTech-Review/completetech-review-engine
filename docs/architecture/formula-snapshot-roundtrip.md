# Formula snapshot to replay round trip (v1)

This note documents the offline Vitest suite in
[`packages/core/test/formula-snapshot-roundtrip.test.ts`](../../packages/core/test/formula-snapshot-roundtrip.test.ts),
which connects `calculateSnapshotReviewUnitsV1` to
`readCompletedReviewUnitCalculationV1` through JSON-serialized retained
calculations.

## Fixture and assertions

The suite uses synthetic diff-file fixtures and an independent `BigInt` oracle
computing `(sum(additions) + sum(deletions)) * presetDepthFactor` for formula
version `1`. It leaves production code, pricing, admission, and formula
versioning unchanged.

It verifies:

- **Bounded generated matrix:** 8 file-split patterns (empty, all-zero,
  additions-only, deletions-only, balanced single file, asymmetric 2-file split,
  mixed 3-file split, and 5-file split with zero-change files) crossed with 6
  positive depth factors (`1, 2, 3, 5, 7, 10`) — 48 cases. Every result matches
  the `BigInt` oracle before and after `JSON.parse(JSON.stringify(...))` replay,
  and both records are frozen and detached from the parsed object.
- **Safe-integer product boundaries:** For factors `1, 2, 3, 4, 5, 7, 9, 10, 16,
100`, the suite checks `floor(Number.MAX_SAFE_INTEGER / factor)` succeeds and
  round-trips, while adding `1` to the diff sum throws `RangeError` from
  `calculateSnapshotReviewUnitsV1` and a fabricated retained record is rejected
  by `readCompletedReviewUnitCalculationV1`.
- **Combined-file overflow:** Individually safe files whose combined additions,
  deletions, total sum, or factor-3 product exceed `Number.MAX_SAFE_INTEGER`
  each pass individually and throw `RangeError` when combined.
- **Repartition invariance:** Splitting the same total additions and deletions
  across 1, 2, or 4 files (including zero-change files and reordered entries)
  preserves counts and units across factors `1, 2, 4, 7`.
- **Caller-input isolation:** Mutating the caller's file list, changing the
  current depth factor, or mutating the decoded object after replay does not
  affect the retained JSON or the returned frozen calculation.
- **Single-field mutations:** Mutating one stored field at a time (`additions`,
  `deletions`, `presetDepthFactor`, `formulaVersion`, or `reviewUnits`) is
  rejected with `TypeError` for an invalid `formulaVersion` and `RangeError`
  for invalid or inconsistent counts, factors, or totals.

## Limits

- The suite is an offline unit test using synthetic JSON round trips; it does not
  exercise PostgreSQL storage, migrations, append-only triggers, or row-level
  security.
- The matrix is bounded and deterministic rather than exhaustive or fuzzed.
- Snapshot authenticity, preset-to-factor mapping approval, commercial pricing,
  `POST /review-runs/quote`, and admission-to-completion wiring remain outside
  the scope of this test.
- No production code was changed; task #464's live persistence and owner-approved
  preset mapping remain open.
