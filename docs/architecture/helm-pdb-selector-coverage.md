# Offline Helm PDB selector coverage

`compareHelmPdbSelectorCoverage` compares normalized PodDisruptionBudget selectors
with normalized workload pod-template labels from two `projectHelmRenderInventory`
results. The caller supplies only the relevant normalized relationships alongside
each projection and marks the namespace scoped workload inventory complete.
Each budget and workload must bind to exactly one inventory
resource by API version, kind, name and optional namespace; the projection supplies
the source path and document index.

Evaluation is limited to `policy/v1` `PodDisruptionBudget` resources with a
nonempty `spec.selector.matchLabels` representation and no match expressions.
Every matchLabels pair must match the workload's pod-template labels. Workloads
are considered only in the budget's namespace. A regression is reported only if
the before selector matched a workload resource identity that remains in the
after render and the after selector matches no workload in that namespace. The
finding includes chart identities, budget identity and source coordinates, and
the identities and source coordinates of the retained workloads that previously
matched. Resource ordering and document indexes do not define identity.

Both render inventories must be complete and have the same caller-provided
render-context key. The supplied workload inventories must also be marked
complete. Incomplete or failed renders, incomplete workload inventories and
incomparable contexts produce no findings. Duplicate resource identities, duplicate supplied
relationships, or relationships without exactly one inventory resource make
the comparison ambiguous and produce no findings. Empty selectors and selectors
with expressions are skipped because their full Kubernetes selection semantics
are outside this helper's supported normalized input.

Inputs are bounded to 10,000 projected resources, workloads, budgets and label
pairs, following the Helm inventory bounds. Results are deterministically sorted
and capped at `static_tool`. This helper describes only rendered relationships:
it does not execute Helm, inspect clusters, discover workloads, or establish
availability guarantees. The caller is responsible for authenticating the
inventory, render revisions and context keys and for normalizing pod-template
labels and PDB selectors from the same render.
