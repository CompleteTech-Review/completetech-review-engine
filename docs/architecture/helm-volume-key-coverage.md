# Offline Helm volume key coverage

`checkHelmVolumeKeyCoverage` extends rendered manifest review from ConfigMap
object references to individual key names explicitly selected by direct
`configMap` and projected `projectedConfigMap` workload volumes.

## Input and privacy boundary

The helper accepts a bounded, normalized inventory for a single chart identity,
render revision and render completeness state (`complete`, `incomplete`, or
`failed`). ConfigMap entries contain only identity, source location
(`templatePath`, `documentIndex`), inventory availability status (`available` or
`unavailable`), and available key names.

- Secrets (`kind: 'Secret'`, `sourceKind: 'secret'`, or `secret` / `secretName`
  fields) are rejected.
- Configuration values (`data`, `binaryData`, `stringData`, `value`, `values`)
  are rejected on ConfigMap, workload, volume reference and item inputs.
- An `unavailable` key inventory must omit `keys` so partial or stale key lists
  are never treated as authoritative.
- Duplicate `(templatePath, documentIndex)` source locations across ConfigMaps
  and workloads are rejected.

## Input limits

- `maxConfigMaps`: 10,000 ConfigMap entries per inventory
- `maxWorkloads`: 10,000 workload entries per inventory
- `maxKeysPerConfigMap`: 1,000 key names per ConfigMap
- `maxTotalKeys`: 50,000 key names total
- `maxRefsPerWorkload`: 200 ConfigMap volume references per workload
- `maxItemsPerRef`: 500 selected items per volume reference
- `maxTotalItems`: 50,000 selected items total

Identifiers use the existing restricted format (`<= 256` characters), template
paths are repository-relative (`<= 512` characters without traversal segments),
and key names match Kubernetes ConfigMap key characters (`<= 253` characters).

## Resolution and classification

ConfigMaps are indexed by exact `(namespace, name)`. An omitted namespace is
never inferred to be `default`; it only matches an omitted namespace. Findings
are kept separate so callers do not conflate distinct conditions:

- `missingKeys` (`missing-configmap-key`): required volume reference selecting a
  key absent from a single resolved same-namespace ConfigMap whose key inventory
  is `available`. Includes workload identity, workload source and ConfigMap
  source locations. Repeated selections of the same key on one volume reference
  are deduplicated.
- `optionalReferences` (`optional-missing-configmap-key`): same condition on a
  reference marked `optional: true`.
- `unfilteredMounts` (`unfiltered-configmap-mount`): resolved ConfigMap volume
  reference with omitted or empty `items` (mounts all keys).
- `unavailableKeyInventories` (`configmap-key-inventory-unavailable`): resolved
  ConfigMap whose key inventory status is `unavailable`.
- `ambiguousResources` (`ambiguous-configmap-resource`): more than one ConfigMap
  matches the same `(namespace, name)` in the inventory; all matching source
  locations are returned without guessing a missing key.
- `unresolvedResources` (`unresolved-configmap-resource`): no ConfigMap matches
  the workload's `(namespace, configMapName)`.

When `completeness` is `incomplete` or `failed`, the result returns
`status: 'inconclusive'`, empty finding lists and a single `render-unavailable`
diagnostic. All finding lists are sorted deterministically independent of input
order.

## Evidence ceiling

Every finding, diagnostic and the top-level `evidenceCeiling` are capped at
`static_tool`. This helper runs strictly offline on caller-supplied normalized
data. It does not execute Helm, authenticate chart identities or revisions,
verify that any scan tool ran, inspect raw manifests or claim runtime mount
failure.
