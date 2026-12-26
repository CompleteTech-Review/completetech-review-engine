# Synchronize quiet window

The offline worker decision functions accept trusted synchronize observations scoped by
tenant, repository and pull request. The caller supplies a nonnegative safe-integer
ordering marker that strictly increases for newer observations within each scope, a
head SHA, and an explicit clock in milliseconds. The default quiet period is 90,000 ms;
a caller can supply another nonnegative safe-integer duration. A newer observation
starts a new window, even when its head is unchanged. An older observation is ignored;
an exact replay retains its deadline and release status. Reusing a marker for a different
head is rejected. The ordering source must establish actual push order: timestamps or
webhook delivery order alone do not establish it.

A timer must carry the scope, order, head and deadline of the state for which it was
scheduled. Only a matching pending timer delivered at or after the deadline releases
that observation. Early, duplicate, superseded and other-scope timers do nothing.
The functions do not authenticate inputs, schedule timers, start reviews, handle
command-triggered runs, or cancel work already started.

A durable caller must save the complete state (including scope, latest marker, head,
deadline and released flag), retain the watermark after release, and recover pending
timers. Serialize observations and timer decisions per scope, atomically persist each
transition, and atomically record the release with an idempotent durable run intent.
Without that transaction and recovery, concurrent delivery or a crash can duplicate or
lose a run. Revalidate authority and current head at the actual execution boundary;
the decision cannot account for a push not yet observed. The clock must be consistent
across recovery, and configuration changes apply only to new observations. Integration
with durable ingress and the workflow interpreter remains future work.
