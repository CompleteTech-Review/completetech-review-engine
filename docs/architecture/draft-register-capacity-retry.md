# Draft register capacity and lifetime numbering

`assembleDraftRegister` and `parsePreviewText` enforce two different limits on
requirement keys inside `reviseDraftFromAnswer`:

- **Lifetime numbering (`assembleDraftRegister`)**: Requirement keys match
  `REQ-01` through `REQ-999` (two- and three-digit forms without leading zeros on
  three-digit keys). The register computes the highest numeric key across all
  `priorIdentities`, including identities that have been retired from the active
  `statements` list. A new statement always advances from that lifetime high-water
  mark and never reuses a retired key.
- **Active count (`parsePreviewText`)**: A single sealed `ctr.planner.preview/v1`
  document accepts at most **100 active requirements** (`list(value.requirements, 1, 100)`),
  at most **50 tasks**, and a total canonical payload of at most **64 KiB** UTF-8.
  Individual requirement keys in that document still permit three-digit keys up to
  `REQ-999`.

When an accepted answer revision would produce 101 active requirements:

1. `assembleDraftRegister` succeeds and assigns `REQ-101`.
2. `parsePreviewText` rejects the assembled document with `PlannerInputError('shape')`.
3. `reviseDraftFromAnswer` throws before returning a new version or recording the
   answer reference, leaving the previous canonical documents, hashes, identity
   inventory, and draft version unchanged.

Retrying after retiring an existing requirement keeps the active count at 100 while
retaining the retired identity in `identities`. The new requirement advances to
`REQ-101` without reusing the retired key, and `parsePreviewText` verifies that every
task reference resolves to an **active** requirement key (referencing a retired
identity is rejected with `PlannerInputError('references')` without mutating history).
Because the rejected attempt was never recorded, the retry can reuse the same answer
reference; replaying that accepted answer afterward returns the accepted version
idempotently, and earlier sealed versions remain readable with their original content
and hashes.

Covered by `packages/planner/test/draft-register-capacity-retry.test.ts`. No preview
limits, approval policies, persistence paths, or live planner commands are changed.
