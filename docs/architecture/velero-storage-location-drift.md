# Velero storage location drift

`reviewVeleroStorageLocationDrift` compares caller-normalized Velero schedules
and backup storage location inventories at two explicit revisions. Schedule
identity is `(clusterId, namespace, name)`; destination identity is
`(clusterId, namespace, name)`. Matching both coordinates prevents repeated
schedule or location names in separate clusters and namespaces from colliding.

## Input contract and comparison

- The caller supplies `fromRevision` and `toRevision`. Every schedule and an
  available inventory must carry its matching revision. A mismatch is uncertain.
- A schedule may declare a storage location by name. The helper resolves that
  name only inside the schedule's cluster and namespace. If the declaration is
  omitted, resolution requires a complete inventory with exactly one known
  default in that scope. Ambiguous or absent default evidence stays uncertain.
- A changed observed destination is reported as either an explicit destination
  change or a resolved default change. Equal effective destinations are
  unchanged, including when a declaration changes but resolves to the same
  location. Missing schedules, duplicate schedule identities, duplicate
  location identities, and partial inventories stay uncertain.
- Each side carries the normalized source file and positive line number. Only
  those coordinates and validated identity strings are returned; credentials
  and endpoint details are neither accepted nor copied.
- Inputs are bounded to 1,000 schedules and 1,000 locations per revision.
  Malformed or sparse inputs throw `invalid normalized input`; output ordering
  is deterministic and inputs are not mutated.

Every assessment is `model_inferred`. This comparison does not establish backup
success, geographic policy, object availability, or restore viability. It does
not parse manifests, authenticate source provenance, contact clusters, or
contact storage services. The caller must normalize and bind each observation
and source coordinate to the stated revision.

The helper remains internal to `packages/evidence`; no package root export or
live Velero integration is added.
