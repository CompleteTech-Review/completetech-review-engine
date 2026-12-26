# Offline Tech Writer unit decisions

The planner's `decidePlanningUnitAccounting` derives intents from caller-provided
records. It reserves the accepted positive integer quote and one additional unit
for each distinct committed, chargeable rewrite version, as specified by
[ADR 0006](../adr/0006-tech-writer-pricing.md). At session start no draft is needed. The caller identifies the initial
draft before supplying rewrites in commit order; duplicate deliveries of a version
are ignored. The last distinct rewrite is the current draft. The initial draft is
not itself a rewrite. The quote is supplied directly; this module does not calculate
or price it.

A verified receipt must match the session scope and current draft. It produces a
settlement for the quote and rewrites. An abandonment for the same scope produces
a release for the entire reservation instead. Invalid or mismatched records throw
before any result is returned. Verification and the assertion that a rewrite is
committed and chargeable are the caller's responsibility. An absent terminal record
produces only reservation intents.

Intent keys encode the tenant, repository and session as separate JSON fields, and
identify the base reservation, each rewrite version, or the single terminal action.
Repeating records produces the same keys. Settlement and release deliberately share
a terminal key so a durable consumer can reject conflicting terminal decisions.
The consumer must atomically enforce uniqueness, compare payloads for conflicting
replays, serialize updates against finalization, and persist the immutable quote,
ordered committed versions and terminal evidence. It must not treat a key alone as
proof that different payloads agree. This pure function does not ensure those
properties, verify receipts, authorize callers, write a ledger, reserve funds, or
integrate with the planner worker. The caller must provide a complete consistent
snapshot, including all rewrites committed before the terminal event; concurrent
or incomplete snapshots require durable coordination outside this slice.
