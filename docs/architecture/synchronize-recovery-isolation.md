# Synchronize recovery isolation

`SynchronizeRecoveryCoordinator.recover` snapshots every pending
`SynchronizeState` returned by `store.listStates()` before awaiting the caller's
`reschedule` callback. Cloning up front keeps each timer's scope, order, head,
original deadline and released flag isolated even if the store returns live row
references and mutates them while an earlier registration is awaited.

During the recovery pass, each pending timer is passed in order to `reschedule`
as its own isolated copy. A synchronous throw or rejected promise from one
registration is captured without aborting the loop, so later pending pull
requests are still attempted in order. Stored deadlines and release flags are
not modified by `recover`.

After every pending timer has been attempted, `recover` surfaces failures to the
caller: a single failure is rethrown directly, and multiple failures are thrown
together in an `AggregateError`. When all registrations succeed, `recover`
returns detached copies of the captured pending timer snapshots, preserving the
existing return shape. Because state remains unreleased until `release` commits
an intent, a later recovery pass can retry failed registrations and duplicate
timer firings still record at most one intent for the latest eligible head.

## Offline limits

These changes cover only the in-memory `SynchronizeRecoveryCoordinator` boundary
and its focused unit tests. They do not introduce a production scheduler, change
the quiet period, implement a durable store, or exercise Temporal, Postgres,
S3 or live GitHub webhook delivery. Production scheduling, durable storage,
trusted ordering and authorization remain owner work tracked outside this
change.
