# Journey cancel pending work

`compareJourneyCancelPendingWork` compares normalized complete journey flows in
previous and head revisions. A flow declares operation attempts by exact
`(operationId, attemptId)` identity and explicitly associates each attempt with
its start, cancellation, completion, and reset states. Transitions identify
`start`, `cancel`, `reset`, and `complete` events with the same operation and
attempt IDs. `navigate` transitions connect screens without advancing the
attempt lifecycle.

The analyzer reports a finding when a path from the flow start can take the
same attempt through start, cancellation, reset to the idle state, and completion
to its success state. A result is `new-reachability` if this path is absent in
the previous revision and `pre-existing` if it was already reachable. Breadth
first search uses a bounded product of declared states and four lifecycle stages,
so loops terminate and shortest paths have deterministic tie breaking by
transition destination, kind, operation, and attempt. Witness transitions retain
optional relative source path and line references. Findings use `model_inferred`
evidence.

Completion edges bound to another attempt do not count as a stale completion.
Different operations remain distinct even when they share screen states. A fresh
attempt that has no cancellation and reset path is not reported. Flows must be
complete and have explicit declared starts in both revisions. Where a transition
for a declared operation lifecycle has no attempt ID, comparison is
`inconclusive`; correlation is never guessed. Malformed or oversized normalized
input is rejected, and dangling transitions are ignored.

This internal helper performs static graph analysis only. It does not execute a
browser, inspect live application behavior, or make runtime timing assumptions.
Callers must bind normalized graphs and source references to the revisions being
compared. It is not wired into public exports or live integrations.
