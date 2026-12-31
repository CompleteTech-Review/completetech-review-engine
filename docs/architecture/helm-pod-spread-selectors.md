# Offline Helm pod topology spread selector evidence

`findHelmPodSpreadSelectorConflicts` checks caller-normalized topology spread
constraints from rendered Deployments, DaemonSets, and StatefulSets against the
pod template labels on that same workload. Each finding includes workload
identity, template path, document index, constraint index, and topology key.
Multiple constraints and duplicate resource declarations are kept separate and
the output is deterministically sorted.

The selector subset is Kubernetes `matchLabels` plus `matchExpressions` with
`In`, `NotIn`, `Exists`, and `DoesNotExist`. A selector that matches is omitted;
a selector that excludes its own workload template is a configuration conflict.
Missing pod label keys are evaluated using Kubernetes selector semantics.
Unsupported operators and absent or empty selectors are inconclusive. Incomplete
or failed renders produce no selector findings and carry a `render-unavailable`
diagnostic. Inputs are bounded to 10,000 documents, workloads, constraints,
labels, or expression values per relevant collection.

This is configuration evidence about the rendered selector and pod template; it
does not establish policy intent or predict node placement, scheduling success,
or runtime behavior. The helper accepts offline normalized input, does not run
Helm or contact a cluster, and caps all evidence at `static_tool`.
