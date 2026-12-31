# Restic keep-within anchor shifts

`compareResticRetentionAnchorShift` checks whether a required snapshot loses
coverage from a fixed `keep-within` rule as the newest snapshot in its group
advances. The [duration comparison](restic-retention-duration.md) handles
changes to the duration at an aligned reference point.

## Inputs and window

Supply one `keepWithin` duration for both inventories. Each requirement names a
snapshot by `(repository, hostId, groupId, snapshotId)`. The caller aligns group
identities across revisions, applies any filters and supplies the eligible
members of each group. Each inventory declares `inventoryComplete` and each
group declares `membershipResolved`. No grouping defaults are assumed.

Each member supplies a UTC `time` in `YYYY-MM-DDTHH:mm:ssZ` form with an optional
one to three fractional digits before `Z`. Reports use millisecond precision.
For each revision the anchor is the maximum time of **all** members of the
exact group, including members without requirements. Ties share the same
anchor. The comparison never reads the wall clock.

For duration D and anchor A, the modeled window is **(A − D, A]**. A point
exactly D old falls outside. For example, with a one-day duration, a point at
April 1 midnight UTC is inside when the newest snapshot is April 1 at 23:00 UTC.
Adding a snapshot at April 2 midnight UTC moves the cutoff to the point itself.
A point one millisecond later remains inside.

Use positive safe integers and the [duration units](restic-retention-duration.md)
`second`, `minute`, `hour`, `day` (24 hours) or `week` (7 days). The report gives
exact seconds as a decimal string. Calendar months and years and conversions
above the safe integer limit yield null seconds and an unknown comparison.

## Reading the report

- Only an `inside` to `outside` transition for the same present snapshot produces
  a `lost-window-coverage` finding. The reverse is `gained-window-coverage`.
  `unchanged` includes points already outside on both sides.
- A complete, resolved group without the point reports `absent` on that side.
  An explicitly empty group has a null anchor. A missing group, unresolved
  membership or incomplete inventory makes that side unknown. Any uncertainty
  takes precedence in the overall status. Per-side observations and reasons
  remain available in the assessments.
- Other rules, such as `keep-last`, may still preserve the point. Window loss
  and inventory absence establish neither deletion nor a failed restore.

The helper indexes at most 1,000 groups and 10,000 total members per revision.
It assesses up to 1,000 unique required points in ASCII tuple order. Identifiers
are opaque labels matching `^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$`. Duplicate
groups or members within scope, conflicting times for the same scoped snapshot,
sparse arrays, malformed values and exceeded bounds raise
`invalid normalized input` without echoing caller data.

This internal RecoveryGuard helper produces only `model_inferred` evidence.
It trusts caller normalization and provenance. It runs no restic commands or
drills and makes no claim about actual retention or recoverability. The package
exports, sandbox, specialist manifest and UI remain unchanged.
