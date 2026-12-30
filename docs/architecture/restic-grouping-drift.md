# Restic grouping drift (RecoveryGuard)

`reviewResticGroupingDrift` performs an offline RecoveryGuard comparison of
caller-normalized restic retention grouping dimensions (`host`, `paths`, `tags`)
for matching `(repository, policyId)` identities across base and head revisions.
When grouping dimensions change, a retained keep count can apply to a different
set of snapshots.

## Offline contract

- **Trusted repository and policy identity**: Comparisons are scoped by exact
  `(repository, policyId)` identity. Identical policy names across different
  repositories remain independent. Identifiers are opaque ASCII labels
  (`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`), so repository URLs, schemes, paths,
  and credentials are rejected and never retained.
- **Explicit effective grouping**: Each policy supplies either
  `{ kind: 'explicit', dimensions: [...] }` or `{ kind: 'unknown' }`.
  - Equivalent reordered or repeated dimensions are canonicalized (deduplicated
    and sorted) and treated as `unchanged`.
  - Intentionally empty grouping (`dimensions: []`) is distinct from `unknown`.
  - No restic default grouping (such as `host,paths`) is ever inferred.
- **Status semantics**:
  - `unchanged`: Both revisions explicitly specify the same canonical set of
    grouping dimensions.
  - `changed`: Both revisions explicitly specify grouping dimensions and at
    least one dimension was removed or added.
  - `added`: Policy exists only in `head` and `base.inventoryComplete` is
    `true`.
  - `removed`: Policy exists only in `base` and `head.inventoryComplete` is
    `true`.
  - `unknown`: Either revision has `unknown` grouping, or a policy is absent
    from an incomplete opposite inventory (`incomplete-base-inventory`,
    `missing-from-incomplete-base`, `incomplete-head-inventory`,
    `missing-from-incomplete-head`, `unknown-base-grouping`,
    `unknown-head-grouping`).
- **Source references and findings**: Base and head `{ file, line }` source
  references are preserved on comparisons and findings. All non-`unchanged`
  comparisons appear in `findings`. Output ordering is deterministically sorted
  by `(repository, policyId)`, and inputs are never mutated.
- **Bounds and validation**: At most 1,000 policies per inventory are accepted.
  Duplicate `(repository, policyId)` entries in the same inventory, sparse
  arrays, URL-like identifiers, invalid dimensions, or malformed source
  locations throw a generic `invalid normalized input` error without echoing
  input values.

## Evidence level and limits

Every report, comparison, and finding carries `evidenceLevel: 'model_inferred'`
and `agentId: 'recovery-guard'`.

No restic command is invoked, no repository URL is retained or accessed, no
default grouping is inferred, and no prediction is made about snapshot deletion,
recovery success, or compliance.

## Integration status

This helper is standalone under
`packages/evidence/src/restic-grouping-drift.ts` and is not wired to the
package root export, tool-pack sandbox, RecoveryGuard manifest, or UI. Live
configuration normalization, authenticated provenance, and CI integration
remain open work.
