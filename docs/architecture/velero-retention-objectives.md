# Velero retention objectives

`reviewVeleroRetentionObjectives` compares caller-normalized Velero schedule
lifetime declarations with independently supplied minimum retention objectives.
The caller binds the namespace, schedule name, source coordinates, resolved
lifetime (including its unit), inventory completeness, and objectives to the
reviewed snapshot. This helper does not parse Velero YAML or connect to a cluster.

## Comparison contract

- Assessments are scoped by exact `(namespace, schedule name)` identity. A
  schedule in another namespace cannot satisfy the objective.
- Lifetimes and objectives use positive safe integer quantities in explicit
  `hour` or `day` units. Comparison converts both to seconds with integer
  arithmetic. If that canonical duration exceeds the safe integer range, the
  assessment is `unknown` with `duration-overflow`; it is never rounded.
- Equal declarations in different units agree. Differing resolved declarations
  conflict, and no declaration is selected as authoritative. An exact or greater
  known lifetime is `sufficient`; a lower known lifetime is a `shortfall`.
- Missing declarations, missing defaults, unresolved lifetimes, incomplete
  inventories, conflicting declarations, and absent objectives remain unknown
  with distinct reasons. Identical duplicate declarations are accepted.
- Objectives and declarations are bounded to 1,000 items. Identifiers and
  source file/line coordinates are validated; malformed structural input throws
  the generic `invalid normalized input` error. Results and source coordinates
  are sorted deterministically, and inputs are not mutated.
- Output contains only normalized duration seconds, source coordinates,
  uncertainty reasons and `model_inferred` evidence. It does not copy source
  configuration values or cluster details.

A lifetime alone cannot establish restore coverage. The configured expiration
window says nothing about whether a schedule executed, a backup exists, the
backup is complete, the chosen storage remains available, namespaces are
covered, or a restore can succeed. This check therefore does not claim backup
execution, storage selection, namespace coverage, policy defaults, or
recoverability. It performs no backup or restore and accesses no live system.

The helper is standalone under
`packages/evidence/src/velero-retention-objectives.ts`; it is not wired to a
package export, sandbox, manifest, or UI. Live normalization, provenance
authentication, and integration remain open.
