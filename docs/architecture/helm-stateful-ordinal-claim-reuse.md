# Offline Helm StatefulSet ordinal claim identity reuse evidence

`compareHelmStatefulOrdinalClaimReuse` compares which generated persistent
volume claim identities survive a simultaneous change to `startOrdinal` and
`replicas` on retained `apps/v1` `StatefulSet` documents across two
caller-normalized Helm renders.

## Supported subset

- Only `apps/v1` `StatefulSet` documents are compared; other kinds and API
  versions are ignored.
- Resource identity binds `apiVersion`, `kind`, `name` and optional
  `namespace`, matching the Helm render inventory convention. Moving a retained
  StatefulSet to another template path or document index preserves its identity
  and source coordinates. Equal workload names in distinct namespaces remain
  distinct resources.
- Omitted `startOrdinal` defaults to `0` and omitted `replicas` defaults to `1`;
  each record records whether either side used defaults.
- Active ordinal ranges are represented as half-open intervals
  `[start, start + replicas)` and never expanded per replica. Scale to zero
  produces an empty interval.
- For retained `volumeClaimTemplates`, intersecting intervals are emitted under
  `reused`, retired intervals (before minus after) under `retired`, and newly
  introduced intervals (after minus before) under `introduced`. Removed
  templates retire their full before interval; added templates introduce their
  full after interval.
- Touching intervals (for example `[0, 3)` and `[3, 6)`) are disjoint and
  produce no reuse.
- Claim identities follow the declared Kubernetes naming convention
  `{template}-{workload}-{ordinal}`, exposing `claimNamePattern`,
  `firstClaimName`, and `lastClaimName` alongside chart identity, render
  revisions, namespace, template name, template state, and before/after source
  coordinates.
- Inputs are bounded (up to 10,000 templates, documents, or claim templates per
  render) and validated for safe identifiers, relative template paths, unique
  source coordinates, matching chart names, non-negative safe integer ordinals
  and replica counts, and overflow-free `startOrdinal + replicas`.

## Diagnostics and limits

- Transitions are emitted only when both renders are `complete`. `incomplete`
  or `failed` renders return empty interval lists and a `render-unavailable`
  diagnostic.
- Different render context keys return empty interval lists and an
  `incomparable-render-context` diagnostic.
- Duplicate `apps/v1` `StatefulSet` identities within either render return empty
  interval lists and an `ambiguous-render` diagnostic listing the conflicting
  source locations.
- All records and diagnostics are capped at `static_tool` evidence.
- Retention policy evaluation (`persistentVolumeClaimRetentionPolicy`) stays
  separate in `helm-stateful-claim-retention.ts`. This internal helper operates
  strictly on caller-normalized offline data and never asserts actual volume
  deletion or data loss, executes Helm or upgrades, inspects live clusters, or
  changes public exports.
