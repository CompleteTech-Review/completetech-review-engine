# Velero persistent volume claim replacement

`reviewVeleroClaimReplacement` compares two caller-normalized
`reviewVeleroVolumeCoverage` inventories. A retained volume identity is the
workload namespace, kind and name plus the workload's volume name. When its
claim identity changes, the helper assesses the old and replacement claims
separately through the existing volume coverage model. Same-volume references
to a different claim are kept out of the exact replacement assessment and
reported separately as stale claim references, with schedule or alternate
mechanism identity, selection, state and source location. This lets an explicit
selection of the new claim count as covered even when the old claim is still
listed. Exact replacement exclusion, disabled-only coverage, absent coverage,
incomplete or unknown protection, and missing claim identities remain distinct.
An independently supplied enabled alternate mechanism can establish declared
replacement coverage. Namespace is part of every stable workload identity.

Only workload-volume identities present in both snapshots are compared. Inputs
are first validated by the existing volume coverage assessor; duplicate stable
workload-volume identities across either snapshot are rejected. Outputs are
deterministic and carry `model_inferred` evidence. Caller-provided completeness,
identities, declarations and source locations are not authenticated.

This offline comparison does not inspect a cluster, execute a schedule, or
establish that a backup exists, contains either claim's data, or can be
restored. It does not claim a restore failure, data loss or recovery readiness.
