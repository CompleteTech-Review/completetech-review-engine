# Velero restore namespace collisions

`reviewVeleroRestoreNamespaceCollisions` compares a caller-normalized selected
object inventory with caller-normalized restore namespace mappings. It groups
namespaced objects by resolved target namespace, API group, resource, and name.
Objects from distinct source namespaces in one group are reported as a
configuration collision with each source namespace and its observation count.

## Mapping and selection rules

- A source namespace with one mapping uses its mapped target namespace. A source
  namespace with no mapping remains unchanged, including when that namespace is
  already a destination of another mapping.
- Repeated identical mapping declarations have one meaning. Different targets
  for the same source namespace are ambiguous; objects from that source are not
  assigned a guessed destination.
- Only objects marked selected and namespaced are compared. Excluded objects and
  cluster-scoped resources do not participate.
- Repeated observations from one source namespace are counted but do not alone
  establish a collision. Different resource kinds or object names form distinct
  restore identities.
- An incomplete inventory or any ambiguous mapping prevents a `clear` status.
  Known collisions remain traceable when other input is incomplete; without a
  known collision, the status is `unknown`.

Inputs are bounded to 1,000 objects and 1,000 mapping declarations. Identifiers
are bounded ASCII strings; sparse arrays, malformed records, and oversized input
throw the generic `invalid normalized input` error. Output order is deterministic
and inputs are not mutated.

## Evidence limits

The helper reports only a configuration risk implied by normalized identities.
It does not predict overwrite behavior, interpret manifests or Velero defaults,
inspect a cluster, access a backup, or perform a restore. Inventory selection,
mapping normalization, and provenance are caller responsibilities. Every result
uses `model_inferred` evidence. The helper is package-local and is not exported
through the package entrypoint or wired to a live tool or sandbox.
