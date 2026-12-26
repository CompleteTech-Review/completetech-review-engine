# Human gate transition

The package-local helper starts with a pinned run ID and validated human node from
the workflow document. It copies the node ID, required role and timeout into the
state. The caller supplies integer millisecond times; the eligible window includes
start and excludes the deadline. At or after the deadline, observing a pending gate
produces terminal `incomplete`, including when the observation carries a signal.
Before the deadline, only a signal for the exact run and node with a trusted allow
result for the pinned role completes the gate. Other signals leave it pending.
Completed and incomplete states are terminal, so duplicate or late deliveries do
not change them. Completion satisfies this gate only; it is not review approval.

The caller must obtain and bind the role check to the authenticated human, signal,
run, node and pinned role, and supply trusted time. A role in the workflow or a
signal is not itself authorization. The caller must serialize transitions, retain
the authoritative state, use nondecreasing observation times and atomically commit
the result; the pure helper cannot prevent concurrent updates from the same stale
state. It does not deduplicate signals across independent gate instances, read
permissions, persist state, schedule timeouts, install Temporal signal handlers,
execute a workflow or publish to GitHub. Those integrations and their live tests
remain separate work. The workflow document schema already supplied role and
timeout bounds; it did not provide the transition or a waiting runtime.
