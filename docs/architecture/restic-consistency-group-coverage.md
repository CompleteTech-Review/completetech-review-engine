# Restic consistency group coverage (RecoveryGuard)

`reviewResticConsistencyGroupCoverage` compares caller-defined groups of at
least two source paths on one host across base and head restic job inventories.
For each destination, it intersects the existing exclusion coverage results'
enabled job identities across every path. A path nested under an included
directory is covered according to the existing literal exclusion semantics.

## Comparison

- `unchanged`: at least one enabled job identity still covers all group paths
  for that destination.
- `lost-common-coverage`: base had a common enabled job and head has no common
  enabled job, while every path remains individually covered in the head.
- `unknown`: a path is not definitively covered, base had no common job, or
  incomplete inventory, unresolved exclusions, disabled or unknown jobs,
  conflicting identities, or missing destination attribution prevent a
  conclusion.

Job identity includes the host, so equal job names on different hosts do not
intersect. Destination identity is also part of the comparison. Overlapping
groups are evaluated independently, and an additional common job preserves
coverage when a former common job is removed. Results and reasons are sorted
deterministically; malformed inputs fail with a generic error and inputs are
not mutated. Inputs are bounded to 1,000 groups, 1,000 paths per group, 10,000
total group paths, and the existing job and path reference limits.

## Evidence limits

Outputs are capped at `model_inferred` and describe configuration only. This
helper does not run restic, inspect files or repositories, or establish that
snapshots exist, are consistent, or can be restored. A common configured job
does not guarantee an atomic snapshot across paths. The helper is internal and
offline; live normalization and integration remain separate work.
