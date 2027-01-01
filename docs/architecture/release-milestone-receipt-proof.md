# Release milestone receipt proof

`renderReleaseMilestoneReceiptComment` is an offline composition that joins
approved issue keys, verified issue readback IDs, Project item IDs, approved
milestone IDs, and actually observed issue milestone IDs within the same
receipt binding before delegating to `comparePlannerReleaseReadback` and
`renderProjectViewPreservedReceiptComment`.

`comparePlannerReleaseReadback` alone compares Project Release field values
against requested assignments and the milestone inventory. It cannot detect an
issue whose Release field matches the request after the issue was moved to a
different milestone, or when two items or milestones are swapped.

## What it checks

1. Requires `binding` and `approvedBinding` to match, and binds
   `preWriteInventory`, `inventory`, `releaseFieldInput`, and
   `releaseMilestones` to `expectedProjectId`.
2. Projects the approved roster with `planObjectDiff` and
   `projectPartialWriteReceipt` to obtain complete, verified issue readback IDs
   under `approvedBinding`.
3. Requires complete, binding-matched `approvedIssueMilestones` covering every
   verified issue key with exact milestone IDs.
4. Requires complete, binding- and Project-matched `issueMilestoneReadbacks`
   with unique issue keys, unique verified issue readback IDs, and unique
   Project item IDs covering every release assignment. Each observation must
   agree exactly with both the approved milestone ID and the release assignment
   milestone ID (comparing IDs, never titles).
5. Rejects foreign-Project entries in `releaseFieldObservations`, then
   delegates to `comparePlannerReleaseReadback` and requires complete coverage
   with zero missing or mismatched Release values.
6. Delegates to `renderProjectViewPreservedReceiptComment` with the captured
   final `inventory`, preserving the existing receipt comment byte for byte.

## Limits

This is an offline helper over caller-provided snapshots and observations. It
does not read from GitHub, write Project fields, or post receipt comments.
Callers must establish that the supplied inventories, milestone observations,
and approved bindings come from trusted sources for the active draft.
