# Prometheus alert routing label permutations

`@ctr/evidence` includes an offline comparison helper for caller-normalized
Prometheus alert inventories. It matches retained rules by the `(file, group,
alert)` identity used by `prometheus-alert-labels.ts`. Callers provide the routing
label keys; the helper creates complete literal tuples in that exact key order
(normalized deterministically) and finds cycles where retained rules exchange
those tuples.

A cycle is reported only when every participating tuple has exactly one retained
owner on both snapshots. Repeated tuples are reported as
`ambiguous-repeated-tuple` with source locations and no label values. Dynamic
routing labels, conflicting rule identities, and incomplete inventories or rules
produce uncertainty. Added or removed rules, incomplete tuples, ordinary one-way
edits, and changes to labels outside the supplied routing keys do not establish an
exchange cycle. Reports contain rule identities and locations, never raw label
values.

The evidence scope is `static_tool`: this is a deterministic comparison of
caller-supplied normalized declarations. It does not parse rule files, evaluate
PromQL, execute `promtool`, infer Alertmanager routes, or assert Alertmanager
behavior or actual notification delivery.

The synthetic v1 evaluation fixture includes two-rule swaps, a three-rule
rotation, clean one-way and unrelated edits, ordering, repeated and dynamic tuple
uncertainty, and incomplete extraction. The local test measures precision and
recall on determinate cases and tracks uncertainty separately. These local scores
do not establish an external evaluation floor; that floor remains open for the
owner and evaluation harness to set.
