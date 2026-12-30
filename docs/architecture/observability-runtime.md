# Explicit runtime telemetry

The API entrypoint and mock review CLI can register `@ctr/observability` before
constructing the application or running the review pipeline. Library callers retain
control of their own SDK. This is the source slice for #711 and its telemetry
prerequisites; it does not establish production SLO compliance.

`CTR_OBSERVABILITY_MODE` defaults to `disabled`: no provider registration, collector
connection or telemetry export. `otlp_http` requires an explicit HTTPS
`CTR_OBSERVABILITY_COLLECTOR_URL`. `local_reference` accepts only HTTP numeric
loopback (`127.0.0.1` or `[::1]`) for an operator's local collector. Credentials,
queries, fragments and whitespace are rejected with fixed diagnostics. The URL is
an operator configuration boundary, not a request parameter. Ambient
`OTEL_EXPORTER_OTLP*` settings are rejected in enabled mode, including headers and
certificate paths. Collector authentication must be supplied outside this process
(e.g. an operator-managed proxy); no credential lookup or vendor call is implemented.

The SDK uses explicit providers, resources, exporters and views. It does not load
auto-instrumentation, resource detectors, HTTP headers, request bodies, URLs or logs.
`service.name` is one of `ctr-api`, `ctr-worker`, `ctr-publisher`; version is a static
`0.0.0`. The worker opts into `ctr-worker` runtime telemetry when explicitly
configured; it remains disabled by default. See the
[worker telemetry operations guide](../operations/worker-runtime-telemetry.md).
Existing review spans and GenAI token/call counters use their public
API seam. The exporter replaces resource/scope metadata, strips identifiers,
model names, exception events/messages, links, tracestate and exemplars, and accepts
only fixed instrument/span names and finite numeric points. Opt-in review logs
remain local stderr under their existing contract; they are not OTLP logs.

Metric views drop unknown instruments and project categorical values before
aggregation, with at most 128 attribute sets per stream. Export projection also
bounds spans (64), scopes (2), streams (16), points (128 per stream) and histogram
boundaries (64). HTTP labels are fixed route categories, known methods, status
classes and outcomes. Unknown request paths become `other`; query strings and
webhook app identifiers never become labels. Span queue size is 64 and export batch
size is 16. The trace transport permits five pending exports to drain four queued
batches and an active automatic batch; its owned HTTP agent uses one socket. Flush
waits for active transport exports before reporting success. This intentionally sacrifices diagnostic detail and complete delivery
under overload. These streams are operational observations, not a durable ledger.

API completion and disconnect hooks finish a measurement at most once. Aborts are
counted as failures, with no fabricated status. Durations use a monotonic clock.
The worker uses the execution seam for confirmed review executions when runtime
telemetry is enabled. This does not establish durable execution or SLO compliance.

Export errors produce fixed diagnostics and in-memory health counts; raw exporter
errors never enter application logs. Export timeout is one second, SDK export timeout
two seconds, and flush/shutdown budgets four seconds. `flush()`/`shutdown()` return
false on observed failure. Shutdown is idempotent, destroys owned HTTP agents and
releases only providers registered by this host. SDK construction/registration
failure releases owned resources and raises a fixed startup error. API startup
fails closed on invalid configuration; signal shutdown drains the API before the
SDK. The CLI always attempts SDK shutdown after success or failure, and an export
failure does not rewrite a successful review result. Abrupt process termination can
lose buffered data, so telemetry cannot be the source of an exactly-once SLO.

See [runtime SLOs](../operations/runtime-slos.md) for measurement definitions,
unsupported publication semantics and the remaining qualification work.
