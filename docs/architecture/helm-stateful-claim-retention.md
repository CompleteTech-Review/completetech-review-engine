# Offline Helm StatefulSet claim retention policy evidence

`compareHelmStatefulClaimRetention` compares
`persistentVolumeClaimRetentionPolicy` on retained `apps/v1` `StatefulSet`
documents across two caller-normalized Helm renders.

## Supported subset

- Only `apps/v1` `StatefulSet` documents are compared; other kinds and API
  versions are ignored.
- Resource identity uses `apiVersion`, `kind`, `name` and optional `namespace`,
  matching the Helm render inventory convention. Moving a retained StatefulSet
  to another template path or document index preserves its identity. The same
  workload name in a different namespace is a distinct resource.
- Omitted `persistentVolumeClaimRetentionPolicy`, omitted `whenDeleted`, and
  omitted `whenScaled` resolve to the documented Kubernetes `Retain` default.
- Each transition from `Retain` to `Delete` is reported separately for
  `whenDeleted` and `whenScaled`, recording whether either side used the
  default.
- Associated `volumeClaimTemplates` are sorted deterministically by name and
  marked `retained`, `removed`, or `added` alongside chart name and versions,
  render revisions, namespace, resource identity, and before/after template
  locations.
- Inputs are bounded (up to 10,000 templates, documents, or claim templates per
  render) and validated for safe identifiers, relative template paths, unique
  source coordinates, and matching chart names.

## Diagnostics and limits

- Following Helm inventory completeness conventions, transitions are emitted
  only when both renders are `complete`. `incomplete` or `failed` renders emit
  no transitions and a `render-unavailable` diagnostic.
- Different render context keys emit no transitions and an
  `incomparable-render-context` diagnostic.
- Duplicate `apps/v1` `StatefulSet` identities within either render emit no
  transitions and an `ambiguous-render` diagnostic listing the conflicting
  source locations.
- Unknown policy values emit an `unknown-retention-policy` diagnostic for that
  side and field and do not assert a `Delete` transition.
- All transitions and diagnostics are capped at `static_tool` evidence.
- This internal helper operates strictly on caller-normalized offline data. It
  does not assert loss of actual volumes or data, inspect live storage, run Helm
  or upgrades, parse raw YAML templates, or make cluster policy decisions.
