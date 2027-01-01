# Offline Helm StatefulSet pod management policy comparison

`compareHelmStatefulPodManagement` compares the immutable
`spec.podManagementPolicy` field on retained `apps/v1` `StatefulSet` resources
from two caller-normalized Helm render inventories.

## Supported subset

- Each side uses `projectHelmRenderInventory` for chart binding, resource
  identity, source coordinates, input bounds, and validation diagnostics.
- Policy observations bind to an inventory document by `(templatePath,
documentIndex)`. A present observation with an omitted policy confirms the
  Kubernetes default `OrderedReady`; absent observation details stay unassessed.
- Retained resources match by API version, kind, name, and optional namespace.
  A template rename or document reorder does not break matching, and equal
  names in different namespaces remain separate resources.
- Only `OrderedReady` and `Parallel` are supported. A changed effective value
  returns both template locations and both effective values. Unknown strings
  are reported as unassessed policy evidence.
- `updateStrategy` and `rollingUpdate.partition` do not participate in the
  comparison because they do not determine pod management policy.
- Duplicate resource identities are listed with locations sorted by path and
  document index. Incomplete or failed inventories are inconclusive and emit
  no changes. Results are capped at `static_tool` evidence.

The helper is internal and offline. It does not parse raw YAML, execute Helm,
inspect or make claims about deployed objects, or recommend replacement or
other operations.
