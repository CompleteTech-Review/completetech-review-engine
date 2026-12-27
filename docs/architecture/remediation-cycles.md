# Bounded remediation cycles

The offline worker helper executes the inner operation of an admitted, pinned
`re_review` node. The existing graph validator already bounds `maxIterations` to
1–3 and rejects outer graph cycles; neither issue criterion had an executor or
cycle recording before this helper. The helper does not admit or authorize a run.
The caller supplies the trusted run identity, validated pinned node, any trusted
verification cap, verification operation, cancellation signal and recording store.
The effective limit is the smaller cap. Each completed verification records its
run, node, pinned configuration and dependencies, cycle number, scope, outcome
and evidence references before the next cycle. Resolution stops early; unresolved
work at the limit returns incomplete, never an approval.

The store must serialize the entire read, verification and append operation across
all executors for the same run and node, and provide durable, ordered records with
atomic append. Records must be immutable and isolated by run and node. History is
checked before verification for gaps, duplicates, pin changes, invalid outcomes
and records after resolution. A tighter cap on replay prevents new work even if
more cycles have already been recorded. A committed resolution remains resolved.
The store and verifier are trusted integration boundaries; this helper cannot
itself enforce tenant isolation, durable locking, budget or timeout enforcement.

A verification or append error propagates without starting another cycle. If an
append committed but its acknowledgement was lost, replay reads the committed
record. Verification may have side effects before a failed or ambiguous append;
the integration must make verification idempotent using the run, node and cycle
identity or reconcile its effects before retrying. Retry attempts are not cycles:
a cycle counts only after its result is recorded. Cancellation stops further work;
a completed verification is recorded before cancellation is observed. The caller
must propagate cancellation to the verifier and reconcile ambiguous effects.

This helper is not wired into Temporal or a production store. Engineering must
integrate the admitted workflow, durable lock and storage, verification, policy,
budget and timeout controls, and test recovery against the actual services.
