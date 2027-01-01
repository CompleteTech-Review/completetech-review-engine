# Retained restore point spacing (RecoveryGuard)

`compareBackupRestorePointSpacing` compares two normalized inventories against
one set of caller-supplied requirements. For example, a dataset with points at
10, 20, 30, 40 and 50 ms meets a 10 ms limit over that window. Removing the
point at 30 leaves the oldest and newest timestamps unchanged. The report
identifies the 20–40 ms interval, its 20 ms duration and the point IDs at 20
and 40.

## Inputs and provenance

The caller must authenticate and bind the `before` and `after` inventories,
including their completeness, identities and eligibility decisions, to the
respective reviewed snapshots. Supply the protected datasets, windows and
limits independently. As in [backup schedule review](backup-schedule-review.md),
the helper cannot verify those bindings.

- Each entry in `requirements` supplies a unique `datasetId`, inclusive
  `windowStartMs` and `windowEndMs`, and a positive `maxGapMs`. Both revisions
  use the same requirement. The start must precede the end. All times are
  nonnegative safe integer milliseconds on a common timeline.
- Each inventory supplies a boolean `inventoryComplete` and a `datasets` array.
  Each dataset appears at most once per inventory and supplies its `datasetId`
  and retained `points`. Each point supplies a dataset-local `pointId`,
  `timestampMs` and boolean `eligible`. Identical observations collapse.
  Conflicting timestamps or eligibility for one ID in the same dataset and
  revision are invalid. Only required datasets produce assessments.
- The limits are 1,000 requirements, 1,000 datasets per inventory, 1,000 points
  per dataset and 10,000 raw points per inventory before filtering or deduplication.
  IDs match `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`. Sparse arrays, malformed
  entries and exceeded bounds raise `invalid normalized input` without echoing
  values. The helper ignores extra properties and leaves inputs unchanged.

## Reading the comparison

For a complete inventory, the helper orders distinct eligible timestamps within
the window and includes both boundaries. Tied IDs are sorted together. Each
adjacent interval strictly longer than `maxGapMs` appears in `gaps` with its
bounds, duration, `leftPointIds` and `rightPointIds`. An empty ID list marks a
window boundary without an eligible point. A missing dataset or no eligible
points leaves a single interval spanning the window. Equality is within the
limit even for that interval. The status `within-limit` describes spacing alone
and gives no assurance that a point exists.

Results are sorted by dataset ID and then by interval time. A dataset can be
`exceeded` in both revisions and still gain a new gap. `newlyUncovered` lists
each full gap in the later inventory with a previously eligible timestamp inside
it, excluding the endpoints. This includes widened or merged gaps. Changing IDs
at the same timestamps, shortening a gap or splitting it into smaller intervals
adds no new gap.

An incomplete inventory gives `unknown` with `incomplete-inventory` and no
definitive gaps. The other side is still assessed independently.
`newlyUncovered` is `null` if either side is incomplete and an empty array
when a complete comparison finds no new gaps.

## Unsupported cases and evidence limits

This internal helper under `packages/evidence/src` has no package entry point,
sandbox, manifest or UI integration. It does not parse tool output, interpret
calendar schedules, infer eligibility from backup chains or choose recovery
objectives. Unknown eligibility, changing windows or limits between revisions
and partial completeness within an inventory require upstream handling.

All results are `model_inferred` observations for `recovery-guard`. The helper
contacts no live systems and runs no backup or restore drill. Spacing cannot
prove backup success, data integrity, recoverability or RPO/RTO compliance.
