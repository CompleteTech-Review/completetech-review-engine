# First-review alert investigation (draft)

This passive guide supports investigation of delayed first reviews. It does not
establish that an alert, dashboard, collector, escalation route, or on-call
rotation exists. The [runtime SLO definitions](runtime-slos.md) are initial
engineering objectives, pending operating-owner adoption and production evidence.
Use the organization's confirmed incident process and designated responder when
those are available; ownership and rotation still need confirmation.

## Triage and evidence

1. Record the signal, observation window, time and source, and whether data is
   missing or delayed. Check the collector's naming, export and restart behavior
   before interpreting a series. Missing data is **unknown**, not success.
2. For process-observed ingress availability, inspect `ctr.runtime.http.requests`
   for the configured review/planner webhook routes and POST method. Compare
   `outcome=ok,status_class=2xx` with eligible 5xx and `none` failures; 4xx are
   excluded. Health, readiness and unknown routes are separate streams. This
   cannot see DNS, routing, TLS or process-down failures; an external probe is
   needed for service availability.
3. For accepted webhook acknowledgement, examine `ctr.runtime.http.duration`
   in seconds for the relevant webhook route, POST, 2xx and ok. For the same
   complete observation window and matching series, divide the window delta of
   the cumulative 8-second bucket by the window delta of the histogram count.
   Account for resets, restarts and export loss; use only aligned, complete
   data. If coverage, bucket availability, reset handling or the denominator is
   insufficient or unknown, report the ratio as unavailable. Verify backend naming
   and follow the [runtime SLO guidance](runtime-slos.md); report failures and
   availability alongside it. An acknowledgement is not a completed review.
4. First-review latency requires durable admission and a verified durable GitHub
   PR-review receipt for the same immutable run and head. The earliest confirmed
   receipt counts once. Execution completion, mock output and CheckRuns do not
   establish publication. The current slice has no supported actual-review
   producer or first-review metric. Until trustworthy evidence exists, record
   latency and publication as unknown; do not infer p50 or p95 from execution.
   If pre-validated cohort data becomes available, include cohort size, pending,
   failed and late counts with p50/p95; empty completed cohorts have null
   percentiles. Late overlaps the other statuses. See the [cohort contract](../../packages/observability/src/first-review-cohort.ts).
5. If the [review operations dashboard](review-telemetry-dashboard.md) is
   available for the affected tenant, compare **Queue depth and status** with
   **Agent failure rate**. A growing backlog calls for a worker health check.
   If a mandatory agent failed, inspect its execution history. Neither panel
   confirms that a review reached GitHub.
6. Preserve only the minimum approved, bounded diagnostic categories, counts,
   units, time window and disposition. Do not copy request bodies, credentials,
   review content or identifying customer data into an incident note. Escalate
   unresolved or missing evidence using the confirmed incident process; do not
   claim recovery without independent evidence of the affected outcome.

## Offline tabletop: delayed review after acknowledgement

These checked-in cases are independent synthetic examples, not a single review
trace. Inspect their assertions offline; no operational change or live test is
needed. The pinned references preserve the original exercise evidence.

| Step            | Fixture evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Disposition                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Acknowledgement | A review webhook POST finishes with 202 at 275 ms: one request and one 0.275 s duration observation, with `route=webhook_review`, `method=POST`, `status_class=2xx`, `outcome=ok`. A second finish does not increment again. [Fixture](https://github.com/CompleteTech-Review/completetech-review-engine/blob/7db683a281820e51c87ae900e43189445283c98d/packages/observability/test/measurements.test.ts#L44-L64) · [Instruments](https://github.com/CompleteTech-Review/completetech-review-engine/blob/7db683a281820e51c87ae900e43189445283c98d/packages/observability/src/measurements.ts#L47-L51) | Acknowledgement observed in this fixture only. If either observation is absent, mark unknown and stop this branch.                  |
| Dispatch        | Compare the successful case (`queued=1`, `deferred=0`) with the uncertain-send case (`queued=0`, `deferred=1`), which requests `delayMs=300000` with outcome `unknown`. [Fixture](https://github.com/CompleteTech-Review/completetech-review-engine/blob/7db683a281820e51c87ae900e43189445283c98d/packages/queue/test/outbox-dispatcher.test.ts#L17-L64)                                                                                                                                                                                                                                             | Dispatch deferred; send outcome unknown. The five minutes is a requested retry delay, not elapsed review time.                      |
| Execution       | A separate mock execution finishes twice but records one `ctr.runtime.execution.total` event. [Fixture](https://github.com/CompleteTech-Review/completetech-review-engine/blob/7db683a281820e51c87ae900e43189445283c98d/packages/observability/test/measurements.test.ts#L79-L93) · [First-review contract](https://github.com/CompleteTech-Review/completetech-review-engine/blob/7db683a281820e51c87ae900e43189445283c98d/docs/operations/runtime-slos.md#L31-L55)                                                                                                                                 | Mock completion only; publication and first-review percentiles remain unknown.                                                      |
| Closeout        | A queue diagnostic fixture formats a bounded summary such as `kind=operation phase=command-replay category=command-deadline`. [Fixture](https://github.com/CompleteTech-Review/completetech-review-engine/blob/7db683a281820e51c87ae900e43189445283c98d/apps/worker/test/queue-diagnostics.test.ts#L69-L88)                                                                                                                                                                                                                                                                                          | If an assertion differs or a summary cannot be validated, mark inconclusive and stop. Retain only bounded evidence and disposition. |

Fictional closeout: acknowledgement fixture 1 request, 0.275 s; dispatch
fixture 1 deferred, 0 confirmed queued; execution fixture 1 completed. Actual
publication and latency unknown. These numbers cannot be joined into one trace.

## Outstanding adoption

The [source alert inventory and proposed rotation](alerting-on-call.md) document
the checked-in alarm and an unadopted response model. Live alert inventory, routing
and an adopted on-call rotation remain open for [#712](https://github.com/CompleteTech-Review/completetech-review-engine/issues/712).
Production collector coverage, probes and first-review receipt evidence remain
unverified. [#711](https://github.com/CompleteTech-Review/completetech-review-engine/issues/711)
tracks the upstream SLO work. Confirm ownership and alert mappings with the
operating owner before using this document as an operational response procedure.
