# Radon threshold crossing inventory

`buildRadonThresholdCrossingInventory` is a bounded internal helper in
`packages/evidence` that explains changes in the number of functions exceeding a
caller-supplied Radon cyclomatic complexity threshold between two snapshots.

## Inputs and threshold convention

Each snapshot follows the `radon-complexity-evidence` file-report shape
(`measured` with observations or `parsing_error` with an error message), plus an
authenticated pinned `radonVersion` and an explicit `reviewedFiles` list with a
strict one-to-one mapping to `reports`. Every observation carries a caller-supplied
trusted matching function identity (`id`) alongside its validated name, coordinates,
and nonnegative integer score.

- Scores strictly greater than `threshold` exceed the threshold; scores equal to
  `threshold` do not.
- Radon rank bands are kept outside this calculation.
- Both snapshots must use the same pinned `radonVersion`; incompatible tool pins
  are rejected.
- Observation identities must be unique within each snapshot, allowing repeated
  method names to stay distinct and functions moving across files to pair by `id`.

## Output and reconciliation

The helper partitions threshold changes deterministically (sorted by path or `id`)
with full source coordinates and caps evidence at `static_tool`:

- `crossedUp`: matched functions moving from `<= threshold` to `> threshold`
- `crossedDown`: matched functions moving from `> threshold` to `<= threshold`
- `addedAboveThreshold`: unmatched `after` functions with `complexity > threshold`
  whose file was not a `parsing_error` in `before`
- `removedAboveThreshold`: unmatched `before` functions with `complexity > threshold`
  whose file was not a `parsing_error` in `after`
- `unresolved`: above-threshold unmatched functions whose path failed to parse on
  the opposite side

Counts reconcile explicitly to both inventories:

- `beforeAboveThreshold === retainedAboveThreshold + crossedDown + removedAboveThreshold + unresolvedBeforeOnlyAboveThreshold`
- `afterAboveThreshold === retainedAboveThreshold + crossedUp + addedAboveThreshold + unresolvedAfterOnlyAboveThreshold`
- `netChange === afterAboveThreshold - beforeAboveThreshold`

When either snapshot contains any `parsing_error` file, `status` is `'partial'`
and unmeasured files are listed separately under `unmeasuredFiles` so parse
failures cannot look like improvement.

## Bounds and limits

- File and observation limits match `radon-complexity-evidence` (`5000` files and
  `100_000` observations per snapshot; score and threshold in `[0, 1_000_000]`).
- This helper does not parse source, run Radon, authenticate version claims, derive
  function identities, wire sandbox execution, change package exports, or modify UI.
- If a file fails to parse on one side while a function moves into or out of that
  file from another measured file, that cross-file move cannot be observed until
  both files parse; consumers must treat `status: 'partial'` as incomplete.
- No live Radon execution or integration test runs in this offline environment.
