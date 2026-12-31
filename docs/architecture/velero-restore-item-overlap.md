# Velero restore item overlap (RecoveryGuard)

`reviewVeleroRestoreItemOverlap` compares caller-normalized Velero restore plans
for explicit selections that resolve to the same destination object identity.
A collision is attributed to both plan and backup-origin references only when the
origins differ. Repeated observations of the same item from one plan and backup
are deduplicated.

## Contract and assumptions

- Plans provide a destination cluster, unique plan ID, bounded normalized item
  inventory, completeness flag, and source-to-destination namespace mappings.
- Items provide backup origin, API group (empty for the core API group), kind,
  name, scope, and whether the item remains selected after filters. Only selected
  items with known scope are compared.
- Namespaced identity is `(destination cluster, API group, kind, mapped namespace,
name)`. Unmapped namespaces retain their source name. Cluster-scoped identity
  uses a null namespace and ignores any namespace field or mapping.
- Unknown scope, filtered items, and items absent from an incomplete inventory do
  not establish overlap. Incomplete plan IDs are reported even when present items
  yield a collision.
- Inputs are bounded to 1,000 plans, 10,000 total items, and 20,000 namespace
  mappings. Identifiers are bounded ASCII strings. Duplicate plan IDs, malformed,
  sparse, or oversized inputs throw a generic error. Output is sorted and input
  objects are not mutated.

## Evidence and limits

Every report and collision uses `model_inferred` evidence. The helper does not
parse manifests, authenticate inventory provenance, contact clusters, execute
restores, or inspect object contents. It does not predict ordering, overwrite
behavior, restore success, or recovery guarantees. Live restore analysis is out
of scope. The helper remains internal to `packages/evidence`; package exports,
execution, UI, and policy are unchanged.
