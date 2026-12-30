# Synchronize cancel replay

`createSynchronizeCancelReplay` is an opt-in adapter for an already released
synchronize observation. The caller supplies an explicit trusted inventory that
binds each run to its tenant, repository, pull request, ordering value, and head.
The adapter accepts only inventory entries in the released PR scope whose order is
older than the current observation and whose head differs from the current head.

Before it crosses the cancellation boundary, the adapter checks that release time
and current time are valid and that the release is no older than the caller's
maximum age. Each selected run is passed to `createSupersessionSettlement`, which
requests cancellation and waits for registered calls to drain before verification.
Settlement remains pending when the verifier cannot confirm cancellation, staleness,
and complete usage. The settlement coordinator coalesces concurrent attempts and
retains successful results, so repeated confirmed observations do not settle twice
within the process.

The in-memory transaction fixture exercises `SynchronizeRecoveryCoordinator`
observation and release behavior without activating a worker or writing a database.
The inventory, released observation, and verifier are trusted inputs: production
callers must authenticate them and must register every model call before invoking
this adapter. Inventory discovery, durable retries across restarts, cross-process
cancellation, live providers, and database settlement are outside this adapter.
