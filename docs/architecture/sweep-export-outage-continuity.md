# Sweep export outage continuity

`apps/worker/test/sweep-export-outage-continuity.test.ts` exercises
`createOpenPrSweep`, `createSweepReporter`, an in-memory alert sink, and
`startWorkerRuntimeTelemetry` against a loopback OTLP HTTP collector (`127.0.0.1`)
using synthetic inventory and admission ports.

## Observed behavior

- **Alert continuity across a metric flush failure:** When the collector rejects
  a `/v1/metrics` flush (HTTP `400`) between two complete positive sweeps
  (`{ admitted: 2, reused: 1, failed: 0 }` and
  `{ admitted: 3, reused: 0, failed: 0 }`), `createSweepReporter` still updates
  its in-process streak and fires the alert sink with
  `{ missedPullRequests: 3 }` on the second sweep.
- **Export failure observability:** The failing flush returns `false` and
  increments `telemetry.health().metricExportFailures` to `1` while leaving
  `invalidMeasurements` and `traceExportFailures` at `0`.
- **Restored collector export:** After the collector returns HTTP `200`, the
  next flush delivers a cumulative `ctr.recovery.sweep.missed_pull_requests`
  histogram payload (`count: 2`, `sum: 5`,
  `explicitBounds: [0, 1, 2, 5, 10, 25, 50, 100, 250, 1000]`,
  `bucketCounts: [0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0]`).
- **Incomplete inventory:** Interrupting a pair of complete positive sweeps
  (`admitted: 2` and `admitted: 3`) with an incomplete sweep
  (`{ admitted: 1, reused: 0, failed: 1 }`) breaks the alert streak (no alert
  fires) and contributes no sample to the histogram (`count: 2`, `sum: 5`,
  `bucketCounts: [0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0]`).
- **Fixed dimensions and redaction:** Recorded requests use scope
  `ctr-runtime`, unit `{pull_request}`, resource attributes
  `service.name=ctr-worker` and `service.version=0.0.0`, and empty histogram
  data-point attributes. No synthetic tenant ID, installation ID, repository ID,
  or head SHA appears in recorded request payloads or headers.

## Observed delivery limits

- `runtime.flush()` continues to return `false` after collector recovery because
  it checks whether cumulative `health.metricExportFailures === 0`; that counter
  never resets when a later export succeeds. Callers cannot rely on `flush()`
  returning `true` as proof that the most recent healthy export succeeded after
  an earlier failure in the same process.
- The runtime telemetry exporter does not guarantee retransmission of failed
  payloads. In this test, the restored collector received the cumulative
  in-memory histogram total on the subsequent flush; unexported samples remain
  subject to process loss, and this test does not prove durable delivery or
  retry behavior.
- Scheduler behavior is unchanged. Continuity exists only in the single
  process-local `createSweepReporter` instance; restarts, live collector
  deployments, production sweep scheduling, and real notification routing remain
  outside this test.
