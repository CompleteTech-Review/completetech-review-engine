# Velero restore resource collisions

`reviewVeleroRestoreResourceCollisions` compares two normalized restore plans
for one backup. For example, mapping both `blue` and `green` to `shared`
puts their Deployments named `api` at the same target. A StatefulSet named
`api` or a Deployment named `worker` can share that namespace without colliding
with those Deployments. If the backup also includes a Deployment named `api`
from `shared` and it stays there, this resident adds two more pairs. Only
objects in the supplied backup inventory participate.

## Comparison

The caller binds both inventories to the same backup, resolves API groups and
plural resource names, and supplies the effective `included` flag after filtering.
Each inventory also supplies all explicit namespace mappings with their file and
line. If discovery, scope, selection or mapping extraction is incomplete, supply
only resolved rows and set `inventoryComplete` to false. An incomplete inventory
on either side yields `unknown` with no findings. That result establishes
nothing about the absence of collisions.

- Ignore excluded rows and cluster-scoped objects (explicitly null namespace).
  Apply a single mapping to each source namespace. Unmapped objects retain their
  namespace and have a null mapping location.
- Identify an object by API group (empty for core), resource, namespace and
  name. Use its original namespace for source identity and its destination for
  target identity. API version aliases of one source collapse to one object.
- For each shared target in the after plan, report each distinct source pair
  once with both original identities and the applicable after mapping locations.
  Suppress a pair that already collided before, even if it moved together.
  Newly included sources can introduce pairs at an already shared target.

## Bounds and evidence

Each inventory accepts up to 5,000 resource rows and 1,000 mappings. Namespace
labels allow up to 63 characters. Other identifiers allow up to 253 lowercase
ASCII letters, digits, dots and hyphens, and API versions up to 320 characters.
Locations use relative paths up to 256 characters and positive safe integer
lines. Malformed or sparse inputs, repeated mapping keys and conflicting
selection of a namespaced source throw `invalid normalized input`.

Each target can have at most 1,001 distinct sources including one unmapped
resident. The helper compares pairs within each target and returns the first
1,000 new pairs in target then source namespace order. `omittedPairCount`
counts additional new pairs. Inputs remain unchanged.

Evidence is capped at `model_inferred`. The helper trusts caller normalization
and completeness. It cannot predict overwrite, skip or failure behavior, or
establish recoverability. It runs no restore and consults no cluster. It stays
internal to `@ctr/evidence` with no package export, sandbox, manifest or UI
integration.
