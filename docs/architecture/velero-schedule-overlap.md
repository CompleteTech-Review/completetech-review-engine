# Velero schedule overlap

`reviewVeleroScheduleOverlap` compares caller-normalized baseline and current
schedule snapshots over one shared half-open UTC observation window. Each active
schedule supplies its destination, exact resolved namespace set, and caller-projected
occurrence instants. A finding groups all distinct schedule identities for one
destination, UTC instant, and namespace when the current snapshot has at least two
members and the baseline did not already have duplicated coverage for that group.
The output is grouped by slot and namespace, without emitting schedule pairs.

Schedule identity is `(namespace, name)`. Conflicting duplicate declarations with
that identity are listed as ambiguous and excluded from grouping. Paused schedules
do not contribute. Unknown pause state or incomplete namespace discovery contributes
an uncertain destination and occurrence; incomplete namespace sets are never treated
as exact. Identical duplicate declarations are collapsed. Results and member lists
are sorted deterministically.

The helper accepts at most 1,000 schedules per snapshot, 1,000 namespace and
occurrence references per schedule, 10,000 namespace references, and 10,000
projected occurrence/namespace memberships across the comparison. Identifiers are
bounded ASCII values. Occurrences must be unique
canonical UTC instants inside the same caller-supplied window. Invalid input fails
with a generic error. Equal local clock labels do not identify a slot: only the
normalized UTC instant is compared.

Reports carry `model_inferred` evidence. The caller owns normalization, namespace
resolution, completeness assertions, and projection of occurrences. The helper does
not parse cron or time zones, predict execution, establish contention, backup success,
or recoverability, or access a cluster or service. An overlap is a configuration
observation only.
