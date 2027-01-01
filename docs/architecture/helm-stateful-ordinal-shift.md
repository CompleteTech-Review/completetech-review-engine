# Offline Helm StatefulSet ordinal shift comparison

`compareHelmStatefulOrdinalShift` compares caller-normalized StatefulSet replica
counts and start ordinals associated with resources in two Helm render
inventories. Both inventories must belong to the same chart name. Workload
references use template path and document index to bind the normalized values to
an `apps/v1` `StatefulSet`; workload identity is API version, kind, name, and
effective namespace. An omitted manifest namespace resolves to the caller's
effective namespace. Duplicate resource identities and duplicate workload
identities are rejected.

Each input value distinguishes an explicit normalized value, an omitted field,
and a value unavailable to the caller. Omitted replicas use the StatefulSet
default of one and an omitted start ordinal uses zero. Unavailable values remain
unresolved and produce `ordinal-comparison-unavailable`; they are never treated
as omitted. Malformed, negative, unsafe, or overflowing range values are
rejected. Comparisons are produced only when both inventories are complete.

The comparison reports `statefulset-ordinal-shift-loss` only when the start
ordinal changes and the prior assigned ordinal range contains values absent from
the new range. Lost values are emitted as sorted, compact inclusive intervals,
so work is bounded by the number of interval boundaries rather than replica
count. A replica count change with an unchanged start is not an ordinal shift
finding. Zero replicas represent an empty assigned range.

Findings carry exact workload identity and both template locations and are capped
at `static_tool`. This offline comparison does not infer persistent volume
deletion, running pods, cluster state, or whether either render occurred. The
caller supplies the normalized values and is responsible for their provenance.
