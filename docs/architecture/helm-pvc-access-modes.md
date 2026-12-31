# Helm PVC access mode comparison

`compareHelmPvcAccessModes` compares explicit `accessModes` declarations on
rendered `v1/PersistentVolumeClaim` resources between two complete
`projectHelmRenderInventory` snapshots from the same chart name and render
context.

Claims are matched by `(namespace, name)` across template file moves and
document index changes. Claims with an omitted namespace match only claims with
an omitted namespace; identical names in different namespaces remain distinct.
Both `beforeSource` and `source` preserve the rendered template path and
document index.

## Supported subset

Only explicit access mode sets using Kubernetes' four standard modes are
compared:

- `ReadWriteOnce`
- `ReadOnlyMany`
- `ReadWriteMany`
- `ReadWriteOncePod`

Comparisons ignore element order and duplicate entries within a claim's
`accessModes` list. Additive mode changes produce no loss. Replacing or
removing any previously requested mode emits `access-mode-lost` with sorted
`removedModes`, `beforeModes` and `afterModes`.

## Ambiguity and diagnostics

Ambiguous or incomplete inputs are kept distinct from a clean comparison:

- Missing or empty `accessModes` declarations produce
  `access-modes-unavailable` or `prior-access-modes-unavailable` in
  `unassessed`.
- Valid identifier modes outside the supported set produce
  `unsupported-access-mode` or `prior-unsupported-access-mode` in `unassessed`.
- Mismatched render contexts produce `incomparable-render-context` in
  `diagnostics`.
- Incomplete or failed render inventories produce `render-unavailable` in
  `diagnostics`.
- Structurally malformed, oversized (> 10,000 entries), mismatched-chart,
  unmatched or duplicate inputs throw `invalid normalized input`.

Outputs are sorted deterministically by namespace, name and code and capped at
`evidenceCeiling: 'static_tool'`. This helper is internal and offline: it does
not interpret storage provider capabilities, predict deployment failure, run
sandboxed tools or query a cluster.
