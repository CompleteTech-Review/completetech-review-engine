# Worker runtime telemetry

`apps/worker` opts into `@ctr/observability` at startup using the existing
`startRuntimeTelemetry(parseObservabilityConfiguration('worker', env))` contract.
No new instruments, labels, resource attributes, export destinations, or ambient
credential lookups are introduced.

## Configuration

| Variable                          | Behavior                                                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `CTR_OBSERVABILITY_MODE`          | Defaults to `disabled` (no SDK registration, no collector requests).                                  |
| `CTR_OBSERVABILITY_COLLECTOR_URL` | Required when mode is `otlp_http` (HTTPS) or `local_reference` (HTTP loopback `127.0.0.1` / `[::1]`). |

Ambient `OTEL_EXPORTER_OTLP*` variables are rejected when telemetry is enabled.
Invalid explicit configuration fails worker startup before opening the tenant
database or connecting to Temporal.

## Execution measurements

Confirmed calls to `createMockReviewExecutor(...).execute(...)` start one
`beginExecution()` measurement **after** the trusted run binding check passes.
Refused bindings produce zero execution measurements or spans.

Each started measurement finishes exactly once in `finally` with the existing
fixed `ExecutionOutcome` set:

- `receipt.replayed === true` -> `replayed`
- `receipt.outcome.status === 'completed'` -> `completed`
- `receipt.outcome.status === 'cancelled'` -> `cancelled`
- `receipt.outcome.status === 'incomplete'` or `'timed_out'` -> `incomplete`
- `receipt.outcome.status === 'failed'` -> `failed`
- Thrown errors with an aborted caller signal or `AbortError`/`CancelledError` name -> `cancelled`
- Other thrown errors -> `failed`

Measurements record under `service.name = "ctr-worker"` using the existing
`ctr.runtime.execution.total` counter, `ctr.runtime.execution.duration` histogram,
and `ctr.review.execution` span. The SDK privacy projection drops tenant IDs,
repository names, pull request numbers, model names, payloads, credentials, and
error messages.

## Lifecycle and fault isolation

- `SIGINT` and `SIGTERM` trigger `worker.shutdown()` (even if received before
  `Worker.create` finishes), drain connections, remove listeners, and then shut
  down telemetry.
- Startup failures after telemetry registration still shut down telemetry and
  release signal listeners in `finally`.
- Collector refusal, timeout, and throwing measurement/shutdown hooks are isolated:
  they log a fixed warning (`Worker telemetry export failed`) and do not alter
  review execution results or exit status.

## Local evidence limits

Local verification exercises `apps/worker` unit and loopback OTLP receiver tests
only. It does **not** establish:

- live Temporal worker startup/shutdown against a running Temporal server,
- PostgreSQL persistence/RLS behavior under `openReviewExecutionStore`,
- production collector connectivity, TLS, authentication, or durability,
- external availability probes, dashboards, alerts, or on-call adoption,
- authoritative time-to-first-PR-review receipts or any SLO compliance claim.
