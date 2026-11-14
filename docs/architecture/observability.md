# Observability baseline

`runMockReview` traces every review run and its model call through the
`ReviewTelemetry` seam. The default implementation uses the OpenTelemetry API's global
tracer and meter, so spans and metrics are no-ops until the host application registers an
SDK provider. Tests inject a recording implementation.

## Traces

- `review.run` carries `ctr.run_id`, `ctr.tenant_id`, `ctr.repository`,
  `ctr.pull_request_number`, `ctr.head_sha`, `ctr.agent_key` and `ctr.agent_version`.
  On completion it records `ctr.review.outcome`, `ctr.review.blocking`,
  `ctr.review.workflow_state` and `ctr.review.findings`.
- `gen_ai.chat` wraps the model call and uses the GenAI semantic convention names:
  `gen_ai.operation.name=chat`, `gen_ai.system=ctr-mock`,
  `gen_ai.request.model=<agent key>`, `gen_ai.usage.input_tokens` and
  `gen_ai.usage.output_tokens`.

Both spans end on success and failure, and the failure path records the exception with an
error status.

## Metrics

- `ctr.review.runs` — counter, attributed by outcome and blocking.
- `ctr.model.calls` — counter, attributed by GenAI system/model and completion outcome.
- `ctr.model.tokens` — histogram of input plus output tokens.

## Structured logs

`review.run.started`, `model.call.completed`, `review.run.completed` and
`review.run.failed` are structured JSON records with `runId`, `tenantId`, `event` and a
timestamp. Log emission is opt-in: the default sink is silent so the CLI's stdout/stderr
contracts remain stable. Enable it with `CTR_TELEMETRY_LOG=stderr`, or inject a
`logSink` through `createReviewTelemetry`/`OtelReviewTelemetry`.

## Privacy

Logs and span attributes contain identifiers, model names, token counts and outcomes.
They never contain prompts, file contents, finding bodies or response bodies. On failure
the pipeline records only the error name, never the provider error message, which may
embed request text. The telemetry tests assert that a file containing a prompt-like secret,
a finding body and a leaky provider error message do not appear in serialized log or span
data.

## Scope

The mock review pipeline and its model gateway call are the current run/model path. Future
gateway and worker paths should accept the same `ReviewTelemetry` seam so a registered
OpenTelemetry provider collects them consistently.

The optional [runtime SDK host](observability-runtime.md) explicitly enables
privacy-projected export for the API and mock CLI. Its exported attribute subset is
narrower than the in-process seam described above. [Runtime SLO definitions](../operations/runtime-slos.md)
distinguish API observations from durable first-PR-review evidence.
