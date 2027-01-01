# Worker repeated lifecycle telemetry export evidence

`apps/worker/test/worker-repeated-lifecycle-export.test.ts` exercises sequential
`runWithWorkerRuntimeTelemetry` lifecycles inside a single test process using
synthetic confirmed executions through `createMockReviewExecutor(...).execute(...)`,
isolated `EventEmitter` signal targets, and two independent loopback OTLP HTTP
collectors. No production startup code, external exporters, or `@ctr/observability`
contracts are changed.

## What is exercised

1. **Enabled, disabled, and enabled again with distinct collectors:** runs an
   enabled `local_reference` lifecycle against collector A (`completed`,
   `replayed`), a disabled lifecycle with no collector URL (`failed`,
   `incomplete` via `timed_out`), and a second enabled lifecycle against
   collector B (`cancelled`, `completed`). Collector A receives only its own
   outcomes, collector B receives only its own outcomes, and the disabled
   interval emits zero requests to either collector.
2. **Intervening worker startup failure:** runs an enabled lifecycle against
   collector A (`replayed`), an enabled lifecycle against collector B that
   records one failed execution before throwing a startup error, a disabled
   lifecycle (`completed`), and a resumed enabled lifecycle against collector A
   (`cancelled`). Telemetry cleans up after the startup failure so the next
   enabled lifecycle registers and exports normally.
3. **Collector refusal isolation:** runs an enabled lifecycle against a
   loopback collector returning HTTP `500`, confirms the synthetic business
   result (`completed`, `non_blocking`) is preserved, the fixed diagnostic
   warning (`Worker telemetry export failed`) is emitted, and export failure
   counts increase. A following disabled lifecycle sends nothing, and a third
   enabled lifecycle against a healthy collector exports only its own outcome.
4. **Listener cleanup and single shutdown flush:** each lifecycle attaches and
   removes one `SIGINT` and one `SIGTERM` listener on its isolated emitter,
   calls `shutdownTelemetry` once in `finally`, and repeated calls to the
   returned `telemetry.shutdown()` send no additional requests.
5. **Fixed schema and canary privacy checks:** exported metrics use only
   `ctr.runtime.execution.total` and `ctr.runtime.execution.duration` with
   attribute key `outcome`, value/count `1`, and finite non-negative sums;
   exported spans use `service.name = "ctr-worker"`, name
   `ctr.review.execution`, and attribute key `outcome`. Serialized request
   headers and bodies are checked against caller-provided tenant, run,
   repository, pull request, model, payload, credential, error, and head SHA
   canaries.

## Local evidence boundary

This is local unit and loopback OTLP evidence only. It does **not** establish:

- live Temporal worker startup or shutdown against a Temporal server,
- PostgreSQL persistence or RLS behavior under `openReviewExecutionStore`,
- OS-level process signal delivery or multi-process restarts,
- production collector connectivity, TLS, authentication, durability, or
  external exporter behavior,
- authoritative first-PR-review receipts, dashboards, alerts, on-call
  adoption, or any SLO compliance claim.
