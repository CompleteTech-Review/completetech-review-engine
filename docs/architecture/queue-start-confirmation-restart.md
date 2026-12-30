# Queue start confirmation across a worker restart

The queue consumer commits a `starting` workflow handoff before it asks Temporal
to start the workflow. Temporal may accept that start while the response is lost,
and a later history read may also be unavailable. In that window the worker must
leave the handoff in `starting`, retain the message, and avoid both confirmation
and deletion.

After the message visibility lease expires, a fresh poller receives a new receipt
and loads the persisted `starting` handoff. It uses the Temporal handoff adapter's
history lookup to find the existing execution. The adapter verifies the workflow
ID, actual first-start input digest, memo, task queue and run ID. Only after the
store confirms that exact run identity may the poller delete the redelivered
message with its current receipt. It does not issue another start during this
recovery path.

`apps/worker/test/queue-start-confirmation-restart.test.ts` exercises this failure
sequence through `pollOnce` and `createTemporalHandoffClient` over an in-memory
Temporal protocol port. The fake queue, history and starting handoff outlive fresh
poller/client instances. It also checks contradictory execution history and
cancellation during recovery; neither case confirms the handoff or deletes the
message.

This proves the worker and adapter's deterministic recovery behavior at their
ports. It does not establish broker durability, deployed Temporal retention or
RPC behavior, hosted alerts, runtime activation, or successful review execution.
