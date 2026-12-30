# Retry window amplification evidence

`@ctr/evidence` compares two caller-normalized fixed retry schedules in an explicit
positive window. Each schedule contains a stable set of operation IDs and ordered
retry start offsets in milliseconds from each operation's initial attempt. The
caller supplies the jitter state: `known` means all offsets, including any jitter
bounds, are represented; `unknown` makes the comparison inconclusive.

For each schedule the helper reports the greatest number of retry starts in any
half-open window `[start, start + windowMs)`. Equal timestamps count together, and
a start exactly at the end is excluded. Ties use the earliest start as the witness;
the witness lists operation IDs once per retry start in sorted order. A result is
`increased`, `reduced`, or `unchanged` by comparing the two peaks. Operation sets
must match exactly so the comparison uses stable identities.

This is static evidence (`static_tool`) about the supplied normalized schedules.
Inputs are capped at 1,000 operations, 1,000 retry offsets per operation, and
1,000 retry starts per schedule in total; offsets must be ordered nonnegative safe
integer milliseconds, and the
window must be positive. The helper does not extract schedules from source, choose
a window, infer jitter bounds, select a service limit, or establish executed retry
starts, service impact, or an outage. A caller must bind the supplied schedules
and jitter knowledge to the reviewed revisions.
