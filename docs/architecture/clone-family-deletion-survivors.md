# Clone family deletion survivors

`detectCloneFamilyDeletionSurvivors` flags a partial cleanup when a base-side
clone block intersects a changed hunk, disappears from the head clone projection,
and another member of its prior connected clone family remains in the head
projection. One diagnostic is emitted per prior family. It lists each changed
removed block and each surviving head file range once, with no source text.

## Input contract

The caller supplies complete, executed Tier 0 `jscpd` snapshots for base and
head, complete file inventories for both snapshots, the base-side changed line
ranges from the reviewed diff (including deleted lines), and optionally explicit
block correspondences. Both snapshots must use the same tool version. Incomplete
snapshots or inventories, missing block file coverage, invalid paths, non-executed
origins and conflicting correspondence endpoints are rejected. Only
`static_tool` evidence is returned.

Clone families are connected components in the deduplicated base pair graph.
An explicit correspondence is required to establish continuity across file moves
or line offsets. Without one, a same-coordinate block can count as surviving only
when its base range lies outside changed hunks and the exact block is present in
the head pairs or observed blocks. A removed candidate must intersect a base-side
changed hunk and have no corresponding block in that head projection. A diagnostic
requires at least one such removed candidate and at least one observed survivor in
the same base family.

## Limits

The caller must provide trustworthy executed-tool provenance, complete inventories,
accurate base-side diff ranges and reliable old-to-new correspondences for moved or
offset blocks. The helper does not run jscpd, prove semantic equivalence, infer
identity across changed ranges, or independently verify that a report is complete.
If the detector omits a singleton after cleanup, an unchanged member absent from
both head pairs and `observedBlocks` cannot be counted as a survivor. Absence from
the clone projection alone never proves deletion; the changed base hunk is required.
The advisory result does not assign severity or establish that a cleanup is safe.

Inputs are bounded by the existing clone evidence limits: 2,000 pairs per
snapshot, 5,000 inventoried files, 4,000 observed blocks per snapshot and 4,000
correspondences. Paths and line ranges use the shared repository-relative path and
changed-line validation. This internal module does not alter package exports,
manifests or sandbox wiring.
