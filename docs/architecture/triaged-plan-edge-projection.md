# Triaged plan edge projection

`projectTriagedPlanEdges` connects `buildTriagedPlan` with `planEdgeOrdering` as an
offline calculation. It first validates and normalizes the hierarchy and triage,
then proposes a `sub_issue` edge from each hierarchy parent to each child and a
`blocked_by` edge from each triaged issue to every listed blocker. The scope issue
remains the hierarchy's `program` issue and is the parent of top-level epics.

The caller supplies the repository, unique key-to-ID issue identity pairs, and a
complete observed edge inventory for that same repository. Every endpoint used by
the derived plan must have a supplied identity. The helper delegates binding,
identity, endpoint, edge, parent-conflict, replay, and combined graph cycle
validation to `planEdgeOrdering`. It returns only missing edges in deterministic
order; links already present in the inventory are suppressed, so replay of a fully
observed plan returns an empty list. Hierarchy, triage, identity, and inventory
input order does not affect the result.

The caller is responsible for binding each identity pair to the intended issue in
the stated repository, obtaining an inventory that is complete and current, and
establishing any approval required by its workflow. This helper performs no
approval, GitHub access, write, or readback operation. A later writer must
revalidate the snapshot and follow the write and readback requirements in
[ADR 0005](../adr/0005-tech-writer-delivery.md).
