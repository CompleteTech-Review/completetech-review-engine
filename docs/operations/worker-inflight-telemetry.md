# Worker in-flight telemetry shutdown evidence

`apps/worker/test/telemetry-inflight-shutdown.test.ts` composes the real
`runWithWorkerRuntimeTelemetry` lifecycle wrapper, the real
`createMockReviewExecutor`, a local signal `EventEmitter`, a deferred store
seam, and an owned loopback OTLP HTTP receiver (`127.0.0.1:0`).

No new instruments, labels, resource attributes, production collectors, or
Temporal workers are used.

## Lifecycle verified

For each enabled scenario (`CTR_OBSERVABILITY_MODE=local_reference`), the test:

1. Starts `runWithWorkerRuntimeTelemetry` targeting the owned loopback receiver.
2. Begins a mock execution and waits until the mocked store `run` seam is
   entered and blocked on a deferred promise.
3. Emits `SIGTERM` (or `SIGINT` for cancellation) on the local signal emitter
   before the store call settles.
4. Settles the deferred store call inside the `onShutdown` handler and awaits
   the in-flight execution inside the `run` callback so the execution drains
   before telemetry shutdown begins.
5. Confirms the lifecycle order:
   `store.entered` -> `shutdown.requested` -> `execution.settled` ->
   `telemetry.shutdown.start` -> `telemetry.shutdown.end`.
6. Confirms that before `shutdownWorkerRuntimeTelemetry` finishes, the loopback
   receiver has received exactly one `/v1/traces` request and one `/v1/metrics`
   request (two requests total), containing:
   - one `ctr.review.execution` span with `service.name = "ctr-worker"`, only
     the `outcome` attribute, zero span events, and the expected span status
     (`OK` for `completed`, `ERROR` for `cancelled` and `failed`);
   - one `ctr.runtime.execution.total` counter data point with value `1` and the
     matching `outcome`;
   - one `ctr.runtime.execution.duration` histogram data point with count `1`,
     finite non-negative sum, and the matching `outcome`.
7. Confirms `SIGINT` and `SIGTERM` listeners are removed from the local signal
   emitter and zero warnings are emitted.
8. Confirms none of the synthetic fixture identifiers (tenant ID, run ID,
   repository, pull request number, model, payload, credential, error message,
   or head SHA) appear in either exported request body or headers.

## Scenarios covered

| Scenario                    | Signal    | Store settlement                       | Result preserved      | Exported outcome | Span status |
| --------------------------- | --------- | -------------------------------------- | --------------------- | ---------------- | ----------- |
| Committed blocking decision | `SIGTERM` | Resolves `completed` / `blocking`      | Blocking receipt      | `completed`      | `OK`        |
| Cancelled operation         | `SIGINT`  | Aborts signal and rejects `AbortError` | Original `AbortError` | `cancelled`      | `ERROR`     |
| Rejected store call         | `SIGTERM` | Rejects with a fixture store `Error`   | Original `Error`      | `failed`         | `ERROR`     |
| Disabled mode               | `SIGTERM` | Resolves `completed` / `blocking`      | Blocking receipt      | None (0 exports) | N/A         |

In disabled mode (`CTR_OBSERVABILITY_MODE=disabled` with no collector URL), the
execution drains cleanly, signal listeners are removed, zero warnings are
emitted, and the loopback receiver receives zero requests.

## Verification

Run the worker telemetry suites with one worker:

```bash
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 \
  test/telemetry-inflight-shutdown.test.ts \
  test/runtime-telemetry.test.ts \
  test/delivery-telemetry.test.ts
```

## Limits

This local evidence covers only the composed Node.js lifecycle wrapper, mock
executor, and an in-process loopback HTTP receiver. It does **not** prove:

- real Temporal worker shutdown, activity draining, or heartbeat cancellation;
- PostgreSQL persistence, transaction rollback, or RLS behavior under
  `openReviewExecutionStore`;
- production collector connectivity, TLS, authentication, retry behavior, or
  durability;
- service availability, external probes, dashboards, alerting, or SLO
  compliance.

See [worker-runtime-telemetry.md](worker-runtime-telemetry.md) for the worker
telemetry configuration contract and outcome classification rules.
