# Velero restore namespace remapping

`reviewVeleroNamespaceRemapping` reviews caller-normalized restore plans against
an optional source namespace inventory. A plan is identified by its exact
`(clusterId, revision, planId)` coordinate. Inventory is matched only by the
exact `(clusterId, revision)` pair, so plans and clusters cannot share namespace
observations accidentally.

## Selection and mapping semantics

- `include` plans select only namespaces explicitly listed in
  `includedNamespaces`. `exclude` plans select the namespaces in a complete,
  matching inventory except those explicitly excluded. A known exclusion is
  reported as `excluded` and does not participate in convergence findings.
- Unsupported selection, incomplete plan extraction, contradictory include and
  exclude declarations, and conflicting mappings remain unknown. Duplicate
  observations of one source namespace that name multiple destinations produce
  a conflict and no destination is selected.
- An explicit source-to-destination mapping resolves for an included source
  without requiring an inventory. An unremapped source resolves to itself only
  when `defaultMapping` is `identity` and a complete matching inventory confirms
  that source namespace. An unresolved default or unavailable/incomplete
  inventory leaves the destination unknown.
- A finding requires at least two distinct, included source namespaces with
  resolved mappings to the same destination in one exact plan, cluster, and
  revision. Findings include each source namespace and its mapping declaration
  locations; confirmed identity mappings have no mapping location.
- Removing the collision by assigning distinct destinations produces no
  finding. Results are sorted independently of input order.

Inputs are bounded to 1,000 plans, inventories, namespace references, and
mappings per plan, with 10,000 total references. Identifiers are bounded ASCII
strings of at most 128 characters. Location filenames are non-empty strings up
to 512 characters without control characters, and line numbers are positive
safe integers. Sparse arrays, malformed records, duplicate inventory scopes,
and oversized inputs throw the fixed `invalid normalized input` error. Inputs
are not mutated, and extra properties are not copied to outputs.

## Evidence and limitations

All outputs carry `model_inferred`. The helper compares only supplied normalized
declarations; it does not parse manifests, authenticate provenance, read a
cluster, or execute a restore. A convergence finding is an advisory observation
about configured namespace mappings. It does not predict data loss or establish
what a restore will do. Callers remain responsible for supplying accurate plan,
inventory, revision, and source-location data.

This module is standalone under `packages/evidence/src` and is not wired into
the package export, RecoveryGuard runtime, tool-pack normalizer, or UI. Live
normalization and any restore validation remain outside this change.
