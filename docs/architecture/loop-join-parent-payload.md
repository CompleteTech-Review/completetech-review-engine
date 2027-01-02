# Duplicated parent bytes in sibling joins

`compareLoopJoinParentPayload` is an internal, offline comparator in
`@ctr/evidence`. It uses [join expansion](loop-query-join-expansion.md) to
validate the two snapshots and their shared `parentCount`. Each site also
supplies `parentProjectionBytes`, one non-negative safe integer per parent
or `null` when the widths are unknown. Each width covers only the parent
columns selected at that site in that revision. The caller must align all
widths and child counts to the same parent order across both snapshots.
Equal array lengths alone cannot establish that order.

## Counting repeated copies

For each parent, multiply `max(1, childCount)` across the independent sibling
left joins. An empty child collection preserves a row. The first joined row
carries the original projection, so the parent contributes
`(joinedRowsForParent - 1) * parentProjectionBytes[parent]` duplicated bytes.
Sum these contributions at the site. A parent that appears once contributes
zero, as does a zero-width projection.

For example, two parents have widths of 4 and 100 bytes. If the first has
two items and three notes and the second has neither, the join produces six
rows for the first parent and one for the second. Moving those items and
notes to the second parent keeps the total at seven rows. The five extra
copies now cost 500 logical bytes instead of 20, an increase of 480 bytes.

The comparator pairs sites by function identity, site identity and the set
of join identities. It ignores unmatched sites. It emits
`duplicated-parent-bytes-increased` only for a strict increase, even if the
joined row count stays constant or falls. Diagnostics include both locations,
row counts, duplicated byte totals and the increase. Site and join input
order do not affect output order.

## Limits

Incomplete snapshots or an unknown parent count make the result inconclusive.
So do unsupported joins (including inner joins), unconfirmed independence,
unknown widths, or arrays that fail to cover exactly the declared parents at
a retained site. Inconclusive results suppress all partial increases.

Each snapshot allows up to 10,000 sites with 2–100 joins per site and up to
100,000 entries per array. To bound memory during join validation, all
width and cardinality arrays together may contain at most 10,100,000 entries
per snapshot. Malformed inputs, duplicate identities and unsafe products or
totals are rejected.

All results and diagnostics are `model_inferred`. The helper trusts the
caller's join semantics and sizes. It excludes child payloads, encoding,
compression and protocol overhead. It executes no queries and provides no
measurement of network transfer, memory use or latency.
