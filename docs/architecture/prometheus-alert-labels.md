# Prometheus alert routing label comparison

`@ctr/evidence` exposes an offline comparator for caller-normalized Prometheus
alert rule inventories. The caller supplies each rule's stable file, group and
alert identity, source location, extraction completeness, and explicit labels.
Each label includes its source location and a `dynamic` flag so templated values
remain distinct from literal declarations.

The comparator only checks the caller-supplied routing keys on alerts present in
both inventories. It reports removed routing labels and changed literal values;
diagnostics identify the label and declaration location but never include label
values. Reordered labels and unrelated labels or annotations have no effect.
Duplicate file/group/alert identities are conflicts. Dynamic routing labels and
incomplete extraction produce inconclusive results instead of known-change
claims. Input counts and string sizes are bounded, and diagnostics are sorted
deterministically.

This result describes declarations only. It does not interpret PromQL, execute
`promtool`, compare removed alerts, evaluate template output, or establish that
an alert reaches a receiver or causes a notification.
