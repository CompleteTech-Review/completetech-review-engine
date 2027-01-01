# Worker telemetry with asymmetric collector responses

`apps/worker/test/worker-telemetry-asymmetric-export.test.ts` exercises the
confirmed mock execution seam with the existing runtime measurement contract and
an injected execution store. Each case uses a fresh worker telemetry runtime and a
loopback HTTP OTLP receiver. One case accepts metrics and refuses traces; the other
accepts traces and refuses metrics. Both cases execute a completed receipt, its
replay, and a caller cancellation, then verify that the channel which succeeds
still exports the bounded `completed`, `replayed`, and `cancelled` outcomes.

The receiver captures both OTLP endpoints and checks that execution identity,
repository, pull request, head, credential, and payload canaries are absent. The
test also checks the completed and replayed business receipts and confirms the
reported telemetry shutdown failure does not change them. Cumulative metric
snapshots are compared by their distinct outcome categories rather than treating
repeated snapshots as new executions. A disabled-mode control confirms that a
completed receipt causes no collector request.

This is local evidence for the worker measurement seam, explicit SDK behavior, and
export failure isolation. It does not qualify a deployed collector, production
availability, delivery during process loss, an SLO, or operational adoption.
