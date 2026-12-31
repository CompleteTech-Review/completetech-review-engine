# Retry hedge overlap

`@ctr/evidence` can assess the maximum simultaneous attempt count from caller-
normalized retry timing without invoking runtime retry code. `assessRetryHedgeOverlap`
takes an explicit attempt limit, common request deadline, and ordered attempt records
with start offsets and maximum durations in milliseconds. Every attempt except the
last also needs a cancellation guarantee for the next replacement: `guaranteed`,
`not-guaranteed`, or `unknown`.

Each attempt contributes a half-open interval from its start offset to the earlier
of its maximum-duration end and the common deadline. A guaranteed cancellation clips
the interval again at the next attempt's start. Intervals that only touch do not
overlap. The result reports the maximum overlap; if it exceeds the declared limit,
it also reports the first excess instant and the one-based attempt ordinals active
at that instant. Starts must be ordered by attempt ordinal.

Missing timing or unresolved cancellation evidence, inconsistent attempt order, and
unsafe integer arithmetic produce an `unknown` check. This offline static analysis
does not infer a runtime scheduler, assume hedging is enabled, or report an incident.
The caller remains responsible for binding normalized inputs and source references
to the reviewed snapshot.
