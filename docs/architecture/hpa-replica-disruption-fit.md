# HPA replica disruption fit

`compareHpaReplicaDisruptionFit` is an internal offline helper that compares explicit
`autoscaling/v2` HPA `minReplicas` values with unambiguously matched
`PodDisruptionBudget` integer `minAvailable` values across base and head snapshots.

A pair is matched only when the namespace and scale target (`apiVersion`, `kind`, and
`name`) match exactly and the caller sets `exclusiveMatch: true` on the PDB. Duplicate
HPA or PDB entries for the same namespace and target within a snapshot, unconfirmed
exclusive matches, incomplete snapshots, omitted defaults (`minReplicas` or
`minAvailable`), percentage `minAvailable` values, `maxUnavailable` values, and head
pairs absent from base produce deterministic `inconclusive` diagnostics rather than
guessed defaults.

Findings report only newly introduced cases where the configured minimum had positive
voluntary disruption headroom in base (`minReplicas - minAvailable > 0`) and leaves no
headroom in head (`minReplicas - minAvailable <= 0`), distinguishing equality
(`at-minimum`) from a shortfall (`below-minimum`). Unchanged conflicts are suppressed.
Each finding includes both the HPA and PDB source locations and is capped at
`model_inferred`.

Inputs are bounded to 100 HPAs and 100 PDBs per snapshot, with bounded identifiers and
file paths. The helper does not query a cluster, evaluate label selectors, infer
defaults, or make claims about actual pod readiness, scaling behavior, or eviction
outcomes.
