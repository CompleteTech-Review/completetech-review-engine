# Aggregate annotation preflight continuity

The aggregate lifecycle reads and verifies the in-progress check before annotation
publication. The GitHub client performs its own initial GET to obtain the starting
annotation count. That second read must still describe the exact record verified by
the lifecycle: ID, head SHA, check name, external ID, dashboard URL and in-progress
status. The lifecycle passes those expected values through an optional internal
writer argument, preserving existing callers of `appendAnnotations`.

The client rejects a mismatch before the first annotation PATCH. On a matching read,
it keeps the existing uncertain-write handling and requires each PATCH response to
match the expected identity and the cumulative annotation count. Stable reads
therefore continue to support ordered multi-batch delivery with a nonzero initial
annotation count.

This continuity check does not make the read and PATCH atomic. The check can change
after the client's initial GET and before or during a PATCH, and a successful response
can be followed by a change before completion. The lifecycle keeps its existing
uncertainty behavior; durable reconciliation and live GitHub behavior remain outside
this offline transport coverage.
